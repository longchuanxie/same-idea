import {
  parseArchiveFile,
  parseArchiveFileStreaming,
  parseImageFiles,
} from '@/services/archiveParser'
import type { PageRef } from '@/types'
import type { ImageDimensions } from '@/utils/comicChapterSplit'
import { isArchiveFile } from '@/utils/fileType'
import { readBlobImageDimensions } from '@/utils/imageSize'

import { detectComicChapters } from './comicChapters'
import type {
  BookParser,
  ParsedBook,
  ParsedComicBook,
  ParserProgressCallback,
  ParseStreamingOptions,
} from './types'

const PROGRESS_DURING_STREAM_CAP = 95
const PROGRESS_COMPLETE = 100
const PROGRESS_CURVE_OFFSET = 2

/**
 * 压缩包漫画解析器（BookParser 适配器）。
 *
 * 包装现有 `parseArchiveFile` / `parseArchiveFileStreaming` / `parseImageFiles`，
 * 把它们暴露为统一的 `BookParser` 接口；底层解压逻辑不变。
 *
 * 章节识别：目录模式（第N话/Chapter N/…，含过度细分回退）→ 文件名序列
 * （前缀+首数字段分组）→ 条漫宽高比（一图一话）；全部未命中保持单章。
 *
 * 支持的扩展名通过 {@link isArchiveFile} 判定（.zip / .cbz / .rar / .cbr）。
 */
export class ComicArchiveParser implements BookParser {
  /** 支持 pageSink：大文件流式解析时逐页写入 pageRepo，避免整本页 Blob 同时驻留 */
  readonly supportsPageSink = true

  canParse(input: { name: string }): boolean {
    return isArchiveFile(input.name)
  }

  async parse(file: File): Promise<ParsedBook> {
    const archive = await parseArchiveFile(file)
    return this.toParsedBook(archive)
  }

  /**
   * 流式解析大文件。
   *
   * 传入 `options.pageSink` 时走「边解压边落库」：每解出一页即写入持久层并立刻释放该页 Blob，
   * 内存中只保留单批页数据（约十几 MB），避免整本页 Blob（大包可达数百 MB）超过 WebView
   * 的 blob 配额导致写 IndexedDB 时抛 `Failed to write blobs (InvalidBlob)`。
   *
   * 进度说明：总页数已知时按 `95 * (已解页数/总页数)` 线性映射；未知（旧 mock/兼容路径）
   * 退回渐近曲线；全部页面抽取完成后补发一次 100%。
   */
  async parseStreaming(
    file: File,
    onProgress: ParserProgressCallback,
    options?: ParseStreamingOptions
  ): Promise<ParsedBook> {
    const sink = options?.pageSink
    const pages: Blob[] = []
    const sizes: (ImageDimensions | null)[] = []
    let lastProgress = 0
    // 单调递增钳制：总页数已知时按 (已解页数/总页数) 线性映射；未知（旧 mock/兼容路径）退回渐近曲线
    const report = (raw: number) => {
      const clamped = Math.max(lastProgress, Math.min(PROGRESS_DURING_STREAM_CAP, Math.round(raw)))
      if (clamped > lastProgress) {
        lastProgress = clamped
        onProgress(clamped)
      }
    }
    const streamResult = await parseArchiveFileStreaming(file, async (pageIndex, blob, totalPages) => {
      if (sink) {
        // 尺寸只需读图片头 256 字节：先算尺寸（章节识别用）再落库，随后即可释放该页 Blob
        sizes[pageIndex] = await readBlobImageDimensions(blob)
        await sink.write(pageIndex, blob)
      } else {
        pages.push(blob)
      }
      if (totalPages && totalPages > 0) {
        report((PROGRESS_DURING_STREAM_CAP * (pageIndex + 1)) / totalPages)
      } else {
        report(PROGRESS_DURING_STREAM_CAP * (1 - 1 / (PROGRESS_CURVE_OFFSET + pageIndex)))
      }
    })
    onProgress(PROGRESS_COMPLETE)
    if (sink) {
      return this.toStreamedParsedBook({
        title: streamResult.title,
        coverBlob: streamResult.coverBlob,
        pageNames: streamResult.pageNames,
        paths: streamResult.paths,
        sizes,
      })
    }
    return this.toParsedBook({
      title: streamResult.title,
      coverBlob: streamResult.coverBlob,
      pages,
      pageNames: streamResult.pageNames,
      paths: streamResult.paths,
    })
  }

  /** 散图文件夹（不走 canParse 路径，由调用方直接调用） */
  async parseImageFolder(files: File[], folderName: string): Promise<ParsedBook> {
    const archive = await parseImageFiles(files, folderName)
    return this.toParsedBook(archive)
  }

  /**
   * 将底层 archive 抽取结果转换为统一 `ParsedComicBook`，并执行章节识别。
   *
   * @throws 当压缩包未抽出任何图片（`pages` 为空或 `coverBlob` 为 null）时抛错，
   *   避免上层用 0-byte Blob 作为封面默写入库，造成缩略图损坏。
   */
  private async toParsedBook(archive: {
    title: string
    coverBlob: Blob | null
    pages: Blob[]
    pageNames: string[]
    paths: string[]
  }): Promise<ParsedComicBook> {
    if (archive.pages.length === 0 || archive.coverBlob === null) {
      throw new Error('压缩包中未找到任何图片')
    }
    const pageRefs: PageRef[] = archive.pages.map((_, i) => ({
      kind: 'image' as const,
      index: i,
    }))
    return {
      format: 'comic',
      title: archive.title,
      coverBlob: archive.coverBlob,
      imagePages: archive.pages,
      imagePageNames: archive.pageNames,
      chapters: await detectComicChapters(archive),
      pageRefs,
    }
  }

  /** 流式落库模式的 ParsedComicBook：页已写入 pageRepo，仅保留元数据与章节映射 */
  private async toStreamedParsedBook(archive: {
    title: string
    coverBlob: Blob | null
    pageNames: string[]
    paths: string[]
    sizes: (ImageDimensions | null)[]
  }): Promise<ParsedComicBook> {
    if (archive.pageNames.length === 0 || archive.coverBlob === null) {
      throw new Error('压缩包中未找到任何图片')
    }
    const pageRefs: PageRef[] = archive.pageNames.map((_, i) => ({
      kind: 'image' as const,
      index: i,
    }))
    return {
      format: 'comic',
      title: archive.title,
      coverBlob: archive.coverBlob,
      imagePages: [],
      imagePageNames: archive.pageNames,
      chapters: await detectComicChapters({
        sizes: archive.sizes,
        pageNames: archive.pageNames,
        paths: archive.paths,
      }),
      pageRefs,
      pagesStored: true,
    }
  }
}
