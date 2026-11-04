/**
 * 软著源程序材料生成器：拼接 src（ts/tsx/css，不含测试）与 android 主源（java），
 * 按路径排序、块注释标注文件路径，生成 50 行/页的分页 docx（前 30 页 + 后 30 页）。
 * 输出：../源程序材料/KuroReader源程序.docx 与 全量清单.txt（核对用）。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import {
  Document, Packer, Paragraph, TextRun, Header, Footer, PageNumber, NumberFormat,
  AlignmentType, BorderStyle, PageBreak,
} from 'docx';

const HERE = dirname(fileURLToPath(import.meta.url));
const MATERIALS = dirname(HERE);
const REPO_ROOT = join(MATERIALS, '..', '..');
const OUT_DIR = join(MATERIALS, '源程序材料');
mkdirSync(OUT_DIR, { recursive: true });

const DOC_TITLE = 'KuroReader本地电子书阅读与知识库软件';
const DOC_VERSION = 'V1.25';

// 收集源文件：src 下 ts/tsx/css（排除 *.test.*、*.spec.*），android/app/src/main 下 java
const findCmd = process.platform === 'win32'
  ? 'git ls-files'
  : 'git ls-files';
const tracked = execSync(findCmd, { cwd: REPO_ROOT, encoding: 'utf8' })
  .split(/\r?\n/)
  .filter(Boolean);
const files = tracked
  .filter((f) => /^src\//.test(f) && /\.(ts|tsx|css)$/.test(f) && !/\.test\.|\.spec\./.test(f))
  .concat(tracked.filter((f) => /^android\/app\/src\/main\/.*\.java$/.test(f)))
  .sort();

// 拼接全量清单：块注释分隔行 + 文件内容
const listing = [];
for (const f of files) {
  listing.push(`/* ===== ${f.replace(/\\/g, '/')} ===== */`);
  const content = readFileSync(join(REPO_ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  const lines = content.split('\n');
  if (lines[lines.length - 1] === '') lines.pop(); // 去文件末尾空行，分隔行已隔开
  listing.push(...lines);
}
const totalLinesRaw = listing.length;

// 行宽整形：Tab→2 空格、去行尾空白、超宽行硬折行（CJK 记 2 宽；页宽约可容 100+ 宽度单位，取 100 保守值）
const WRAP_WIDTH = 100;
const widthUnits = (s) => [...s].reduce((w, ch) => w + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1), 0);
const listingWrapped = [];
for (const raw of listing) {
  const line = raw.replace(/\t/g, '  ').replace(/\s+$/, '');
  if (widthUnits(line) <= WRAP_WIDTH) {
    listingWrapped.push(line);
    continue;
  }
  let rest = line;
  while (widthUnits(rest) > WRAP_WIDTH) {
    let cut = 0;
    let w = 0;
    for (const ch of rest) {
      const cw = /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
      if (w + cw > WRAP_WIDTH) break;
      w += cw;
      cut += 1;
    }
    listingWrapped.push(rest.slice(0, cut));
    rest = '    ' + rest.slice(cut);
  }
  listingWrapped.push(rest);
}
const totalLines = listingWrapped.length;
writeFileSync(join(OUT_DIR, '全量源代码清单.txt'), listingWrapped.join('\n'), 'utf8');

// 分页：50 行/页；取前 30 页 + 后 30 页
const LINES_PER_PAGE = 50;
const FRONT_PAGES = 30;
const BACK_PAGES = 30;
const totalPages = Math.ceil(totalLines / LINES_PER_PAGE);
const frontLines = listingWrapped.slice(0, FRONT_PAGES * LINES_PER_PAGE);
const backLines = listingWrapped.slice(Math.max(0, totalLines - BACK_PAGES * LINES_PER_PAGE));
const pages = [];
for (let i = 0; i < FRONT_PAGES; i++) pages.push(frontLines.slice(i * LINES_PER_PAGE, (i + 1) * LINES_PER_PAGE));
for (let i = 0; i < BACK_PAGES; i++) pages.push(backLines.slice(i * LINES_PER_PAGE, (i + 1) * LINES_PER_PAGE));

const FONT_CODE = { ascii: 'Consolas', eastAsia: 'SimSun' };
const children = [];
pages.forEach((page, pIdx) => {
  const runs = [];
  page.forEach((line, lIdx) => {
    if (lIdx > 0) runs.push(new TextRun({ text: '', break: 1 }));
    runs.push(new TextRun({ text: line.length ? line : ' ', size: 16, font: FONT_CODE, color: '1A1A1A' }));
  });
  if (pIdx < pages.length - 1) runs.push(new PageBreak());
  children.push(new Paragraph({
    spacing: { line: 240, lineRule: 'exact', before: 0, after: 0 },
    children: runs,
  }));
});

const doc = new Document({
  creator: 'KuroReader',
  title: `${DOC_TITLE}${DOC_VERSION}源程序`,
  styles: {
    default: {
      document: {
        run: { font: FONT_CODE, size: 16, color: '1A1A1A' },
        paragraph: { spacing: { line: 240, lineRule: 'exact' } },
      },
    },
  },
  sections: [{
    properties: {
      page: {
        size: { width: 11906, height: 16838 },
        margin: { top: 1134, bottom: 1134, left: 1440, right: 1134 },
        pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL },
      },
    },
    headers: {
      default: new Header({
        children: [new Paragraph({
          alignment: AlignmentType.CENTER,
          border: { bottom: { style: BorderStyle.SINGLE, size: 2, color: '999999', space: 4 } },
          children: [new TextRun({
            text: `${DOC_TITLE}${DOC_VERSION}  源程序（前30页＋后30页，每页50行）`,
            size: 18, color: '808080', font: { ascii: 'Times New Roman', eastAsia: 'SimSun' },
          })],
        })],
      }),
    },
    footers: {
      default: new Footer({
        children: [new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: '808080' })],
        })],
      }),
    },
    children,
  }],
});

const buffer = await Packer.toBuffer(doc);
writeFileSync(join(OUT_DIR, 'KuroReader源程序.docx'), buffer);
console.log(JSON.stringify({
  files: files.length,
  totalLines,
  totalPages,
  listingPages: pages.length,
  output: join(OUT_DIR, 'KuroReader源程序.docx'),
  sizeKB: Math.round(buffer.length / 1024),
}, null, 2));
