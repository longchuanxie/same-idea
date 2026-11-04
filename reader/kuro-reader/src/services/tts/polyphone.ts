/**
 * 多音字纠音词典（TTS 送引擎文本改写，五引擎通吃的唯一机制——勘察实证：system/native/
 * neural/server/supertonic 全部纯文本入参、无一支持 SSML/音素/拼音）。
 *
 * 机制：trigger 为含多音字的上下文词组（2-4 字），replacement 与 trigger 等长且仅
 * 多音字位换成目标读音的严格同音字（声韵调全同；同音字要求单字读音唯一，防「替换字
 * 本身是多音字、词条内过检而引擎弱上下文仍读错」）。只改引擎入参，不碰原文与偏移
 * （高亮链路用 chunk.text 原文切片）。
 *
 * 词条准入门槛见 scripts/verify-polyphone.mjs（pinyin-pro 三断言）：
 * ①等长且仅一处差异；②替换字拼音与 reading 声韵调全同；③替换字单字读音唯一。
 * 词组级、宁缺毋滥；姓氏读音（仇/任/纪等）与虚词（了/的/地/得）不收——上下文无法
 * 在词组内消歧。reading 为目标读音（声调数字式，如 hang2）。
 */

export interface PolyphoneEntry {
  /** 含多音字的上下文词组（读音由词组消歧） */
  trigger: string;
  /** 等长替换串：仅多音字位换成同音字 */
  replacement: string;
  /** 多音字位的目标读音（拼音+声调数字，供文档与校验脚本比对） */
  reading: string;
}

