import { create, type StoreApi } from 'zustand';

import { getRandomCatalogColor, migrateTagColor } from '@/constants/catalogColors';
import { STORAGE_KEYS } from '@/constants/storage';
import { t } from '@/i18n';
import {
  computeSanitizeRev,
  resolveSanitizeOptions,
  sanitizeBookChapters,
} from '@/services/contentSanitizer';
import { getParserForFile } from '@/services/parsers';
import { ComicArchiveParser } from '@/services/parsers/comicArchiveParser';
import type { ParsedBook, ParsedComicBook, PageSink } from '@/services/parsers/types';
import { bookFileRepo } from '@/services/storage/bookFileRepo';
import { bookRepo } from '@/services/storage/bookRepo';
import { knowledgeRepo } from '@/services/storage/knowledgeRepo';
import { pageRepo, PAGE_SAVE_BATCH_SIZE } from '@/services/storage/pageRepo';
import { progressRepo } from '@/services/storage/progressRepo';
import { subLibraryRepo } from '@/services/storage/subLibraryRepo';
import { tagRepo } from '@/services/storage/tagRepo';
import { textChapterCacheRepo } from '@/services/storage/textChapterCacheRepo';
import { recordUsageSignal } from '@/services/telemetry/usageSignals';
import { buildTextChapters, warmTextChapterCache } from '@/services/textContent';
import { useAppStore } from '@/stores/useAppStore';
import type { Book, Chapter, ImportBookType, ReadingProgress, SubLibrary, Tag } from '@/types';
import { deriveMergedBookTitle, extractArchiveChapterInfo } from '@/utils/comicChapterSplit';
import { deriveBookId, sha256Hex } from '@/utils/contentHash';
import { extractTitleFromFileName } from '@/utils/extractTitle';
import { matchesDeclaredBookType } from '@/utils/fileType';
import { extractSpineColorFromBlob } from '@/utils/spineAppearance';

/** 替换确认弹窗的对照数据：书架现存 vs 新文件 */
export interface PendingBookReplace {
  existingBookId: string;
  existingTitle: string;
  existingAuthor: string;
  existingChapters: number;
  incomingTitle: string;
  incomingAuthor: string;
  incomingChapters: number;
  incomingFileName: string;
  /** 内容指纹命中（哈希派生同 id）：同一本书的重导/恢复，文案按「内容完全相同」口径提示 */
  contentMatch?: boolean;
}

export interface LibraryState {
  books: Book[];
  subLibraries: SubLibrary[];
  tags: Tag[];
  coverUrls: Record<string, string>;
  readingProgress: Record<string, ReadingProgress>;
  /** 已从门厅座位移出的书（仅隐藏，进度保留） */
  hiddenContinueIds: string[];
  isLoading: boolean;
  isImporting: boolean;
  importProgress: number;
  error: string | null;
  /** 部分成功警示：导入整体成功但个别文件被跳过/失败时的汇总说明（供页面 toast） */
  importWarning: string | null;
  /** 同标题文本导入的替换确认（importFile 解析后暂停在此，UI 弹「替换/保留两本/取消」） */
  pendingReplace: PendingBookReplace | null;
  batchImportTotal: number;
  batchImportCurrent: number;
  batchImportCurrentFile: string;

  loadBooks: () => Promise<void>;
  importFile: (file: File, opts?: ImportOptions) => Promise<Book | null>;
  resolvePendingReplace: (decision: 'replace' | 'keep-both' | 'cancel') => Promise<Book | null>;
  /** 确认门通过：该书 A 类广告净化 pending → on（旧知识件标 stale；打点 sanitize-applied） */
  applyContentSanitize: (bookId: string) => Promise<void>;
  /** 该书关闭广告净化（不再弹确认门；打点 sanitize-dismissed） */
  disableContentSanitize: (bookId: string) => Promise<void>;
  importFolder: (files: File[], folderName: string, opts?: ImportOptions) => Promise<Book | null>;
  importArchivesAsSubLibrary: (files: File[], folderName: string, opts?: ImportOptions) => Promise<SubLibrary | null>;
  importArchivesAsBook: (files: File[], fallbackTitle: string, opts?: ImportOptions) => Promise<Book | null>;
  removeBook: (id: string) => Promise<void>;
  updateProgress: (bookId: string, progress: ReadingProgress) => void;
  toggleFavorite: (id: string) => Promise<void>;
  batchDelete: (ids: string[]) => Promise<void>;
  batchMarkAsRead: (ids: string[]) => void;
  updateBook: (id: string, updates: Partial<Pick<Book, 'title' | 'author' | 'description' | 'status' | 'tags' | 'contentKind'>>) => Promise<void>;
  getContinueReading: () => Book[];
  removeContinueReading: (bookId: string) => void;
  /** 仅把书移出门厅「你的座位」，阅读进度保留（可经 restoreContinueReading 撤销） */
  dismissContinueReading: (bookId: string) => void;
  restoreContinueReading: (bookId: string) => void;
  getRecentlyRead: () => Book[];
  getFavorites: () => Book[];
  getBooksByTag: (tagId: string) => Book[];

  createSubLibrary: (name: string, bookIds?: string[]) => Promise<SubLibrary>;
  renameSubLibrary: (id: string, name: string) => Promise<void>;
  deleteSubLibrary: (id: string, deleteBooks?: boolean) => Promise<void>;
  batchDeleteSubLibraries: (ids: string[], deleteBooks?: boolean) => Promise<void>;
  addBooksToSubLibrary: (subLibraryId: string, bookIds: string[]) => Promise<void>;
  removeBooksFromSubLibrary: (subLibraryId: string, bookIds: string[]) => Promise<void>;
  getSubLibraryBooks: (subLibraryId: string) => Book[];

  createTag: (name: string, color?: string) => Promise<Tag>;
  updateTag: (id: string, updates: Partial<Pick<Tag, 'name' | 'color'>>) => Promise<void>;
  deleteTag: (id: string) => Promise<void>;
  addTagToBook: (bookId: string, tagId: string) => Promise<void>;
  removeTagFromBook: (bookId: string, tagId: string) => Promise<void>;
  getTagsForBook: (bookId: string) => Tag[];
  getBookById: (bookId: string) => Book | undefined;
}

function getRandomColor(): string {
  return getRandomCatalogColor();
}

/**
 * 读取全部阅读进度。
 * 旧版本进度存于 localStorage：IndexedDB 为空时执行一次性迁移后清除旧键。
 */
async function loadProgressWithMigration(): Promise<Record<string, ReadingProgress>> {
  let progressList = await progressRepo.getAll();
  if (progressList.length === 0) {
    const stored = localStorage.getItem(STORAGE_KEYS.PROGRESS);
    if (stored) {
      try {
        const legacy = JSON.parse(stored) as Record<string, ReadingProgress>;
        progressList = Object.values(legacy);
        await Promise.all(progressList.map((p) => progressRepo.save(p)));
      } catch {
        // 损坏的旧数据直接丢弃
      }
      localStorage.removeItem(STORAGE_KEYS.PROGRESS);
    }
  }
  const readingProgress: Record<string, ReadingProgress> = {};
  for (const p of progressList) {
    readingProgress[p.bookId] = p;
  }
  return readingProgress;
}

const STREAMING_THRESHOLD_MB = 50;
const BYTES_PER_MB = 1024 * 1024;
// id 随机段：base36 串，跳过 "0." 前缀取 6 位
const RANDOM_ID_RADIX = 36;
const RANDOM_ID_SUBSTRING_START = 2;
const RANDOM_ID_SUBSTRING_LENGTH = 8;
// 导入进度锚点（%）
const IMPORT_PROGRESS_PARSING_BASE = 20;
const IMPORT_PROGRESS_PARSING_SPAN = 0.4;
const IMPORT_PROGRESS_BATCH_BASE = 90;
// 派生列表
const RECENTLY_READ_LIMIT = 6;
const PERCENT_MULTIPLIER = 100;

/** 导入归属选项：从特藏室发起导入时指定 subLibraryId，新书直接归入该特藏室 */
export interface ImportOptions {
  subLibraryId?: string;
  /** 用户声明的本次导入书籍类型（auto/缺省 = 按内容自动识别；comic/text 强制按声明类型导入） */
  declaredType?: ImportBookType;
  /** 撞书处理：confirm=文本追更弹替换确认（默认）；skip=撞书静默返回 null 不弹窗（批量导入逐本循环用，避免弹窗打断批次） */
  onCollision?: 'confirm' | 'skip';
}

/** 声明类型与源文件格式不相容时的统一报错（提示两条出路：切换类型 / 改自动识别） */
function declaredTypeMismatchError(name: string): string {
  return t('「{{name}}」与所选书籍类型不匹配，请切换书籍类型或选择「自动识别」', { name });
}

/** 部分成功警示文案：整体导入成功但存在被跳过/解析失败的文件时非空 */
const WARNING_NAME_PREVIEW_LIMIT = 3;

/** 汇总文件名用于提示：最多列 3 个，多则「等 N 个」 */
function summarizeFileNames(names: string[]): string {
  const shown = names.slice(0, WARNING_NAME_PREVIEW_LIMIT).join('、');
  return names.length > WARNING_NAME_PREVIEW_LIMIT ? t('{{shown}} 等 {{length}} 个文件', { shown: shown, length: names.length }) : shown;
}

