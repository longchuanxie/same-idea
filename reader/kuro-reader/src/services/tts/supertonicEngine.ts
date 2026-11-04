import { playBlob, type BlobPlaybackControls } from './blobPlayback';
import { withTimeoutMs } from './timeout';
import type { TtsEngine, TtsSpeakContext, TtsSpeakHandlers } from './types';

/**
 * Supertonic 本地神经引擎（试验档，真机验收中）：
 * transformers.js × onnx-community/Supertonic-TTS-ONNX（262MB fp32，WASM 推理）。
 * 与 Piper 的差异：扩散式合成（5 步去噪）、44.1kHz 高采样率、10 个预设音色、
 * 支持模型内变速（speed）——倍速在合成时生效，播放端恒 1.0 不做二次变速。
 *
 * 模型获取（hf-mirror 判例：resolve-cache 对第三方 Origin 一律 403「credentials
 * expired」——2026-11 上游新增防盗链，WebView fetch 全灭、无 Origin 的原生栈放行）：
 * 原生平台经 CapacitorHttp 自下载全部文件，预填充 transformers-cache（transformers
 * 的 URL 构造与预填 key 严格一致，pipeline 全命中零网络）；Web 平台走 HF 官方
 * （桌面网络可达且 CORS 全开）。音色 bin 预取进内存转 blob URL，合成零网络。
 * ort WASM 本地伺服于 /st-wasm/（与库内 onnxruntime-web 版本严格配套）。
 */

/** 预设音色（F=女声 M=男声） */
export const SUPERTONIC_VOICE_IDS = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'] as const;
export type SupertonicVoiceId = (typeof SUPERTONIC_VOICE_IDS)[number];
export const DEFAULT_SUPERTONIC_VOICE: SupertonicVoiceId = 'F1';

const MODEL_ID = 'onnx-community/Supertonic-TTS-ONNX';
/** 原生通道主源（无 Origin 头放行）；Web 平台回退 HF 官方（CORS 全开） */
const PRIMARY_HOST = 'https://hf-mirror.com';
const FALLBACK_HOST = 'https://huggingface.co';
/** 扩散去噪步数：官方默认 5（速度/质量平衡点） */
const INFERENCE_STEPS = 5;
/** 模型内变速的钳制范围 */
const SPEED_MIN = 0.5;
const SPEED_MAX = 2;
/** transformers.js 的 Cache API 缓存名（其内部约定） */
const TRANSFORMERS_CACHE = 'transformers-cache';
/** sha 固化的本地存储键：仓库更新不打穿已下载的 262MB（缓存被清才取新 sha） */
const SHA_STORAGE_KEY = 'kuro-supertonic-sha';

/** 模型文件清单（下载顺序：小文件先行快速失败，三个大权重殿后） */
const MODEL_FILES = [
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/text_encoder.onnx',
  'onnx/latent_denoiser.onnx',
  'onnx/voice_decoder.onnx',
  ...SUPERTONIC_VOICE_IDS.map((voice) => `voices/${voice}.bin`),
  'onnx/text_encoder.onnx_data',
  'onnx/voice_decoder.onnx_data',
  'onnx/latent_denoiser.onnx_data',
] as const;

/** 进度通道特殊值：-2 = 文件齐备、正在构建推理管线（真机首次可达数分钟） */
export const SUPERTONIC_PROGRESS_INITIALIZING = -2;
/** 下载完成（文件全部就绪）的进度值——100 只在管线真正可合成时发出 */
const PROGRESS_FILES_COMPLETE = 99;

/** wasm 推理 proxy 模式：ONNX 自建 Worker 跑推理（Capacitor WebView 无 COOP/COEP，
 *  单线程 WASM 默认在主线程推理，RTF≈1 的 200 字块独占主线程 30-60s 整页冻结）。
 *  proxy 加载失败（blob worker CSP/wasm MIME 等环境差异）时回退主线程并广播告知 */
let wasmProxyActive = false;
let wasmProxySettled = false;
const wasmFallbackListeners = new Set<() => void>();

/** 当前推理是否已确认跑在 Worker（proxy）线程 */
export function isSupertonicWasmProxyActive(): boolean {
  return wasmProxyActive;
}

