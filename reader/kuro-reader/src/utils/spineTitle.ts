/** 书脊书名的长度预算：书脊只有 34–46px 宽、170–191px 高，竖排书名放不下时必须在字数上截断，
 *  不能靠 CSS 折行——竖排折出来的「第二行」是紧贴的又一列字，会挤出窄书脊压到邻书上。
 *  汉字步进恒为 1em + 字距，所以「这根书脊放得下几个字」可以精确算出；拉丁字母按宽窄分档上界估算。 */

/** 书脊书名字号（px）与字距（em）：唯一真源，经 CSS 变量注入 .shelf-spine 配方 */
export const SPINE_TITLE_FONT_PX = 12.5;
export const SPINE_TITLE_TRACKING_EM = 0.12;

/** 书名区上下留白（px） */
const EDGE_PAD_PX = 8;
/** 书名与上端标记（收藏角标 / 在读进度线）的间距（px） */
const MARK_GAP_PX = 4;
/** 在读进度线下缘（top 7px + 高 2.5px，取整上界） */
const PROG_LINE_BOTTOM_PX = 10;
/** 收藏角标下缘（top 5px + 图标 16px） */
const FAV_ICON_BOTTOM_PX = 21;

/** 截断省略号及其竖排步进（em，按全宽上界估） */
const ELLIPSIS = '…';
const ELLIPSIS_EM = 1 + SPINE_TITLE_TRACKING_EM;

export interface SpineTitleBox {
  /** 书名区上缘内缩（px） */
  top: number;
  /** 书名区下缘内缩（px） */
  bottom: number;
}

/** 书名在书脊上的可用区：上端有收藏角标 / 进度线时让出标记的高度，书名在其下居中 */
export function spineTitleBox(has: { favorite?: boolean; reading?: boolean }): SpineTitleBox {
  const markBottom = has.favorite ? FAV_ICON_BOTTOM_PX : has.reading ? PROG_LINE_BOTTOM_PX : 0;
  return { top: Math.max(EDGE_PAD_PX, markBottom + MARK_GAP_PX), bottom: EDGE_PAD_PX };
}

/* ── 单字符竖排步进（em）── 各档取实测字宽的上界：宁可多估一个字，不许溢出 */

/** 汉字 / 假名 / 全角标点 / 注音等全宽字符：恒 1em */
const FULLWIDTH_RE =
  /[\u2e80-\u303f\u3040-\u30ff\u3100-\u312f\u3190-\u319f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\ufe10-\ufe4f\uff00-\uffef]/;
/** 弯引号在竖排里走直排字形，部分字体步进到 1.5em */
const TALL_QUOTE_RE = /[\u2018\u2019\u201c\u201d]/;
/** 谚文音节：步进略宽于 1em */
const HANGUL_RE = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
/** 窄字符：i l j t f I 与句读符号 */
const NARROW_RE = /[iljtfI.,;:!'"()[\]/|-]/;
/** 偏窄字符：a c e g r s z、数字 */
const SMALL_RE = /[acegrsz0-9?*_]/;
/** 中等字符：其余小写字母 */
const MEDIUM_RE = /[bdhknopquvxy]/;
/** 最宽字符：m w 与 @ % */
const WIDEST_RE = /[mwMW@%]/;

const EM = {
  fullwidth: 1,
  tallQuote: 1.5,
  hangul: 1.1,
  space: 0.32,
  narrow: 0.46,
  small: 0.62,
  medium: 0.72,
  /** 大写字母、&；也兜底其余文字（西里尔 / 希腊等） */
  large: 0.88,
  widest: 1.08,
} as const;

function charAdvanceEm(ch: string): number {
  if (FULLWIDTH_RE.test(ch)) return EM.fullwidth;
  if (TALL_QUOTE_RE.test(ch)) return EM.tallQuote;
  if (HANGUL_RE.test(ch)) return EM.hangul;
  if (ch === ' ') return EM.space;
  if (NARROW_RE.test(ch)) return EM.narrow;
  if (SMALL_RE.test(ch)) return EM.small;
  if (MEDIUM_RE.test(ch)) return EM.medium;
  if (WIDEST_RE.test(ch)) return EM.widest;
  return EM.large;
}

/** 书名的竖排步进（em）：逐字步进 + 每字字距 */
export function spineTitleEm(text: string): number {
  let total = 0;
  for (const ch of text) total += charAdvanceEm(ch) + SPINE_TITLE_TRACKING_EM;
  return total;
}

/** 截断后不许留在句尾的悬空字符：开括号、分隔符、空白 */
const DANGLING_RE = /[\s([{（〔［｛【「『〈《“‘'·•・,，:：、。．.\-—–_~～/\\|]/;

function normalizeTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim();
}

/** 书脊书名：放得下原样返回；放不下保留前缀 + 省略号（先削掉悬空的开括号 / 分隔符）。
 *  完整书名仍由 aria-label 与转出的封面承载。 */
export function fitSpineTitle(title: string, spineHeightPx: number, box: SpineTitleBox): string {
  const clean = normalizeTitle(title);
  if (!clean) return '';
  const capacityEm = (spineHeightPx - box.top - box.bottom) / SPINE_TITLE_FONT_PX;
  if (spineTitleEm(clean) <= capacityEm) return clean;

  const limitEm = capacityEm - ELLIPSIS_EM;
  const chars = Array.from(clean);
  let usedEm = 0;
  let end = 0;
  while (end < chars.length) {
    const nextEm = charAdvanceEm(chars[end]) + SPINE_TITLE_TRACKING_EM;
    if (usedEm + nextEm > limitEm) break;
    usedEm += nextEm;
    end++;
  }
  // 至少留一个字；再从尾部削掉悬空字符
  while (end > 1 && DANGLING_RE.test(chars[end - 1])) end--;
  return chars.slice(0, end).join('') + ELLIPSIS;
}
