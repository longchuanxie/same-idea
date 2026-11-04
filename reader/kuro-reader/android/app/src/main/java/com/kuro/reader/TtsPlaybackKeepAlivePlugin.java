package com.kuro.reader;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * JS → 原生的听书前台保活入口（TtsPlaybackKeepAlive）。
 * start/update 拉起并刷新常驻播报通知，stop 撤场放锁。start 由用户在
 * 前台开启听书触发，满足 Android 12+ 前台服务启动限制；息屏后的
 * 自动续播只发 update（服务已在场），不触碰限制。
 *
 * 落地失败不抛给桥（Capacitor 插件线程的未捕获异常会直接杀死进程）：
 * JS 侧起播时的通知补发、亮屏恢复等时机可能在「前台启动资格」尚未
 * 就绪的窗口里重发 start，抛 ForegroundServiceStartNotAllowedException——
 * 保活缺席不应阻断朗读。登记待投意图，Activity 回前台（handleOnResume）
 * 时自动补投，保活随之恢复。
 *
 * ===== 播报心跳看门狗（根治锁屏约十分钟后听书静音中断） =====
 * 锁屏数分钟后 Chromium 逐步挂起 WebView 的任务队列：定时器先停、媒体
 * onended 事件后停——表现为当前分块播完（或半途 underrun）后调度链死，
 * 而前台服务、wakelock、进程、CDP 注入执行全部健在。媒体播放类前台服务
 * 拦不住它（是 WebView 内部策略，不是系统资源回收）。
 * 对策：JS 每分块起播经 heartbeat() 上报；原生侧主线程 Handler 计时，
 * 超过 HEARTBEAT_TIMEOUT_MS 没有心跳即注入 evaluateJavascript 调
 * window.__kuroTtsHeartbeatMissed()（注入执行不受队列挂起影响，实测
 * 挂起页面上注入的 fetch 照常收发）——JS 回调自查在播状态并重启当前
 * 分块，链路续上。poke 后重新武装计时，直到新心跳或 stop。
 */
@CapacitorPlugin(name = "TtsPlaybackKeepAlive")
public class TtsPlaybackKeepAlivePlugin extends Plugin {

    private static final String TAG = "TtsKeepAlive";

    /** 单分块最长播报时长（200 字慢读约 90s）加一倍余量：超过即判调度链死 */
    private static final long HEARTBEAT_TIMEOUT_MS = 180_000L;
    /** 注入 JS 的恢复回调名（ttsNotification.ts 侧定义，缺席时静默） */
    private static final String POKE_JS = "window.__kuroTtsHeartbeatMissed && window.__kuroTtsHeartbeatMissed()";

    /** 投递失败（后台时机无 FGS 启动资格等）的待重试意图；stop 成功与否都清空 */
    private Intent pendingIntent;

    private final Handler watchdogHandler = new Handler(Looper.getMainLooper());
    private final Runnable pokeRunnable = new Runnable() {
        @Override
        public void run() {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView != null) {
                // 必须主线程调用；挂起页面上注入执行依然生效（同 CDP evaluate）
                webView.evaluateJavascript(POKE_JS, null);
                Log.d(TAG, "playback heartbeat missed, poked WebView scheduler");
            }
            // 页面未恢复（无新心跳）则持续按超时节奏重试；JS 侧回调幂等（非在播态不动作）
            rearmWatchdog();
        }
    };

    /** JS 分块推进时上报；每次重置看门狗计时 */
    private void touchWatchdog() {
        watchdogHandler.removeCallbacks(pokeRunnable);
        rearmWatchdog();
    }

    private void rearmWatchdog() {
        watchdogHandler.postDelayed(pokeRunnable, HEARTBEAT_TIMEOUT_MS);
    }

    private void disarmWatchdog() {
        watchdogHandler.removeCallbacks(pokeRunnable);
    }

    private boolean tryDispatch(Intent intent) {
        Context context = getContext().getApplicationContext();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
            return true;
        } catch (Exception e) {
            // ForegroundServiceStartNotAllowedException（Android 12+ 后台时机）/
            // IllegalStateException：记日志静默，回前台再补
            Log.w(TAG, "foreground service dispatch deferred: " + intent.getAction(), e);
            return false;
        }
    }

    private void dispatch(String action, PluginCall call) {
        String title = call.getString("title", "");
        String body = call.getString("body", "");
        Intent intent = TtsPlaybackService.intent(getContext().getApplicationContext(), action, title, body);
        boolean delivered = tryDispatch(intent);
        // update 的语义只是刷新在场服务的通知文案：服务已在场时进程因 FGS 处于
        // 可启动状态，startService 必达且不受 FGS 启动限制约束——后台时机
        // startForegroundService 被拒时降级重投，跨章换文案不靠亮屏补投
        if (!delivered && TtsPlaybackService.ACTION_UPDATE.equals(intent.getAction())) {
            try {
                getContext().getApplicationContext().startService(intent);
                delivered = true;
            } catch (Exception e) {
                Log.w(TAG, "update dispatch fallback failed", e);
            }
        }
        // stop 无事可补（服务不在场即目标态）；start/update 失败登记待投
        pendingIntent = delivered || TtsPlaybackService.ACTION_STOP.equals(action) ? null : intent;
        call.resolve(new JSObject());
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (pendingIntent == null) return;
        Intent retry = pendingIntent;
        pendingIntent = null;
        // 再投失败会重新登记，下次回前台继续补
        if (!tryDispatch(retry)) {
            pendingIntent = retry;
        }
    }

    @Override
    protected void handleOnDestroy() {
        disarmWatchdog();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void start(PluginCall call) {
        touchWatchdog();
        dispatch(TtsPlaybackService.ACTION_START, call);
    }

    @PluginMethod
    public void update(PluginCall call) {
        dispatch(TtsPlaybackService.ACTION_UPDATE, call);
    }

    /** JS 每分块起播时上报心跳（轻量直答，不动通知） */
    @PluginMethod
    public void heartbeat(PluginCall call) {
        touchWatchdog();
        call.resolve(new JSObject());
    }

    /** JS 恢复回调判定「已不在播」（暂停/已停/会话死）时撤看门狗：
     *  避免暂停过夜场景每超时节奏空转注入；下次 start/heartbeat 重新武装 */
    @PluginMethod
    public void stopHeartbeat(PluginCall call) {
        disarmWatchdog();
        call.resolve(new JSObject());
    }

    @PluginMethod
    public void stop(PluginCall call) {
        disarmWatchdog();
        dispatch(TtsPlaybackService.ACTION_STOP, call);
    }
}
