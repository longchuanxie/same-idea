import { memo, useMemo, type ReactNode } from 'react';

import { splitPlainTextParagraphs, windowStartsAtParagraphStart } from '@/services/pagination/plainTextParagraphs';
import type { TextChapter } from '@/services/textContent';
import type { Annotation } from '@/types';
import { resolveAnnotationOffsets } from '@/utils/annotationAnchor';
import { getAnnotationPresentation } from '@/utils/annotationHighlight';

import { MarkdownReaderContent } from './MarkdownReaderContent';

export interface ReaderChapterArticleProps {
  chapter: TextChapter;
  chapterIndex: number;
  /** 全书批注（引用稳定即可；组件内部按章裁剪并记忆化） */
  annotations: Annotation[];
  /** 听书跟读高亮范围（章节坐标系）；非当前章传 null */
  speechRange: { start: number; end: number } | null;
  /** 是否显示章节标题（多章书才显示） */
  showTitle: boolean;
  color: string;
  firstLineIndent: boolean;
  imageFilter?: string;
  onAnnotationClick: (annotation: Annotation) => void;
}

const CHAPTER_START_OFFSET = 0;

/**
 * 按边界点把文本切段渲染：批注端点与听书范围端点并入边界集合，任一分段内命中状态一致，
 * 听书范围与批注重叠时按段嵌套（听书 span 包在批注 mark 外层），不会丢文本。
 * sourceBase = 本段文本在章节源文本中的起点；每个分段都写下 data-source-start，
 * 与 Markdown 渲染共用同一套偏移锚点契约。
 */
function renderTextWithRanges(
  text: string,
  annotations: Annotation[],
  speech: { start: number; end: number } | null,
  sourceBase: number,
  color: string,
  onAnnotationClick: (annotation: Annotation) => void
): ReactNode[] {
  const points = new Set<number>([0, text.length]);
  annotations.forEach((annotation) => {
    points.add(Math.max(0, Math.min(annotation.startOffset, text.length)));
    points.add(Math.max(0, Math.min(annotation.endOffset, text.length)));
  });
  if (speech) {
    points.add(Math.max(0, Math.min(speech.start, text.length)));
    points.add(Math.max(0, Math.min(speech.end, text.length)));
  }
  const sorted = [...points].sort((left, right) => left - right);
  const parts: ReactNode[] = [];
  for (let index = 0; index < sorted.length - 1; index += 1) {
    const segmentStart = sorted[index];
    const segmentEnd = sorted[index + 1];
    if (segmentEnd <= segmentStart) continue;
    const segmentText = text.slice(segmentStart, segmentEnd);
    const annotation = annotations.find(
      (item) => item.startOffset <= segmentStart && item.endOffset >= segmentEnd
    );
    let node: ReactNode = (
      <span key={`src-${segmentStart}`} data-source-start={sourceBase + segmentStart}>{segmentText}</span>
    );
    if (annotation) {
      const presentation = getAnnotationPresentation(annotation.style, color, annotation.id);
      node = (
        <mark
          key={`ann-${annotation.id}-${segmentStart}`}
          style={presentation.style}
          className={`transition-colors hover:opacity-80 ${presentation.className}`}
          title={annotation.note || undefined}
          onClick={(event) => {
            event.stopPropagation();
            onAnnotationClick(annotation);
          }}
        >
          {/* 包住带锚点的 span 而不是替换它：批注命中段同样必须留 [data-source-start]，
              否则在已高亮的文字上再选词会取不到偏移（与 MarkdownReaderContent 的包法一致） */}
          {node}
        </mark>
      );
    }
    if (speech && speech.start <= segmentStart && speech.end >= segmentEnd) {
      node = (
        <span key={`speech-${segmentStart}`} className="speech-reading">{node}</span>
      );
    }
    parts.push(node);
  }
  return parts;
}

