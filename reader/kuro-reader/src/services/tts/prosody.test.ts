import { describe, expect, it } from 'vitest';

import {
  annotateProsody,
  CLAUSE_PAUSE_MS,
  DRAMATIC_PAUSE_MS,
  PARAGRAPH_PAUSE_MS,
  resolvePauseAfterMs,
  SENTENCE_PAUSE_MS,
} from './prosody';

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

  it('普通句尾取句读档，块内省略号不抬档', () => {
    const [plain] = annotate('他走了出去。');
    expect(plain.pauseAfterMs).toBe(SENTENCE_PAUSE_MS);
    // 省略号在块中而非块尾：不抬到戏剧档（句末句号仍按句读档）
    const [mid] = annotate('等等…他来了。');
    expect(mid.pauseAfterMs).toBe(SENTENCE_PAUSE_MS);
    // 无标点尾：0 档（立即推进）
    const [bare] = annotate('没有任何标点尾巴');
    expect(bare.pauseAfterMs).toBe(0);
  });

  it('块尾空白不干扰特征识别', () => {
    const [padded] = annotate('他欲言又止……  ');
    expect(padded.pauseAfterMs).toBe(DRAMATIC_PAUSE_MS);
  });

  it('annotateProsody 走停顿阶梯（段末块带段间档）', () => {
    const [paragraph] = annotate('他走了。\n\n');
    expect(paragraph.pauseAfterMs).toBe(PARAGRAPH_PAUSE_MS);
  });
});

describe('resolvePauseAfterMs 停顿阶梯', () => {
  it('段末（尾随换行）取段间档', () => {
    expect(resolvePauseAfterMs('他走了出去。\n\n')).toBe(PARAGRAPH_PAUSE_MS);
    expect(resolvePauseAfterMs('他说：\n')).toBe(PARAGRAPH_PAUSE_MS);
  });

  it('省略号/破折号取戏剧档', () => {
    expect(resolvePauseAfterMs('他欲言又止……')).toBe(DRAMATIC_PAUSE_MS);
    expect(resolvePauseAfterMs('他停住了——')).toBe(DRAMATIC_PAUSE_MS);
    expect(resolvePauseAfterMs('What...')).toBe(DRAMATIC_PAUSE_MS);
  });

  it('句末标点取句读档', () => {
    expect(resolvePauseAfterMs('他走了出去。')).toBe(SENTENCE_PAUSE_MS);
    expect(resolvePauseAfterMs('真的吗？')).toBe(SENTENCE_PAUSE_MS);
    expect(resolvePauseAfterMs('Really? ')).toBe(SENTENCE_PAUSE_MS);
    expect(resolvePauseAfterMs('It is done.')).toBe(SENTENCE_PAUSE_MS);
  });

  it('软边界收口取子句档', () => {
    expect(resolvePauseAfterMs('念到一半，')).toBe(CLAUSE_PAUSE_MS);
    expect(resolvePauseAfterMs('他说完：')).toBe(CLAUSE_PAUSE_MS);
  });

  it('无标点尾取 0 档', () => {
    expect(resolvePauseAfterMs('没有任何标点')).toBe(0);
  });

  it('优先级取 max：段末叠加标点档不丢高档', () => {
    expect(resolvePauseAfterMs('他欲言又止……\n\n')).toBe(DRAMATIC_PAUSE_MS); // max(450, 600)
    expect(resolvePauseAfterMs('他走了。\n\n')).toBe(PARAGRAPH_PAUSE_MS);     // max(450, 300)
    expect(resolvePauseAfterMs('念到一半，\n')).toBe(PARAGRAPH_PAUSE_MS);    // max(450, 120)
  });

  it('尾随闭引号吸收后判档（句末标点在引号内）', () => {
    expect(resolvePauseAfterMs('“我走了。”')).toBe(SENTENCE_PAUSE_MS);
    expect(resolvePauseAfterMs('“我走了。”  ')).toBe(SENTENCE_PAUSE_MS);
  });

  it('paragraphEnd 显式传入：被剥离尾随换行的段末块仍取段间档', () => {
    expect(resolvePauseAfterMs('“我走了。”', true)).toBe(PARAGRAPH_PAUSE_MS);
    expect(resolvePauseAfterMs('他说完。', true)).toBe(PARAGRAPH_PAUSE_MS);
  });

  it('空文本取 0 档（显式段末取段间档）', () => {
    expect(resolvePauseAfterMs('')).toBe(0);
    expect(resolvePauseAfterMs('', true)).toBe(PARAGRAPH_PAUSE_MS);
  });
});
