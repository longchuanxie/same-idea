import { CapacitorHttp } from '@capacitor/core';
import type * as PiperTts from '@mintplex-labs/piper-tts-web';

import { playBlob, type BlobPlaybackControls } from './blobPlayback';
import { withTimeoutMs } from './timeout';
import type { TtsEngine, TtsSpeakContext, TtsSpeakHandlers } from './types';

/** Piper 中文音色(单女声,medium 质量 ~60-80MB,首次使用时下载并存入 OPFS) */
export const PIPER_VOICE_ID = 'zh_CN-huayan-medium';

/** 模型仓（Piper 官方音色库镜像） */
const MODEL_REPO = 'diffusionstudio/piper-voices';
/** 模型文件源顺序：HF 直连（官方 CDN 固定 CORS，部分网络不可达）→ hf-mirror（国内可达，
 *  但其 /resolve 的 307 在 Chromium cors 模式下复检必败——实测，需经 revision API 走
 *  /api/resolve-cache 直出）→ ModelScope 魔搭（纯国内链路，hf-mirror 的 CDN 对 Android
 *  原生栈偶发 TLS 链验证失败时的兜底——实测） */
const MODEL_HF_ORIGIN = `https://huggingface.co/${MODEL_REPO}`;
const MODEL_MIRROR_ORIGIN = 'https://hf-mirror.com';
/** 模型相对路径（与库内 PATH_MAP[voiceId] 一致） */
const MODEL_RELATIVE_PATH = 'zh/zh_CN/huayan/medium/zh_CN-huayan-medium.onnx';
/** 单源连接超时：超时未响应即切换下一源（进入流式读取后不再限时） */
const MODEL_SOURCE_CONNECT_TIMEOUT_MS = 12000;
/** 模型体进度映射到 5-95% 区间（0% 留给开始、100% 只在写入 OPFS 完成后发出） */
const MODEL_PROGRESS_RANGE_START = 5;
const MODEL_PROGRESS_RANGE_SPAN = 90;
/** 原生通道下载读取超时（大文件走慢速镜像时放宽） */
const MODEL_DOWNLOAD_READ_TIMEOUT_MS = 600000;
/** 流式读取的不活动超时：连接建立后单次 read() 停滞超过该窗口判死源切换下一源
 *  （旧实现进入流式读取后完全不限时，停滞流会把 activeDownload 永久挂死） */
const MODEL_STREAM_IDLE_TIMEOUT_MS = 30000;
/** 会话构建上限：OPFS 载入 + wasm 初始化合法耗时数十秒，但不得静默永挂 */
const SESSION_BUILD_TIMEOUT_MS = 600000;
/** 原生直写大文件的单文件超时（与 supertonic 同款 FileTransfer 路线） */
const NATIVE_FILE_TRANSFER_TIMEOUT_MS = 600000;
/** 进度值：-2 = 原生通道下载中（无细粒度进度）；-1 = 空闲 */
export const PROGRESS_INDETERMINATE = -2;

/** 订阅方口径：>=0 原样百分比；-2 不确定态原样透传；其余（-1 空闲）返回 null 表示不显示 */
export function normalizePiperDownloadPercent(percent: number): number | null {
  if (percent >= 0) return percent;
  return percent === PROGRESS_INDETERMINATE ? PROGRESS_INDETERMINATE : null;
}

type PiperModule = typeof PiperTts;
type PiperSession = InstanceType<PiperModule['TtsSession']>;

/** OPFS 内音色包目录与两个文件名（writeModelBlobToOpfs / 库 stored() 共用同一约定） */
const PIPER_OPFS_DIR = 'piper';
const PIPER_CONFIG_NAME = `${PIPER_VOICE_ID}.onnx.json`;
const PIPER_MODEL_NAME = `${PIPER_VOICE_ID}.onnx`;

/**
 * 按库的 OPFS 约定写入模型文件：根目录 piper/ 下以模型 URL 尾段（<voiceId>.onnx[.json]）为键。
 * 库未导出 writeBlob（内部实现且强制 HF 域校验），TtsSession/stored() 读取同约定，自写可被识别。
 */
async function writeModelBlobToOpfs(basename: string, blob: Blob): Promise<void> {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle(PIPER_OPFS_DIR, { create: true });
  const file = await dir.getFileHandle(basename, { create: true });
  const writable = await file.createWritable();
  await writable.write(blob);
  await writable.close();
}

