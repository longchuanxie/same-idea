import { AnnotationMode, getDocument, GlobalWorkerOptions, OPS } from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import { extractTitleFromFileName } from '@/utils/extractTitle'
import { isPdfFile } from '@/utils/fileType'

import { detectComicChapters } from './comicChapters'
import type { BookParser, ParsedBook, ParsedComicBook, ParsedPdfBook, ParseOptions, ParserProgressCallback } from './types'

GlobalWorkerOptions.workerSrc = workerUrl

/** 页面渲染最大宽度（px）：超出按比例缩小，兼顾清晰度与导入耗时/内存 */
const RENDER_MAX_WIDTH_PX = 1400
/** 页面渲染最大放大倍数（相对 PDF 原始尺寸） */
const RENDER_MAX_SCALE = 2
/** 渲染页压缩格式与质量 */
const PAGE_IMAGE_TYPE = 'image/jpeg'
const PAGE_IMAGE_QUALITY = 0.85
/** 导入进度分段（百分比）：开始 → 文档加载完 → 图片型判定 → 逐页渲染区间 → 100 完成 */
const PROGRESS_STARTED = 5
const PROGRESS_DOC_LOADED = 15
const PROGRESS_DETECT_SPAN = 5
const PROGRESS_RENDER_START = PROGRESS_DOC_LOADED + PROGRESS_DETECT_SPAN
const PROGRESS_RENDER_SPAN = 75

/** pdfjs 文本项的最小形状（str 存在即为文本项） */
interface MinimalTextItem {
  str?: string
}

/** 绘制图片的算子集合：XObject / 内联 / 蒙版 / 重复绘制（含分组变体） */
const IMAGE_PAINT_OPS: ReadonlySet<number> = new Set([
  OPS.paintImageXObject,
  OPS.paintImageXObjectRepeat,
  OPS.paintInlineImageXObject,
  OPS.paintInlineImageXObjectGroup,
  OPS.paintImageMaskXObject,
  OPS.paintImageMaskXObjectRepeat,
  OPS.paintImageMaskXObjectGroup,
])

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('canvas.toBlob 返回空值'))),
      type,
      quality
    )
  })
}

/** 解析 PDF 文档（导出供测试与后续按需渲染复用）；pdfjs 6 要求纯 Uint8Array 且显式拒绝 Buffer */
export async function loadPdfDocument(data: ArrayBuffer | Uint8Array): Promise<PDFDocumentProxy> {
  // 跨 realm 安全转换：不能依赖 instanceof（测试环境的 Buffer 可能来自不同 realm）
  const bytes = data instanceof ArrayBuffer ? data : Uint8Array.from(data as ArrayLike<number>);
  return getDocument({ data: bytes }).promise
}

/** 该页是否含可见文字（纯空白不算——扫描件常见空文本项/空格占位） */
function pageHasText(items: unknown[]): boolean {
  return (items as MinimalTextItem[]).some((item) => (item.str ?? '').trim().length > 0)
}

/** 该页内容流是否绘制了图片（批注外观流不计入：只看页面自身内容） */
async function pageHasImage(page: PDFPageProxy): Promise<boolean> {
  const { fnArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE })
  return fnArray.some((fn) => IMAGE_PAINT_OPS.has(fn))
}

/**
 * 判定 PDF 是否「只有图片」（图片型 PDF，典型如扫描漫画/画册）：
 * 全书没有任何一页能提取出文字，且至少一页绘制了图片。
 *
 * 严格口径的用意：
 * - 任一页带文字层（哪怕是带 OCR 层的扫描件）就仍按 PDF 导入，保留文字划线/知识库能力；
 * - 无文字也无图片（空白页、纯矢量图）不算图片型，避免把图形文档误当漫画；
 * - 文字层判定一旦命中立即返回，图片判定找到第一页即停，大文件不多跑无谓的解析。
 *
 * @param onProgress 逐页判定进度（0-1 的比例，调用方自行映射到导入进度）
 */
