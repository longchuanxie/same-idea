import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { t } from '@/i18n';
import { isNeuralSupported, resetTtsEngineSingletons, resolveEngine, type TtsEngineConfig } from '@/services/tts/engineSelector';
import { isNativeTtsAvailable } from '@/services/tts/nativeTtsEngine';
import { isPiperBusy } from '@/services/tts/piperEngine';
import { applyPolyphoneFix } from '@/services/tts/polyphone';
import {
  annotateProsody,
  CLAUSE_BOUNDARY_CHARS,
  collectSentenceEnds,
  countQuotedChars,
  DIALOGUE_RATIO_THRESHOLD,
  isDialogueText,
  PARAGRAPH_PAUSE_MS,
  PAUSE_TAIL_PATTERN,
  type ProsodyInfo,
  type QuoteState,
} from '@/services/tts/prosody';
import { isSupertonicDownloading, setSupertonicVoice } from '@/services/tts/supertonicEngine';
import { noteTtsChunkStarted, setTtsHeartbeatMissedHandler } from '@/services/tts/ttsNotification';
import { TtsCancelledError, TtsUnavailableError, type TtsEngine, type TtsEngineId } from '@/services/tts/types';
import { isWebSpeechSupported } from '@/services/tts/webSpeechEngine';
import { useAppStore } from '@/stores/useAppStore';

/** 单个语音分块上限（字符）：规避长文本单 utterance 的浏览器限制与中断问题 */
const CHUNK_MAX_LENGTH = 200;
/** 倍速档位（数值即业务语义，豁免魔数检查）——0.75/0.9 慢档：1x 原速对中文听书偏快 */
// eslint-disable-next-line no-magic-numbers
const RATES = [0.75, 0.9, 1, 1.25, 1.5, 2];
/** 默认倍速：0.9x 听书舒适档（用户裁定 2026-11-05：1x 默认偏快） */
const DEFAULT_RATE = 0.9;
/** 倍速偏好持久化（跨会话保留，免每次开 App 重调） */
const TTS_RATE_KEY = 'kuro-reader-tts-rate';
/** 读档：非法/缺省值回落默认档 */
function readStoredRate(): number {
  try {
    const stored = Number(localStorage.getItem(TTS_RATE_KEY));
    return RATES.includes(stored) ? stored : DEFAULT_RATE;
  } catch {
    return DEFAULT_RATE;
  }
}
/** 播报语言 */
const SPEECH_LANG = 'zh-CN';
/** 系统/设备类引擎起播看门狗：窗口内未收到 onStart 即判引擎哑火（部分内核对象存在却永不发声） */
const VOICE_START_WATCHDOG_MS = 8000;
/** 合成型引擎的块终态看门狗窗口（喂狗 = onDone/onError/块推进）：模型就绪后单块
 *  合成+播放的合法上界（RTF≈1 的 200 字块 ≈60s，按 1x 标定），停滞即解堵。phase 态（模型下载/
 *  管线构建/会话载入）完全豁免——那几段合法长静默由引擎自身 deadline 兜底。
 *  supertonic 180s：串行推理队列下块 N 可能排在预取后面（等合成余量 + 自身合成 + 播放），
 *  低端机 RTF 偏高时 120s 恰好贴着合法上界（零裕量），放宽 50% 留出余量 */
const ENGINE_BLOCK_WATCHDOG_MS: Partial<Record<TtsEngineId, number>> = {
  neural: 60000,
  supertonic: 180000,
  server: 60000,
};

/** 块终态看门狗窗口按语速放宽：慢档拉长音频（0.75x 下 200 字块光播放即 ≈59s，
 *  1x 标定的 60s 窗口已是负裕量，正常播放会被误杀）——窗口 ÷ 语速；快档不收窄
 *  （窗口只管终态缺席的兜底，宁宽勿误杀）。非法语速按 1x 处理 */
export function blockWatchdogWindowMs(baseMs: number, rate: number): number {
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  return Math.round(baseMs / Math.min(safeRate, 1));
}
/** poke 分级升级阈值：无 phase 态且连续 N 次心跳注入无分块推进，才 dispose+重置
 *  引擎单例（合法长下载/长构建由 phase 豁免保护，不会被误杀；轻推语义保持不变） */
const POKE_STALL_ESCALATION_THRESHOLD = 3;

/** 引擎是否处于「合法长静默」phase（模型下载/管线构建/会话载入）：
 * 此间块终态看门狗不武装、poke 不升级——由引擎级 deadline（L1/L3）兜底 */
const isEnginePhaseActive = (engine: TtsEngine | null): boolean => {
  if (!engine) return false;
  if (engine.id === 'neural') return isPiperBusy();
  if (engine.id === 'supertonic') return isSupertonicDownloading();
  return false;
};
/** 对话块的略高音调（听书朗读习惯：对话提亮、旁白沉稳；引擎侧为倍率） */
const DIALOGUE_PITCH = 1.2;
/** 短段合并豁免阈值（字）：段末块内容小于该值且与下块同为对话/旁白、相加不超上限时
 *  跨段合并（对话密集章 10-30 字短段连排的块数控制；块中 \n 保留送引擎，段间停顿
 *  交给引擎的 \n 韵律；长段独立成块享 450ms 调度段间停顿档） */
