import { memo } from 'react';

import type { MarkdownDocument } from '@/utils/markdownDocument';

import { MarkdownReaderContent } from './MarkdownReaderContent';

export interface MarkdownMeasureArticleProps {
  document: MarkdownDocument;
  color: string;
  firstLineIndent: boolean;
}

/** 测量树恒无批注：模块级常量保证引用稳定，memo 才拦得住无关重渲染 */
const NO_ANNOTATIONS: never[] = [];
const NOOP_ANNOTATION_CLICK = () => undefined;

/**
 * 分页测量用的整章离屏正文（measurementMode）。
 *
 * 记忆化是承重设计：这棵子树挂在 TextReader 的 JSX 里，而 TextReader 每翻一页、
 * 每切一次 UI 显隐都会整页重渲染——未记忆化时，4 万字章的 4917 个测量节点会在
 * 每次翻页时被整棵重建（实测单次 ~110ms）。包成 memo 后只要章文档与版式输入没变，
 * 翻页与 UI 状态变化就绕开整章测量 DOM。
 */
export const MarkdownMeasureArticle = memo(function MarkdownMeasureArticle({
  document,
  color,
  firstLineIndent,
}: MarkdownMeasureArticleProps) {
  return (
    <MarkdownReaderContent
      document={document}
      annotations={NO_ANNOTATIONS}
      color={color}
      firstLineIndent={firstLineIndent}
      paginated
      measurementMode
      onAnnotationClick={NOOP_ANNOTATION_CLICK}
    />
  );
});
