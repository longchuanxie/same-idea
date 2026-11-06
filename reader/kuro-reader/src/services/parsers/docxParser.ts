/**
 * DOCX（Office Open XML 文字文档）导入期解析器：mammoth convertToHtml 转
 * HTML 后复用 XHTML→Markdown 转换器抽语义 Markdown，Heading 1/2 拆章给书架的
 * 章节数与字数统计，第一张内嵌图作封面候选（无图则空 Blob，同 EPUB 封面失败
 * 兜底）。阅读期走 docxContent 的保真管线（Markdown + 图片 object URL），与
 * 本解析器产物无关。
 */

import { convertDocxToMarkdown, DOCX_MIME } from '@/services/docxContent'
import { extractTitleFromFilename, splitMarkdownIntoChapters } from '@/services/parsers/utils'

import type { BookParser, ParsedBook, ParsedTextBook, ParserProgressCallback } from './types'

const PROGRESS = {
  START: 5,
  BUFFER_READ: 15,
  CONVERTED: 60,
  CHAPTERS_EXTRACTED: 90,
} as const;

/** 伪单调进度参数：转换期间 timer 渐进的间隔与渐近上限（comicArchiveParser 同型） */
const PROGRESS_DURING_STREAM_CAP = 85;
const STREAM_PROGRESS_TICK_MS = 300;
/** 每次 tick 的进度步进（渐近上限曲线） */
const PROGRESS_TICK_STEP = 2;
/** 流式终值 */
const PROGRESS_COMPLETE = 100;

const DOCX_FILE_PATTERN = /\.docx$/i;

export function isDocxFile(name: string): boolean {
  return DOCX_FILE_PATTERN.test(name);
}

export class DocxParser implements BookParser {
  canParse(input: { name: string }): boolean {
    return isDocxFile(input.name);
  }

  async parse(file: File, onProgress?: ParserProgressCallback): Promise<ParsedBook> {
    onProgress?.(PROGRESS.BUFFER_READ);
    const arrayBuffer = await file.arrayBuffer();
    const textFile = new Blob([arrayBuffer], { type: DOCX_MIME });

    onProgress?.(PROGRESS.CONVERTED);
    // 损坏包/非 docx zip 先验：mammoth 打不开在此抛错（「不是有效的 Word 文档」类）
    const { markdown, firstImageBlob } = await convertDocxToMarkdown(
      arrayBuffer,
      'discard',
      true
    );

    const parsedChapters = splitMarkdownIntoChapters(markdown);
    onProgress?.(PROGRESS.CHAPTERS_EXTRACTED);

    // 空书防损坏判例（comicArchiveParser：无产物抛错，避免 0 字节封面默写入库）
    if (parsedChapters.length === 0) {
      throw new Error('DOCX 内容为空');
    }

    const result: ParsedTextBook = {
      format: 'text',
      title: extractTitleFromFilename(file.name),
      coverBlob: firstImageBlob ?? new Blob(),
      textFile,
      textEncoding: 'utf-8',
      chapters: parsedChapters,
    };

    onProgress?.(100);
    return result;
  }

  /**
   * 流式解析大文件（>50MB 走此路，useLibraryStore 会优先选用）。
   *
   * 进度说明：mammoth 的 convertToHtml 是一次性全量转换、无进度回调，
   * 本方法采用「伪单调进度」策略（与 ComicArchiveParser.parseStreaming 同型）：
   * buffer 读取后发 15%，转换期间以 300ms 间隔每跳 +2% 渐近上限 85%，转换/
   * 拆章各阶段完成后按权重推进到 90%，最终 emit 100%。emit 内做 max 钳制，
   * 进度始终单调，但中段速率不对应真实剩余比例。
   */
  async parseStreaming(file: File, onProgress: ParserProgressCallback): Promise<ParsedBook> {
    let maxPct = 0;
    const emit = (pct: number): void => {
      maxPct = Math.max(maxPct, pct);
      onProgress(maxPct);
    };

    emit(PROGRESS.START);
    const arrayBuffer = await file.arrayBuffer();
    const textFile = new Blob([arrayBuffer], { type: DOCX_MIME });
    emit(PROGRESS.BUFFER_READ);

    const timer = setInterval(
      () => emit(Math.min(PROGRESS_DURING_STREAM_CAP, maxPct + PROGRESS_TICK_STEP)),
      STREAM_PROGRESS_TICK_MS
    );
    let conversion: Awaited<ReturnType<typeof convertDocxToMarkdown>>;
    try {
      conversion = await convertDocxToMarkdown(arrayBuffer, 'discard', true);
    } finally {
      clearInterval(timer);
    }
    emit(PROGRESS.CONVERTED);

    const parsedChapters = splitMarkdownIntoChapters(conversion.markdown);
    emit(PROGRESS.CHAPTERS_EXTRACTED);
    if (parsedChapters.length === 0) {
      throw new Error('DOCX 内容为空');
    }

    emit(PROGRESS_COMPLETE);
    return {
      format: 'text',
      title: extractTitleFromFilename(file.name),
      coverBlob: conversion.firstImageBlob ?? new Blob(),
      textFile,
      textEncoding: 'utf-8',
      chapters: parsedChapters,
    } satisfies ParsedTextBook;
  }
}
