import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('@/services/parsers', () => ({
  getParserForFile: vi.fn(),
}))
vi.mock('@/services/parsers/comicArchiveParser', () => ({
  ComicArchiveParser: class {},
}))
vi.mock('@/services/storage/bookRepo', () => ({
  bookRepo: {
    getAll: vi.fn(),
    get: vi.fn(),
    save: vi.fn(),
    saveCover: vi.fn(),
    getCover: vi.fn(),
    deleteFully: vi.fn(),
  },
}))
vi.mock('@/services/storage/pageRepo', () => ({
  PAGE_SAVE_BATCH_SIZE: 16,
  pageRepo: {
    savePage: vi.fn(),
    getPage: vi.fn(),
    saveAllPages: vi.fn(),
    savePagesFrom: vi.fn(),
    movePagesByIndices: vi.fn(),
    deleteAllPages: vi.fn(),
  },
}))
vi.mock('@/services/storage/bookFileRepo', () => ({
  bookFileRepo: { save: vi.fn(), get: vi.fn() },
}))
vi.mock('@/services/storage/subLibraryRepo', () => ({
  subLibraryRepo: { getAll: vi.fn(), save: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/services/storage/progressRepo', () => ({
  progressRepo: { getAll: vi.fn(), save: vi.fn(), remove: vi.fn() },
}))
vi.mock('@/services/storage/tagRepo', () => ({
  tagRepo: { getAll: vi.fn(), save: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/services/storage/knowledgeRepo', () => ({
  knowledgeRepo: {
    getAll: vi.fn(),
    getByBookId: vi.fn().mockResolvedValue([]),
    get: vi.fn(),
    save: vi.fn(),
    remove: vi.fn(),
  },
}))
vi.mock('@/services/storage/textChapterCacheRepo', () => ({
  textChapterCacheRepo: {
    get: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
  },
}))
vi.mock('@/services/telemetry/usageSignals', () => ({
  recordUsageSignal: vi.fn(),
}))

import { STORAGE_KEYS } from '@/constants/storage'
import { getParserForFile } from '@/services/parsers'
import type { ParsedBook } from '@/services/parsers/types'
import { bookFileRepo } from '@/services/storage/bookFileRepo'
import { bookRepo } from '@/services/storage/bookRepo'
import { knowledgeRepo } from '@/services/storage/knowledgeRepo'
import { pageRepo } from '@/services/storage/pageRepo'
import { progressRepo } from '@/services/storage/progressRepo'
import { tagRepo } from '@/services/storage/tagRepo'
import { textChapterCacheRepo } from '@/services/storage/textChapterCacheRepo'
import { recordUsageSignal } from '@/services/telemetry/usageSignals'
import { useLibraryStore } from '@/stores/useLibraryStore'
import type { Book, KnowledgeArtifact, ReadingProgress, Tag } from '@/types'
import { deriveBookId, sha256Hex } from '@/utils/contentHash'
import { extractTitleFromFileName } from '@/utils/extractTitle'

const getParserForFileMock = vi.mocked(getParserForFile)
const bookRepoMock = vi.mocked(bookRepo, true)
const pageRepoMock = vi.mocked(pageRepo, true)
const bookFileRepoMock = vi.mocked(bookFileRepo, true)
const progressRepoMock = vi.mocked(progressRepo, true)
const tagRepoMock = vi.mocked(tagRepo, true)
const knowledgeRepoMock = vi.mocked(knowledgeRepo, true)
const textChapterCacheRepoMock = vi.mocked(textChapterCacheRepo, true)
const recordUsageSignalMock = vi.mocked(recordUsageSignal)

const makeBook = (overrides: Partial<Book> & { id: string }): Book => ({
  title: overrides.id,
  author: '',
  cover: '',
  genres: [],
  tags: [],
  description: '',
  status: 'completed',
  totalChapters: 1,
  chapters: [
    { id: `${overrides.id}-ch1`, bookId: overrides.id, number: 1, title: '第1话', pages: [], status: 'unread' },
  ],
  addedAt: new Date(),
  isFavorite: false,
  ...overrides,
})

const makeProgress = (bookId: string, percentage: number): ReadingProgress => ({
  bookId,
  chapterId: `${bookId}-ch1`,
  page: 1,
  totalPages: 10,
  percentage,
  globalPageIndex: 0,
  totalImages: 10,
})

const resetLibraryState = (overrides: Partial<ReturnType<typeof useLibraryStore.getState>> = {}) => {
  useLibraryStore.setState({
    books: [],
    subLibraries: [],
    tags: [],
    coverUrls: {},
    readingProgress: {},
    isLoading: false,
    isImporting: false,
    importProgress: 0,
    error: null,
    pendingReplace: null,
    batchImportTotal: 0,
    batchImportCurrent: 0,
    batchImportCurrentFile: '',
    ...overrides,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  resetLibraryState()
})

describe('selectors', () => {
  it('getContinueReading filters unfinished and sorts by lastReadAt desc', () => {
    const books = [
      makeBook({ id: 'b1', lastReadAt: new Date('2026-08-01') }),
      makeBook({ id: 'b2', lastReadAt: new Date('2026-08-03') }),
      makeBook({ id: 'b3', lastReadAt: new Date('2026-08-02') }),
      makeBook({ id: 'b4' }), // 有进度但从未标记 lastReadAt
    ]
    resetLibraryState({
      books,
      readingProgress: {
        b1: makeProgress('b1', 10),
        b2: makeProgress('b2', 50),
        b3: makeProgress('b3', 100), // 已读完
        b4: makeProgress('b4', 30),
      },
    })

    const result = useLibraryStore.getState().getContinueReading()
    // 无 lastReadAt 的排在最后
    expect(result.map((b) => b.id)).toEqual(['b2', 'b1', 'b4'])
  })

  it('getRecentlyRead returns at most 6 books sorted by lastReadAt', () => {
    const books = Array.from({ length: 8 }, (_, i) =>
      makeBook({ id: `b${i}`, lastReadAt: new Date(2026, 7, 1 + i) })
    )
    resetLibraryState({ books })

    const result = useLibraryStore.getState().getRecentlyRead()
    expect(result).toHaveLength(6)
    // 最近读的在前
    expect(result[0].id).toBe('b7')
    expect(result[5].id).toBe('b2')
  })

  it('getFavorites filters favorite books', () => {
    resetLibraryState({
      books: [makeBook({ id: 'b1', isFavorite: true }), makeBook({ id: 'b2' })],
    })
    expect(useLibraryStore.getState().getFavorites().map((b) => b.id)).toEqual(['b1'])
  })

  it('getBooksByTag maps tag bookIds and skips missing books', () => {
    const tag: Tag = {
      id: 't1', name: '科幻', color: '#000', bookIds: ['b2', 'b-missing', 'b1'], createdAt: new Date(),
    }
    resetLibraryState({
      books: [makeBook({ id: 'b1' }), makeBook({ id: 'b2' })],
      tags: [tag],
    })

    expect(useLibraryStore.getState().getBooksByTag('t1').map((b) => b.id)).toEqual(['b2', 'b1'])
    expect(useLibraryStore.getState().getBooksByTag('unknown')).toEqual([])
  })

  it('getTagsForBook returns tags referencing the book', () => {
    const tags: Tag[] = [
      { id: 't1', name: 'a', color: '#000', bookIds: ['b1'], createdAt: new Date() },
      { id: 't2', name: 'b', color: '#000', bookIds: ['b2'], createdAt: new Date() },
    ]
    resetLibraryState({ tags })
    expect(useLibraryStore.getState().getTagsForBook('b1').map((t) => t.id)).toEqual(['t1'])
  })
})

describe('batchMarkAsRead', () => {
  it('marks all chapters of targeted books as read and leaves others untouched', () => {
    bookRepoMock.save.mockResolvedValue(undefined)
    resetLibraryState({
      books: [makeBook({ id: 'b1' }), makeBook({ id: 'b2' })],
    })

    useLibraryStore.getState().batchMarkAsRead(['b1'])

    const { books } = useLibraryStore.getState()
    expect(books[0].chapters.every((ch) => ch.status === 'read')).toBe(true)
    expect(books[1].chapters.every((ch) => ch.status === 'unread')).toBe(true)
  })

  it('persists marked books to IndexedDB so reload cannot revert them', async () => {
    bookRepoMock.save.mockResolvedValue(undefined)
    resetLibraryState({
      books: [makeBook({ id: 'b1' }), makeBook({ id: 'b2' })],
    })

    useLibraryStore.getState().batchMarkAsRead(['b1'])

    await vi.waitFor(() => expect(bookRepoMock.save).toHaveBeenCalledTimes(1))
    expect(bookRepoMock.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'b1', chapters: [expect.objectContaining({ status: 'read' })] })
    )
    // 未选中的书不落库
    const savedIds = bookRepoMock.save.mock.calls.map((c) => (c[0] as { id: string }).id)
    expect(savedIds).toEqual(['b1'])
  })
})

describe('updateProgress & removeContinueReading', () => {
  it('merges progress, persists to IndexedDB and stamps lastReadAt', () => {
    bookRepoMock.save.mockResolvedValue(undefined)
    progressRepoMock.save.mockResolvedValue(undefined)
    resetLibraryState({ books: [makeBook({ id: 'b1' })] })

    useLibraryStore.getState().updateProgress('b1', makeProgress('b1', 42))

    const { readingProgress, books } = useLibraryStore.getState()
    expect(readingProgress.b1.percentage).toBe(42)
    expect(books[0].lastReadAt).toBeInstanceOf(Date)
    expect(progressRepoMock.save).toHaveBeenCalledWith(
      expect.objectContaining({ bookId: 'b1', percentage: 42 })
    )
    expect(localStorage.getItem(STORAGE_KEYS.PROGRESS)).toBeNull()
    expect(bookRepoMock.save).toHaveBeenCalledTimes(1)
  })

  it('removeContinueReading deletes entry from IndexedDB', () => {
    progressRepoMock.remove.mockResolvedValue(undefined)
    resetLibraryState({
      readingProgress: { b1: makeProgress('b1', 10), b2: makeProgress('b2', 20) },
    })

    useLibraryStore.getState().removeContinueReading('b1')

    expect(progressRepoMock.remove).toHaveBeenCalledWith('b1')
    expect(useLibraryStore.getState().readingProgress.b1).toBeUndefined()
    expect(useLibraryStore.getState().readingProgress.b2.percentage).toBe(20)
  })

  it('并发 loadBooks：后一轮整表置换掉的孤儿封面 URL 也会被回收', async () => {
    bookRepoMock.getAll.mockResolvedValue([makeBook({ id: 'b1' })])
    bookRepoMock.getCover.mockResolvedValue(new Blob(['cover']))
    progressRepoMock.getAll.mockResolvedValue([])
    tagRepoMock.getAll.mockResolvedValue([])
    resetLibraryState({})
    const createSpy = vi.spyOn(URL, 'createObjectURL')
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL')

    await Promise.all([useLibraryStore.getState().loadBooks(), useLibraryStore.getState().loadBooks()])

    const created = createSpy.mock.results.map((r) => r.value as string)
    expect(created.length).toBeGreaterThanOrEqual(2)
    const retained = new Set(Object.values(useLibraryStore.getState().coverUrls))
    const revoked = revokeSpy.mock.calls.map((c) => c[0] as string)
    // 不在新表的 URL（被后一轮覆盖的孤儿）必须已被 revoke——快照方案会漏掉它
    created.filter((u) => !retained.has(u)).forEach((orphan) => {
      expect(revoked).toContain(orphan)
    })

    createSpy.mockRestore()
    revokeSpy.mockRestore()
  })

  it('loadBooks migrates legacy localStorage progress into IndexedDB once', async () => {
    bookRepoMock.getAll.mockResolvedValue([])
    bookRepoMock.getCover.mockResolvedValue(undefined)
    progressRepoMock.getAll.mockResolvedValue([])
    progressRepoMock.save.mockResolvedValue(undefined)

    localStorage.setItem(
      STORAGE_KEYS.PROGRESS,
      JSON.stringify({ b1: makeProgress('b1', 3), b2: makeProgress('b2', 7) })
    )

    await useLibraryStore.getState().loadBooks()

    // 旧数据已写入仓库并清除 localStorage 键
    expect(progressRepoMock.save).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(STORAGE_KEYS.PROGRESS)).toBeNull()
    // 内存状态包含迁移后的进度
    const { readingProgress, isLoading } = useLibraryStore.getState()
    expect(readingProgress.b1.percentage).toBe(3)
    expect(readingProgress.b2.percentage).toBe(7)
    expect(isLoading).toBe(false)
  })
})

