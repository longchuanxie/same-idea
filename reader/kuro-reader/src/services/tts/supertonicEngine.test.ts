import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// ── transformers mock：env 为共享可变对象（引擎改 env.wasm.proxy 探测）──
const pipelineMock = vi.fn()
const transformersEnv = vi.hoisted(() => ({
  allowLocalModels: true,
  remoteHost: '',
  remotePathTemplate: '',
  backends: { onnx: { wasm: {} as { wasmPaths?: string; proxy?: boolean } } },
}))
const nativeState = vi.hoisted(() => ({ native: false }))

vi.mock('@huggingface/transformers', () => ({
  pipeline: (...args: unknown[]) => pipelineMock(...args),
  env: transformersEnv,
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => nativeState.native },
}))

// ── 假 Cache API（jsdom 无 caches）：预填即视为文件齐备 ──
const cacheStore = new Map<string, Response>()
function installFakeCaches() {
  cacheStore.clear()
  const cache = {
    match: async (url: string) => cacheStore.get(url),
    put: async (url: string, response: Response) => {
      cacheStore.set(url, response)
    },
    keys: async () => [...cacheStore.keys()].map((url) => new Request(url)),
  }
  vi.stubGlobal('caches', { open: async () => cache })
}

// ── Audio Fake（合成产物经 playBlob 播放）──
class FakeAudio {
  static instances: FakeAudio[] = []
  src = ''
  playbackRate = 1
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  play = vi.fn(() => Promise.resolve())
  pause = vi.fn()
  load = vi.fn()
  removeAttribute = vi.fn()
  constructor() {
    FakeAudio.instances.push(this)
  }
}

const MODEL_ID = 'onnx-community/Supertonic-TTS-ONNX'
const HF_BASE = `https://huggingface.co/${MODEL_ID}/resolve/main/`

/** 预填全部模型文件（跳过下载直达管线构建） */
function seedAllModelFiles() {
  const files = [
    'config.json', 'tokenizer.json', 'tokenizer_config.json',
    'onnx/text_encoder.onnx', 'onnx/latent_denoiser.onnx', 'onnx/voice_decoder.onnx',
    ...['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'].map((v) => `voices/${v}.bin`),
    'onnx/text_encoder.onnx_data', 'onnx/voice_decoder.onnx_data', 'onnx/latent_denoiser.onnx_data',
  ]
  for (const file of files) cacheStore.set(HF_BASE + file, new Response(new Uint8Array([0x08])))
}

