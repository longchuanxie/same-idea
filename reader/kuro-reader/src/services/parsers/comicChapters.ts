import type { ImageDimensions } from '@/utils/comicChapterSplit'
import { splitByImageAspect, splitComicChapters } from '@/utils/comicChapterSplit'
import { readBlobImageDimensions } from '@/utils/imageSize'

import type { ParsedComicChapter } from './types'

/**
 * 漫画章节识别链（压缩包与图片型 PDF 共用）：
 * 目录/文件名（纯逻辑）→ 条漫宽高比（需读图片头）。
 * 识别失败返回 undefined（调用方保持单章）。
 *
 * 流式落库模式下不持有页面 Blob：调用方传入逐页读出的 sizes（或仅 paths），
 * 输出章节携带 pageIndices（全局页序下标）供落库层重排页键，imagePages 为空占位。
 *
 * @param archive.pages 图片页（与 paths 同序；流式模式可省略）
 * @param archive.sizes 预读图片尺寸（与 paths 同序；省略时由 pages 现读）
 * @param archive.pageNames 页文件名（落库用，与 paths 同序）
 * @param archive.paths 章节识别用的路径（压缩包为 zip 内完整路径；PDF 为页文件名）
 */
export async function detectComicChapters(archive: {
  pages?: Blob[]
  sizes?: (ImageDimensions | null)[]
  pageNames: string[]
  paths: string[]
}): Promise<ParsedComicChapter[] | undefined> {
  let drafts = splitComicChapters(archive.paths)

  if (!drafts) {
    // 前两层未命中：读图片头部尺寸做条漫检测（一图一话）
    const sizes =
      archive.sizes ?? (await Promise.all((archive.pages ?? []).map((b) => readBlobImageDimensions(b))))
    drafts = splitByImageAspect(archive.paths, sizes)
  }
  if (!drafts || drafts.length < 2) return undefined

  const pages = archive.pages
  const blobByPath = pages ? new Map(archive.paths.map((p, i) => [p, pages[i]])) : null
  const nameByPath = new Map(archive.paths.map((p, i) => [p, archive.pageNames[i]]))
  const indexByPath = new Map(archive.paths.map((p, i) => [p, i]))
  return drafts.map((draft) => ({
    title: draft.title,
    imagePages: blobByPath ? draft.paths.map((p) => blobByPath.get(p)!) : [],
    imagePageNames: draft.paths.map((p) => nameByPath.get(p)!),
    ...(blobByPath ? {} : { pageIndices: draft.paths.map((p) => indexByPath.get(p)!) }),
  }))
}