export const SHORT_PARAGRAPH_MERGE_MAX = 48;
/** 软边界贪心切分阈值系数：超长句内积累 ≥0.6×maxLength 才允许在软边界收口（防碎切） */
export const SOFT_SPLIT_MIN_RATIO = 0.6;

/** 带原文偏移的语音分块：text 恒等于 sourceText.slice(start, end)——高亮/进度链路
 *  只用 text 与偏移。dialogue/pauseAfterMs 为韵律标注（annotateProsody 产物）；
 *  speechText 为送引擎文本（多音字纠音替换 + 尾部空白恒 trim，出口恒写），speak 与
 *  prepare 统一消费（保预合成缓存命中），其余任何链路禁止引用 */
export interface SpeechChunk {
  text: string;
  start: number;
  end: number;
  dialogue?: boolean;
  pauseAfterMs?: number;
  speechText?: string;
}

/** 词保护字符（数字/英文单词中不下刀） */
const isWordChar = (ch: string | undefined) => ch != null && /[0-9A-Za-z]/.test(ch);

/** 均分兜底的切点保护：a) 切点落在组合标点（……/——）两半之间 → 退到组合标点首字符
 *  之前（块长只减不增，保住 ≤maxLength 不变式）；b) 切点两侧均为数字/字母（1926、
 *  TTS 词中）→ 向前回退到非词中位置，整段为一个词才硬切 */
function protectCutPoint(text: string, start: number, cut: number): number {
  for (;;) {
    const prev = text[cut - 1];
    if ((prev === '…' || prev === '—') && text[cut] === prev && cut - 1 > start) {
      cut -= 1;
      continue;
    }
    if (isWordChar(prev) && isWordChar(text[cut])) {
      let probe = cut;
      while (probe > start && isWordChar(text[probe - 1]) && isWordChar(text[probe])) probe -= 1;
      if (probe > start) {
        cut = probe;
        continue;
      }
      // 整段为一个词：硬切
    }
    return cut;
  }
}

interface OverlongPiece {
  start: number;
  end: number;
  /** 软边界收口的子句（可作句级对话判定）；false = 均分兜底碎片（不作句级判定） */
  clause: boolean;
}

/** 超长句三级兜底切分：①软边界贪心（，、：/半角逗号后随空白，积累 ≥0.6×maxLength
 *  才收口，防碎切）→ ②无软边界/片段仍超限则均分 → ③切点保护（组合标点/词中不下刀） */
function splitOverlongSentence(text: string, start: number, end: number, maxLength: number): OverlongPiece[] {
  const softThreshold = Math.ceil(SOFT_SPLIT_MIN_RATIO * maxLength);
  const softPieces: OverlongPiece[] = [];
  let pieceStart = start;
  for (let i = start; i < end; i++) {
    const ch = text[i];
    const isSoft = CLAUSE_BOUNDARY_CHARS.includes(ch)
      || (ch === ',' && i + 1 < end && /\s/.test(text[i + 1]));
    if (isSoft && i + 1 - pieceStart >= softThreshold) {
      softPieces.push({ start: pieceStart, end: i + 1, clause: true });
      pieceStart = i + 1;
    }
  }
  const pieces: OverlongPiece[] = [...softPieces];
  if (pieceStart < end) pieces.push({ start: pieceStart, end, clause: true });

  const result: OverlongPiece[] = [];
  for (const piece of pieces) {
    if (piece.end - piece.start <= maxLength) {
      result.push(piece);
      continue;
    }
    for (let s = piece.start; s < piece.end; ) {
      let cut = Math.min(s + maxLength, piece.end);
      if (cut < piece.end) cut = protectCutPoint(text, s, cut);
      result.push({ start: s, end: cut, clause: false });
      s = cut;
    }
  }
  return result;
}

/** 在单段文本（无硬边界）上按句边界切分并合并为不超过上限的分块，偏移相对段首。
 *  边界 = collectSentenceEnds（强边界正则＋尾随闭引号吸收）。合并约束：①块尾省略号/
 *  破折号收口（停顿特征不埋进块中）；②对话句与旁白句不混块（块级音调区分的前提；
 *  句级引号状态沿段内推进） */
function splitSegmentWithOffsets(text: string, maxLength: number): SpeechChunk[] {
  const boundaries = collectSentenceEnds(text);
  boundaries.push(text.length);

  const chunks: SpeechChunk[] = [];
  const quoteState: QuoteState = { depth: 0, straight: false };
  const emitClause = (start: number, end: number) => {
    const clause = text.slice(start, end);
    const dialogue = isDialogueText(clause, quoteState);
    const last = chunks[chunks.length - 1];
    // 戏剧停顿收口 + 对话/旁白不混块
    const lastSealedByPause = last != null && PAUSE_TAIL_PATTERN.test(last.text);
    const lastIsDialogue = last != null && last.text.length > 0
      && countQuotedChars(last.text, { depth: 0, straight: false }) / last.text.length >= DIALOGUE_RATIO_THRESHOLD;
    if (last && !lastSealedByPause && lastIsDialogue === dialogue && last.text.length + clause.length <= maxLength) {
      // 与前一分块合并（分块在原文上天然相邻，偏移直接延展）
      chunks[chunks.length - 1] = { text: text.slice(last.start, end), start: last.start, end };
    } else {
      chunks.push({ text: clause, start, end });
    }
  };

  let cursor = 0;
  for (const boundary of boundaries) {
    if (boundary <= cursor) continue;
    if (boundary - cursor > maxLength) {
      // 超长句三级兜底：软边界子句照常进合并流（引号状态按子句推进）；
      // 均碎片不作句级判定，仅推进引号状态
      for (const piece of splitOverlongSentence(text, cursor, boundary, maxLength)) {
        if (piece.clause) emitClause(piece.start, piece.end);
        else {
          countQuotedChars(text.slice(piece.start, piece.end), quoteState);
          chunks.push({ text: text.slice(piece.start, piece.end), start: piece.start, end: piece.end });
        }
      }
    } else {
      emitClause(cursor, boundary);
    }
    cursor = boundary;
  }
  return chunks;
}