/** 订阅「proxy 失败回退主线程」一次性事件（UI 明示用；回调触发后自动退订） */
export function subscribeSupertonicWasmFallback(listener: () => void): () => void {
  if (wasmProxySettled && !wasmProxyActive) {
    listener();
    return () => undefined;
  }
  wasmFallbackListeners.add(listener);
  return () => {
    wasmFallbackListeners.delete(listener);
  };
}

function emitWasmFallback(): void {
  wasmProxySettled = true;
  wasmFallbackListeners.forEach((listener) => listener());
  wasmFallbackListeners.clear();
}

type TtsPipeline = {
  (text: string, options: {
    speaker_embeddings: string;
    num_inference_steps: number;
    speed: number;
  }): Promise<{ audio: Float32Array; sampling_rate: number; toBlob(): Promise<Blob> }>;
};

let pipePromise: Promise<TtsPipeline> | null = null;

/** 下载进度广播（与 piper 的订阅通道平行：UI 各自挂各自的下载行） */
let progressPercent = -1;
const progressListeners = new Set<(percent: number, detail?: { done: number; total: number }) => void>();

export function subscribeSupertonicDownloadProgress(
  listener: (percent: number, detail?: { done: number; total: number }) => void
): () => void {
  progressListeners.add(listener);
  listener(progressPercent);
  return () => {
    progressListeners.delete(listener);
  };
}

function emitProgress(percent: number, detail?: { done: number; total: number }): void {
  progressPercent = percent;
  progressListeners.forEach((listener) => listener(percent, detail));
}

/** 单文件原生下载超时：大文件按 0.5MB/s 下限放宽（镜像实测 3-4MB/s） */
const MODEL_FILE_DOWNLOAD_TIMEOUT_MS = 600000;
/** mirror revision API 超时：停滞（弱网/TCP 半开）时按超时报错，pipePromise 可重试 */
const REVISION_FETCH_TIMEOUT_MS = 12000;
/** 管线构建上限：262MB WASM session 合法耗时数分钟，但不得静默永挂 */
const PIPELINE_BUILD_TIMEOUT_MS = 600000;

/**
 * 原生栈下载（无 Origin/CORS 概念，绕过 mirror 对浏览器 Origin 的 403 防盗链）。
 * 路线判例（2026-11 实测）：CapacitorHttp 的 arraybuffer 过桥在 28MB+ 挂死
 * （base64 逐块拼接过桥），大文件必须 FileTransfer 原生直写文件 + convertFileSrc
 * 本地流式读回（WebView shouldInterceptRequest 原生级吞吐，桥上零字节）。
 * Web 平台退化为 fetch（官方源 CORS 全开）。
 */
