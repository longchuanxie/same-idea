import type { ImportBookType, PageRef } from '@/types'

/**
 * Parser 进度回调，pct 取值 0-100。
 */
export type ParserProgressCallback = (pct: number) => void

interface ParsedBookBase {
  title: string
  coverBlob: Blob
  /** 由 parser 自行生成；未提供时由上层按 format 推导 */
  pageRefs?: PageRef[]
}

/** 导入期识别出的漫画章节分组（目录模式 / 文件名序列 / 条漫宽高比） */
export interface ParsedComicChapter {
  title: string
  imagePages: Blob[]
  imagePageNames: string[]
  /** 流式落库时记录各页在全局解压顺序中的下标（用于按章重新分配页键） */
  pageIndices?: number[]
}

/**
 * Comic 分支：解压后的图片页集合必填。
 * chapters 为导入期章节识别结果（≥2 章时提供），缺失时按单章处理。
 */
export interface ParsedComicBook extends ParsedBookBase {
  format: 'comic'
  imagePages: Blob[]
  imagePageNames: string[]
  chapters?: ParsedComicChapter[]
  /**
   * 流式大文件导入：页面已在解析过程中逐页写入 pageRepo（imagePages 为空占位），
   * 落库时无需再从内存保存；storedBookId 为已写入页面的书 id（可能是暂存 id）。
   */
  pagesStored?: boolean
  storedBookId?: string
}

/**
 * PDF 分支：原始 PDF 文件与总页数必填。
 * imagePages 为导入时逐页渲染出的图片（复用漫画阅读器阅读），pdfFile 保留原始文件。
 */
export interface ParsedPdfBook extends ParsedBookBase {
  format: 'pdf'
  pdfFile: Blob
  pdfTotalPages: number
  imagePages: Blob[]
  imagePageNames: string[]
}

/**
 * 文本分支：原始文本文件与编码信息必填。
 * 适用于 .txt、.md、.markdown 和 .epub 格式。
 * chapters 可选：若解析器能拆分章节，则填充此字段。
 */
export interface ParsedTextChapter {
  title: string
  content: string
}

export interface ParsedTextBook extends ParsedBookBase {
  format: 'text'
  textFile: Blob
  textEncoding: string
  /** 解析器在导入时拆分出的章节列表。为空表示未拆分。 */
  chapters?: ParsedTextChapter[]
  /** EPUB 作者 */
  author?: string
}

/**
 * Parser 输出的统一结构。通过 `format` 字段进行判别联合：
 * - `format: 'comic'` → 必含 imagePages / imagePageNames
 * - `format: 'pdf'`   → 必含 pdfFile / pdfTotalPages
 * - `format: 'text'`  → 必含 textFile / textEncoding
 */
export type ParsedBook = ParsedComicBook | ParsedPdfBook | ParsedTextBook

/** 流式页写入器：解析器每解出一页即交给持久层，避免整本页 Blob 同时驻留内存 */
export interface PageSink {
  write(pageIndex: number, blob: Blob): Promise<void> | void
}

export interface ParseOptions {
  /** 用户声明的书籍类型（导入选项）：只影响可两读的格式（如 PDF）；缺省 auto 按内容识别 */
  declaredType?: ImportBookType
}

export interface ParseStreamingOptions extends ParseOptions {
  pageSink?: PageSink
}

/**
 * Book Parser 适配器接口。
 * 实现类负责：
 * 1. 通过文件名判断能否解析（canParse）
 * 2. 解析为 ParsedBook（parse）
 * 3. 可选：流式解析大文件（parseStreaming）
 */
export interface BookParser {
  /**
   * 通过文件名判断该 parser 是否能处理。
   * 仅依赖 `name` 字段以便在无 DOM File 的环境（如 Node 单测）调用；
   * 真实 `File` 结构上满足 `{ name: string }`，调用点无需修改。
   */
  canParse(input: { name: string }): boolean

  /** 一次性解析（适合小文件） */
  parse(file: File, onProgress?: ParserProgressCallback, options?: ParseOptions): Promise<ParsedBook>

  /** 可选：流式解析（适合 > 50MB 大文件） */
  parseStreaming?(
    file: File,
    onProgress: ParserProgressCallback,
    options?: ParseStreamingOptions
  ): Promise<ParsedBook>

  /** 该 parser 的 parseStreaming 是否支持 pageSink 逐页落库 */
  readonly supportsPageSink?: boolean
}