/** 部分成功警示文案：整体导入成功但存在被跳过/解析失败的文件时非空 */
/** 在役封面 object URL 登记处：loadBooks 整表置换时回收「不在新表」的 URL。
 *  并发轮次（首页挂载 × 云同步落地）各自的进入快照看不到对方新建的 URL，
 *  只靠快照回收会漏掉被后一轮整表覆盖掉的孤儿——登记处补齐这一路 */
const liveCoverUrls = new Set<string>();

/** 登记一个进入 coverUrls 状态的 object URL（创建处调用） */
function trackCoverObjectUrl(url: string): string {
  liveCoverUrls.add(url);
  return url;
}

/** 书脊主色补采在途登记：loadBooks 会被首页挂载/云同步反复触发，防止同书并发重复采样落库 */
const spineSamplingInFlight = new Set<string>();

/** 书脊主色补采（书脊墙视图）：扫描缺 spineColor 的书，从封面 Blob 采样主色并落库。
 *  存量书一次性补齐 + 无显式采样路径（批量/档案导入）的兜底；fire-and-forget 不阻塞加载。
 *  落库前以状态里的最新书目为基底，避免采样窗口内其他字段被旧快照覆盖。 */
async function ensureSpineColors(api: LibraryStoreApi): Promise<void> {
  const pending = api
    .getState()
    .books.filter((b) => !b.spineColor && !spineSamplingInFlight.has(b.id));
  for (const book of pending) {
    spineSamplingInFlight.add(book.id);
  }
  for (const book of pending) {
    try {
      const fresh = api.getState().books.find((b) => b.id === book.id);
      if (!fresh || fresh.spineColor) continue;
      const blob = await bookRepo.getCover(fresh.id);
      if (!blob || blob.size === 0) continue;
      const color = await extractSpineColorFromBlob(blob);
      if (!color) continue;
      await bookRepo.save({ ...fresh, spineColor: color });
      api.setState((state) => ({
        books: state.books.map((b) => (b.id === fresh.id ? { ...b, spineColor: color } : b)),
      }));
    } catch {
      // 单本采样失败不阻塞其余书
    } finally {
      spineSamplingInFlight.delete(book.id);
    }
  }
}

/** 导入完成点预热文本书解析缓存：TXT 直接用导入时已拆好的章节落库（含 A/B 类净化——
 *  新书广告门槛按 'pending' 走 detect：排版即净化、广告只检测进摘要，确认门在首开时弹），
 *  首次开书即免整本重解析（长网文为秒级收益）。Markdown 的逐章 parseMarkdownDocument
 *  成本较高，不在导入期跑——留待首次开书回填，此后同样命中缓存。
 *  只跟 text/plain：EPUB 的 parsed.format 同为 'text'，但导入期章节是 cleanHtmlToText
 *  的无图纯文本（图片 object URL 只在开书时的保真管线里生成）——落库会投毒缓存，
 *  开书命中后图片永久消失（2026-10-17 判例）；MD 留给首开回填 */
function warmTextCacheFromParsed(bookId: string, parsed: ParsedBook): void {
  if (parsed.format !== 'text' || !parsed.chapters || parsed.chapters.length === 0) return;
  const type = parsed.textFile.type;
  if (type !== 'text/plain') return;
  const options = resolveSanitizeOptions(useAppStore.getState().settings.contentSanitize, 'pending');
  const built = buildTextChapters(parsed.chapters, false);
  const { chapters, summary } = sanitizeBookChapters(built, options);
  warmTextChapterCache(bookId, chapters, false, { rev: computeSanitizeRev(options), summary }, type);
}

/** 替换更新流资格：书架上的书与导入文件都是 TXT/MD 文本（EPUB 章节带运行期 object URL 不跨会话，不接） */
const TEXT_REPLACE_FILE_PATTERN = /\.(txt|md|markdown)$/i;

function isTextReplaceCandidate(existing: Book, file: File): boolean {
  return existing.format === 'text' && TEXT_REPLACE_FILE_PATTERN.test(file.name);
}