export const POLYPHONE_ENTRIES: PolyphoneEntry[] = [
  // 行 háng（默认 xíng 易误读）
  { trigger: '银行', replacement: '银航', reading: 'hang2' },
  { trigger: '银行家', replacement: '银航家', reading: 'hang2' },
  { trigger: '行情', replacement: '航情', reading: 'hang2' },
  { trigger: '行业', replacement: '航业', reading: 'hang2' },
  { trigger: '内行', replacement: '内航', reading: 'hang2' },
  { trigger: '外行', replacement: '外航', reading: 'hang2' },
  // 长 cháng（默认 zhǎng 易误读）
  { trigger: '长城', replacement: '常城', reading: 'chang2' },
  { trigger: '长江', replacement: '常江', reading: 'chang2' },
  { trigger: '漫长', replacement: '漫常', reading: 'chang2' },
  { trigger: '长度', replacement: '常度', reading: 'chang2' },
  // 长 zhǎng
  { trigger: '成长', replacement: '成掌', reading: 'zhang3' },
  { trigger: '长大', replacement: '掌大', reading: 'zhang3' },
  { trigger: '长辈', replacement: '掌辈', reading: 'zhang3' },
  { trigger: '增长', replacement: '增掌', reading: 'zhang3' },
  // 重 chóng（默认 zhòng 易误读）
  { trigger: '重庆', replacement: '虫庆', reading: 'chong2' },
  { trigger: '重复', replacement: '虫复', reading: 'chong2' },
  { trigger: '重建', replacement: '虫建', reading: 'chong2' },
  { trigger: '重逢', replacement: '虫逢', reading: 'chong2' },
  // 还 hái（默认 huán 易误读）
  { trigger: '还有', replacement: '孩有', reading: 'hai2' },
  { trigger: '还是', replacement: '孩是', reading: 'hai2' },
  { trigger: '还没', replacement: '孩没', reading: 'hai2' },
  { trigger: '还在', replacement: '孩在', reading: 'hai2' },
  { trigger: '还要', replacement: '孩要', reading: 'hai2' },
  // 还 huán
  { trigger: '归还', replacement: '归环', reading: 'huan2' },
  // 都 dū（默认 dōu 易误读）
  { trigger: '都市', replacement: '督市', reading: 'du1' },
  { trigger: '首都', replacement: '首督', reading: 'du1' },
  // 得 dé
  { trigger: '得意', replacement: '德意', reading: 'de2' },
  // 乐 yuè（默认 lè 易误读）
  { trigger: '音乐', replacement: '音越', reading: 'yue4' },
  { trigger: '乐器', replacement: '越器', reading: 'yue4' },
  { trigger: '乐队', replacement: '越队', reading: 'yue4' },
  { trigger: '乐曲', replacement: '越曲', reading: 'yue4' },
  // 露 lòu（默认 lù 易误读）
  { trigger: '露面', replacement: '漏面', reading: 'lou4' },
  // 便 pián（默认 biàn 易误读）
  { trigger: '便宜', replacement: '骈宜', reading: 'pian2' },
  // 参 shēn（默认 cān 易误读）
  { trigger: '人参', replacement: '人申', reading: 'shen1' },
  // 差 chāi（默认 chà 易误读）
  { trigger: '出差', replacement: '出钗', reading: 'chai1' },
  // 为 wèi（默认 wéi 易误读）
  { trigger: '因为', replacement: '因位', reading: 'wei4' },
  { trigger: '为了', replacement: '位了', reading: 'wei4' },
  // 系 jì（默认 xì 易误读）
  { trigger: '系鞋带', replacement: '计鞋带', reading: 'ji4' },
  // 率 shuài（默认 lǜ 易误读）
  { trigger: '率领', replacement: '帅领', reading: 'shuai4' },
  // 种 zhòng（默认 zhǒng 易误读）
  { trigger: '播种', replacement: '播众', reading: 'zhong4' },
  // 传 zhuàn（默认 chuán 易误读）
  { trigger: '传记', replacement: '撰记', reading: 'zhuan4' },
  { trigger: '自传', replacement: '自撰', reading: 'zhuan4' },
  // 划 huá（默认 huà 易误读）
  { trigger: '划船', replacement: '滑船', reading: 'hua2' },
  // 担 dàn（默认 dān 易误读）
  { trigger: '重担', replacement: '重淡', reading: 'dan4' },
  // 弹 dàn / tán
  { trigger: '子弹', replacement: '子旦', reading: 'dan4' },
  { trigger: '导弹', replacement: '导旦', reading: 'dan4' },
  { trigger: '弹琴', replacement: '谈琴', reading: 'tan2' },
  // 缝 fèng（默认 féng 易误读）
  { trigger: '缝隙', replacement: '奉隙', reading: 'feng4' },
  // 缝 féng
  { trigger: '裁缝', replacement: '裁逢', reading: 'feng2' },
  // 塞 sài / sè（默认 sāi 易误读）
  { trigger: '塞外', replacement: '赛外', reading: 'sai4' },
  { trigger: '要塞', replacement: '要赛', reading: 'sai4' },
  { trigger: '堵塞', replacement: '堵涩', reading: 'se4' },
  // 答 dā（默认 dá 易误读）
  { trigger: '答应', replacement: '搭应', reading: 'da1' },
  // 泊 pō（默认 bó 易误读）
  { trigger: '湖泊', replacement: '湖坡', reading: 'po1' },
  // 柏 bó（默认 bǎi 易误读）
  { trigger: '柏林', replacement: '博林', reading: 'bo2' },
  // 薄 bó
  { trigger: '单薄', replacement: '单博', reading: 'bo2' },
  // 分 fèn（默认 fēn 易误读）
  { trigger: '身份', replacement: '身奋', reading: 'fen4' },
  // 教 jiāo（默认 jiào 易误读）
  { trigger: '教书', replacement: '交书', reading: 'jiao1' },
  // 降 xiáng（默认 jiàng 易误读）
  { trigger: '投降', replacement: '投祥', reading: 'xiang2' },
  // 藏 zàng（默认 cáng 易误读）
  { trigger: '西藏', replacement: '西葬', reading: 'zang4' },
  { trigger: '心脏', replacement: '心葬', reading: 'zang4' },
  // 朝 cháo（默认 zhāo 易误读）
  { trigger: '朝代', replacement: '潮代', reading: 'chao2' },
  { trigger: '王朝', replacement: '王潮', reading: 'chao2' },
  // 倒 dào（默认 dǎo 易误读）
  { trigger: '倒影', replacement: '到影', reading: 'dao4' },
  // 载 zǎi（默认 zài 易误读）
  { trigger: '记载', replacement: '记宰', reading: 'zai3' },
  // 强 qiǎng / jiàng（默认 qiáng 易误读）
  { trigger: '勉强', replacement: '勉襁', reading: 'qiang3' },
  { trigger: '倔强', replacement: '倔匠', reading: 'jiang4' },
  // 曲 qū（默认 qǔ 易误读）
  { trigger: '曲折', replacement: '驱折', reading: 'qu1' },
  // 假 jià（默认 jiǎ 易误读）
  { trigger: '放假', replacement: '放架', reading: 'jia4' },
  { trigger: '暑假', replacement: '暑架', reading: 'jia4' },
  // 咽 yān（默认 yàn 易误读）
  { trigger: '咽喉', replacement: '烟喉', reading: 'yan1' },
  // 扇 shàn
  { trigger: '扇子', replacement: '善子', reading: 'shan4' },
  // 丧 sāng（默认 sàng 易误读）
  { trigger: '丧事', replacement: '桑事', reading: 'sang1' },
];

/** 模块级索引：首字符分桶，桶内 trigger 长度降序（最长匹配优先，防「银行」截断「银行家」） */
const ENTRY_INDEX: Map<string, PolyphoneEntry[]> = (() => {
  const map = new Map<string, PolyphoneEntry[]>();
  for (const entry of POLYPHONE_ENTRIES) {
    const bucket = map.get(entry.trigger[0]);
    if (bucket) bucket.push(entry);
    else map.set(entry.trigger[0], [entry]);
  }
  for (const bucket of map.values()) {
    bucket.sort((a, b) => b.trigger.length - a.trigger.length);
  }
  return map;
})();

/**
 * 多音字纠音改写（纯函数、确定性）：单遍扫描，逐位置桶内最长匹配，命中即替换并
 * 跳过整个 trigger 长度；无命中返回原串。只影响送引擎文本，原文偏移链路不经此。
 */
export function applyPolyphoneFix(text: string): string {
  let result = '';
  let index = 0;
  let changed = false;
  while (index < text.length) {
    const bucket = ENTRY_INDEX.get(text[index]);
    let matched: PolyphoneEntry | null = null;
    if (bucket) {
      for (const entry of bucket) {
        if (text.startsWith(entry.trigger, index)) {
          matched = entry;
          break;
        }
      }
    }
    if (matched) {
      result += matched.replacement;
      index += matched.trigger.length;
      changed = true;
    } else {
      result += text[index];
      index += 1;
    }
  }
  return changed ? result : text;
}