/** 章内窗口 [windowStart, windowEnd) 的批注/听书渲染（窗口可以是整章，也可以是单个段落块） */
function renderRangesInWindow(
  windowContent: string,
  chapterAnnotations: Annotation[],
  speech: { start: number; end: number } | null,
  windowStart: number,
  windowEnd: number,
  color: string,
  onAnnotationClick: (annotation: Annotation) => void
): ReactNode[] {
  const windowAnnotations = chapterAnnotations
    .filter(
      (annotation) => annotation.startOffset >= 0
        && annotation.endOffset > annotation.startOffset
        && annotation.startOffset < windowEnd
        && annotation.endOffset > windowStart
    )
    .map((annotation) => ({
      ...annotation,
      startOffset: Math.max(0, annotation.startOffset - windowStart),
      endOffset: Math.min(windowContent.length, annotation.endOffset - windowStart),
    }))
    .sort((left, right) => left.startOffset - right.startOffset);
  const windowSpeech = speech
    ? (() => {
        const clippedStart = Math.max(speech.start, windowStart);
        const clippedEnd = Math.min(speech.end, windowEnd);
        return clippedEnd > clippedStart
          ? { start: clippedStart - windowStart, end: clippedEnd - windowStart }
          : null;
      })()
    : null;
  return renderTextWithRanges(windowContent, windowAnnotations, windowSpeech, windowStart, color, onAnnotationClick);
}

/**
 * 滚动模式下的整章正文（标题 + 正文 + 章级批注 + 听书高亮）。
 *
 * 记忆化是承重设计：滚动进度、UI 显隐、toast 等状态变化都会让 TextReader 整页重渲染，
 * 而整章正文是全书最重的子树（实测 4 万字章 4917 个节点、一次重渲染 ~110ms）。
 * 包成 memo 组件后，只要本章内容/批注/高亮/纸色没变，滚动时的重渲染就绕开整章 DOM。
 */
export const ReaderChapterArticle = memo(function ReaderChapterArticle({
  chapter,
  chapterIndex,
  annotations,
  speechRange,
  showTitle,
  color,
  firstLineIndent,
  imageFilter,
  onAnnotationClick,
}: ReaderChapterArticleProps) {
  const content = chapter.content;

  const chapterAnnotations = useMemo(() => annotations
    .filter((annotation) => annotation.chapterIndex === chapterIndex)
    .map((annotation) => {
      const resolved = resolveAnnotationOffsets(content, annotation);
      return resolved
        ? { ...annotation, startOffset: resolved.startOffset, endOffset: resolved.endOffset }
        : null;
    })
    .filter((annotation): annotation is Annotation => annotation !== null)
    .filter((annotation) => annotation.startOffset >= 0 && annotation.endOffset > annotation.startOffset)
    .sort((left, right) => left.startOffset - right.startOffset),
  [annotations, chapterIndex, content]);

  return (
    <div>
      {showTitle && (
        <h2 className="text-center font-bold mb-8 opacity-80">
          {chapter.title}
        </h2>
      )}
      <div
        data-reader-content
        // 纯文本缩进下沉到逐段块（与分页分支同构）
        className={chapter.markdownDocument ? 'break-words' : 'whitespace-pre-wrap break-words'}
      >
        {chapter.markdownDocument ? (
          <MarkdownReaderContent
            document={chapter.markdownDocument}
            startOffset={CHAPTER_START_OFFSET}
            endOffset={content.length}
            annotations={chapterAnnotations}
            color={color}
            firstLineIndent={firstLineIndent}
            paginated={false}
            highlightRange={speechRange}
            imageFilter={imageFilter}
            onAnnotationClick={onAnnotationClick}
          />
        ) : (
          splitPlainTextParagraphs(content, windowStartsAtParagraphStart(content, CHAPTER_START_OFFSET)).map((piece) => (
            <div
              key={piece.relativeStart}
              style={{
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                textIndent: firstLineIndent && piece.isParagraphStart ? '2em' : '0',
              }}
            >
              {renderRangesInWindow(
                piece.text,
                chapterAnnotations,
                speechRange,
                CHAPTER_START_OFFSET + piece.relativeStart,
                CHAPTER_START_OFFSET + piece.relativeEnd,
                color,
                onAnnotationClick
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
});

export default ReaderChapterArticle;
