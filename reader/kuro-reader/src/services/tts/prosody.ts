/**
 * 听书韵律分析（本地文本层，全部引擎受益）：
 * - 对话识别：中文弯引号/直角引号/英文直引号的开闭跨块跟踪，块内引号内文本
 *   占比过半判为「对话块」——调度层据此给引擎传略高音调，与旁白区分
 * - 戏剧停顿：块尾省略号/破折号后追加停顿，还原文气的呼吸（引擎无关，调度层实现）
 */

/** 中文弯引号与直角引号（开） */
const OPEN_QUOTES = '“‘『「《〈';
/** 中文弯引号与直角引号（闭） */
const CLOSE_QUOTES = '”’』」》〉';
/** 判为对话的引号内文本占比阈值（>=）：0.4 兼顾「对话+引语短句」混排
 *  （“……”他说。→ 引号内约六成），而纯旁白夹短引语（“好的。”+长叙述）不误判 */
export const DIALOGUE_RATIO_THRESHOLD = 0.4;
/** 块尾省略号/破折号后的停顿时长（毫秒） */
export const DRAMATIC_PAUSE_MS = 600;
/** 块尾停顿特征：省略号（中/西）、破折号（双/单） */
export const PAUSE_TAIL_PATTERN = /(……|\.\.\.|\.\.|——|—)$/;

/** 引号开闭状态（跨句/跨块延续跟踪） */
export interface QuoteState {
  /** 直角/弯引号嵌套深度 */
  depth: number;
  /** 英文直引号翻转态 */
  straight: boolean;
}

/**
 * 推进状态扫过一段文本，返回其中「引号内」的字符数（开引号计入、闭引号不计）。
 * state 跨调用延续——按原文顺序逐段喂入即可得到连续的引号状态机。
 */
export function countQuotedChars(text: string, state: QuoteState): number {
  let count = 0;
  for (const ch of text) {
    if (OPEN_QUOTES.includes(ch)) state.depth += 1;
    else if (CLOSE_QUOTES.includes(ch)) state.depth = Math.max(0, state.depth - 1);
    else if (ch === '"') state.straight = !state.straight;
    if (state.depth > 0 || state.straight) count += 1;
  }
  return count;
}

/** 判定一段文本主体是否在引号内（对话） */
export function isDialogueText(text: string, state: QuoteState): boolean {
  return text.length > 0 && countQuotedChars(text, state) / text.length >= DIALOGUE_RATIO_THRESHOLD;
}

export interface ProsodyInfo {
  /** 块主体在引号内（对话） */
  dialogue: boolean;
  /** 块尾省略号/破折号后的停顿时长（毫秒，0 = 无停顿） */
  pauseAfterMs: number;
}

/**
 * 给分块标注韵律信息。输入须按原文顺序（引号开闭状态跨块延续）；
 * 纯函数无内部状态，每次调用从头跟踪。
 */
export function annotateProsody<T extends { text: string }>(chunks: T[]): (T & ProsodyInfo)[] {
  const state: QuoteState = { depth: 0, straight: false };
  return chunks.map((chunk) => ({
    ...chunk,
    dialogue: isDialogueText(chunk.text, state),
    pauseAfterMs: PAUSE_TAIL_PATTERN.test(chunk.text.trim()) ? DRAMATIC_PAUSE_MS : 0,
  }));
}
