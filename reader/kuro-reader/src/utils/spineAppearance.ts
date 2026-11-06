import { hashStringToInt, spineFallbackColor } from '@/constants/spinePalette';

/** 采样画布边长：32px 下采样足以稳定取主色，避免整图解码抖动 */
const SAMPLE_SIZE = 32;
/** 像素过滤阈值：透明/近纸白/近墨黑不参与取色（封面边缘与留白会污染主色）。
 *  墨黑线 40：暗像素的饱和度（max-min)/max 数值虚高，25 太低会让深色像素混入彩色桶（实测 #314353 污染案） */
const ALPHA_MIN = 128;
const LUMA_PAPER_MAX = 235;
const LUMA_INK_MIN = 40;
/** 饱和度门槛：低于此值视为灰底/黑白封面，单独归桶 */
const SATURATION_COLOR_MIN = 0.15;
/** 彩色桶最低像素数：不足则认为封面是黑白/灰调，回落灰桶均值 */
const COLOR_BUCKET_MIN = 16;

/** 书脊文字颜色：相对亮度 > 0.6 用深墨，否则纸白（保证竖排书名可读） */
const SPINE_INK_DARK = '43 39 34';
const SPINE_INK_PAPER = '252 250 246';
const SPINE_INK_LUMA_THRESHOLD = 0.6;

/** 书脊外观尺寸（px）：厚 34–46、高 170–191，哈希离散模拟装帧差异 */
export const SPINE_WIDTH_MIN = 34;
export const SPINE_WIDTH_VARIANCE = 13;
export const SPINE_HEIGHT_MIN = 170;
export const SPINE_HEIGHT_VARIANCE = 23;
/** 斜靠概率：1/5 且行内非首位（需有可倚的书） */
const LEAN_MODULUS = 5;

/* 色度学常数（Rec.709 亮度加权 + RGB 通道上限），自解释非业务魔数 */
const LUMA_R_WEIGHT = 0.2126;
const LUMA_G_WEIGHT = 0.7152;
const LUMA_B_WEIGHT = 0.0722;
const CHANNEL_MAX = 255;
// hex 通道在字符串中的偏移（#rrggbb 的 r=1/g=3/b=5）与解析进制
// eslint-disable-next-line no-magic-numbers -- #rrggbb 编码格式本体的通道偏移
const HEX_CHANNEL_OFFSETS = [1, 3, 5] as const;
const HEX_RADIX = 16;

/** hex 通道解析：#rrggbb → [r, g, b]（0–255） */
function hexChannels(hex: string): [number, number, number] {
  const [rOff, gOff, bOff] = HEX_CHANNEL_OFFSETS;
  const parse = (off: number) => parseInt(hex.slice(off, off + 2), HEX_RADIX);
  return [parse(rOff), parse(gOff), parse(bOff)];
}

/** RGB → hex（采样产物落库格式） */
function toHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(CHANNEL_MAX, Math.round(v)));
  return `#${[r, g, b].map((v) => clamp(v).toString(HEX_RADIX).padStart(2, '0')).join('')}`;
}

/** RGB → 相对亮度（Rec.709 加权，0–1） */
function rgbLuma(r: number, g: number, b: number): number {
  return LUMA_R_WEIGHT * r + LUMA_G_WEIGHT * g + LUMA_B_WEIGHT * b;
}

/** hex → 相对亮度（Rec.709 加权，0–1） */
function lumaOf(hex: string): number {
  const [r, g, b] = hexChannels(hex).map((v) => v / CHANNEL_MAX);
  return rgbLuma(r, g, b);
}

/** 书脊渐变暗端系数：c2 = c1 × 0.72（现代平装脊的单光源暗部） */
export const SPINE_C2_FACTOR = 0.72;

/** hex 调深（书脊渐变暗端），非法输入原样返回 */
export function shadeHex(hex: string, factor: number): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
  const [r, g, b] = hexChannels(hex);
  return toHex(r * factor, g * factor, b * factor);
}

/** 从 RGBA 像素数据取封面主色（纯函数，jsdom 可测）：
 *  先滤透明/近纸白/近墨黑，优先彩色像素（饱和度达标）均值，彩色不足回落全量均值 */
export function pickSpineColorFromPixels(data: Uint8ClampedArray): string | null {
  const RGBA_STRIDE = 4;
  const R = 0;
  const G = 1;
  const B = 2;
  const A = 3;
  let colorR = 0, colorG = 0, colorB = 0, colorCount = 0;
  let allR = 0, allG = 0, allB = 0, allCount = 0;
  for (let i = 0; i + A < data.length; i += RGBA_STRIDE) {
    const [r, g, b, a] = [data[i + R], data[i + G], data[i + B], data[i + A]];
    if (a < ALPHA_MIN) continue;
    const luma = rgbLuma(r, g, b);
    if (luma > LUMA_PAPER_MAX || luma < LUMA_INK_MIN) continue;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const isColor = max > 0 && (max - min) / max >= SATURATION_COLOR_MIN;
    allR += r; allG += g; allB += b; allCount++;
    if (isColor) { colorR += r; colorG += g; colorB += b; colorCount++; }
  }
  if (allCount === 0) return null;
  if (colorCount >= COLOR_BUCKET_MIN) {
    return toHex(colorR / colorCount, colorG / colorCount, colorB / colorCount);
  }
  return toHex(allR / allCount, allG / allCount, allB / allCount);
}

/** 封面 Blob → 主色 hex；无 canvas 能力（jsdom/异常）返回 null 由调用方兜底 */
export async function extractSpineColorFromBlob(blob: Blob): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    bitmap.close();
    const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return pickSpineColorFromPixels(data);
  } catch {
    return null;
  }
}

/** 书脊上的文字颜色（RGB 三元组串，供 CSS 变量 --spine-ink）：亮书脊配深墨、暗书脊配纸白 */
export function spineInkRgb(hex: string): string {
  return lumaOf(hex) > SPINE_INK_LUMA_THRESHOLD ? SPINE_INK_DARK : SPINE_INK_PAPER;
}

export interface SpineAppearance {
  /** 书脊厚度（px） */
  width: number;
  /** 书脊高度（px） */
  height: number;
  /** 是否斜靠（需行内非首位才生效） */
  lean: boolean;
  /** 书脊主色（封面采样色，无则兜底色板） */
  color: string;
  /** 书脊文字颜色（RGB 三元组串） */
  inkRgb: string;
}

/** 由 bookId 决定稳定的书脊外观（跨会话/重排不漂移） */
export function spineAppearanceFor(bookId: string, spineColor: string | undefined): SpineAppearance {
  const hash = hashStringToInt(bookId);
  const color = spineColor || spineFallbackColor(bookId);
  return {
    width: SPINE_WIDTH_MIN + (hash % SPINE_WIDTH_VARIANCE),
    height: SPINE_HEIGHT_MIN + (Math.floor(hash / SPINE_WIDTH_VARIANCE) % SPINE_HEIGHT_VARIANCE),
    lean: hash % LEAN_MODULUS === 0,
    color,
    inkRgb: spineInkRgb(color),
  };
}
