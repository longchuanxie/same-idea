import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

import { useSpeech, splitSpeechChunks, splitSpeechChunksWithOffsets, blockWatchdogWindowMs } from '@/hooks/useSpeech'
import { collectSentenceEnds, CLAUSE_PAUSE_MS, PARAGRAPH_PAUSE_MS, SENTENCE_PAUSE_MS } from '@/services/tts/prosody'
import { noteTtsChunkStarted, setTtsHeartbeatMissedHandler } from '@/services/tts/ttsNotification'
import type { TtsEngine, TtsSpeakHandlers } from '@/services/tts/types'
import { useAppStore } from '@/stores/useAppStore'

/** 停顿推进等待：块尾停顿按倍速缩放（window = 档位 / rate，实现侧 Math.round），
 *  默认档 0.9x 下的实际窗口需按此换算——"档位-1ms 不推进"用例同理减 1 */
const pauseWindow = (ms: number) => Math.round(ms / 0.9)

// 兜底/无 Web Speech 场景会落到神经网络引擎：测试内一律让 piper 动态导入失败
vi.mock('@mintplex-labs/piper-tts-web', () => {
  throw new Error('piper unavailable in test env')
})

// 原生看门狗心跳/恢复回调只测 useSpeech 的接线契约，通道行为由 ttsNotification.test 覆盖
vi.mock('@/services/tts/ttsNotification', () => ({
  noteTtsChunkStarted: vi.fn(),
  setTtsHeartbeatMissedHandler: vi.fn(),
}))

// prepare 预合成契约用：resolveEngine 包装替换（fakeEngineRef.current 非空时注入假引擎，
// fakeResolveRef 可按 config 解析假引擎——server 签名/换引擎场景用；其余测试与既有
// 行为完全一致——isNeuralSupported 等导出透传 actual）
const { fakeEngineRef, fakeResolveRef, resetSingletonsMock } = vi.hoisted(() => ({
  fakeEngineRef: { current: null as TtsEngine | null },
  fakeResolveRef: { current: null as ((config: { engine: string; serverUrl: string; serverModel: string; serverVoice: string }) => TtsEngine | null) | null },
  resetSingletonsMock: { current: null as ((...args: unknown[]) => unknown) | null },
}))
vi.mock('@/services/tts/engineSelector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/tts/engineSelector')>()
  return {
    ...actual,
    resolveEngine: (config: Parameters<typeof actual.resolveEngine>[0]) => {
      if (fakeResolveRef.current) {
        const resolved = fakeResolveRef.current(config)
        if (resolved) return resolved
      }
      return fakeEngineRef.current ?? actual.resolveEngine(config)
    },
    resetTtsEngineSingletons: (...args: unknown[]) => {
      if (resetSingletonsMock.current) return resetSingletonsMock.current(...args)
      return actual.resetTtsEngineSingletons(...(args as []))
    },
  }
})

// Supertonic phase 判据可控（-2 构建态豁免用）；engineSelector 也从本模块取引擎类
const { supertonicPhase } = vi.hoisted(() => ({ supertonicPhase: { downloading: false } }))
vi.mock('@/services/tts/supertonicEngine', () => ({
  SupertonicEngine: class StubSupertonicEngine {
    readonly id = 'supertonic' as const
    readonly label = 'Supertonic'
    isAvailable = () => true
    speak = vi.fn()
    pause = vi.fn()
    resume = vi.fn()
    cancel = vi.fn()
    dispose = vi.fn()
  },
  isSupertonicDownloading: () => supertonicPhase.downloading,
  resetSupertonicEngineState: vi.fn(),
  setSupertonicVoice: vi.fn(),
  isSupertonicModelReady: vi.fn(async () => false),
  warmSupertonicModel: vi.fn(async () => undefined),
  subscribeSupertonicDownloadProgress: vi.fn(() => () => undefined),
  subscribeSupertonicWasmFallback: vi.fn(() => () => undefined),
  isSupertonicWasmProxyActive: vi.fn(() => false),
  SUPERTONIC_PROGRESS_INITIALIZING: -2,
  SUPERTONIC_VOICE_IDS: ['F1'],
  DEFAULT_SUPERTONIC_VOICE: 'F1',
}))