describe('removeBook', () => {
  it('deletes book, revokes cover URL and strips tag references', async () => {
    bookRepoMock.deleteFully.mockResolvedValue(undefined)
    tagRepoMock.save.mockResolvedValue(undefined)
    resetLibraryState({
      books: [makeBook({ id: 'b1' }), makeBook({ id: 'b2' })],
      coverUrls: { b1: 'blob:mock-1' },
      tags: [
        { id: 't1', name: 'a', color: '#000', bookIds: ['b1', 'b2'], createdAt: new Date() },
      ],
    })

    await useLibraryStore.getState().removeBook('b1')

    expect(bookRepoMock.deleteFully).toHaveBeenCalledWith('b1')
    expect(useLibraryStore.getState().books.map((b) => b.id)).toEqual(['b2'])
    expect(useLibraryStore.getState().coverUrls.b1).toBeUndefined()
    // 受影响标签已剥离引用并持久化
    expect(tagRepoMock.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't1', bookIds: ['b2'] })
    )
    expect(useLibraryStore.getState().tags[0].bookIds).toEqual(['b2'])
  })
})

describe('deleteTag', () => {
  it('removes tag and strips it from affected books', async () => {
    tagRepoMock.delete.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)
    resetLibraryState({
      books: [makeBook({ id: 'b1', tags: ['t1', 't2'] })],
      tags: [
        { id: 't1', name: 'a', color: '#000', bookIds: ['b1'], createdAt: new Date() },
        { id: 't2', name: 'b', color: '#000', bookIds: [], createdAt: new Date() },
      ],
    })

    await useLibraryStore.getState().deleteTag('t1')

    expect(tagRepoMock.delete).toHaveBeenCalledWith('t1')
    expect(useLibraryStore.getState().tags.map((t) => t.id)).toEqual(['t2'])
    expect(useLibraryStore.getState().books[0].tags).toEqual(['t2'])
    expect(bookRepoMock.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'b1', tags: ['t2'] })
    )
  })
})

