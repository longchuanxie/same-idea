import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/services/archiveParser', () => ({
  parseArchiveFile: vi.fn(),
  parseArchiveFileStreaming: vi.fn(),
  parseImageFiles: vi.fn(),
}))

import { parseArchiveFile, parseArchiveFileStreaming } from '@/services/archiveParser'
import { ComicArchiveParser } from '@/services/parsers/comicArchiveParser'

const mockParse = vi.mocked(parseArchiveFile)
const mockStream = vi.mocked(parseArchiveFileStreaming)

beforeEach(() => {
  vi.resetAllMocks()
})

describe('ComicArchiveParser.canParse', () => {
  const parser = new ComicArchiveParser()

  it.each(['a.zip', 'a.ZIP', 'b.cbz', 'c.rar', 'd.cbr'])('accepts %s', name => {
    const f = new File([], name)
    expect(parser.canParse(f)).toBe(true)
  })

  it.each(['a.pdf', 'a.7z', 'a.txt', 'a'])('rejects %s', name => {
    const f = new File([], name)
    expect(parser.canParse(f)).toBe(false)
  })
})

describe('ComicArchiveParser.parse', () => {
  it('delegates to legacy parseArchiveFile (mocked)', async () => {
    const parser = new ComicArchiveParser()
    expect(typeof parser.parse).toBe('function')
    expect(typeof parser.parseStreaming).toBe('function')
  })
})

describe('ComicArchiveParser.parse via mock', () => {
  it('builds a correctly-shaped ParsedComicBook from archive result', async () => {
    const testBlob = new Blob(['cover'], { type: 'image/jpeg' })
    const b1 = new Blob(['p1'], { type: 'image/jpeg' })
    const b2 = new Blob(['p2'], { type: 'image/jpeg' })
    const b3 = new Blob(['p3'], { type: 'image/jpeg' })

    mockParse.mockResolvedValueOnce({
      title: 't',
      coverBlob: testBlob,
      pages: [b1, b2, b3],
      pageNames: ['1.jpg', '2.jpg', '3.jpg'],
      paths: ['1.jpg', '2.jpg', '3.jpg'],
    })

    const parser = new ComicArchiveParser()
    const result = await parser.parse(new File([], 'x.zip'))

    expect(result.format).toBe('comic')
    if (result.format !== 'comic') return
    expect(result.imagePages).toHaveLength(3)
    expect(result.imagePages[0]).toBe(b1)
    expect(result.imagePages[1]).toBe(b2)
    expect(result.imagePages[2]).toBe(b3)
    expect(result.pageRefs).toEqual([
      { kind: 'image', index: 0 },
      { kind: 'image', index: 1 },
      { kind: 'image', index: 2 },
    ])
    expect(result.coverBlob).toBe(testBlob)
  })

  it('throws on empty archive (no images extracted)', async () => {
    mockParse.mockResolvedValueOnce({
      title: 't',
      coverBlob: null,
      pages: [],
      pageNames: [],
      paths: [],
    })

    const parser = new ComicArchiveParser()
    await expect(parser.parse(new File([], 'empty.zip'))).rejects.toThrow('未找到任何图片')
  })
})

