import { Capacitor, registerPlugin } from '@capacitor/core';

import { TtsCancelledError, TtsUnavailableError, type TtsEngine, type TtsSpeakContext, type TtsSpeakHandlers } from './types';

interface NativeTtsPlugin {
  speak(options: { text: string; lang?: string; rate?: number; pitch?: number; volume?: number }): Promise<void>;
  stop(): Promise<void>;
}

/** 引擎初始化中的拒绝特征：插件侧 TTS 引擎异步初始化未完成（App 冷启动后头几秒）或设备根本没有引擎 */
const UNAVAILABLE_CODE = 'UNAVAILABLE';
const UNAVAILABLE_MESSAGE = 'Not yet initialized or not available';
/** 插件 stop()/系统 TTS 中断 utterance 的拒绝特征（vendored 插件 onStop 映射 + 在途 call 逐个 reject） */
const CANCELLED_CODE = 'CANCELLED';
const CANCELLED_MESSAGE = 'utterance stopped';
/** 引擎初始化宽限窗口：真机冷启动即点喇叭时引擎可能仍在初始化,窗口内按 400ms 重试而非判死 */
const INIT_GRACE_MS = 5000;
const INIT_RETRY_INTERVAL_MS = 400;
/** 播报级看门狗的基准语速（中文字/秒，rate=1）：Android 系统 TTS 常见 4-5 字/秒 */
const UTTERANCE_BASE_CHARS_PER_SEC = 4;
/** 语速下限钳制（编排器倍速档最低 0.75x，0.5 为防御性钳制防除零/负值） */
const UTTERANCE_RATE_FLOOR = 0.5;
/** 播报级看门狗下限：桥接受理后 8s 内无终态即判哑火（对齐编排器起播窗口语义），
 *  叠加初始化宽限窗口——宽限重试期同样没有终态，不可被误杀 */
const UTTERANCE_WATCHDOG_FLOOR_MS = 8000;

function isUnavailableRejection(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === UNAVAILABLE_CODE) return true;
  return error instanceof Error && error.message.includes(UNAVAILABLE_MESSAGE);
}

/** vendored 插件的「utterance 被 stop 中断」拒绝：归一为 TtsCancelledError（编排器静默，
 *  不弹错误 toast；调度链由心跳 poke 恢复） */
function isCancelledRejection(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === CANCELLED_CODE) return true;
  return error instanceof Error && error.message.includes(CANCELLED_MESSAGE);
}