/**
 * CapacitorHttp 的 responseType:'arraybuffer' 两端实现回传的都是 base64 字符串
 * （Android 原生 readStreamAsBase64、Web readBlobAsBase64），并非 ArrayBuffer。
 * 直接 new Blob([data]) 会把 base64 文本当二进制落盘：配置文件在库侧 JSON.parse
 * 直接炸出 "Unexpected token 'e', \"ewogICJhdW\"..."，模型也无法加载。这里显式解码回字节。
 */
function capacitorHttpDataToBlob(data: unknown): Blob {
  if (typeof data !== 'string') return new Blob([data as ArrayBuffer]);
  const binary = atob(data.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes]);
}

/** 头部体检取样长度：远小于模型体积，读取只碰首个存储块 */
const FILE_HEAD_SAMPLE_BYTES = 64;

/** 读 OPFS 音色包文件的头几个字节（目录/文件不存在、读取失败均返回 null） */
async function readPiperFileHead(name: string): Promise<Uint8Array | null> {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(PIPER_OPFS_DIR);
    const file = await (await dir.getFileHandle(name)).getFile();
    return new Uint8Array(await file.slice(0, FILE_HEAD_SAMPLE_BYTES).arrayBuffer());
  } catch {
    return null;
  }
}

/** 纯 base64 文本可能的字节全集：字母表 + 填充符 + 空白（换行/回车/空格/制表） */
const BASE64_TEXT_BYTES = new Set<number>(
  [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=\n\r\t '].map((ch) => ch.charCodeAt(0))
);
/** JSON 对象首字节（健康配置 .onnx.json 必以它开头；base64 投毒文件以 'e' 等字母开头） */
const JSON_OBJECT_START_BYTE = '{'.charCodeAt(0);

/** 纯 base64 文本指纹：取样区间内全部字节都落在 base64 字母表 + 空白里（真二进制文件不可能全中） */
function isBase64TextHead(head: Uint8Array): boolean {
  if (head.length === 0) return false;
  for (let i = 0; i < head.length; i += 1) {
    if (!BASE64_TEXT_BYTES.has(head[i])) return false;
  }
  return true;
}

async function removePiperCacheFiles(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(PIPER_OPFS_DIR);
    await dir.removeEntry(PIPER_CONFIG_NAME).catch(() => undefined);
    await dir.removeEntry(PIPER_MODEL_NAME).catch(() => undefined);
  } catch {
    // 目录不存在即无缓存，无需清理
  }
}

/**
 * 已落盘文件是否健康：配置 .onnx.json 必以 '{' 开头（base64 投毒文件以 'e' 等开头）、
 * 模型 .onnx 是 protobuf 二进制绝不该是纯 base64 文本。检出投毒即清除两个文件，
 * 让下次 preload 走完整下载自愈（存量投毒不清除会被 stored() 的存在性判断永久放过）。
 */
async function piperFilesIntact(): Promise<boolean> {
  const configHead = await readPiperFileHead(PIPER_CONFIG_NAME);
  const modelHead = await readPiperFileHead(PIPER_MODEL_NAME);
  if (!configHead || !modelHead) return false;
  const intact = configHead[0] === JSON_OBJECT_START_BYTE && !isBase64TextHead(modelHead);
  if (!intact) await removePiperCacheFiles();
  return intact;
}

let modulePromise: Promise<PiperModule> | null = null;
let sessionPromise: Promise<PiperSession> | null = null;
/** 会话构建进行中（createSession 从发起到 settle）：编排器 phase 豁免的判据之一 */
let sessionBuilding = false;

function loadModule(): Promise<PiperModule> {
  modulePromise ??= import('@mintplex-labs/piper-tts-web');
  return modulePromise;
}

// ===== 音色包下载：去重 + 进度广播 =====

/** 进行中的预下载（并发触发共享同一次下载） */
let activeDownload: Promise<void> | null = null;
/** 完成前进度封顶值：100 只在下载真正结束（emitProgress(100)）时发出 */
const DOWNLOAD_PRE_COMPLETE_CAP = 95;
/** 下载进度百分比 0-100；-1 表示当前没有下载在进行 */
let progressPercent = -1;
const progressListeners = new Set<(percent: number) => void>();
/** 各文件完成度（模型 .onnx 为主件，附 .json 很小） */
const fileCompletion = new Map<string, number>();

function emitProgress(percent: number): void {
  progressPercent = percent;
  progressListeners.forEach((listener) => listener(percent));
}