/**
 * 切分出口收尾（块数与段间停顿的两全：合并优先，长段后切）：
 * 分块主体仍按旧合并流产出（对话密集章块数天然与现状一致），段落结构在出口处理——
 * ①长段不混块：块内跨越的段边界若属于长段（内容 ≥SHORT_PARAGRAPH_MERGE_MAX），
 *   在该段边界处切开，长段独立成块享 450ms 调度段间停顿档；
 * ②韵律重标注 + 段末停顿档修正（段末块的尾随 \n 可能被空白过滤剥离——对话段末块
 *   常见——由「块尾与下块之间被过滤的空白含 \n」补判）；
 * ③短段合并豁免：段末短段与下块 dialogue 相同、相加 ≤maxLength → 跨段合并，块中 \n
 *   保留送引擎（段间停顿交给引擎的 \n 韵律；块文本用原文切片拼接，维持
 *   text === slice(start,end) 不变式）；
 * ④speechText 恒写（多音字纠音替换 + 尾部空白恒 trim，与词条命中与否解耦——防段末
 *   块 \n 送引擎与调度段间停顿双重叠加的行为不确定）。
 */
function finalizeSpeechChunks(
  sourceText: string,
  baseChunks: SpeechChunk[],
  maxLength: number,
  paragraphBreaks: number[]
): SpeechChunk[] {
  /** 段边界 b 之前那一段的内容长度（不含段尾换行） */
  const paragraphContentBefore = (b: number): number => {
    let paragraphStart = 0;
    for (const breakAt of paragraphBreaks) {
      if (breakAt >= b) break;
      paragraphStart = breakAt;
    }
    return sourceText.slice(paragraphStart, b).replace(/\n+$/, '').length;
  };
  /** 块是否以段末收尾：块尾携带 \n、块尾与下块之间被过滤的空白含 \n、或下块以 \n 起头
   *  （合并优先的切分下，段尾换行常被吸收为下块块首而非独立空白块） */
  const endsParagraph = (chunk: SpeechChunk, next: SpeechChunk | undefined): boolean => {
    if (chunk.text.endsWith('\n')) return true;
    if (next == null) return /\n/.test(sourceText.slice(chunk.end));
    return sourceText.slice(chunk.end, next.start).includes('\n') || next.text.startsWith('\n');
  };

  // ① 长段不混块：块内跨越的长段边界处切开（短段边界保留在块中）
  const pieces: SpeechChunk[] = [];
  for (const chunk of baseChunks) {
    let pieceStart = chunk.start;
    for (const breakAt of paragraphBreaks) {
      if (breakAt <= pieceStart) continue;
      if (breakAt >= chunk.end) break;
      if (paragraphContentBefore(breakAt) < SHORT_PARAGRAPH_MERGE_MAX) continue;
      pieces.push({ start: pieceStart, end: breakAt, text: sourceText.slice(pieceStart, breakAt) });
      pieceStart = breakAt;
    }
    if (chunk.end > pieceStart) {
      pieces.push({ start: pieceStart, end: chunk.end, text: sourceText.slice(pieceStart, chunk.end) });
    }
  }

  // ② 韵律标注必须在出口重做（切块改变了块边界，引号状态沿原文顺序跨块跟踪）
  const annotated = annotateProsody(pieces);
  for (let i = 0; i < annotated.length; i++) {
    if (endsParagraph(annotated[i], annotated[i + 1])) {
      annotated[i] = { ...annotated[i], pauseAfterMs: Math.max(annotated[i].pauseAfterMs, PARAGRAPH_PAUSE_MS) };
    }
  }

  // ③ 短段合并豁免链：上一源块以短段收尾且与下块 dialogue 相同、累计不超上限 → 跨段合并
  const merged: (SpeechChunk & ProsodyInfo)[] = [];
  let i = 0;
  while (i < annotated.length) {
    let current = annotated[i];
    i += 1;
    for (;;) {
      if (i >= annotated.length) break;
      if (!endsParagraph(annotated[i - 1], annotated[i])) break;
      if (paragraphContentBefore(annotated[i - 1].end) >= SHORT_PARAGRAPH_MERGE_MAX) break;
      if (annotated[i - 1].dialogue !== annotated[i].dialogue) break;
      if (annotated[i].end - current.start > maxLength) break;
      current = {
        ...current,
        end: annotated[i].end,
        text: sourceText.slice(current.start, annotated[i].end),
        pauseAfterMs: annotated[i].pauseAfterMs,
      };
      i += 1;
    }
    merged.push(current);
  }

  // ④ speechText 恒写
  return merged.map((chunk) => ({ ...chunk, speechText: applyPolyphoneFix(chunk.text).replace(/\s+$/, '') }));
}

