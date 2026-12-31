import { describe, it, expect } from 'vitest'

import {
  getFileExtension,
  isImageFile,
  isArchiveFile,
  isPdfFile,
  isMarkdownFile,
  isFb2File,
  isDocxFile,
  isSupportedBookFile,
  matchesDeclaredBookType,
  guessBookMimeType,
  IMAGE_EXTENSIONS,
  ARCHIVE_EXTENSIONS,
  PDF_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  MOBI_EXTENSIONS,
  FB2_EXTENSIONS,
  DOCX_EXTENSIONS,
} from '@/utils/fileType'

describe('getFileExtension', () => {
  it('returns lowercase extension with leading dot', () => {
    expect(getFileExtension('foo.JPG')).toBe('.jpg')
    expect(getFileExtension('a/b/c.PNG')).toBe('.png')
  })
  it('returns empty string for no extension', () => {
    expect(getFileExtension('README')).toBe('')
  })
  it('handles multi-dot filenames (last segment wins)', () => {
    expect(getFileExtension('foo.tar.gz')).toBe('.gz')
  })
  it('handles dotfile (hidden file w/o extension)', () => {
    expect(getFileExtension('.gitignore')).toBe('.gitignore')
  })
})

describe('isImageFile', () => {
  it.each(['a.jpg', 'a.JPEG', 'b.png', 'c.gif', 'd.webp', 'e.bmp', 'f.img'])(
    'recognizes %s as image',
    name => expect(isImageFile(name)).toBe(true)
  )
  it.each(['a.zip', 'a.pdf', 'a.txt', 'a'])('rejects %s', name =>
    expect(isImageFile(name)).toBe(false)
  )
})

describe('isArchiveFile', () => {
  it.each(['a.zip', 'a.CBZ', 'b.rar', 'c.cbr'])('recognizes %s as archive', name =>
    expect(isArchiveFile(name)).toBe(true)
  )
  it.each(['a.jpg', 'a.pdf', 'a.7z'])('rejects %s', name => expect(isArchiveFile(name)).toBe(false))
})

describe('isPdfFile', () => {
  it('recognizes .pdf (any case)', () => {
    expect(isPdfFile('foo.PDF')).toBe(true)
    expect(isPdfFile('foo.pdf')).toBe(true)
  })
  it('rejects others', () => {
    expect(isPdfFile('foo.zip')).toBe(false)
  })
})

describe('isMarkdownFile', () => {
  it.each(['notes.md', 'book.MD', 'guide.markdown', 'GUIDE.MARKDOWN'])(
    'recognizes %s as markdown',
    name => expect(isMarkdownFile(name)).toBe(true)
  )
  it.each(['book.txt', 'book.epub', 'README'])('rejects %s', name =>
    expect(isMarkdownFile(name)).toBe(false)
  )
})

describe('isSupportedBookFile', () => {
  it('accepts archives, pdf, markdown and mobi family', () => {
    expect(isSupportedBookFile('a.zip')).toBe(true)
    expect(isSupportedBookFile('a.pdf')).toBe(true)
    expect(isSupportedBookFile('a.md')).toBe(true)
    expect(isSupportedBookFile('a.markdown')).toBe(true)
    expect(isSupportedBookFile('a.mobi')).toBe(true)
    expect(isSupportedBookFile('a.MOBI')).toBe(true)
    expect(isSupportedBookFile('a.azw')).toBe(true)
    expect(isSupportedBookFile('a.azw3')).toBe(true)
    expect(isSupportedBookFile('a.prc')).toBe(true)
  })
  it('accepts fb2 family', () => {
    expect(isSupportedBookFile('a.fb2')).toBe(true)
    expect(isSupportedBookFile('a.FB2')).toBe(true)
    expect(isSupportedBookFile('a.fbz')).toBe(true)
    expect(isSupportedBookFile('a.FBZ')).toBe(true)
  })
  it('accepts docx', () => {
    expect(isSupportedBookFile('a.docx')).toBe(true)
    expect(isSupportedBookFile('a.DOCX')).toBe(true)
  })
  it('rejects standalone images', () => {
    expect(isSupportedBookFile('a.jpg')).toBe(false)
  })
})

describe('isFb2File', () => {
  it.each(['a.fb2', 'a.FB2', 'b.fbz', 'b.FBZ'])('recognizes %s as fb2', name =>
    expect(isFb2File(name)).toBe(true)
  )
  it.each(['a.zip', 'a.epub', 'a.fb2x', 'a'])('rejects %s', name =>
    expect(isFb2File(name)).toBe(false)
  )
})

describe('isDocxFile', () => {
  it.each(['a.docx', 'a.DOCX'])('recognizes %s as docx', name =>
    expect(isDocxFile(name)).toBe(true)
  )
  it.each(['a.zip', 'a.doc', 'a.docxx', 'a'])('rejects %s', name =>
    expect(isDocxFile(name)).toBe(false)
  )
})

