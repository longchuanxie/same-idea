import type { TtsSpeakContext, TtsSpeakHandlers } from './types';

/** 播放倍速的钳制范围(HTMLAudioElement playbackRate 合法区间内) */
const PLAYBACK_RATE_MIN = 0.5;
const PLAYBACK_RATE_MAX = 4;

export interface BlobPlaybackControls {
  pause(): void;
  resume(): void;
  stop(): void;
  /** 直播放变速（HTMLAudioElement.playbackRate，保音调）；无播放对象时返回 false */
  setRate(rate: number): boolean;
}

/**
 * 播放合成出的音频 Blob(神经网络/服务端引擎共用)。
 * isCancelled() 返回 true 后(引擎已被 cancel)不再触发任何回调。
 */
export function playBlob(
  blob: Blob,
  ctx: TtsSpeakContext,
  handlers: TtsSpeakHandlers,
  isCancelled: () => boolean
): BlobPlaybackControls {
  const audio = new Audio();
  const url = URL.createObjectURL(blob);
  audio.src = url;
  // 神经网络合成无语速参数:用播放倍速实现(浏览器默认保音调)
  audio.playbackRate = Math.min(PLAYBACK_RATE_MAX, Math.max(PLAYBACK_RATE_MIN, ctx.rate));
  let settled = false;
  const finish = (done: boolean, error?: Error) => {
    if (settled || isCancelled()) return;
    settled = true;
    URL.revokeObjectURL(url);
    if (done) handlers.onDone();
    else handlers.onError(error ?? new Error('音频播放失败'));
  };
  audio.onended = () => finish(true);
  audio.onerror = () => finish(false);
  void audio.play().catch((error) => finish(false, error instanceof Error ? error : undefined));
  let stopped = false;
  return {
    pause: () => audio.pause(),
    resume: () => {
      void audio.play().catch(() => undefined);
    },
    setRate: (rate: number) => {
      if (stopped) return false;
      audio.playbackRate = Math.min(PLAYBACK_RATE_MAX, Math.max(PLAYBACK_RATE_MIN, rate));
      return true;
    },
    stop: () => {
      stopped = true;
      audio.pause();
      audio.removeAttribute('src');
      // load() 触发媒体资源释放（无 src 的重置加载），中断解码器对 blob 的持有
      audio.load();
      // 先 removeAttribute 再读 audio.src 只会拿到空串——必须 revoke 建立时
      // 捕获的 url，否则被中途 stop 的音频（切章/切引擎/停止听书）全部泄漏
      URL.revokeObjectURL(url);
    },
  };
}
