import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { GlobalWorkerOptions } from 'pdfjs-dist'
import { describe, it, expect, beforeAll, vi } from 'vitest'

import { loadEpubChapters } from '@/services/epubContent'
import { isFb2Blob, loadFB2Chapters } from '@/services/fb2Content'
import { getParserForFile } from '@/services/parsers'
import { ComicArchiveParser } from '@/services/parsers/comicArchiveParser'
import { EpubParser } from '@/services/parsers/epubParser'
import { Fb2Parser } from '@/services/parsers/fb2Parser'
import { isImageOnlyPdf, loadPdfDocument, PdfParser } from '@/services/parsers/pdfParser'
import { TextParser } from '@/services/parsers/textParser'
import type { ParsedComicBook, ParsedTextBook } from '@/services/parsers/types'
import { deriveMergedBookTitle, extractArchiveChapterInfo } from '@/utils/comicChapterSplit'

const comicParser = new ComicArchiveParser()
/** 解析漫画压缩包（显式收窄为 ParsedComicBook） */
const parseComic = (rel: string): Promise<ParsedComicBook> =>
  comicParser.parse(fileAt(rel)) as Promise<ParsedComicBook>

const textParser = new TextParser()
/** 解析文本/Markdown（显式收窄为 ParsedTextBook） */
const parseText = (rel: string): Promise<ParsedTextBook> =>
  textParser.parse(fileAt(rel)) as Promise<ParsedTextBook>

const epubParser = new EpubParser()

/**
 * 边界矩阵回归测试：直接以 test-fixtures/ 中的真实文件驱动真实解析管线。
 * 夹具由 `node scripts/generate-test-fixtures.mjs` 确定性重建（含 GBK 自检）。
 */
const FIXTURES = join(process.cwd(), 'test-fixtures')

// jsdom 无 2D 画布：占位封面绘制（文本/EPUB 解析器）在此打桩
beforeAll(() => {
  // pdfjs 6 依赖 Map.prototype.getOrInsertComputed（V8 提案 API），Node 24 未实现，
  // 算子列表与逐页渲染都会抛错——测试环境补齐（浏览器/WebView 侧由 pdfjs 自身要求，无需垫片）
  const mapProto = Map.prototype as unknown as {
    getOrInsertComputed?: (key: unknown, factory: (key: unknown) => unknown) => unknown;
  };
  if (typeof mapProto.getOrInsertComputed !== 'function') {
    Object.defineProperty(Map.prototype, 'getOrInsertComputed', {
      configurable: true,
      writable: true,
      value: function (this: Map<unknown, unknown>, key: unknown, factory: (key: unknown) => unknown) {
        if (this.has(key)) return this.get(key);
        const created = factory(key);
        this.set(key, created);
        return created;
      },
    });
  }

  const gradientStub = { addColorStop: vi.fn() };
  const ctxStub = new Proxy({}, {
    get: (_target, prop: string) => {
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return () => gradientStub;
      }
      if (prop === 'measureText') return () => ({ width: 10 });
      // pdfjs 渲染要读当前变换矩阵并就地求逆（CanvasGraphics），缺了直接抛错
      if (prop === 'getTransform') {
        return () => ({
          a: 1, b: 0, c: 0, d: 1, e: 0, f: 0,
          invertSelf() { return this; },
          multiplySelf() { return this; },
          translateSelf() { return this; },
          scaleSelf() { return this; },
        });
      }
      return () => undefined;
    },
  });
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ctxStub) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.toBlob = vi.fn(
    (callback: BlobCallback) => callback(new Blob(['cover'], { type: 'image/png' }))
  ) as unknown as typeof HTMLCanvasElement.prototype.toBlob;

  // vitest 下 `?url` worker 路径解析错误：覆盖为绝对 file:// 地址供 fake worker 加载
  GlobalWorkerOptions.workerSrc = pathToFileURL(
    join(process.cwd(), 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs')
  ).href;
});

