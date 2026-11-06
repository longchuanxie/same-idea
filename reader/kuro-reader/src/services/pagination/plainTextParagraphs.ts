/**
 * 纯文本（TXT/无 MarkdownDocument 章节）的段落块拆分：段首缩进的渲染与测量共享结构。
 *
 * 背景：纯文本正文此前是「单个 pre-wrap 容器 + 容器级 text-indent:2em」——CSS 的
 * text-indent 只作用于块容器的第一格式化行，导致整页只有第一段有缩进、第 2 段起
 * 全部顶格（对话与叙述糊成一片）。修复 = 逐段块级渲染，每段独立 text-indent；
 * 分页测量侧必须构建同构 DOM（逐段块），否则页高失配正文溢出。
 *
 * 保真不变量：
 * - 窗口文本（整章或整页切片）逐字符平铺关系保持：除段间分隔符 \n（不属于任何段）
 *   与段尾单个 \r（CRLF，块级布局已承担换行）外，段文本与源串 slice 逐字符一致，
 *   data-source-start 锚点坐标系不受影响；
 * - 空行（连续 \n）渲染为单空格块：pre-wrap 下撑出一行高，与原视觉一致。
 */

export interface PlainTextPiece {
  /** 段文本：与源串 slice 一致（分隔符 \n 与段尾 \r 不在内）；空段渲染为单空格 */
  text: string;
  /** 段在窗口文本内的起始偏移（绝对偏移 = windowStart + relativeStart） */
  relativeStart: number;
  /** 段在窗口文本内的结束偏移（排他，含可能被剥除的段尾 \r——用于批注窗口裁剪取真边界） */
  relativeEnd: number;
  /** 本段是否以段首开头（段首才有 2em 首行缩进；跨页续段的首块不带） */
  isParagraphStart: boolean;
}

/** 空段占位文本：pre-wrap 下单个空格形成行盒，撑出一行高 */
export const EMPTY_PIECE_TEXT = ' ';

/**
 * 把窗口文本按 \n 拆成段落块。
 *
 * @param windowText 窗口文本（整章或整页切片；页切片与章内容逐字符平铺）
 * @param windowIsParagraphStart 窗口自身是否从段首开始——窗口起点是章首（0）
 *   或源内容中窗口前一个字符是 \n；否则窗口首块是跨页续段，不带缩进
 */
export function splitPlainTextParagraphs(windowText: string, windowIsParagraphStart: boolean): PlainTextPiece[] {
  const pieces: PlainTextPiece[] = [];
  let pieceStart = 0;
  for (let index = 0; index <= windowText.length; index += 1) {
    if (index === windowText.length || windowText[index] === '\n') {
      const raw = windowText.slice(pieceStart, index);
      // 段尾单个 \r（CRLF 文件）：剥除防块尾多出空行；批注窗口仍按 raw 边界取真值
      const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      pieces.push({
        text: text.length === 0 ? EMPTY_PIECE_TEXT : text,
        relativeStart: pieceStart,
        relativeEnd: index,
        isParagraphStart: pieces.length === 0 ? windowIsParagraphStart : true,
      });
      pieceStart = index + 1;
    }
  }
  return pieces;
}

/** 窗口是否从段首开始：窗口起点是章首（0），或源内容中前一字符是 \n */
export function windowStartsAtParagraphStart(content: string, windowStart: number): boolean {
  return windowStart === 0 || content[windowStart - 1] === '\n';
}

/**
 * 纯文本页的测量 DOM：逐段 div 结构，与渲染侧逐项同构（样式、缩进、空段占位一致）。
 * 分页不溢出的承重不变量：测量与渲染的块结构必须一字不差。
 */
export function buildPlainTextMeasureContent(
  pageText: string,
  windowIsParagraphStart: boolean,
  firstLineIndent: boolean,
): HTMLDivElement {
  const contentEl = document.createElement('div');
  for (const piece of splitPlainTextParagraphs(pageText, windowIsParagraphStart)) {
    const pieceEl = document.createElement('div');
    pieceEl.style.whiteSpace = 'pre-wrap';
    pieceEl.style.wordBreak = 'break-word';
    pieceEl.style.textIndent = firstLineIndent && piece.isParagraphStart ? '2em' : '0';
    pieceEl.textContent = piece.text;
    contentEl.appendChild(pieceEl);
  }
  return contentEl;
}
