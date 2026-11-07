import { afterEach, describe, expect, it, vi } from 'vitest';

import { NativeTtsEngine } from './nativeTtsEngine';
import { TtsCancelledError, TtsUnavailableError } from './types';

// ── @capacitor/core mock：registerPlugin 返回与 Capacitor 代理同构的插件对象
//    （任何属性访问都返回"桥接包装函数"）──
const pluginState = vi.hoisted(() => ({
  speakImpl: null as ((options: { text: string }) => Promise<void>) | null,
  speakCalls: 0,
  stopCalls: 0,
  registeredNames: [] as string[],
  registerPluginFn: null as ((name: string) => unknown) | null,
}));

vi.mock('@capacitor/core', () => {
  const proxy = new Proxy(
    {},
    {
      get: (_target: Record<string, unknown>, prop: string | symbol) => {
        if (prop === 'isNativePlatform') return () => true;
        // then 包装永不回调任何 callback——与真实 Capacitor 代理行为一致：
        // 一旦被当 thenable 采纳，Promise 链将永久挂死（回归用例见下）
        if (prop === 'then') {
          return (_res: unknown, _rej: unknown) => undefined;
        }
        return (options: unknown) => {
          if (prop === 'speak') {
            pluginState.speakCalls += 1;
            return pluginState.speakImpl?.(options as { text: string }) ?? Promise.resolve();
          }
          if (prop === 'stop') {
            pluginState.stopCalls += 1;
            return Promise.resolve();
          }
          // 与真机一致：插件未实现的方法在代理上照样可访问、调用即 reject
          return Promise.reject(new Error(`"KuroTextToSpeech.${String(prop)}()" is not implemented on android`));
        };
      },
    }
  );
  return {
    Capacitor: { isNativePlatform: () => true },
    registerPlugin: (name: string) => {
      pluginState.registeredNames.push(name);
      return proxy;
    },
  };
});

function unavailableRejection(): Error {
  const error = new Error('Not yet initialized or not available on this device.') as Error & { code: string };
  error.code = 'UNAVAILABLE';
  return error;
}

function stoppedRejection(): Error {
  const error = new Error('utterance stopped') as Error & { code: string };
  error.code = 'CANCELLED';
  return error;
}

