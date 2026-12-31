import { describe, expect, it } from 'vitest'

import {
  MEDIA_SHRINK_STEP_PX,
  nextPageMediaShrinkPx,
  resolveMediaMaxHeightPx,
} from './readerMediaFit'

const BASE = {
  pageHeight: 800,
  captionReservePx: 48,
  minHeightPx: 160,
}

describe('resolveMediaMaxHeightPx', () => {
  it('未收缩时按页高扣掉图注预留', () => {
    expect(resolveMediaMaxHeightPx(BASE)).toBe(752)
  })

  it('叠加容量自校准收缩与本页图片收缩', () => {
    expect(resolveMediaMaxHeightPx({ ...BASE, capacityShrinkPx: 24, pageMediaShrinkPx: 60 })).toBe(668)
  })

  it('收缩过头也不低于图片高度下限', () => {
    expect(resolveMediaMaxHeightPx({ ...BASE, pageMediaShrinkPx: 9999 })).toBe(160)
  })
})

describe('nextPageMediaShrinkPx', () => {
  it('按溢出量加一步长收缩', () => {
    expect(nextPageMediaShrinkPx({
      currentShrinkPx: 0,
      overflowPx: 30.4,
      baseMaxHeightPx: 752,
      minHeightPx: 160,
    })).toBe(31 + MEDIA_SHRINK_STEP_PX)
  })

  it('在已有收缩量上累加', () => {
    expect(nextPageMediaShrinkPx({
      currentShrinkPx: 43,
      overflowPx: 10,
      baseMaxHeightPx: 752,
      minHeightPx: 160,
    })).toBe(43 + 10 + MEDIA_SHRINK_STEP_PX)
  })

  it('收缩量封顶在「基准上限 - 下限」，不把图片压到下限以下', () => {
    expect(nextPageMediaShrinkPx({
      currentShrinkPx: 500,
      overflowPx: 80,
      baseMaxHeightPx: 752,
      minHeightPx: 160,
    })).toBe(592)
  })

  it('已压到下限或无溢出时返回 null，交回容量自校准', () => {
    expect(nextPageMediaShrinkPx({
      currentShrinkPx: 592,
      overflowPx: 80,
      baseMaxHeightPx: 752,
      minHeightPx: 160,
    })).toBeNull()
    expect(nextPageMediaShrinkPx({
      currentShrinkPx: 0,
      overflowPx: 0,
      baseMaxHeightPx: 752,
      minHeightPx: 160,
    })).toBeNull()
  })
})
