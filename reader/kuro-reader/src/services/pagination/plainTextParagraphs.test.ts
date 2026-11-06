import { describe, expect, it } from 'vitest'

import {
  buildPlainTextMeasureContent,
  EMPTY_PIECE_TEXT,
  splitPlainTextParagraphs,
  windowStartsAtParagraphStart,
} from './plainTextParagraphs'

describe('splitPlainTextParagraphs', () => {
  it('按 \\n 拆段：段文本与源串 slice 逐字符一致（锚点坐标系保真）', () => {
    const content = '甲段文字。\n乙段文字。\n丙段文字。'
    const pieces = splitPlainTextParagraphs(content, true)

    expect(pieces.map((p) => p.text)).toEqual(['甲段文字。', '乙段文字。', '丙段文字。'])
    expect(pieces.map((p) => p.relativeStart)).toEqual([0, 6, 12])
    expect(pieces.map((p) => p.isParagraphStart)).toEqual([true, true, true])
    // 平铺不变量：每段切片回拼（补分隔符）等于原文
    const rebuilt = pieces
      .map((p, i) => (i < pieces.length - 1 ? content.slice(p.relativeStart, pieces[i + 1].relativeStart) : content.slice(p.relativeStart)))
      .join('')
    expect(rebuilt).toBe(content)
  })

  it('窗口从跨页续段开始时，首块不带缩进、后续块带', () => {
    const pageText = '乙段续文。\n丙段文字。'
    const pieces = splitPlainTextParagraphs(pageText, false)

    expect(pieces.map((p) => p.isParagraphStart)).toEqual([false, true])
  })

  it('空段渲染为单空格占位（pre-wrap 下撑一行高，与源空行视觉一致）', () => {
    const pieces = splitPlainTextParagraphs('甲。\n\n乙。', true)

    expect(pieces.map((p) => p.text)).toEqual(['甲。', EMPTY_PIECE_TEXT, '乙。'])
    expect(pieces.map((p) => p.relativeStart)).toEqual([0, 3, 4])
  })

  it('段尾单个 \\r（CRLF）剥除，relativeEnd 仍指向分隔符真边界', () => {
    const pieces = splitPlainTextParagraphs('甲。\r\n乙。', true)

    expect(pieces.map((p) => p.text)).toEqual(['甲。', '乙。'])
    expect(pieces[0].relativeStart).toBe(0)
    expect(pieces[0].relativeEnd).toBe(3)
    expect(pieces[1].relativeStart).toBe(4)
  })

  it('空窗口产出单个空格块（分页兜底页不塌陷）', () => {
    const pieces = splitPlainTextParagraphs('', true)
    expect(pieces).toHaveLength(1)
    expect(pieces[0].text).toBe(EMPTY_PIECE_TEXT)
    expect(pieces[0].isParagraphStart).toBe(true)
  })

  it('窗口内含段中 \\n 时后续块均为段首（页内换行即段界）', () => {
    const pageText = '甲段第一页部分。\n甲段第二页部分。'
    const pieces = splitPlainTextParagraphs(pageText, false)
    expect(pieces[0].isParagraphStart).toBe(false)
    expect(pieces[1].isParagraphStart).toBe(true)
  })
})

describe('windowStartsAtParagraphStart', () => {
  it('章首（0）恒为段首', () => {
    expect(windowStartsAtParagraphStart('甲\n乙', 0)).toBe(true)
  })

  it('前一字符是 \\n 即段首，否则为跨页续段', () => {
    const content = '甲段。\n乙段。'
    expect(windowStartsAtParagraphStart(content, 4)).toBe(true)
    expect(windowStartsAtParagraphStart(content, 2)).toBe(false)
  })
})

describe('buildPlainTextMeasureContent', () => {
  it('逐段 div 结构与渲染侧同构：每段独立 textIndent，跨页续段首块为 0', () => {
    const el = buildPlainTextMeasureContent('甲。\r\n乙。', false, true)
    const blocks = Array.from(el.children) as HTMLElement[]

    expect(blocks).toHaveLength(2)
    expect(blocks[0].textContent).toBe('甲。')
    // jsdom 将无单位 0 规范为 0px
    expect(blocks[0].style.textIndent).toBe('0px')
    expect(blocks[0].style.whiteSpace).toBe('pre-wrap')
    expect(blocks[1].style.textIndent).toBe('2em')
  })

  it('firstLineIndent 关闭时全部块无缩进', () => {
    const el = buildPlainTextMeasureContent('甲。\n乙。', true, false)
    const blocks = Array.from(el.children) as HTMLElement[]
    expect(blocks.every((b) => b.style.textIndent === '0px')).toBe(true)
  })
})