/** 播报级看门狗窗口：按块长/语速 ×2 裕量估算，下限 = 初始化宽限 + 8s 起播 */
function estimateUtteranceWatchdogMs(text: string, rate: number): number {
  const effectiveRate = Math.max(UTTERANCE_RATE_FLOOR, rate);
  const estimated = (text.length / (UTTERANCE_BASE_CHARS_PER_SEC * effectiveRate)) * 2 * 1000;
  return Math.max(INIT_GRACE_MS + UTTERANCE_WATCHDOG_FLOOR_MS, Math.round(estimated));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let pluginPromise: Promise<{ plugin: NativeTtsPlugin | null } | null> | null = null;

/**
 * vendored 插件（KuroTextToSpeech）的薄 wrapper：注册名与 Java 侧 @CapacitorPlugin
 * 严格一致。上游社区版 UtteranceProgressListener 不覆写 onStop（API 23 起 stop() 中断
 * 只回调 onStop）且 stop() 直接丢弃在途回调——PluginCall 永不 settle，await plugin.speak
 * 永挂；vendored 副本补 onStop 映射 reject + stop() 逐个 reject 在途 call，任何路径都有终态。
 *
 * registerPlugin 返回的仍是 Capacitor 代理：任何属性访问（含 then）都返回桥接包装函数。
 * 它一旦作为 Promise 决议值流转，引擎会把它当 thenable 采纳并调用 proxy.then——该调用
 * 永不回调（内层另抛 "then() is not implemented"），链路将永久挂死。故用容器对象包住流转。
 */
function loadPlugin(): Promise<{ plugin: NativeTtsPlugin | null } | null> {
  pluginPromise ??= Promise.resolve()
    .then(() => {
      const plugin = registerPlugin<NativeTtsPlugin>('KuroTextToSpeech');
      return { plugin: plugin ?? null };
    })
    .catch(() => null);
  return pluginPromise;
}

/** 安卓 WebView 不支持 Web Speech API,原生引擎（系统 TTS）是移动端唯一路径 */
export function isNativeTtsAvailable(): boolean {
  return Capacitor.isNativePlatform();
}

/**
 * 系统语音引擎（Capacitor 插件,走 Android 系统 TTS 引擎）。
 * - speak 前的旧播报由插件 Flush 队列语义清空（等价于「新一轮先 stop」防抢话）
 * - 引擎初始化中的 speak 拒绝在宽限窗口内重试;窗口外仍不可用归一为 TtsUnavailableError
 * - 插件 v8 无 pause/resume 方法,且 Capacitor 代理对任意属性访问都返回桥接函数,
 *   运行时探测能力不可行(探测恒真、调用即 reject)——暂停固定降级为
 *   「令牌换代 + 停止并记住当前分块」,恢复 = 整块重播(分块 ≤200 字,代价可接受)
 */
export class NativeTtsEngine implements TtsEngine {
  readonly id = 'native' as const;
  readonly label = '系统语音';
  private tokenRef = 0;
  private plugin: NativeTtsPlugin | null = null;
  private current: { text: string; ctx: TtsSpeakContext; handlers: TtsSpeakHandlers } | null = null;

  isAvailable(): boolean {
    return isNativeTtsAvailable();
  }

  speak(text: string, ctx: TtsSpeakContext, handlers: TtsSpeakHandlers): void {
    const token = ++this.tokenRef;
    this.current = { text, ctx, handlers };
    void this.speakAsync(text, ctx, handlers, token);
  }

  private async speakAsync(
    text: string,
    ctx: TtsSpeakContext,
    handlers: TtsSpeakHandlers,
    token: number
  ): Promise<void> {
    const holder = await loadPlugin();
    if (token !== this.tokenRef) return;
    const plugin = holder?.plugin ?? null;
    this.plugin = plugin;
    if (!plugin) {
      handlers.onError(new Error('系统语音插件加载失败'));
      return;
    }
    // 插件无起播事件：调用即视为已起播（设备缺 TTS 引擎时 speak 会立即 reject,走 onError）
    handlers.onStart?.();
    // 终态幂等（先到者胜）：看门狗补发终态后，迟到的 speak 决议/拒绝若落在编排器段间
    // 停顿窗口内（token 尚未换代），会二次回调 → 双推进跳块。每次 speak 只认一个终态
    let settled = false;
    const settle = (fire: () => void) => {
      if (settled || token !== this.tokenRef) return;
      settled = true;
      this.current = null;
      fire();
    };
    // 播报级看门狗：eager onStart 会解除编排器 8s 起播看门狗，此后终态保证由本引擎
    // 兜底——桥/系统 TTS 任何一侧丢失终态（onStop 不回调、PluginCall 永不 settle）时，
    // 按块长/语速 ×2 裕量补发终态，await 不再永久挂起
    let watchdogTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      watchdogTimer = null;
      settle(() => handlers.onError(new Error('系统语音长时间未播完，已中止本块')));
    }, estimateUtteranceWatchdogMs(text, ctx.rate));
    const clearUtteranceWatchdog = () => {
      if (watchdogTimer != null) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
    };
    const graceDeadline = Date.now() + INIT_GRACE_MS;
    for (;;) {
      try {
        await plugin.speak({ text, lang: ctx.lang, rate: ctx.rate, pitch: ctx.pitch ?? 1 });
        clearUtteranceWatchdog();
        settle(() => handlers.onDone());
        return;
      } catch (error) {
        clearUtteranceWatchdog();
        // 已补发终态（看门狗先到）或会话换代：迟到拒绝一律丢弃，不进宽限重试
        if (settled || token !== this.tokenRef) return;
        // 初始化中的拒绝在宽限窗口内重试;窗口外仍不可用判终态,出路走 TtsUnavailableError
        if (isUnavailableRejection(error) && Date.now() < graceDeadline) {
          await delay(INIT_RETRY_INTERVAL_MS);
          if (settled || token !== this.tokenRef) return;
          continue;
        }
        if (isUnavailableRejection(error)) {
          settle(() => handlers.onError(new TtsUnavailableError('本机没有可用的系统语音引擎,可在系统设置的「文字转语音」中安装或启用后重试')));
          return;
        }
        // 插件在 stop() 后 reject（vendored 副本 onStop 映射 + 在途 call 逐个 reject）：
        // 中止类拒绝归一为取消（编排器静默，调度链由心跳 poke 恢复），其余如实上报
        if (isCancelledRejection(error) || !(error instanceof Error) || !error.message) {
          settle(() => handlers.onError(new TtsCancelledError()));
          return;
        }
        // catch 变量的 instanceof 收窄不进闭包：先以 const 承接收窄后的 Error
        const failure = error;
        settle(() => handlers.onError(failure));
        return;
      }
    }
  }

  pause(): void {
    // 暂停 = 令牌换代拦截挂起回调 + 停止播报，当前分块留在 current 供 resume 整块重播。
    // plugin 未加载（speakAsync 仍在等 loadPlugin）时同样换代：挂起的 speakAsync 自行中止，
    // 不会在「已暂停」状态下把整块播完
    const current = this.current;
    this.tokenRef += 1;
    this.current = current;
    void this.plugin?.stop().catch(() => undefined); // 桥接被拒也不能挂 unhandledrejection（对齐 cancel）
  }

  resume(): void {
    const current = this.current;
    if (!current) return;
    this.current = null;
    this.speak(current.text, current.ctx, current.handlers);
  }

  cancel(): void {
    this.tokenRef += 1;
    this.current = null;
    void this.plugin?.stop().catch(() => undefined);
  }

  dispose(): void {
    this.cancel();
  }
}
