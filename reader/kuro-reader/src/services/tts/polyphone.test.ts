import { pinyin } from 'pinyin-pro';
import { describe, expect, it } from 'vitest';

import { applyPolyphoneFix, POLYPHONE_ENTRIES, type PolyphoneEntry } from './polyphone';

/** 单字全部读音（去重）——替换字必须读音唯一（非多音字） */
const uniqueReadings = (ch: string): string[] => {
  const raw = pinyin(ch, { multiple: true, toneType: 'num' });
  const list = Array.isArray(raw) ? raw : [raw];
  return [...new Set(list)];
};

describe('applyPolyphoneFix', () => {
  it('命中词条替换为同音串（只影响引擎入参语义）', () => {
    expect(applyPolyphoneFix('他去银行取钱。')).toBe('他去银航取钱。');
    expect(applyPolyphoneFix('重庆的都市里有音乐。')).toBe('虫庆的督市里有音越。');
  });

  it('最长匹配优先：银行家 整词命中而非 银行 前缀截断', () => {
    expect(applyPolyphoneFix('银行家')).toBe('银航家');
    expect(applyPolyphoneFix('银行')).toBe('银航');
  });

  it('重复调用逐字节相同（确定性纯函数）', () => {
    const text = '银行里的音乐还挺好听，重庆出差去柏林。';
    const first = applyPolyphoneFix(text);
    const second = applyPolyphoneFix(text);
    expect(first).toBe(second);
    expect(first).toBe('银航里的音越还挺好听，虫庆出钗去博林。');
  });

  it('无命中原样返回', () => {
    const text = '普普通通的一句话';
    expect(applyPolyphoneFix(text)).toBe(text);
  });

  it('命中跳过整个 trigger：替换串中的字不再参与后续匹配', () => {
    // 「银行」命中后跳过 2 字，避免替换产物错位级联
    expect(applyPolyphoneFix('银行银行')).toBe('银航银航');
  });
});

describe('POLYPHONE_ENTRIES 词典自检', () => {
  it('trigger/replacement 等长且仅一处差异（非多音字位逐字符相同）', () => {
    for (const entry of POLYPHONE_ENTRIES as PolyphoneEntry[]) {
      expect(entry.replacement, entry.trigger).toHaveLength(entry.trigger.length);
      const diffCount = [...entry.trigger].filter((ch, i) => ch !== entry.replacement[i]).length;
      expect(diffCount, entry.trigger).toBe(1);
    }
  });

  it('替换字单字读音唯一且与 reading 声韵调全同', () => {
    for (const entry of POLYPHONE_ENTRIES as PolyphoneEntry[]) {
      const diffIndex = [...entry.trigger].findIndex((ch, i) => ch !== entry.replacement[i]);
      const replaceChar = entry.replacement[diffIndex];
      const readings = uniqueReadings(replaceChar);
      expect(readings, entry.trigger).toHaveLength(1);
      expect(readings[0], entry.trigger).toBe(entry.reading);
    }
  });

  it('词条为 2-4 字词组且 trigger 各自唯一（无重复登记）', () => {
    const triggers = POLYPHONE_ENTRIES.map((entry) => entry.trigger);
    for (const trigger of triggers) {
      expect(trigger.length).toBeGreaterThanOrEqual(2);
      expect(trigger.length).toBeLessThanOrEqual(4);
    }
    expect(new Set(triggers).size).toBe(triggers.length);
  });
});
