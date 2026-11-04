/**
 * 软著用户操作手册 docx 生成器：解析 ../用户操作手册.md → ../用户操作手册.docx
 * 结构：封面（R1 配方，MIN-1 浅色盘）→ 目录（罗马页码）→ 正文（阿拉伯页码从 1 起）
 * 正文图片按 md 相对路径解析并按等比缩放嵌入，图注自动编号。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageSize } from 'image-size';
import {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  ImageRun, PageBreak, Header, Footer, PageNumber, NumberFormat,
  AlignmentType, HeadingLevel, WidthType, BorderStyle, ShadingType,
  LevelFormat, TableOfContents, TableLayoutType, SectionType,
} from 'docx';

const HERE = dirname(fileURLToPath(import.meta.url));
const MATERIALS = dirname(HERE);
const MD_PATH = join(MATERIALS, '用户操作手册.md');
const OUT_PATH = join(MATERIALS, '用户操作手册.docx');

const DOC_TITLE = 'KuroReader本地电子书阅读与知识库软件';
const DOC_SUBTITLE = '用户操作手册';
const DOC_VERSION = 'V1.25';
const HEADER_TEXT = `${DOC_TITLE}${DOC_VERSION}  ${DOC_SUBTITLE}`;

// ── MIN-1 Warm Gold（design-system.md；产品手册/极简正式） ──
const P = {
  bg: 'F3F1ED', titleColor: '000000', subtitleColor: '606060',
  metaColor: '707070', footerColor: 'A0A0A0', accent: 'D6C096',
  table: { headerBg: 'D6C096', headerText: '1A1A1A', accentLine: '000000', innerLine: 'DDD8CC', surface: 'F5F3ED' },
};

const NB = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const noBorders = { top: NB, bottom: NB, left: NB, right: NB };
const allNoBorders = { top: NB, bottom: NB, left: NB, right: NB, insideHorizontal: NB, insideVertical: NB };

// ── 封面辅助（design-system.md 原样实现） ──
function splitTitleLines(title, charsPerLine) {
  if (title.length <= charsPerLine) return [title];
  const breakAfter = new Set([...'，。、；：！？', ...'的与和及之在于为', ...'-_—–·/', ...' \t']);
  const lines = [];
  let remaining = title;
  while (remaining.length > charsPerLine) {
    let breakAt = -1;
    for (let i = charsPerLine; i >= Math.floor(charsPerLine * 0.6); i--) {
      if (i < remaining.length && breakAfter.has(remaining[i - 1])) { breakAt = i; break; }
    }
    if (breakAt === -1) {
      const limit = Math.min(remaining.length, Math.ceil(charsPerLine * 1.3));
      for (let i = charsPerLine + 1; i < limit; i++) {
        if (breakAfter.has(remaining[i - 1])) { breakAt = i; break; }
      }
    }
    if (breakAt === -1) {
      breakAt = charsPerLine;
      const prevChar = remaining[breakAt - 1];
      const nextChar = remaining[breakAt];
      if (prevChar && nextChar && !breakAfter.has(prevChar) && !breakAfter.has(nextChar)
        && /[\u4e00-\u9fff]/.test(prevChar) && /[\u4e00-\u9fff]/.test(nextChar)) breakAt -= 1;
    }
    lines.push(remaining.slice(0, breakAt).trim());
    remaining = remaining.slice(breakAt).trim();
  }
  if (remaining) lines.push(remaining);
  if (lines.length > 1 && lines[lines.length - 1].length <= 2) {
    const last = lines.pop();
    lines[lines.length - 1] += last;
  }
  return lines;
}

function calcTitleLayout(title, maxWidthTwips, preferredPt = 40, minPt = 24) {
  // 混排宽度：CJK≈pt*20，ASCII≈pt*11
  const widthOf = (text, pt) => [...text].reduce((w, ch) => w + (/[\u4e00-\u9fff，。、；：！？]/.test(ch) ? pt * 20 : pt * 11), 0);
  let titlePt = preferredPt;
  let lines;
  while (titlePt >= minPt) {
    const cpl = Math.max(2, Math.floor(maxWidthTwips / (titlePt * 20)));
    lines = splitTitleLines(title, cpl);
    if (lines.length <= 3 && lines.every((l) => widthOf(l, titlePt) <= maxWidthTwips)) break;
    titlePt -= 2;
  }
  if (!lines || lines.length > 3) {
    lines = splitTitleLines(title, Math.floor(maxWidthTwips / (minPt * 20)));
    titlePt = minPt;
  }
  return { titlePt, titleLines: lines };
}

function calcCoverSpacing(params) {
  const {
    titleLineCount = 1, titlePt = 36, hasSubtitle = false, hasEnglishLabel = false,
    metaLineCount = 0, fixedHeight = 800, pageHeight = 16838, marginTop = 0, marginBottom = 0,
  } = params;
  const SAFETY = 1200;
  const usableHeight = pageHeight - marginTop - marginBottom - SAFETY;
  const titleHeight = titleLineCount * (titlePt * 23 + 200);
  const subtitleHeight = hasSubtitle ? 12 * 23 + 600 : 0;
  const englishLabelHeight = hasEnglishLabel ? 9 * 23 + 600 : 0;
  const metaHeight = metaLineCount * (10 * 23 + 100);
  const implicitParaHeight = 3 * 300;
  const contentHeight = titleHeight + subtitleHeight + englishLabelHeight + metaHeight + fixedHeight + implicitParaHeight;
  const remainingSpace = usableHeight - contentHeight;
  const safeRemaining = Math.max(remainingSpace, 400);
  const FOOTER_MIN = 800;
  const rawTop = Math.floor(safeRemaining * 0.45);
  const rawBottom = Math.floor(safeRemaining * 0.45);
  const bottomSpacing = Math.max(rawBottom, FOOTER_MIN);
  const topSpacing = Math.max(rawTop - Math.max(0, FOOTER_MIN - rawBottom), 400);
  const midSpacing = Math.max(safeRemaining - topSpacing - bottomSpacing, 0);
  return { topSpacing, midSpacing, bottomSpacing };
}

function buildCoverR1(config) {
  const C = config.palette;
  const padL = 1200;
  const padR = 800;
  const availableWidth = 11906 - padL - padR - 300;
  const { titlePt, titleLines } = calcTitleLayout(config.title, availableWidth, 40, 24);
  const titleSize = titlePt * 2;
  const spacing = calcCoverSpacing({
    titleLineCount: titleLines.length, titlePt,
    hasSubtitle: !!config.subtitle, hasEnglishLabel: !!config.englishLabel,
    metaLineCount: (config.metaLines || []).length, fixedHeight: 400,
  });
  const accentLeft = { style: BorderStyle.SINGLE, size: 8, color: C.accent, space: 12 };
  const children = [];
  children.push(new Paragraph({ spacing: { before: spacing.topSpacing } }));
  if (config.englishLabel) {
    children.push(new Paragraph({
      indent: { left: padL, right: padR }, spacing: { after: 500 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: C.accent, space: 8 } },
      children: [new TextRun({
        text: config.englishLabel.split('').join('  '),
        size: 18, color: C.accent, font: { ascii: 'Calibri', eastAsia: 'SimHei' }, characterSpacing: 40,
      })],
    }));
  }
  for (let i = 0; i < titleLines.length; i++) {
    children.push(new Paragraph({
      indent: { left: padL },
      spacing: { after: i < titleLines.length - 1 ? 100 : 300, line: Math.ceil(titlePt * 23), lineRule: 'atLeast' },
      children: [new TextRun({
        text: titleLines[i], size: titleSize, bold: true,
        color: C.titleColor, font: { eastAsia: 'SimHei', ascii: 'Arial' },
      })],
    }));
  }
  if (config.subtitle) {
    children.push(new Paragraph({
      indent: { left: padL }, spacing: { after: 800, line: Math.ceil(18 * 23), lineRule: 'atLeast' },
      children: [new TextRun({
        text: config.subtitle, size: 36, bold: true, color: C.subtitleColor,
        font: { eastAsia: 'Microsoft YaHei', ascii: 'Arial' },
      })],
    }));
  }
  for (const line of config.metaLines || []) {
    children.push(new Paragraph({
      indent: { left: padL + 200 }, spacing: { after: 80 },
      border: { left: accentLeft },
      children: [new TextRun({
        text: line, size: 24, color: C.metaColor,
        font: { eastAsia: 'Microsoft YaHei', ascii: 'Arial' },
      })],
    }));
  }
  children.push(new Paragraph({ spacing: { before: spacing.bottomSpacing } }));
  children.push(new Paragraph({
    indent: { left: padL, right: padR },
    border: { top: { style: BorderStyle.SINGLE, size: 2, color: C.accent, space: 8 } },
    spacing: { before: 200 },
    children: [
      new TextRun({ text: config.footerLeft || '', size: 16, color: C.footerColor, font: { ascii: 'Arial' } }),
      new TextRun({ text: '                                        ' }),
      new TextRun({ text: config.footerRight || '', size: 16, color: C.footerColor, font: { ascii: 'Arial' } }),
    ],
  }));
  return [new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    borders: allNoBorders,
    rows: [new TableRow({
      height: { value: 16838, rule: 'exact' },
      children: [new TableCell({
        shading: { type: ShadingType.CLEAR, fill: C.bg }, borders: noBorders,
        children,
      })],
    })],
  })];
}

// ── 正文构件 ──
const FONT_BODY = { ascii: 'Times New Roman', eastAsia: 'SimSun' };
const FONT_HEAD = { ascii: 'Times New Roman', eastAsia: 'SimHei' };

function runsFromInline(text, base = {}) {
  // 解析 **加粗** 行内标记
  const runs = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) runs.push(new TextRun({ text: text.slice(last, m.index), font: FONT_BODY, ...base }));
    runs.push(new TextRun({ text: m[1], bold: true, font: FONT_BODY, ...base }));
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push(new TextRun({ text: text.slice(last), font: FONT_BODY, ...base }));
  if (runs.length === 0) runs.push(new TextRun({ text, font: FONT_BODY, ...base }));
  return runs;
}

function bodyPara(text) {
  return new Paragraph({
    alignment: AlignmentType.JUSTIFIED,
    indent: { firstLine: 480 },
    spacing: { line: 312, after: 80 },
    children: runsFromInline(text, { size: 24, color: '000000' }),
  });
}

let figNo = 0;
function figurePara(relPath, alt) {
  const abs = resolve(MATERIALS, relPath);
  if (!existsSync(abs)) throw new Error(`image not found: ${abs}`);
  const buf = readFileSync(abs);
  const dim = imageSize(buf);
  const displayWidth = 310; // px @96dpi ≈ 8.2cm，移动端竖屏图；过大易在短小节后留大空白
  const displayHeight = Math.round(displayWidth * (dim.height / dim.width));
  figNo += 1;
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 40 },
      keepNext: true,
      children: [new ImageRun({ data: buf, transformation: { width: displayWidth, height: displayHeight }, type: 'png' })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 160 },
      children: [new TextRun({ text: `图 ${figNo}  ${alt}`, size: 21, color: '404040', font: FONT_BODY })],
    }),
  ];
}

function mdTable(rows) {
  const header = rows[0];
  const dataRows = rows.slice(1);
  const nCols = header.length;
  const widths = nCols === 2 ? [30, 70] : Array(nCols).fill(Math.floor(100 / nCols));
  const cell = (text, isHeader, w) => new TableCell({
    children: [new Paragraph({
      spacing: { line: 312 },
      children: runsFromInline(text, { size: 21, color: isHeader ? P.table.headerText : '000000', bold: isHeader }),
    })],
    shading: isHeader ? { type: ShadingType.CLEAR, fill: P.table.headerBg } : undefined,
    margins: { top: 60, bottom: 60, left: 120, right: 120 },
    width: { size: w, type: WidthType.PERCENTAGE },
  });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 2, color: P.table.accentLine },
      bottom: { style: BorderStyle.SINGLE, size: 2, color: P.table.accentLine },
      left: NB, right: NB,
      insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: P.table.innerLine },
      insideVertical: NB,
    },
    rows: [
      new TableRow({ tableHeader: true, cantSplit: true, children: header.map((t, i) => cell(t, true, widths[i])) }),
      ...dataRows.map((r) => new TableRow({ cantSplit: true, children: r.map((t, i) => cell(t, false, widths[i])) })),
    ],
  });
}

// ── Markdown 解析（限定本手册所用子集） ──
const mdLines = readFileSync(MD_PATH, 'utf8').split(/\r?\n/);
const startIdx = mdLines.findIndex((l) => l.startsWith('## 1 '));
if (startIdx < 0) throw new Error('chapter 1 heading not found');

const numberingConfigs = [];
const bodyChildren = [];
let listRefCounter = 0;
let tableBuffer = [];

function flushTable() {
  if (tableBuffer.length === 0) return;
  bodyChildren.push(mdTable(tableBuffer));
  bodyChildren.push(new Paragraph({ spacing: { after: 120 }, children: [] }));
  tableBuffer = [];
}

for (let i = startIdx; i < mdLines.length; i++) {
  const line = mdLines[i];
  const trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    const cells = trimmed.slice(1, -1).split('|').map((c) => c.trim());
    if (cells.every((c) => /^-{2,}$/.test(c) || c === '---')) continue; // 分隔行
    tableBuffer.push(cells);
    continue;
  }
  flushTable();
  if (trimmed === '' || trimmed === '---' || trimmed === '（全文完）') continue;
  if (trimmed.startsWith('#### ')) {
    bodyChildren.push(new Paragraph({
      heading: HeadingLevel.HEADING_3,
      spacing: { before: 200, after: 100, line: 312 },
      children: [new TextRun({ text: trimmed.slice(5), bold: true, size: 24, color: '000000', font: FONT_HEAD })],
    }));
  } else if (trimmed.startsWith('### ')) {
    bodyChildren.push(new Paragraph({
      heading: HeadingLevel.HEADING_2,
      spacing: { before: 240, after: 120, line: 312 },
      children: [new TextRun({ text: trimmed.slice(4), bold: true, size: 28, color: '000000', font: FONT_HEAD })],
    }));
  } else if (trimmed.startsWith('## ')) {
    bodyChildren.push(new Paragraph({
      heading: HeadingLevel.HEADING_1,
      pageBreakBefore: true,
      alignment: AlignmentType.CENTER,
      spacing: { before: 360, after: 160, line: 312 },
      children: [new TextRun({ text: trimmed.slice(3), bold: true, size: 32, color: '000000', font: FONT_HEAD })],
    }));
  } else if (/^!\[(.*?)\]\((.*?)\)$/.test(trimmed)) {
    const m = trimmed.match(/^!\[(.*?)\]\((.*?)\)$/);
    bodyChildren.push(...figurePara(m[2], m[1]));
  } else if (trimmed.startsWith('- ')) {
    bodyChildren.push(new Paragraph({
      bullet: { level: 0 },
      alignment: AlignmentType.JUSTIFIED,
      spacing: { line: 312, after: 40 },
      children: runsFromInline(trimmed.slice(2), { size: 24, color: '000000' }),
    }));
  } else if (/^\d+\.\s/.test(trimmed)) {
    // 连续编号行共用同一 reference（中断处重开），否则每条都从 1 重新计数
    const prevLine = mdLines[i - 1] ? mdLines[i - 1].trim() : '';
    if (!/^\d+\.\s/.test(prevLine)) {
      listRefCounter += 1;
      numberingConfigs.push({
        reference: `ol-${listRefCounter}`,
        levels: [{
          level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 720, hanging: 360 } } },
        }],
      });
    }
    const ref = `ol-${listRefCounter}`;
    bodyChildren.push(new Paragraph({
      numbering: { reference: ref, level: 0 },
      alignment: AlignmentType.JUSTIFIED,
      spacing: { line: 312, after: 40 },
      children: runsFromInline(trimmed.replace(/^\d+\.\s/, ''), { size: 24, color: '000000' }),
    }));
  } else {
    bodyChildren.push(bodyPara(trimmed));
  }
}
flushTable();

// ── 页眉页脚 ──
const pageHeader = new Header({
  children: [new Paragraph({
    alignment: AlignmentType.CENTER,
    border: { bottom: { style: BorderStyle.SINGLE, size: 2, color: P.accent, space: 4 } },
    children: [new TextRun({ text: HEADER_TEXT, size: 18, color: '808080', font: FONT_BODY })],
  })],
});
const romanFooter = new Footer({
  children: [new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: '808080', font: FONT_BODY })],
  })],
});
const arabicFooter = new Footer({
  children: [new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: '808080', font: FONT_BODY })],
  })],
});

// ── 组装 ──
const doc = new Document({
  creator: 'KuroReader',
  title: `${DOC_TITLE}${DOC_VERSION}${DOC_SUBTITLE}`,
  styles: {
    default: {
      document: {
        run: { font: FONT_BODY, size: 24, color: '000000' },
        paragraph: { spacing: { line: 312 } },
      },
      heading1: {
        run: { font: FONT_HEAD, size: 32, bold: true, color: '000000' },
        paragraph: { spacing: { before: 360, after: 160, line: 312 } },
      },
      heading2: {
        run: { font: FONT_HEAD, size: 28, bold: true, color: '000000' },
        paragraph: { spacing: { before: 240, after: 120, line: 312 } },
      },
      heading3: {
        run: { font: FONT_HEAD, size: 24, bold: true, color: '000000' },
        paragraph: { spacing: { before: 200, after: 100, line: 312 } },
      },
    },
  },
  numbering: { config: numberingConfigs },
  sections: [
    { // 封面
      properties: {
        page: { size: { width: 11906, height: 16838 }, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
      },
      children: buildCoverR1({
        title: DOC_TITLE,
        subtitle: `${DOC_SUBTITLE}  ${DOC_VERSION}`,
        englishLabel: 'USER MANUAL',
        metaLines: [
          '软件名称：KuroReader本地电子书阅读与知识库软件',
          '软件版本：V1.25',
          '文档类型：用户操作手册',
          '编制日期：2026 年 9 月',
          '著作权人：【著作权人姓名】',
        ],
        footerLeft: 'KuroReader',
        footerRight: DOC_VERSION,
        palette: P,
      }),
    },
    { // 目录（罗马页码）
      properties: {
        type: SectionType.NEXT_PAGE,
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 },
          pageNumbers: { start: 1, formatType: NumberFormat.UPPER_ROMAN },
        },
      },
      headers: { default: pageHeader },
      footers: { default: romanFooter },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 240, after: 240 },
          children: [new TextRun({ text: '目  录', bold: true, size: 32, color: '000000', font: FONT_HEAD })],
        }),
        new TableOfContents('目录', { hyperlink: true, headingStyleRange: '1-3' }),
        new Paragraph({
          spacing: { before: 200 },
          children: [new TextRun({
            text: '（提示：在 Word/WPS 中右键目录选择「更新域」可刷新目录页码）',
            italics: true, size: 18, color: '909090', font: FONT_BODY,
          })],
        }),
      ],
    },
    { // 正文（阿拉伯页码从 1 起）
      properties: {
        type: SectionType.NEXT_PAGE,
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 },
          pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL },
        },
      },
      headers: { default: pageHeader },
      footers: { default: arabicFooter },
      children: bodyChildren,
    },
  ],
});

const buffer = await Packer.toBuffer(doc);
writeFileSync(OUT_PATH, buffer);
console.log(`written: ${OUT_PATH} (${(buffer.length / 1024).toFixed(0)} KB, figures=${figNo})`);
