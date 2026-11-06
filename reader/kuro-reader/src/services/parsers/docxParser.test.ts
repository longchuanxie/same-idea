import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

import { isDocxBlob, loadDocxChapters, DOCX_MIME } from '@/services/docxContent'
import { DocxParser, getParserForFile } from '@/services/parsers'
import type { ParsedTextBook } from '@/services/parsers/types'
import { guessBookMimeType, isSupportedBookFile } from '@/utils/fileType'

/**
 * DOCX 管线回归：以 test-fixtures/docx/ 的真实文件驱动 mammoth → HTML →
 * Markdown → 拆章的完整导入期管线与阅读期管线。夹具由
 * `node scripts/generate-test-fixtures.mjs` 确定性重建（生成时 mammoth 自检）。
 */
const FIXTURES = join(process.cwd(), 'test-fixtures')

const fileAt = (rel: string) =>
  new File([readFileSync(join(FIXTURES, rel))], rel.split('/').pop()!, { type: 'application/octet-stream' })

const docxParser = new DocxParser()
const parseDocx = (rel: string): Promise<ParsedTextBook> =>
  docxParser.parse(fileAt(rel)) as Promise<ParsedTextBook>

describe('DocxParser（DOCX 导入期解析）', () => {
  it('canParse：.docx 命中且大小写不敏感，其他扩展不命中', () => {
    expect(docxParser.canParse({ name: '报告.docx' })).toBe(true)
    expect(docxParser.canParse({ name: 'REPORT.DOCX' })).toBe(true)
    expect(docxParser.canParse({ name: 'book.epub' })).toBe(false)
    expect(docxParser.canParse({ name: 'archive.zip' })).toBe(false)
    expect(docxParser.canParse({ name: 'fake.docx.txt' })).toBe(false)
  })

  it('getParserForFile 分派：.docx → DocxParser 实例', () => {
    expect(getParserForFile({ name: '手记.docx' })).toBeInstanceOf(DocxParser)
  })

  it('basic.docx：Heading 1/2 拆章、原件归一 DOCX MIME、封面取首图', async () => {
    const parsed = await parseDocx('docx/basic.docx')
    expect(parsed.format).toBe('text')
    // 拆章走 splitMarkdownIntoChapters（#{1,2} 均为拆章点）：空章（h2 小节后无内容）
    // 不建章（saveChapter 对空 content return，与 MD 管线/FB2 空节跳过同语义）→ 2 章
    expect(parsed.chapters!.map((c) => c.title)).toEqual(['第一章 长夜', '第二章 微光'])
    expect(parsed.chapters![0].content).toContain('山风掠过林梢')
    expect(parsed.chapters![1].content).toContain('堤岸尽头的路灯')
    // 原件按 DOCX MIME 落库（阅读期 isDocxBlob 靠它判别，octet-stream 兜底另有包结构嗅探）
    expect(parsed.textFile.type).toBe(DOCX_MIME)
    // 封面 = 第一张内嵌图（PNG 头），无图兜底空 Blob 的分支由 empty 夹具覆盖
    expect(parsed.coverBlob.size).toBeGreaterThan(0)
    await expect(parsed.coverBlob.slice(0, 4).arrayBuffer()).resolves.toBeDefined()
    const head = new Uint8Array(await parsed.coverBlob.slice(0, 8).arrayBuffer())
    expect(Array.from(head.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47])
  })

  it('no-heading.docx：无标题文档回退 TXT 章节规则拆章', async () => {
    const parsed = await parseDocx('docx/no-heading.docx')
    // 正文行「第一章 长夜/第二章 微光」命中 isChapterTitle → 2 章，标题行剥离为章题
    expect(parsed.chapters!.map((c) => c.title)).toEqual(['第一章 长夜', '第二章 微光'])
    expect(parsed.chapters![1].content).toContain('堤岸尽头的路灯')
  })

  it('empty-body.docx：0 章抛错（防 0 字节封面默写入库）', async () => {
    await expect(parseDocx('docx/empty-body.docx')).rejects.toThrow('DOCX 内容为空')
  })

  it('corrupt-not-zip.docx：非 zip 冒充解析失败而非静默成功', async () => {
    await expect(parseDocx('docx/corrupt-not-zip.docx')).rejects.toThrow()
  })

  it('parseStreaming：进度单调不减且终值 100（伪单调钳制）', async () => {
    const pcts: number[] = []
    const parsed = (await docxParser.parseStreaming(fileAt('docx/basic.docx'), (pct) => pcts.push(pct))) as ParsedTextBook
    expect(parsed.chapters!.length).toBeGreaterThan(0)
    expect(pcts.length).toBeGreaterThan(0)
    for (let i = 1; i < pcts.length; i++) {
      expect(pcts[i]).toBeGreaterThanOrEqual(pcts[i - 1])
    }
    expect(pcts[pcts.length - 1]).toBe(100)
  })
})

describe('docxContent（阅读期判别与保真管线）', () => {
  it('isDocxBlob：MIME 命中；MIME 失真（octet-stream）走 zip 包结构嗅探', async () => {
    const bytes = readFileSync(join(FIXTURES, 'docx/basic.docx'))
    expect(await isDocxBlob(new Blob([bytes], { type: DOCX_MIME }))).toBe(true)
    // octet-stream：EPUB/CBZ 同为 PK 魔数，字节级不可判——按 word/document.xml 条目判
    expect(await isDocxBlob(new Blob([bytes], { type: 'application/octet-stream' }))).toBe(true)
  })

  it('isDocxBlob：EPUB（同为 PK zip）不误判', async () => {
    const epub = readFileSync(join(FIXTURES, 'epub/basic-ncx.epub'))
    expect(await isDocxBlob(new Blob([epub], { type: 'application/octet-stream' }))).toBe(false)
    // 无 type 场景（jsdom 克隆丢 type）：EPUB 包结构无 word/ 条目
    expect(await isDocxBlob(new Blob([epub]))).toBe(false)
  })

  it('loadDocxChapters：2 章带 markdownDocument，图片转 object URL 引用', async () => {
    const chapters = await loadDocxChapters(new Blob([readFileSync(join(FIXTURES, 'docx/basic.docx'))], { type: DOCX_MIME }))
    expect(chapters.map((c) => c.title)).toEqual(['第一章 长夜', '第二章 微光'])
    // 每章带结构文档（Markdown 分页管线消费面）
    for (const ch of chapters) {
      expect(ch.markdownDocument).toBeDefined()
      expect(ch.id).toMatch(/^ch\d+$/)
    }
    // 首章图片经自定义 convertImage 转 object URL（stub 形态 blob:mock-N）进入 Markdown
    expect(chapters[0].content).toContain('![](')
    expect(chapters[0].content).toMatch(/!\[\]\(blob:/)
    // 末章无图不误插
    expect(chapters[1].content).not.toContain('blob:')
  })

  it('loadDocxChapters：空书抛错', async () => {
    const blob = new Blob([readFileSync(join(FIXTURES, 'docx/empty-body.docx'))], { type: DOCX_MIME })
    await expect(loadDocxChapters(blob)).rejects.toThrow('DOCX 内容为空')
  })
})

describe('fileType DOCX 接线', () => {
  it('isSupportedBookFile 与 guessBookMimeType 覆盖 .docx', () => {
    expect(isSupportedBookFile('论文.docx')).toBe(true)
    expect(guessBookMimeType('论文.docx')).toBe(DOCX_MIME)
  })
})