class FakeUtterance {
  text: string;
  rate = 1;
  pitch = 1;
  lang = '';
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

const spoken: FakeUtterance[] = [];
const synth = {
  speak: vi.fn((u: FakeUtterance) => spoken.push(u)),
  cancel: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
};

beforeEach(() => {
  spoken.length = 0;
  vi.clearAllMocks();
  // 倍速偏好持久化隔离：每例从默认档（0.9x）起步，不读上一例的落盘值
  localStorage.removeItem('kuro-reader-tts-rate');
  fakeEngineRef.current = null;
  fakeResolveRef.current = null;
  resetSingletonsMock.current = vi.fn();
  supertonicPhase.downloading = false;
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  useAppStore.getState().updateSettings({ ttsDialogueProsody: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 触发当前正在播放的 utterance 的自然结束 */
const finishCurrent = () => {
  const current = spoken[spoken.length - 1];
  current.onend?.();
};

describe('splitSpeechChunks', () => {
  it('splits by sentence boundaries and merges under limit', () => {
    const chunks = splitSpeechChunks('第一句。第二句！第三句？', 20);
    expect(chunks).toEqual(['第一句。第二句！第三句？']);
  });

  it('emits multiple chunks when text exceeds limit', () => {
    const sentence = '这是一段足够长的测试句子。';
    const text = sentence.repeat(30);
    const chunks = splitSpeechChunks(text, 200);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(200);
    }
    expect(chunks.join('')).toBe(text.replace(/\n/g, '\n'));
  });

  it('hard-splits a single overlong sentence', () => {
    const long = '字'.repeat(450);
    const chunks = splitSpeechChunks(long, 200);
    expect(chunks.map((c) => c.length)).toEqual([200, 200, 50]);
  });
})

describe('splitSpeechChunksWithOffsets', () => {
  it('produces offset chunks whose slices round-trip to the source text', () => {
    const text = '第一句。第二句！第三句？';
    const chunks = splitSpeechChunksWithOffsets(text, 20);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ start: 0, end: text.length });
    expect(text.slice(chunks[0].start, chunks[0].end)).toBe(chunks[0].text);
  });

  it('keeps exact offsets across merges, hard splits and whitespace', () => {
    const text = '甲。乙。\n\n丙丁戊己庚辛壬癸。';
    const chunks = splitSpeechChunksWithOffsets(text, 6);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(text.slice(chunk.start, chunk.end)).toBe(chunk.text);
      expect(chunk.text.length).toBeLessThanOrEqual(6);
    }
    // 分块按原文顺序衔接（允许块间跳过空白，但不得重叠或乱序）
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].start).toBeGreaterThanOrEqual(chunks[i - 1].end);
    }
  });

  it('hard-splits a single overlong sentence with contiguous offsets', () => {
    const long = '字'.repeat(450);
    const chunks = splitSpeechChunksWithOffsets(long, 200);
    expect(chunks.map((c) => c.end - c.start)).toEqual([200, 200, 50]);
    expect(chunks.map((c) => [c.start, c.end])).toEqual([[0, 200], [200, 400], [400, 450]]);
  });

  it('returns empty for blank text', () => {
    expect(splitSpeechChunksWithOffsets('  \n  ')).toEqual([]);
  });

  it('分块不跨硬边界：边界两侧各自合并，偏移仍逐字符对应', () => {
    const text = '第一句。第二句。第三句。第四句。'; // 每句 4 字，句末边界 4/8/12/16
    const clean = splitSpeechChunksWithOffsets(text, 200, [8]);
    expect(clean.map((chunk) => [chunk.start, chunk.end])).toEqual([[0, 8], [8, 16]]);
    const midSentence = splitSpeechChunksWithOffsets(text, 200, [10]);
    expect(midSentence.map((chunk) => [chunk.start, chunk.end])).toEqual([[0, 10], [10, 16]]);
    for (const chunk of [...clean, ...midSentence]) {
      expect(chunk.text).toBe(text.slice(chunk.start, chunk.end));
    }
  });

  it('硬边界落在无标点长句中：按边界硬切，不等满 maxLength', () => {
    const text = '甲'.repeat(90) + '乙'.repeat(60); // 150 字无句读，无边界时本会是一整块
    const chunks = splitSpeechChunksWithOffsets(text, 200, [90]);
    expect(chunks.map((chunk) => [chunk.start, chunk.end])).toEqual([[0, 90], [90, 150]]);
  });

  it('零/负/越界/重复的硬边界被忽略，不产生空分块', () => {
    const text = '第一句。第二句。第三句。'; // 12 字，句末边界 4/8/12
    const chunks = splitSpeechChunksWithOffsets(text, 200, [0, -5, 4, 4, 999]);
    expect(chunks.map((chunk) => [chunk.start, chunk.end])).toEqual([[0, 4], [4, 12]]);
    for (const chunk of chunks) {
      expect(chunk.text).toBe(text.slice(chunk.start, chunk.end));
    }
  });

  it('不传硬边界时行为与旧版一致（按句合并）', () => {
    const text = '第一句。第二句。第三句。';
    expect(splitSpeechChunksWithOffsets(text, 200, [])).toEqual(splitSpeechChunksWithOffsets(text, 200));
    expect(splitSpeechChunksWithOffsets(text, 200).map((chunk) => chunk.start)).toEqual([0]);
  });

  it('逗号长句（软边界贪心兜底）：切块点全部落在软边界后，收口块取子句停顿档', () => {
    const unit = '甲乙丙丁戊己庚辛壬癸子丑，'; // 12 字子句 + 软边界
    const text = unit.repeat(20) + '结尾。'; // 263 字无强边界 → 超长句
    const chunks = splitSpeechChunksWithOffsets(text, 200);
    // 贪心阈值 0.6×200=120：首个软边界收口在第 10 个子句尾（130 字处）
    expect(chunks.map((chunk) => [chunk.start, chunk.end])).toEqual([[0, 130], [130, 263]]);
    for (const chunk of chunks) {
      expect(chunk.end - chunk.start).toBeLessThanOrEqual(200);
      expect(text.slice(chunk.start, chunk.end)).toBe(chunk.text);
      // 无块在非标点字符处起/止（块尾均为标点收口）
      expect(/[，。]/.test(chunk.text[chunk.text.length - 1])).toBe(true);
    }
    expect(chunks[0].pauseAfterMs).toBe(CLAUSE_PAUSE_MS);
    expect(chunks[1].pauseAfterMs).toBe(SENTENCE_PAUSE_MS);
  });

  it('段落 \\n\\n：长段不混块且段末块取段间停顿档', () => {
    const longPara1 = '甲'.repeat(60) + '。';
    const longPara2 = '乙'.repeat(60) + '。';
    const text = longPara1 + '\n\n' + longPara2;
    const chunks = splitSpeechChunksWithOffsets(text, 200);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].text).toBe(longPara1 + '\n\n'); // 块不跨段
    expect(chunks[0].pauseAfterMs).toBe(PARAGRAPH_PAUSE_MS);
    expect(chunks[1].text).toBe(longPara2);
    expect(chunks[1].pauseAfterMs).toBe(SENTENCE_PAUSE_MS);
  });

  it('短段连排（对话密集章）：跨段合并、块中 \\n 保留、偏移回传不变式保持', () => {
    const text = '“你好。”\n“我走了。”\n“再见。”';
    const chunks = splitSpeechChunksWithOffsets(text, 200);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toBe(text);
    expect(chunks[0].text.includes('\n')).toBe(true); // 段间 \n 保留送引擎
    expect(text.slice(chunks[0].start, chunks[0].end)).toBe(chunks[0].text);
    expect(chunks[0].dialogue).toBe(true);
  });

  it('对话段末块的段间停顿档：被过滤的段尾 \\n 不丢档', () => {
    // 段末块为对话（“再见。”尾随 \n 被空白过滤剥离）→ 段末档由块间空白补判
    const text = '“你好。”\n“再见。”\n他说完就走了。';
    const chunks = splitSpeechChunksWithOffsets(text, 200);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].text).toBe('“你好。”\n“再见。”');
    expect(chunks[0].pauseAfterMs).toBe(PARAGRAPH_PAUSE_MS);
  });

  it('半角句点/冒号后随空白才切：3.14 / v1.2.3 / 12:30 不产句边界', () => {
    expect(collectSentenceEnds('3.14')).toEqual([]);
    expect(collectSentenceEnds('v1.2.3')).toEqual([]);
    expect(collectSentenceEnds('12:30')).toEqual([]);
    expect(collectSentenceEnds('Hello world. Next')).toEqual([12]); // '.' 后随空格 → 边界
    expect(collectSentenceEnds('a; b')).toEqual([2]); // 半角分号照切
    expect(collectSentenceEnds('他说: 走吧。')).toEqual([3, 7]); // ':' 后随空格 → 边界
  });

  it('半角句点/冒号条件边界参与切分', () => {
    const chunks = splitSpeechChunksWithOffsets('It is done. Next one: ready.', 15);
    expect(chunks.map((c) => c.text)).toEqual(['It is done.', ' Next one:', ' ready.']);
    expect(chunks[0].pauseAfterMs).toBe(SENTENCE_PAUSE_MS);
    for (const chunk of chunks) {
      expect(chunk.text).toBe('It is done. Next one: ready.'.slice(chunk.start, chunk.end));
    }
  });

  it('尾随闭引号吸收：首句元含闭引号完整收口', () => {
    const chunks = splitSpeechChunksWithOffsets('他说：“走。”然后离开了。', 200);
    expect(chunks.map((c) => c.text)).toEqual(['他说：“走。”', '然后离开了。']);
    // 闭引号吸收后按引号内句号判句读档
    expect(chunks[0].pauseAfterMs).toBe(SENTENCE_PAUSE_MS);
  });

  it('均分切点保护：不在 …… 中间下刀，块长只减不增（≤maxLength 不变式）', () => {
    const text = '字'.repeat(59) + '……' + '字'.repeat(200);
    const chunks = splitSpeechChunksWithOffsets(text, 60);
    for (const chunk of chunks) {
      expect(chunk.end - chunk.start).toBeLessThanOrEqual(60);
      expect(chunk.text).toBe(text.slice(chunk.start, chunk.end));
    }
    // 首块退到省略号首字符之前，不悬挂组合标点前半结尾
    expect(chunks[0].text).toBe('字'.repeat(59));
    expect(chunks.map((c) => c.text).join('')).toBe(text);
  });

  it('均分切点词保护：1926 / TTS 词中不下刀', () => {
    const isAlnum = (ch: string | undefined) => ch != null && /[0-9A-Za-z]/.test(ch);
    for (const text of ['字'.repeat(197) + '1926' + '字'.repeat(19), '字'.repeat(198) + 'TTS' + '字'.repeat(19)]) {
      const chunks = splitSpeechChunksWithOffsets(text, 200);
      for (let i = 0; i < chunks.length; i++) {
        expect(text.slice(chunks[i].start, chunks[i].end)).toBe(chunks[i].text);
        if (i < chunks.length - 1) {
          // 切块起止点两侧不同时为 [0-9A-Za-z]
          expect(isAlnum(text[chunks[i].end - 1]) && isAlnum(text[chunks[i].end])).toBe(false);
        }
      }
    }
  });

  it('speechText 恒写：词条替换 + 尾部空白恒 trim，原文 text/偏移不受影响', () => {
    const text = '银行很大' + '甲'.repeat(60) + '。\n\n' + '音乐响起' + '乙'.repeat(60) + '。';
    const chunks = splitSpeechChunksWithOffsets(text, 200);
    expect(chunks).toHaveLength(2); // 两段均 ≥48 字：不跨段合并
    for (const chunk of chunks) {
      expect(chunk.speechText).toBeDefined();
      expect(chunk.speechText).not.toMatch(/\s+$/); // 送引擎文本恒无尾随空白（含段末块）
      expect(text.slice(chunk.start, chunk.end)).toBe(chunk.text); // 原文不变式
    }
    expect(chunks[0].text.endsWith('\n\n')).toBe(true); // 段末块原文保留 \n
    expect(chunks[0].speechText).toBe('银航很大' + '甲'.repeat(60) + '。'); // 词条替换 + trim
    expect(chunks[1].speechText).toBe('音越响起' + '乙'.repeat(60) + '。');
    expect(chunks[0].pauseAfterMs).toBe(PARAGRAPH_PAUSE_MS);
  });

  it('对话密集章块数对齐现状：短段连排不因段落边界膨胀（验收锚 +0-30%）', () => {
    // 60 段 10-30 字（2/3 对话、1/3 旁白交替），段间 \n——对话密集章典型形态
    const parts: string[] = [];
    for (let i = 0; i < 60; i++) {
      const len = 10 + (i % 21);
      if (i % 3 === 2) parts.push(('他数着台阶往山上走，一步一步地数。' + '山水风云雨雪霜露').repeat(3).slice(0, len));
      else parts.push(('“你到底去不去？”' + '快说啊别磨蹭').slice(0, len));
    }
    const text = parts.join('\n');
    const chunks = splitSpeechChunksWithOffsets(text, 200);
    // 旧实现（无段落边界处理）实测 40 块；短段豁免使块数不高于该锚的 +30%
    expect(chunks.length).toBeLessThanOrEqual(Math.ceil(40 * 1.3));
    for (const chunk of chunks) {
      expect(chunk.end - chunk.start).toBeLessThanOrEqual(200);
      expect(text.slice(chunk.start, chunk.end)).toBe(chunk.text);
    }
  });
})

