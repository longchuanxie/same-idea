import { describe, expect, it, vi } from 'vitest'

import { BLOCK_MEASURE_CHUNK_SIZE, measureBlockHeights } from '@/services/pagination/blockHeights'
import { yieldToMainThread } from '@/utils/yieldToMain'

/** jsdom 的 getBoundingClientRect 恒为 0：按固定高度造一批可量块 */
const makeElements = (count: number, height: number): HTMLElement[] =>
  Array.from({ length: count }, () => {
    const element = document.createElement('div')
    element.getBoundingClientRect = () => ({ height }) as DOMRect
    document.body.appendChild(element)
    return element
  })

describe('measureBlockHeights', () => {
  it('逐块量高返回与块数等长的高度数组', async () => {
    const elements = makeElements(BLOCK_MEASURE_CHUNK_SIZE + 10, 12)
    const heights = await measureBlockHeights(elements, () => false)
    expect(heights).not.toBeNull()
    expect(heights).toHaveLength(elements.length)
    expect(heights?.every((height) => height === 12)).toBe(true)
  })

  it('分片之间被更新的运行接管时作废（返回 null）', async () => {
    const elements = makeElements(BLOCK_MEASURE_CHUNK_SIZE + 10, 12)
    const isStale = vi.fn(() => true)
    expect(await measureBlockHeights(elements, isStale)).toBeNull()
    // 只在片与片之间复查：块数不足两片时复查一次即作废
    expect(isStale).toHaveBeenCalledTimes(1)
  })

  it('块数不足一片时不复查过期（无让出）', async () => {
    const elements = makeElements(3, 5)
    const isStale = vi.fn(() => true)
    const heights = await measureBlockHeights(elements, isStale)
    expect(heights).toHaveLength(3)
    expect(isStale).not.toHaveBeenCalled()
  })
})

describe('yieldToMainThread', () => {
  it('让出后以宏任务恢复执行', async () => {
    let resumed = false
    const pending = yieldToMainThread().then(() => {
      resumed = true
    })
    expect(resumed).toBe(false)
    await pending
    expect(resumed).toBe(true)
  })
})
