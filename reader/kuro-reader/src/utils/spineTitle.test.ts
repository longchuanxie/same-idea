import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  fitSpineTitle,
  spineTitleBox,
  spineTitleEm,
  SPINE_TITLE_FONT_PX,
  SPINE_TITLE_TRACKING_EM,
  type SpineTitleBox,
} from '@/utils/spineTitle';

const PLAIN = spineTitleBox({});
/** 汉字竖排步进（em）：1em + 字距 */
const CJK_EM = 1 + SPINE_TITLE_TRACKING_EM;

const capacityEm = (spineHeightPx: number, box: SpineTitleBox): number =>
  (spineHeightPx - box.top - box.bottom) / SPINE_TITLE_FONT_PX;

const SPINE_TITLE_RULE = /\.shelf-spine-title\s*\{([^}]*)\}/;

describe('spineTitleBox 书名可用区', () => {
  it('无标记时上下各留边；在读让出进度线；收藏让出角标（两者兼有取大）', () => {
    expect(PLAIN).toEqual({ top: 8, bottom: 8 });
    expect(spineTitleBox({ reading: true }).top).toBe(14);
    expect(spineTitleBox({ favorite: true }).top).toBe(25);
    expect(spineTitleBox({ favorite: true, reading: true }).top).toBe(25);
  });
});

describe('fitSpineTitle 书脊书名', () => {
  it('放得下的书名原样返回（连续空白归一）', () => {
    expect(fitSpineTitle('三体', 170, PLAIN)).toBe('三体');
    expect(fitSpineTitle('斗罗大陆外传唐门英雄传', 178, PLAIN)).toBe('斗罗大陆外传唐门英雄传');
    expect(fitSpineTitle('  三体\n 全集 ', 170, PLAIN)).toBe('三体 全集');
    expect(fitSpineTitle('海', 170, PLAIN)).toBe('海');
    expect(fitSpineTitle('   ', 170, PLAIN)).toBe('');
  });

  it('放不下的书名保留前缀 + 省略号，书高多一截就能多留一个字', () => {
    expect(fitSpineTitle('关于我转生变成史莱姆这档事', 172, PLAIN)).toBe('关于我转生变成史莱姆…');
    expect(fitSpineTitle('关于我转生变成史莱姆这档事', 191, PLAIN)).toBe('关于我转生变成史莱姆这…');
  });

  it('截断处削掉悬空的开括号 / 分隔符', () => {
    // 186px 书脊切在「（」之后：括号不许悬在句尾
    expect(fitSpineTitle('一二三四五六七八九十（附录）', 186, PLAIN)).toBe('一二三四五六七八九十…');
    expect(fitSpineTitle('Python编程：从入门到实践（第3版）', 178, PLAIN)).toBe('Python编程：从入门…');
  });

  it('拉丁书名按宽窄分档估算截断', () => {
    expect(fitSpineTitle("The Hitchhiker's Guide to the Galaxy", 182, PLAIN)).toBe("The Hitchhiker's…");
    expect(fitSpineTitle('JavaScript: The Good Parts', 170, PLAIN).endsWith('…')).toBe(true);
  });

  it('任何书名 × 书高 × 占位的截断结果都放得进可用区（不溢出）', () => {
    const titles = [
      '关于我转生变成史莱姆这档事',
      '平凡的世界（全三册精装典藏版）',
      'Python编程：从入门到实践（第3版）',
      "The Hitchhiker's Guide to the Galaxy",
      'ワンピース　巻ノ九十八（塗り込み版）',
      '한국어판 해리 포터와 불의 잔',
      '“引号”《书名》【注】「日」『月』',
      '（（（（（（（（（（（（（（（（',
      'A B C D E F G H I J K L M N O P Q R S T',
    ];
    const boxes: SpineTitleBox[] = [
      PLAIN,
      spineTitleBox({ reading: true }),
      spineTitleBox({ favorite: true }),
    ];
    for (const title of titles) {
      for (let height = 170; height <= 191; height++) {
        for (const box of boxes) {
          const shown = fitSpineTitle(title, height, box);
          expect(spineTitleEm(shown), `${title} @${height}px`).toBeLessThanOrEqual(capacityEm(height, box));
          // 截断过的书名以省略号收尾且比原文短；没截断的与原文一致
          if (shown !== title.replace(/\s+/g, ' ').trim()) {
            expect(shown.endsWith('…')).toBe(true);
          }
        }
      }
    }
  });

  it('空格、窄字母、宽字母分档：宽字符步进大于窄字符', () => {
    expect(spineTitleEm('m')).toBeGreaterThan(spineTitleEm('a'));
    expect(spineTitleEm('a')).toBeGreaterThan(spineTitleEm('i'));
    expect(spineTitleEm('i')).toBeGreaterThan(spineTitleEm(' '));
    expect(spineTitleEm('中')).toBe(CJK_EM);
  });
});

describe('书脊书名配方与长度预算同步（index.css）', () => {
  it('.shelf-spine-title 单列不折行：竖排折出的第二列会挤出窄书脊（2026-12 长书名挤压判例）', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../index.css'), 'utf8');
    const rule = SPINE_TITLE_RULE.exec(css)?.[1] ?? '';
    expect(rule).toContain('white-space: nowrap');
    expect(rule).toContain('overflow: hidden');
    expect(rule).toContain('var(--spine-title-top)');
    expect(rule).toContain('var(--spine-title-bottom)');
  });
});