/**
 * 在原文上按句边界切分并合并为不超过上限的分块，同时记录每个分块在原文中的精确偏移。
 * 与 splitSpeechChunks 的差异：不做空白归一，保证 offset 与原文逐字符对应（供听书范围高亮定位）。
 * breakOffsets（相对本文本的偏移）是额外硬边界：分块永不横跨边界——分页阅读时传入各页
 * 起点，使「分块起点所在页」随播报实时推进，跟读翻页恰在新页文字起读的瞬间触发。
 * 段落结构由出口收尾处理：长段不混块（段间停顿锚点一次到位），短段连排保持合并（块数
 * 与现状一致），段末块挂 450ms 调度段间停顿档。
 */
export function splitSpeechChunksWithOffsets(
  text: string,
  maxLength = CHUNK_MAX_LENGTH,
  breakOffsets: number[] = []
): SpeechChunk[] {
  if (!text.trim()) return [];
  const paragraphBreaks: number[] = [];
  for (const match of text.matchAll(/\n+/g)) {
    if (match.index != null) paragraphBreaks.push(match.index + match[0].length);
  }
  const breaks = [...new Set(breakOffsets)]
    .filter((offset) => Number.isInteger(offset) && offset > 0 && offset < text.length)
    .sort((a, b) => a - b);

  const chunks: SpeechChunk[] = [];
  let segmentStart = 0;
  for (const breakAt of breaks) {
    if (breakAt > segmentStart) {
      for (const chunk of splitSegmentWithOffsets(text.slice(segmentStart, breakAt), maxLength)) {
        chunks.push({ text: chunk.text, start: segmentStart + chunk.start, end: segmentStart + chunk.end });
      }
      segmentStart = breakAt;
    }
  }
  for (const chunk of splitSegmentWithOffsets(text.slice(segmentStart), maxLength)) {
    chunks.push({ text: chunk.text, start: segmentStart + chunk.start, end: segmentStart + chunk.end });
  }
  return finalizeSpeechChunks(text, chunks.filter((chunk) => chunk.text.trim()), maxLength, paragraphBreaks);
}

/** 兼容导出：仅需要分块文本时的旧接口 */
export function splitSpeechChunks(text: string, maxLength = CHUNK_MAX_LENGTH): string[] {
  return splitSpeechChunksWithOffsets(text, maxLength).map((chunk) => chunk.text);
}

export interface SpeechController {
  supported: boolean;
  speaking: boolean;
  paused: boolean;
  rate: number;
  /** 当前正在播报的分块下标（未播报时为 null） */
  currentIndex: number | null;
  /** 当前分块在传入文本中的偏移范围（未播报时为 null） */
  currentChunkRange: { start: number; end: number } | null;
  /** 当前会话的分块总数（供进度比例兜底） */
  chunkCount: number;
  /** 当前引擎显示名（播报中非空） */
  engineLabel: string;
  /** 合成进行中（神经网络/服务端引擎的合成耗时可见） */
  synthesizing: boolean;
  /** 从 text 起播；baseOffset 为 text 首字符在章节坐标系中的偏移；breakOffsets 为相对
   *  text 的硬边界（分页模式下各页起点），分块不跨界以便跟读翻页即时触发 */
  start: (text: string, baseOffset?: number, breakOffsets?: number[]) => void;
  stop: () => void;
  pause: () => void;
  resume: () => void;
  cycleRate: () => void;
  /** 重新解析当前设置的引擎并按需热切换（下载完成事件驱动临时引擎 → 真引擎） */
  refreshEngine: () => void;
}

/**
 * 听书播报编排器：分块队列 × 可插拔 TTS 引擎。
 * - 章节文本按句分块顺序播报，天然规避单 utterance 长度限制
 * - 引擎由 useAppStore 的 ttsEngine 设置解析（engineSelector），播报中切换设置会从当前分块续播
 * - 流水线：当前分块起播时即预合成下一分块（prepare），合成型引擎的解析耗时藏进播放时长里
 * - 会话令牌：stop/倍速切换后，旧分块的回调不再推进队列
 * - 块尾停顿（prosody 阶梯）随倍速缩放；停顿窗口内的暂停由 pendingAdvance 接管、resume 补推
 * - onFinished 仅在全部分块自然播完时触发（用于自动续播下一章）；引擎失败经 onError 上报
 * - currentChunkRange 叠加 baseOffset 后即「章节坐标系」的播报范围，供正文范围高亮跟读
 */
