/**
 * 分页测量的逐块高度读取（含上下外边距）。
 *
 * 朴素实现对每个块都调一次 `getComputedStyle`：样式解析是逐元素开销，
 * 2000+ 块的大章（网文每行一个块）实测 ~480ms，占整章分页的大头。
 * 同一测量容器里块的外边距只由类名决定（Tailwind 的 `last:mb-0` 之类只差「是否末块」），
 * 因此按「类名 + 是否末块」缓存外边距，样式解析从每块一次降到每款一次。
 */
import { yieldToMainThread } from '@/utils/yieldToMain'

/** 单片量高的块数上限：一片量完就让出主线程，测量期间 UI 仍能响应输入与绘制 */
export const BLOCK_MEASURE_CHUNK_SIZE = 256

export function createBlockHeightMeasurer(elements: HTMLElement[]): (blockIndex: number) => number {
  const marginCache = new Map<string, number>();
  return (blockIndex: number): number => {
    const element = elements[blockIndex];
    if (!element) return 0;
    const height = element.getBoundingClientRect().height;
    const cacheKey = `${element.className}|${element.nextElementSibling ? 0 : 1}`;
    let margin = marginCache.get(cacheKey);
    if (margin === undefined) {
      const style = window.getComputedStyle(element);
      margin = (Number.parseFloat(style.marginTop) || 0) + (Number.parseFloat(style.marginBottom) || 0);
      marginCache.set(cacheKey, margin);
    }
    return height + margin;
  };
}

/**
 * 逐块量高（分片让出主线程）。
 *
 * 整章测量树的首次 `getBoundingClientRect` 会强制整章布局，是切章冻结的大头；
 * 分片只是把「一次锁死整章」摊成若干片，片与片之间浏览器可以处理输入与绘制。
 * `isStale` 在每片之后复查：调用方已被更新的分页运行接管时返回 true，本次结果作废。
 */
export async function measureBlockHeights(
  elements: HTMLElement[],
  isStale: () => boolean
): Promise<number[] | null> {
  const measure = createBlockHeightMeasurer(elements);
  const heights: number[] = [];
  for (let index = 0; index < elements.length; index += 1) {
    heights.push(measure(index));
    const measured = index + 1;
    if (measured % BLOCK_MEASURE_CHUNK_SIZE === 0 && measured < elements.length) {
      await yieldToMainThread();
      if (isStale()) return null;
    }
  }
  return heights;
}