/** 单文件进度 → 汇总百分比（多文件平均，只前进不回退，完成前封顶 95） */
function emitFileProgress(url: string, total: number, loaded: number): void {
  fileCompletion.set(url, total > 0 ? loaded / total : 0);
  let sum = 0;
  for (const value of fileCompletion.values()) sum += value;
  const percent = Math.min(DOWNLOAD_PRE_COMPLETE_CAP, Math.round((sum / Math.max(1, fileCompletion.size)) * 100));
  if (percent > progressPercent) emitProgress(percent);
}

/** 创建推理会话(模型已在 OPFS 时直接加载);失败后清空缓存以便重试。
 *  会话构建是「模型就绪后的一段合法长静默」（OPFS 载入全程无事件）：入口补
 *  不确定态进度让 UI 可见，600s 上限兜终态（超时 reset 可重试）。 */
function createSession(): Promise<PiperSession> {
  // onnxWasm 基座按环境切换：dev 下 Vite 只对 node_modules 的 ?import 模块请求正确伺服
  // （public 静态文件会 500）；生产构建 public/piper-wasm 随 dist 拷入 APK。
  const onnxWasmBase = import.meta.env.DEV ? '/node_modules/onnxruntime-web/dist/' : '/piper-wasm/';
  sessionPromise ??= loadModule()
    .then((tts) => {
      sessionBuilding = true;
      emitProgress(PROGRESS_INDETERMINATE);
      return withTimeoutMs(
        tts.TtsSession.create({
          voiceId: PIPER_VOICE_ID,
          // WASM 本地伺服：库默认 CDN（cdnjs/jsdelivr）在部分网络不可达，
          // 且 node_modules 的 ort JS 版本须与本地 wasm 匹配，防 CDN 版本漂移错配
          wasmPaths: {
            onnxWasm: onnxWasmBase,
            piperData: '/piper-wasm/piper_phonemize.data',
            piperWasm: '/piper-wasm/piper_phonemize.wasm',
          },
          // 会话初始化若仍需取模型（如朗读时自动重试路径），进度同样汇入广播
          progress: (progress) => emitFileProgress(progress.url, progress.total, progress.loaded),
        }),
        SESSION_BUILD_TIMEOUT_MS,
        `Piper 会话构建超时（${SESSION_BUILD_TIMEOUT_MS / 1000}s）`
      );
    })
    .catch((error) => {
      sessionPromise = null;
      throw error;
    })
    .finally(() => {
      sessionBuilding = false;
      // 独立会话构建（无下载在途）结束时收回不确定态；下载路径由 preload 的 finally 归位
      if (activeDownload == null) emitProgress(-1);
    });
  return sessionPromise;
}

/** 确保模型已就绪：缺失时（如取消过确认框后直接启用）走多源下载补齐 */
async function ensureModelReady(): Promise<void> {
  if (activeDownload) {
    await activeDownload;
    return;
  }
  if (!(await piperModelStored())) {
    await preloadPiperModel();
  }
}

/** 按源顺序拉取模型文件。每源两级尝试：
 *  1) window.fetch 流式（有细粒度进度；受源站 CORS 限制）
 *  2) CapacitorHttp 原生请求（无 CORS 限制，无细粒度进度，经 onIndeterminate 通知） */
type ModelSource = {
  label: string;
  /** 原生兜底通道的直拼 URL 基座（无 CORS，307 也能跟） */
  origin: string;
  /** 解析出 fetch 流式可用的最终 URL；失败时回退 origin 直拼 */
  resolveUrl: (relPath: string, signal: AbortSignal) => Promise<string>;
};

/** hf-mirror：/resolve 307 跳转的 CORS 复检在 Chromium 下必败（本地实测），
 *  经 revision API 拿 sha 后走 /api/resolve-cache 直出（单跳 302 到 CDN，实测可过） */