export async function isImageOnlyPdf(
  doc: PDFDocumentProxy,
  onProgress?: (ratio: number) => void
): Promise<boolean> {
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
    const page = await doc.getPage(pageNumber)
    const content = await page.getTextContent()
    if (pageHasText(content.items)) return false
    onProgress?.(pageNumber / doc.numPages)
  }

  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
    const page = await doc.getPage(pageNumber)
    if (await pageHasImage(page)) return true
  }
  return false
}

export class PdfParser implements BookParser {
  canParse(input: { name: string }): boolean {
    return isPdfFile(input.name)
  }

  /**
   * 逐页渲染为图片（复用漫画阅读器），同时保留原始 PDF 文件。
   *
   * 按漫画导入的两种情况（产出 format: 'comic'，走与压缩包漫画完全一致的落库与阅读链路：
   * 章节识别、条漫宽高比拆分、页 OCR，不再保存原始 PDF）：
   * - 用户导入时声明「漫画」（declaredType='comic'，跳过内容探测直接走漫画）；
   * - 自动识别：图片型 PDF（无文字层且含图片，见 isImageOnlyPdf）。
   * 用户声明「文本」（declaredType='text'）时即使无文字层也按 PDF 文档导入。
   */
  async parse(file: File, onProgress?: ParserProgressCallback, options?: ParseOptions): Promise<ParsedBook> {
    onProgress?.(PROGRESS_STARTED)

    const declaredType = options?.declaredType ?? 'auto'
    const data = await file.arrayBuffer()
    const loadingTask = getDocument({ data })
    const doc = await loadingTask.promise
    onProgress?.(PROGRESS_DOC_LOADED)

    // 用户明确声明时不再探测：声明漫画按漫画、声明文本按 PDF 文档（保留文字层划线/检索能力）
    const imageOnly = declaredType === 'comic'
      ? true
      : declaredType === 'text'
        ? false
        : await isImageOnlyPdf(doc, (ratio) => {
            onProgress?.(PROGRESS_DOC_LOADED + Math.round(ratio * PROGRESS_DETECT_SPAN))
          })

    const pages: Blob[] = []
    try {
      for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
        const page = await doc.getPage(pageNumber)
        const baseViewport = page.getViewport({ scale: 1 })
        const scale = Math.min(
          RENDER_MAX_SCALE,
          Math.max(1, RENDER_MAX_WIDTH_PX / baseViewport.width)
        )
        const viewport = page.getViewport({ scale })

        const canvas = document.createElement('canvas')
        canvas.width = Math.floor(viewport.width)
        canvas.height = Math.floor(viewport.height)
        const context = canvas.getContext('2d')
        if (!context) throw new Error('无法创建画布上下文')
        await page.render({ canvasContext: context, viewport, canvas }).promise
        pages.push(await canvasToBlob(canvas, PAGE_IMAGE_TYPE, PAGE_IMAGE_QUALITY))

        onProgress?.(PROGRESS_RENDER_START + Math.round((pageNumber / doc.numPages) * PROGRESS_RENDER_SPAN))
      }
    } finally {
      await loadingTask.destroy()
    }

    const title = extractTitleFromFileName(file.name)
    const coverBlob = pages[0] ?? new Blob([], { type: PAGE_IMAGE_TYPE })
    const pageNames = pages.map((_, i) => 'page-' + (i + 1) + '.jpg')

    if (imageOnly) {
      const comic: ParsedComicBook = {
        format: 'comic',
        title,
        coverBlob,
        imagePages: pages,
        imagePageNames: pageNames,
        // 页文件名即路径：目录/文件名序列层不会命中，条漫宽高比层仍可一图一话
        chapters: await detectComicChapters({ pages, pageNames, paths: pageNames }),
        pageRefs: pages.map((_, i) => ({ kind: 'image' as const, index: i })),
      }
      onProgress?.(100)
      return comic
    }

    const result: ParsedPdfBook = {
      format: 'pdf',
      title,
      coverBlob,
      pdfFile: file,
      pdfTotalPages: pages.length,
      imagePages: pages,
      imagePageNames: pageNames,
    }
    onProgress?.(100)
    return result
  }
}