describe('addTagToBook / removeTagFromBook', () => {
  it('updates both sides without duplicates', async () => {
    bookRepoMock.save.mockResolvedValue(undefined)
    tagRepoMock.save.mockResolvedValue(undefined)
    resetLibraryState({
      books: [makeBook({ id: 'b1', tags: ['t1'] })],
      tags: [{ id: 't1', name: 'a', color: '#000', bookIds: ['b1'], createdAt: new Date() }],
    })

    await useLibraryStore.getState().addTagToBook('b1', 't1') // 幂等
    expect(useLibraryStore.getState().books[0].tags).toEqual(['t1'])
    expect(useLibraryStore.getState().tags[0].bookIds).toEqual(['b1'])

    await useLibraryStore.getState().removeTagFromBook('b1', 't1')
    expect(useLibraryStore.getState().books[0].tags).toEqual([])
    expect(useLibraryStore.getState().tags[0].bookIds).toEqual([])
  })
})

describe('importFile', () => {
  const comicParsed: ParsedBook = {
    format: 'comic',
    title: '测试漫画',
    coverBlob: new Blob(['cover']),
    imagePages: [new Blob(['p1']), new Blob(['p2'])],
    imagePageNames: ['001.jpg', '002.jpg'],
  }

  const textParsed: ParsedBook = {
    format: 'text',
    title: '测试小说',
    coverBlob: new Blob(['cover']),
    textFile: new Blob(['content']),
    textEncoding: 'utf-8',
    author: '某作者',
    chapters: [
      { title: '第一章', content: '甲' },
      { title: '第二章', content: '乙' },
    ],
  }

  it('rejects duplicate file title without invoking parser', async () => {
    resetLibraryState({ books: [makeBook({ id: 'b1', title: extractTitleFromFileName('测试漫画.cbz') })] })

    const result = await useLibraryStore.getState().importFile(new File(['x'], '测试漫画.cbz'))

    expect(result).toBeNull()
    expect(useLibraryStore.getState().error).toContain('已存在于书架中')
    expect(getParserForFileMock).not.toHaveBeenCalled()
    expect(useLibraryStore.getState().isImporting).toBe(false)
  })

  it('rejects unsupported formats', async () => {
    getParserForFileMock.mockReturnValue(null)

    const result = await useLibraryStore.getState().importFile(new File(['x'], 'file.xyz'))

    expect(result).toBeNull()
    expect(useLibraryStore.getState().error).toBe('不支持的文件格式')
  })

  it('rejects duplicate parsed title without writing any repo', async () => {
    getParserForFileMock.mockReturnValue({
      canParse: () => true,
      parse: vi.fn().mockResolvedValue({ ...comicParsed, title: '已有书名' }),
    })
    resetLibraryState({ books: [makeBook({ id: 'b1', title: '已有书名' })] })

    const result = await useLibraryStore.getState().importFile(new File(['x'], '新文件.cbz'))

    expect(result).toBeNull()
    expect(useLibraryStore.getState().error).toContain('已有书名')
    expect(bookRepoMock.saveCover).not.toHaveBeenCalled()
    expect(pageRepoMock.saveAllPages).not.toHaveBeenCalled()
  })

  it('onCollision skip：撞书静默返回 null，不挂 pendingReplace 也不入新库（批量导入逐本循环用）', async () => {
    getParserForFileMock.mockReturnValue({
      canParse: () => true,
      parse: vi.fn().mockResolvedValue(textParsed),
    })
    resetLibraryState({ books: [makeBook({ id: 'b1', title: '测试小说' })] })

    const result = await useLibraryStore.getState().importFile(
      new File(['x'], '测试小说-v2.txt'),
      { onCollision: 'skip' }
    )

    expect(result).toBeNull()
    expect(useLibraryStore.getState().error).toContain('已存在于书架中')
    expect(useLibraryStore.getState().pendingReplace).toBeNull()
    expect(useLibraryStore.getState().isImporting).toBe(false)
    expect(bookRepoMock.save).not.toHaveBeenCalled()
  })

  it('imports comic: saves pages via pageRepo and returns book', async () => {
    getParserForFileMock.mockReturnValue({
      canParse: () => true,
      parse: vi.fn().mockResolvedValue(comicParsed),
    })
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    pageRepoMock.saveAllPages.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)

    const result = await useLibraryStore.getState().importFile(new File(['x'], '新建.cbz'))

    expect(result).not.toBeNull()
    expect(result?.format).toBe('comic')
    expect(result?.tags).toEqual([])
    expect(result?.chapters[0].pages).toEqual(['001.jpg', '002.jpg'])

    expect(pageRepoMock.saveAllPages).toHaveBeenCalledWith(
      result!.id,
      `${result!.id}-ch1`,
      comicParsed.imagePages
    )
    expect(bookFileRepoMock.save).not.toHaveBeenCalled()
    const state = useLibraryStore.getState()
    expect(state.books.at(-1)?.id).toBe(result!.id)
    expect(state.coverUrls[result!.id]).toMatch(/^blob:/)
    expect(state.importProgress).toBe(100)
    expect(state.isImporting).toBe(false)
    expect(state.error).toBeNull()
  })

  it('导入进行中再触发导入被重入守卫拒绝，不产生重复书目', async () => {
    getParserForFileMock.mockReturnValue({
      canParse: () => true,
      parse: vi.fn().mockResolvedValue(comicParsed),
    })
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    pageRepoMock.saveAllPages.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)

    // 不 await 第一次：入口同步置位 isImporting 后，紧随的第二次导入应被拒
    const first = useLibraryStore.getState().importFile(new File(['x'], '新建.cbz'))
    const second = await useLibraryStore.getState().importFile(new File(['x'], '新建.cbz'))

    expect(second).toBeNull()
    expect(useLibraryStore.getState().error).toMatch('已有导入正在进行中')
    await first
    expect(useLibraryStore.getState().isImporting).toBe(false)
  })

  it('imports text: saves original file via bookFileRepo and builds parsed chapters', async () => {
    getParserForFileMock.mockReturnValue({
      canParse: () => true,
      parse: vi.fn().mockResolvedValue(textParsed),
    })
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    bookFileRepoMock.save.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)

    const result = await useLibraryStore.getState().importFile(new File(['x'], '新建.txt'))

    expect(result).not.toBeNull()
    expect(result?.format).toBe('text')
    expect(result?.author).toBe('某作者')
    expect(result?.totalChapters).toBe(2)
    expect(result?.chapters.map((c) => c.title)).toEqual(['第一章', '第二章'])

    expect(bookFileRepoMock.save).toHaveBeenCalledWith(result!.id, textParsed.textFile)
    expect(pageRepoMock.saveAllPages).not.toHaveBeenCalled()
  })

  it('imports pdf: saves rendered pages and the original file', async () => {
    const pdfParsed: ParsedBook = {
      format: 'pdf',
      title: '测试文档',
      coverBlob: new Blob(['cover']),
      pdfFile: new Blob(['pdf-bytes']),
      pdfTotalPages: 3,
      imagePages: [new Blob(['p1']), new Blob(['p2']), new Blob(['p3'])],
      imagePageNames: ['page-1.jpg', 'page-2.jpg', 'page-3.jpg'],
    }
    getParserForFileMock.mockReturnValue({
      canParse: () => true,
      parse: vi.fn().mockResolvedValue(pdfParsed),
    })
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    pageRepoMock.saveAllPages.mockResolvedValue(undefined)
    bookFileRepoMock.save.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)

    const result = await useLibraryStore.getState().importFile(new File(['x'], '文档.pdf'))

    expect(result).not.toBeNull()
    expect(result?.format).toBe('pdf')
    expect(result?.totalChapters).toBe(1)
    expect(result?.chapters[0].pages).toEqual(pdfParsed.imagePageNames)

    // 渲染页进 pageRepo；原始 PDF 保留在 bookFileRepo
    expect(pageRepoMock.saveAllPages).toHaveBeenCalledWith(
      result!.id,
      `${result!.id}-ch1`,
      pdfParsed.imagePages
    )
    expect(bookFileRepoMock.save).toHaveBeenCalledWith(result!.id, pdfParsed.pdfFile)
  })

  it('声明类型随解析选项传给解析器：PDF 声明漫画按漫画入库', async () => {
    const forcedComic: ParsedBook = {
      format: 'comic',
      title: '扫描漫画',
      coverBlob: new Blob(['cover']),
      imagePages: [new Blob(['p1'])],
      imagePageNames: ['page-1.jpg'],
    }
    const parseMock = vi.fn().mockResolvedValue(forcedComic)
    getParserForFileMock.mockReturnValue({ canParse: () => true, parse: parseMock })
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    pageRepoMock.saveAllPages.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)

    const result = await useLibraryStore.getState().importFile(new File(['x'], '扫描漫画.pdf'), { declaredType: 'comic' })

    expect(parseMock).toHaveBeenCalledWith(expect.any(File), expect.any(Function), { declaredType: 'comic' })
    expect(result?.format).toBe('comic')
  })

  it('声明文本：TXT 放行并把声明传给解析器', async () => {
    const parseMock = vi.fn().mockResolvedValue(textParsed)
    getParserForFileMock.mockReturnValue({ canParse: () => true, parse: parseMock })
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    bookFileRepoMock.save.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)

    const result = await useLibraryStore.getState().importFile(new File(['x'], '新建.txt'), { declaredType: 'text' })

    expect(result?.format).toBe('text')
    expect(parseMock).toHaveBeenCalledWith(expect.any(File), expect.any(Function), { declaredType: 'text' })
  })

  it('声明类型与源格式不相容时拒绝导入，不调用解析器', async () => {
    const parseMock = vi.fn()
    getParserForFileMock.mockReturnValue({ canParse: () => true, parse: parseMock })

    const result = await useLibraryStore.getState().importFile(new File(['x'], '新建.txt'), { declaredType: 'comic' })

    expect(result).toBeNull()
    expect(useLibraryStore.getState().error).toContain('与所选书籍类型不匹配')
    expect(parseMock).not.toHaveBeenCalled()
    expect(useLibraryStore.getState().isImporting).toBe(false)
  })

  it('importFolder / importArchivesAsBook：声明文本时拒绝漫画来源', async () => {
    const folderResult = await useLibraryStore.getState().importFolder([new File(['img'], '001.jpg')], '图集', { declaredType: 'text' })
    expect(folderResult).toBeNull()
    expect(useLibraryStore.getState().error).toContain('与所选书籍类型不匹配')

    const mergedResult = await useLibraryStore.getState().importArchivesAsBook(
      [new File(['x'], '夜航 第01话.cbz')],
      '夜航',
      { declaredType: 'text' }
    )
    expect(mergedResult).toBeNull()
    expect(useLibraryStore.getState().error).toContain('与所选书籍类型不匹配')
    expect(pageRepoMock.saveAllPages).not.toHaveBeenCalled()
  })

  it('imports comic with detected chapters: saves pages per chapter id', async () => {
    const chapteredParsed: ParsedBook = {
      format: 'comic',
      title: '章节漫画',
      coverBlob: new Blob(['cover']),
      imagePages: [new Blob(['a']), new Blob(['b']), new Blob(['c']), new Blob(['d'])],
      imagePageNames: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'],
      chapters: [
        { title: '第01话', imagePages: [new Blob(['a']), new Blob(['b'])], imagePageNames: ['a.jpg', 'b.jpg'] },
        { title: '第02话', imagePages: [new Blob(['c']), new Blob(['d'])], imagePageNames: ['c.jpg', 'd.jpg'] },
      ],
    }
    getParserForFileMock.mockReturnValue({
      canParse: () => true,
      parse: vi.fn().mockResolvedValue(chapteredParsed),
    })
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    pageRepoMock.saveAllPages.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)

    const result = await useLibraryStore.getState().importFile(new File(['x'], '章节漫画.cbz'))

    expect(result).not.toBeNull()
    expect(result?.totalChapters).toBe(2)
    expect(result?.chapters.map((c) => c.title)).toEqual(['第01话', '第02话'])
    expect(result?.chapters[0].pages).toEqual(['a.jpg', 'b.jpg'])

    // 每章独立存储
    expect(pageRepoMock.saveAllPages).toHaveBeenCalledTimes(2)
    expect(pageRepoMock.saveAllPages).toHaveBeenNthCalledWith(
      1,
      result!.id,
      `${result!.id}-ch1`,
      chapteredParsed.chapters![0].imagePages
    )
    expect(pageRepoMock.saveAllPages).toHaveBeenNthCalledWith(
      2,
      result!.id,
      `${result!.id}-ch2`,
      chapteredParsed.chapters![1].imagePages
    )
  })

  it('importArchivesAsBook merges chaptered archives into one multi-chapter book', async () => {
    const fileA: ParsedBook = {
      format: 'comic', title: '夜航 第01话', coverBlob: new Blob(['cover']),
      imagePages: [new Blob(['a1']), new Blob(['a2'])], imagePageNames: ['a1.jpg', 'a2.jpg'],
    }
    const fileB: ParsedBook = {
      format: 'comic', title: '夜航 第02话', coverBlob: new Blob(['cover-b']),
      imagePages: [new Blob(['b1']), new Blob(['b2'])], imagePageNames: ['b1.jpg', 'b2.jpg'],
    }
    getParserForFileMock.mockImplementation(({ name }: { name: string }) => ({
      canParse: () => true,
      parse: vi.fn().mockResolvedValue(name.includes('第02话') ? fileB : fileA),
    }))
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    pageRepoMock.saveAllPages.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)

    const book = await useLibraryStore.getState().importArchivesAsBook(
      [new File(['x'], '夜航 第02话.cbz'), new File(['x'], '夜航 第01话.cbz')],
      '我的文件夹'
    )

    // 书名取公共前缀，乱序文件按章节序号排序
    expect(book).not.toBeNull()
    expect(book?.title).toBe('夜航')
    expect(book?.format).toBe('comic')
    expect(book?.totalChapters).toBe(2)
    expect(book?.chapters.map((c) => c.title)).toEqual(['夜航 第01话', '夜航 第02话'])
    expect(book?.chapters[0].pages).toEqual(['a1.jpg', 'a2.jpg'])

    // 每章独立存储
    expect(pageRepoMock.saveAllPages).toHaveBeenCalledTimes(2)
    expect(pageRepoMock.saveAllPages).toHaveBeenNthCalledWith(1, book!.id, `${book!.id}-ch1`, fileA.imagePages)
    expect(pageRepoMock.saveAllPages).toHaveBeenNthCalledWith(2, book!.id, `${book!.id}-ch2`, fileB.imagePages)
  })

  it('importArchivesAsBook fails cleanly when all archives fail to parse', async () => {
    getParserForFileMock.mockReturnValue({
      canParse: () => true,
      parse: vi.fn().mockRejectedValue(new Error('坏包')),
    })

    const book = await useLibraryStore.getState().importArchivesAsBook(
      [new File(['x'], '第01话.cbz'), new File(['x'], '第02话.cbz')],
      '我的文件夹'
    )

    expect(book).toBeNull()
    // 失败文件名随错误一并透出，不再无从追查
    expect(useLibraryStore.getState().error).toBe('所有压缩包解析失败（第01话.cbz、第02话.cbz）')
    expect(useLibraryStore.getState().isImporting).toBe(false)
  })

  it('importArchivesAsBook partial failure: book still imports, warning names the failed file', async () => {
    const fileB: ParsedBook = {
      format: 'comic', title: '夜航 第02话', coverBlob: new Blob(['cover-b']),
      imagePages: [new Blob(['b1'])], imagePageNames: ['b1.jpg'],
    }
    getParserForFileMock.mockImplementation(({ name }: { name: string }) => {
      if (name.includes('坏包')) {
        return { canParse: () => true, parse: vi.fn().mockRejectedValue(new Error('坏包')) }
      }
      return { canParse: () => true, parse: vi.fn().mockResolvedValue(fileB) }
    })
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    pageRepoMock.saveAllPages.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)

    const book = await useLibraryStore.getState().importArchivesAsBook(
      [new File(['x'], '夜航 第02话.cbz'), new File(['x'], '坏包.cbz')],
      '我的文件夹'
    )

    // 一个包坏：其余照常成书，坏包文件名经 importWarning 汇总透出
    expect(book).not.toBeNull()
    expect(book?.totalChapters).toBe(1)
    expect(useLibraryStore.getState().error).toBeNull()
    expect(useLibraryStore.getState().importWarning).toContain('坏包.cbz')
    expect(useLibraryStore.getState().importWarning).toContain('1 个压缩包解析失败')
  })

  it('importArchivesAsBook unsupported files are counted into the warning', async () => {
    getParserForFileMock.mockImplementation(({ name }: { name: string }) => {
      if (name.includes('.txt')) return null // 无法解析的类型
      return {
        canParse: () => true,
        parse: vi.fn().mockResolvedValue({
          format: 'comic', title: '夜航 第02话', coverBlob: new Blob(['cover']),
          imagePages: [new Blob(['b1'])], imagePageNames: ['b1.jpg'],
        }),
      }
    })
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    pageRepoMock.saveAllPages.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)

    const book = await useLibraryStore.getState().importArchivesAsBook(
      [new File(['x'], '夜航 第02话.cbz'), new File(['x'], '说明.txt')],
      '我的文件夹'
    )

    expect(book).not.toBeNull()
    expect(useLibraryStore.getState().importWarning).toContain('说明.txt')
    expect(useLibraryStore.getState().importWarning).toContain('不支持合并')
  })

  it('uses streaming parse for files above 50MB when available', async () => {
    const parse = vi.fn()
    const parseStreaming = vi.fn().mockResolvedValue(comicParsed)
    getParserForFileMock.mockReturnValue({ canParse: () => true, parse, parseStreaming })

    const bigFile = new File(['x'], '大文件.cbz')
    Object.defineProperty(bigFile, 'size', { value: 51 * 1024 * 1024 })

    const result = await useLibraryStore.getState().importFile(bigFile)

    expect(result).not.toBeNull()
    expect(parseStreaming).toHaveBeenCalledTimes(1)
    expect(parse).not.toHaveBeenCalled()
  })

  it('流式大文件支持 pageSink：解析期经 savePagesFrom 逐批落库，落库时不再 saveAllPages', async () => {
    const pages = [new Blob(['p1']), new Blob(['p2']), new Blob(['p3'])]
    const parse = vi.fn()
    const parseStreaming = vi.fn(
      async (
        _file: File,
        _onProgress: (pct: number) => void,
        options?: { pageSink?: { write: (index: number, blob: Blob) => Promise<void> } }
      ): Promise<ParsedBook> => {
        for (let i = 0; i < pages.length; i++) {
          await options?.pageSink?.write(i, pages[i])
        }
        return {
          format: 'comic',
          title: '大文件',
          coverBlob: new Blob(['cover']),
          imagePages: [],
          imagePageNames: ['001.jpg', '002.jpg', '003.jpg'],
          pageRefs: pages.map((_, i) => ({ kind: 'image' as const, index: i })),
          pagesStored: true,
        }
      }
    )
    getParserForFileMock.mockReturnValue({
      canParse: () => true,
      parse,
      parseStreaming,
      supportsPageSink: true,
    })
    const bigFile = new File(['x'], '大文件.cbz')
    Object.defineProperty(bigFile, 'size', { value: 51 * 1024 * 1024 })
    bookRepoMock.saveCover.mockResolvedValue(undefined)
    bookRepoMock.save.mockResolvedValue(undefined)
    pageRepoMock.saveAllPages.mockResolvedValue(undefined)
    pageRepoMock.savePagesFrom.mockResolvedValue(undefined)
    pageRepoMock.movePagesByIndices.mockResolvedValue(undefined)
    pageRepoMock.deleteAllPages.mockResolvedValue(undefined)

    const result = await useLibraryStore.getState().importFile(bigFile)

    expect(result).not.toBeNull()
    expect(parseStreaming).toHaveBeenCalledTimes(1)
    expect(parse).not.toHaveBeenCalled()
    expect(pageRepoMock.savePagesFrom).toHaveBeenCalledWith(result!.id, `${result!.id}-ch1`, 0, pages)
    expect(pageRepoMock.saveAllPages).not.toHaveBeenCalled()
  })

  it('resets importing state when parser throws', async () => {
    getParserForFileMock.mockReturnValue({
      canParse: () => true,
      parse: vi.fn().mockRejectedValue(new Error('压缩包损坏')),
    })

    const result = await useLibraryStore.getState().importFile(new File(['x'], '坏文件.cbz'))

    expect(result).toBeNull()
    const state = useLibraryStore.getState()
    expect(state.error).toBe('压缩包损坏')
    expect(state.isImporting).toBe(false)
    expect(state.importProgress).toBe(0)
  })
})

