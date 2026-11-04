/**
 * 多音字纠音词典质量门（词条准入校验，dev 依赖 pinyin-pro，不进运行时 bundle）。
 * 三断言全过才准入库（exit 0），否则 exit 1 并逐条列出失败原因：
 * ① trigger/replacement 等长，且仅多音字位一处差异（非差异位逐字符相同）；
 * ② 差异位替换字的拼音与 reading 声韵调全同；
 * ③ 差异位替换字单字（无上下文）读音唯一——禁止选 差/还/长 类多音字做替换字
 *   （带词条上下文可能过检而引擎弱上下文仍读错）。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { pinyin } from 'pinyin-pro';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(scriptDir, '..', 'src', 'services', 'tts', 'polyphone.ts'), 'utf8');

// 词条行格式固定：{ trigger: '…', replacement: '…', reading: '…' },
const ENTRY_PATTERN = /\{\s*trigger:\s*'([^']+)',\s*replacement:\s*'([^']+)',\s*reading:\s*'([^']+)'/g;
const entries = [];
for (const match of source.matchAll(ENTRY_PATTERN)) {
  entries.push({ trigger: match[1], replacement: match[2], reading: match[3] });
}

const failures = [];
if (entries.length === 0) failures.push('未从 polyphone.ts 解析到任何词条（格式漂移？）');

const uniqueReadings = (ch) => {
  const raw = pinyin(ch, { multiple: true, toneType: 'num' });
  const list = Array.isArray(raw) ? raw : [raw];
  return [...new Set(list)];
};

for (const entry of entries) {
  const label = `${entry.trigger} -> ${entry.replacement} (${entry.reading})`;
  if (entry.trigger.length !== entry.replacement.length) {
    failures.push(`[断言①] 等长失败: ${label}`);
    continue;
  }
  const diffIndexes = [];
  for (let i = 0; i < entry.trigger.length; i++) {
    if (entry.trigger[i] !== entry.replacement[i]) diffIndexes.push(i);
  }
  if (diffIndexes.length === 0) {
    failures.push(`[断言①] 无差异位: ${label}`);
    continue;
  }
  if (diffIndexes.length > 1) {
    failures.push(`[断言①] 差异位多于一处（${diffIndexes.join(',')}）: ${label}`);
    continue;
  }
  const replaceChar = entry.replacement[diffIndexes[0]];
  const readings = uniqueReadings(replaceChar);
  if (readings.length !== 1) {
    failures.push(`[断言③] 替换字「${replaceChar}」单字读音不唯一（${readings.join('/')}）: ${label}`);
    continue;
  }
  if (readings[0] !== entry.reading) {
    failures.push(`[断言②] 替换字「${replaceChar}」读音 ${readings[0]} 与 reading ${entry.reading} 不全同: ${label}`);
  }
}

if (failures.length > 0) {
  console.error(`verify-polyphone: ${failures.length}/${entries.length} 条词条未过质量门`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`verify-polyphone: ${entries.length} 条词条全部通过三断言（等长/同音/替换字读音唯一）`);
