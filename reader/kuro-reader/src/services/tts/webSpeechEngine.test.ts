import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TtsCancelledError } from './types';
import { WebSpeechEngine } from './webSpeechEngine';

/** 假 utterance：记录回调，由用例手动触发 onstart/onend/onerror（模拟内核时序） */
class FakeUtterance {
  text: string;
  rate = 1;
  pitch = 1;
  lang = '';
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

const spoken: FakeUtterance[] = [];
const synth = {
  speak: vi.fn((utterance: FakeUtterance) => { spoken.push(utterance); }),
  cancel: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
};

describe('WebSpeechEngine 播报级看门狗与终态幂等', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    spoken.length = 0;
    vi.clearAllMocks();
    vi.stubGlobal('speechSynthesis', synth);
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('起播后 onend 丢失：看门狗按窗口补发 onDone（短句 8s 地板）', () => {
    const onDone = vi.fn();
    const onError = vi.fn();
    new WebSpeechEngine().speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    spoken[0].onstart?.();
    vi.advanceTimersByTime(7999);
    expect(onDone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('终态幂等：看门狗补发 onDone 后，迟到的真实 onend 不再二次回调（防编排器双推进跳块）', () => {
    const onDone = vi.fn();
    const onError = vi.fn();
    new WebSpeechEngine().speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    spoken[0].onstart?.();
    vi.advanceTimersByTime(8000);
    expect(onDone).toHaveBeenCalledTimes(1);
    // 迟到 onend 落在编排器段间停顿窗口内（尚未发起下一块 speak，token 未换代）
    spoken[0].onend?.();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('终态幂等：看门狗补发 onDone 后，迟到的 onerror 不再追加终态', () => {
    const onDone = vi.fn();
    const onError = vi.fn();
    new WebSpeechEngine().speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    spoken[0].onstart?.();
    vi.advanceTimersByTime(8000);
    spoken[0].onerror?.({ error: 'synthesis-failed' });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('正常 onend 先到：看门狗被清除，到点不再补发', () => {
    const onDone = vi.fn();
    const onError = vi.fn();
    new WebSpeechEngine().speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    spoken[0].onstart?.();
    vi.advanceTimersByTime(1000);
    spoken[0].onend?.();
    vi.advanceTimersByTime(20000);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('中止类 onerror 归一为取消错误；同一次 speak 只上报一次', () => {
    const onDone = vi.fn();
    const onError = vi.fn();
    new WebSpeechEngine().speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    spoken[0].onstart?.();
    spoken[0].onerror?.({ error: 'interrupted' });
    spoken[0].onerror?.({ error: 'interrupted' });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBeInstanceOf(TtsCancelledError);
  });

  it('新一次 speak 换代：上一次 utterance 的迟到回调全部失效', () => {
    const onDoneA = vi.fn();
    const onDoneB = vi.fn();
    const engine = new WebSpeechEngine();
    engine.speak('甲。', { rate: 1, lang: 'zh-CN' }, { onDone: onDoneA, onError: vi.fn() });
    engine.speak('乙。', { rate: 1, lang: 'zh-CN' }, { onDone: onDoneB, onError: vi.fn() });
    spoken[0].onend?.();
    expect(onDoneA).not.toHaveBeenCalled();
    spoken[1].onend?.();
    expect(onDoneB).toHaveBeenCalledTimes(1);
  });
});