const fileAt = (rel: string) =>
  new File([readFileSync(join(FIXTURES, rel))], rel.split('/').pop()!, { type: 'application/octet-stream' })

describe('漫画压缩包边界', () => {

  it('基础 CBZ：3 页按名排序', async () => {
    const parsed = await parseComic('comics/comic-basic-3pages.cbz')
    expect(parsed.format).toBe('comic')
    expect(parsed.imagePageNames).toEqual(['001.jpg', '002.jpg', '003.jpg'])
  })

  it('自然排序：page-2 排在 page-10 之前', async () => {
    const parsed = await parseComic('comics/comic-natural-sort.cbz')
    expect(parsed.imagePageNames).toEqual([
      'page-1.jpg', 'page-2.jpg', 'page-10.jpg', 'page-11.jpg',
    ])
  })

  it('嵌套目录：递归收集 3 页', async () => {
    const parsed = await parseComic('comics/comic-nested-folders.cbz')
    expect(parsed.imagePages).toHaveLength(3)
  })

  it('中文文件名（UTF-8 标志位）', async () => {
    const parsed = await parseComic('comics/comic-chinese-names.cbz')
    expect(parsed.imagePages).toHaveLength(2)
  })

  it('混入非图片文件：被忽略', async () => {
    const parsed = await parseComic('comics/comic-mixed-nonimage.cbz')
    expect(parsed.imagePages).toHaveLength(1)
  })

  it('单页漫画', async () => {
    const parsed = await parseComic('comics/comic-single-page.cbz')
    expect(parsed.imagePages).toHaveLength(1)
  })

  it('章节识别：目录模式（第N话）→ 2 章', async () => {
    const parsed = await parseComic('comics/comic-chapter-folders.cbz')
    expect(parsed.chapters).toBeDefined()
    expect(parsed.chapters!.map((c) => c.title)).toEqual(['第01话', '第02话'])
    expect(parsed.chapters![0].imagePages).toHaveLength(2)
    // 扁平数组保持不变（兼容旧消费方）
    expect(parsed.imagePages).toHaveLength(4)
  })

  it('章节识别：零售内页文件夹过度细分 → 上退一级目录', async () => {
    const parsed = await parseComic('comics/comic-chapter-nested.cbz')
    expect(parsed.chapters!.map((c) => c.title)).toEqual(['Ch.001', 'Ch.002'])
    expect(parsed.chapters![0].imagePages).toHaveLength(2)
  })

  it('章节识别：文件名序列（前缀+首数字段）→ 2 章', async () => {
    const parsed = await parseComic('comics/comic-chapter-filename.cbz')
    expect(parsed.chapters!.map((c) => c.title)).toEqual(['第 1 话', '第 2 话'])
  })

  it('章节识别：条漫极端竖长图 → 一图一话 3 章', async () => {
    const parsed = await parseComic('comics/comic-webtoon-tall.cbz')
    expect(parsed.chapters).toBeDefined()
    expect(parsed.chapters!.length).toBe(3)
    expect(parsed.chapters![0].imagePages).toHaveLength(1)
  })

  it('无章节信号：基础 CBZ 保持单章（chapters undefined）', async () => {
    const parsed = await parseComic('comics/comic-basic-3pages.cbz')
    expect(parsed.chapters).toBeUndefined()
  })

  it.each(['comics/comic-empty.zip', 'comics/comic-no-images.zip'])(
    '空包/无图片包：%s 应报错而非静默成功',
    async (rel) => {
      await expect(parseComic(rel)).rejects.toThrow(/未找到任何图片/)
    }
  )
})

