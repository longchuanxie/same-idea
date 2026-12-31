import { describe, expect, it } from 'vitest'

import type { MarkdownBlock, MarkdownSpan } from '@/utils/markdownDocument'

import {
  MIN_TAIL_BALANCE_CHARS,
  paginateMarkdownBlocks,
} from './markdownBlockPagination'

/** 测量模拟器：每行 20 字、行高 25px、块上下 margin 共 16px、首页标题 50px，
 *  页高 250px（10 行/页、200 字/页）——足够把各切分路径走成确定性的整数算术 */
const CHARS_PER_LINE = 20
const LINE_PX = 25
const BLOCK_MARGIN_PX = 16
const TITLE_PX = 50
const PAGE_HEIGHT = LINE_PX * 10

interface Chapter {
  text: string
  blocks: MarkdownBlock[]
}

const makeChapter = (paragraphLengths: number[], gap = '\n\n'): Chapter => {
  const paragraphs = paragraphLengths.map((len) => '字'.repeat(len))
  const text = paragraphs.join(gap)
  const blocks: MarkdownBlock[] = []
  let cursor = 0
  for (const paragraph of paragraphs) {
    blocks.push({ type: 'paragraph', start: cursor, end: cursor + paragraph.length })
    cursor += paragraph.length + gap.length
  }
  return { text, blocks }
}

const paginate = (chapter: Chapter, options?: {
  titleHeight?: number
  spans?: MarkdownSpan[]
  imageHeights?: number[]
}) => {
  const { text, blocks } = chapter
  const titleHeight = options?.titleHeight ?? 0
  const imageSpans = (options?.spans ?? []).filter((span) => span.type === 'image')
  const heights = options?.imageHeights ?? imageSpans.map(() => 0)
  const images = imageSpans.map((span, index) => ({
    start: span.start,
    end: span.end,
    height: heights[index] ?? 0,
  }))

  /** 区间内可渲染文本字数：图片 span 的占位字渲染侧不显示（换成 <img>），这里同样剔除 */
  const textChars = (start: number, end: number) => {
    const imageChars = images
      .filter((image) => image.start < end && image.end > start)
      .reduce((sum, image) => sum + (Math.min(image.end, end) - Math.max(image.start, start)), 0)
    return Math.max(0, end - start - imageChars)
  }

  /** 区间高度：文本行 + 起点落在区间内的图片高度（与 TextReader 测量同构，前缀高度单调） */
  const rangeHeight = (start: number, end: number, includeTitle: boolean) => (
    Math.max(1, Math.ceil(textChars(start, end) / CHARS_PER_LINE)) * LINE_PX
    + images
      .filter((image) => image.start >= start && image.start < end)
      .reduce((sum, image) => sum + image.height, 0)
    + (includeTitle ? titleHeight : 0)
  )

  return paginateMarkdownBlocks({
    text,
    blocks,
    spans: options?.spans ?? [],
    pageHeight: PAGE_HEIGHT,
    titleHeight,
    pageLengthUpperBound: 10 * CHARS_PER_LINE * 2,
    endOffset: text.length,
    imageHeights: heights,
    measureBlockHeight: (index) => rangeHeight(blocks[index].start, blocks[index].end, false) + BLOCK_MARGIN_PX,
    measureSplitHeight: (prefix, includeChapterTitle, _context, prefixEndOffset) => (
      rangeHeight(prefixEndOffset - prefix.length, prefixEndOffset, includeChapterTitle)
    ),
  })
}

/** 断点不得落在图片内部（图片整张归某一页）——含图分页的承重不变量 */
const expectNoImageSplit = (pages: string[], imageSpans: MarkdownSpan[]) => {
  let offset = 0
  pages.forEach((page) => {
    imageSpans.forEach((span) => {
      expect(offset > span.start && offset < span.end).toBe(false)
    })
    offset += page.length
  })
}

describe('paginateMarkdownBlocks', () => {
  it('页面切片完整平铺原文（含段间空白），无整页空白', () => {
    // 两段各 500 字（各 25 行，均高过整页）——超高段落链曾把段间 \n\n 切成整页空白
    const chapter = makeChapter([500, 500])
    const pages = paginate(chapter)

    expect(pages.filter((page) => !page.trim())).toHaveLength(0)
    expect(pages.join('')).toBe(chapter.text)
  })

  it('连续超高段落：每段按容量续排，间隙随下一页携带', () => {
    const chapter = makeChapter([500, 500])
    const pages = paginate(chapter)

    // 每段 500 字 → 200/200/100 三页；段间 \n\n 并入下一段首页（202 字）
    expect(pages.map((page) => page.length)).toEqual([200, 200, 100, 202, 200, 100])
  })

  it('超高块尾残余过短时与上一片对半均衡，不出两三行的孤尾页', () => {
    // 210 字 = 200 + 10 字孤尾；均衡后两页各承载约半（150/60 字上下）
    const chapter = makeChapter([210])
    const pages = paginate(chapter)

    expect(pages).toHaveLength(2)
    expect(pages.join('')).toBe(chapter.text)
    expect(Math.min(...pages.map((page) => page.trim().length))).toBeGreaterThan(30)
  })

  it('块尾残余足够长时不做均衡，保持贪心切分', () => {
    // 300 字 → 200 + 100，尾片达到均衡阈值，维持原样
    const chapter = makeChapter([300])
    const pages = paginate(chapter)

    expect(pages.map((page) => page.length)).toEqual([200, MIN_TAIL_BALANCE_CHARS])
  })

  it('可拆块放不下当前页剩余空间时先用前段填满，残余留新页续排', () => {
    // A 100 字（141px）+ B 180 字（241px）：B 前缀填满 A 页剩余 109px（80 字），残余 100 字开新页
    const chapter = makeChapter([100, 180])
    const pages = paginate(chapter)

    expect(pages.map((page) => page.length)).toEqual([182, 100])
    expect(pages.join('')).toBe(chapter.text)
  })

  it('首页标题占高：切分把标题计入首页容量', () => {
    // 180 字带 50px 标题：首页容量剩 8 行（160 字），均衡后两页 [150, 30]
    const chapter = makeChapter([180])
    const pages = paginate(chapter, { titleHeight: TITLE_PX })

    expect(pages).toHaveLength(2)
    expect(pages.join('')).toBe(chapter.text)
    expect(pages[0].length).toBe(150)
    expect(pages[1].length).toBe(30)
  })

  it('内容不足一页时整章一页', () => {
    const chapter = makeChapter([100])
    const pages = paginate(chapter)

    expect(pages).toEqual([chapter.text])
  })
})