describe('splitSpeechChunks (compat wrapper)', () => {
  it('maps offset chunks to plain texts', () => {
    expect(splitSpeechChunks('第一句。第二句！第三句？', 20)).toEqual(['第一句。第二句！第三句？']);
  });
})

describe('useSpeech', () => {
  it('reports supported when speechSynthesis exists', () => {
    const { result } = renderHook(() => useSpeech());
    expect(result.current.supported).toBe(true);
  });

  it('每分块起播上报原生看门狗心跳，stop 拆卸恢复回调', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      act(() => result.current.start('甲'.repeat(199) + '。乙丙。'));
      expect(noteTtsChunkStarted).toHaveBeenCalledTimes(1);

      act(() => finishCurrent());
      // 首块句号尾：句读停顿窗口内不推进
      expect(noteTtsChunkStarted).toHaveBeenCalledTimes(1);
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));
      expect(noteTtsChunkStarted).toHaveBeenCalledTimes(2);

      // 恢复回调在 start 时挂载
      expect(setTtsHeartbeatMissedHandler).toHaveBeenCalled();
      const registered = vi.mocked(setTtsHeartbeatMissedHandler).mock.calls.at(-1)?.[0];
      expect(typeof registered).toBe('function');

      act(() => result.current.stop());
      expect(vi.mocked(setTtsHeartbeatMissedHandler).mock.calls.at(-1)?.[0]).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('心跳超时恢复回调重播当前分块（挂起链的注入踹活路径）', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      const before = spoken.length;
      act(() => result.current.start('甲'.repeat(199) + '。乙丙。'));
      // 块 1 完成（句读停顿窗口）→ 停顿走完进块 2
      act(() => finishCurrent());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));
      expect(spoken).toHaveLength(before + 2);

      const recover = vi.mocked(setTtsHeartbeatMissedHandler).mock.calls.at(-1)?.[0] as () => boolean;
      // 模拟 Chromium 挂起后原生注入：调度链死在块 2 → 回调重播块 2
      let alive = false as boolean;
      act(() => { alive = recover(); });
      expect(alive).toBe(true);
      expect(spoken).toHaveLength(before + 3);
      expect(spoken.at(-1)?.text).toBe('乙丙。');
    } finally {
      vi.useRealTimers();
    }
  });

  it('暂停/已停态恢复回调返回 false，不重播', () => {
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('第一句。第二句。'));
    act(() => result.current.pause());
    const recover = vi.mocked(setTtsHeartbeatMissedHandler).mock.calls.at(-1)?.[0] as () => boolean;
    const before = spoken.length;
    expect(recover()).toBe(false);
    expect(spoken).toHaveLength(before);
  });

  it('对话块以略高音调朗读，旁白块默认音调（韵律区分）', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      // 前块全引号对话、后块旁白
      act(() => result.current.start('“今天天气真好。”他说。他走了出去。'));
      expect(spoken[0].pitch).toBeGreaterThan(1);
      act(() => finishCurrent());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS))); // 对话块尾闭引号吸收后按句号档
      expect(spoken[1].pitch).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('关闭对话语调区分后全部按旁白音调', () => {
    useAppStore.getState().updateSettings({ ttsDialogueProsody: false });
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('“今天天气真好。”他说。'));
    expect(spoken[0].pitch).toBe(1);
  });

  it('块尾省略号的戏剧停顿：延迟推进下一块（档位-1ms 不推进）', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      act(() => result.current.start('他欲言又止……他走了出去。'));
      expect(spoken).toHaveLength(1);
      // 省略号块播完：600ms 戏剧档停顿窗口内不推进（窗口-1ms 也不推进）
      act(() => finishCurrent());
      expect(spoken).toHaveLength(1);
      act(() => vi.advanceTimersByTime(pauseWindow(600) - 1));
      expect(spoken).toHaveLength(1);
      act(() => vi.advanceTimersByTime(1));
      expect(spoken).toHaveLength(2);
      // 句号块播完：句读档停顿后收尾（末块停顿走完才 onFinished）
      act(() => finishCurrent());
      expect(spoken).toHaveLength(2);
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS) - 1));
      expect(result.current.speaking).toBe(true);
      act(() => vi.advanceTimersByTime(1));
      expect(result.current.speaking).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('软边界收口块取子句停顿档（120ms 档位-1ms 不推进）', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      const unit = '甲乙丙丁戊己庚辛壬癸子丑，';
      act(() => result.current.start(unit.repeat(20) + '结尾。'));
      expect(spoken).toHaveLength(1);
      expect(spoken[0].text.endsWith('，')).toBe(true);
      act(() => finishCurrent());
      act(() => vi.advanceTimersByTime(pauseWindow(CLAUSE_PAUSE_MS) - 1));
      expect(spoken).toHaveLength(1);
      act(() => vi.advanceTimersByTime(1));
      expect(spoken).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('停顿随倍速缩放：2x 时 600ms 戏剧档 → 300ms 窗口', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      act(() => result.current.start('他欲言又止……他走了出去。'));
      act(() => result.current.cycleRate()); // 0.9 → 1（重播当前块）
      act(() => result.current.cycleRate()); // 1.25
      act(() => result.current.cycleRate()); // 1.5
      act(() => result.current.cycleRate()); // 2
      const restarts = spoken.length; // 每次倍速切换重播当前块各入队一条
      act(() => finishCurrent());
      act(() => vi.advanceTimersByTime(299)); // 600/2 = 300，差 1ms 不推进
      expect(spoken).toHaveLength(restarts);
      act(() => vi.advanceTimersByTime(1));
      expect(spoken).toHaveLength(restarts + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('start speaks the first chunk and marks speaking', () => {
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('第一句。第二句。'));
    expect(synth.cancel).toHaveBeenCalled();
    expect(spoken).toHaveLength(1);
    expect(result.current.speaking).toBe(true);
    expect(result.current.paused).toBe(false);
  });

  it('chains chunks via onend and fires onFinished after the last one', () => {
    vi.useFakeTimers();
    try {
      const onFinished = vi.fn();
      const { result } = renderHook(() => useSpeech(onFinished));
      // 486 字 → 拆为 3 个分块（200/200/86），每块句号尾 → 块间 300ms 句读停顿
      act(() => result.current.start('甲。乙。丙。'.repeat(81)));
      expect(spoken).toHaveLength(1);

      act(() => finishCurrent());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS) - 1));
      expect(spoken).toHaveLength(1);
      act(() => vi.advanceTimersByTime(1));
      expect(spoken).toHaveLength(2);
      act(() => finishCurrent());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));
      expect(spoken).toHaveLength(3);
      expect(onFinished).not.toHaveBeenCalled();
      act(() => finishCurrent());
      expect(onFinished).not.toHaveBeenCalled(); // 末块句号尾仍有句读停顿
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));

      expect(onFinished).toHaveBeenCalledTimes(1);
      expect(result.current.speaking).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('exposes currentChunkRange/chunkCount matching the actual utterance text', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      // 首句 200 字占满一个分块，第二句独立成块
      act(() => result.current.start('甲'.repeat(199) + '。乙丙。'));

      expect(result.current.chunkCount).toBe(2);
      expect(result.current.currentChunkRange).toEqual({ start: 0, end: 200 });
      expect(spoken[0].text).toBe('甲'.repeat(199) + '。');

      act(() => finishCurrent());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));
      expect(result.current.currentIndex).toBe(1);
      expect(result.current.currentChunkRange).toEqual({ start: 200, end: 203 });
      expect(spoken[1].text).toBe('乙丙。');

      act(() => finishCurrent());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));
      expect(result.current.speaking).toBe(false);
      expect(result.current.currentChunkRange).toBeNull();
      expect(result.current.chunkCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('adds baseOffset to currentChunkRange for mid-chapter starts', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      act(() => result.current.start('甲'.repeat(199) + '。乙丙。', 100));

      expect(result.current.currentChunkRange).toEqual({ start: 100, end: 300 });
      expect(spoken[0].text).toBe('甲'.repeat(199) + '。');

      act(() => finishCurrent());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));
      expect(result.current.currentChunkRange).toEqual({ start: 300, end: 303 });
      expect(spoken[1].text).toBe('乙丙。');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stop clears currentChunkRange/chunkCount for highlight teardown', () => {
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('甲。乙。'));
    expect(result.current.currentChunkRange).not.toBeNull();

    act(() => result.current.stop());
    expect(result.current.currentChunkRange).toBeNull();
    expect(result.current.chunkCount).toBe(0);
    expect(result.current.currentIndex).toBeNull();
  });

  it('stop invalidates the session: stale onend does not advance', () => {
    const onFinished = vi.fn();
    const { result } = renderHook(() => useSpeech(onFinished));
    act(() => result.current.start('甲。乙。'));
    const stale = spoken[spoken.length - 1];

    act(() => result.current.stop());
    expect(result.current.speaking).toBe(false);
    expect(spoken).toHaveLength(1);

    act(() => stale.onend?.());
    // 会话已失效：不推进队列、不触发完成回调
    expect(spoken).toHaveLength(1);
    expect(onFinished).not.toHaveBeenCalled();
  });

  it('pause and resume delegate to speechSynthesis', () => {
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('正文。'));

    act(() => result.current.pause());
    expect(synth.pause).toHaveBeenCalled();
    expect(result.current.paused).toBe(true);

    act(() => result.current.resume());
    expect(synth.resume).toHaveBeenCalled();
    expect(result.current.paused).toBe(false);
  });

  it('暂停挂起当前块，恢复后块结束仍续播下一块（onend 迟到不丢）', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      // 486 字 → 拆为 3 个分块（与链式用例同款文本）
      act(() => result.current.start('甲。乙。丙。'.repeat(81)));
      expect(spoken).toHaveLength(1);
      const first = spoken[0];

      act(() => result.current.pause());
      // 真实引擎语义：暂停期间 onend 不送达
      act(() => result.current.resume());
      // 恢复后当前块播完 → onend 迟到送达 → 句读停顿窗口 → 下一块
      act(() => first.onend?.());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));

      expect(spoken).toHaveLength(2);
      expect(result.current.speaking).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('单块暂停恢复后播完仍触发 onFinished', () => {
    vi.useFakeTimers();
    try {
      const onFinished = vi.fn();
      const { result } = renderHook(() => useSpeech(onFinished));
      act(() => result.current.start('甲。'));
      const first = spoken[0];

      act(() => result.current.pause());
      act(() => result.current.resume());
      act(() => first.onend?.());
      expect(onFinished).not.toHaveBeenCalled(); // 末块句读停顿窗口
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));

      expect(onFinished).toHaveBeenCalledTimes(1);
      expect(result.current.speaking).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('停顿窗口内 pause：不推进下一块，resume 补推', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      act(() => result.current.start('他欲言又止……他走了。'));
      act(() => finishCurrent()); // 600ms 戏剧停顿窗口
      act(() => result.current.pause()); // 接管挂起定时器
      expect(result.current.paused).toBe(true);

      act(() => vi.advanceTimersByTime(60000)); // 超窗口也不推进（定时器已被接管）
      expect(spoken).toHaveLength(1);
      expect(result.current.paused).toBe(true);

      act(() => result.current.resume()); // 补推下一块（引擎无可恢复对象）
      expect(spoken).toHaveLength(2);
      expect(spoken[1].text).toBe('他走了。');
      expect(result.current.paused).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('停顿窗口内 pause→stop→start：无 pendingAdvance 残留（不重播/不跳块）', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      act(() => result.current.start('他欲言又止……乙。'));
      act(() => finishCurrent());
      act(() => result.current.pause());
      act(() => result.current.stop());
      act(() => result.current.start('丙句。丁句。'));
      expect(spoken.at(-1)?.text).toBe('丙句。丁句。');

      // 残留会让 resume 走补推重播当前块；正常应走引擎恢复路径（spoken 不变）
      const before = spoken.length;
      act(() => result.current.pause());
      act(() => result.current.resume());
      expect(synth.resume).toHaveBeenCalled();
      expect(spoken).toHaveLength(before);

      act(() => finishCurrent());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));
      expect(result.current.speaking).toBe(false); // 单块正常收尾，无跳块
    } finally {
      vi.useRealTimers();
    }
  });

  it('停顿窗口内 pause→cycleRate→resume：直接以新倍速推进下一块', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSpeech());
      act(() => result.current.start('他欲言又止……他走了。'));
      act(() => finishCurrent()); // 600ms 窗口
      act(() => result.current.pause());
      act(() => result.current.cycleRate()); // 0.9 → 1，置 pendingRateRestart
      act(() => result.current.resume()); // 补推路径消费 pendingRateRestart：直接以新倍速推进
      expect(spoken).toHaveLength(2);
      expect(spoken[1].rate).toBe(1);
      expect(result.current.paused).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('暂停中切倍速不出声，resume 以新倍速重播当前块', () => {
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('甲。乙。'));
    const before = spoken.length;

    act(() => result.current.pause());
    act(() => result.current.cycleRate());
    // 暂停中不出声：不重建 utterance、保持暂停态
    expect(spoken.length).toBe(before);
    expect(result.current.paused).toBe(true);
    expect(result.current.rate).toBe(1);

    act(() => result.current.resume());
    // resume 以新倍速重播当前块：新 utterance 立即入队（cancel 内部的
    // synth.resume 解冻不在此断言——那是 WebSpeech 的既有 workaround）
    expect(spoken.length).toBe(before + 1);
    expect(spoken[spoken.length - 1].rate).toBe(1);
    expect(result.current.paused).toBe(false);
  });

  it('默认倍速 0.9x（听书舒适档）；cycleRate 落盘，下次会话续用', () => {
    const first = renderHook(() => useSpeech());
    expect(first.result.current.rate).toBe(0.9);
    act(() => first.result.current.cycleRate());
    expect(localStorage.getItem('kuro-reader-tts-rate')).toBe('1');
    first.unmount();

    // 新会话从落盘值起步，循环序也在档位表内继续
    const second = renderHook(() => useSpeech());
    expect(second.result.current.rate).toBe(1);
    act(() => second.result.current.cycleRate());
    expect(second.result.current.rate).toBe(1.25);
    second.unmount();
  });

  it('非法落盘值回落默认档', () => {
    localStorage.setItem('kuro-reader-tts-rate', '3.7');
    const { result } = renderHook(() => useSpeech());
    expect(result.current.rate).toBe(0.9);
  });

  it('cycleRate rotates rates and restarts current chunk', () => {
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('甲。乙。'));
    const before = spoken.length;

    act(() => result.current.cycleRate());
    expect(result.current.rate).toBe(1);
    // 重启当前分块：新 utterance 入队
    expect(spoken.length).toBe(before + 1);
    expect(spoken[spoken.length - 1].rate).toBe(1);
  });

  it('多音字纠音：送引擎文本为替换串，高亮范围仍是原文偏移', () => {
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('银行很大。第二句。'));
    // 送引擎文本：词条命中替换（speechText）
    expect(spoken[0].text).toBe('银航很大。第二句。');
    // 高亮链路：currentChunkRange 仍指原文区间
    expect(result.current.currentChunkRange).toEqual({ start: 0, end: 9 });
  });

  it('falls through to the neural engine and surfaces its failure without speechSynthesis', async () => {
    vi.unstubAllGlobals();
    const onError = vi.fn();
    const { result } = renderHook(() => useSpeech(undefined, onError));
    // 神经网络引擎在浏览器环境恒可用：支持位不受 speechSynthesis 缺失影响
    expect(result.current.supported).toBe(true);
    act(() => result.current.start('正文。'));
    // auto 链落到神经网络，测试内 piper 导入失败 → 错误如实上报
    await act(async () => {
      await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    });
    expect(result.current.speaking).toBe(false);
    expect(result.current.engineLabel).toBe('神经网络');
  });

  it('switches to neural with a notice when the system voice never starts', async () => {
    vi.useFakeTimers();
    try {
      const onNotice = vi.fn();
      const onError = vi.fn();
      const { result } = renderHook(() => useSpeech(undefined, onError, onNotice));
      act(() => result.current.start('正文。'));
      expect(spoken).toHaveLength(1);

      // 浏览器语音入队后始终不 onstart（部分内核静默哑火）：看门狗到点兜底换神经网络
      act(() => vi.advanceTimersByTime(8000));
      expect(onNotice).toHaveBeenCalledTimes(1);
      expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('浏览器语音'));
      expect(result.current.engineLabel).toBe('神经网络');
      expect(result.current.speaking).toBe(true);

      // 兜底引擎（测试内 piper 不可用）失败后如实上报，且不再二次兜底
      await act(async () => {
        await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
      });
      expect(onNotice).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops and reports engine errors via onError without fallback for explicit server setting', () => {
    const onError = vi.fn();
    act(() => {
      useAppStore.getState().updateSettings({ ttsEngine: 'server' });
    });
    const { result } = renderHook(() => useSpeech(undefined, onError));
    act(() => result.current.start('正文。'));
    const utterance = spoken[spoken.length - 1];

    act(() => utterance.onerror?.({ error: 'not-supported' }));
    // 显式指定自定义服务（未配置地址时解析为浏览器语音）不兜底：调参场景失败应如实上报
    expect(result.current.speaking).toBe(false);
    expect(result.current.currentChunkRange).toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('浏览器语音'));

    act(() => {
      useAppStore.getState().updateSettings({ ttsEngine: 'auto' });
    });
  });

  it('exposes the engine label and keeps fallback to browser voice for unconfigured server', () => {
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('甲。乙。'));
    expect(result.current.engineLabel).toBe('浏览器语音');

    // 切到未配置地址的自定义服务 → 回退浏览器语音(同一引擎),不打断当前播报
    act(() => {
      useAppStore.getState().updateSettings({ ttsEngine: 'server' });
    });
    expect(spoken).toHaveLength(1);
    expect(result.current.engineLabel).toBe('浏览器语音');

    act(() => {
      useAppStore.getState().updateSettings({ ttsEngine: 'auto' });
    });
    act(() => result.current.stop());
  });
})

