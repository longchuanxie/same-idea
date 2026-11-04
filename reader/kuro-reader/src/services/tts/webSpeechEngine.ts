import { TtsCancelledError, type TtsEngine, type TtsSpeakContext, type TtsSpeakHandlers } from './types';

/** 播报级看门狗窗口估算（与 nativeTtsEngine 同款）：基准语速中文字/秒 ×2 裕量，
 *  下限 8s——Web 无原生心跳，mid-utterance onend 丢失时唯一的兜底决议来源 */
const UTTERANCE_BASE_CHARS_PER_SEC = 4;
const UTTERANCE_WATCHDOG_FLOOR_MS = 8000;
/** 语速下限钳制（编排器倍速档 ≥1，防御性钳制防除零/负值） */
const UTTERANCE_RATE_FLOOR = 0.5;

function estimateUtteranceWatchdogMs(text: string, rate: number): number {
  const effectiveRate = Math.max(UTTERANCE_RATE_FLOOR, rate);
  const estimated = (text.length / (UTTERANCE_BASE_CHARS_PER_SEC * effectiveRate)) * 2 * 1000;
  return Math.max(UTTERANCE_WATCHDOG_FLOOR_MS, Math.round(estimated));
}

export function isWebSpeechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/** 浏览器 Web Speech 引擎:桌面浏览器默认路径,音色取决于操作系统/浏览器。
 *  命名与安卓端区分:App 内「系统语音」专指系统 TTS 引擎（nativeTtsEngine）,此处的 WebView 版实测无声 */
export class WebSpeechEngine implements TtsEngine {
  readonly id = 'system' as const;
  readonly label = '浏览器语音';
  private tokenRef = 0;

  isAvailable(): boolean {
    return isWebSpeechSupported();
  }

  speak(text: string, ctx: TtsSpeakContext, handlers: TtsSpeakHandlers): void {
    const synth = window.speechSynthesis;
    if (!synth) {
      handlers.onError(new Error('当前环境不支持系统语音'));
      return;
    }
    const token = ++this.tokenRef;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = ctx.rate;
    utterance.pitch = ctx.pitch ?? 1;
    utterance.lang = ctx.lang;
    // 播报级看门狗：onstart 已解除编排器起播看门狗，此后 mid-utterance onend 丢失
    // （部分内核/标签页切换）将永久挂死调度链——按块长 ×2 裕量兜底补发终态
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    const clearUtteranceWatchdog = () => {
      if (watchdogTimer != null) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
    };
    // 起播事件：部分内核（微信 X5 等）对象存在却永不发声，编排器以此解除看门狗；
    // 真正起播后才武装播报级上限（未起播的哑火仍由编排器 8s 看门狗负责）
    utterance.onstart = () => {
      if (token !== this.tokenRef) return;
      watchdogTimer = setTimeout(() => {
        watchdogTimer = null;
        if (token !== this.tokenRef) return;
        handlers.onDone();
      }, estimateUtteranceWatchdogMs(text, ctx.rate));
      handlers.onStart?.();
    };
    utterance.onend = () => {
      clearUtteranceWatchdog();
      if (token !== this.tokenRef) return;
      handlers.onDone();
    };
    utterance.onerror = (event) => {
      clearUtteranceWatchdog();
      if (token !== this.tokenRef) return;
      const cause = (event as SpeechSynthesisErrorEvent).error;
      handlers.onError(
        cause === 'canceled' || cause === 'interrupted'
          ? new TtsCancelledError()
          : new Error(`浏览器语音播报失败:${cause}`)
      );
    };
    // 先清空残留的播报队列(上一会话/其他来源),保持每次播报从干净状态开始
    synth.cancel();
    synth.speak(utterance);
  }

  pause(): void {
    window.speechSynthesis?.pause();
  }

  resume(): void {
    window.speechSynthesis?.resume();
  }

  cancel(): void {
    this.tokenRef += 1;
    const synth = window.speechSynthesis;
    if (!synth) return;
    // Chrome 在 pause 状态下 cancel 可能不生效:先 resume 再 cancel
    synth.resume();
    synth.cancel();
  }

  dispose(): void {
    this.cancel();
  }
}