describe('paginateMarkdownBlocks · 含图块', () => {
  it('含图块可拆：文字填满当前页，图片整张留到下一页', () => {
    // B 块 180 字，图片占其中 20 字（高 100px）：前缀最多填到图片起点（60 字），
    // 再往后就要带上整张图（75+100 > 剩余 109px）——断点落在图片起点，不切图
    const chapter = makeChapter([100, 180])
    const blockStart = chapter.blocks[1].start
    const imageSpan: MarkdownSpan = { type: 'image', start: blockStart + 60, end: blockStart + 80 }
    const pages = paginate(chapter, { spans: [imageSpan], imageHeights: [100] })

    expect(pages.map((page) => page.length)).toEqual([162, 120])
    expect(pages.join('')).toBe(chapter.text)
    expectNoImageSplit(pages, [imageSpan])
  })

  it('含图超高块按容量拆分：图片整张不切，页底文字不被裁', () => {
    // 单段 260 字 + 中途一张 150px 的图：整块 466px 远超一页，旧实现整块硬塞、
    // 页底文字永久被裁。现在按容量拆：图前 150 字（图起点即容量边界）→
    // 图 + 后随文字 100 字（250px 满页）→ 尾 10 字
    const chapter = makeChapter([260])
    const imageSpan: MarkdownSpan = { type: 'image', start: 150, end: 170 }
    const pages = paginate(chapter, { spans: [imageSpan], imageHeights: [150] })

    expect(pages.map((page) => page.length)).toEqual([150, 100, 10])
    expect(pages.join('')).toBe(chapter.text)
    expectNoImageSplit(pages, [imageSpan])
  })

  it('图片自身高过整页：独占一页，不与前后文字同页', () => {
    // 图 300px > 页高 250px：这一页只放图（渲染侧按溢出收缩图片高度），
    // 前后文字分居两页，谁也不叠在溢出的页上
    const chapter = makeChapter([100, 180])
    const blockStart = chapter.blocks[1].start
    const imageSpan: MarkdownSpan = { type: 'image', start: blockStart + 60, end: blockStart + 80 }
    const pages = paginate(chapter, { spans: [imageSpan], imageHeights: [300] })

    expectNoImageSplit(pages, [imageSpan])
    expect(pages.join('')).toBe(chapter.text)
    // 图片所在页的切片正好覆盖整张图，不含前后文字
    const imagePage = pages.find((page, index) => {
      const start = pages.slice(0, index).reduce((sum, item) => sum + item.length, 0)
      return start <= imageSpan.start && start + page.length >= imageSpan.end
    })
    expect(imagePage?.length).toBe(imageSpan.end - imageSpan.start)
  })

  it('断点紧贴图片起点时不切出碎页：图片并入本页', () => {
    // 图前只有 10 字：容量边界落在图内，回退到图起点会留下一页 10 字碎页，
    // 改为把整张图并进本页（溢出由渲染侧图片高度收缩兜底）
    const chapter = makeChapter([260])
    const imageSpan: MarkdownSpan = { type: 'image', start: 10, end: 30 }
    const pages = paginate(chapter, { spans: [imageSpan], imageHeights: [150] })

    expectNoImageSplit(pages, [imageSpan])
    expect(pages.join('')).toBe(chapter.text)
    expect(Math.min(...pages.map((page) => page.length))).toBeGreaterThanOrEqual(20)
  })

  it('不可拆块（表格）含图且高过整页：独占一页，后续块另起一页', () => {
    const chapter = makeChapter([100, 260, 100])
    chapter.blocks[1] = { ...chapter.blocks[1], type: 'table' }
    const imageStart = chapter.blocks[1].start + 10
    const imageSpan: MarkdownSpan = { type: 'image', start: imageStart, end: imageStart + 1 }
    const pages = paginate(chapter, { spans: [imageSpan], imageHeights: [150] })

    expect(pages.map((page) => page.length)).toEqual([102, 260, 102])
    expect(pages.join('')).toBe(chapter.text)
  })
})