describe('多文件合并导入（multi-archive/）', () => {
  const MERGE_FILES = ['multi-archive/夜航 第01话.cbz', 'multi-archive/夜航 第02话.cbz', 'multi-archive/夜航 第03话.cbz'];

  it('全部文件名命中章节模式，书名推导为公共前缀', () => {
    const infos = MERGE_FILES.map((rel) => extractArchiveChapterInfo(rel.split('/').pop()!));
    expect(infos.every((i) => i !== null)).toBe(true)
    expect(infos.map((i) => i!.number)).toEqual([1, 2, 3])
    expect(deriveMergedBookTitle(MERGE_FILES.map((r) => r.split('/').pop()!), '我的文件夹')).toBe('夜航')
  })

  it('各档案解析出页面且（无内部结构）保持单章 → 合并为 3 章 6 页', async () => {
    const parsedList = await Promise.all(MERGE_FILES.map((rel) => parseComic(rel)))
    // 各文件无目录结构 → 单章（chapters undefined）
    expect(parsedList.every((p) => p.chapters === undefined)).toBe(true)
    expect(parsedList.map((p) => p.imagePages.length)).toEqual([2, 3, 1])
  })
})

describe('TXT 编码与结构边界', () => {

  it('UTF-8 无 BOM：首章前内容归「前言」，共 4 章', async () => {
    const parsed = await parseText('text/utf8-nobom.txt')
    expect(parsed.chapters?.map((c) => c.title)).toEqual([
      '前言', '第一章 开端', '第二章 发展', '第一百二十章 大结局',
    ])
  })

  it('UTF-8 带 BOM：BOM 被剥离，不影响标题', async () => {
    const parsed = await parseText('text/utf8-bom.txt')
    expect(parsed.chapters?.map((c) => c.title)).toContain('第一章 开端')
    expect(parsed.chapters?.[0].title.startsWith('\ufeff')).toBe(false)
  })

  it('GBK：回退解码成功且中文完整', async () => {
    const parsed = await parseText('text/gbk.txt')
    expect(parsed.textEncoding).toBe('gbk')
    expect(parsed.chapters?.map((c) => c.title)).toEqual([
      '第一章', '第二章', '第一百二十章',
    ])
    expect(parsed.chapters?.[0].content).toContain('这是内容。')
  })

  it('UTF-16LE：已知限制——乱码但不崩溃（行为锁）', async () => {
    const parsed = await parseText('text/utf16le-known-limitation.txt')
    expect(typeof parsed.textEncoding).toBe('string')
    expect(parsed.chapters).toBeDefined()
  })

  it('空文件与纯空白：0 章', async () => {
    const empty = await parseText('text/empty.txt')
    expect(empty.chapters).toHaveLength(0)
    const blank = await parseText('text/whitespace-only.txt')
    expect(blank.chapters).toHaveLength(0)
  })

  it('无章节标记：整篇归为「正文」单章', async () => {
    const parsed = await parseText('text/no-chapters.txt')
    expect(parsed.chapters).toHaveLength(1)
    expect(parsed.chapters?.[0].title).toBe('正文')
  })

  it('章节标记位于开头：前言被过滤，单章', async () => {
    const parsed = await parseText('text/chapter-at-start.txt')
    expect(parsed.chapters).toHaveLength(1)
    expect(parsed.chapters?.[0].title).toBe('第一章 从头开始')
  })

  it('大数字章节号：第12章/第100章', async () => {
    const parsed = await parseText('text/large-chapter-numbers.txt')
    expect(parsed.chapters?.map((c) => c.title)).toEqual(['第12章 十二', '第100章 一百'])
  })

  it('前导空白的伪标题：视为内容行，单章', async () => {
    const parsed = await parseText('text/indented-title-not-chapter.txt')
    expect(parsed.chapters).toHaveLength(1)
  })

  it('CRLF 行尾：标题不含残留 \\r', async () => {
    const parsed = await parseText('text/crlf.txt')
    expect(parsed.chapters?.map((c) => c.title)).toEqual(['第一章 CRLF', '第二章 CRLF'])
  })

  it('超长单段（约 220KB）：不崩溃、内容完整且按兜底阈值切块', async () => {
    const parsed = await parseText('text/long-paragraph.txt')
    // 超过 10 万字符的无标题整本触发兜底切分：巨型单章会让分页测量/整章 DOM 失去可用性
    expect(parsed.chapters?.length).toBeGreaterThan(1)
    expect(parsed.chapters?.[0].title).toBe('正文（一）')
    const total = parsed.chapters?.reduce((sum, c) => sum + c.content.length, 0) ?? 0
    expect(total).toBeGreaterThan(200_000)
    for (const chapter of parsed.chapters ?? []) {
      // 无换行的单段走字符硬切，每块收在目标大小（3 万字符）附近
      expect(chapter.content.length).toBeLessThanOrEqual(30_000)
    }
  })
})