describe('ComicArchiveParser.parseStreaming via mock', () => {
  it('emits monotonically non-decreasing progress ending at 100', async () => {
    const blobs = Array.from({ length: 5 }, (_, i) => new Blob([`p${i}`], { type: 'image/jpeg' }))

    mockStream.mockImplementationOnce(async (_file, onPage) => {
      for (let i = 0; i < blobs.length; i++) {
        onPage(i, blobs[i])
      }
      return {
        title: 't',
        coverBlob: blobs[0],
        pageNames: ['0', '1', '2', '3', '4'],
        paths: ['0', '1', '2', '3', '4'],
        totalPages: 5,
      }
    })

    const progress: number[] = []
    const parser = new ComicArchiveParser()
    const result = await parser.parseStreaming(new File([], 'big.zip'), p => {
      progress.push(p)
    })

    expect(progress.length).toBeGreaterThan(0)
    expect(progress[progress.length - 1]).toBe(100)
    expect(progress[0]).toBeGreaterThan(0)
    for (let i = 1; i < progress.length; i++) {
      expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1])
    }
    for (let i = 0; i < progress.length - 1; i++) {
      expect(progress[i]).toBeGreaterThanOrEqual(0)
      expect(progress[i]).toBeLessThanOrEqual(95)
    }

    expect(result.format).toBe('comic')
    if (result.format !== 'comic') return
    expect(result.imagePages).toHaveLength(5)
  })

  it('uses linear page-ratio progress when archive reports total pages', async () => {
    const blobs = Array.from({ length: 5 }, (_, i) => new Blob([`p${i}`], { type: 'image/jpeg' }))

    mockStream.mockImplementationOnce(async (_file, onPage) => {
      for (let i = 0; i < blobs.length; i++) {
        await onPage(i, blobs[i], blobs.length)
      }
      return {
        title: 't',
        coverBlob: blobs[0],
        pageNames: ['0', '1', '2', '3', '4'],
        paths: ['0', '1', '2', '3', '4'],
        totalPages: 5,
      }
    })

    const progress: number[] = []
    const parser = new ComicArchiveParser()
    await parser.parseStreaming(new File([], 'big.zip'), p => progress.push(p))

    // 95 * (i+1)/5 → 19, 38, 57, 76, 95，结束补 100
    expect(progress).toEqual([19, 38, 57, 76, 95, 100])
  })
})

describe('ComicArchiveParser.parseStreaming pageSink 模式', () => {
  it('逐页交给 sink，返回 pagesStored 且不保留 imagePages', async () => {
    const blobs = Array.from({ length: 3 }, (_, i) => new Blob([`p${i}`], { type: 'image/jpeg' }))
    mockStream.mockImplementationOnce(async (_file, onPage) => {
      for (let i = 0; i < blobs.length; i++) {
        await onPage(i, blobs[i], blobs.length)
      }
      return {
        title: 't',
        coverBlob: blobs[0],
        pageNames: ['001.jpg', '002.jpg', '003.jpg'],
        paths: ['001.jpg', '002.jpg', '003.jpg'],
        totalPages: 3,
      }
    })

    const written: { index: number; blob: Blob }[] = []
    const parser = new ComicArchiveParser()
    const result = await parser.parseStreaming(new File([], 'big.zip'), () => {}, {
      pageSink: {
        write: (index, blob) => {
          written.push({ index, blob })
        },
      },
    })

    expect(result.format).toBe('comic')
    if (result.format !== 'comic') return
    expect(result.pagesStored).toBe(true)
    expect(result.imagePages).toEqual([])
    expect(result.coverBlob).toBe(blobs[0])
    expect(result.imagePageNames).toEqual(['001.jpg', '002.jpg', '003.jpg'])
    expect(written).toEqual(blobs.map((blob, index) => ({ index, blob })))
    expect(result.chapters).toBeUndefined()
  })

  it('目录识别出多章时输出 pageIndices 供落库重排', async () => {
    const paths = ['第1话/1.jpg', '第1话/2.jpg', '第2话/1.jpg', '第2话/2.jpg']
    const blobs = paths.map((_, i) => new Blob([`p${i}`], { type: 'image/jpeg' }))
    mockStream.mockImplementationOnce(async (_file, onPage) => {
      for (let i = 0; i < blobs.length; i++) {
        await onPage(i, blobs[i], blobs.length)
      }
      return {
        title: 't',
        coverBlob: blobs[0],
        pageNames: paths.map((p) => p.split('/').pop()!),
        paths,
        totalPages: blobs.length,
      }
    })

    const parser = new ComicArchiveParser()
    const result = await parser.parseStreaming(new File([], 'big.zip'), () => {}, {
      pageSink: { write: () => {} },
    })

    expect(result.format).toBe('comic')
    if (result.format !== 'comic') return
    expect(result.chapters?.map((c) => c.title)).toEqual(['第1话', '第2话'])
    expect(result.chapters?.map((c) => c.pageIndices)).toEqual([
      [0, 1],
      [2, 3],
    ])
    expect(result.chapters?.every((c) => c.imagePages.length === 0)).toBe(true)
  })
})
