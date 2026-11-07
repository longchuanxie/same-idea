import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const createMock = vi.fn((..._args: unknown[]): unknown => undefined)
const storedMock = vi.fn(async (): Promise<string[]> => [])
const capacitorHttpGet = vi.fn()
const predictMock = vi.fn(async (text: string) => new Blob([`wav:${text}`]))
const fileTransferDownload = vi.fn()

vi.mock('@mintplex-labs/piper-tts-web', () => ({
  TtsSession: { create: (...args: unknown[]) => createMock(...args) },
  stored: () => storedMock(),
}))

const nativeState = vi.hoisted(() => ({ native: false }))

vi.mock('@capacitor/core', () => ({
  CapacitorHttp: { get: (...args: unknown[]) => capacitorHttpGet(...args) },
  Capacitor: {
    isNativePlatform: () => nativeState.native,
    convertFileSrc: (uri: string) => `capacitor-local://${uri}`,
  },
}))

vi.mock('@capacitor/file-transfer', () => ({
  FileTransfer: { downloadFile: (...args: unknown[]) => fileTransferDownload(...args) },
}))

vi.mock('@capacitor/filesystem', () => ({
  Filesystem: {
    getUri: async ({ path }: { path: string }) => ({ uri: `file:///cache/${path}` }),
    writeFile: async () => undefined,
    deleteFile: async () => undefined,
  },
  Directory: { Cache: 'Cache' },
}))

// ===== 假 OPFS：jsdom 无 OPFS，记录写入文件的真实内容字节 =====
const opfsFiles = new Map<string, Uint8Array>()

/** BlobPart → 字节（jsdom 的 Blob 缺 arrayBuffer，FileReader 兜底，手法同 pdfText.ts） */
async function blobPartBytes(part: BlobPart): Promise<Uint8Array> {
  if (part instanceof Blob) {
    if (typeof part.arrayBuffer === 'function') return new Uint8Array(await part.arrayBuffer())
    return new Uint8Array(await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(reader.error)
      reader.readAsArrayBuffer(part)
    }))
  }
  if (part instanceof ArrayBuffer) return new Uint8Array(part.slice(0))
  if (ArrayBuffer.isView(part)) {
    const view = part as Uint8Array
    return new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer)
  }
  return new TextEncoder().encode(String(part))
}

function installFakeOpfs() {
  opfsFiles.clear()
  const dirHandle = {
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      if (!opfsFiles.has(name) && !opts?.create) throw new Error(`NotFound: ${name}`)
      return {
        async createWritable() {
          const parts: BlobPart[] = []
          return {
            write: async (part: BlobPart) => { parts.push(part) },
            close: async () => {
              const chunks: Uint8Array[] = []
              for (const part of parts) chunks.push(await blobPartBytes(part))
              const total = chunks.reduce((n, c) => n + c.length, 0)
              const out = new Uint8Array(total)
              let offset = 0
              for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
              opfsFiles.set(name, out)
            },
          }
        },
        async getFile() {
          const bytes = opfsFiles.get(name) ?? new Uint8Array()
          return {
            size: bytes.length,
            slice: (start: number) => ({ arrayBuffer: async () => bytes.slice(start).buffer as ArrayBuffer }),
          } as File
        },
      }
    },
    async removeEntry(name: string) { opfsFiles.delete(name) },
  }
  const root = { getDirectoryHandle: async () => dirHandle }
  const nav = navigator as unknown as { storage: { getDirectory: unknown } }
  nav.storage = nav.storage ?? ({} as StorageManager)
  nav.storage.getDirectory = async () => root
}

/** 模拟健康缓存：配置以 '{' 开头的 JSON、模型为 protobuf 二进制（含字母表外字节） */
function seedHealthyPiperFiles() {
  opfsFiles.set('zh_CN-huayan-medium.onnx.json', new TextEncoder().encode('{\n  "audio": { "sample_rate": 22050 }\n}'))
  opfsFiles.set('zh_CN-huayan-medium.onnx', new Uint8Array([0x08, 0x07, 0x12, 0xab, 0x00, 0xff, 0x9c, 0x01]))
}