async function fetchModelBytes(url: string, fileName: string): Promise<Uint8Array> {
  const { Capacitor } = await import('@capacitor/core');
  if (!Capacitor.isNativePlatform()) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  const { FileTransfer } = await import('@capacitor/file-transfer');
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  const path = `st-model/${fileName}`;
  let uri: string;
  try {
    uri = (await Filesystem.getUri({ directory: Directory.Cache, path })).uri;
  } catch {
    // 文件不存在时 getUri 抛错——建空档再取（FileTransfer 需要目标 URI）
    await Filesystem.writeFile({ directory: Directory.Cache, path, data: '' });
    uri = (await Filesystem.getUri({ directory: Directory.Cache, path })).uri;
  }
  try {
    await Promise.race([
      FileTransfer.downloadFile({ url, path: uri, progress: false }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('模型文件下载超时')), MODEL_FILE_DOWNLOAD_TIMEOUT_MS)
      ),
    ]);
    const res = await fetch(Capacitor.convertFileSrc(uri));
    if (!res.ok) throw new Error(`本地读取失败 HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  } finally {
    void Filesystem.deleteFile({ directory: Directory.Cache, path }).catch(() => undefined);
  }
}

/** 进程内音色字节缓存（合成时转 blob URL，零网络零跨源） */
const voiceBytes = new Map<SupertonicVoiceId, Uint8Array>();
/** 最近一次成功使用的模型基座（音色补拉沿用，避免二次解析源） */
let cachedModelBase: string | null = null;

/** 解析当前应使用的模型基座 URL：原生 = mirror resolve-cache（sha 固化）；
 *  Web = HF 官方 resolve。返回 null 表示 mirror 侧 sha 预取失败且非 Web。 */
async function resolveModelBase(isNative: boolean): Promise<{ base: string; sha: string | null } | null> {
  if (!isNative) return { base: `${FALLBACK_HOST}/${MODEL_ID}/resolve/main/`, sha: null };
  let sha = localStorage.getItem(SHA_STORAGE_KEY);
  if (!sha) {
    // 裸 await fetch 的停滞会让 createPipeline 永挂 → pipePromise 永 pending →
    // 串行队列队头死（治挂死 L1）：12s 兜底 reject，失败不落 sha，下次重试
    const rev = await withTimeoutMs(
      fetch(`${PRIMARY_HOST}/api/models/${MODEL_ID}/revision/main`),
      REVISION_FETCH_TIMEOUT_MS,
      `模型源 revision 获取超时（${REVISION_FETCH_TIMEOUT_MS / 1000}s）`
    );
    if (!rev.ok) return null;
    sha = ((await rev.json()) as { sha?: string }).sha ?? null;
    if (!sha) return null;
    localStorage.setItem(SHA_STORAGE_KEY, sha);
  }
  return { base: `${PRIMARY_HOST}/api/resolve-cache/models/${MODEL_ID}/${sha}/`, sha };
}

/** 自下载缺失文件并预填充 transformers-cache（transformers 随后全命中零网络）。
 *  已在缓存里的文件直接跳过（262MB 只下一次）。 */
async function ensureModelCached(base: string): Promise<void> {
  const cache = await caches.open(TRANSFORMERS_CACHE);
  let done = 0;
  for (const file of MODEL_FILES) {
    const url = base + file;
    if (!(await cache.match(url))) {
      const bytes = await fetchModelBytes(url, file.replace(/\//g, '_'));
      await cache.put(url, new Response(bytes, { headers: { 'content-length': String(bytes.length) } }));
      if (file.startsWith('voices/')) {
        const voice = file.split('/')[1].split('.')[0] as SupertonicVoiceId;
        voiceBytes.set(voice, bytes);
      }
    }
    done += 1;
    emitProgress(Math.min(PROGRESS_FILES_COMPLETE - 1, Math.round((done / MODEL_FILES.length) * PROGRESS_FILES_COMPLETE)), { done, total: MODEL_FILES.length });
  }
  emitProgress(PROGRESS_FILES_COMPLETE, { done: MODEL_FILES.length, total: MODEL_FILES.length });
}

/** 构建 transformers 管线（wasm proxy 优先：推理移出主线程，治整页冻结） */
async function buildPipeline(transformers: typeof import('@huggingface/transformers')): Promise<TtsPipeline> {
  // ort WASM 本地伺服（/st-wasm/ 与库内嵌套 onnxruntime-web 版本严格配套）
  const wasm = transformers.env.backends.onnx.wasm;
  if (wasm) wasm.wasmPaths = '/st-wasm/';
  // proxy=true 让 ORT 自建 worker 跑 WASM 推理（WebView 无 crossOriginIsolated，
  //  numThreads 恒 1，若留在调用线程 = 主线程，整页在每次推理期间冻结）。
  // worker 加载失败（CSP/MIME 等）时 pipeline 构建抛错 → 回退主线程重试一次并广播
  if (wasm) wasm.proxy = true;
  try {
    const pipe = (await withTimeoutMs(
      transformers.pipeline('text-to-speech', MODEL_ID, { device: 'wasm' }) as Promise<unknown>,
      PIPELINE_BUILD_TIMEOUT_MS,
      `Supertonic 管线构建超时（${PIPELINE_BUILD_TIMEOUT_MS / 1000}s）`
    )) as unknown as TtsPipeline;
    wasmProxyActive = true;
    wasmProxySettled = true;
    return pipe;
  } catch (error) {
    if (!wasm || wasm.proxy !== true) throw error;
    wasm.proxy = false;
    emitWasmFallback();
    const pipe = (await withTimeoutMs(
      transformers.pipeline('text-to-speech', MODEL_ID, { device: 'wasm' }) as Promise<unknown>,
      PIPELINE_BUILD_TIMEOUT_MS,
      `Supertonic 管线构建超时（${PIPELINE_BUILD_TIMEOUT_MS / 1000}s）`
    )) as unknown as TtsPipeline;
    wasmProxyActive = false;
    wasmProxySettled = true;
    return pipe;
  }
}

async function createPipeline(): Promise<TtsPipeline> {
  const transformers = await import('@huggingface/transformers');
  const { Capacitor } = await import('@capacitor/core');
  const isNative = Capacitor.isNativePlatform();
  const source = await resolveModelBase(isNative);
  if (!source) throw new Error('模型源不可达（镜像 sha 预取失败）');
  cachedModelBase = source.base;
  await ensureModelCached(source.base);
  // 文件齐备 → 管线构建（真机首次构建 262MB WASM session 可达数分钟，600s 上限兜终态）
  emitProgress(SUPERTONIC_PROGRESS_INITIALIZING);
  transformers.env.allowLocalModels = false;
  transformers.env.remoteHost = source.sha
    ? PRIMARY_HOST
    : FALLBACK_HOST;
  if (source.sha) transformers.env.remotePathTemplate = `api/resolve-cache/models/{model}/${source.sha}/`;
  const pipe = await buildPipeline(transformers);
  emitProgress(100);
  return pipe;
}

function getPipeline(): Promise<TtsPipeline> {
  pipePromise ??= createPipeline().catch((error) => {
    // 失败/超时统一重置：pending 永挂的 pipePromise 会让下一次调用拿到死 promise
    pipePromise = null;
    emitProgress(-1);
    throw error;
  });
  return pipePromise;
}

/** 重置进程级状态（编排器 poke 分级升级用）：丢弃 pending 的管线构建与会话 */
export function resetSupertonicEngineState(): void {
  pipePromise = null;
  emitProgress(-1);
}

/** 音色缺失时按需补拉（进程重启后的首块合成前） */
async function ensureVoiceBytes(base: string): Promise<void> {
  const missing = SUPERTONIC_VOICE_IDS.filter((voice) => !voiceBytes.has(voice));
  if (missing.length === 0) return;
  const cache = await caches.open(TRANSFORMERS_CACHE);
  for (const voice of missing) {
    const url = `${base}voices/${voice}.bin`;
    const cached = await cache.match(url);
    const bytes = cached
      ? new Uint8Array(await cached.arrayBuffer())
      : await fetchModelBytes(url, `voices/${voice}.bin`.replace(/\//g, '_'));
    voiceBytes.set(voice, bytes);
  }
}

/** 模型是否已就绪（Cache API 里有任一版本的大权重文件）。就绪即零下载秒起播；
 *  未就绪时启用该引擎会在首次 speak 前触发约 260MB 下载（调用方应先弹确认框）。 */
export async function isSupertonicModelReady(): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open(TRANSFORMERS_CACHE);
    const keys = await cache.keys();
    return keys.some((req) => req.url.endsWith('latent_denoiser.onnx_data'));
  } catch {
    return false;
  }
}

/** 模型是否正在下载/构建管线（供 UI 展示进度行/避免重复弹确认框/编排器 phase 豁免）。
 *  progress 初始 -1（sha 预取期无进度事件）也曾误报 false → 确认框重复弹：凡
 *  pipePromise 在途且未到 100 即视为进行中 */
export function isSupertonicDownloading(): boolean {
  return pipePromise != null && progressPercent !== 100;
}

/** 预热（确认框「下载并启用」后调用）：触发模型下载与管线构建 */
export function warmSupertonicModel(): Promise<unknown> {
  return getPipeline();
}

export class SupertonicEngine implements TtsEngine {
  readonly id = 'supertonic' as const;
  readonly label = 'Supertonic';
  private tokenRef = 0;
  private playback: BlobPlaybackControls | null = null;
  /** 后台预合成产物（缓存键 = 文本 × 倍速：speed 在合成时生效） */
  private prefetch: { text: string; rate: number; promise: Promise<Blob> } | null = null;
  /** 扩散模型单实例串行推理（并发无合同且内存吃紧） */
  private queue: Promise<unknown> = Promise.resolve();
  /** 在途合成合并表（键 = 文本 × 倍速）：poke/切档重排同块时复用在途推理，
   *  不再往串行队列队头后面堆积重复 synth（治队列无限增长） */
  private inflightSynth = new Map<string, Promise<Blob>>();

  isAvailable(): boolean {
    return typeof window !== 'undefined';
  }

  /** 当前分块播放期间后台预合成下一分块，消除块间合成间隙（RTF≈1，预取关键） */
  prepare(text: string, ctx: TtsSpeakContext): void {
    if (this.prefetch?.text === text && this.prefetch.rate === ctx.rate) return;
    const promise = this.enqueueSynth(text, ctx.rate);
    promise.catch(() => undefined);
    this.prefetch = { text, rate: ctx.rate, promise };
  }

  speak(text: string, ctx: TtsSpeakContext, handlers: TtsSpeakHandlers): void {
    const token = ++this.tokenRef;
    void this.speakAsync(text, ctx, handlers, token);
  }

  private enqueueSynth(text: string, rate: number): Promise<Blob> {
    // speed 在合成期生效：rate 必须入合并键（piper 结果与倍速无关只入 text，不可统一）
    const key = `${rate}\u0000${text}`;
    const existing = this.inflightSynth.get(key);
    if (existing) return existing;
    const result = this.queue.then(() => this.synthesize(text, rate));
    this.queue = result.catch(() => undefined);
    const settled = result.finally(() => this.inflightSynth.delete(key));
    // Map 里存 settle 即清的视图；吞掉 rejection 防 unhandled（消费方各自 await result）
    settled.catch(() => undefined);
    this.inflightSynth.set(key, result);
    return result;
  }

  private async synthesize(text: string, rate: number): Promise<Blob> {
    const pipe = await getPipeline();
    const voice = currentVoice();
    let bytes = voiceBytes.get(voice);
    if (!bytes) {
      const base = cachedModelBase
        ?? (await resolveModelBase((await import('@capacitor/core')).Capacitor.isNativePlatform()))?.base
        ?? `${PRIMARY_HOST}/${MODEL_ID}/resolve/main/`;
      await ensureVoiceBytes(base);
      bytes = voiceBytes.get(voice);
      if (!bytes) throw new Error('Supertonic 音色获取失败');
    }
    // blob URL 喂音色：不赌 transformers 对 speaker_embeddings 的缓存行为，零网络
    const voiceUrl = URL.createObjectURL(new Blob([bytes]));
    try {
      const audio = await pipe(text, {
        speaker_embeddings: voiceUrl,
        num_inference_steps: INFERENCE_STEPS,
        speed: Math.min(SPEED_MAX, Math.max(SPEED_MIN, rate)),
      });
      return audio.toBlob();
    } finally {
      URL.revokeObjectURL(voiceUrl);
    }
  }

  private async speakAsync(
    text: string,
    ctx: TtsSpeakContext,
    handlers: TtsSpeakHandlers,
    token: number
  ): Promise<void> {
    try {
      const prefetch = this.prefetch?.text === text && this.prefetch.rate === ctx.rate
        ? this.prefetch.promise
        : null;
      this.prefetch = null;
      const wav = await (prefetch ?? this.enqueueSynth(text, ctx.rate));
      if (token !== this.tokenRef) return;
      // speed 已在合成时生效：播放端恒 1.0，避免双重变速
      this.playback = playBlob(wav, { ...ctx, rate: 1 }, {
        onDone: () => {
          this.playback = null;
          handlers.onDone();
        },
        onError: (error) => {
          this.playback = null;
          handlers.onError(error);
        },
      }, () => token !== this.tokenRef);
    } catch (error) {
      if (token !== this.tokenRef) return;
      handlers.onError(error instanceof Error ? error : new Error('Supertonic 语音合成失败'));
    }
  }

  pause(): void {
    this.playback?.pause();
  }

  resume(): void {
    this.playback?.resume();
  }

  cancel(): void {
    this.tokenRef += 1;
    this.playback?.stop();
    this.playback = null;
  }

  dispose(): void {
    this.cancel();
    this.prefetch = null;
    this.inflightSynth.clear();
  }
}

/**
 * 当前音色的进程内读取（引擎实例由 engineSelector 单例化，音色经设置传入的
 * 通路会引入实例重建——改设置即换 embedding，模型不重载）。延迟绑定读取。
 */
let voiceOverride: SupertonicVoiceId | null = null;

export function setSupertonicVoice(voice: SupertonicVoiceId): void {
  voiceOverride = voice;
}

function currentVoice(): SupertonicVoiceId {
  return voiceOverride ?? DEFAULT_SUPERTONIC_VOICE;
}
