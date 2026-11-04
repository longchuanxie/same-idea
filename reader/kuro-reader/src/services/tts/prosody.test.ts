import { describe, expect, it } from 'vitest';

import { annotateProsody, DRAMATIC_PAUSE_MS } from './prosody';

const annotate = (...texts: string[]) => annotateProsody(texts.map((text) => ({ text })));

describe('annotateProsody 对话识别', () => {
  it('全引号块判为对话', () => {
    const [chunk] = annotate('“今天天气真好。”');
    expect(chunk.dialogue).toBe(true);
  });

  it('纯旁白块不判为对话', () => {
    const [chunk] = annotate('他沿着河岸慢慢往前走。');
    expect(chunk.dialogue).toBe(false);
  });

  it('“……他说，”混排块按引号内占比判定', () => {
    // 引号内 9 字 / 全块 14 字 ≈ 0.64 → 对话
    const [chunk] = annotate('“今天天气真好。”他说。');
    expect(chunk.dialogue).toBe(true);
    // 引号内 5 字 / 全块 11 字 ≈ 0.45 → 旁白
    const [narration] = annotate('“好的。”他慢慢地坐下来。');
    expect(narration.dialogue).toBe(false);
  });

  it('引号开闭状态跨块延续', () => {
    const [a, b, c] = annotate(
      '“我们今天',   // 块尾开引号未闭
      '回家吧。”',    // 延续到闭引号，引号内 4/5 → 对话
      '他说完就走了。' // 引号外
    );
    expect(a.dialogue).toBe(true);
    expect(b.dialogue).toBe(true);
    expect(c.dialogue).toBe(false);
  });

  it('直角引号与英文直引号同样识别', () => {
    const [corner] = annotate('「这样不行。」');
    expect(corner.dialogue).toBe(true);
    const [straight] = annotate('"No way."');
    expect(straight.dialogue).toBe(true);
    // 引号内占比不足半的「对话+长引语」混排保守判旁白（主体在引号外）
    const [mixed] = annotate('"No way," he said and walked away.');
    expect(mixed.dialogue).toBe(false);
  });

  it('空块不判为对话（不除零）', () => {
    const [chunk] = annotate('');
    expect(chunk.dialogue).toBe(false);
  });
});

describe('annotateProsody 戏剧停顿', () => {
  it('块尾省略号/破折号标记停顿', () => {
    const [ellipsis] = annotate('他欲言又止……');
    expect(ellipsis.pauseAfterMs).toBe(DRAMATIC_PAUSE_MS);
    const [asciiEllipsis] = annotate('What...');
    expect(asciiEllipsis.pauseAfterMs).toBe(DRAMATIC_PAUSE_MS);
    const [dash] = annotate('他停住了——');
    expect(dash.pauseAfterMs).toBe(DRAMATIC_PAUSE_MS);
  });

  it('普通句尾与块内省略号不标记', () => {
    const [plain] = annotate('他走了出去。');
    expect(plain.pauseAfterMs).toBe(0);
    // 省略号在块中而非块尾：块按句末标点切分时省略号句会独立成块，
    // 但直角拼接的中间省略号不应触发（只有块尾特征才停顿）
    const [mid] = annotate('等等…他来了。');
    expect(mid.pauseAfterMs).toBe(0);
  });

  it('块尾空白不干扰特征识别', () => {
    const [padded] = annotate('他欲言又止……  ');
    expect(padded.pauseAfterMs).toBe(DRAMATIC_PAUSE_MS);
  });
});