describe('importFile 同书换新文件（M1.8 替换更新流）', () => {
  const newTextParsed: ParsedBook = {
    format: 'text',
    title: '测试小说',
    coverBlob: new Blob(['cover']),
    textFile: new Blob(['第一章 新增内容 第二章 新增内容']),
    textEncoding: 'utf-8',
    author: '原作者',
    chapters: [
      { title: '第一章', content: '新增内容甲' },
      { title: '第二章', content: '新增内容乙' },
    ],
  }

  const makeTextParser = (overrides: Partial<ParsedBook> = {}) => ({
    canParse: () => true,
    parse: vi.fn().mockResolvedValue({ ...newTextParsed, ...overrides }),
  })

  const txtFile = (name = '测试小说.txt') => new File(['新内容'], name, { type: 'text/plain' })

  it('同标题文本书命中不再报错，挂起 pendingReplace 等待弹窗裁定', async () => {
    resetLibraryState({ books: [makeBook({ id: 'b1', title: '测试小说', format: 'text', totalChapters: 1 })] })
    getParserForFileMock.mockReturnValue(makeTextParser())

    const result = await useLibraryStore.getState().importFile(txtFile())

    expect(result).toBeNull()
    const state = useLibraryStore.getState()
    expect(state.error).toBeNull()
    expect(state.pendingReplace?.existingBookId).toBe('b1')
    expect(state.pendingReplace?.incomingChapters).toBe(2)
    expect(state.pendingReplace?.incomingFileName).toBe('测试小说.txt')
    // 挂起期间不落任何库
    expect(bookRepoMock.save).not.toHaveBeenCalled()
    expect(bookFileRepoMock.save).not.toHaveBeenCalled()
  })

  it('EPUB 换文件不进替换流（object URL 不跨会话），维持已存在拦截', async () => {
    resetLibraryState({ books: [makeBook({ id: 'b1', title: '测试小说', format: 'text' })] })
    getParserForFileMock.mockReturnValue(makeTextParser())

    const result = await useLibraryStore.getState().importFile(txtFile('测试小说.epub'))

    expect(result).toBeNull()
    expect(useLibraryStore.getState().error).toContain('已存在于书架中')
    expect(useLibraryStore.getState().pendingReplace).toBeNull()
  })

  it('resolve(replace)：同 bookId 换文件+删章节缓存+知识件标过期+记信号，标签进度保留', async () => {
    const existing = makeBook({ id: 'b1', title: '测试小说', format: 'text', totalChapters: 1, tags: ['追更'] })
    resetLibraryState({
      books: [existing],
      readingProgress: { b1: makeProgress('b1', 42) },
    })
    getParserForFileMock.mockReturnValue(makeTextParser())
    const staleArtifact: KnowledgeArtifact = {
      id: 'ka1',
      bookId: 'b1',
      type: 'character-graph',
      title: '人物图谱',
      data: { nodes: [], edges: [] } as KnowledgeArtifact['data'],
      meta: { chapterCount: 1, contentFingerprint: 'old-fp' },
      generator: 'ai',
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    knowledgeRepoMock.getByBookId.mockResolvedValue([staleArtifact])

    await useLibraryStore.getState().importFile(txtFile())
    const replaced = await useLibraryStore.getState().resolvePendingReplace('replace')

    expect(replaced?.id).toBe('b1')
    expect(replaced?.totalChapters).toBe(2)
    expect(replaced?.title).toBe('测试小说')
    // 同 bookId 覆盖内容文件；旧章节缓存必删
    expect(bookFileRepoMock.save).toHaveBeenCalledWith('b1', newTextParsed.textFile)
    expect(textChapterCacheRepoMock.delete).toHaveBeenCalledWith('b1')
    // 书本体覆盖保存：标签与入库时间保留，章节数取新文件
    expect(bookRepoMock.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'b1', tags: ['追更'], totalChapters: 2 })
    )
    // 知识件标过期不删除；替换信号入账
    expect(knowledgeRepoMock.save).toHaveBeenCalledWith(expect.objectContaining({ id: 'ka1', stale: true }))
    expect(recordUsageSignalMock).toHaveBeenCalledWith('book-replace', { bookId: 'b1' })
    // 状态收口：进度原样保留
    const state = useLibraryStore.getState()
    expect(state.pendingReplace).toBeNull()
    expect(state.isImporting).toBe(false)
    expect(state.books).toHaveLength(1)
    expect(state.readingProgress.b1?.percentage).toBe(42)
  })

  it('resolve(keep-both)：以去重标题《测试小说（2）》新建第二本', async () => {
    resetLibraryState({ books: [makeBook({ id: 'b1', title: '测试小说', format: 'text' })] })
    getParserForFileMock.mockReturnValue(makeTextParser())

    await useLibraryStore.getState().importFile(txtFile())
    const created = await useLibraryStore.getState().resolvePendingReplace('keep-both')

    expect(created).not.toBeNull()
    expect(created?.id).not.toBe('b1')
    expect(created?.title).toBe('测试小说（2）')
    const state = useLibraryStore.getState()
    expect(state.books.map((b) => b.title)).toEqual(['测试小说', '测试小说（2）'])
    expect(state.pendingReplace).toBeNull()
    expect(state.isImporting).toBe(false)
    // 保留两本不触碰原书与缓存
    expect(textChapterCacheRepoMock.delete).not.toHaveBeenCalled()
    expect(recordUsageSignalMock).not.toHaveBeenCalled()
  })

  it('resolve(cancel)：清挂起，书架与库零改动', async () => {
    resetLibraryState({ books: [makeBook({ id: 'b1', title: '测试小说', format: 'text' })] })
    getParserForFileMock.mockReturnValue(makeTextParser())

    await useLibraryStore.getState().importFile(txtFile())
    const result = await useLibraryStore.getState().resolvePendingReplace('cancel')

    expect(result).toBeNull()
    const state = useLibraryStore.getState()
    expect(state.pendingReplace).toBeNull()
    expect(state.isImporting).toBe(false)
    expect(state.books).toHaveLength(1)
    expect(bookRepoMock.save).not.toHaveBeenCalled()
    expect(bookFileRepoMock.save).not.toHaveBeenCalled()
  })
})

