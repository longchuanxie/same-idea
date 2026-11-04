package com.kuro.reader;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * JS → 原生的生成前台保活入口（GenerationKeepAlive）。
 * 全部动作经由服务 Intent 分派：start/update 拉起并刷新常驻进度通知，
 * finish 留一条终态通知后退场，stop 静默清场。调用方为前台 JS（用户动作
 * 或 App 启动续跑），满足 Android 12+ 前台服务启动限制。
 *
 * 落地失败不抛给桥（Capacitor 插件线程的未捕获异常会直接杀死进程）：
 * 亮屏恢复等时机的「前台启动资格」窗口竞态会抛
 * ForegroundServiceStartNotAllowedException——保活缺席不应阻断生成。
 * start/update 登记待投意图，Activity 回前台（handleOnResume）时自动补投；
 * finish/stop 是终态动作，失败不补（服务不在场即目标态）。
 */
@CapacitorPlugin(name = "GenerationKeepAlive")
public class GenerationKeepAlivePlugin extends Plugin {

    private static final String TAG = "GenKeepAlive";

    /** 投递失败（后台时机无 FGS 启动资格等）的待重试意图；终态动作后清空 */
    private Intent pendingIntent;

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
        Intent intent = GenerationKeepAliveService.intent(getContext().getApplicationContext(), action, title, body);
        boolean delivered = tryDispatch(intent);
        String a = intent.getAction();
        boolean terminal = GenerationKeepAliveService.ACTION_FINISH.equals(a)
                || GenerationKeepAliveService.ACTION_STOP.equals(a);
        // 终态动作无事可补；start/update 失败登记待投
        pendingIntent = delivered || terminal ? null : intent;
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

    @PluginMethod
    public void start(PluginCall call) {
        dispatch(GenerationKeepAliveService.ACTION_START, call);
    }

    @PluginMethod
    public void update(PluginCall call) {
        dispatch(GenerationKeepAliveService.ACTION_UPDATE, call);
    }

    @PluginMethod
    public void finish(PluginCall call) {
        dispatch(GenerationKeepAliveService.ACTION_FINISH, call);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        dispatch(GenerationKeepAliveService.ACTION_STOP, call);
    }
}