/** 保留两本时的去重标题：书名（2）、书名（3）…… */
function uniqueImportTitle(base: string, books: Book[]): string {
  const titles = new Set(books.map((b) => b.title));
  if (!titles.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}（${n}）`;
    if (!titles.has(candidate)) return candidate;
  }
}

/** 流式页写入器：攒够单批页数再落库，内存中不积压整本页 Blob（避开 WebView blob 配额） */
interface BufferedPageSink extends PageSink {
  flush: () => Promise<void>;
}

function createBufferedPageSink(bookId: string, chapterId: string): BufferedPageSink {
  let buffer: Blob[] = [];
  let bufferStart = 0;
  const flush = async () => {
    if (buffer.length === 0) return;
    const batch = buffer;
    const start = bufferStart;
    buffer = [];
    await pageRepo.savePagesFrom(bookId, chapterId, start, batch);
  };
  return {
    async write(pageIndex, blob) {
      if (buffer.length === 0) bufferStart = pageIndex;
      buffer.push(blob);
      if (buffer.length >= PAGE_SAVE_BATCH_SIZE) await flush();
    },
    flush,
  };
}

/** 章节页序下标：流式章节携带 pageIndices；缺失时按各章页数连续推演 */
function resolveChapterPageIndices(parsed: ParsedComicBook): number[][] {
  if (!parsed.chapters || parsed.chapters.length === 0) return [];
  let offset = 0;
  return parsed.chapters.map((chapter) => {
    const length = chapter.imagePageNames.length;
    const indices = chapter.pageIndices;
    const resolved =
      indices && indices.length === length
        ? indices
        : Array.from({ length }, (_, i) => offset + i);
    offset += length;
    return resolved;
  });
}

/** 直写最终书的流式页重排：多章时把全局页键重排到各章局部键（单章无需处理） */
async function finalizeStreamedChapterLayout(bookId: string, parsed: ParsedComicBook): Promise<void> {
  if (!parsed.chapters || parsed.chapters.length < 2) return;
  const chapterIndices = resolveChapterPageIndices(parsed);
  const first = chapterIndices[0] ?? [];
  const identity = first.length > 0 && first.every((index, i) => index === i);
  if (!identity) {
    // 首章不在全局自然序起始位置：先把全部页搬到临时章命名空间，避免覆盖尚未搬走的源页
    const allIndices = Array.from({ length: parsed.imagePageNames.length }, (_, i) => i);
    await pageRepo.movePagesByIndices(bookId, `${bookId}-ch1`, bookId, `${bookId}__migrate`, allIndices);
  }
  for (let ci = 0; ci < chapterIndices.length; ci++) {
    if (ci === 0 && identity) continue;
    const indices = chapterIndices[ci];
    if (indices.length === 0) continue;
    const sourceChapterId = identity ? `${bookId}-ch1` : `${bookId}__migrate`;
    await pageRepo.movePagesByIndices(bookId, sourceChapterId, bookId, `${bookId}-ch${ci + 1}`, indices);
  }
}

/** 把暂存书的流式页归位到目标书（按章节映射到局部键并删暂存源键） */
async function adoptStreamedPages(parsed: ParsedComicBook, targetBookId: string): Promise<void> {
  const sourceBookId = parsed.storedBookId;
  if (!sourceBookId || sourceBookId === targetBookId) return;
  const sourceChapterId = `${sourceBookId}-ch1`;
  if (parsed.chapters && parsed.chapters.length > 0) {
    const chapterIndices = resolveChapterPageIndices(parsed);
    for (let ci = 0; ci < chapterIndices.length; ci++) {
      const indices = chapterIndices[ci];
      if (indices.length === 0) continue;
      await pageRepo.movePagesByIndices(
        sourceBookId,
        sourceChapterId,
        targetBookId,
        `${targetBookId}-ch${ci + 1}`,
        indices
      );
    }
    return;
  }
  const indices = Array.from({ length: parsed.imagePageNames.length }, (_, i) => i);
  await pageRepo.movePagesByIndices(sourceBookId, sourceChapterId, targetBookId, `${targetBookId}-ch1`, indices);
}

/** 替换确认挂起期间的载荷（含大体积解析产物，不入 zustand 状态避免无谓订阅） */
let pendingReplacePayload: { parsed: ParsedBook; file: File; opts?: ImportOptions; contentMatch?: boolean; contentHash?: string } | null = null;

type LibraryStoreApi = Pick<StoreApi<LibraryState>, 'setState' | 'getState'>;

/** 导入落库尾段：封面/格式内容/repo 持久化 + 书架状态更新（importFile 与「保留两本」共用）。
 *  contentHash 提供时 bookId 由内容指纹派生（同内容同 id，重导/恢复/跨端进度批注自动配对）；
 *  idOverride 供「保留两本」传带 nonce 的派生 id（否则与已有书撞 id）；
 *  两者皆缺省（多文件路径等无单一内容语义）回退时间戳 id。 */
async function persistParsedAsNewBook(
  parsed: ParsedBook,
  opts: ImportOptions | undefined,
  api: LibraryStoreApi,
  titleOverride?: string,
  contentHash?: string,
  idOverride?: string,
): Promise<Book> {
  const bookId = idOverride
    ?? (contentHash
      ? deriveBookId(contentHash)
      : `book-${Date.now()}-${Math.random().toString(RANDOM_ID_RADIX).substring(RANDOM_ID_SUBSTRING_START, RANDOM_ID_SUBSTRING_LENGTH)}`);
  const chapterId = `${bookId}-ch1`;

  const { book } = buildBookFromParsed(parsed, bookId);
  const titled = titleOverride ? { ...book, title: titleOverride } : book;

  await bookRepo.saveCover(bookId, parsed.coverBlob);
  // 书脊主色随封面即时采样（空封面 Blob 采出 null，落库省略由兜底色板补位）
  const spineColor = await extractSpineColorFromBlob(parsed.coverBlob);

  if (parsed.format === 'comic') {
    if (parsed.pagesStored) {
      // 流式导入：页已在解析期落库，这里只做暂存归位或最终布局重排
      if (parsed.storedBookId && parsed.storedBookId !== bookId) {
        await adoptStreamedPages(parsed, bookId);
      } else {
        await finalizeStreamedChapterLayout(bookId, parsed);
      }
    } else if (parsed.chapters && parsed.chapters.length > 0) {
      for (let i = 0; i < parsed.chapters.length; i++) {
        await pageRepo.saveAllPages(bookId, `${bookId}-ch${i + 1}`, parsed.chapters[i].imagePages);
      }
    } else {
      await pageRepo.saveAllPages(bookId, chapterId, parsed.imagePages);
    }
  } else if (parsed.format === 'pdf') {
    await pageRepo.saveAllPages(bookId, chapterId, parsed.imagePages);
    await bookFileRepo.save(bookId, parsed.pdfFile);
  } else if (parsed.format === 'text') {
    await bookFileRepo.save(bookId, parsed.textFile);
    warmTextCacheFromParsed(bookId, parsed);
  }

  api.setState({ importProgress: 80 });

  await bookRepo.save({ ...titled, tags: [], ...(spineColor ? { spineColor } : {}) });

  const coverUrl = trackCoverObjectUrl(URL.createObjectURL(parsed.coverBlob));

  api.setState((state) => ({
    books: [...state.books, { ...titled, tags: [], ...(spineColor ? { spineColor } : {}) }],
    coverUrls: { ...state.coverUrls, [bookId]: coverUrl },
    isImporting: false,
    importProgress: 100,
  }));

  if (opts?.subLibraryId) {
    await api.getState().addBooksToSubLibrary(opts.subLibraryId, [titled.id]);
  }

  return { ...titled, tags: [], ...(spineColor ? { spineColor } : {}) };
}

function buildPartialImportWarning(failedFiles: string[], unsupportedFiles: string[]): string | null {
  if (failedFiles.length === 0 && unsupportedFiles.length === 0) return null;
  if (failedFiles.length === 0) {
    return t('已跳过 {{length}} 个不支持合并的文件（仅图片档案可并入一书）：{{arg1}}', { length: unsupportedFiles.length, arg1: summarizeFileNames(unsupportedFiles) });
  }
  if (unsupportedFiles.length === 0) {
    return t('{{length}} 个压缩包解析失败未并入：{{arg1}}', { length: failedFiles.length, arg1: summarizeFileNames(failedFiles) });
  }
  return t('部分文件未并入：解析失败 {{length}} 个、类型不支持 {{arg1}} 个', { length: failedFiles.length, arg1: unsupportedFiles.length });
}

/** 将 ParsedBook 转换为 Book + Chapter 实体 */
function buildBookFromParsed(parsed: ParsedBook, bookId: string): { book: Book; chapter: Chapter } {
  const chapterId = `${bookId}-ch1`;

  const book: Book = {
    id: bookId,
    title: parsed.title,
    author: '',
    cover: '',
    genres: [],
    tags: [],
    description: '',
    status: 'completed',
    totalChapters: 1,
    chapters: [],
    addedAt: new Date(),
    isFavorite: false,
    format: parsed.format,
  };

  let pages: string[] = [];
  let pageRefs = parsed.pageRefs;

  if (parsed.format === 'comic') {
    pages = parsed.imagePageNames;
  }

  // PDF：导入时已逐页渲染为图片，复用漫画阅读器
  if (parsed.format === 'pdf') {
    pages = parsed.imagePageNames;
  }

  // 漫画：导入期识别出 ≥2 章时构建多章（目录模式/文件名序列/条漫宽高比）
  if (parsed.format === 'comic' && parsed.chapters && parsed.chapters.length > 0) {
    book.totalChapters = parsed.chapters.length;
    book.chapters = parsed.chapters.map((ch, idx) => ({
      id: `${bookId}-ch${idx + 1}`,
      bookId,
      number: idx + 1,
      title: ch.title,
      pages: ch.imagePageNames,
      status: 'unread' as const,
    }));
  }

  // 文本格式：支持多章节
  if (parsed.format === 'text') {
    // 提取作者（如果解析器提供了）
    if (parsed.author) {
      book.author = parsed.author;
    }

    // 如果解析器拆分了章节，为每个章节创建 Chapter 实体
    if (parsed.chapters && parsed.chapters.length > 0) {
      book.totalChapters = parsed.chapters.length;
      const chapters: Chapter[] = parsed.chapters.map((ch, idx) => ({
        id: `${bookId}-ch${idx + 1}`,
        bookId,
        number: idx + 1,
        title: ch.title || t('第{{arg1}}章', { arg1: idx + 1 }),
        pages: [],
        status: 'unread',
        pageRefs: [{ kind: 'text-content' as const }],
      }));
      book.chapters = chapters;
    } else {
      // 未拆分章节，使用默认单章节
      pageRefs = parsed.pageRefs || [{ kind: 'text-content' as const }];
    }
  }

  // 如果还没有章节，创建默认章节
  if (book.chapters.length === 0) {
    const chapter: Chapter = {
      id: chapterId,
      bookId,
      number: 1,
      title: parsed.title,
      pages,
      status: 'unread',
      pageRefs,
    };
    book.chapters = [chapter];
  }

  return { book, chapter: book.chapters[0] };
}

export const useLibraryStore = create<LibraryState>()((set, get) => ({
  books: [],
  subLibraries: [],
  tags: [],
  coverUrls: {},
  readingProgress: {},
  hiddenContinueIds: (() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.HIDDEN_CONTINUE);
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  })(),
  isLoading: false,
  isImporting: false,
  importProgress: 0,
  error: null,
  importWarning: null,
  pendingReplace: null,
  batchImportTotal: 0,
  batchImportCurrent: 0,
  batchImportCurrentFile: '',

  loadBooks: async () => {
    set({ isLoading: true, error: null });
    // 进入时快照旧封面表：并发触发时各轮回收各自快照，不会误删上一轮刚生成的新 URL
    const previousCoverUrls = get().coverUrls;
    try {
      const books = await bookRepo.getAll();
      const booksWithTags = books.map((b) => ({
        ...b,
        tags: Array.isArray(b.tags) ? b.tags : [],
      }));
      const coverUrls: Record<string, string> = {};
      for (const book of booksWithTags) {
        const blob = await bookRepo.getCover(book.id);
        // 空 blob（生成失败的残留）会产出加载失败的 URL，浏览器转而渲染 alt 大字
        if (blob && blob.size > 0) {
          coverUrls[book.id] = trackCoverObjectUrl(URL.createObjectURL(blob));
        }
      }
      // 整体重载回收不再在役的封面 URL：loadBooks 会被首页挂载/云同步反复触发，不回收即会话级泄漏。
      // 回收两路并集（快照兜底未登记存量 + 登记处抓并发轮孤儿）里不在新表的 URL
      const retainedUrls = new Set(Object.values(coverUrls));
      const retireUrl = (url?: string) => {
        if (url && !retainedUrls.has(url)) URL.revokeObjectURL(url);
      };
      Object.values(previousCoverUrls).forEach(retireUrl);
      liveCoverUrls.forEach(retireUrl);
      liveCoverUrls.clear();
      retainedUrls.forEach((url) => liveCoverUrls.add(url));
      const readingProgress = await loadProgressWithMigration();

      const subLibraries = await subLibraryRepo.getAll();
      // 存量标签的旧色板在加载期归一为分类色（不回写数据库）
      const rawTags = await tagRepo.getAll();
      const tags = (Array.isArray(rawTags) ? rawTags : []).map((t) => ({
        ...t,
        color: migrateTagColor(t.color) ?? t.color,
      }));

      set({ books: booksWithTags, coverUrls, readingProgress, subLibraries, tags, isLoading: false });
      // 书脊主色补采（fire-and-forget）：存量书/无显式采样路径的导入书在此逐本补齐
      void ensureSpineColors({ setState: set, getState: get });
    } catch (e) {
      set({ error: (e as Error).message, isLoading: false });
    }
  },

  importFile: async (file: File, opts?: ImportOptions) => {
    // 导入重入守卫：并发导入会在 books 更新前读到旧列表、绕过按标题去重，
    // 产生重复书目（双击/OPDS 下载与本地导入并行等场景）
    if (get().isImporting) {
      set({ error: t('已有导入正在进行中，请等待完成后再导入') });
      return null;
    }
    set({ isImporting: true, importProgress: 0, error: null, importWarning: null });
    // 流式逐页落库清理钩子：解析开始前就确定页写到哪个 bookId（无同内容旧书 → 直接写最终 id；
    // 命中同内容旧书 → 写到暂存 id，等替换确认裁定后再归位/丢弃）
    let streamedPageBookId: string | null = null;
    let streamedPagesHandedOff = false;
    try {
      set({ importProgress: 10 });

      // 书目未就位先补载（与导入页同款防御）：books 为空时查重/指纹命中全部落空，
      // 同哈希 id 会绕过替换确认直接覆盖库内既有书（标签/收藏随覆盖丢失）
      if (get().books.length === 0) {
        await get().loadBooks();
      }

      // 内容指纹：单文件导入统一以 SHA-256 派生 bookId——同内容的重导/换机恢复/跨端导入
      // 得到同一 id，进度/批注/书签自动配对（不再随重导漂移）。哈希命中书架时与标题无关
      // 直达替换确认，覆盖 EPUB/PDF/漫画被「仅 TXT 可替换」旧规则拦截的缺口。
      // 代价是解析前多一次全量读（内存峰值与既有解析管线同量级，可接受）
      const contentHash = await sha256Hex(await file.arrayBuffer());
      const contentMatchBook = get().books.find((b) => b.id === deriveBookId(contentHash)) ?? null;

      if (contentMatchBook && opts?.onCollision === 'skip') {
        set({
          error: t('「{{title}}」已存在于书架中', { title: contentMatchBook.title }),
          isImporting: false,
          importProgress: 0
        });
        return null;
      }

      // 同标题命中不再一律拦截：文本书换新文件（追更主路径）放行到解析后再弹替换确认，
      // 其余格式（漫画/PDF/EPUB）维持「已存在」报错——内容指纹命中者除外（哈希即身份）
      const fileTitle = extractTitleFromFileName(file.name);
      const existingByFileTitle = contentMatchBook
        ? undefined
        : get().books.find(b => b.title === fileTitle || b.title === file.name);
      if (existingByFileTitle && !isTextReplaceCandidate(existingByFileTitle, file)) {
        set({
          error: t('「{{title}}」已存在于书架中', { title: existingByFileTitle.title }),
          isImporting: false,
          importProgress: 0
        });
        return null;
      }

      // 根据文件类型选择合适的 parser
      const parser = getParserForFile(file);
      if (!parser) {
        set({ error: t('不支持的文件格式'), isImporting: false, importProgress: 0 });
        return null;
      }

      // 用户声明的书籍类型：与源格式不相容（如声明漫画却选 TXT）直接拒绝，可两读格式（PDF）交给 parser 按声明分流
      const declaredType: ImportBookType = opts?.declaredType ?? 'auto';
      if (!matchesDeclaredBookType(file.name, declaredType)) {
        set({
          error: declaredTypeMismatchError(file.name),
          isImporting: false,
          importProgress: 0,
        });
        return null;
      }
      const parseOptions = declaredType === 'auto' ? undefined : { declaredType };

      set({ importProgress: IMPORT_PROGRESS_PARSING_BASE });

      const useStreaming = file.size > STREAMING_THRESHOLD_MB * BYTES_PER_MB;
      const reportProgress = (pct: number) => {
        set({ importProgress: IMPORT_PROGRESS_PARSING_BASE + Math.round(pct * IMPORT_PROGRESS_PARSING_SPAN) });
      };

      let parsed: ParsedBook;

      if (useStreaming && parser.parseStreaming) {
        if (parser.supportsPageSink) {
          const targetBookId = contentMatchBook
            ? `__staging-${Date.now()}-${Math.random().toString(RANDOM_ID_RADIX).substring(RANDOM_ID_SUBSTRING_START, RANDOM_ID_SUBSTRING_LENGTH)}`
            : deriveBookId(contentHash);
          streamedPageBookId = targetBookId;
          const pageSink = createBufferedPageSink(targetBookId, `${targetBookId}-ch1`);
          try {
            parsed = await parser.parseStreaming(file, reportProgress, { pageSink, ...(parseOptions ?? {}) });
            await pageSink.flush();
          } catch (e) {
            await pageRepo.deleteAllPages(targetBookId).catch(() => {});
            throw e;
          }
          if (parsed.format === 'comic' && parsed.pagesStored && !parsed.storedBookId) {
            parsed = { ...parsed, storedBookId: targetBookId };
          }
        } else {
          parsed = await parser.parseStreaming(file, reportProgress, parseOptions);
        }
      } else {
        parsed = await parser.parse(file, reportProgress, parseOptions);
      }

      set({ importProgress: 60 });

      // 解析后错误分支需要丢弃「直接写入最终 id」的流式页（暂存页由替换确认流程掌管）
      const discardFreshStreamedPages = async () => {
        if (parsed.format === 'comic' && parsed.pagesStored && !contentMatchBook && parsed.storedBookId) {
          await pageRepo.deleteAllPages(parsed.storedBookId).catch(() => {});
        }
      };

      // 解析后再查碰撞：内容指纹命中优先（同一本书的重导），真实标题（EPUB/MD 内置标题）
      // 次之，文件名标题兜底
      const existingByParsedTitle = contentMatchBook
        ? undefined
        : get().books.find(b => b.title === parsed.title);
      const collisionBook = contentMatchBook ?? existingByParsedTitle ?? existingByFileTitle;
      if (collisionBook) {
        // 批量导入模式：撞书计跳过，不弹替换确认打断批次
        if (opts?.onCollision === 'skip') {
          await discardFreshStreamedPages();
          set({
            error: t('「{{title}}」已存在于书架中', { title: collisionBook.title }),
            isImporting: false,
            importProgress: 0
          });
          return null;
        }
        // 内容指纹命中 = 同一本书重导，任何格式都进替换确认；标题命中仍仅文本追更放行
        if (!contentMatchBook && (parsed.format !== 'text' || !isTextReplaceCandidate(collisionBook, file))) {
          await discardFreshStreamedPages();
          set({
            error: t('「{{title}}」已存在于书架中', { title: collisionBook.title }),
            isImporting: false,
            importProgress: 0
          });
          return null;
        }
        // 同书换新文件：导入暂停，弹「替换内容 / 保留两本 / 取消」确认（进度/标签/收藏全保留）
        pendingReplacePayload = { parsed, file, opts: opts ?? undefined, contentMatch: Boolean(contentMatchBook), contentHash };
        streamedPagesHandedOff = true;
        set({
          pendingReplace: {
            existingBookId: collisionBook.id,
            existingTitle: collisionBook.title,
            existingAuthor: collisionBook.author,
            existingChapters: collisionBook.totalChapters,
            incomingTitle: parsed.title,
            incomingAuthor: ('author' in parsed ? parsed.author : undefined) ?? '',
            incomingChapters: ('chapters' in parsed ? parsed.chapters?.length : undefined) ?? 0,
            incomingFileName: file.name,
            contentMatch: Boolean(contentMatchBook),
          },
          importProgress: 0,
        });
        return null;
      }

      try {
        return await persistParsedAsNewBook(parsed, opts, { setState: set, getState: get }, undefined, contentHash);
      } catch (e) {
        // 新书落库失败：书目记录未生成，清掉本次直写最终 id 的流式页
        if (parsed.format === 'comic' && parsed.pagesStored && parsed.storedBookId === deriveBookId(contentHash)) {
          await pageRepo.deleteAllPages(parsed.storedBookId).catch(() => {});
        }
        throw e;
      }
    } catch (e) {
      if (streamedPageBookId && !streamedPagesHandedOff) {
        await pageRepo.deleteAllPages(streamedPageBookId).catch(() => {});
      }
      set({ error: (e as Error).message, isImporting: false, importProgress: 0 });
      return null;
    }
  },

  resolvePendingReplace: async (decision) => {
    const pending = get().pendingReplace;
    const payload = pendingReplacePayload;
    if (!pending || !payload) {
      set({ pendingReplace: null, isImporting: false });
      return null;
    }
    pendingReplacePayload = null;

    if (decision === 'cancel') {
      if (
        payload.parsed.format === 'comic' &&
        payload.parsed.pagesStored &&
        payload.parsed.storedBookId &&
        payload.parsed.storedBookId !== pending.existingBookId
      ) {
        await pageRepo.deleteAllPages(payload.parsed.storedBookId).catch(() => {});
      }
      set({ pendingReplace: null, isImporting: false, importProgress: 0 });
      return null;
    }

    try {
      if (decision === 'keep-both') {
        const title = uniqueImportTitle(payload.parsed.title, get().books);
        set({ pendingReplace: null });
        // 内容指纹派生 id 必须加 nonce：同一份文件「另藏一本」时会与已有书撞同一 id
        const keepBothId = payload.contentHash
          ? deriveBookId(payload.contentHash, Math.random().toString(RANDOM_ID_RADIX).substring(RANDOM_ID_SUBSTRING_START, RANDOM_ID_SUBSTRING_LENGTH))
          : undefined;
        return await persistParsedAsNewBook(
          payload.parsed,
          payload.opts,
          { setState: set, getState: get },
          title,
          payload.contentHash,
          keepBothId
        );
      }

      const existing = get().books.find(b => b.id === pending.existingBookId);
      if (!existing) {
        set({ error: t('原书已不在书架中，替换未执行'), pendingReplace: null, isImporting: false, importProgress: 0 });
        return null;
      }

      // 替换：同 bookId 换内容——进度锚/标签/收藏/入库时间全保留，标题作者与章节数取新文件。
      // 全格式泛化（内容指纹命中使 EPUB/PDF/漫画也走此路）：清旧页数据（章节数可能变），
      // 再按新解析产物重写——落库分支与 persistParsedAsNewBook 逐项对齐
      const { book: rebuilt } = buildBookFromParsed(payload.parsed, existing.id);
      const replaced: Book = {
        ...existing,
        title: payload.parsed.title,
        author: ('author' in payload.parsed ? payload.parsed.author : undefined) || existing.author,
        totalChapters: rebuilt.totalChapters,
        chapters: rebuilt.chapters,
      };

      await pageRepo.deleteAllPages(existing.id);
      // 旧章节缓存必删（否则开书读到替换前的章）；在途旧预热与本次写入的理论竞态接受
      // ——预热写只在导入/开书瞬间发出，替换隔着数秒的人机确认
      await textChapterCacheRepo.delete(existing.id);
      if (payload.parsed.format === 'comic') {
        if (payload.parsed.pagesStored) {
          if (payload.parsed.storedBookId && payload.parsed.storedBookId !== existing.id) {
            await adoptStreamedPages(payload.parsed, existing.id);
          } else if (payload.parsed.storedBookId === existing.id) {
            await finalizeStreamedChapterLayout(existing.id, payload.parsed);
          }
        } else if (payload.parsed.chapters && payload.parsed.chapters.length > 0) {
          for (let i = 0; i < payload.parsed.chapters.length; i++) {
            await pageRepo.saveAllPages(existing.id, `${existing.id}-ch${i + 1}`, payload.parsed.chapters[i].imagePages);
          }
        } else {
          await pageRepo.saveAllPages(existing.id, `${existing.id}-ch1`, payload.parsed.imagePages);
        }
      } else if (payload.parsed.format === 'pdf') {
        await pageRepo.saveAllPages(existing.id, `${existing.id}-ch1`, payload.parsed.imagePages);
        await bookFileRepo.save(existing.id, payload.parsed.pdfFile);
      } else {
        await bookFileRepo.save(existing.id, payload.parsed.textFile);
        warmTextCacheFromParsed(existing.id, payload.parsed);
      }

      // 封面随新文件刷新：covers store 落库与 coverUrls 换新 object URL（旧链接在状态更新后回收）
      await bookRepo.saveCover(existing.id, payload.parsed.coverBlob);
      // 封面变了书脊主色跟着重采（覆盖旧色；空封面采出 null 时清掉旧色走兜底色板）
      const replacedSpineColor = await extractSpineColorFromBlob(payload.parsed.coverBlob);
      if (replacedSpineColor) {
        replaced.spineColor = replacedSpineColor;
      } else {
        delete replaced.spineColor;
      }

      await bookRepo.save(replaced);

      // 知识件标过期不删除（生成花费在册）：重跑覆盖落库后随新件消失
      const artifacts = await knowledgeRepo.getByBookId(existing.id);
      for (const artifact of artifacts) {
        if (!artifact.stale) await knowledgeRepo.save({ ...artifact, stale: true });
      }
      recordUsageSignal('book-replace', { bookId: existing.id });

      const previousCoverUrl = get().coverUrls[existing.id];
      const coverUrl = trackCoverObjectUrl(URL.createObjectURL(payload.parsed.coverBlob));
      set((state) => ({
        books: state.books.map((b) => (b.id === replaced.id ? replaced : b)),
        coverUrls: { ...state.coverUrls, [existing.id]: coverUrl },
        pendingReplace: null,
        isImporting: false,
        importProgress: 100,
      }));
      if (previousCoverUrl) URL.revokeObjectURL(previousCoverUrl);
      return replaced;
    } catch (e) {
      set({ error: (e as Error).message, pendingReplace: null, isImporting: false, importProgress: 0 });
      return null;
    }
  },

  applyContentSanitize: async (bookId) => {
    const book = get().books.find((b) => b.id === bookId);
    if (!book || book.format !== 'text') return;
    const updated: Book = { ...book, contentSanitize: { ads: 'on', confirmedAt: Date.now() } };
    await bookRepo.save(updated);
    set((state) => ({ books: state.books.map((b) => (b.id === bookId ? updated : b)) }));
    // 知识件标过期不删除（对齐替换流语义：证据句可能引自被删广告行；重新生成覆盖落库即随新件消失）
    const artifacts = await knowledgeRepo.getByBookId(bookId);
    for (const artifact of artifacts) {
      if (!artifact.stale) await knowledgeRepo.save({ ...artifact, stale: true });
    }
    recordUsageSignal('sanitize-applied', { bookId });
  },

  disableContentSanitize: async (bookId) => {
    const book = get().books.find((b) => b.id === bookId);
    if (!book || book.format !== 'text') return;
    const updated: Book = { ...book, contentSanitize: { ads: 'off', confirmedAt: Date.now() } };
    await bookRepo.save(updated);
    set((state) => ({ books: state.books.map((b) => (b.id === bookId ? updated : b)) }));
    recordUsageSignal('sanitize-dismissed', { bookId });
  },

  importFolder: async (files: File[], folderName: string, opts?: ImportOptions) => {
    // 导入重入守卫：并发导入会在 books 更新前读到旧列表、绕过按标题去重，
    // 产生重复书目（双击/OPDS 下载与本地导入并行等场景）
    if (get().isImporting) {
      set({ error: t('已有导入正在进行中，请等待完成后再导入') });
      return null;
    }
    // 文件夹导入只收图片（漫画管线）：声明文本时直接拒绝，避免静默按漫画入库
    if (opts?.declaredType === 'text') {
      set({ error: declaredTypeMismatchError(files[0]?.name ?? folderName), isImporting: false, importProgress: 0 });
      return null;
    }
    set({ isImporting: true, importProgress: 0, error: null, importWarning: null });
    try {
      set({ importProgress: IMPORT_PROGRESS_PARSING_BASE });

      // 检查是否已存在相同名称的书籍（避免重复导入）
      const existingBook = get().books.find(b => b.title === folderName);
      if (existingBook) {
        set({ 
          error: t('「{{folderName}}」已存在于书架中', { folderName: folderName }), 
          isImporting: false, 
          importProgress: 0 
        });
        return null;
      }

      const parsed = await new ComicArchiveParser().parseImageFolder(files, folderName);

      if (parsed.format !== 'comic' || parsed.imagePages.length === 0) {
        set({ error: t('该文件夹中没有找到图片文件'), isImporting: false, importProgress: 0 });
        return null;
      }

      set({ importProgress: 50 });

      const bookId = `book-${Date.now()}-${Math.random().toString(RANDOM_ID_RADIX).substring(RANDOM_ID_SUBSTRING_START, RANDOM_ID_SUBSTRING_LENGTH)}`;
      const { book, chapter } = buildBookFromParsed(parsed, bookId);

      await bookRepo.saveCover(bookId, parsed.coverBlob);
      if (parsed.chapters && parsed.chapters.length > 0) {
        for (let i = 0; i < parsed.chapters.length; i++) {
          await pageRepo.saveAllPages(bookId, `${bookId}-ch${i + 1}`, parsed.chapters[i].imagePages);
        }
      } else {
        await pageRepo.saveAllPages(bookId, chapter.id, parsed.imagePages);
      }

      set({ importProgress: 80 });

      await bookRepo.save({ ...book, tags: [] });

      const coverUrl = trackCoverObjectUrl(URL.createObjectURL(parsed.coverBlob));

      set((state) => ({
        books: [...state.books, { ...book, tags: [] }],
        coverUrls: { ...state.coverUrls, [bookId]: coverUrl },
        isImporting: false,
        importProgress: 100,
      }));

      if (opts?.subLibraryId) {
        await get().addBooksToSubLibrary(opts.subLibraryId, [book.id]);
      }

      return { ...book, tags: [] };
    } catch (e) {
      set({ error: (e as Error).message, isImporting: false, importProgress: 0 });
      return null;
    }
  },

  importArchivesAsBook: async (files: File[], fallbackTitle: string, opts?: ImportOptions) => {
    // 导入重入守卫：并发导入会在 books 更新前读到旧列表、绕过按标题去重，
    // 产生重复书目（双击/OPDS 下载与本地导入并行等场景）
    if (get().isImporting) {
      set({ error: t('已有导入正在进行中，请等待完成后再导入') });
      return null;
    }
    // 合并成一书只支持漫画来源（压缩包 / 声明漫画的 EPUB）：声明文本时直接拒绝
    if (opts?.declaredType === 'text') {
      set({ error: declaredTypeMismatchError(files[0]?.name ?? fallbackTitle), isImporting: false, importProgress: 0 });
      return null;
    }
    const declaredType: ImportBookType = opts?.declaredType ?? 'auto';
    const parseOptions = declaredType === 'auto' ? undefined : { declaredType };
    set({ isImporting: true, importProgress: 0, error: null, importWarning: null });
    try {
      // 按文件名中的章节序号排序（无序号的排最后）
      const sorted = [...files]
        .map((file) => ({ file, info: extractArchiveChapterInfo(file.name) }))
        .sort((a, b) => {
          const an = a.info?.number ?? Number.MAX_SAFE_INTEGER;
          const bn = b.info?.number ?? Number.MAX_SAFE_INTEGER;
          return an !== bn ? an - bn : a.file.name.localeCompare(b.file.name);
        });

      const bookId = `book-${Date.now()}-${Math.random().toString(RANDOM_ID_RADIX).substring(RANDOM_ID_SUBSTRING_START, RANDOM_ID_SUBSTRING_LENGTH)}`;
      const chapterPayloads: { chapter: Chapter; pages: Blob[] }[] = [];
      let coverBlob: Blob | null = null;
      // 部分失败记账：解析抛错的文件与类型不支持合并的文件（结束时有书入库则汇总警示）
      const failedFiles: string[] = [];
      const unsupportedFiles: string[] = [];

      for (let i = 0; i < sorted.length; i++) {
        set({ importProgress: IMPORT_PROGRESS_PARSING_BASE + Math.round(((i + 1) / sorted.length) * IMPORT_PROGRESS_PARSING_SPAN * PERCENT_MULTIPLIER) });
        const parser = getParserForFile(sorted[i].file);
        if (!parser) {
          unsupportedFiles.push(sorted[i].file.name);
          continue;
        }
        try {
          const parsed = await parser.parse(sorted[i].file, undefined, parseOptions);
          // 合并仅支持图片型档案（文本类原始文件存储模型为单文件一书）
          if (parsed.format !== 'comic') {
            unsupportedFiles.push(sorted[i].file.name);
            continue;
          }
          if (!coverBlob) coverBlob = parsed.coverBlob;

          // 文件内部已识别出多章时按章并入；否则整个文件为一章
          const groups =
            parsed.chapters && parsed.chapters.length > 0
              ? parsed.chapters
              : [{ title: sorted[i].info?.title ?? parsed.title, imagePages: parsed.imagePages, imagePageNames: parsed.imagePageNames }];
          for (const group of groups) {
            const number = chapterPayloads.length + 1;
            const id = `${bookId}-ch${number}`;
            chapterPayloads.push({
              chapter: {
                id,
                bookId,
                number,
                title: group.title,
                pages: group.imagePageNames,
                status: 'unread' as const,
              },
              pages: group.imagePages,
            });
          }
        } catch {
          failedFiles.push(sorted[i].file.name);
          continue;
        }
      }

      if (chapterPayloads.length === 0 || !coverBlob) {
        const detail = failedFiles.length > 0 ? `（${summarizeFileNames(failedFiles)}）` : '';
        set({ error: t('所有压缩包解析失败{{detail}}', { detail: detail }), isImporting: false, importProgress: 0 });
        return null;
      }

      const title = deriveMergedBookTitle(files.map((f) => f.name), fallbackTitle);
      const existing = get().books.find((b) => b.title === title);
      if (existing) {
        set({ error: t('「{{title}}」已存在于书架中', { title: existing.title }), isImporting: false, importProgress: 0 });
        return null;
      }

      const book: Book = {
        id: bookId,
        title,
        author: '',
        cover: '',
        genres: [],
        tags: [],
        description: '',
        status: 'ongoing',
        totalChapters: chapterPayloads.length,
        chapters: chapterPayloads.map((c) => c.chapter),
        addedAt: new Date(),
        isFavorite: false,
        format: 'comic',
      };

      await bookRepo.saveCover(bookId, coverBlob);
      for (const { chapter, pages } of chapterPayloads) {
        await pageRepo.saveAllPages(bookId, chapter.id, pages);
      }

      set({ importProgress: IMPORT_PROGRESS_BATCH_BASE });

      await bookRepo.save({ ...book, tags: [] });

      const coverUrl = trackCoverObjectUrl(URL.createObjectURL(coverBlob));
      set((state) => ({
        books: [...state.books, { ...book, tags: [] }],
        coverUrls: { ...state.coverUrls, [bookId]: coverUrl },
        isImporting: false,
        importProgress: 100,
        importWarning: buildPartialImportWarning(failedFiles, unsupportedFiles),
      }));

      if (opts?.subLibraryId) {
        await get().addBooksToSubLibrary(opts.subLibraryId, [book.id]);
      }

      return { ...book, tags: [] };
    } catch (e) {
      set({ error: (e as Error).message, isImporting: false, importProgress: 0 });
      return null;
    }
  },

  importArchivesAsSubLibrary: async (files: File[], folderName: string, opts?: ImportOptions) => {
    // 导入重入守卫：并发导入会在 books 更新前读到旧列表、绕过按标题去重，
    // 产生重复书目（双击/OPDS 下载与本地导入并行等场景）
    if (get().isImporting) {
      set({ error: t('已有导入正在进行中，请等待完成后再导入') });
      return null;
    }
    set({
      isImporting: true,
      importProgress: 0,
      error: null,
      importWarning: null,
      batchImportTotal: files.length,
      batchImportCurrent: 0,
      batchImportCurrentFile: '',
    });

    const importedBookIds: string[] = [];
    const importedCovers: Record<string, string> = {};
    const importedBooks: Book[] = [];
    const skippedDuplicates: string[] = [];
    // 批内解析失败记账：不静默吞——用户得知道少了哪几本（与 importArchivesAsBook 同口径）
    const failedFiles: string[] = [];

    try {
      // 检查是否已存在同名子书库（避免重复导入）；指定特藏室目标时改为并入该特藏室，无需查重
      const existingSubLib = get().subLibraries.find(s => s.name === folderName);
      if (!opts?.subLibraryId && existingSubLib) {
        set({ 
          error: t('子书库「{{folderName}}」已存在', { folderName: folderName }), 
          isImporting: false, 
          importProgress: 0,
          batchImportTotal: 0,
          batchImportCurrent: 0,
          batchImportCurrentFile: '',
        });
        return null;
      }

      // 获取现有书籍标题用于去重
      const existingTitles = new Set(get().books.map(b => b.title));
      const declaredType: ImportBookType = opts?.declaredType ?? 'auto';
      const parseOptions = declaredType === 'auto' ? undefined : { declaredType };

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        set({
          batchImportCurrent: i + 1,
          batchImportCurrentFile: file.name,
          importProgress: Math.round(((i + 1) / files.length) * IMPORT_PROGRESS_BATCH_BASE),
        });

        try {
          // 声明类型与源格式不相容（如声明漫画却选了 TXT）：本文件跳过并计入失败清单
          if (!matchesDeclaredBookType(file.name, declaredType)) {
            failedFiles.push(file.name);
            continue;
          }
          // 检查文件名提取标题是否已存在
          const title = extractTitleFromFileName(file.name);
          if (existingTitles.has(title)) {
            skippedDuplicates.push(file.name);
            continue;
          }

          const bookId = `book-${Date.now()}-${Math.random().toString(RANDOM_ID_RADIX).substring(RANDOM_ID_SUBSTRING_START, RANDOM_ID_SUBSTRING_LENGTH)}`;
          const chapterId = `${bookId}-ch1`;

          // 根据文件类型选择合适的 parser
          const parser = getParserForFile(file);
          if (!parser) {
            failedFiles.push(file.name);
            continue;
          }

          const useStreaming = file.size > STREAMING_THRESHOLD_MB * BYTES_PER_MB;

          let parsed: ParsedBook;

          if (useStreaming && parser.parseStreaming) {
            parsed = await parser.parseStreaming(file, () => {}, parseOptions);
          } else {
            parsed = await parser.parse(file, () => {}, parseOptions);
          }

          // Skip if no content
          if (parsed.format === 'comic' && parsed.imagePages.length === 0) {
            failedFiles.push(file.name);
            continue;
          }

          const { book } = buildBookFromParsed(parsed, bookId);

          await bookRepo.saveCover(bookId, parsed.coverBlob);

          if (parsed.format === 'comic') {
            if (parsed.chapters && parsed.chapters.length > 0) {
              for (let i = 0; i < parsed.chapters.length; i++) {
                await pageRepo.saveAllPages(bookId, `${bookId}-ch${i + 1}`, parsed.chapters[i].imagePages);
              }
            } else {
              await pageRepo.saveAllPages(bookId, chapterId, parsed.imagePages);
            }
          } else if (parsed.format === 'text') {
            await bookFileRepo.save(bookId, parsed.textFile);
            warmTextCacheFromParsed(bookId, parsed);
          }

          await bookRepo.save({ ...book, tags: [] });

          importedBookIds.push(bookId);
          importedBooks.push({ ...book, tags: [] });
          importedCovers[bookId] = trackCoverObjectUrl(URL.createObjectURL(parsed.coverBlob));
          existingTitles.add(book.title);
        } catch {
          failedFiles.push(file.name);
          continue;
        }
      }

      if (importedBookIds.length === 0) {
        const allMismatched = declaredType !== 'auto' && files.length > 0 && files.every((f) => !matchesDeclaredBookType(f.name, declaredType));
        const msg = skippedDuplicates.length > 0
          ? t('所有文件均已存在（跳过了 {{length}} 个重复文件）', { length: skippedDuplicates.length })
          : allMismatched
            ? declaredTypeMismatchError(files[0].name)
            : t('所有压缩包解析失败');
        set({
          error: msg,
          isImporting: false,
          importProgress: 0,
          batchImportTotal: 0,
          batchImportCurrent: 0,
          batchImportCurrentFile: '',
        });
        return null;
      }

      set({ importProgress: 95 });

      // 指定特藏室目标：并入既有特藏室，不新建
      if (opts?.subLibraryId) {
        await get().addBooksToSubLibrary(opts.subLibraryId, importedBookIds);
        const target = get().subLibraries.find((s) => s.id === opts.subLibraryId);
        set((state) => ({
          books: [...state.books, ...importedBooks],
          coverUrls: { ...state.coverUrls, ...importedCovers },
          subLibraries: target
            ? state.subLibraries.map((s) => (s.id === target.id ? target : s))
            : state.subLibraries,
          isImporting: false,
          importProgress: 100,
          batchImportTotal: 0,
          batchImportCurrent: 0,
          batchImportCurrentFile: '',
          importWarning: buildPartialImportWarning(failedFiles, []),
        }));
        return target ?? null;
      }

      const now = new Date();
      const subLibrary: SubLibrary = {
        id: `sublib-${Date.now()}-${Math.random().toString(RANDOM_ID_RADIX).substring(RANDOM_ID_SUBSTRING_START, RANDOM_ID_SUBSTRING_LENGTH)}`,
        name: folderName,
        bookIds: importedBookIds,
        createdAt: now,
        updatedAt: now,
      };
      await subLibraryRepo.save(subLibrary);

      set((state) => ({
        books: [...state.books, ...importedBooks],
        coverUrls: { ...state.coverUrls, ...importedCovers },
        subLibraries: [...state.subLibraries, subLibrary],
        isImporting: false,
        importProgress: 100,
        batchImportTotal: 0,
        batchImportCurrent: 0,
        batchImportCurrentFile: '',
        importWarning: buildPartialImportWarning(failedFiles, []),
      }));

      return subLibrary;
    } catch (e) {
      set({
        error: (e as Error).message,
        isImporting: false,
        importProgress: 0,
        batchImportTotal: 0,
        batchImportCurrent: 0,
        batchImportCurrentFile: '',
      });
      return null;
    }
  },

  removeBook: async (id: string) => {
    try {
      await bookRepo.deleteFully(id);
      const coverUrl = get().coverUrls[id];
      if (coverUrl) URL.revokeObjectURL(coverUrl);
      const { [id]: _cover, ...restCoverUrls } = get().coverUrls;
      const { [id]: _progress, ...restProgress } = get().readingProgress;
      // 持久化受影响的标签（移除已删除书籍的引用）
      const affectedTags = get().tags.filter((t) => t.bookIds.includes(id));
      for (const tag of affectedTags) {
        const updatedTag = { ...tag, bookIds: tag.bookIds.filter((bid) => bid !== id) };
        await tagRepo.save(updatedTag);
      }
      set((state) => ({
        books: state.books.filter((b) => b.id !== id),
        coverUrls: restCoverUrls as Record<string, string>,
        readingProgress: restProgress,
        tags: state.tags.map((t) => ({
          ...t,
          bookIds: t.bookIds.filter((bid) => bid !== id),
        })),
      }));
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },

  updateProgress: (bookId, progress) => {
    // 中央打点：云端同步按 updatedAt 做逐条合并
    const stamped: ReadingProgress = { ...progress, updatedAt: Date.now() };
    set((state) => ({
      readingProgress: { ...state.readingProgress, [bookId]: stamped },
    }));
    // 持久化到 IndexedDB（fire-and-forget，与书籍元数据保存策略一致）；吞掉 rejection 防悬挂
    progressRepo.save(stamped).catch(() => {});
    const book = get().books.find((b) => b.id === bookId);
    if (book) {
      const updatedBook = { ...book, lastReadAt: new Date() };
      bookRepo.save(updatedBook).catch(() => {});
      set((state) => ({
        books: state.books.map((b) =>
          b.id === bookId ? updatedBook : b
        ),
      }));
    }
  },

  toggleFavorite: async (id: string) => {
    const book = get().books.find((b) => b.id === id);
    if (!book) return;
    const updated = { ...book, isFavorite: !book.isFavorite };
    await bookRepo.save(updated);
    set((state) => ({
      books: state.books.map((b) => (b.id === id ? updated : b)),
    }));
  },

  batchDelete: async (ids: string[]) => {
    // 逐本记录成败：中途失败不让 UI 与数据库脱节（已删的从界面消失，失败的书原样保留）
    const deletedIds: string[] = [];
    let firstError: string | null = null;
    for (const id of ids) {
      try {
        await bookRepo.deleteFully(id);
        deletedIds.push(id);
        const coverUrl = get().coverUrls[id];
        if (coverUrl) URL.revokeObjectURL(coverUrl);
      } catch (e) {
        firstError = firstError ?? (e as Error).message;
      }
    }
    // 持久化受影响的标签（移除已删除书籍的引用）
    const affectedTags = get().tags.filter((t) => t.bookIds.some((bid) => deletedIds.includes(bid)));
    for (const tag of affectedTags) {
      const updatedTag = { ...tag, bookIds: tag.bookIds.filter((bid) => !deletedIds.includes(bid)) };
      try {
        await tagRepo.save(updatedTag);
      } catch (e) {
        firstError = firstError ?? (e as Error).message;
      }
    }
    if (firstError) set({ error: firstError });
    if (deletedIds.length === 0) return;
    set((state) => ({
      books: state.books.filter((b) => !deletedIds.includes(b.id)),
      coverUrls: Object.fromEntries(
        Object.entries(state.coverUrls).filter(([k]) => !deletedIds.includes(k))
      ),
      readingProgress: Object.fromEntries(
        Object.entries(state.readingProgress).filter(([k]) => !deletedIds.includes(k))
      ),
      tags: state.tags.map((t) => ({
        ...t,
        bookIds: t.bookIds.filter((bid) => !deletedIds.includes(bid)),
      })),
    }));
  },

  batchMarkAsRead: (ids: string[]) => {
    // 先落库再改内存：只改内存会在下次 loadBooks（重启/回前台）后回退（fire-and-forget 与 updateProgress 同策略）
    for (const id of ids) {
      const book = get().books.find((b) => b.id === id);
      if (!book) continue;
      bookRepo
        .save({ ...book, chapters: book.chapters.map((ch) => ({ ...ch, status: 'read' as const })) })
        .catch(() => {});
    }
    set((state) => ({
      books: state.books.map((b) =>
        ids.includes(b.id)
          ? {
              ...b,
              chapters: b.chapters.map((ch) => ({ ...ch, status: 'read' as const })),
            }
          : b
      ),
    }));
  },

  updateBook: async (id, updates) => {
    const book = get().books.find((b) => b.id === id);
    if (!book) return;
    const updated = { ...book, ...updates };
    await bookRepo.save(updated);
    set((state) => ({
      books: state.books.map((b) => (b.id === id ? updated : b)),
    }));
  },

  getContinueReading: () => {
    const { books, readingProgress, hiddenContinueIds } = get();
    return books
      .filter(
        (b) =>
          readingProgress[b.id] &&
          readingProgress[b.id].percentage < PERCENT_MULTIPLIER &&
          !hiddenContinueIds.includes(b.id)
      )
      .sort((a, b) => (b.lastReadAt ? new Date(b.lastReadAt).getTime() : 0) - (a.lastReadAt ? new Date(a.lastReadAt).getTime() : 0));
  },

  removeContinueReading: (bookId: string) => {
    const { readingProgress } = get();
    if (!readingProgress[bookId]) return;
    const { [bookId]: _, ...rest } = readingProgress;
    // DB 删除失败吞掉：内存已先行移除，别让 unhandled rejection 外溢（与 updateProgress 同约定）
    progressRepo.remove(bookId).catch(() => {});
    set({ readingProgress: rest as Record<string, ReadingProgress> });
  },

  dismissContinueReading: (bookId: string) => {
    const { hiddenContinueIds } = get();
    if (hiddenContinueIds.includes(bookId)) return;
    const next = [...hiddenContinueIds, bookId];
    set({ hiddenContinueIds: next });
    try {
      localStorage.setItem(STORAGE_KEYS.HIDDEN_CONTINUE, JSON.stringify(next));
    } catch {
      // localStorage 不可用时仅本次会话生效
    }
  },

  restoreContinueReading: (bookId: string) => {
    const { hiddenContinueIds } = get();
    if (!hiddenContinueIds.includes(bookId)) return;
    const next = hiddenContinueIds.filter((id) => id !== bookId);
    set({ hiddenContinueIds: next });
    try {
      localStorage.setItem(STORAGE_KEYS.HIDDEN_CONTINUE, JSON.stringify(next));
    } catch {
      // 同上
    }
  },

  getRecentlyRead: () => {
    const { books } = get();
    return books
      .filter((b) => b.lastReadAt)
      .sort((a, b) => new Date(b.lastReadAt!).getTime() - new Date(a.lastReadAt!).getTime())
      .slice(0, RECENTLY_READ_LIMIT);
  },

  getFavorites: () => {
    const { books } = get();
    return books.filter((b) => b.isFavorite);
  },

  getBooksByTag: (tagId: string) => {
    const { books, tags } = get();
    const tag = tags.find((t) => t.id === tagId);
    if (!tag) return [];
    return tag.bookIds
      .map((id) => books.find((b) => b.id === id))
      .filter((b): b is Book => b !== undefined);
  },

  createSubLibrary: async (name: string, bookIds: string[] = []) => {
    const now = new Date();
    const subLibrary: SubLibrary = {
      id: `sublib-${Date.now()}-${Math.random().toString(RANDOM_ID_RADIX).substring(RANDOM_ID_SUBSTRING_START, RANDOM_ID_SUBSTRING_LENGTH)}`,
      name,
      bookIds,
      createdAt: now,
      updatedAt: now,
    };
    await subLibraryRepo.save(subLibrary);
    set((state) => ({
      subLibraries: [...state.subLibraries, subLibrary],
    }));
    return subLibrary;
  },

  renameSubLibrary: async (id: string, name: string) => {
    const subLibrary = get().subLibraries.find((s) => s.id === id);
    if (!subLibrary) return;
    const updated = { ...subLibrary, name, updatedAt: new Date() };
    await subLibraryRepo.save(updated);
    set((state) => ({
      subLibraries: state.subLibraries.map((s) => (s.id === id ? updated : s)),
    }));
  },

  deleteSubLibrary: async (id: string, deleteBooks = false) => {
    const subLibrary = get().subLibraries.find((s) => s.id === id);
    if (!subLibrary) return;

    // 逐本记账（与 batchDelete 同口径）：中途失败的书留在书架/UI 不脱节，不静默残留孤儿
    const removedBookIds: string[] = [];
    let firstError: string | null = null;
    if (deleteBooks && subLibrary.bookIds.length > 0) {
      // 删除子书库中的所有书籍
      for (const bookId of subLibrary.bookIds) {
        try {
          await bookRepo.deleteFully(bookId);
          removedBookIds.push(bookId);
          const coverUrl = get().coverUrls[bookId];
          if (coverUrl) URL.revokeObjectURL(coverUrl);
        } catch (e) {
          firstError = firstError ?? (e as Error).message;
        }
      }
      // 持久化受影响的标签
      const affectedTags = get().tags.filter((t) =>
        t.bookIds.some((bid) => removedBookIds.includes(bid))
      );
      for (const tag of affectedTags) {
        const updatedTag = {
          ...tag,
          bookIds: tag.bookIds.filter((bid) => !removedBookIds.includes(bid)),
        };
        try {
          await tagRepo.save(updatedTag);
        } catch (e) {
          firstError = firstError ?? (e as Error).message;
        }
      }
    }

    await subLibraryRepo.delete(id);

    set((state) => ({
      subLibraries: state.subLibraries.filter((s) => s.id !== id),
      ...(removedBookIds.length > 0
        ? {
            books: state.books.filter((b) => !removedBookIds.includes(b.id)),
            coverUrls: Object.fromEntries(
              Object.entries(state.coverUrls).filter(([k]) => !removedBookIds.includes(k))
            ),
            readingProgress: Object.fromEntries(
              Object.entries(state.readingProgress).filter(([k]) => !removedBookIds.includes(k))
            ),
            tags: state.tags.map((t) => ({
              ...t,
              bookIds: t.bookIds.filter((bid) => !removedBookIds.includes(bid)),
            })),
          }
        : {}),
      ...(firstError ? { error: firstError } : {}),
    }));
  },

  batchDeleteSubLibraries: async (ids: string[], deleteBooks = false) => {
    const allBookIdsToDelete: string[] = [];
    // 逐项记账：删成功的子书库/书才从 UI 消失，失败的留原样且错误可见（与 batchDelete 同口径）
    const deletedSubLibIds: string[] = [];
    let firstError: string | null = null;

    for (const id of ids) {
      const subLibrary = get().subLibraries.find((s) => s.id === id);
      if (!subLibrary) continue;

      if (deleteBooks) {
        allBookIdsToDelete.push(...subLibrary.bookIds);
      }

      try {
        await subLibraryRepo.delete(id);
        deletedSubLibIds.push(id);
      } catch (e) {
        firstError = firstError ?? (e as Error).message;
      }
    }

    // 如果需要删除书籍，执行书籍删除
    const removedBookIds: string[] = [];
    if (deleteBooks && allBookIdsToDelete.length > 0) {
      const uniqueBookIds = [...new Set(allBookIdsToDelete)];
      for (const bookId of uniqueBookIds) {
        try {
          await bookRepo.deleteFully(bookId);
          removedBookIds.push(bookId);
          const coverUrl = get().coverUrls[bookId];
          if (coverUrl) URL.revokeObjectURL(coverUrl);
        } catch (e) {
          firstError = firstError ?? (e as Error).message;
        }
      }
      // 持久化受影响的标签
      const affectedTags = get().tags.filter((t) =>
        t.bookIds.some((bid) => removedBookIds.includes(bid))
      );
      for (const tag of affectedTags) {
        const updatedTag = {
          ...tag,
          bookIds: tag.bookIds.filter((bid) => !removedBookIds.includes(bid)),
        };
        try {
          await tagRepo.save(updatedTag);
        } catch (e) {
          firstError = firstError ?? (e as Error).message;
        }
      }

      set((state) => ({
        subLibraries: state.subLibraries.filter((s) => !deletedSubLibIds.includes(s.id)),
        books: state.books.filter((b) => !removedBookIds.includes(b.id)),
        coverUrls: Object.fromEntries(
          Object.entries(state.coverUrls).filter(([k]) => !removedBookIds.includes(k))
        ),
        readingProgress: Object.fromEntries(
          Object.entries(state.readingProgress).filter(([k]) => !removedBookIds.includes(k))
        ),
        tags: state.tags.map((t) => ({
          ...t,
          bookIds: t.bookIds.filter((bid) => !removedBookIds.includes(bid)),
        })),
        ...(firstError ? { error: firstError } : {}),
      }));
    } else {
      set((state) => ({
        subLibraries: state.subLibraries.filter((s) => !deletedSubLibIds.includes(s.id)),
        ...(firstError ? { error: firstError } : {}),
      }));
    }
  },

  addBooksToSubLibrary: async (subLibraryId: string, bookIds: string[]) => {
    const subLibrary = get().subLibraries.find((s) => s.id === subLibraryId);
    if (!subLibrary) return;
    const mergedIds = [...new Set([...subLibrary.bookIds, ...bookIds])];
    const updated = { ...subLibrary, bookIds: mergedIds, updatedAt: new Date() };
    await subLibraryRepo.save(updated);
    set((state) => ({
      subLibraries: state.subLibraries.map((s) => (s.id === subLibraryId ? updated : s)),
    }));
  },

  removeBooksFromSubLibrary: async (subLibraryId: string, bookIds: string[]) => {
    const subLibrary = get().subLibraries.find((s) => s.id === subLibraryId);
    if (!subLibrary) return;
    const filteredIds = subLibrary.bookIds.filter((id) => !bookIds.includes(id));
    const updated = { ...subLibrary, bookIds: filteredIds, updatedAt: new Date() };
    await subLibraryRepo.save(updated);
    set((state) => ({
      subLibraries: state.subLibraries.map((s) => (s.id === subLibraryId ? updated : s)),
    }));
  },

  getSubLibraryBooks: (subLibraryId: string) => {
    const { books, subLibraries } = get();
    const subLibrary = subLibraries.find((s) => s.id === subLibraryId);
    if (!subLibrary) return [];
    return subLibrary.bookIds
      .map((id) => books.find((b) => b.id === id))
      .filter((b): b is Book => b !== undefined);
  },

  createTag: async (name: string, color?: string) => {
    const tag: Tag = {
      id: `tag-${Date.now()}-${Math.random().toString(RANDOM_ID_RADIX).substring(RANDOM_ID_SUBSTRING_START, RANDOM_ID_SUBSTRING_LENGTH)}`,
      name: name.trim(),
      color: color || getRandomColor(),
      bookIds: [],
      createdAt: new Date(),
    };
    await tagRepo.save(tag);
    set((state) => ({
      tags: [...state.tags, tag],
    }));
    return tag;
  },

  updateTag: async (id: string, updates) => {
    const tag = get().tags.find((t) => t.id === id);
    if (!tag) return;
    const updated = { ...tag, ...updates };
    await tagRepo.save(updated);
    set((state) => ({
      tags: state.tags.map((t) => (t.id === id ? updated : t)),
    }));
  },

  deleteTag: async (id: string) => {
    await tagRepo.delete(id);
    // 持久化受影响的书籍（移除已删除标签的引用）
    const affectedBooks = get().books.filter(
      (b) => Array.isArray(b.tags) && b.tags.includes(id)
    );
    for (const book of affectedBooks) {
      const updatedBook = {
        ...book,
        tags: book.tags.filter((tid) => tid !== id),
      };
      await bookRepo.save(updatedBook);
    }
    set((state) => ({
      tags: state.tags.filter((t) => t.id !== id),
      books: state.books.map((b) => ({
        ...b,
        tags: Array.isArray(b.tags) ? b.tags.filter((tid) => tid !== id) : [],
      })),
    }));
  },

  addTagToBook: async (bookId: string, tagId: string) => {
    const { books, tags } = get();
    const book = books.find((b) => b.id === bookId);
    const tag = tags.find((t) => t.id === tagId);
    if (!book || !tag) return;

    const bookTags = Array.isArray(book.tags) ? book.tags : [];
    const updatedBook = { ...book, tags: [...new Set([...bookTags, tagId])] };
    const updatedTag = { ...tag, bookIds: [...new Set([...tag.bookIds, bookId])] };

    await bookRepo.save(updatedBook);
    await tagRepo.save(updatedTag);

    set((state) => ({
      books: state.books.map((b) => (b.id === bookId ? updatedBook : b)),
      tags: state.tags.map((t) => (t.id === tagId ? updatedTag : t)),
    }));
  },

  removeTagFromBook: async (bookId: string, tagId: string) => {
    const { books, tags } = get();
    const book = books.find((b) => b.id === bookId);
    const tag = tags.find((t) => t.id === tagId);
    if (!book || !tag) return;

    const bookTags = Array.isArray(book.tags) ? book.tags : [];
    const updatedBook = { ...book, tags: bookTags.filter((tid) => tid !== tagId) };
    const updatedTag = { ...tag, bookIds: tag.bookIds.filter((bid) => bid !== bookId) };

    await bookRepo.save(updatedBook);
    await tagRepo.save(updatedTag);

    set((state) => ({
      books: state.books.map((b) => (b.id === bookId ? updatedBook : b)),
      tags: state.tags.map((t) => (t.id === tagId ? updatedTag : t)),
    }));
  },

  getTagsForBook: (bookId: string) => {
    const { tags } = get();
    return tags.filter((t) => t.bookIds.includes(bookId));
  },

  getBookById: (bookId: string) => {
    const { books } = get();
    return books.find((b) => b.id === bookId);
  },
}));
