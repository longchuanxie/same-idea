import { describe, expect, it } from 'vitest';

import { SPINE_FALLBACK_PALETTE, hashStringToInt, spineFallbackColor } from '@/constants/spinePalette';
import {
  pickSpineColorFromPixels,
  spineAppearanceFor,
  spineInkRgb,
} from '@/utils/spineAppearance';

/** 构造一帧纯色 RGBA 像素（32×32） */
function solidFrame(r: number, g: number, b: number, alpha = 255): Uint8ClampedArray {
  const data = new Uint8ClampedArray(32 * 32 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = alpha;
  }
  return data;
}

describe('pickSpineColorFromPixels', () => {
  it('彩色封面取彩色均值', () => {
    const color = pickSpineColorFromPixels(solidFrame(74, 123, 166));
    expect(color).toBe('#4a7ba6');
  });

  it('透明像素不参与取色（全透明返回 null）', () => {
    expect(pickSpineColorFromPixels(solidFrame(74, 123, 166, 0))).toBeNull();
  });

  it('近纸白与近墨黑被过滤，混合封面取彩色部分', () => {
    // 一半纸白(247,244,238) 一半墨黑(33,30,27)，中间一行彩色——主色应落在彩色上
    const data = new Uint8ClampedArray(32 * 32 * 4);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const i = (y * 32 + x) * 4;
        if (y >= 12 && y <= 19) {
          data[i] = 74; data[i + 1] = 123; data[i + 2] = 166;
        } else if (y < 12) {
          data[i] = 247; data[i + 1] = 244; data[i + 2] = 238;
        } else {
          data[i] = 33; data[i + 1] = 30; data[i + 2] = 27;
        }
        data[i + 3] = 255;
      }
    }
    expect(pickSpineColorFromPixels(data)).toBe('#4a7ba6');
  });

  it('灰调封面（无彩色像素）回落全量均值', () => {
    const color = pickSpineColorFromPixels(solidFrame(128, 128, 132));
    expect(color).toBe('#808084');
  });
});

describe('spineInkRgb', () => {
  it('亮书脊配深墨、暗书脊配纸白', () => {
    expect(spineInkRgb('#e6dccb')).toBe('43 39 34');
    expect(spineInkRgb('#2e3b4e')).toBe('252 250 246');
  });
});

describe('spineAppearanceFor', () => {
  it('同一 bookId 外观稳定（尺寸/斜靠/颜色跨调用不漂移）', () => {
    const a = spineAppearanceFor('book-123', undefined);
    const b = spineAppearanceFor('book-123', undefined);
    expect(a).toEqual(b);
  });

  it('显式 spineColor 优先于兜底色板，文字色随书脊色', () => {
    const app = spineAppearanceFor('book-123', '#2e3b4e');
    expect(app.color).toBe('#2e3b4e');
    expect(app.inkRgb).toBe('252 250 246');
  });

  it('无采样色时落兜底色板且色值合法', () => {
    const app = spineAppearanceFor('book-abc', undefined);
    expect(SPINE_FALLBACK_PALETTE).toContain(app.color as never);
    expect(app.width).toBeGreaterThanOrEqual(34);
    expect(app.height).toBeLessThanOrEqual(191);
  });
});

describe('spineFallbackColor / hashStringToInt', () => {
  it('哈希稳定且非负，兜底色覆盖多本书时分布到色板', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `book-${i}`);
    const used = new Set(ids.map(spineFallbackColor));
    expect(used.size).toBeGreaterThan(1);
    ids.forEach((id) => {
      expect(hashStringToInt(id)).toBeGreaterThanOrEqual(0);
      expect(hashStringToInt(id)).toBe(hashStringToInt(id));
    });
  });
});