describe('useSpeech prepare 预合成契约（注入带 prepare 的假引擎）', () => {
  /** 假引擎：speak 记录入参（可手动触发 onDone），prepare 为 spy */
  const makeFakeEngine = () => ({
    id: 'system' as const,
    label: '假引擎',
    isAvailable: () => true,
    speak: vi.fn(),
    prepare: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    dispose: vi.fn(),
  });

  it('prepare 与 speak 收到同一 speechText 替换串（预合成缓存命中前提）', () => {
    vi.useFakeTimers();
    try {
      const engine = makeFakeEngine();
      fakeEngineRef.current = engine as unknown as TtsEngine;
      const { result } = renderHook(() => useSpeech());
      // 块 1 = '银行很大。'（词条命中），块 2 = '乙×196。丙。'（未命中）
      act(() => result.current.start('银行很大。' + '乙'.repeat(196) + '。丙。'));

      expect(engine.speak).toHaveBeenCalledTimes(1);
      expect(engine.speak.mock.calls[0][0]).toBe('银航很大。'); // 送引擎文本为替换串
      expect(engine.prepare).toHaveBeenCalledTimes(1);
      const [preparedText] = engine.prepare.mock.calls[0];
      expect(preparedText).toBe('乙'.repeat(196) + '。丙。');

      // 推进到第二块：speak 收到与 prepare 逐字节相同的字符串
      const handlers = engine.speak.mock.calls[0][2] as TtsSpeakHandlers;
      act(() => handlers.onDone());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));
      expect(engine.speak).toHaveBeenCalledTimes(2);
      expect(engine.speak.mock.calls[1][0]).toBe(preparedText);
    } finally {
      fakeEngineRef.current = null;
      vi.useRealTimers();
    }
  });
})