describe('NativeTtsEngine（系统语音引擎）', () => {
  afterEach(() => {
    vi.useRealTimers();
    pluginState.speakImpl = null;
    pluginState.speakCalls = 0;
    pluginState.stopCalls = 0;
    pluginState.registeredNames = [];
  });

  it('插件 wrapper 经 @capacitor/core registerPlugin 注册，注册名恰为 KuroTextToSpeech（防退化回社区包同名双注册）', async () => {
    vi.useFakeTimers();
    pluginState.speakImpl = async () => undefined;
    const engine = new NativeTtsEngine();
    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone: vi.fn(), onError: vi.fn() });
    await vi.advanceTimersByTimeAsync(500);
    expect(pluginState.registeredNames).toEqual(['KuroTextToSpeech']);
  });

  it('Capacitor 代理经 Promise 链流转不挂死：speak 正常到达桥接并完成', async () => {
    vi.useFakeTimers();
    pluginState.speakImpl = async () => undefined;
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    await vi.advanceTimersByTimeAsync(500);

    expect(pluginState.speakCalls).toBe(1);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('引擎初始化中的拒绝在宽限窗口内重试，就绪后正常播报', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    pluginState.speakImpl = async () => {
      attempts += 1;
      // 前两次模拟引擎尚未初始化完成（真机冷启动即点喇叭）
      if (attempts < 3) throw unavailableRejection();
    };
    const onStart = vi.fn();
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onStart, onDone, onError });
    await vi.advanceTimersByTimeAsync(1000);

    expect(attempts).toBe(3);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('宽限窗口后仍不可用：归一为 TtsUnavailableError 且停止重试', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    pluginState.speakImpl = async () => {
      attempts += 1;
      throw unavailableRejection();
    };
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    await vi.advanceTimersByTimeAsync(6000);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(TtsUnavailableError);
    expect(onDone).not.toHaveBeenCalled();
    const attemptsAtError = attempts;
    await vi.advanceTimersByTimeAsync(2000);
    expect(attempts).toBe(attemptsAtError);
  });

  it('一般播报失败不重试：原始错误信息如实上报', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    pluginState.speakImpl = async () => {
      attempts += 1;
      throw new Error('引擎崩溃');
    };
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    await vi.advanceTimersByTimeAsync(1000);

    expect(attempts).toBe(1);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: '引擎崩溃' }));
  });

  it('utterance 被 stop 中断（vendored 插件 onStop 映射的 CANCELLED 拒绝）：归一为 TtsCancelledError 不弹错', async () => {
    vi.useFakeTimers();
    pluginState.speakImpl = async () => {
      throw stoppedRejection();
    };
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    await vi.advanceTimersByTimeAsync(1000);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(TtsCancelledError);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('宽限期间 cancel：不再回调任何 handler', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    pluginState.speakImpl = async () => {
      attempts += 1;
      throw unavailableRejection();
    };
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    await vi.advanceTimersByTimeAsync(0);
    engine.cancel();
    const attemptsAtCancel = attempts;
    await vi.advanceTimersByTimeAsync(6000);

    expect(attempts).toBe(attemptsAtCancel);
    expect(onError).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('pause 走 stop 降级：挂起回调被令牌拦截，resume 整块重播', async () => {
    vi.useFakeTimers();
    const deferreds: Array<() => void> = [];
    pluginState.speakImpl = () =>
      new Promise<void>((resolve) => {
        deferreds.push(resolve);
      });
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。世界。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    await vi.advanceTimersByTimeAsync(0); // 越过 loadPlugin，进入「播报中」
    engine.pause();
    expect(pluginState.stopCalls).toBe(1);

    deferreds[0]?.(); // 暂停后旧 speak 才决议：令牌已换代，不得推进队列
    await vi.advanceTimersByTimeAsync(0);
    expect(onDone).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();

    engine.resume();
    await vi.advanceTimersByTimeAsync(0); // resume 的重播越过 loadPlugin 到达桥接
    expect(pluginState.speakCalls).toBe(2); // 当前分块整块重播
    deferreds[1]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(onDone).toHaveBeenCalledTimes(1); // 重播完成后正常推进
  });

  it('插件尚未加载时 pause：挂起的 speakAsync 被中止，不会在暂停态播完整块', async () => {
    vi.useFakeTimers();
    pluginState.speakImpl = async () => undefined;
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    // 同步紧跟 pause：此刻 speakAsync 仍挂在 loadPlugin 上、this.plugin 还是 null
    engine.pause();
    await vi.advanceTimersByTimeAsync(1000);

    expect(pluginState.speakCalls).toBe(0); // 未到达桥接即被令牌拦截
    expect(onDone).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('对话语调（pitch）透传到系统 TTS：缺省为 1、对话块传 1.2', async () => {
    vi.useFakeTimers();
    const seen: Array<{ pitch?: number; rate?: number }> = [];
    pluginState.speakImpl = async (options) => {
      seen.push(options as { pitch?: number; rate?: number });
    };
    const engine = new NativeTtsEngine();

    const speakAndWait = async (text: string, pitch?: number) => {
      let done = false;
      engine.speak(text, { rate: 1, lang: 'zh-CN', pitch }, { onDone: () => { done = true; }, onError: () => { done = true; } });
      await vi.advanceTimersByTimeAsync(1000);
      expect(done).toBe(true);
    };
    // 顺序执行：第二次 speak 的令牌换代会淘汰尚在动态 import 中的前次调用
    await speakAndWait('旁白句。', undefined);
    await speakAndWait('“对话句。”', 1.2);

    expect(seen.map((o) => o.pitch)).toEqual([1, 1.2]);
  });

  it('播报级看门狗：plugin.speak 永不决议（桥/系统 TTS 丢失终态）→ 估算上限内补发终态', async () => {
    vi.useFakeTimers();
    // 永不决议：旧实现 await plugin.speak 永挂，编排器收不到任何终态
    pluginState.speakImpl = () => new Promise<void>(() => undefined);
    const onDone = vi.fn();
    const onError = vi.fn();
    const onStart = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError, onStart });
    await vi.advanceTimersByTimeAsync(0);
    expect(onStart).toHaveBeenCalledTimes(1); // eager onStart 已解除编排器 8s 看门狗

    // 窗口 = max(宽限 5s + 8s, 块长估算 2×(3字/4字每秒)=1.5s) = 13s：差 1ms 不触发
    await vi.advanceTimersByTimeAsync(12999);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0].message).toContain('系统语音');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('播报级看门狗：长块按块长/语速×2 估算窗口（200 字 1x ≈ 100s）', async () => {
    vi.useFakeTimers();
    pluginState.speakImpl = () => new Promise<void>(() => undefined);
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('字'.repeat(200), { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    // 窗口 = max(13s, 200/4×2×1000ms=100s) = 100s：99.999s 不触发，到点触发
    await vi.advanceTimersByTimeAsync(99999);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('播报级看门狗随 cancel 令牌失效：被取消的会话不补发终态', async () => {
    vi.useFakeTimers();
    pluginState.speakImpl = () => new Promise<void>(() => undefined);
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    await vi.advanceTimersByTimeAsync(0);
    engine.cancel();
    await vi.advanceTimersByTimeAsync(20000);

    expect(onError).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('终态幂等：看门狗补发 onError 后，迟到的 speak 正常决议不再二次回调（防编排器双推进跳块）', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve });
    pluginState.speakImpl = () => gate;
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    // 看门狗先到：13s 窗口（8s 地板 + 5s 宽限）补发 onError
    await vi.advanceTimersByTimeAsync(13000);
    expect(onError).toHaveBeenCalledTimes(1);
    // 迟到的真实决议到达（编排器段间停顿窗口内，token 未换代）
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(onDone).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('终态幂等：onDone 先到后，看门狗到点不再补发 onError', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve });
    pluginState.speakImpl = () => gate;
    const onDone = vi.fn();
    const onError = vi.fn();
    const engine = new NativeTtsEngine();

    engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    await vi.advanceTimersByTimeAsync(500);
    release();
    await vi.advanceTimersByTimeAsync(20000);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });
});
