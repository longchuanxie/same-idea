import { registerPlugin } from '@capacitor/core';

export interface TtsPlaybackForegroundContent {
  title: string;
  body: string;
}

/**
 * 听书的前台保活（Android）：
 * - start/update：mediaPlayback 前台服务持有常驻播报通知（id=1）与 PARTIAL_WAKE_LOCK，
 *   息屏后进程不被降级冻结、CPU 不休眠
 * - heartbeat：每分块起播时上报——原生侧看门狗据此判定调度链存活；锁屏数分钟后
 *   Chromium 会挂起 WebView 任务队列（定时器/媒体事件停摆，服务与锁全部健在），
 *   心跳超时即注入 evaluateJavascript 调 window.__kuroTtsHeartbeatMissed() 踹活调度
 * - stopHeartbeat：恢复回调判定「已不在播」时撤看门狗（暂停过夜不空转注入）
 * - stop：撤通知、放锁、服务退场
 * start 只由用户前台开启听书触发（Android 12+ 前台服务启动限制）；息屏自动续播只发 update。
 * Web/iOS 无此插件（registerPlugin 回退未实现桥），调用方须自行 catch。
 */
export interface TtsPlaybackKeepAlivePlugin {
  start(options: TtsPlaybackForegroundContent): Promise<void>;
  update(options: TtsPlaybackForegroundContent): Promise<void>;
  heartbeat(): Promise<void>;
  stopHeartbeat(): Promise<void>;
  stop(): Promise<void>;
}

export const TtsPlaybackKeepAlive = registerPlugin<TtsPlaybackKeepAlivePlugin>('TtsPlaybackKeepAlive');