describe('guessBookMimeType', () => {
  it('maps mobi family to application/x-mobipocket-ebook (与 MobiParser 落库 type 一致)', () => {
    expect(guessBookMimeType('书.mobi')).toBe('application/x-mobipocket-ebook')
    expect(guessBookMimeType('书.azw')).toBe('application/x-mobipocket-ebook')
    expect(guessBookMimeType('书.azw3')).toBe('application/x-mobipocket-ebook')
    expect(guessBookMimeType('书.prc')).toBe('application/x-mobipocket-ebook')
    expect(guessBookMimeType('书.MOBI')).toBe('application/x-mobipocket-ebook')
  })
  it('maps fb2 family to FictionBook MIME (与 Fb2Parser 落库 type 一致)', () => {
    expect(guessBookMimeType('书.fb2')).toBe('application/x-fictionbook+xml')
    expect(guessBookMimeType('书.FB2')).toBe('application/x-fictionbook+xml')
    expect(guessBookMimeType('书.fbz')).toBe('application/x-zip-compressed-fb2')
    expect(guessBookMimeType('书.FBZ')).toBe('application/x-zip-compressed-fb2')
  })
  it('maps docx to wordprocessingml MIME (与 DocxParser 落库 type 一致)', () => {
    expect(guessBookMimeType('书.docx')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect(guessBookMimeType('书.DOCX')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  })
  it('keeps existing mappings intact', () => {
    expect(guessBookMimeType('书.epub')).toBe('application/epub+zip')
    expect(guessBookMimeType('书.txt')).toBe('text/plain')
    expect(guessBookMimeType('书.md')).toBe('text/markdown')
    expect(guessBookMimeType('书.markdown')).toBe('text/markdown')
    expect(guessBookMimeType('书.zip')).toBe('application/zip')
    expect(guessBookMimeType('书.rar')).toBe('application/vnd.rar')
    expect(guessBookMimeType('书.pdf')).toBe('application/pdf')
    expect(guessBookMimeType('README')).toBe('')
  })
})

describe('matchesDeclaredBookType', () => {
  it('auto 对任何格式恒真', () => {
    expect(matchesDeclaredBookType('书.txt', 'auto')).toBe(true)
    expect(matchesDeclaredBookType('书.cbz', 'auto')).toBe(true)
    expect(matchesDeclaredBookType('书.pdf', 'auto')).toBe(true)
  })
  it('声明漫画：压缩包/散图/PDF/EPUB 可用，其余文本家族被拒', () => {
    expect(matchesDeclaredBookType('书.cbz', 'comic')).toBe(true)
    expect(matchesDeclaredBookType('书.zip', 'comic')).toBe(true)
    expect(matchesDeclaredBookType('001.jpg', 'comic')).toBe(true)
    expect(matchesDeclaredBookType('书.pdf', 'comic')).toBe(true)
    expect(matchesDeclaredBookType('书.epub', 'comic')).toBe(true)
    expect(matchesDeclaredBookType('书.docx', 'comic')).toBe(false)
    expect(matchesDeclaredBookType('书.fbz', 'comic')).toBe(false)
  })
  it('声明文本：文本家族与 PDF 可用，压缩包/散图被拒', () => {
    expect(matchesDeclaredBookType('书.txt', 'text')).toBe(true)
    expect(matchesDeclaredBookType('书.md', 'text')).toBe(true)
    expect(matchesDeclaredBookType('书.epub', 'text')).toBe(true)
    expect(matchesDeclaredBookType('书.mobi', 'text')).toBe(true)
    expect(matchesDeclaredBookType('书.fb2', 'text')).toBe(true)
    expect(matchesDeclaredBookType('书.docx', 'text')).toBe(true)
    expect(matchesDeclaredBookType('书.pdf', 'text')).toBe(true)
    expect(matchesDeclaredBookType('书.cbz', 'text')).toBe(false)
    expect(matchesDeclaredBookType('001.jpg', 'text')).toBe(false)
  })
})

describe('extension constants', () => {
  it('exports readonly sets', () => {
    expect(IMAGE_EXTENSIONS.has('.jpg')).toBe(true)
    expect(ARCHIVE_EXTENSIONS.has('.zip')).toBe(true)
    expect(PDF_EXTENSIONS.has('.pdf')).toBe(true)
    expect(MARKDOWN_EXTENSIONS.has('.md')).toBe(true)
    expect(MARKDOWN_EXTENSIONS.has('.markdown')).toBe(true)
    expect(MOBI_EXTENSIONS.has('.mobi')).toBe(true)
    expect(MOBI_EXTENSIONS.has('.azw')).toBe(true)
    expect(MOBI_EXTENSIONS.has('.azw3')).toBe(true)
    expect(MOBI_EXTENSIONS.has('.prc')).toBe(true)
    expect(FB2_EXTENSIONS.has('.fb2')).toBe(true)
    expect(FB2_EXTENSIONS.has('.fbz')).toBe(true)
    expect(DOCX_EXTENSIONS.has('.docx')).toBe(true)
  })
})
