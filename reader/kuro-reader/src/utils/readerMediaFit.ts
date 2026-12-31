/**
 * 渲染页图片高度协商（纯函数）。
 *
 * 分页测量与真机渲染之间总存在图片高度差：图晚到加载、无尺寸注册的图（webp/gif/外链）、
 * 含图块自身高过整页（分页不可拆，只能整块搬移）。测量侧管不到的部分由渲染侧兜底——
 * 把该页的图片高度上限按实测溢出量收缩，图片按 object-contain 等比缩小，
 * 页底被挤出去的文字回位，不再被 overflow-hidden 裁掉。
 */

/** 图片高度收缩步长（px）：略大于半行，避免与溢出量贴边时的来回抖动 */
export const MEDIA_SHRINK_STEP_PX = 12

export interface MediaMaxHeightParams {
  /** 版式页高（已扣上下内边距与安全余量） */
  pageHeight: number
  /** 页容量自校准收缩（全局，文字度量漂移学出来的） */
  capacityShrinkPx?: number
  /** 本页图片高度额外收缩（渲染自检按溢出量学出来的） */
  pageMediaShrinkPx?: number
  /** 图注与图片上下留白的预留 */
  captionReservePx: number
  /** 图片高度下限：再压也不低于此值（小视口保图可读，不压成缝） */
  minHeightPx: number
}

/** 渲染页/测量容器共用的图片高度上限（px）：页高 - 容量收缩 - 图注预留 - 本页图片收缩，下限保底 */
export function resolveMediaMaxHeightPx({
  pageHeight,
  capacityShrinkPx = 0,
  pageMediaShrinkPx = 0,
  captionReservePx,
  minHeightPx,
}: MediaMaxHeightParams): number {
  const base = pageHeight - capacityShrinkPx - captionReservePx
  return Math.max(minHeightPx, Math.round(base - pageMediaShrinkPx))
}

export interface NextMediaShrinkParams {
  /** 本页当前已采用的图片收缩量 */
  currentShrinkPx: number
  /** 渲染自检实测的溢出量（内容底边越过裁切边界的像素数） */
  overflowPx: number
  /** 未收缩时的图片高度上限（resolveMediaMaxHeightPx 传 0 收缩的结果） */
  baseMaxHeightPx: number
  /** 图片高度下限 */
  minHeightPx: number
  /** 单次收缩步长 */
  stepPx?: number
}

/**
 * 图片造成的溢出 → 该页应采用的新收缩量。
 * 返回 null 表示这条路走不通（无溢出 / 已压到下限），调用方转回全局容量自校准。
 */
export function nextPageMediaShrinkPx({
  currentShrinkPx,
  overflowPx,
  baseMaxHeightPx,
  minHeightPx,
  stepPx = MEDIA_SHRINK_STEP_PX,
}: NextMediaShrinkParams): number | null {
  if (overflowPx <= 0) return null
  const maxShrinkPx = Math.max(0, baseMaxHeightPx - minHeightPx)
  if (maxShrinkPx <= currentShrinkPx) return null
  return Math.min(currentShrinkPx + Math.ceil(overflowPx) + stepPx, maxShrinkPx)
}