/** 模拟投毒缓存：base64 文本被当二进制写入（旧缺陷产物，配置 JSON.parse 必炸） */
function seedPoisonedPiperFiles() {
  const encoder = new TextEncoder()
  opfsFiles.set('zh_CN-huayan-medium.onnx.json', encoder.encode(btoa('{\n  "audio": { "sample_rate": 22050 }\n}')))
  opfsFiles.set('zh_CN-huayan-medium.onnx', encoder.encode(btoa('fake-binary-model-bytes')))
}

// sessionPromise / activeDownload 为模块级缓存,每个用例重载模块以隔离
const loadEngine = async () => await import('./piperEngine')

/** 构造带流式 body 的伪 fetch 响应（分两次吐字节，可观察进度回调） */
function fakeResponse(bytes: number, chunks = 2) {
  let sent = 0
  return {
    ok: true,
    headers: { get: (key: string) => (key === 'Content-Length' ? String(bytes) : null) },
    body: {
      getReader: () => ({
        read: async () => {
          if (sent >= chunks) return { done: true }
          sent += 1
          return { done: false, value: new Uint8Array(bytes / chunks) }
        },
      }),
    },
    arrayBuffer: async () => new ArrayBuffer(bytes),
  }
}

/** 构造吐出指定内容的伪 fetch 流式响应（单块） */
function fakeContentResponse(content: Uint8Array) {
  let sent = false
  return {
    ok: true,
    headers: { get: (key: string) => (key === 'Content-Length' ? String(content.length) : null) },
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true }
          sent = true
          return { done: false, value: content }
        },
      }),
    },
    arrayBuffer: async () => content.slice().buffer as ArrayBuffer,
  }
}