describe('useSpeech 块终态看门狗与 poke 分级（挂死解堵）', () => {
  it('blockWatchdogWindowMs：慢档按语速放宽、快档不收窄、非法语速按 1x', () => {
    expect(blockWatchdogWindowMs(60000, 1)).toBe(60000);
    expect(blockWatchdogWindowMs(60000, 0.9)).toBe(66667);
    expect(blockWatchdogWindowMs(60000, 0.75)).toBe(80000);
    expect(blockWatchdogWindowMs(60000, 2)).toBe(60000);
    expect(blockWatchdogWindowMs(60000, Number.NaN)).toBe(60000);
    expect(blockWatchdogWindowMs(60000, 0)).toBe(60000);
    expect(blockWatchdogWindowMs(60000, -1)).toBe(60000);
  });

  /** 假合成引擎：speak 只记录（终态缺席用），可注入 setRate/手动回调 */
  const makeSynthEngine = (overrides: Record<string, unknown> = {}) => {
    const handlersLog: TtsSpeakHandlers[] = [];
    const engine = {
      id: 'neural',
      label: '神经网络',
      isAvailable: () => true,
      speak: vi.fn((_text: string, _ctx: unknown, handlers: TtsSpeakHandlers) => {
        handlersLog.push(handlers);
      }),
      pause: vi.fn(),
      resume: vi.fn(),
      cancel: vi.fn(),
      dispose: vi.fn(),
      ...overrides,
    } as unknown as TtsEngine;
    return { engine, handlersLog };
  };

  it('非 phase 死队列（模型就绪、speak 永不回调且无进度）→ piper 60s 窗口内解堵：reset 单例 + 如实上报', () => {
    vi.useFakeTimers();
    try {
      // 基准窗口按 1x 标定（慢档放宽另测）
      localStorage.setItem('kuro-reader-tts-rate', '1');
      const onError = vi.fn();
      const { engine } = makeSynthEngine();
      fakeEngineRef.current = engine;
      const { result } = renderHook(() => useSpeech(undefined, onError));
      act(() => result.current.start('正文。'));
      expect(engine.speak).toHaveBeenCalledTimes(1);

      // 60s 窗口差 1ms 不触发
      act(() => vi.advanceTimersByTime(59999));
      expect(onError).not.toHaveBeenCalled();
      expect(result.current.speaking).toBe(true);
      // 到点：解堵（引擎单例重置）+ 显式 neural 语境不静默兜底 → haltWithError
      act(() => vi.advanceTimersByTime(1));
      expect(onError).toHaveBeenCalledTimes(1);
      expect(result.current.speaking).toBe(false);
      expect(resetSingletonsMock.current).toHaveBeenCalledTimes(1);
    } finally {
      fakeEngineRef.current = null;
      vi.useRealTimers();
    }
  });

  it('慢档放宽窗口：0.75x 下 200 字块光播放≈59s，60s 基准窗口 ÷ 语速 = 80s，正常播放不被误杀', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem('kuro-reader-tts-rate', '0.75');
      const onError = vi.fn();
      const { engine } = makeSynthEngine();
      fakeEngineRef.current = engine;
      const { result } = renderHook(() => useSpeech(undefined, onError));
      act(() => result.current.start('正文。'));
      // 旧实现在 60s 即误杀；放宽后 79999ms 仍在合法播放窗口内
      act(() => vi.advanceTimersByTime(79999));
      expect(onError).not.toHaveBeenCalled();
      expect(result.current.speaking).toBe(true);
      expect(resetSingletonsMock.current).not.toHaveBeenCalled();
      // 真停滞仍会在放宽后的窗口到点解堵
      act(() => vi.advanceTimersByTime(1));
      expect(onError).toHaveBeenCalledTimes(1);
      expect(resetSingletonsMock.current).toHaveBeenCalledTimes(1);
    } finally {
      fakeEngineRef.current = null;
      vi.useRealTimers();
    }
  });

  it('phase 到点复查：布防后才进入合法长静默 → 到点顺延不误杀；phase 结束后再停滞一窗才解堵', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem('kuro-reader-tts-rate', '1');
      const onError = vi.fn();
      const { engine } = makeSynthEngine({ id: 'supertonic', label: 'Supertonic' });
      fakeEngineRef.current = engine;
      const { result } = renderHook(() => useSpeech(undefined, onError));
      // 布防时不在 phase → 武装 180s 窗口
      act(() => result.current.start('正文。'));
      // 窗口中途引擎进入管线构建（惰性建会话类场景）
      act(() => vi.advanceTimersByTime(100000));
      supertonicPhase.downloading = true;
      // 旧实现只在布防点查 phase → 180s 到点即误杀合法构建；修复后到点复查、顺延
      act(() => vi.advanceTimersByTime(80000));
      expect(onError).not.toHaveBeenCalled();
      expect(resetSingletonsMock.current).not.toHaveBeenCalled();
      expect(result.current.speaking).toBe(true);
      // phase 结束后真停滞：顺延的窗口到点照常解堵
      supertonicPhase.downloading = false;
      act(() => vi.advanceTimersByTime(180000));
      expect(resetSingletonsMock.current).toHaveBeenCalledTimes(1);
    } finally {
      fakeEngineRef.current = null;
      supertonicPhase.downloading = false;
      vi.useRealTimers();
    }
  });

  it('phase 豁免：Supertonic 管线构建期（-2 零进度事件）speak 停滞 → 120s 看门狗不触发、单例不被重置', () => {
    vi.useFakeTimers();
    try {
      const onError = vi.fn();
      supertonicPhase.downloading = true;
      const { engine } = makeSynthEngine({ id: 'supertonic', label: 'Supertonic' });
      fakeEngineRef.current = engine;
      const { result } = renderHook(() => useSpeech(undefined, onError));
      act(() => result.current.start('正文。'));
      act(() => vi.advanceTimersByTime(130000));
      expect(onError).not.toHaveBeenCalled();
      expect(result.current.speaking).toBe(true);
      expect(resetSingletonsMock.current).not.toHaveBeenCalled();
    } finally {
      fakeEngineRef.current = null;
      supertonicPhase.downloading = false;
      vi.useRealTimers();
    }
  });

  it('poke 分级：无 phase 连续 3 次注入无推进才升级重置（前 2 次仅轻推）', () => {
    vi.useFakeTimers();
    try {
      const onNotice = vi.fn();
      const { engine } = makeSynthEngine();
      fakeEngineRef.current = engine;
      const { result } = renderHook(() => useSpeech(undefined, vi.fn(), onNotice));
      act(() => result.current.start('甲。乙。'));
      expect(engine.speak).toHaveBeenCalledTimes(1);
      const recover = vi.mocked(setTtsHeartbeatMissedHandler).mock.calls.at(-1)?.[0] as () => boolean;

      // 第 1、2 次注入：轻推（cancel + 重播当前块），不重置
      act(() => { expect(recover()).toBe(true); });
      act(() => { expect(recover()).toBe(true); });
      expect(engine.speak).toHaveBeenCalledTimes(3);
      expect(resetSingletonsMock.current).not.toHaveBeenCalled();
      expect(onNotice).not.toHaveBeenCalled();

      // 第 3 次无推进：升级 dispose+重置单例，并告知出路
      act(() => { expect(recover()).toBe(true); });
      expect(engine.speak).toHaveBeenCalledTimes(4);
      expect(resetSingletonsMock.current).toHaveBeenCalledTimes(1);
      expect(onNotice).toHaveBeenCalledTimes(1);
    } finally {
      fakeEngineRef.current = null;
      vi.useRealTimers();
    }
  });

  it('poke 分级：分块推进即清零计数（健康队列永不升级）', () => {
    vi.useFakeTimers();
    try {
      const { engine, handlersLog } = makeSynthEngine();
      fakeEngineRef.current = engine;
      const { result } = renderHook(() => useSpeech(undefined, vi.fn(), vi.fn()));
      // 两块文本（200 字满块 + 短句），块间句读停顿推进
      act(() => result.current.start('甲'.repeat(199) + '。乙丙。'));
      const recover = vi.mocked(setTtsHeartbeatMissedHandler).mock.calls.at(-1)?.[0] as () => boolean;

      // 先推进一块（index 前进），再注入两次：计数清零重计，远不到阈值
      act(() => handlersLog[0].onDone());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));
      act(() => { expect(recover()).toBe(true); });
      act(() => { expect(recover()).toBe(true); });
      expect(resetSingletonsMock.current).not.toHaveBeenCalled();

      // 第二块播完自然收尾（无升级无残留）
      act(() => handlersLog[handlersLog.length - 1].onDone());
      act(() => vi.advanceTimersByTime(pauseWindow(SENTENCE_PAUSE_MS)));
      expect(resetSingletonsMock.current).not.toHaveBeenCalled();
      expect(result.current.speaking).toBe(false);
    } finally {
      fakeEngineRef.current = null;
      vi.useRealTimers();
    }
  });

  it('poke 分级：phase 活跃（下载/构建中）任意次注入不升级重置（合法长下载不被误杀）', () => {
    vi.useFakeTimers();
    try {
      supertonicPhase.downloading = true;
      const { engine } = makeSynthEngine({ id: 'supertonic', label: 'Supertonic' });
      fakeEngineRef.current = engine;
      const { result } = renderHook(() => useSpeech(undefined, vi.fn(), vi.fn()));
      act(() => result.current.start('正文。'));
      const recover = vi.mocked(setTtsHeartbeatMissedHandler).mock.calls.at(-1)?.[0] as () => boolean;
      for (let i = 0; i < 5; i += 1) {
        act(() => { expect(recover()).toBe(true); });
      }
      expect(resetSingletonsMock.current).not.toHaveBeenCalled();
      expect(result.current.speaking).toBe(true);
    } finally {
      fakeEngineRef.current = null;
      supertonicPhase.downloading = false;
      vi.useRealTimers();
    }
  });

  it('piper 倍速直播放变速：引擎 setRate 生效时当前块零重播', () => {
    const setRate = vi.fn(() => true);
    const { engine } = makeSynthEngine({ setRate });
    fakeEngineRef.current = engine;
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('甲。乙。'));
    expect(engine.speak).toHaveBeenCalledTimes(1);

    act(() => result.current.cycleRate());
    expect(result.current.rate).toBe(1);
    expect(setRate).toHaveBeenCalledWith(1);
    // 直播放变速生效：不取消不重播
    expect(engine.speak).toHaveBeenCalledTimes(1);
    expect(engine.cancel).not.toHaveBeenCalled();
  });

  it('不支持直播放变速的引擎照旧走整块重播', () => {
    const { engine } = makeSynthEngine({ setRate: vi.fn(() => false) });
    fakeEngineRef.current = engine;
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('甲。乙。'));
    act(() => result.current.cycleRate());
    expect(engine.speak).toHaveBeenCalledTimes(2);
  });
})