const loadEngine = async () => await import('./supertonicEngine')

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
  localStorage.clear()
  pipelineMock.mockReset()
  transformersEnv.backends.onnx.wasm = {}
  nativeState.native = false
  FakeAudio.instances = []
  installFakeCaches()
  vi.stubGlobal('Audio', FakeAudio)
  // jsdom 缺 URL.createObjectURL（playBlob 的 blob 播放与音色 blob URL 都依赖）：
  // 以 defineProperty 补静态方法，不整体替换 URL 类（Response/Request 内部依赖它）
  let blobSeq = 0
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(() => `blob:mock-${blobSeq++}`),
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Supertonic 引擎（挂死兜底与 proxy 化）', () => {
  it('mirror revision fetch 永挂：12s 内 reject 且 pipePromise 重置可重试（裸 await 不再永挂串行队列队头）', async () => {
    vi.useFakeTimers()
    try {
      nativeState.native = true
      // revision API 停滞（弱网/TCP 半开）——永不决议
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('/api/models/')) return new Promise(() => undefined)
        throw new TypeError('fetch failed')
      })
      vi.stubGlobal('fetch', fetchMock)
      const mod = await loadEngine()

      const first = mod.warmSupertonicModel()
      const expectation = expect(first).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(12000)
      await expectation
      // 失败后 pipePromise 已重置：再次调用会重新发起 revision fetch（可重试）
      const second = mod.warmSupertonicModel()
      const expectation2 = expect(second).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(12000)
      await expectation2
      expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/models/'))).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('isSupertonicDownloading：sha 预取期（progress=-1、pipePromise 在途）不再误报 false', async () => {
    vi.useFakeTimers()
    try {
      nativeState.native = true
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('/api/models/')) return new Promise(() => undefined)
        throw new TypeError('fetch failed')
      }))
      const mod = await loadEngine()
      // 旧判定要求 progressPercent !== -1：sha 预取期（尚无任何进度事件）误报 false，
      // 重复点选引擎项会重复弹确认框
      expect(mod.isSupertonicDownloading()).toBe(false) // 空闲态（未触发）
      const warming = mod.warmSupertonicModel()
      expect(mod.isSupertonicDownloading()).toBe(true)
      const expectation = expect(warming).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(12000)
      await expectation
      expect(mod.isSupertonicDownloading()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('wasm proxy 探测回退：proxy=true 构建失败 → 回退主线程重试成功并广播（UI 明示）', async () => {
    seedAllModelFiles()
    const pipeImpl = vi.fn(async () => ({ audio: { toBlob: async () => new Blob(['w']) } }))
    // 环境不支持 worker：proxy=true 时 pipeline 构建抛错
    pipelineMock.mockImplementation(async () => {
      if (transformersEnv.backends.onnx.wasm.proxy === true) throw new Error('worker spawn failed')
      return pipeImpl
    })
    const mod = await loadEngine()
    const fallbackSeen: number[] = []
    const unsubscribe = mod.subscribeSupertonicWasmFallback(() => fallbackSeen.push(1))

    await expect(mod.warmSupertonicModel()).resolves.toBeDefined()
    // 先 proxy 尝试、失败后回退主线程重试：pipeline 构建恰两次
    expect(pipelineMock).toHaveBeenCalledTimes(2)
    expect(transformersEnv.backends.onnx.wasm.proxy).toBe(false)
    expect(transformersEnv.backends.onnx.wasm.wasmPaths).toBe('/st-wasm/')
    expect(mod.isSupertonicWasmProxyActive()).toBe(false)
    expect(fallbackSeen).toHaveLength(1)
    unsubscribe()
  })

  it('wasm proxy 健康：构建成功即 Worker 推理（主线程零占用路径）', async () => {
    seedAllModelFiles()
    pipelineMock.mockImplementation(async () => ({ audio: { toBlob: async () => new Blob(['w']) } }))
    const mod = await loadEngine()
    await expect(mod.warmSupertonicModel()).resolves.toBeDefined()
    expect(pipelineMock).toHaveBeenCalledTimes(1)
    expect(mod.isSupertonicWasmProxyActive()).toBe(true)
  })

  it('管线构建 600s 上限：proxy 与主线程两次构建均挂 → 超时 reject 且 pipePromise 重置可重试', async () => {
    vi.useFakeTimers()
    try {
      seedAllModelFiles()
      // 两次构建（proxy 尝试 + 主线程回退）都永不决议
      pipelineMock.mockImplementation(() => new Promise(() => undefined))
      const mod = await loadEngine()
      const first = mod.warmSupertonicModel()
      const expectation = expect(first).rejects.toThrow('管线构建超时')
      await vi.advanceTimersByTimeAsync(1200000)
      await expectation
      // 重试成功（pipePromise 已重置，不再拿到死 promise）
      pipelineMock.mockImplementationOnce(async () => ({ audio: { toBlob: async () => new Blob(['w']) } }))
      await expect(mod.warmSupertonicModel()).resolves.toBeDefined()
      expect(pipelineMock).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('在途合成合并（键=文本×倍速）：poke 重排同块不再堆积重复 synth', async () => {
    seedAllModelFiles()
    // pipeline 产物即合成结果（transformers text-to-speech：audio + toBlob 同层）
    const pipeImpl = vi.fn(async () => ({ audio: new Float32Array(1), toBlob: async () => new Blob(['w']) }))
    pipelineMock.mockImplementation(async () => pipeImpl)
    const { SupertonicEngine } = await loadEngine()
    const engine = new SupertonicEngine()
    const handlers = () => ({ onDone: vi.fn(), onError: vi.fn() })

    // 同文本同倍速重排（poke 场景）：底层 synthesize 只跑一次
    engine.speak('第一句。', { rate: 1, lang: 'zh-CN' }, handlers())
    engine.speak('第一句。', { rate: 1, lang: 'zh-CN' }, handlers())
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1))
    expect(pipeImpl).toHaveBeenCalledTimes(1)

    // speed 合成期生效：rate 变化不共享在途产物（键含 rate）
    FakeAudio.instances[0].onended?.()
    engine.speak('第一句。', { rate: 2, lang: 'zh-CN' }, handlers())
    await vi.waitFor(() => expect(pipeImpl).toHaveBeenCalledTimes(2))
  })
})