async function mirrorDirectUrl(relPath: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(`${MODEL_MIRROR_ORIGIN}/api/models/${MODEL_REPO}/revision/main`, {
    signal,
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const info = (await res.json()) as { sha?: string };
  if (!info.sha) throw new Error('镜像 revision API 未返回 sha');
  return `${MODEL_MIRROR_ORIGIN}/api/resolve-cache/models/${MODEL_REPO}/${info.sha}/${relPath}`;
}

/** ModelScope（魔搭，阿里国内 CDN）镜像仓：与官方音色包字节级同款（实测 63201294/4822 逐位一致），
 *  但文件改名为 model.onnx / model.onnx.json，需按尾缀映射 */
const MODEL_SCOPE_REPO_API = 'https://modelscope.cn/api/v1/models/Trelis/piper-zh-cn-huayan-medium/repo';
function modelScopeUrl(relPath: string): string {
  const fileName = relPath.endsWith('.json') ? 'model.onnx.json' : 'model.onnx';
  return `${MODEL_SCOPE_REPO_API}?FilePath=${fileName}&Revision=master`;
}

const MODEL_SOURCES: ModelSource[] = [
  {
    label: 'HF 直连',
    origin: MODEL_HF_ORIGIN,
    resolveUrl: async (relPath) => `${MODEL_HF_ORIGIN}/resolve/main/${relPath}`,
  },
  {
    label: 'hf-mirror',
    origin: `${MODEL_MIRROR_ORIGIN}/${MODEL_REPO}/resolve/main`,
    resolveUrl: mirrorDirectUrl,
  },
  {
    // 国内第三源：hf-mirror 的 CDN 对 Android 原生栈偶发 TLS 链验证失败（实测），
    // 魔搭为纯国内链路兜底；其 API 无 CORS 头，流式必拦、恒走原生通道（base64 解码已就位）
    label: 'ModelScope',
    origin: MODEL_SCOPE_REPO_API,
    resolveUrl: async (relPath) => modelScopeUrl(relPath),
  },
];

/**
 * 原生直写下载大文件（FileTransfer → Cache 目录 → convertFileSrc 流式读回）：
 * CapacitorHttp 的 arraybuffer 过桥在 28MB+ 实测挂死（base64 逐块拼接过桥，仓库
 * supertonic 判例），63MB 模型绝不能上桥——与 supertonic 同款路线，桥上零字节。
 */
async function fetchModelBytesNative(url: string, fileName: string): Promise<Blob> {
  const { Capacitor } = await import('@capacitor/core');
  const { FileTransfer } = await import('@capacitor/file-transfer');
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  const path = `piper-model/${fileName}`;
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
        setTimeout(() => reject(new Error('模型文件下载超时')), NATIVE_FILE_TRANSFER_TIMEOUT_MS)
      ),
    ]);
    const res = await fetch(Capacitor.convertFileSrc(uri));
    if (!res.ok) throw new Error(`本地读取失败 HTTP ${res.status}`);
    return await res.blob();
  } finally {
    void Filesystem.deleteFile({ directory: Directory.Cache, path }).catch(() => undefined);
  }
}

