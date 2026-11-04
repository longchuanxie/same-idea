/**
 * 听书韵律分析（本地文本层，全部引擎受益）：
 * - 对话识别：中文弯引号/直角引号/英文直引号的开闭跨块跟踪，块内引号内文本
 *   占比过半判为「对话块」——调度层据此给引擎传略高音调，与旁白区分
 * - 停顿阶梯：块尾按「段末 > 省略号/破折号 > 句末标点 > 软边界子句」取档
 *   （resolvePauseAfterMs），还原文气的呼吸（引擎无关，调度层实现）
 */

/** 中文弯引号与直角引号（开） */
const OPEN_QUOTES = '“‘『「《〈';
/** 中文弯引号与直角引号（闭）——断句边界与停顿判档都要吸收尾随闭引号 */
export const CLOSE_QUOTES = '”’』」》〉';
/** 判为对话的引号内文本占比阈值（>=）：0.4 兼顾「对话+引语短句」混排
 *  （“……”他说。→ 引号内约六成），而纯旁白夹短引语（“好的。”+长叙述）不误判 */
export const DIALOGUE_RATIO_THRESHOLD = 0.4;
/** 块尾省略号/破折号后的停顿时长（毫秒） */
export const DRAMATIC_PAUSE_MS = 600;
/** 句末标点后的停顿时长（毫秒） */
export const SENTENCE_PAUSE_MS = 300;
/** 段末（尾随换行）后的段间停顿时长（毫秒） */
export const PARAGRAPH_PAUSE_MS = 450;
/** 软边界子句（超长句按软边界收口的块尾）后的短停顿（毫秒） */
export const CLAUSE_PAUSE_MS = 120;
/** 块尾停顿特征：省略号（中/西）、破折号（双/单） */
export const PAUSE_TAIL_PATTERN = /(……|\.\.\.|\.\.|——|—)$/;
/** 软边界字符（断句的软边界集合同源）：超长句兜底切分的锚点，半角逗号断句侧要求后随空白 */
export const CLAUSE_BOUNDARY_CHARS = '，、：';
/** 句末收口特征（停顿判档用，与断句强边界集合同源）：全角句末标点 + 半角句点/冒号/问叹分号 */
export const SENTENCE_TAIL_PATTERN = /[。！？!?；;.:]$/;
/** 软边界收口特征（停顿判档用，与 CLAUSE_BOUNDARY_CHARS 同源，含半角逗号） */
export const CLAUSE_TAIL_PATTERN = /[，、,：]$/;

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

/**
 * 收集句元终点偏移（断句强边界 + 尾随闭引号吸收），升序去重。
 * 强边界：全角句末标点与省略号/破折号（无条件）；半角句点/冒号需后随空白或串尾
 * （防 3.14 / v1.2.3 / 12:30 / URL / e.g. 误切）。边界命中后吸收尾随闭引号
 * （“走。”的句元收到闭引号之后，句元不再悬挂开引号结尾）。
 */
export function collectSentenceEnds(text: string): number[] {
  const ends = new Set<number>();
  const push = (index: number | undefined, length: number) => {
    if (index == null) return;
    let end = index + length;
    while (end < text.length && CLOSE_QUOTES.includes(text[end])) end += 1;
    ends.add(end);
  };
  for (const match of text.matchAll(/[。！？!?；;]/g)) push(match.index, 1);
  for (const match of text.matchAll(/……|——/g)) push(match.index, 2);
  for (const match of text.matchAll(/\.(?=\s|$)/g)) push(match.index, 1);
  for (const match of text.matchAll(/:(?=\s|$)/g)) push(match.index, 1);
  return [...ends].sort((a, b) => a - b);
}

/**
 * 块尾停顿分档：段末（尾随换行）与标点档取 max（“……\n\n”=600 不丢戏剧档，
 * “。\n\n”=450 不丢段间档）；判档前剥去尾随空白与闭引号（与断句的闭引号吸收同源：
 * “我走了。”的句末标点在引号内）。paragraphEnd 供切分层显式传入（段末块的尾随
 * 换行可能已被空白过滤剥离，见 useSpeech 出口的段末修正）。
 */
export function resolvePauseAfterMs(text: string, paragraphEnd = /\n\s*$/.test(text)): number {
  if (!text) return paragraphEnd ? PARAGRAPH_PAUSE_MS : 0;
  let tail = text;
  for (;;) {
    const stripped = tail.replace(/[\s”’』」》〉]+$/, '');
    if (stripped === tail) break;
    tail = stripped;
  }
  if (!tail) return paragraphEnd ? PARAGRAPH_PAUSE_MS : 0;
  let pause = 0;
  if (PAUSE_TAIL_PATTERN.test(tail)) pause = DRAMATIC_PAUSE_MS;
  else if (SENTENCE_TAIL_PATTERN.test(tail)) pause = SENTENCE_PAUSE_MS;
  else if (CLAUSE_TAIL_PATTERN.test(tail)) pause = CLAUSE_PAUSE_MS;
  return paragraphEnd ? Math.max(pause, PARAGRAPH_PAUSE_MS) : pause;
}

export interface ProsodyInfo {
  /** 块主体在引号内（对话） */
  dialogue: boolean;
  /** 块尾停顿时长（毫秒，0 = 无停顿） */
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
    pauseAfterMs: resolvePauseAfterMs(chunk.text),
  }));
}