describe('preloadPiperModel', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
    createMock.mockReset()
    storedMock.mockResolvedValue([])
    capacitorHttpGet.mockReset()
    createMock.mockResolvedValue(undefined)
    fileTransferDownload.mockReset()
    fileTransferDownload.mockResolvedValue(undefined)
    nativeState.native = false
    installFakeOpfs()
  })

  it('触发会话创建并复用同一会话', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse(10)))
    const { preloadPiperModel } = await loadEngine()
    await preloadPiperModel()
    await preloadPiperModel()
    expect(createMock).toHaveBeenCalledTimes(1)
  })

  it('创建失败后不缓存错误,下次调用可重试', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse(10)))
    createMock.mockRejectedValueOnce(new Error('network'))
    const { preloadPiperModel } = await loadEngine()
    await expect(preloadPiperModel()).rejects.toThrow('network')
    createMock.mockResolvedValue(undefined)
    await expect(preloadPiperModel()).resolves.toBeUndefined()
    expect(createMock).toHaveBeenCalledTimes(2)
  })

  it('未存储时从 HuggingFace 源拉取并以库认 URL 写入 OPFS', async () => {
    const fetchMock = vi.fn(async () => fakeResponse(10))
    vi.stubGlobal('fetch', fetchMock)
    const mod = await loadEngine()
    await mod.preloadPiperModel()
    // 两个文件：.onnx.json 配置 + .onnx 模型，均写入 OPFS
    expect([...opfsFiles.keys()].sort()).toEqual(['zh_CN-huayan-medium.onnx', 'zh_CN-huayan-medium.onnx.json'])
  })

  it('主源失败自动切换镜像源（revision API 解析后直出），全部失败才报错', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/models/diffusionstudio/piper-voices/revision/main')) {
        return new Response(JSON.stringify({ sha: '840e38a7e26d813bd6221b78cfbaefa3585b3f71' }), { status: 200 })
      }
      if (url.startsWith('https://hf-mirror.com/')) return fakeResponse(10)
      throw new TypeError('fetch failed')
    })
    vi.stubGlobal('fetch', fetchMock)
    const mod = await loadEngine()
    await expect(mod.preloadPiperModel()).resolves.toBeUndefined()
    // 2 个文件 ×（HF 1 次失败 + 镜像 revision API 1 次 + 镜像直出 1 次）= 6
    expect(fetchMock).toHaveBeenCalledTimes(6)
    expect(opfsFiles.size).toBe(2)
    // 走的是 resolve-cache 直出（绕开 /resolve 的 307 CORS 失败点）
    const fetchedUrls = fetchMock.mock.calls.map((call) => String(call[0]))
    expect(fetchedUrls.filter((url) => url.includes('/api/resolve-cache/models/')).length).toBe(2)
  })

  it('镜像 revision API 失败时回退 resolve 直拼并由原生通道兜底', async () => {
    // HF 的 fetch 与原生兜底都失败，才会走到镜像源
    capacitorHttpGet.mockImplementation(async ({ url }: { url: string }) => {
      if (url.startsWith('https://hf-mirror.com/')) return { data: new ArrayBuffer(10) }
      throw new Error('native failed')
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/models/') || url.startsWith('https://huggingface.co/')) throw new TypeError('fetch failed')
      throw new TypeError('CORS blocked')
    })
    vi.stubGlobal('fetch', fetchMock)
    const mod = await loadEngine()
    await mod.preloadPiperModel()
    // 每文件先在 HF 源走完（fetch ✗ + 原生 ✗）再到镜像：原生共 4 次，其中镜像 resolve 直拼 2 次成功
    expect(capacitorHttpGet).toHaveBeenCalledTimes(4)
    const nativeUrls = capacitorHttpGet.mock.calls.map((call) => String((call[0] as { url: string }).url))
    const mirrorUrls = nativeUrls.filter((url) => url.startsWith('https://hf-mirror.com/diffusionstudio/piper-voices/resolve/main/'))
    expect(mirrorUrls.length).toBe(2)
    expect(opfsFiles.size).toBe(2)
  })

  it('全部源失败时下载失败，不写 OPFS', async () => {
    capacitorHttpGet.mockRejectedValue(new Error('native failed'))
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const mod = await loadEngine()
    await expect(mod.preloadPiperModel()).rejects.toThrow()
    expect(opfsFiles.size).toBe(0)
    expect(createMock).not.toHaveBeenCalled()
  })

  it('已存储（且缓存健康）时跳过下载直接建会话', async () => {
    storedMock.mockResolvedValue(['zh_CN-huayan-medium'])
    seedHealthyPiperFiles()
    createMock.mockResolvedValue(undefined)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const mod = await loadEngine()
    await mod.preloadPiperModel()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(createMock).toHaveBeenCalledTimes(1)
  })

  it('原生通道回传 base64 字符串时解码为真二进制落盘（CapacitorHttp arraybuffer 实际形态）', async () => {
    const configRaw = new TextEncoder().encode('{"audio":{"sample_rate":22050}}')
    const modelRaw = new Uint8Array([0x08, 0x07, 0x12, 0xab, 0x00, 0xff, 0x9c])
    capacitorHttpGet.mockImplementation(async ({ url }: { url: string }) => ({
      data: btoa(String.fromCharCode(...(url.endsWith('.json') ? configRaw : modelRaw))),
    }))
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const mod = await loadEngine()
    await mod.preloadPiperModel()
    // 落盘的是解码后的原始字节，而非 base64 文本（旧缺陷会把后者写进 OPFS 毒死会话）
    expect([...opfsFiles.get('zh_CN-huayan-medium.onnx.json')!]).toEqual([...configRaw])
    expect([...opfsFiles.get('zh_CN-huayan-medium.onnx')!]).toEqual([...modelRaw])
  })

  it('piperModelStored 体检存量投毒缓存：返回 false 并清除文件', async () => {
    storedMock.mockResolvedValue(['zh_CN-huayan-medium'])
    seedPoisonedPiperFiles()
    const mod = await loadEngine()
    await expect(mod.piperModelStored()).resolves.toBe(false)
    expect(opfsFiles.size).toBe(0)
  })

  it('piperModelStored 健康缓存返回 true 且不动文件', async () => {
    storedMock.mockResolvedValue(['zh_CN-huayan-medium'])
    seedHealthyPiperFiles()
    const mod = await loadEngine()
    await expect(mod.piperModelStored()).resolves.toBe(true)
    expect(opfsFiles.size).toBe(2)
  })

  it('投毒缓存被 preload 检出自愈：清除后重新下载真二进制', async () => {
    storedMock.mockResolvedValue(['zh_CN-huayan-medium'])
    seedPoisonedPiperFiles()
    const configRaw = new TextEncoder().encode('{"audio":{"sample_rate":22050}}')
    const modelRaw = new Uint8Array([0x08, 0x07, 0x12, 0xab, 0x00, 0xff, 0x9c])
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      return fakeContentResponse(url.endsWith('.json') ? configRaw : modelRaw)
    })
    vi.stubGlobal('fetch', fetchMock)
    const mod = await loadEngine()
    await mod.preloadPiperModel()
    // 投毒文件不再被存在性判断放过：走了重新下载
    expect(fetchMock).toHaveBeenCalled()
    // 重下产物为真二进制：配置以 '{' 开头、模型与源字节一致
    expect(opfsFiles.get('zh_CN-huayan-medium.onnx.json')![0]).toBe(0x7b)
    expect([...opfsFiles.get('zh_CN-huayan-medium.onnx')!]).toEqual([...modelRaw])
    expect(createMock).toHaveBeenCalledTimes(1)
  })

  it('HF 与镜像全失败时回退 ModelScope 国内源（文件名映射 + base64 解码落盘）', async () => {
    const configRaw = new TextEncoder().encode('{"audio":{"sample_rate":22050}}')
    const modelRaw = new Uint8Array([0x08, 0x07, 0x12, 0xab, 0x00, 0xff, 0x9c])
    capacitorHttpGet.mockImplementation(async ({ url }: { url: string }) => {
      if (url.includes('modelscope.cn')) {
        return { data: btoa(String.fromCharCode(...(url.includes('model.onnx.json') ? configRaw : modelRaw))) }
      }
      throw new Error('native failed')
    })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const mod = await loadEngine()
    await mod.preloadPiperModel()
    // 两个文件都落到 ModelScope 原生通道，且尾缀映射到魔搭的改名文件
    const msUrls = capacitorHttpGet.mock.calls
      .map((call) => String((call[0] as { url: string }).url))
      .filter((url) => url.includes('modelscope.cn'))
    expect(msUrls).toEqual([
      `${'https://modelscope.cn/api/v1/models/Trelis/piper-zh-cn-huayan-medium/repo'}?FilePath=model.onnx.json&Revision=master`,
      `${'https://modelscope.cn/api/v1/models/Trelis/piper-zh-cn-huayan-medium/repo'}?FilePath=model.onnx&Revision=master`,
    ])
    // 经 base64 解码后的真二进制落盘
    expect([...opfsFiles.get('zh_CN-huayan-medium.onnx.json')!]).toEqual([...configRaw])
    expect([...opfsFiles.get('zh_CN-huayan-medium.onnx')!]).toEqual([...modelRaw])
    expect(createMock).toHaveBeenCalledTimes(1)
  })

  it('并发触发共享同一次下载', async () => {
    storedMock.mockResolvedValue([])
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    vi.stubGlobal('fetch', vi.fn(async () => { await gate; return fakeResponse(10) }))
    const mod = await loadEngine()
    const first = mod.preloadPiperModel()
    const second = mod.preloadPiperModel()
    expect(mod.isPiperDownloading()).toBe(true)
    release()
    await Promise.all([first, second])
    expect(opfsFiles.size).toBe(2)
    expect(mod.isPiperDownloading()).toBe(false)
  })

  it('下载进度经订阅广播，结束后回到空闲态', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse(100, 4)))
    const mod = await loadEngine()
    const seen: number[] = []
    const unsubscribe = mod.subscribePiperDownloadProgress((percent) => seen.push(percent))
    await mod.preloadPiperModel()
    unsubscribe()
    expect(seen[0]).toBe(-1) // 订阅回放当前空闲态
    expect(seen).toContain(100)
    expect(seen[seen.length - 1]).toBe(-1)
  })

  it('广播 100 时已退出下载态且会话已建好（阅读器据此热切回 piper，否则选择器回落系统语音）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse(100, 4)))
    const mod = await loadEngine()
    const stateAt100: Array<{ downloading: boolean; busy: boolean; sessions: number }> = []
    const unsubscribe = mod.subscribePiperDownloadProgress((percent) => {
      if (percent === 100) {
        stateAt100.push({
          downloading: mod.isPiperDownloading(),
          busy: mod.isPiperBusy(),
          sessions: createMock.mock.calls.length,
        })
      }
    })
    await mod.preloadPiperModel()
    unsubscribe()
    expect(stateAt100).toEqual([{ downloading: false, busy: false, sessions: 1 }])
  })

  it('模型已在库（未发生下载）不广播 100：无需热切换', async () => {
    storedMock.mockResolvedValue(['zh_CN-huayan-medium'])
    seedHealthyPiperFiles()
    const mod = await loadEngine()
    const seen: number[] = []
    const unsubscribe = mod.subscribePiperDownloadProgress((percent) => seen.push(percent))
    await mod.preloadPiperModel()
    unsubscribe()
    expect(seen).not.toContain(100)
    expect(createMock).toHaveBeenCalledTimes(1)
  })

  it('下载成功但会话构建失败不广播 100：不把阅读器切到不可用的 piper', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse(100, 4)))
    createMock.mockRejectedValueOnce(new Error('session boom'))
    const mod = await loadEngine()
    const seen: number[] = []
    const unsubscribe = mod.subscribePiperDownloadProgress((percent) => seen.push(percent))
    await expect(mod.preloadPiperModel()).rejects.toThrow('session boom')
    unsubscribe()
    expect(seen).not.toContain(100)
    expect(seen[seen.length - 1]).toBe(-1)
    expect(mod.isPiperDownloading()).toBe(false)
  })

  it('fetch 全部被拦（如 CORS）时回退 CapacitorHttp 原生通道完成下载', async () => {
    capacitorHttpGet.mockResolvedValue({ data: new ArrayBuffer(10) })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const mod = await loadEngine()
    await mod.preloadPiperModel()
    // 两个文件各走一次原生兜底，均写入 OPFS
    expect(capacitorHttpGet).toHaveBeenCalledTimes(2)
    expect(opfsFiles.size).toBe(2)
    expect(createMock).toHaveBeenCalledTimes(1)
  })

  it('原生兜底下载期间播报不确定态进度（-2），结束后回空闲', async () => {
    capacitorHttpGet.mockResolvedValue({ data: new ArrayBuffer(10) })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const mod = await loadEngine()
    const seen: number[] = []
    const unsubscribe = mod.subscribePiperDownloadProgress((percent) => seen.push(percent))
    await mod.preloadPiperModel()
    unsubscribe()
    expect(seen).toContain(mod.PROGRESS_INDETERMINATE)
    expect(seen[seen.length - 1]).toBe(-1)
  })

  it('fetch 与原生兜底全部失败才报错，不写 OPFS', async () => {
    capacitorHttpGet.mockRejectedValue(new Error('native failed'))
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const mod = await loadEngine()
    await expect(mod.preloadPiperModel()).rejects.toThrow()
    expect(opfsFiles.size).toBe(0)
  })

  it('流式读取停滞 30s 判死源：转原生通道完成，不再永久挂死 activeDownload', async () => {
    vi.useFakeTimers()
    try {
      // 流建立成功但 read() 永不 yield（TCP 半开/镜像停滞——旧实现进入流式读取后
      // 完全不限时，ensureModelReady 会把首个 predictWav 永久挂死在队头）
      const stalledResponse = {
        ok: true,
        headers: { get: () => null },
        body: { getReader: () => ({ read: () => new Promise(() => undefined) }) },
      }
      capacitorHttpGet.mockResolvedValue({ data: new ArrayBuffer(10) })
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith('https://huggingface.co/')) return stalledResponse as unknown as Response
        throw new TypeError('fetch failed')
      })
      vi.stubGlobal('fetch', fetchMock)
      const mod = await loadEngine()
      const done = mod.preloadPiperModel()
      // 30s 不活动窗口（模型文件的 HF 源两次 read 停滞）后原生通道接管完成
      await vi.advanceTimersByTimeAsync(61000)
      await done
      expect(opfsFiles.size).toBe(2)
      // 原生通道兜底被触达
      expect(capacitorHttpGet).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('原生平台：63MB 模型文件走 FileTransfer 原生直写（CapacitorHttp 不再收到 .onnx 请求）', async () => {
    nativeState.native = true
    const configRaw = new TextEncoder().encode('{"audio":{"sample_rate":22050}}')
    const modelRaw = new Uint8Array([0x08, 0x07, 0x12, 0xab, 0x00, 0xff, 0x9c])
    // 小配置（.onnx.json ~5KB）保留 CapacitorHttp（base64 形态）
    capacitorHttpGet.mockImplementation(async () => ({ data: btoa(String.fromCharCode(...configRaw)) }))
    // WebView fetch 全灭（CORS）→ 两文件都落原生通道
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('capacitor-local://')) {
        // convertFileSrc 读回：返回模型真二进制
        return { ok: true, blob: async () => new Blob([modelRaw]) } as unknown as Response
      }
      throw new TypeError('Failed to fetch')
    }))
    const mod = await loadEngine()
    await mod.preloadPiperModel()

    // .onnx 请求不再上桥（CapacitorHttp arraybuffer 过桥 28MB+ 挂死判例）
    const httpUrls = capacitorHttpGet.mock.calls.map((call) => String((call[0] as { url: string }).url))
    expect(httpUrls).toHaveLength(1)
    expect(httpUrls[0]).toContain('.onnx.json')
    // FileTransfer 收到的是模型 URL（.onnx）
    expect(fileTransferDownload).toHaveBeenCalledTimes(1)
    const transferUrl = String((fileTransferDownload.mock.calls[0][0] as { url: string }).url)
    expect(transferUrl).toContain('.onnx')
    expect(transferUrl).not.toContain('.json')
    // 读回产物为真二进制落盘
    expect([...opfsFiles.get('zh_CN-huayan-medium.onnx')!]).toEqual([...modelRaw])
    expect(opfsFiles.get('zh_CN-huayan-medium.onnx.json')![0]).toBe(0x7b)
  })

  it('会话构建期广播不确定态（-2），结束后回空闲（合法长静默可见）', async () => {
    storedMock.mockResolvedValue(['zh_CN-huayan-medium'])
    seedHealthyPiperFiles()
    let releaseSession!: () => void
    const gate = new Promise<void>((resolve) => { releaseSession = resolve })
    createMock.mockImplementationOnce(() => gate)
    vi.stubGlobal('fetch', vi.fn())
    const mod = await loadEngine()
    const seen: number[] = []
    const unsubscribe = mod.subscribePiperDownloadProgress((percent) => seen.push(percent))
    const done = mod.preloadPiperModel()
    await vi.waitFor(() => expect(seen).toContain(mod.PROGRESS_INDETERMINATE))
    releaseSession()
    await done
    unsubscribe()
    expect(seen[seen.length - 1]).toBe(-1)
  })

  it('会话构建 600s 上限：超时 reject 且 sessionPromise 重置可重试', async () => {
    vi.useFakeTimers()
    try {
      storedMock.mockResolvedValue(['zh_CN-huayan-medium'])
      seedHealthyPiperFiles()
      vi.stubGlobal('fetch', vi.fn())
      // 首次构建永不决议（OPFS 载入挂死）→ 600s 兜底 reject；重试成功
      createMock.mockImplementationOnce(() => new Promise(() => undefined))
      const mod = await loadEngine()
      const first = mod.preloadPiperModel()
      const expectation = expect(first).rejects.toThrow('会话构建超时')
      await vi.advanceTimersByTimeAsync(600000)
      await expectation
      createMock.mockResolvedValueOnce(undefined)
      await expect(mod.preloadPiperModel()).resolves.toBeUndefined()
      expect(createMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('normalizePiperDownloadPercent', () => {
  it('非负百分比原样透传', async () => {
    const mod = await loadEngine()
    expect(mod.normalizePiperDownloadPercent(0)).toBe(0)
    expect(mod.normalizePiperDownloadPercent(47)).toBe(47)
    expect(mod.normalizePiperDownloadPercent(100)).toBe(100)
  })

  it('不确定态（-2）原样透传给 UI 呈现，空闲（-1）等其他负值返回 null', async () => {
    const mod = await loadEngine()
    expect(mod.PROGRESS_INDETERMINATE).toBe(-2)
    expect(mod.normalizePiperDownloadPercent(mod.PROGRESS_INDETERMINATE)).toBe(-2)
    expect(mod.normalizePiperDownloadPercent(-1)).toBeNull()
    expect(mod.normalizePiperDownloadPercent(-3)).toBeNull()
  })
})

describe('PiperEngine', () => {
  // ── Audio Fake（合成出的 wav 经 HTMLAudioElement 播放）──
  class FakeAudio {
    static instances: FakeAudio[] = []
    src = ''
    playbackRate = 1
    onended: (() => void) | null = null
    onerror: (() => void) | null = null
    play = vi.fn(() => Promise.resolve())
    pause = vi.fn()
    removeAttribute = vi.fn()
    constructor() {
      FakeAudio.instances.push(this)
    }
  }

  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
    storedMock.mockResolvedValue(['zh_CN-huayan-medium'])
    predictMock.mockClear()
    predictMock.mockImplementation(async (text: string) => new Blob([`wav:${text}`]))
    createMock.mockReset()
    createMock.mockResolvedValue({ predict: predictMock })
    fileTransferDownload.mockReset()
    nativeState.native = false
    FakeAudio.instances = []
    vi.stubGlobal('Audio', FakeAudio)
    installFakeOpfs()
    // stored() 报已存储须配健康缓存文件，否则 piperModelStored 体检不过会去走下载
    seedHealthyPiperFiles()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('后台预合成下一分块，speak 命中后不重复推理', async () => {
    const { PiperEngine } = await loadEngine()
    const engine = new PiperEngine()

    engine.prepare('第二句。')
    await vi.waitFor(() => expect(predictMock).toHaveBeenCalledTimes(1))

    const onDone = vi.fn()
    const onError = vi.fn()
    engine.speak('第二句。', { rate: 1, lang: 'zh-CN' }, { onDone, onError })
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1))
    // 复用预合成产物：总推理次数仍为 1
    expect(predictMock).toHaveBeenCalledTimes(1)

    FakeAudio.instances[0].onended?.()
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('未命中预合成的分块现场推理', async () => {
    const { PiperEngine } = await loadEngine()
    const engine = new PiperEngine()

    engine.prepare('第二句。')
    await vi.waitFor(() => expect(predictMock).toHaveBeenCalledTimes(1))

    engine.speak('第三句。', { rate: 1, lang: 'zh-CN' }, { onDone: vi.fn(), onError: vi.fn() })
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1))
    expect(predictMock).toHaveBeenCalledTimes(2)
  })

  it('现场推理与后台预合成经串行队列执行，绝不并发', async () => {
    const { PiperEngine } = await loadEngine()
    let running = 0
    let maxRunning = 0
    predictMock.mockImplementation(async (text: string) => {
      running += 1
      maxRunning = Math.max(maxRunning, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running -= 1
      return new Blob([`wav:${text}`])
    })

    const engine = new PiperEngine()
    // 首块现场推理仍在排队/执行时就预合成下一块：两次推理必须先后串行
    engine.speak('第一句。', { rate: 1, lang: 'zh-CN' }, { onDone: vi.fn(), onError: vi.fn() })
    engine.prepare('第二句。')

    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1))
    await vi.waitFor(() => expect(predictMock).toHaveBeenCalledTimes(2))
    expect(maxRunning).toBe(1)
  })

  it('在途推理合并：poke 重排同文本 speak 不再堆积重复 predict（底层调用数不增）', async () => {
    const { PiperEngine } = await loadEngine()
    // 慢推理：第一次 speak 仍在合成中，poke 重排的第二次 speak 同文本到达
    predictMock.mockImplementation(async (text: string) => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return new Blob([`wav:${text}`])
    })
    const engine = new PiperEngine()
    const handlers = () => ({ onDone: vi.fn(), onError: vi.fn() })

    engine.speak('第一句。', { rate: 1, lang: 'zh-CN' }, handlers())
    engine.speak('第一句。', { rate: 1, lang: 'zh-CN' }, handlers())

    await new Promise((resolve) => setTimeout(resolve, 60))
    // 同文本在途请求合并：底层只推理一次，两次 speak 共享同一产物
    expect(predictMock).toHaveBeenCalledTimes(1)
  })

  it('setRate 直播放变速：合成与倍速无关，播放中切倍速零重推理', async () => {
    const { PiperEngine } = await loadEngine()
    const engine = new PiperEngine()

    // 合成完成前（无播放对象）：不可直播放变速
    let releasePredict!: (blob: Blob) => void
    predictMock.mockImplementationOnce(() => new Promise<Blob>((resolve) => { releasePredict = resolve }))
    const speakHandlers = { onDone: vi.fn(), onError: vi.fn() }
    engine.speak('第一句。', { rate: 1, lang: 'zh-CN' }, speakHandlers)
    await vi.waitFor(() => expect(predictMock).toHaveBeenCalledTimes(1))
    expect(engine.setRate(2)).toBe(false)

    releasePredict(new Blob(['wav']))
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1))
    // 播放中：直播放变速生效，不重推理
    expect(engine.setRate(2)).toBe(true)
    expect(FakeAudio.instances[0].playbackRate).toBe(2)
    expect(predictMock).toHaveBeenCalledTimes(1)

    FakeAudio.instances[0].onended?.()
    expect(speakHandlers.onDone).toHaveBeenCalledTimes(1)
  })
})