async function fetchModelFile(
  relPath: string,
  onProgress: (loaded: number, total: number) => void,
  onIndeterminate: () => void
): Promise<Blob> {
  let lastError: unknown = null;
  for (const source of MODEL_SOURCES) {
    const fallbackUrl = `${source.origin}/${relPath}`;
    // 一级：fetch 流式（进度）。mirror 的 sha 解析也在连接超时守护内。
    const controller = new AbortController();
    const connectTimer = setTimeout(() => controller.abort(), MODEL_SOURCE_CONNECT_TIMEOUT_MS);
    let url = fallbackUrl;
    try {
      url = await source.resolveUrl(relPath, controller.signal);
      const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      clearTimeout(connectTimer);
      const total = Number(res.headers.get('Content-Length') ?? 0);
      const reader = res.body?.getReader();
      if (reader) {
        const chunks: BlobPart[] = [];
        let loaded = 0;
        for (;;) {
          // 滑动不活动超时：流建立后单次 read() 停滞 30s 判死源（abort 传导 +
          // race 兜底），不再无限等——停滞流曾把 activeDownload 永久挂死
          const { done, value } = await withTimeoutMs(
            reader.read(),
            MODEL_STREAM_IDLE_TIMEOUT_MS,
            '模型下载流停滞超时'
          );
          if (done) break;
          chunks.push(value);
          loaded += value.length;
          if (total > 0) onProgress(loaded, total);
        }
        return new Blob(chunks);
      }
      return new Blob([await res.arrayBuffer()]);
    } catch (error) {
      clearTimeout(connectTimer);
      controller.abort();
      lastError = error;
    }
    // 二级：原生通道（WebView 跨源被 CORS 拦截时仍可下载；原生栈无 CORS 且能跟随
    // 307/302，镜像解析失败时回退 origin 直拼 URL）。原生平台的大文件（.onnx 63MB）
    // 走 FileTransfer 原生直写 + convertFileSrc 读回（CapacitorHttp 过桥 28MB+ 挂死，
    // supertonic 判例）；Web 平台与小配置（.onnx.json ~5KB）保留 CapacitorHttp。
    try {
      onIndeterminate();
      const isNative = (await import('@capacitor/core')).Capacitor.isNativePlatform();
      if (isNative && !relPath.endsWith('.json')) {
        return await fetchModelBytesNative(url, relPath.replace(/\//g, '_'));
      }
      const res = await CapacitorHttp.get({ url, responseType: 'arraybuffer', connectTimeout: MODEL_SOURCE_CONNECT_TIMEOUT_MS, readTimeout: MODEL_DOWNLOAD_READ_TIMEOUT_MS });
      return capacitorHttpDataToBlob(res.data);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('模型源全部不可达');
}

/**
 * 预下载音色模型并初始化推理会话。
 * 并发调用共享同一次下载；进度经 subscribePiperDownloadProgress 广播。
 * 模型文件自实现多源下载（HF 直连 + hf-mirror 镜像两段式）后按库的 OPFS 约定
 * 写入根目录 piper/（文件名取模型 URL 尾段）——TtsSession 读取同约定，会话初始化即可零网络加载。
 */
export async function preloadPiperModel(): Promise<void> {
  if (activeDownload) return activeDownload;
  activeDownload = (async () => {
    /** 本次真实下载过且会话已建好：只有这种情况才广播 100（触发阅读器热切回 piper） */
    let readyAfterDownload = false;
    try {
      // 引擎模块本身不可用（如 WASM 加载失败）即刻抛出，不落入下面的下载重试路径
      await loadModule();
      let downloaded = false;
      if (!(await piperModelStored())) {
        fileCompletion.clear();
        emitProgress(0);
        // 配置文件（.onnx.json，很小）
        const configBlob = await fetchModelFile(`${MODEL_RELATIVE_PATH}.json`, () => undefined, () => emitProgress(PROGRESS_INDETERMINATE));
        await writeModelBlobToOpfs(`${PIPER_VOICE_ID}.onnx.json`, configBlob);
        // 模型（.onnx，数十 MB，进度主要来自这里）
        let modelTotal = 0;
        const modelBlob = await fetchModelFile(MODEL_RELATIVE_PATH, (loaded, total) => {
          modelTotal = total || modelTotal;
          if (modelTotal > 0) {
            const percent = Math.min(MODEL_PROGRESS_RANGE_START + MODEL_PROGRESS_RANGE_SPAN, Math.round(MODEL_PROGRESS_RANGE_START + (loaded / modelTotal) * MODEL_PROGRESS_RANGE_SPAN));
            if (percent > progressPercent) emitProgress(percent);
          }
        }, () => emitProgress(PROGRESS_INDETERMINATE));
        await writeModelBlobToOpfs(`${PIPER_VOICE_ID}.onnx`, modelBlob);
        downloaded = true;
      }
      await createSession();
      readyAfterDownload = downloaded;
    } finally {
      activeDownload = null;
      // 100 必须在 activeDownload 释放、会话建好之后才发：阅读器收到 100 即刷新引擎选择，
      // 此刻 isPiperDownloading() 若仍为 true，选择器回落系统语音——「下载完成自动切换」落空
      if (readyAfterDownload) emitProgress(100);
      emitProgress(-1);
    }
  })();
  return activeDownload;
}

/** 当前是否正在下载音色包（下载中不再重复弹确认框） */
export function isPiperDownloading(): boolean {
  return activeDownload != null;
}

/** 下载或会话构建进行中（编排器 phase 豁免判据：这两段是合法长静默，由各自的
 *  deadline 兜底，块终态看门狗与 poke 升级在此期间完全基置） */
export function isPiperBusy(): boolean {
  return activeDownload != null || sessionBuilding;
}

/** 重置进程级状态（编排器 poke 分级升级用）：丢弃缓存会话。
 *  仅在无 phase（activeDownload/sessionBuilding 均空）时被调用——phase 豁免保证
 *  进行中的 63MB 下载/会话构建不会被误杀。 */
export function resetPiperEngineState(): void {
  sessionPromise = null;
  sessionBuilding = false;
  emitProgress(-1);
}

/** 订阅音色包下载进度（订阅即回放当前进度；-2 = 原生通道下载无细粒度进度；-1 = 无下载）；返回退订函数 */
export function subscribePiperDownloadProgress(listener: (percent: number) => void): () => void {
  progressListeners.add(listener);
  listener(progressPercent);
  return () => {
    progressListeners.delete(listener);
  };
}

/**
 * 音色模型是否已缓存到本机(OPFS)且文件健康,供设置 UI 提示是否需要下载。
 * 存在性之外还体检文件头（曾的原生通道缺陷会把 base64 文本当二进制写入），
 * 检出投毒文件即顺带清除，让下次 preload 重新下载自愈。
 */
export async function piperModelStored(): Promise<boolean> {
  try {
    const tts = await loadModule();
    const stored = await tts.stored();
    if (!stored.includes(PIPER_VOICE_ID)) return false;
    return await piperFilesIntact();
  } catch {
    return false;
  }
}

/**
 * 神经网络引擎:Piper WASM 本地推理(浏览器 Worker 线程),离线可用。
 * 合成无语速参数,倍速经播放倍速实现。
 */
export class PiperEngine implements TtsEngine {
  readonly id = 'neural' as const;
  readonly label = '神经网络';
  private tokenRef = 0;
  private playback: BlobPlaybackControls | null = null;
  /** 后台预合成产物（文本即缓存键；合成结果与倍速无关，倍速在播放端实现） */
  private prefetch: { text: string; promise: Promise<Blob> } | null = null;
  /** 会话内 predict 串行队列：现场推理与后台预合成共用，杜绝并发 predict（同会话并发无合同） */
  private queue: Promise<unknown> = Promise.resolve();
  /** 在途推理合并表（键 = 文本）：poke/切倍速重排同块时复用在途 predict，
   *  不再往串行队列队头后面堆积重复推理（合成结果与倍速无关，键无需 rate） */
  private inflightPredict = new Map<string, Promise<Blob>>();

  isAvailable(): boolean {
    return typeof window !== 'undefined';
  }

  /** 当前分块播放期间后台预合成下一分块，消除块间解析间隙 */
  prepare(text: string): void {
    if (this.prefetch?.text === text) return;
    const promise = this.enqueuePredict(text);
    promise.catch(() => undefined); // 未被消费的预合成失败静默；speak 消费时按原路径报错
    this.prefetch = { text, promise };
  }

  /** 合成结果与倍速无关：播放中的倍速切换经直播放变速（playbackRate）生效，
   *  当前块零重推理（返回 false 时编排器退回整块重播路径） */
  setRate(rate: number): boolean {
    return this.playback?.setRate(rate) ?? false;
  }

  speak(text: string, ctx: TtsSpeakContext, handlers: TtsSpeakHandlers): void {
    const token = ++this.tokenRef;
    void this.speakAsync(text, ctx, handlers, token);
  }

  /** 排入串行队列执行一次推理；队列吞掉前置失败，本结果照常 reject 给调用方。
   *  同文本在途请求合并：返回同一 promise，settle 即出表 */
  private enqueuePredict(text: string): Promise<Blob> {
    const existing = this.inflightPredict.get(text);
    if (existing) return existing;
    const result = this.queue.then(() => this.predictWav(text));
    this.queue = result.catch(() => undefined);
    const settled = result.finally(() => this.inflightPredict.delete(text));
    settled.catch(() => undefined); // 清理视图吞错；消费方各自 await result
    this.inflightPredict.set(text, result);
    return result;
  }

  private async predictWav(text: string): Promise<Blob> {
    // 若预下载正在进行，等它完成再建会话，避免并发重复下载；
    // 模型缺失时先经多源下载补齐，再建会话（库内直连 HF 在部分网络必失败）
    await ensureModelReady();
    const session = await createSession();
    return session.predict(text);
  }

  private async speakAsync(
    text: string,
    ctx: TtsSpeakContext,
    handlers: TtsSpeakHandlers,
    token: number
  ): Promise<void> {
    try {
      // 命中同文本预合成产物则直接取用，否则现场推理（同样走串行队列）
      const prefetch = this.prefetch?.text === text ? this.prefetch.promise : null;
      this.prefetch = null;
      const wav = await (prefetch ?? this.enqueuePredict(text));
      if (token !== this.tokenRef) return;
      this.playback = playBlob(wav, ctx, {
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
      handlers.onError(error instanceof Error ? error : new Error('神经网络语音合成失败'));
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
    this.inflightPredict.clear();
  }
}
