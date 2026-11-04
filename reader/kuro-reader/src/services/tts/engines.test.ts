import { Capacitor } from '@capacitor/core';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

import { resolveEngine, type TtsEngineConfig } from './engineSelector'
import { normalizeServerUrl, ServerTtsEngine } from './serverTtsEngine'
import { WebSpeechEngine } from './webSpeechEngine'

// ── speechSynthesis Fake(与 useSpeech.test 同模式) ──
class FakeUtterance {
  text: string;
  rate = 1;
  pitch = 1;
  lang = '';
  onstart: (() => void) | null = null;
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

// ── Audio Fake(合成音频经 HTMLAudioElement 播放) ──
class FakeAudio {
  static instances: FakeAudio[] = [];
  src = '';
  playbackRate = 1;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(() => Promise.resolve());
  pause = vi.fn();
  load = vi.fn();
  removeAttribute = vi.fn();
  constructor() {
    FakeAudio.instances.push(this);
  }
}

const fetchMock = vi.fn();

beforeEach(() => {
  spoken.length = 0;
  FakeAudio.instances = [];
  vi.clearAllMocks();
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('normalizeServerUrl', () => {
  it('adds scheme, trims and strips trailing slashes', () => {
    expect(normalizeServerUrl(' 192.168.1.10:9880/ ')).toBe('http://192.168.1.10:9880');
    expect(normalizeServerUrl('https://tts.example.com/api//')).toBe('https://tts.example.com/api');
    expect(normalizeServerUrl('')).toBe('');
  });
});

describe('WebSpeechEngine', () => {
  it('flushes the queue, applies rate/lang and completes on end', () => {
    const engine = new WebSpeechEngine();
    const onDone = vi.fn();
    const onError = vi.fn();
    engine.speak('你好。', { rate: 1.5, lang: 'zh-CN' }, { onDone, onError });

    expect(synth.cancel).toHaveBeenCalled();
    expect(spoken).toHaveLength(1);
    expect(spoken[0].rate).toBe(1.5);
    expect(spoken[0].lang).toBe('zh-CN');

    spoken[0].onend?.();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports errors and drops stale callbacks after cancel', () => {
    const engine = new WebSpeechEngine();
    const onDone = vi.fn();
    const onError = vi.fn();
    engine.speak('正文。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    spoken[0].onerror?.({ error: 'synthesis-failed' });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();

    const onDone2 = vi.fn();
    const onError2 = vi.fn();
    engine.speak('正文二。', { rate: 1, lang: 'zh-CN' }, { onDone: onDone2, onError: onError2 });
    engine.cancel();
    spoken[1].onend?.();
    expect(onDone2).not.toHaveBeenCalled();
    expect(onError2).not.toHaveBeenCalled();
  });
});

describe('ServerTtsEngine', () => {
  const config = { url: 'http://nas:9880', model: 'gpt-sovits', voice: 'xiaoai' };

  it('is unavailable without a url', () => {
    expect(new ServerTtsEngine({ url: '', model: '', voice: '' }).isAvailable()).toBe(false);
    expect(new ServerTtsEngine(config).isAvailable()).toBe(true);
  });

  it('posts OpenAI-compatible payloads and plays the returned audio', async () => {
    const engine = new ServerTtsEngine(config);
    const onDone = vi.fn();
    const onError = vi.fn();
    fetchMock.mockResolvedValueOnce({ ok: true, blob: () => Promise.resolve(new Blob(['audio'])) });

    engine.speak('第一句。', { rate: 1.25, lang: 'zh-CN' }, { onDone, onError });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(fetchMock).toHaveBeenCalledWith(
      'http://nas:9880/v1/audio/speech',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"speed":1.25'),
      })
    );
    await vi.waitFor(() => expect(FakeAudio.instances.length).toBeGreaterThan(0));
    const audio = FakeAudio.instances[0];
    expect(audio.playbackRate).toBe(1.25);

    audio.onended?.();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports http errors', async () => {
    const engine = new ServerTtsEngine(config);
    const onDone = vi.fn();
    const onError = vi.fn();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });

    engine.speak('正文。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onDone).not.toHaveBeenCalled();
  });

  it('drops callbacks when cancelled mid-request', async () => {
    const engine = new ServerTtsEngine(config);
    let resolveFetch: (value: unknown) => void = () => undefined;
    fetchMock.mockReturnValueOnce(new Promise((resolve) => { resolveFetch = resolve; }));

    const onDone = vi.fn();
    const onError = vi.fn();
    engine.speak('正文。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    engine.cancel();
    resolveFetch({ ok: true, blob: () => Promise.resolve(new Blob(['audio'])) });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onDone).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(FakeAudio.instances).toHaveLength(0);
  });

  it('prefetches the next chunk in the background and reuses it on speak', async () => {
    const engine = new ServerTtsEngine(config);
    fetchMock.mockResolvedValue({ ok: true, blob: () => Promise.resolve(new Blob(['audio'])) });

    // 后台预取：prepare 即发起请求，speak 同文本同倍速时直接消费，不再发请求
    engine.prepare('第二句。', { rate: 1, lang: 'zh-CN' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const onDone = vi.fn();
    const onError = vi.fn();
    engine.speak('第二句。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    FakeAudio.instances[0].onended?.();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('re-fetches when the rate changed since the prefetch', async () => {
    const engine = new ServerTtsEngine(config);
    fetchMock.mockResolvedValue({ ok: true, blob: () => Promise.resolve(new Blob(['audio'])) });

    engine.prepare('第二句。', { rate: 1, lang: 'zh-CN' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // speed 参与服务端合成：倍速变化后预取不命中，现场重新请求
    engine.speak('第二句。', { rate: 1.5, lang: 'zh-CN' }, { onDone: vi.fn(), onError: vi.fn() });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    expect(FakeAudio.instances[0].playbackRate).toBe(1.5);
  });
});

describe('resolveEngine', () => {
  const baseConfig: TtsEngineConfig = { engine: 'auto', serverUrl: '', serverModel: '', serverVoice: '' };

  it('resolves auto to the system engine on web', () => {
    expect(resolveEngine(baseConfig).id).toBe('system');
  });

  it('reuses the system engine singleton', () => {
    expect(resolveEngine(baseConfig)).toBe(resolveEngine({ ...baseConfig, engine: 'system' }));
  });

  it('falls back to auto when the server url is unconfigured', () => {
    expect(resolveEngine({ ...baseConfig, engine: 'server', serverUrl: '  ' }).id).toBe('system');
  });

  it('creates a server engine when configured', () => {
    const engine = resolveEngine({ ...baseConfig, engine: 'server', serverUrl: 'http://nas:9880' });
    expect(engine.id).toBe('server');
    expect(engine.isAvailable()).toBe(true);
  });

  it('resolves neural directly', () => {
    expect(resolveEngine({ ...baseConfig, engine: 'neural' }).id).toBe('neural');
  });

  it('routes system/native/auto to the native engine inside the android webview', () => {
    const spy = vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    try {
      expect(resolveEngine({ ...baseConfig, engine: 'system' }).id).toBe('native');
      expect(resolveEngine({ ...baseConfig, engine: 'native' }).id).toBe('native');
      expect(resolveEngine(baseConfig).id).toBe('native');
    } finally {
      spy.mockRestore();
    }
  });

  it('falls back auto to neural when the browser has no speechSynthesis at all', () => {
    vi.unstubAllGlobals();
    expect(resolveEngine(baseConfig).id).toBe('neural');
  });
})

describe('playBlob', () => {
  it('stop 也回收 ObjectURL——先 removeAttribute 再读 audio.src 只会拿到空串，须 revoke 建立时捕获的 url', async () => {
    const { playBlob } = await import('./blobPlayback')
    const createdUrls: string[] = []
    const revokedUrls: string[] = []
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => {
        const u = `blob:mock-${createdUrls.length}`
        createdUrls.push(u)
        return u
      }),
      revokeObjectURL: vi.fn((u: string) => revokedUrls.push(u)),
    })
    try {
      const controls = playBlob(new Blob(['x']), { rate: 1, lang: 'zh-CN' }, { onStart: vi.fn(), onDone: vi.fn(), onError: vi.fn() }, () => false)
      controls.stop()
      expect(createdUrls).toHaveLength(1)
      expect(revokedUrls).toEqual(createdUrls)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})


describe('WebSpeechEngine 对话语调', () => {
  it('pitch 透传到 utterance：对话块 1.2、缺省补 1', () => {
    const engine = new WebSpeechEngine();
    const handlers = { onDone: () => undefined, onError: () => undefined };
    engine.speak('"对话。"', { rate: 1, lang: 'zh-CN', pitch: 1.2 }, handlers);
    engine.speak('旁白。', { rate: 1, lang: 'zh-CN' }, handlers);
    expect(spoken.map((u) => u.pitch)).toEqual([1.2, 1]);
  });
});

describe('engineSelector: Supertonic 试验档', () => {
  it('显式选择返回 Supertonic 引擎；不进 auto 链', () => {
    const engine = resolveEngine({ engine: 'supertonic', serverUrl: '', serverModel: '', serverVoice: '' });
    expect(engine.id).toBe('supertonic');
    expect(engine.label).toBe('Supertonic');
    // auto 链落系统/神经网络，不会是 supertonic
    const auto = resolveEngine({ engine: 'auto', serverUrl: '', serverModel: '', serverVoice: '' });
    expect(auto.id).not.toBe('supertonic');
  });
});

describe('ServerTtsEngine 挂死兜底（自部署服务半开连接）', () => {
  const config = { url: 'http://nas:9880', model: 'gpt-sovits', voice: 'xiaoai' };

  it('fetch 挂起：30s 内按超时报错，不再永久 pending', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockReturnValueOnce(new Promise(() => undefined));
      const engine = new ServerTtsEngine(config);
      const onDone = vi.fn();
      const onError = vi.fn();
      engine.speak('正文。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
      await vi.advanceTimersByTimeAsync(29999);
      expect(onError).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0].message).toContain('超时');
      expect(onDone).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancel 中断在途请求：底层 fetch 的 AbortSignal 置 aborted（播放中改配置不堆积旧请求）', async () => {
    const engine = new ServerTtsEngine(config);
    let capturedSignal: AbortSignal | null | undefined;
    fetchMock.mockImplementationOnce(async (_url: unknown, init?: RequestInit) => {
      capturedSignal = init?.signal;
      return new Promise(() => undefined);
    });
    engine.speak('正文。', { rate: 1, lang: 'zh-CN' }, { onDone: vi.fn(), onError: vi.fn() });
    await vi.waitFor(() => expect(capturedSignal).toBeDefined());
    expect(capturedSignal!.aborted).toBe(false);
    engine.cancel();
    expect(capturedSignal!.aborted).toBe(true);
  });
});

describe('WebSpeechEngine 播报级看门狗（mid-utterance onend 丢失兜底）', () => {
  it('onstart 后 onend 永不回调：期限内补发终态（Web 无原生心跳的唯一兜底）', async () => {
    vi.useFakeTimers();
    try {
      const engine = new WebSpeechEngine();
      const onDone = vi.fn();
      const onError = vi.fn();
      engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError });
      spoken[0].onstart?.();
      // 窗口 = max(8s, 3字/4字每秒×2×1000ms=1.5s) = 8s：差 1ms 不补发
      await vi.advanceTimersByTimeAsync(7999);
      expect(onDone).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('正常 onend 到点即清看门狗：不重复补发终态', async () => {
    vi.useFakeTimers();
    try {
      const engine = new WebSpeechEngine();
      const onDone = vi.fn();
      engine.speak('你好。', { rate: 1, lang: 'zh-CN' }, { onDone, onError: vi.fn() });
      spoken[0].onstart?.();
      spoken[0].onend?.();
      await vi.advanceTimersByTimeAsync(30000);
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
