/**
 * Markdown 块级分页纯函数：给定逐块实测高度与块内切片测量回调，把章节切成页。
 *
 * 测量（DOM 量高）由调用方注入；这里只负责切分策略：
 * - 块按序累积，放不下的可拆块（段落/引用/列表项）先填满当前页再续排；
 * - 高过整页的块按容量逐页拆分，块尾残余过短时与上一片对半均衡（孤尾短页）；
 * - 段间 '\n\n' 空白永不独立成页（连续超整页段落链曾把间隙切成整页空白）；
 * - 含图块同样可拆，但断点永不落在图片内部：图片整体归属一页，断点落在图内时回退到
 *   图片起点（图本身高过整页时整页只放这张图，渲染侧按溢出收缩图片高度）。
 *   旧实现对含图块一律不拆——「长文字 + 图」的段落高过整页时整块硬塞，
 *   页底文字被 overflow-hidden 永久裁掉（图片加载完也不会好）。
 */

import type { MarkdownBlock, MarkdownSpan } from '@/utils/markdownDocument'

import {
  findMaxFitLength,
  findPreferredBreak,
  MIN_TEXT_PAGE_LENGTH,
} from './textPagination'

/** 块填充当前页的最小前缀量（字符，约一行）：低于此值整块搬移，避免碎页 */
export const MIN_FILL_SPLIT_CHARS = 40

/** 孤尾均衡阈值（字符）：块尾残余短于此值时与上一片对半重分，避免两三行的尾页 */
export const MIN_TAIL_BALANCE_CHARS = 100

/** 对半重分的搜索窗口余量：句读回找可能把断点拉回半页之前，留出弹性 */
const BALANCE_WINDOW_CHARS = 60

/** 含图块拆页的最小前缀（字符，约一行）：断点被回退到图片起点、剩下的文字不足一行时，
 *  改为把整张图并入本页（溢出由渲染侧图片高度收缩兜底），不出只有两三个字的碎页 */
const MIN_IMAGE_SPLIT_PREFIX_CHARS = 20

/** 块内的一张图：偏移区间 + 测量容器里的实测高度 */
export interface BlockImageBox {
  /** 图片在章节全文中的起始偏移（已裁到块内） */
  start: number
  /** 图片在章节全文中的结束偏移（已裁到块内） */
  end: number
  /** 实测高度（px，含图注与图注容器上下留白）；调用方未提供时按 0 */
  height: number
}

/** 块内拆页的测量上下文：拆分发生在段内时，渲染宽度受块样式影响，
 *  切片是否块首决定段首缩进（与渲染侧 visibleStart === block.start 对齐）；
 *  images 让测量侧按前缀跨到的图片计入高度（前缀高度对长度单调） */
export interface SplitMeasureContext {
  kind: 'paragraph' | 'blockquote' | 'list-item'
  listDepth?: number
  atBlockStart: boolean
  images?: BlockImageBox[]
}

export interface MarkdownBlockPaginationParams {
  text: string
  /** 参与分页的块（调用方已按 paginationEnd 过滤，序号与 measureBlockHeight 对齐） */
  blocks: MarkdownBlock[]
  spans: MarkdownSpan[]
  /** 可用页高（已扣 padding/安全余量/自校准收缩） */
  pageHeight: number
  /** 首页章节标题占用高度（无标题传 0） */
  titleHeight: number
  /** 单页容量上界（字符），收窄二分窗口 */
  pageLengthUpperBound: number
  /** 分页终点（text 偏移；末尾装饰性分隔线不成分页内容） */
  endOffset: number
  /** 逐块实测高度（含上下 margin），入参序号对应过滤后的 blocks */
  measureBlockHeight: (blockIndex: number) => number
  /** 图片实测高度（px），与 spans 中的图片 span 按文档顺序一一对应；缺省按 0 */
  imageHeights?: number[]
  /** 块内切片测量：返回该前缀文本在此块样式下的渲染高度；
   *  prefixEndOffset 为前缀在章节全文中的结束偏移（测量侧据此决定计入哪些图片） */
  measureSplitHeight: (
    prefix: string,
    includeChapterTitle: boolean,
    context: SplitMeasureContext,
    prefixEndOffset: number
  ) => number
}

