/**
 * FB2/FBZ 导入期解析器：foliate-js makeFB2 打开 FictionBook 2.0（.fbz 先解包取
 * 内含 .fb2），元数据（title-info）给书名/作者，逐节抽纯文本给书架的章节数与
 * 字数统计，coverpage <binary> 给封面。阅读期走 fb2Content 的保真管线
 * （Markdown + 图片 object URL），与本解析器产物无关。
 */

import {
  extractFb2FromFbz,
  FB2_MIME,
  FBZ_MIME,
  isFb2Blob,
  isZipBytes,
  type Fb2Book,
} from '@/services/fb2Content'
import { extractTitleFromFilename } from '@/services/parsers/utils'

import type { BookParser, ParsedBook, ParsedTextBook, ParsedTextChapter, ParserProgressCallback } from './types'

const PROGRESS = {
  BUFFER_READ: 20,
  BOOK_OPENED: 50,
  CHAPTERS_EXTRACTED: 90,
} as const;

const FB2_FILE_PATTERN = /\.(fb2|fbz)$/i;

export function isFb2File(name: string): boolean {
  return FB2_FILE_PATTERN.test(name);
}

/** 取出待解析的 FB2 XML（.fbz zip 壳先解包），损坏/非 FictionBook 抛错 */
async function resolveFb2Payload(rawBlob: Blob): Promise<Fb2Book> {
  const fb2Blob = await isZipBytes(rawBlob) ? await extractFb2FromFbz(rawBlob) : rawBlob;
  if (!(await isFb2Blob(fb2Blob))) {
    throw new Error('不是有效的 FB2 文件（缺少 FictionBook 根元素）');
  }
  const { makeFB2 } = await import('foliate-js/fb2.js');
  return (await makeFB2(fb2Blob)) as Fb2Book;
}

/** 导入期的章节数与字数统计走节文档纯文本——单节损坏/无文本跳过不拖垮整书；
 *  标题与内容同源采集（foliate toc 按节序直派，跳节后仍与节对齐） */
async function sectionTextsWithTitles(book: Fb2Book): Promise<ParsedTextChapter[]> {
  const chapters: ParsedTextChapter[] = [];
  for (const section of book.sections) {
    try {
      const doc = section.createDocument();
      const content = (doc.body?.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!content) continue;
      chapters.push({
        title: book.toc?.[section.id]?.label?.trim() || '',
        content,
      });
    } catch {
      continue;
    }
  }
  return chapters;
}

export class Fb2Parser implements BookParser {
  canParse(input: { name: string }): boolean {
    return isFb2File(input.name);
  }

  async parse(file: File, onProgress?: ParserProgressCallback): Promise<ParsedBook> {
    onProgress?.(PROGRESS.BUFFER_READ);
    const arrayBuffer = await file.arrayBuffer();

    // 原件按扩展名落 MIME（.fb2 纯 XML / .fbz zip 壳）：阅读期判别与原版式
    // foliate isFB2/isFBZ 分流都依赖它（安卓选择器常给 octet-stream，导入期必须归一）
    const isFbz = /\.fbz$/i.test(file.name);
    const rawBlob = new Blob([arrayBuffer], { type: isFbz ? FBZ_MIME : FB2_MIME });

    onProgress?.(PROGRESS.BOOK_OPENED);
    const book = await resolveFb2Payload(rawBlob);
    const metadata = book.metadata;

    const sections = await sectionTextsWithTitles(book);
    const chapters: ParsedTextChapter[] = sections.map((section, index) => ({
      title: section.title || `第${index + 1}章`,
      content: section.content,
    }));
    onProgress?.(PROGRESS.CHAPTERS_EXTRACTED);

    // 空书防损坏判例（comicArchiveParser：无产物抛错，避免 0 字节封面默写入库）
    if (chapters.length === 0) {
      throw new Error('FB2 内容为空');
    }

    const coverBlob = (await book.getCover().catch(() => undefined)) ?? undefined;
    const textFile = rawBlob;
    const title = metadata.title || extractTitleFromFilename(file.name);

    const result: ParsedTextBook = {
      format: 'text',
      title,
      coverBlob: coverBlob ?? new Blob(),
      textFile,
      textEncoding: 'utf-8',
      chapters,
      author: metadata.author?.map((person) => person.name).filter(Boolean).join(', ') || undefined,
    };

    onProgress?.(100);
    return result;
  }
}