describe('useSpeech server 配置签名与 pendingAdvance 清理', () => {
  const makeServerEngine = (configKey: string) => ({
    id: 'server' as const,
    label: '自定义服务',
    configKey,
    isAvailable: () => true,
    speak: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    dispose: vi.fn(),
  });

  it('播放中无关字段变化（配置签名未变）不重启 server 引擎；改值才换实例重播', () => {
    act(() => {
      useAppStore.getState().updateSettings({ ttsEngine: 'server', ttsServerUrl: 'http://nas:9880', ttsServerModel: 'gpt', ttsServerVoice: 'xiaoai' });
    });
    // 按配置签名解析假 server 引擎（configKey 由配置派生，与真引擎同构）
    const resolved: ReturnType<typeof makeServerEngine>[] = [];
    fakeResolveRef.current = (config) => {
      if (config.engine !== 'server') return null;
      const engine = makeServerEngine(`${config.serverUrl}|${config.serverModel}|${config.serverVoice}`);
      resolved.push(engine);
      return engine as unknown as TtsEngine;
    };
    const { result } = renderHook(() => useSpeech());
    act(() => result.current.start('正文。'));
    const first = resolved[0];
    expect(first.speak).toHaveBeenCalledTimes(1);

    // 无关字段（Supertonic 音色）变化：effect 重跑但签名未变 → 不重启不重播
    act(() => {
      useAppStore.getState().updateSettings({ ttsSupertonicVoice: 'M1' });
    });
    // effect 重跑会再次解析引擎（拿签名比对），但签名未变 → 不重启不重播
    expect(resolved.length).toBeGreaterThan(1);
    expect(resolved[resolved.length - 1].configKey).toBe(first.configKey);
    expect(first.speak).toHaveBeenCalledTimes(1);
    expect(first.cancel).not.toHaveBeenCalled();

    // 配置真改（换地址 + 换音色）：cancel 旧引擎 + 新实例 speak 恰一次
    act(() => {
      useAppStore.getState().updateSettings({ ttsServerUrl: 'http://nas:9999', ttsServerVoice: 'nova' });
    });
    const second = resolved[resolved.length - 1];
    expect(second).not.toBe(first);
    expect(first.cancel).toHaveBeenCalled();
    expect(second.speak).toHaveBeenCalledTimes(1);

    act(() => {
      useAppStore.getState().updateSettings({ ttsEngine: 'auto', ttsServerUrl: '', ttsServerModel: '', ttsServerVoice: '', ttsSupertonicVoice: 'F1' });
    });
    fakeResolveRef.current = null;
  });

  it('停顿窗口内暂停→切引擎→恢复：pendingAdvance 已随换引擎清零，不误重播当前块', () => {
    vi.useFakeTimers();
    try {
      act(() => {
        useAppStore.getState().updateSettings({ ttsEngine: 'auto', ttsServerUrl: '', ttsServerModel: '', ttsServerVoice: '', ttsSupertonicVoice: 'F1' });
      });
      const handlersQueue: TtsSpeakHandlers[] = [];
      const engineA = {
        id: 'system',
        label: '引擎A',
        isAvailable: () => true,
        speak: vi.fn((_text: string, _ctx: unknown, handlers: TtsSpeakHandlers) => { handlersQueue.push(handlers); }),
        pause: vi.fn(),
        resume: vi.fn(),
        cancel: vi.fn(),
        dispose: vi.fn(),
      } as unknown as TtsEngine;
      const engineB = {
        id: 'neural',
        label: '引擎B',
        isAvailable: () => true,
        speak: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        cancel: vi.fn(),
        dispose: vi.fn(),
      } as unknown as TtsEngine;
      fakeEngineRef.current = engineA;
      const { result } = renderHook(() => useSpeech());
      act(() => result.current.start('他欲言又止……他走了。'));
      expect((engineA as unknown as { speak: ReturnType<typeof vi.fn> }).speak).toHaveBeenCalledTimes(1);

      // 块 1 播完进入 600ms 戏剧停顿窗口
      act(() => handlersQueue[0].onDone());
      // 窗口内暂停（pendingAdvance 置位）后切引擎（ttsSupertonicVoice 在配置 effect 依赖内）
      act(() => result.current.pause());
      fakeEngineRef.current = engineB;
      act(() => {
        useAppStore.getState().updateSettings({ ttsSupertonicVoice: 'M1' });
      });
      // 换引擎路径直接从当前块续播（配置 effect 重启，pendingAdvance 随之清零）
      expect((engineB as unknown as { speak: ReturnType<typeof vi.fn> }).speak).toHaveBeenCalledTimes(1);

      // 之后的 pause→resume 不再走补推（pendingAdvance 已清）：引擎恢复，不重播
      act(() => result.current.pause());
      act(() => result.current.resume());
      expect((engineB as unknown as { resume: ReturnType<typeof vi.fn> }).resume).toHaveBeenCalledTimes(1);
      expect((engineB as unknown as { speak: ReturnType<typeof vi.fn> }).speak).toHaveBeenCalledTimes(1);
    } finally {
      fakeEngineRef.current = null;
      vi.useRealTimers();
    }
  });
})