describe('Markdown 边界', () => {

  it('无标题：回退为单章正文', async () => {
    const parsed = await parseText('markdown/md-no-headings.md')
    expect(parsed.chapters).toHaveLength(1)
  })

  it('h1+h2：3 章且生成 markdownDocument', async () => {
    const parsed = await parseText('markdown/md-h1-h2.md')
    expect(parsed.chapters?.map((c) => c.title)).toEqual(['卷一', '第一章', '第二章'])
    for (const ch of parsed.chapters ?? []) {
      expect(ch.content.length).toBeGreaterThan(0)
    }
  })

  it('代码围栏内 # 行：已知限制——仍会被拆分为标题（行为锁）', async () => {
    const parsed = await parseText('markdown/md-code-fence-known-limitation.md')
    // 当前实现不感知围栏：'# 这不是标题' 会成为章节标题
    expect(parsed.chapters?.some((c) => c.title.includes('这不是标题'))).toBe(true)
  })
})

describe('EPUB 边界', () => {

  it('导入：标准 NCX 包解析出 2 章', async () => {
    const parsed = (await epubParser.parse(fileAt('epub/basic-ncx.epub'))) as ParsedTextBook
    expect(parsed.format).toBe('text')
    expect(parsed.chapters).toHaveLength(2)
  })

  it('导入：缺 container.xml 报错而非挂起', async () => {
    await expect(epubParser.parse(fileAt('epub/missing-container.epub'))).rejects.toThrow()
  })

  it('阅读：NCX 目录标题 + Markdown 保真内容', async () => {
    const chapters = await loadEpubChapters(fileAt('epub/basic-ncx.epub'))
    expect(chapters.map((c) => c.title)).toEqual(['第一章 目录', '第二章 目录'])
    expect(chapters[0].content).toContain('# 第一章 标题')
    expect(chapters[0].markdownDocument).toBeDefined()
  })

  it('阅读：EPUB3 仅 nav 无 NCX——nav 目录回退生效', async () => {
    const chapters = await loadEpubChapters(fileAt('epub/nav-only.epub'))
    expect(chapters.map((c) => c.title)).toEqual(['第一章 目录', '第二章 目录'])
  })

  it('阅读：空白章节被跳过', async () => {
    const chapters = await loadEpubChapters(fileAt('epub/empty-second-chapter.epub'))
    expect(chapters).toHaveLength(1)
  })

  it('阅读：缺 container 回退占位章节而非抛错', async () => {
    const chapters = await loadEpubChapters(fileAt('epub/missing-container.epub'))
    expect(chapters).toHaveLength(1)
    expect(chapters[0].content).toContain('无法解析 EPUB 包结构')
  })

  it('声明漫画：按 spine 顺序抽图片页（img + 内联 SVG image），并按目录识别章节', async () => {
    const parsed = await epubParser.parse(fileAt('epub/image-comic.epub'), undefined, { declaredType: 'comic' })
    expect(parsed.format).toBe('comic')
    if (parsed.format !== 'comic') throw new Error('期望走漫画分支')
    expect(parsed.title).toBe('漫画 EPUB 测试')
    expect(parsed.imagePages).toHaveLength(3)
    expect(parsed.imagePageNames).toEqual(['001.png', '002.png', '003.png'])
    expect(parsed.coverBlob.size).toBeGreaterThan(0)
    expect(parsed.pageRefs).toEqual([
      { kind: 'image', index: 0 },
      { kind: 'image', index: 1 },
      { kind: 'image', index: 2 },
    ])
    expect(parsed.chapters).toHaveLength(2)
    expect(parsed.chapters?.map((c) => c.imagePageNames)).toEqual([
      ['001.png', '002.png'],
      ['003.png'],
    ])
  })

  it('声明漫画但 EPUB 无图片页：抛清晰错误；默认仍按文本解析', async () => {
    await expect(
      epubParser.parse(fileAt('epub/basic-ncx.epub'), undefined, { declaredType: 'comic' })
    ).rejects.toThrow('未找到可作漫画页的图片')
    const auto = await epubParser.parse(fileAt('epub/basic-ncx.epub'), undefined, { declaredType: 'auto' })
    expect(auto.format).toBe('text')
  })
})