export function paginateMarkdownBlocks({
  text,
  blocks,
  spans,
  pageHeight,
  titleHeight,
  pageLengthUpperBound,
  endOffset,
  measureBlockHeight,
  imageHeights,
  measureSplitHeight,
}: MarkdownBlockPaginationParams): string[] {
  const pages: string[] = []
  let pageStart = 0
  let usedHeight = 0

  /** 图片 span 按文档顺序配实测高度：调用方没量到（未加载/加载失败）时按 0，
   *  渲染侧的图片高度自适应收缩兜底 */
  const imageBoxes: BlockImageBox[] = spans
    .filter((span) => span.type === 'image')
    .map((span, index) => ({ start: span.start, end: span.end, height: imageHeights?.[index] ?? 0 }))

  const imagesOfBlock = (block: MarkdownBlock): BlockImageBox[] => imageBoxes
    .filter((image) => image.start < block.end && image.end > block.start)
    .map((image) => ({
      start: Math.max(image.start, block.start),
      end: Math.min(image.end, block.end),
      height: image.height,
    }))

  /** 断点落在图片内部 → 回退到图片起点（图片整张归下一页）；
   *  图片起点就是游标（这一页只剩这张图可放）→ 推到图片终点，让它独占一页 */
  const snapBreakOutOfImages = (images: BlockImageBox[], cursor: number, offset: number): number => {
    for (const image of images) {
      if (offset > image.start && offset < image.end) {
        return image.start > cursor ? image.start : image.end
      }
    }
    return offset
  }

  const fitsSplit = (
    prefix: string,
    includeChapterTitle: boolean,
    context: SplitMeasureContext,
    prefixEndOffset: number
  ): boolean => measureSplitHeight(prefix, includeChapterTitle, context, prefixEndOffset) <= pageHeight

  const pushPage = (end: number) => {
    if (end <= pageStart) return
    const slice = text.slice(pageStart, end)
    // 段间空白不成页：块尾对齐的断点会让下一片从 '\n\n' 开始，
    // 高过整页的段落链曾把这 2 字符间隙推成整页空白。
    // 不推进游标——间隙字符随下一页顺带携带，保证页面切片仍完整平铺原文
    // （渲染侧按页长累积偏移裁剪窗口/锚定批注，丢字符会逐页漂移）
    if (!slice.trim()) return
    pages.push(slice)
    pageStart = end
    usedHeight = 0
  }

  const blockContext = (
    block: MarkdownBlock,
    atBlockStart: boolean,
    images: BlockImageBox[]
  ): SplitMeasureContext => ({
    kind: block.type as SplitMeasureContext['kind'],
    listDepth: block.listDepth,
    atBlockStart,
    images,
  })

  /** 超高块按容量逐页拆分；返回尾片起点（循环退出时残余已可整片入页） */
  const splitBlockByCapacity = (block: MarkdownBlock, startOffset: number, images: BlockImageBox[]): number => {
    let cursor = startOffset
    while (cursor < block.end) {
      const includeChapterTitle = pages.length === 0
      const remainingText = text.slice(cursor, block.end)
      const context = blockContext(block, cursor === block.start, images)
      if (fitsSplit(remainingText, includeChapterTitle, context, block.end)) break

      const best = findMaxFitLength(
        remainingText,
        (prefix) => fitsSplit(prefix, includeChapterTitle, context, cursor + prefix.length),
        { maxPageLength: pageLengthUpperBound }
      )
      const preferred = Math.max(MIN_TEXT_PAGE_LENGTH, findPreferredBreak(remainingText, best))
      // 断点回退到图片边界：宁可这一页短一点，不可把图片切成两半
      const snappedOffset = snapBreakOutOfImages(images, cursor, cursor + preferred)
      let splitLength = Math.max(MIN_TEXT_PAGE_LENGTH, snappedOffset - cursor)
      // 回退点紧贴游标（图就在眼前）：把整张图并进本页，避免一页只装两三个字
      const snappedImage = images.find((image) => image.start === snappedOffset && image.start > cursor)
      if (snappedImage && splitLength < MIN_IMAGE_SPLIT_PREFIX_CHARS) {
        splitLength = Math.max(splitLength, snappedImage.end - cursor)
      }
      pushPage(cursor + splitLength)
      cursor += splitLength
    }
    return cursor
  }

  /** 孤尾均衡：撤销本块最后一片，与过短尾片合并后对半重分；
   *  两半都必须实测放得下，任一放不下即回退贪心切分（宁可短尾不可溢出） */
  const balanceTailPage = (block: MarkdownBlock, tailStart: number, images: BlockImageBox[]) => {
    const tailLength = block.end - tailStart
    // 含图块不做对半均衡：重分断点还要避开每张图片的内部，收益（少一页孤尾）抵不过切错风险
    if (images.length > 0 || tailLength >= MIN_TAIL_BALANCE_CHARS || tailStart <= block.start) {
      if (pageStart < block.end) pushPage(block.end)
      return
    }
    const lastPage = pages[pages.length - 1]
    if (!lastPage || !lastPage.trim()) {
      if (pageStart < block.end) pushPage(block.end)
      return
    }
    const greedyStart = tailStart - lastPage.length
    pages.pop()
    pageStart = greedyStart

    const combined = text.slice(pageStart, block.end)
    const includeChapterTitle = pages.length === 0
    const firstContext = blockContext(block, pageStart === block.start, images)
    const halfUpper = Math.ceil(combined.length / 2) + BALANCE_WINDOW_CHARS
    const bestHalf = findMaxFitLength(
      combined,
      (prefix) => fitsSplit(prefix, includeChapterTitle, firstContext, pageStart + prefix.length),
      { maxPageLength: halfUpper }
    )
    const breakAt = bestHalf >= MIN_TEXT_PAGE_LENGTH
      ? findPreferredBreak(combined, bestHalf)
      : MIN_TEXT_PAGE_LENGTH
    const secondSlice = combined.slice(breakAt)
    const secondFits = breakAt >= MIN_TEXT_PAGE_LENGTH
      && fitsSplit(secondSlice, false, blockContext(block, false, images), block.end)

    if (secondFits) {
      pushPage(pageStart + breakAt)
      pushPage(block.end)
    } else {
      pages.push(lastPage)
      pageStart = tailStart
      pushPage(block.end)
    }
  }

  blocks.forEach((block, blockIndex) => {
    const blockHeight = measureBlockHeight(blockIndex)
    const availableHeight = pageHeight - (pages.length === 0 ? titleHeight : 0)
    const images = imagesOfBlock(block)
    // 含图块也允许拆：断点由 snapBreakOutOfImages 约束在图片边界之外
    const canSplitInside = block.type === 'paragraph'
      || block.type === 'blockquote'
      || block.type === 'list-item'

    // 块放不进当前页剩余空间：可拆块先用前段填满（老行为整块搬移，块越高留白越大），
    // 填充量不足最小行文量时退回整块搬移；残余与后续块在新页正常累积
    if (usedHeight > 0 && usedHeight + blockHeight > availableHeight) {
      let fillLen: number | null = null
      if (canSplitInside) {
        const remainingSpace = availableHeight - usedHeight
        const blockText = text.slice(block.start, block.end)
        const context = blockContext(block, true, images)
        const fitLen = findMaxFitLength(
          blockText,
          (prefix) => measureSplitHeight(prefix, false, context, block.start + prefix.length) <= remainingSpace,
          { maxPageLength: pageLengthUpperBound }
        )
        if (fitLen >= MIN_FILL_SPLIT_CHARS) {
          const breakAt = findPreferredBreak(blockText, fitLen)
          const snapped = snapBreakOutOfImages(images, block.start, block.start + breakAt) - block.start
          if (snapped >= MIN_FILL_SPLIT_CHARS) fillLen = snapped
        }
      }
      if (fillLen != null) {
        pushPage(block.start + fillLen)
        // 残余不足一整页：留在新页与后续块继续累积；超高残余按行拆分续排——
        // 整块封页会被 overflow-hidden 裁掉超出页高的部分，正文就读不到了
        const residualStart = block.start + fillLen
        const residualText = text.slice(residualStart, block.end)
        const residualHeight = measureSplitHeight(
          residualText,
          false,
          blockContext(block, false, images),
          block.end
        )
        if (residualHeight <= pageHeight) {
          usedHeight = residualHeight
          return
        }
        const tailStart = splitBlockByCapacity(block, residualStart, images)
        balanceTailPage(block, tailStart, images)
        return
      }
      pushPage(block.start)
    }

    const freshAvailableHeight = pageHeight - (pages.length === 0 ? titleHeight : 0)

    if (blockHeight > freshAvailableHeight && canSplitInside) {
      if (pageStart < block.start) pushPage(block.start)
      const tailStart = splitBlockByCapacity(block, block.start, images)
      balanceTailPage(block, tailStart, images)
      return
    }

    usedHeight += blockHeight

    // 不可拆块（表格/标题/代码块等）自身高过整页：分页无从切分，渲染侧靠图片高度自适应收缩
    // 把它压进一页（见 utils/readerMediaFit）。这里至少让它独占一页——否则后续块会继续
    // 叠在已经溢出的页上，被 overflow-hidden 一起裁掉
    if (blockHeight > freshAvailableHeight && !canSplitInside) {
      pushPage(block.end)
    }
  })

  pushPage(endOffset)
  return pages
}
