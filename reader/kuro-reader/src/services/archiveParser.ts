import { Archive } from 'libarchive.js';

import { APP_CONFIG } from '@/constants/config';
import { isNativePlatform } from '@/utils/capacitor';
import { extractTitleFromFileName } from '@/utils/extractTitle';

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.img']);
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = BYTES_PER_KB * BYTES_PER_KB;
const ARCHIVE_TIMEOUT_BASE = 30000;
const ARCHIVE_TIMEOUT_PER_MB = 200;
const MAX_EXTRACT_SIZE = APP_CONFIG.maxFileSize;
const ARCHIVE_PARSE_ERROR = '压缩包解析失败，请确保文件格式正确';

function getFileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.substring(dot).toLowerCase() : '';
}

function isImageFile(name: string): boolean {
  return IMAGE_EXTENSIONS.has(getFileExtension(name));
}

function naturalCompare(a: string, b: string): number {
  const ax: (string | number)[] = [];
  const bx: (string | number)[] = [];

  a.replace(/(\d+)|(\D+)/g, (_, num, nonNum) => {
    if (num !== undefined) ax.push(parseInt(num, 10));
    if (nonNum !== undefined) ax.push(nonNum.toLowerCase());
    return '';
  });
  b.replace(/(\d+)|(\D+)/g, (_, num, nonNum) => {
    if (num !== undefined) bx.push(parseInt(num, 10));
    if (nonNum !== undefined) bx.push(nonNum.toLowerCase());
    return '';
  });

  const len = Math.min(ax.length, bx.length);
  for (let i = 0; i < len; i++) {
    const va = ax[i];
    const vb = bx[i];
    if (typeof va === 'number' && typeof vb === 'number') {
      if (va !== vb) return va - vb;
    } else {
      const sa = String(va);
      const sb = String(vb);
      const cmp = sa.localeCompare(sb);
      if (cmp !== 0) return cmp;
    }
  }
  return ax.length - bx.length;
}



export interface ParsedArchive {
  title: string;
  coverBlob: Blob | null;
  pages: Blob[];
  pageNames: string[];
  /** zip 内完整路径（与 pages 同序）；散图文件夹为相对路径或文件名 */
  paths: string[];
}

export interface ArchiveEntry {
  path: string;
  blob: Blob;
}

export interface StreamingArchiveResult {
  title: string;
  coverBlob: Blob | null;
  pageNames: string[];
  /** zip 内完整路径（与抽取顺序同序），供章节拆分使用 */
  paths: string[];
  totalPages: number;
}

function checkFileSize(file: File): void {
  if (file.size > MAX_EXTRACT_SIZE) {
    const fileSizeMB = (file.size / BYTES_PER_MB).toFixed(1);
    const maxSizeMB = (MAX_EXTRACT_SIZE / BYTES_PER_MB).toFixed(1);
    throw new Error(`文件过大: ${fileSizeMB}MB, 最大支持 ${maxSizeMB}MB`);
  }
}