describe('PDF 边界', () => {
  it('极简 1 页 PDF：numPages = 1', async () => {
    const doc = await loadPdfDocument(readFileSync(join(FIXTURES, 'pdf/minimal-1page.pdf')))
    expect(doc.numPages).toBe(1)
  })

  it('极简 3 页 PDF：numPages = 3', async () => {
    const doc = await loadPdfDocument(readFileSync(join(FIXTURES, 'pdf/minimal-3pages.pdf')))
    expect(doc.numPages).toBe(3)
  })

  it('截断损坏 PDF：解析失败而非挂起', async () => {
    await expect(loadPdfDocument(readFileSync(join(FIXTURES, 'pdf/truncated-corrupt.pdf')))).rejects.toThrow()
  })

  it('图片型判定：无文字层且含图片 → true（按漫画导入）', async () => {
    const doc = await loadPdfDocument(readFileSync(join(FIXTURES, 'pdf/image-only-2pages.pdf')))
    // 夹具自证：确实没有任何文本项（避免判定被空内容流蒙混）
    const content = await (await doc.getPage(1)).getTextContent()
    expect(content.items).toHaveLength(0)
    expect(await isImageOnlyPdf(doc)).toBe(true)
  })

  it('图片型判定：任一页有文字层 → false（仍按 PDF 导入）', async () => {
    const doc = await loadPdfDocument(readFileSync(join(FIXTURES, 'pdf/text-1page.pdf')))
    // 夹具自证：文字层真的能提出字符
    const content = await (await doc.getPage(1)).getTextContent()
    expect(content.items.map((item) => ('str' in item ? item.str : '')).join('')).toContain('Hello')
    expect(await isImageOnlyPdf(doc)).toBe(false)
  })

  it.each(['pdf/minimal-1page.pdf', 'pdf/vector-only-1page.pdf'])(
    '图片型判定：无文字也无图片（%s）→ false',
    async (rel) => {
      const doc = await loadPdfDocument(readFileSync(join(FIXTURES, rel)))
      expect(await isImageOnlyPdf(doc)).toBe(false)
    }
  )

  it('导入：图片型 PDF 产出 comic（不带 pdfFile），文字型 PDF 仍为 pdf', async () => {
    const parser = new PdfParser()
    const imageOnly = await parser.parse(fileAt('pdf/image-only-2pages.pdf'))
    expect(imageOnly.format).toBe('comic')
    if (imageOnly.format !== 'comic') throw new Error('期望走漫画分支')
    expect('pdfFile' in imageOnly).toBe(false)
    expect(imageOnly.imagePages).toHaveLength(2)
    expect(imageOnly.pageRefs).toEqual([
      { kind: 'image', index: 0 },
      { kind: 'image', index: 1 },
    ])

    const withText = await parser.parse(fileAt('pdf/text-1page.pdf'))
    expect(withText.format).toBe('pdf')
    if (withText.format !== 'pdf') throw new Error('期望走 PDF 分支')
    expect(withText.imagePages).toHaveLength(1)
  })

  it('用户声明优先于内容探测：图片型声明文本仍走 pdf，文字型声明漫画走 comic', async () => {
    const parser = new PdfParser()

    const forcedText = await parser.parse(fileAt('pdf/image-only-2pages.pdf'), undefined, { declaredType: 'text' })
    expect(forcedText.format).toBe('pdf')
    if (forcedText.format !== 'pdf') throw new Error('期望走 PDF 分支')
    expect(forcedText.imagePages).toHaveLength(2)

    const forcedComic = await parser.parse(fileAt('pdf/text-1page.pdf'), undefined, { declaredType: 'comic' })
    expect(forcedComic.format).toBe('comic')
    if (forcedComic.format !== 'comic') throw new Error('期望走漫画分支')
    expect(forcedComic.imagePages).toHaveLength(1)
    expect('pdfFile' in forcedComic).toBe(false)

    const auto = await parser.parse(fileAt('pdf/image-only-2pages.pdf'), undefined, { declaredType: 'auto' })
    expect(auto.format).toBe('comic')
  })
})

