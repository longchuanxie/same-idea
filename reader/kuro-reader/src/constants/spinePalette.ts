/** 书脊兜底色板：无封面 / 采样失败时按 bookId 哈希取色（内容衍生色，豁免立项见 design-tokens §5）。
 *  8 色现代布面装帧（低饱和中间调，配 --spine-ink 自动判字），色值不属于 §1 UI 主题令牌。 */
export const SPINE_FALLBACK_PALETTE = [
  '#4A7BA6', // 靛青
  '#5FA37C', // 苔绿
  '#B5834A', // 驼褐
  '#8D74B0', // 藤紫
  '#C4574A', // 砖红
  '#5E8FA3', // 灰蓝
  '#7C9A5A', // 橄榄
  '#6E4A5A', // 茄紫
] as const;

/** 按 bookId 哈希从兜底色板取一个稳定颜色（同一本书永远同一色） */
export function spineFallbackColor(bookId: string): string {
  return SPINE_FALLBACK_PALETTE[hashStringToInt(bookId) % SPINE_FALLBACK_PALETTE.length];
}

// djb2 经典常数（种子 5381、左移 5），机制性数值非业务魔数
const DJB2_SEED = 5381;
const DJB2_SHIFT = 5;

/** djb2 字符串哈希：书脊尺寸/斜靠/兜底色共用（不涉安全，仅分布均匀 + 跨会话稳定） */
export function hashStringToInt(input: string): number {
  let hash: number = DJB2_SEED;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << DJB2_SHIFT) + hash + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}