async function extractWithJSZip(file: File): Promise<Record<string, Blob>> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(file);
  const result: Record<string, Blob> = {};

  for (const [path, zipEntry] of Object.entries(zip.files)) {
    if (!zipEntry.dir) {
      const blob = await zipEntry.async('blob');
      result[path] = blob;
    }
  }

  return result;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (val) => { clearTimeout(timer); resolve(val); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

function getArchiveTimeout(fileSize: number): number {
  const fileSizeMB = fileSize / BYTES_PER_MB;
  return Math.max(ARCHIVE_TIMEOUT_BASE, ARCHIVE_TIMEOUT_BASE + fileSizeMB * ARCHIVE_TIMEOUT_PER_MB);
}

function shouldUseJSZipFirst(fileName: string): boolean {
  if (isNativePlatform()) return true;
  const ext = getFileExtension(fileName);
  return ext === '.zip' || ext === '.cbz';
}
function initArchiveWorker(): void {
  Archive.init({
    workerUrl: new URL('libarchive.js/dist/worker-bundle.js', import.meta.url).href,
  });
}

async function openWithLibarchive(file: File, timeout: number): Promise<Record<string, Blob>> {
  initArchiveWorker();
  const archive = await withTimeout(Archive.open(file), timeout);
  const files = await withTimeout(archive.extractFiles(), timeout);
  return flattenArchiveFiles(files as Record<string, unknown>);
}

export async function parseArchiveFile(file: File): Promise<ParsedArchive> {
  checkFileSize(file);

  const timeout = getArchiveTimeout(file.size);
  let extracted: Record<string, Blob>;

  if (shouldUseJSZipFirst(file.name)) {
    try {
      extracted = await withTimeout(extractWithJSZip(file), timeout);
    } catch {
      try {
        extracted = await openWithLibarchive(file, timeout);
      } catch {
        throw new Error(ARCHIVE_PARSE_ERROR);
      }
    }
  } else {
    try {
      extracted = await openWithLibarchive(file, timeout);
    } catch {
      throw new Error(ARCHIVE_PARSE_ERROR);
    }
  }

  const imageFiles: { path: string; blob: Blob }[] = [];

  for (const [path, blob] of Object.entries(extracted)) {
    if (isImageFile(path)) {
      imageFiles.push({ path, blob });
    }
  }

  // 按完整路径自然排序：目录前缀参与顺序（跨目录同名页不交错），也是章节拆分的输入
  const sortedPaths = [...imageFiles.map((f) => f.path)].sort(naturalCompare);
  const pathToBlob = new Map(imageFiles.map((f) => [f.path, f.blob]));

  const pages: Blob[] = [];
  const pageNames: string[] = [];
  for (const p of sortedPaths) {
    const blob = pathToBlob.get(p);
    if (blob) {
      pages.push(blob);
      pageNames.push(p.split('/').pop() ?? p);
    }
  }

  const coverBlob = pages.length > 0 ? pages[0] : null;
  const title = extractTitleFromFileName(file.name);

  return { title, coverBlob, pages, pageNames, paths: sortedPaths };
}

type StreamingPageCallback = (pageIndex: number, blob: Blob, totalPages?: number) => Promise<void> | void;

/**
 * JSZip 分支的流式解析：先按路径排序（只读条目表，不解压），再逐页解压并立即回调。
 * 返回 null 表示尚未回调过任何页就失败——调用方可安全回退 libarchive 重来。
 * 已回调过页面后再失败抛解析错误：调用方已累计半份页列表，不能回退重复回调。
 */
async function tryStreamWithJSZip(
  file: File,
  timeout: number,
  onPageExtracted: StreamingPageCallback
): Promise<StreamingArchiveResult | null> {
  let emitted = 0;
  try {
    const JSZip = (await import('jszip')).default;
    const zip = await withTimeout(JSZip.loadAsync(file), timeout);
    const sortedPaths = Object.keys(zip.files)
      .filter((path) => !zip.files[path].dir && isImageFile(path))
      .sort(naturalCompare);
    const totalPages = sortedPaths.length;
    const pageNames: string[] = [];
    let coverBlob: Blob | null = null;

    for (let i = 0; i < sortedPaths.length; i++) {
      const path = sortedPaths[i];
      const blob = await zip.files[path].async('blob');
      pageNames.push(path.split('/').pop() ?? path);
      if (i === 0) coverBlob = blob;
      emitted += 1;
      await onPageExtracted(i, blob, totalPages);
    }

    return {
      title: extractTitleFromFileName(file.name),
      coverBlob,
      pageNames,
      paths: sortedPaths,
      totalPages,
    };
  } catch {
    if (emitted > 0) throw new Error(ARCHIVE_PARSE_ERROR);
    return null;
  }
}

/** libarchive 产物按完整路径自然排序后逐页回调（blob 已在内存，回调异步让出渲染机会） */
async function emitSortedArchive(
  fileName: string,
  extracted: Record<string, Blob>,
  onPageExtracted: StreamingPageCallback
): Promise<StreamingArchiveResult> {
  const sortedPaths = Object.keys(extracted).filter(isImageFile).sort(naturalCompare);
  const totalPages = sortedPaths.length;
  const pageNames: string[] = [];
  let coverBlob: Blob | null = null;

  for (let i = 0; i < sortedPaths.length; i++) {
    const path = sortedPaths[i];
    const blob = extracted[path];
    pageNames.push(path.split('/').pop() ?? path);
    if (i === 0) coverBlob = blob;
    await onPageExtracted(i, blob, totalPages);
  }

  return { title: extractTitleFromFileName(fileName), coverBlob, pageNames, paths: sortedPaths, totalPages };
}

export async function parseArchiveFileStreaming(
  file: File,
  onPageExtracted: StreamingPageCallback
): Promise<StreamingArchiveResult> {
  checkFileSize(file);

  const timeout = getArchiveTimeout(file.size);

  if (shouldUseJSZipFirst(file.name)) {
    const jsZipResult = await tryStreamWithJSZip(file, timeout, onPageExtracted);
    if (jsZipResult) return jsZipResult;
  }

  let extracted: Record<string, Blob>;
  try {
    extracted = await openWithLibarchive(file, timeout);
  } catch {
    throw new Error(ARCHIVE_PARSE_ERROR);
  }
  return emitSortedArchive(file.name, extracted, onPageExtracted);
}
function flattenArchiveFiles(
  obj: Record<string, unknown>,
  prefix: string = ''
): Record<string, Blob> {
  const result: Record<string, Blob> = {};

  for (const [name, value] of Object.entries(obj)) {
    const fullPath = prefix ? `${prefix}/${name}` : name;
    if (value instanceof Blob) {
      result[fullPath] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = flattenArchiveFiles(value as Record<string, unknown>, fullPath);
      Object.assign(result, nested);
    }
  }

  return result;
}

export async function parseImageFiles(files: File[], folderName: string): Promise<ParsedArchive> {
  const imageFiles = files.filter((f) => isImageFile(f.name));

  // 相对路径（含子目录）参与排序与章节拆分
  const pathOf = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
  const sortedFiles = [...imageFiles].sort((a, b) => naturalCompare(pathOf(a), pathOf(b)));

  const pages: Blob[] = [];
  const pageNames: string[] = [];
  const paths: string[] = [];
  for (const file of sortedFiles) {
    pages.push(file);
    pageNames.push(file.name);
    paths.push(pathOf(file));
  }

  const coverBlob = pages.length > 0 ? pages[0] : null;
  const title = extractTitleFromFileName(folderName);

  return { title, coverBlob, pages, pageNames, paths };
}