describe('importFile 内容指纹（bookId 稳定化）', () => {
  // 上一个 describe 的 makeTextParser 为其局部量：本块内建独立文本解析桩
  const textParsedStub: ParsedBook = {
    format: 'text',
    title: '测试小说',
    coverBlob: new Blob(['cover']),
    textFile: new Blob(['content']),
    textEncoding: 'utf-8',
    author: '某作者',
    chapters: [
      { title: '第一章', content: '甲' },
      { title: '第二章', content: '乙' },
    ],
  }
  const makeParser = () => ({
    canParse: () => true,
    parse: vi.fn().mockResolvedValue(textParsedStub),
  })

  beforeEach(() => {
    getParserForFileMock.mockReset()
    vi.mocked(bookRepoMock.save).mockReset()
    bookRepoMock.save.mockResolvedValue(undefined)
    vi.mocked(bookFileRepoMock.save).mockReset()
    bookFileRepoMock.save.mockResolvedValue(undefined)
    vi.mocked(pageRepoMock.saveAllPages).mockReset()
    pageRepoMock.saveAllPages.mockResolvedValue(undefined)
  })

  it('同内容重导命中哈希派生 id：任何格式（含 EPUB）都进替换确认且 contentMatch', async () => {
    const file = new File(['epub-bytes'], '某书.epub', { type: 'application/epub+zip' })
    const hash = await sha256Hex(await file.arrayBuffer())
    resetLibraryState({ books: [makeBook({ id: deriveBookId(hash), title: '旧标题', format: 'text', totalChapters: 3 })] })
    getParserForFileMock.mockReturnValue(makeParser())

    const result = await useLibraryStore.getState().importFile(file)

    expect(result).toBeNull()
    const pending = useLibraryStore.getState().pendingReplace
    // 内容指纹命中：不问格式直达替换确认（EPUB 不再被「仅 TXT 可替换」拦截）
    expect(pending?.existingBookId).toBe(deriveBookId(hash))
    expect(pending?.contentMatch).toBe(true)
    expect(useLibraryStore.getState().error).toBeNull()
  })

  it('首次导入：bookId 由内容哈希派生（同内容跨端/重导天然同 id）', async () => {
    resetLibraryState({ books: [] })
    getParserForFileMock.mockReturnValue(makeParser())

    const file = new File(['内容A'], '甲.txt')
    const result = await useLibraryStore.getState().importFile(file)

    expect(result?.id).toBe(deriveBookId(await sha256Hex(await file.arrayBuffer())))
  })

  it('同内容重导选保留两本：nonce 派生新 id，不与已有书撞 id', async () => {
    const file = new File(['same-bytes'], 'same.txt')
    const hash = await sha256Hex(await file.arrayBuffer())
    const existingId = deriveBookId(hash)
    resetLibraryState({ books: [makeBook({ id: existingId, title: '旧名', format: 'text' })] })
    getParserForFileMock.mockReturnValue(makeParser())

    await useLibraryStore.getState().importFile(file)
    const created = await useLibraryStore.getState().resolvePendingReplace('keep-both')

    expect(created?.id).not.toBe(existingId)
    // 仍由同一内容哈希派生（带 nonce 尾）
    expect(created?.id.startsWith(`book-${hash.slice(0, 16)}-`)).toBe(true)
  })
})