export function useSpeech(
  onFinished?: () => void,
  onError?: (message: string) => void,
  onNotice?: (message: string) => void
): SpeechController {
  const ttsEngineSetting = useAppStore((state) => state.settings.ttsEngine);
  const ttsServerUrl = useAppStore((state) => state.settings.ttsServerUrl);
  const ttsServerModel = useAppStore((state) => state.settings.ttsServerModel);
  const ttsServerVoice = useAppStore((state) => state.settings.ttsServerVoice);
  const ttsSupertonicVoice = useAppStore((state) => state.settings.ttsSupertonicVoice);

  // 神经网络引擎在任何浏览器可用：无 Web Speech 的环境也视为支持（auto 链会落到神经网络）
  const supported = isWebSpeechSupported() || isNativeTtsAvailable() || isNeuralSupported();
  const [speaking, setSpeaking] = useState(false);
  const [paused, setPaused] = useState(false);
  const [rate, setRate] = useState(readStoredRate);
  const [currentIndex, setCurrentIndex] = useState<number | null>(null);
  const [currentChunkRange, setCurrentChunkRange] = useState<{ start: number; end: number } | null>(null);
  const [chunkCount, setChunkCount] = useState(0);
  const [engineLabel, setEngineLabel] = useState('');
  const [synthesizing, setSynthesizing] = useState(false);

  const sessionRef = useRef(0);
  const chunksRef = useRef<SpeechChunk[]>([]);
  const indexRef = useRef(0);
  const rateRef = useRef(readStoredRate());
  const baseOffsetRef = useRef(0);
  const engineRef = useRef<TtsEngine | null>(null);
  const speakingRef = useRef(false);
  const pausedRef = useRef(false);
  /** 系统/设备类引擎的起播看门狗定时器 */
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 合成型引擎的块终态看门狗定时器（phase 态不武装） */
  const blockWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 块尾停顿（句读/段间/戏剧阶梯）的延迟推进定时器 */
  const pauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** poke 分级升级计数：无 phase 时连续无推进的心跳注入次数（有推进即清零） */
  const pokeStallRef = useRef(0);
  /** 上次 poke 时的分块下标（判推进） */
  const pokeIndexRef = useRef(0);
  /** 神经网络兜底每会话至多一次，防失败引擎与兜底引擎互相拉扯 */
  const fallbackTriedRef = useRef(false);
  /** 暂停期间调过倍速：resume 时以新倍速重播当前块 */
  const pendingRateRestartRef = useRef(false);
  /** 停顿窗口内暂停：挂起的推进由 pause 接管，resume 时补推下一块（引擎无可恢复对象） */
  const pendingAdvanceRef = useRef(false);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;
  const speakNextRef = useRef<() => void>(() => undefined);

  const haltWithError = useCallback((message: string) => {
    speakingRef.current = false;
    pausedRef.current = false;
    setSpeaking(false);
    setPaused(false);
    setCurrentIndex(null);
    setCurrentChunkRange(null);
    setChunkCount(0);
    setSynthesizing(false);
    onErrorRef.current?.(message);
  }, []);

  const clearVoiceWatchdog = useCallback(() => {
    if (watchdogRef.current != null) {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
    if (blockWatchdogRef.current != null) {
      clearTimeout(blockWatchdogRef.current);
      blockWatchdogRef.current = null;
    }
    // 停顿延迟推进同属「旧会话的挂起回调」：换代/停止路径与本看门狗完全同站点，一并清
    if (pauseTimerRef.current != null) {
      clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
  }, []);

  /** 当前引擎哑火/失败后的兜底：换神经网络引擎从当前分块续播，并以 notice 告知换挡原因 */
  const tryNeuralFallback = useCallback((notice: string): boolean => {
    if (fallbackTriedRef.current) return false;
    const setting = useAppStore.getState().settings.ttsEngine;
    // 显式指定神经网络/自定义服务时不兜底：用户在调这两者，失败应如实上报
    if (setting === 'neural' || setting === 'server') return false;
    if (engineRef.current?.id === 'neural') return false;
    fallbackTriedRef.current = true;
    sessionRef.current += 1;
    clearVoiceWatchdog();
    engineRef.current?.cancel();
    engineRef.current = resolveEngine({ engine: 'neural', serverUrl: '', serverModel: '', serverVoice: '' });
    setEngineLabel(engineRef.current.label);
    onNoticeRef.current?.(notice);
    speakNextRef.current();
    return true;
  }, [clearVoiceWatchdog]);

  /** 合成型引擎的块终态看门狗（喂狗 = onDone/onError/块推进；phase 态不武装）：
   *  模型就绪后单块停滞超窗 → 重置引擎单例解堵死队列，auto 语境换神经网络续播、
   *  显式引擎如实上报（与 8s 起播看门狗的分工：那个管「起播无声」，这个管「终态缺席」） */
  const armBlockWatchdog = useCallback((session: number) => {
    const engine = engineRef.current;
    if (engine == null) return;
    const baseWindowMs = ENGINE_BLOCK_WATCHDOG_MS[engine.id];
    if (baseWindowMs == null || isEnginePhaseActive(engine)) return;
    const windowMs = blockWatchdogWindowMs(baseWindowMs, rateRef.current);
    const onExpire = () => {
      blockWatchdogRef.current = null;
      if (sessionRef.current !== session) return;
      // phase 豁免到点复查：布防时不在 phase、此后才进入合法长静默（惰性建会话/补下载）
      // 时只在布防点查一次会误杀——顺延一个窗口，终态仍由引擎自身 deadline 兜底
      if (isEnginePhaseActive(engine)) {
        blockWatchdogRef.current = setTimeout(onExpire, windowMs);
        return;
      }
      clearVoiceWatchdog();
      resetTtsEngineSingletons();
      if (tryNeuralFallback(t('「{{label}}」长时间无响应，已改用神经网络朗读', { label: engine.label }))) return;
      haltWithError(t('「{{label}}」长时间无响应，请换用其他发音引擎', { label: engine.label }));
    };
    blockWatchdogRef.current = setTimeout(onExpire, windowMs);
  }, [clearVoiceWatchdog, tryNeuralFallback, haltWithError]);

  const speakNext = useCallback(() => {
    const session = sessionRef.current;
    const engine = engineRef.current;
    if (indexRef.current >= chunksRef.current.length) {
      speakingRef.current = false;
      pausedRef.current = false;
      setSpeaking(false);
      setPaused(false);
      setCurrentIndex(null);
      setCurrentChunkRange(null);
      setChunkCount(0);
      setSynthesizing(false);
      onFinishedRef.current?.();
      return;
    }
    setCurrentIndex(indexRef.current);
    const chunk = chunksRef.current[indexRef.current];
    setCurrentChunkRange({
      start: baseOffsetRef.current + chunk.start,
      end: baseOffsetRef.current + chunk.end,
    });
    setSynthesizing(true);
    // 原生看门狗心跳：锁屏数分钟后 Chromium 挂起 WebView 任务队列，分块链死在
    // 半途（服务/wakelock 健在）；每块起播上报，超时由原生注入恢复回调踹活调度
    noteTtsChunkStarted();
    clearVoiceWatchdog();
    // 系统/设备类引擎起播无声（部分内核对象存在却永不回调）时兜底换引擎，避免听书卡死转圈
    if (engine?.id === 'system' || engine?.id === 'native') {
      watchdogRef.current = setTimeout(() => {
        if (sessionRef.current !== session) return;
        engineRef.current?.cancel();
        if (tryNeuralFallback(t('「{{label}}」长时间无响应，已改用神经网络朗读', { label: engine.label }))) return;
        haltWithError(t('「{{label}}」长时间无响应，请换用其他发音引擎', { label: engine.label }));
      }, VOICE_START_WATCHDOG_MS);
    }
    armBlockWatchdog(session);
    // 送引擎文本 = speechText（多音字纠音替换 + 恒 trim）：speak 与 prepare 必须同一
    // 表达式（piper/server/supertonic 的预合成缓存按精确文本匹配，失配即缓存浪费）
    const speechText = chunk.speechText ?? chunk.text;
    engine?.speak(speechText, {
      rate: rateRef.current,
      lang: SPEECH_LANG,
      // 对话块略高音调（设置实时读：播放中开关立即生效，不重建 speakNext）
      pitch: chunk.dialogue && useAppStore.getState().settings.ttsDialogueProsody ? DIALOGUE_PITCH : undefined,
    }, {
      onStart: clearVoiceWatchdog,
      onDone: () => {
        if (sessionRef.current !== session) return;
        clearVoiceWatchdog();
        indexRef.current += 1;
        setSynthesizing(false);
        // 块尾停顿（句读/段间/戏剧阶梯）：停顿随倍速缩放，节奏与内容速度同频
        const pauseFor = Math.round((chunk.pauseAfterMs ?? 0) / rateRef.current);
        if (pauseFor > 0) {
          pauseTimerRef.current = setTimeout(() => {
            pauseTimerRef.current = null;
            if (sessionRef.current !== session) return;
            speakNext();
          }, pauseFor);
          return;
        }
        speakNext();
      },
      onError: (error) => {
        if (sessionRef.current !== session) return;
        clearVoiceWatchdog();
        setSynthesizing(false);
        if (error instanceof TtsCancelledError) return;
        // 系统语音引擎终态不可用（设备未装/未启用 TTS 引擎）:出路文案换神经网络续播
        if (error instanceof TtsUnavailableError) {
          if (tryNeuralFallback(t('本机没有可用的系统语音引擎，已改用神经网络朗读；安装系统语音引擎后可在发音引擎设置切回'))) return;
          haltWithError(error.message);
          return;
        }
        if (tryNeuralFallback(t('「{{arg1}}」朗读失败，已改用神经网络朗读', { arg1: engine?.label ?? t('当前引擎') }))) return;
        haltWithError(error.message || t('语音播报失败'));
      },
    });
    // 当前分块起播的同时后台预合成下一分块（神经网络/服务端引擎实现），消除块间解析间隙
    const nextChunk = chunksRef.current[indexRef.current + 1];
    if (nextChunk) engine?.prepare?.(nextChunk.speechText ?? nextChunk.text, { rate: rateRef.current, lang: SPEECH_LANG });
  }, [clearVoiceWatchdog, tryNeuralFallback, haltWithError, armBlockWatchdog]);
  speakNextRef.current = speakNext;

  const start = useCallback(
    (text: string, baseOffset = 0, breakOffsets?: number[]) => {
      if (!supported) return;
      sessionRef.current += 1;
      fallbackTriedRef.current = false;
      pendingAdvanceRef.current = false;
      pokeStallRef.current = 0;
      pokeIndexRef.current = 0;
      setSupertonicVoice(ttsSupertonicVoice);
      const engine = resolveEngine({
        engine: ttsEngineSetting,
        serverUrl: ttsServerUrl,
        serverModel: ttsServerModel,
        serverVoice: ttsServerVoice,
      });
      engineRef.current?.cancel();
      engineRef.current = engine;
      setEngineLabel(engine.label);
      chunksRef.current = splitSpeechChunksWithOffsets(text, CHUNK_MAX_LENGTH, breakOffsets);
      indexRef.current = 0;
      baseOffsetRef.current = baseOffset;
      setChunkCount(chunksRef.current.length);
      if (chunksRef.current.length === 0) {
        speakingRef.current = false;
        setSpeaking(false);
        setCurrentIndex(null);
        setCurrentChunkRange(null);
        return;
      }
      speakingRef.current = true;
      pausedRef.current = false;
      setSpeaking(true);
      setPaused(false);
      // 原生看门狗超时注入的恢复回调：会话令牌换代拦下挂起中的旧回调，取消
      // 挂死的引擎调用，从当前分块重播（调度链被 Chromium 挂起的标准恢复路径）；
      // 暂停/已停态返回 false 让原生撤看门狗（暂停过夜不空转注入）。
      // poke 分级：默认轻推（v1.36/v1.37 语义不变）；仅当无 phase 态（合法长下载/
      // 长构建豁免）且连续 ≥3 次注入无分块推进时，升级为重置引擎单例——死队列
      // （串行队列队头永挂的单例）只有换实例才能解堵，且不误杀进行中的下载
      setTtsHeartbeatMissedHandler(() => {
        if (!speakingRef.current || pausedRef.current) return false;
        const phaseActive = isEnginePhaseActive(engineRef.current);
        if (phaseActive) {
          pokeStallRef.current = 0;
        } else if (indexRef.current === pokeIndexRef.current) {
          pokeStallRef.current += 1;
        } else {
          pokeStallRef.current = 0;
          pokeIndexRef.current = indexRef.current;
        }
        sessionRef.current += 1;
        if (!phaseActive && pokeStallRef.current >= POKE_STALL_ESCALATION_THRESHOLD) {
          pokeStallRef.current = 0;
          resetTtsEngineSingletons();
          const settings = useAppStore.getState().settings;
          const engine = resolveEngine({
            engine: settings.ttsEngine,
            serverUrl: settings.ttsServerUrl,
            serverModel: settings.ttsServerModel,
            serverVoice: settings.ttsServerVoice,
          });
          engineRef.current?.cancel();
          engineRef.current = engine;
          setEngineLabel(engine.label);
          // 死里逃生的会话：新引擎重新获得一次哑火兜底机会
          fallbackTriedRef.current = false;
          onNoticeRef.current?.(t('「{{label}}」长时间无响应，已重置语音引擎重试', { label: engineRef.current?.label ?? t('当前引擎') }));
        } else {
          engineRef.current?.cancel();
        }
        speakNext();
        return true;
      });
      speakNext();
    },
    [supported, ttsEngineSetting, ttsServerUrl, ttsServerModel, ttsServerVoice, ttsSupertonicVoice, speakNext]
  );

  const stop = useCallback(() => {
    if (!supported) return;
    sessionRef.current += 1;
    setTtsHeartbeatMissedHandler(null);
    engineRef.current?.cancel();
    clearVoiceWatchdog();
    speakingRef.current = false;
    pausedRef.current = false;
    pendingRateRestartRef.current = false;
    pendingAdvanceRef.current = false;
    pokeStallRef.current = 0;
    setSpeaking(false);
    setPaused(false);
    setCurrentIndex(null);
    setCurrentChunkRange(null);
    setChunkCount(0);
    setSynthesizing(false);
  }, [supported, clearVoiceWatchdog]);

  const pause = useCallback(() => {
    if (!supported || !speakingRef.current || pausedRef.current) return;
    // 停顿窗口内暂停：上一块已播完、引擎无可暂停对象，定时器到点会照常起播下一块
    // （UI 暂停但朗读继续）——接管挂起定时器，resume 时补推
    if (pauseTimerRef.current != null) {
      clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
      pendingAdvanceRef.current = true;
    }
    // 块终态看门狗随暂停解除：暂停期无终态是合法状态（恢复时重武装）
    if (blockWatchdogRef.current != null) {
      clearTimeout(blockWatchdogRef.current);
      blockWatchdogRef.current = null;
    }
    engineRef.current?.pause();
    pausedRef.current = true;
    setPaused(true);
  }, [supported]);

  const resume = useCallback(() => {
    if (!supported || !pausedRef.current) return;
    pausedRef.current = false;
    setPaused(false);
    // 停顿窗口内暂停的补推：直接推进下一块（引擎无可恢复对象，不走 engine.resume；
    // speakNext 内部自带心跳上报；推进即用新倍速，窗口内切过倍速也不必重播）
    if (pendingAdvanceRef.current) {
      pendingAdvanceRef.current = false;
      pendingRateRestartRef.current = false;
      speakNext();
      return;
    }
    // 恢复即重新武装看门狗心跳：暂停期回调已让原生撤哨，而普通 resume
    // 不经 speakNext，锁屏挂起后的断链兜底不能留空窗
    noteTtsChunkStarted();
    if (pendingRateRestartRef.current) {
      // 暂停期间调过倍速：以新倍速重播当前块（原生引擎 resume 本就会从头重播，
      // 显式重建还能让 blob 引擎的旧倍速音频不再续播）
      pendingRateRestartRef.current = false;
      sessionRef.current += 1;
      engineRef.current?.cancel();
      speakNext();
      return;
    }
    engineRef.current?.resume();
    // 普通恢复不经 speakNext：块终态看门狗在此重武装（窗口自恢复点重新计）
    armBlockWatchdog(sessionRef.current);
  }, [supported, speakNext, armBlockWatchdog]);

  const cycleRate = useCallback(() => {
    const next = RATES[(RATES.indexOf(rateRef.current) + 1) % RATES.length];
    rateRef.current = next;
    setRate(next);
    // 偏好落盘：下次开 App 直接续用（非法环境静默容忍）
    try { localStorage.setItem(TTS_RATE_KEY, String(next)); } catch { /* 私隐模式等 */ }
    // 暂停中调倍速：不出声（原实现会立刻开播但 UI 仍显示暂停）；标记后由
    // resume 以新倍速重播当前块（停顿窗口内暂停时由补推路径直接以新倍速推进）
    if (pausedRef.current) {
      pendingRateRestartRef.current = true;
      return;
    }
    // 倍速对当前播报不生效：取消当前块并以新倍速重启。合成结果与倍速无关的引擎
    // （piper）实现 setRate 直播放变速——当前块零重推理，块尾停顿档随新倍速缩放
    if (speakingRef.current) {
      if (engineRef.current?.setRate?.(next)) return;
      sessionRef.current += 1;
      engineRef.current?.cancel();
      speakNext();
    }
  }, [speakNext]);

  // 播报中切换引擎/服务配置：取消当前块，换引擎从当前分块续播
  const ttsConfigRef = useRef<TtsEngineConfig>({
    engine: ttsEngineSetting,
    serverUrl: ttsServerUrl,
    serverModel: ttsServerModel,
    serverVoice: ttsServerVoice,
  });
  ttsConfigRef.current = {
    engine: ttsEngineSetting,
    serverUrl: ttsServerUrl,
    serverModel: ttsServerModel,
    serverVoice: ttsServerVoice,
  };
  /** Supertonic 音色切换检测（配置 effect 内比对，播放中热切） */
  const prevSupertonicVoiceRef = useRef(ttsSupertonicVoice);
  useEffect(() => {
    if (!speakingRef.current) return;
    // Supertonic 音色热切换：换 embedding 不换引擎实例，取消当前块以新音色续播
    if (ttsSupertonicVoice !== prevSupertonicVoiceRef.current) {
      prevSupertonicVoiceRef.current = ttsSupertonicVoice;
      setSupertonicVoice(ttsSupertonicVoice);
      if (engineRef.current?.id === 'supertonic') {
        sessionRef.current += 1;
        engineRef.current.cancel();
        speakNext();
        return;
      }
    }
    const engine = resolveEngine(ttsConfigRef.current);
    // 同引擎不重启：单例按身份比对；server 按配置签名比对——播放中在服务地址/
    // 模型/音色输入框敲键只在配置真正变化时重启（同值/无关字段不逐键全量重播）
    const unchanged = engine.id === engineRef.current?.id
      && (engine.id !== 'server'
        || (engine as { configKey?: string }).configKey === (engineRef.current as { configKey?: string } | null)?.configKey);
    if (unchanged) return;
    sessionRef.current += 1;
    // 用户手动换引擎：新引擎重新获得一次哑火兜底机会
    fallbackTriedRef.current = false;
    engineRef.current?.cancel();
    engineRef.current = engine;
    setEngineLabel(engine.label);
    pausedRef.current = false;
    setPaused(false);
    // 停顿窗口标志随换引擎作废：新引擎从当前块续播，resume 不得再补推旧窗口
    pendingAdvanceRef.current = false;
    speakNext();
  }, [ttsEngineSetting, ttsServerUrl, ttsServerModel, ttsServerVoice, ttsSupertonicVoice, speakNext]);

  /** 临时引擎热切回真引擎（下载/构建完成后由进度事件驱动）：模型就绪前 neural/
   *  supertonic 设置解析为 auto 链临时引擎，进度 100 时调用本方法重解析——复用
   *  配置 effect 的重启路径（从当前块续播），兑现「完成后自动切换」承诺 */
  const refreshEngine = useCallback(() => {
    if (!speakingRef.current) return;
    const settings = useAppStore.getState().settings;
    const engine = resolveEngine({
      engine: settings.ttsEngine,
      serverUrl: settings.ttsServerUrl,
      serverModel: settings.ttsServerModel,
      serverVoice: settings.ttsServerVoice,
    });
    const unchanged = engine.id === engineRef.current?.id
      && (engine.id !== 'server'
        || (engine as { configKey?: string }).configKey === (engineRef.current as { configKey?: string } | null)?.configKey);
    if (unchanged) return;
    sessionRef.current += 1;
    fallbackTriedRef.current = false;
    engineRef.current?.cancel();
    engineRef.current = engine;
    setEngineLabel(engine.label);
    pausedRef.current = false;
    setPaused(false);
    pendingAdvanceRef.current = false;
    speakNext();
  }, [speakNext]);

  // 卸载时停止播报，避免离开阅读器后仍在朗读
  useEffect(() => {
    return () => {
      setTtsHeartbeatMissedHandler(null);
      engineRef.current?.dispose();
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      if (watchdogRef.current != null) {
        clearTimeout(watchdogRef.current);
        watchdogRef.current = null;
      }
      if (blockWatchdogRef.current != null) {
        clearTimeout(blockWatchdogRef.current);
        blockWatchdogRef.current = null;
      }
      if (pauseTimerRef.current != null) {
        clearTimeout(pauseTimerRef.current);
        pauseTimerRef.current = null;
      }
    };
  }, []);

  // 返回稳定引用：消费方（如章节切换 effect）可安全将其列入依赖
  return useMemo(
    () => ({
      supported,
      speaking,
      paused,
      rate,
      currentIndex,
      currentChunkRange,
      chunkCount,
      engineLabel,
      synthesizing,
      start,
      stop,
      pause,
      resume,
      cycleRate,
      refreshEngine,
    }),
    [supported, speaking, paused, rate, currentIndex, currentChunkRange, chunkCount, engineLabel, synthesizing, start, stop, pause, resume, cycleRate, refreshEngine]
  );
}