describe('FB2/FBZ 边界', () => {
  const fb2Parser = new Fb2Parser()

  it('分派：.fb2/.fbz 命中 Fb2Parser 且不落 TextParser 兜底', () => {
    expect(fb2Parser.canParse({ name: '书.fb2' })).toBe(true)
    expect(fb2Parser.canParse({ name: '书.FBZ' })).toBe(true)
    expect(fb2Parser.canParse({ name: '书.epub' })).toBe(false)
    expect(getParserForFile({ name: '书.fb2' })).toBeInstanceOf(Fb2Parser)
    expect(getParserForFile({ name: '书.fbz' })).toBeInstanceOf(Fb2Parser)
    expect(getParserForFile({ name: '书.fb2' })).not.toBeInstanceOf(TextParser)
  })

  it('判别：MIME 命中、无 MIME 嗅探 <FictionBook 根元素、他类不误判', async () => {
    const bytes = readFileSync(join(FIXTURES, 'fb2/basic.fb2'))
    expect(await isFb2Blob(new Blob([bytes], { type: 'application/x-fictionbook+xml' }))).toBe(true)
    // 无 MIME（jsdom 克隆丢 type / 安卓 octet-stream 形态）：嗅探兜底
    expect(await isFb2Blob(new Blob([bytes]))).toBe(true)
    expect(await isFb2Blob(new Blob([bytes], { type: 'application/octet-stream' }))).toBe(true)
    expect(await isFb2Blob(new Blob(['第一章\n这是普通 TXT。'.repeat(20)], { type: 'text/plain' }))).toBe(false)
    expect(await isFb2Blob(new Blob([new Uint8Array([1, 2, 3])]))).toBe(false)
  })

  it('判别链回归：DEFLATE fbz 靠 FBZ_MIME 短路判真（嗅探对压缩流不可达，STORE 头部裸露是巧合命中）', async () => {
    // DEFLATE 形态（Calibre/FBReader 等真实工具普遍如此）：内层 XML 已压缩，
    // 首 8KB 嗅探不得到 <FictionBook——夹具自证 sniff 第三保险对 fbz 不成立
    const deflateBytes = readFileSync(join(FIXTURES, 'fbz/deflate.fbz'))
    expect(deflateBytes.slice(0, 8192).toString('latin1')).not.toContain('<FictionBook')
    // 导入期 Fb2Parser 与云端 guessBookMimeType 对 .fbz 落库的正是 FBZ_MIME：
    // 判别链（textContent isFb2Blob）必须靠它短路，否则 DEFLATE fbz 掉进 TXT 分支全书乱码
    expect(await isFb2Blob(new Blob([deflateBytes], { type: 'application/x-zip-compressed-fb2' }))).toBe(true)
    // STORE 形态同走 FBZ_MIME 短路
    const storeBytes = readFileSync(join(FIXTURES, 'fbz/basic.fbz'))
    expect(await isFb2Blob(new Blob([storeBytes], { type: 'application/x-zip-compressed-fb2' }))).toBe(true)
    // 已知边界（不算 bug）：MIME 缺失的 DEFLATE fbz 无第三保险可依——判 false；
    // 这正是 MIME 短路必须存在的原因，防后人误把嗅探当可靠的 fbz 探测器
    expect(await isFb2Blob(new Blob([deflateBytes]))).toBe(false)
  })

  it('判别：FBZ MIME 命中后 loadFB2Chapters 正确解包 DEFLATE 形态', async () => {
    const chapters = await loadFB2Chapters(
      new Blob([readFileSync(join(FIXTURES, 'fbz/deflate.fbz'))], { type: 'application/x-zip-compressed-fb2' }))
    expect(chapters.map((c) => c.title)).toEqual(['第一章 长夜', '第二章 微光'])
    expect(chapters[0]?.content).toContain('山风掠过林梢')
  })

  it('导入：标准 FB2 解析出 2 章（标题取节 title）+ 元数据/封面/原件 MIME 齐备', async () => {
    const parsed = (await fb2Parser.parse(fileAt('fb2/basic.fb2'))) as ParsedTextBook
    expect(parsed.format).toBe('text')
    expect(parsed.title).toBe('FB2 夹具书')
    expect(parsed.author).toBe('夹具 作者')
    expect(parsed.textFile.type).toBe('application/x-fictionbook+xml')
    expect(parsed.chapters?.map((c) => c.title)).toEqual(['第一章 长夜', '第二章 微光'])
    expect(parsed.chapters?.[0]?.content).toContain('山风掠过林梢')
    // coverpage <binary> → 封面 PNG（非 0 字节默写）
    expect(parsed.coverBlob.size).toBeGreaterThan(0)
    expect(parsed.coverBlob.type).toBe('image/png')
  })

  it('导入：.fbz zip 壳自动解包取内含 .fb2，原件按 fbz MIME 落库', async () => {
    const parsed = (await fb2Parser.parse(fileAt('fbz/basic.fbz'))) as ParsedTextBook
    expect(parsed.format).toBe('text')
    expect(parsed.title).toBe('FB2 夹具书')
    expect(parsed.chapters?.map((c) => c.title)).toEqual(['第一章 长夜', '第二章 微光'])
    expect(parsed.textFile.type).toBe('application/x-zip-compressed-fb2')
  })

  it('导入：非 XML 冒充与空 body 均**报错**而非静默入库', async () => {
    await expect(fb2Parser.parse(fileAt('fb2/corrupt-not-xml.fb2'))).rejects.toThrow()
    await expect(fb2Parser.parse(fileAt('fb2/empty-body.fb2'))).rejects.toThrow(/FB2 内容为空/)
  })

  it('阅读：保真管线产出 Markdown 章节（标题/正文/插图 objectURL 化/结构文档）', async () => {
    // 无 MIME 的裸 Blob：loadFB2Chapters 按字节流判定，不依赖 type
    const chapters = await loadFB2Chapters(new Blob([readFileSync(join(FIXTURES, 'fb2/basic.fb2'))]))
    expect(chapters.map((c) => c.title)).toEqual(['第一章 长夜', '第二章 微光'])
    expect(chapters[0]?.content).toContain('# 第一章 长夜')
    expect(chapters[0]?.content).toContain('山风掠过林梢')
    // <binary> data URI 已 objectURL 化进 markdown（不在正文字符串里驻留大段 base64）
    expect(chapters[0]?.content).toMatch(/!\[插图一\]\(blob:/)
    expect(chapters[0]?.content).not.toContain('data:image')
    expect(chapters[0]?.markdownDocument?.blocks.length).toBeGreaterThan(0)
    expect(chapters[1]?.content).toContain('# 第二章 微光')
    expect(chapters[1]?.content).toContain('堤岸尽头的路灯下')
  })

  it('阅读：.fbz 解包后同样产出章节（zip 字节流分流）', async () => {
    const chapters = await loadFB2Chapters(new Blob([readFileSync(join(FIXTURES, 'fbz/basic.fbz'))]))
    expect(chapters.map((c) => c.title)).toEqual(['第一章 长夜', '第二章 微光'])
    expect(chapters[0]?.content).toContain('山风掠过林梢')
  })
})
