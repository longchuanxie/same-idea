import type { ImportBookType } from '@/types'

export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.gif',
  '.webp',
  '.bmp',
  '.img',
])

export const ARCHIVE_EXTENSIONS: ReadonlySet<string> = new Set(['.zip', '.cbz', '.rar', '.cbr'])

export const PDF_EXTENSIONS: ReadonlySet<string> = new Set(['.pdf'])

export const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(['.txt'])

export const MARKDOWN_EXTENSIONS: ReadonlySet<string> = new Set(['.md', '.markdown'])

export const EPUB_EXTENSIONS: ReadonlySet<string> = new Set(['.epub'])

/** mobi 家族（与 MobiParser 的 MOBI_FILE_PATTERN 同一支持范围：.mobi/.azw/.azw3/.prc） */
export const MOBI_EXTENSIONS: ReadonlySet<string> = new Set(['.mobi', '.azw', '.azw3', '.prc'])

/** FictionBook 2.0：.fb2 纯 XML 与 .fbz（zip 壳内含 .fb2）同批放行——
 *  foliate makeBook 的 zip 分流对 .fbz 有现成分支（view.js isFBZ），只放 .fb2 会出现
 *  「同名内容两种判定」的不一致（zip 魔数走 isFBZ，非 zip 走 isFB2） */
export const FB2_EXTENSIONS: ReadonlySet<string> = new Set(['.fb2', '.fbz'])

/** Office Open XML 文字文档（Word）：mammoth 语义 HTML 管线，无原版式 */
export const DOCX_EXTENSIONS: ReadonlySet<string> = new Set(['.docx'])

export function getFileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.substring(dot).toLowerCase() : ''
}

export function isImageFile(name: string): boolean {
  return IMAGE_EXTENSIONS.has(getFileExtension(name))
}

export function isArchiveFile(name: string): boolean {
  return ARCHIVE_EXTENSIONS.has(getFileExtension(name))
}

export function isPdfFile(name: string): boolean {
  return PDF_EXTENSIONS.has(getFileExtension(name))
}

export function isTextFile(name: string): boolean {
  return TEXT_EXTENSIONS.has(getFileExtension(name))
}

export function isMarkdownFile(name: string): boolean {
  return MARKDOWN_EXTENSIONS.has(getFileExtension(name))
}

export function isEpubFile(name: string): boolean {
  return EPUB_EXTENSIONS.has(getFileExtension(name))
}

export function isFb2File(name: string): boolean {
  return FB2_EXTENSIONS.has(getFileExtension(name))
}

export function isDocxFile(name: string): boolean {
  return DOCX_EXTENSIONS.has(getFileExtension(name))
}

export function isSupportedBookFile(name: string): boolean {
  return (
    isArchiveFile(name) ||
    isPdfFile(name) ||
    isTextFile(name) ||
    isMarkdownFile(name) ||
    isEpubFile(name) ||
    isFb2File(name) ||
    isDocxFile(name) ||
    MOBI_EXTENSIONS.has(getFileExtension(name))
  )
}

/** 声明「漫画」时可接受的源文件：压缩包 / 散图 / PDF / EPUB（强制走漫画图片页管线） */
export function isComicImportSource(name: string): boolean {
  return isArchiveFile(name) || isImageFile(name) || isPdfFile(name) || isEpubFile(name)
}

/** 声明「文本」时可接受的源文件：文本家族 + PDF（按 PDF 文档导入，保留文字层） */
export function isTextImportSource(name: string): boolean {
  return (
    isPdfFile(name) ||
    isTextFile(name) ||
    isMarkdownFile(name) ||
    isEpubFile(name) ||
    isFb2File(name) ||
    isDocxFile(name) ||
    MOBI_EXTENSIONS.has(getFileExtension(name))
  )
}

/** 文件是否与用户声明的书籍类型相容（auto 恒真；PDF / EPUB 两种类型都可导入） */
export function matchesDeclaredBookType(name: string, declared: ImportBookType): boolean {
  if (declared === 'auto') return true
  return declared === 'comic' ? isComicImportSource(name) : isTextImportSource(name)
}

/**
 * 猜测书籍文件的 MIME 类型（云端下载导入用）。
 * 文本类类型的准确性很重要：TextReader 依赖 blob.type 区分 TXT/Markdown/EPUB。
 */
export function guessBookMimeType(name: string): string {
  const ext = getFileExtension(name)
  switch (ext) {
    case '.epub':
      return 'application/epub+zip'
    case '.fb2':
      // 与 Fb2Parser 落库的 textFile type 保持一致；阅读期另可嗅探 <FictionBook 根元素
      return 'application/x-fictionbook+xml'
    case '.fbz':
      // zip 壳 FB2：foliate 原版式按此 MIME 命中 isFBZ 分支
      return 'application/x-zip-compressed-fb2'
    case '.docx':
      // 与 DocxParser 落库的 textFile type 保持一致；阅读期 MIME 缺失时另嗅探 zip 内 word/document.xml
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    case '.mobi':
    case '.azw':
    case '.azw3':
    case '.prc':
      // 与 MobiParser 落库的 textFile type（mobiParser.ts:66）保持一致；阅读期另靠 BOOKMOBI 魔数判别
      return 'application/x-mobipocket-ebook'
    case '.md':
    case '.markdown':
      return 'text/markdown'
    case '.txt':
      return 'text/plain'
    case '.zip':
    case '.cbz':
      return 'application/zip'
    case '.rar':
    case '.cbr':
      return 'application/vnd.rar'
    case '.pdf':
      return 'application/pdf'
    default:
      return ''
  }
}
