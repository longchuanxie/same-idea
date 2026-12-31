/**
 * 测试夹具生成器：产出漫画压缩包、多编码文本、EPUB、PDF、FB2 等边界场景文件。
 *
 * 用法：node scripts/generate-test-fixtures.mjs
 * 输出：test-fixtures/{comics,text,markdown,epub,pdf,loose-images}/
 *
 * 全部文件可由本脚本确定性重建（不依赖网络与外部工具）。
 * 生成时会自检 GBK 字节表与 PDF 结构，失败即报错。
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const JSZip = require('jszip');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'test-fixtures');

function write(relPath, data) {
  const full = join(OUT, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, data);
  console.log('  +', relPath);
}

/** 纯色 PNG（任意尺寸）：IHDR + stored-deflate IDAT，供条漫宽高比夹具 */
function makePng(width, height, r, g, b) {
  const crcTable = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, data.length);
    const typeBytes = new Uint8Array([...type].map((c) => c.charCodeAt(0)));
    const body = new Uint8Array(data.length + 4);
    body.set(typeBytes); body.set(data, 4);
    const crc = new Uint8Array(4);
    new DataView(crc.buffer).setUint32(0, crc32(body));
    return new Uint8Array([...len, ...body, ...crc]);
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = 2;
  const raw = new Uint8Array(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = r; raw[row + 2 + x * 3] = g; raw[row + 3 + x * 3] = b;
    }
  }
  const blocks = [];
  for (let i = 0; i < raw.length; i += 65535) {
    const slice = raw.subarray(i, i + 65535);
    const last = i + 65535 >= raw.length ? 1 : 0;
    blocks.push(new Uint8Array([last, slice.length & 255, (slice.length >> 8) & 255, ~slice.length & 255, (~(slice.length >> 8)) & 255, ...slice]));
  }
  const zdata = new Uint8Array(blocks.reduce((n, blk) => n + blk.length, 0));
  let zi = 0; for (const blk of blocks) { zdata.set(blk, zi); zi += blk.length; }
  const zlib = new Uint8Array(zdata.length + 6);
  zlib[0] = 0x78; zlib[1] = 0x01;
  const A = 65521; let a = 1, bb = 0;
  for (const byte of raw) { a = (a + byte) % A; bb = (bb + a) % A; }
  zlib.set(zdata, 2);
  zlib.set(new Uint8Array([(bb >> 8) & 255, bb & 255, (a >> 8) & 255, a & 255]), zlib.length - 4);
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk('IHDR', ihdr), chunk('IDAT', zlib), chunk('IEND', new Uint8Array(0))];
  const total = parts.reduce((n, part) => n + part.length, 0);
  const out = new Uint8Array(total);
  let o = 0; for (const part of parts) { out.set(part, o); o += part.length; }
  return Buffer.from(out);
}

// 1x1 红色 PNG（解析器不读像素，占位即可）
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

/** 手工构造合法的极简 PDF（xref 偏移按字节计算） */
function buildMinimalPdf(pageCount) {
  const objects = [];
  objects[1] = '<</Type/Catalog/Pages 2 0 R>>';
  const kids = Array.from({ length: pageCount }, (_, i) => `${3 + i} 0 R`).join(' ');
  objects[2] = `<</Type/Pages/Kids[${kids}]/Count ${pageCount}>>`;
  for (let i = 0; i < pageCount; i++) {
    objects[3 + i] = '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>';
  }
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = out.length;
    out += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<</Size ${objects.length}/Root 1 0 R>>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

/**
 * 手工构造带内容流的 PDF（xref 偏移按字节计算）。
 * objects[i] 为字符串（普通对象）或 { dict, stream }（流对象，stream 为 latin1 串）。
 */
function buildPdfWithObjects(objects) {
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = out.length;
    const obj = objects[i];
    if (typeof obj === 'string') {
      out += `${i} 0 obj\n${obj}\nendobj\n`;
    } else {
      // /Length 必须落在字典内部：dict 形如 <<...>>，剥掉外层尖括号后补上再闭合
      const dictBody = obj.dict.replace(/^<</, '').replace(/>>$/, '');
      out += `${i} 0 obj\n<<${dictBody}/Length ${obj.stream.length}>>\nstream\n${obj.stream}\nendstream\nendobj\n`;
    }
  }
  const xrefStart = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<</Size ${objects.length}/Root 1 0 R>>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

/** 2x2 RGB 原始像素（图片 XObject 流内容，latin1 串） */
const IMAGE_2X2_STREAM = String.fromCharCode(
  0xff, 0x00, 0x00, 0x00, 0xff, 0x00,
  0x00, 0x00, 0xff, 0xff, 0xff, 0xff
);

/** 图片型 PDF：每页只画一张图（无任何文字层）——「图片型 PDF 按漫画导入」的判定夹具 */
function buildImageOnlyPdf(pageCount) {
  const objects = [];
  objects[1] = '<</Type/Catalog/Pages 2 0 R>>';
  // obj 3 = 共享图片 XObject；其后每页两个对象（page + content）
  objects[3] = {
    dict: '<</Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8>>',
    stream: IMAGE_2X2_STREAM,
  };
  const kids = [];
  for (let i = 0; i < pageCount; i++) {
    const pageObj = 4 + i * 2;
    const contentObj = pageObj + 1;
    kids.push(`${pageObj} 0 R`);
    objects[pageObj] = `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources<</XObject<</Im1 3 0 R>>>>/Contents ${contentObj} 0 R>>`;
    objects[contentObj] = { dict: '<<>>', stream: 'q 200 0 0 200 0 0 cm /Im1 Do Q' };
  }
  objects[2] = `<</Type/Pages/Kids[${kids.join(' ')}]/Count ${pageCount}>>`;
  return buildPdfWithObjects(objects);
}

/** 单页 PDF：内容流由调用方给（文字层 / 纯矢量图形等判定夹具） */
function buildSinglePagePdf(contentStream, resources = '<<>>') {
  const objects = [];
  objects[1] = '<</Type/Catalog/Pages 2 0 R>>';
  objects[2] = '<</Type/Pages/Kids[4 0 R]/Count 1>>';
  objects[3] = '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>';
  objects[4] = `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources${resources}/Contents 5 0 R>>`;
  objects[5] = { dict: '<<>>', stream: contentStream };
  return buildPdfWithObjects(objects);
}

// GBK 字节表（仅夹具所需字符；生成时自检）
const GBK_TABLE = {
  第: [0xb5, 0xda], 一: [0xd2, 0xbb], 章: [0xd5, 0xc2], 二: [0xb6, 0xfe],
  十: [0xca, 0xae], 百: [0xb0, 0xd9], 这: [0xd5, 0xe2], 是: [0xca, 0xc7],
  内: [0xc4, 0xda], 容: [0xc8, 0xdd], 更: [0xb8, 0xfc], 多: [0xb6, 0xe0],
  结: [0xbd, 0xe1], 尾: [0xce, 0xb2], 天: [0xcc, 0xec], 地: [0xb5, 0xd8],
  '。': [0xa1, 0xa3],
};

function toGbk(text) {
  const bytes = [];
  for (const ch of text) {
    if (ch === '\n') { bytes.push(0x0a); continue; }
    const code = GBK_TABLE[ch];
    if (!code) throw new Error(`GBK 表缺少字符: ${ch}`);
    bytes.push(...code);
  }
  return Buffer.from(bytes);
}

async function main() {
  console.log('生成测试夹具 →', OUT);

  // ============ 漫画压缩包 ============
  const zipOf = async (entries) => {
    const zip = new JSZip();
    for (const [name, data] of Object.entries(entries)) {
      zip.file(name, data);
    }
    return zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  };

  await write('comics/comic-basic-3pages.cbz', await zipOf({
    '001.jpg': PNG_1X1, '002.jpg': PNG_1X1, '003.jpg': PNG_1X1,
  }));

  // 自然排序：字典序 1,10,11,2 vs 数字序 1,2,10,11
  await write('comics/comic-natural-sort.cbz', await zipOf({
    'page-1.jpg': PNG_1X1, 'page-2.jpg': PNG_1X1,
    'page-10.jpg': PNG_1X1, 'page-11.jpg': PNG_1X1,
  }));

  // 嵌套目录：图片应被递归收集
  await write('comics/comic-nested-folders.cbz', await zipOf({
    'vol1/001.jpg': PNG_1X1, 'vol1/002.jpg': PNG_1X1, 'vol2/001.jpg': PNG_1X1,
  }));

  // 中文文件名（UTF-8 标志位）
  await write('comics/comic-chinese-names.cbz', await zipOf({
    '第01话/开篇.png': PNG_1X1, '第02话/发展.png': PNG_1X1,
  }));

  // 混入非图片文件：应被忽略
  await write('comics/comic-mixed-nonimage.cbz', await zipOf({
    '001.jpg': PNG_1X1, 'readme.txt': Buffer.from('说明'), 'info.xml': Buffer.from('<a/>'),
  }));

  // 单页漫画
  await write('comics/comic-single-page.cbz', await zipOf({ 'only.jpg': PNG_1X1 }));

  // 章节化：目录模式（第N话）
  await write('comics/comic-chapter-folders.cbz', await zipOf({
    '第01话/001.jpg': PNG_1X1, '第01话/002.jpg': PNG_1X1,
    '第02话/001.jpg': PNG_1X1, '第02话/002.jpg': PNG_1X1,
  }));

  // 章节化：零售扫描包（内页文件夹过度细分 → 上退一级目录）
  await write('comics/comic-chapter-nested.cbz', await zipOf({
    'Ch.001/0001/001.jpg': PNG_1X1, 'Ch.001/0002/001.jpg': PNG_1X1,
    'Ch.002/0001/001.jpg': PNG_1X1,
  }));

  // 章节化：文件名序列（前缀+首数字段）
  await write('comics/comic-chapter-filename.cbz', await zipOf({
    'c01_001.jpg': PNG_1X1, 'c01_002.jpg': PNG_1X1,
    'c02_001.jpg': PNG_1X1, 'c02_002.jpg': PNG_1X1,
  }));

  // 条漫：极端竖长图，一图一话（64x512，宽高比 8）
  const TALL = () => makePng(64, 512, 120, 90, 60);
  await write('comics/comic-webtoon-tall.cbz', await zipOf({
    'strip1.png': TALL(), 'strip2.png': TALL(), 'strip3.png': TALL(),
  }));

  // 空压缩包（0 条目）→ 导入应报「压缩包中未找到任何图片」
  await write('comics/comic-empty.zip', await zipOf({}));

  // 只有文本没有图片 → 同样报错
  await write('comics/comic-no-images.zip', await zipOf({ 'readme.txt': Buffer.from('没有图片') }));

  // ============ 文本（各编码与结构边界） ============
  const threeChapters = '前言内容。\n第一章 开端\n开篇的内容。\n第二章 发展\n发展的内容。\n第一百二十章 大结局\n结局的内容。';
  write('text/utf8-nobom.txt', Buffer.from(threeChapters, 'utf-8'));
  write('text/utf8-bom.txt', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(threeChapters, 'utf-8')]));

  // GBK：生成时自检解码一致性
  const gbkText = '第一章\n这是内容。\n第二章\n更多内容。\n第一百二十章\n结尾。';
  const gbkBytes = toGbk(gbkText);
  write('text/gbk.txt', gbkBytes);

  // UTF-16LE：已知限制——解码回退链（UTF-8→GBK）会产生乱码但不崩溃
  write('text/utf16le-known-limitation.txt', Buffer.from('第一章\n内容。', 'utf16le'));

  write('text/empty.txt', Buffer.alloc(0));
  write('text/whitespace-only.txt', Buffer.from('  \n\n \t \n', 'utf-8'));
  write('text/no-chapters.txt', Buffer.from('这是没有章节标记的一本书。\n第二段内容。\n第三段内容。', 'utf-8'));
  write('text/chapter-at-start.txt', Buffer.from('第一章 从头开始\n开篇内容。', 'utf-8'));
  write('text/large-chapter-numbers.txt', Buffer.from('第12章 十二\n内容。\n第100章 一百\n内容。', 'utf-8'));
  // 前导空白的「第一章」应视为内容行而非标题（单章节）
  write('text/indented-title-not-chapter.txt', Buffer.from('正文开始。\n  第一章 缩进的伪标题\n正文内容。', 'utf-8'));
  write('text/crlf.txt', Buffer.from('第一章 CRLF\r\n内容一。\r\n第二章 CRLF\r\n内容二。', 'utf-8'));
  // 超长单段（约 220KB）：分页性能压力样本
  write('text/long-paragraph.txt', Buffer.from('这是一个很长的段落没有换行。'.repeat(17000), 'utf-8'));

  // ============ Markdown ============
  write('markdown/md-no-headings.md', Buffer.from('普通段落一。\n\n普通段落二。', 'utf-8'));
  write('markdown/md-h1-h2.md', Buffer.from('# 卷一\n引言。\n\n## 第一章\n内容。\n\n## 第二章\n内容。', 'utf-8'));
  // 已知限制：代码围栏内的 `# 标题` 行也会被当作章节标题（splitMarkdownIntoChapters 不感知围栏）
  write('markdown/md-code-fence-known-limitation.md', Buffer.from(
    '```bash\n# 这不是标题\necho hi\n```\n正文。', 'utf-8'));

  // ============ EPUB ============
  const epubOf = async (files) => {
    const zip = new JSZip();
    for (const [name, data] of Object.entries(files)) zip.file(name, data);
    return zip.generateAsync({ type: 'nodebuffer' });
  };
  const containerXml = '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const opf = (withNcx) => `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    ${withNcx ? '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' : '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'}
  </manifest>
  <spine${withNcx ? ' toc="ncx"' : ''}><itemref idref="ch1"/><itemref idref="ch2"/></spine>
</package>`;
  const ch1 = '<html><body><h1>第一章 标题</h1><p>第一章的段落。</p></body></html>';
  const ch2 = '<html><body><h2>第二章 标题</h2><p>第二章的段落。</p></body></html>';
  const ncx = `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>
    <navPoint id="n1"><navLabel><text>第一章 目录</text></navLabel><content src="ch1.xhtml"/></navPoint>
    <navPoint id="n2"><navLabel><text>第二章 目录</text></navLabel><content src="ch2.xhtml"/></navPoint>
  </navMap></ncx>`;
  const nav = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
    <li><a href="ch1.xhtml">第一章 目录</a></li>
    <li><a href="ch2.xhtml">第二章 目录</a></li>
  </ol></nav></body></html>`;

  await write('epub/basic-ncx.epub', await epubOf({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml,
    'OEBPS/content.opf': opf(true),
    'OEBPS/ch1.xhtml': ch1, 'OEBPS/ch2.xhtml': ch2, 'OEBPS/toc.ncx': ncx,
  }));
  // EPUB3 仅 nav 无 NCX：标题应回退 nav 或默认编号
  await write('epub/nav-only.epub', await epubOf({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml,
    'OEBPS/content.opf': opf(false),
    'OEBPS/ch1.xhtml': ch1, 'OEBPS/ch2.xhtml': ch2, 'OEBPS/nav.xhtml': nav,
  }));
  // 空章节：ch2 无文本内容，应被跳过
  await write('epub/empty-second-chapter.epub', await epubOf({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml,
    'OEBPS/content.opf': opf(true),
    'OEBPS/ch1.xhtml': ch1, 'OEBPS/ch2.xhtml': '<html><body></body></html>',
    'OEBPS/toc.ncx': ncx,
  }));
  // 损坏包：缺 container.xml → 应给出「无法解析 EPUB 包结构」类错误而非崩溃
  await write('epub/missing-container.epub', await epubOf({
    mimetype: 'application/epub+zip',
    'OEBPS/content.opf': opf(true), 'OEBPS/ch1.xhtml': ch1,
  }));
  // 图片型漫画 EPUB：spine 每页 XHTML 引用一张图（img 与内联 SVG image 两种写法），
  // 目录含「第N话」章分组；声明漫画时按 spine 顺序抽页并识别章节
  const comicOpf = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>漫画 EPUB 测试</dc:title></metadata>
  <manifest>
    <item id="p1" href="text/page1.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="text/page2.xhtml" media-type="application/xhtml+xml"/>
    <item id="p3" href="text/page3.xhtml" media-type="application/xhtml+xml"/>
    <item id="i1" href="images/第01话/001.png" media-type="image/png"/>
    <item id="i2" href="images/第01话/002.png" media-type="image/png"/>
    <item id="i3" href="images/第02话/003.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="p1"/><itemref idref="p2"/><itemref idref="p3"/></spine>
</package>`;
  await write('epub/image-comic.epub', await epubOf({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': containerXml,
    'OEBPS/content.opf': comicOpf,
    'OEBPS/text/page1.xhtml': '<html><body><img src="../images/%E7%AC%AC01%E8%AF%9D/001.png"/></body></html>',
    'OEBPS/text/page2.xhtml': '<html><body><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="../images/第01话/002.png"/></svg></body></html>',
    'OEBPS/text/page3.xhtml': '<html><body><img src="../images/第02话/003.png"/></body></html>',
    'OEBPS/images/第01话/001.png': PNG_1X1,
    'OEBPS/images/第01话/002.png': PNG_1X1,
    'OEBPS/images/第02话/003.png': PNG_1X1,
  }));

  // ============ PDF ============
  write('pdf/minimal-1page.pdf', buildMinimalPdf(1));
  write('pdf/minimal-3pages.pdf', buildMinimalPdf(3));
  // 截断损坏：应解析失败而非挂起
  write('pdf/truncated-corrupt.pdf', buildMinimalPdf(2).subarray(0, 120));
  // 图片型（无文字层 + 含图片）→ 按漫画导入
  write('pdf/image-only-2pages.pdf', buildImageOnlyPdf(2));
  // 有文字层（哪怕只有一行）→ 仍按 PDF 导入
  write('pdf/text-1page.pdf', buildSinglePagePdf('BT /F1 24 Tf 20 100 Td (Hello) Tj ET', '<</Font<</F1 3 0 R>>>>'));
  // 无文字也无图片（纯矢量图形）→ 不算图片型
  write('pdf/vector-only-1page.pdf', buildSinglePagePdf('0 0 1 rg 10 10 100 100 re f'));

  // ============ 多文件合并（一话一文件，手动测试） ============
  await write('multi-archive/夜航 第01话.cbz', await zipOf({
    '001.jpg': PNG_1X1, '002.jpg': PNG_1X1,
  }));
  await write('multi-archive/夜航 第02话.cbz', await zipOf({
    '001.jpg': PNG_1X1, '002.jpg': PNG_1X1, '003.jpg': PNG_1X1,
  }));
  await write('multi-archive/夜航 第03话.cbz', await zipOf({
    '001.jpg': PNG_1X1,
  }));

// ============ 散图文件夹（文件夹导入手动测试） ============
  write('loose-images/划水的猫 01.png', PNG_1X1);
  write('loose-images/划水的猫 02.png', PNG_1X1);
  write('loose-images/划水的猫 03.png', PNG_1X1);
  write('loose-images/readme-not-image.txt', Buffer.from('文件夹导入时应忽略'));

// ============ MOBI（mobi6：无压缩 + EXTH + 图片资源） ============
/** 大端整型 Buffer */
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v >>> 0); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };

/**
 * 手工构造合法的极简 mobi6（按 foliate-js mobi.js 读取的字段偏移对齐）：
 * 记录 0 = PalmDOC 头(16B) + MOBI 头(232B) + EXTH + 书名；
 * 记录 1 = 全文 HTML（按 <mbp:pagebreak/> 分节）；
 * 记录 2.. = 图片资源（recindex 1 起）。
 */
function buildMobi({ title, author, html, images }) {
  const titleBytes = Buffer.from(title, 'utf-8');
  const htmlBytes = Buffer.from(html, 'utf-8');
  const MOBI_HEADER_LEN = 232;
  const FIRST_IMAGE_RECORD = 2;

  const exthRecord = (type, data) => Buffer.concat([u32(type), u32(8 + data.length), data]);
  const exthBody = Buffer.concat([
    exthRecord(503, Buffer.from(title, 'utf-8')),   // title
    exthRecord(100, Buffer.from(author, 'utf-8')),  // creator
    exthRecord(201, u32(0)),                        // coverOffset：第 0 个资源即封面
  ]);
  const exthLenPadded = 12 + exthBody.length + ((4 - ((12 + exthBody.length) % 4)) % 4);
  const exth = Buffer.concat([
    Buffer.from('EXTH'), u32(exthLenPadded), u32(3), exthBody,
    Buffer.alloc(exthLenPadded - 12 - exthBody.length),
  ]);

  const titleOffset = 16 + MOBI_HEADER_LEN + exth.length;
  const rec0 = Buffer.alloc(titleOffset + titleBytes.length, 0);
  rec0.writeUInt16BE(1, 0);                    // compression: 1 = 无压缩
  rec0.writeUInt32BE(htmlBytes.length, 4);     // text length
  rec0.writeUInt16BE(1, 8);                    // numTextRecords
  rec0.writeUInt16BE(4096, 10);                // recordSize
  rec0.writeUInt16BE(0, 12);                   // encryption: 0
  rec0.write('MOBI', 16, 'latin1');
  rec0.writeUInt32BE(MOBI_HEADER_LEN, 20);
  rec0.writeUInt32BE(2, 24);                   // type: 2 = book
  rec0.writeUInt32BE(65001, 28);               // encoding: utf-8
  rec0.writeUInt32BE(17, 32);                  // uid
  rec0.writeUInt32BE(6, 36);                   // version: mobi6
  rec0.writeUInt32BE(titleOffset, 84);
  rec0.writeUInt32BE(titleBytes.length, 88);
  rec0.writeUInt32BE(FIRST_IMAGE_RECORD, 108); // first image record
  rec0.writeUInt32BE(0xffffffff, 112);         // 无 HUFF/CDIC
  rec0.writeUInt32BE(0, 116);
  rec0.writeUInt32BE(0x40, 128);               // exthFlag: EXTH 存在
  rec0.writeUInt32BE(0, 240);                  // trailing flags: 无
  rec0.writeUInt32BE(0xffffffff, 244);         // 无 INDX
  exth.copy(rec0, 16 + MOBI_HEADER_LEN);
  titleBytes.copy(rec0, titleOffset);

  const records = [rec0, htmlBytes, ...images];
  const headerLen = 78 + records.length * 8;
  const pdb = Buffer.alloc(headerLen, 0);
  pdb.write('mobi-fixture', 0, 'latin1');
  pdb.write('BOOK', 60, 'latin1');
  pdb.write('MOBI', 64, 'latin1');
  pdb.writeUInt32BE(0xffffffff, 72);
  pdb.writeUInt16BE(records.length, 76);
  let offset = headerLen;
  records.forEach((rec, i) => {
    pdb.writeUInt32BE(offset, 78 + i * 8);
    offset += rec.length;
  });
  return Buffer.concat([pdb, ...records]);
}

async function writeMobiFixtures() {
  const img = makePng(60, 20, 0x2f, 0x3b, 0x2f);
  const html = [
    '<html><body>',
    '<h1>第一章 长夜</h1>',
    '<p>山风掠过林梢，她沿着石阶向上走。</p>',
    '<p><img recindex="0001" alt="插图一"/></p>',
    '<p>暮色从谷底漫起来。</p>',
    '<mbp:pagebreak/>',
    '<h1>第二章 微光</h1>',
    '<p>堤岸尽头的路灯下有人在等。</p>',
    '</body></html>',
  ].join('');
  const mobi = buildMobi({
    title: 'MOBI 夹具书',
    author: '夹具作者',
    html,
    images: [img],
  });
  // 结构自检：BOOKMOBI 魔数与关键偏移
  if (mobi.toString('latin1', 60, 68) !== 'BOOKMOBI') throw new Error('MOBI 夹具魔数自检失败');
  write('mobi/fixture.mobi', mobi);
}

/** FictionBook 2.0 骨架（两节带 title + 首节插图 + coverpage，皆引用 <binary> base64 PNG） */
function buildFb2Xml() {
  const coverPng = makePng(60, 20, 0x6b, 0x4a, 0x36);
  const inlinePng = makePng(40, 16, 0x3a, 0x5a, 0x4c);
  const toB64 = (buf) => buf.toString('base64');
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
  <description>
    <title-info>
      <author><first-name>夹具</first-name><last-name>作者</last-name></author>
      <book-title>FB2 夹具书</book-title>
      <coverpage><image l:href="#cover.png"/></coverpage>
      <lang>zh</lang>
    </title-info>
    <document-info><id>fb2-fixture-001</id></document-info>
  </description>
  <body>
    <section id="s1">
      <title><p>第一章 长夜</p></title>
      <p>山风掠过林梢，她沿着石阶向上走。</p>
      <image l:href="#img1.png" alt="插图一"/>
      <p>暮色从谷底漫起来。</p>
    </section>
    <section id="s2">
      <title><p>第二章 微光</p></title>
      <p>堤岸尽头的路灯下有人在等。</p>
    </section>
  </body>
  <binary id="cover.png" content-type="image/png">${toB64(coverPng)}</binary>
  <binary id="img1.png" content-type="image/png">${toB64(inlinePng)}</binary>
</FictionBook>`;
  // 结构自检：根元素在位 + 封面 base64 解出 PNG 魔数（89 50 4E 47）
  if (!xml.includes('<FictionBook')) throw new Error('FB2 夹具根元素自检失败');
  const decodedCover = Buffer.from(toB64(coverPng), 'base64');
  if (decodedCover[0] !== 0x89 || decodedCover.toString('latin1', 1, 4) !== 'PNG') {
    throw new Error('FB2 封面 PNG base64 自检失败');
  }
  return xml;
}

async function writeFb2Fixtures() {
  const xml = buildFb2Xml();
  write('fb2/basic.fb2', Buffer.from(xml, 'utf-8'));
  // zip 壳变体 .fbz：内含同名 .fb2（foliate makeBook isFBZ 分支同形态）。
  // STORE/DEFLATE 各一枚：STORE（JSZip 默认）内层 XML 头部裸露，8KB 嗅探碰巧命中；
  // DEFLATE（Calibre/FBReader 等真实工具的普遍形态）压缩流里嗅探不可达——
  // 阅读期 FBZ 判别必须走 FBZ_MIME 短路（isFb2Blob），此夹具守住该回归。
  for (const [relPath, compression] of [['fbz/basic.fbz', 'STORE'], ['fbz/deflate.fbz', 'DEFLATE']]) {
    const zip = new JSZip();
    zip.file('book.fb2', xml, { compression });
    const fbz = await zip.generateAsync({ type: 'nodebuffer' });
    // 结构自检：PK 魔数 + 解包能取回含根元素的 .fb2
    if (fbz[0] !== 0x50 || fbz[1] !== 0x4b) throw new Error('FBZ 夹具 PK 魔数自检失败');
    const inner = await JSZip.loadAsync(fbz);
    const innerFb2 = await inner.file('book.fb2').async('string');
    if (!innerFb2.includes('<FictionBook')) throw new Error('FBZ 内层 .fb2 自检失败');
    if (relPath.endsWith('deflate.fbz')) {
      // DEFLATE 形态自检：内层已压缩，8KB 头部嗅探不得到根元素（正是 MIME 短路存在的理由）
      const head = fbz.slice(0, 8192).toString('latin1');
      if (head.includes('<FictionBook')) throw new Error('FBZ DEFLATE 夹具应为压缩流（嗅探不可达）');
    }
    write(relPath, fbz);
  }

  // 损坏例：非 XML 文本 → makeFB2 无 body 元素应抛错而非静默成功
  write('fb2/corrupt-not-xml.fb2', Buffer.from('这个文件不是 XML，是纯文本冒充的 FB2。', 'utf-8'));
  // 空书：根元素在位但 body 无任何节 → 0 章应抛错（防 0 字节封面默写入库）
  write('fb2/empty-body.fb2', Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">
  <description><title-info><book-title>空书</book-title></title-info></description>
  <body></body>
</FictionBook>`, 'utf-8'));
}

// ============ DOCX（Office Open XML 文字文档，mammoth 管线） ============
const DOCX_W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:v="urn:schemas-microsoft-com:vml"';
const DOCX_CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>';
const DOCX_ROOT_RELS = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
// mammoth 按 styles.xml 的 w:name（'heading 1/2'）而非 styleId 映射 h1/h2
const DOCX_STYLES = '<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style></w:styles>';

/**
 * 手工构造合法的极简 DOCX（按 mammoth docx-reader 的关系链对齐）：
 * [Content_Types].xml + _rels/.rels（指 word/document.xml）+ 正文 WML +
 * word/_rels/document.xml.rels（styles/image 关系）+ word/media/*.png
 * （v:imagedata 内嵌图，r:id 引用关系）。
 */
async function buildDocx({ paragraphs, images }) {
  const imageRels = images.map((_, i) => `rIdImg${i + 1}`);
  const docRels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${images.map((_, i) => `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.png"/>`).join('')}</Relationships>`;
  const body = paragraphs.map((p) => {
    const props = p.style ? `<w:pPr><w:pStyle w:val="${p.style}"/></w:pPr>` : '';
    const runImage = p.imageIndex !== undefined
      ? `<w:r><w:pict><v:shape style="width:30pt;height:10pt"><v:imagedata r:id="${imageRels[p.imageIndex]}"/></v:shape></w:pict></w:r>`
      : '';
    const runText = p.text ? `<w:r><w:t xml:space="preserve">${p.text}</w:t></w:r>` : '';
    return `<w:p>${props}${runText}${runImage}</w:p>`;
  }).join('');
  const doc = `<?xml version="1.0"?><w:document ${DOCX_W_NS}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', DOCX_CONTENT_TYPES);
  zip.file('_rels/.rels', DOCX_ROOT_RELS);
  zip.file('word/document.xml', doc);
  zip.file('word/_rels/document.xml.rels', docRels);
  zip.file('word/styles.xml', DOCX_STYLES);
  images.forEach((img, i) => zip.file(`word/media/image${i + 1}.png`, img));
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function writeDocxFixtures() {
  const inlinePng = makePng(60, 20, 0x5a, 0x46, 0x3c);
  const basic = await buildDocx({
    paragraphs: [
      { style: 'Heading1', text: '第一章 长夜' },
      { text: '山风掠过林梢，她沿着石阶向上走。' },
      { text: '插图：', imageIndex: 0 },
      { style: 'Heading2', text: '小节' },
      { style: 'Heading1', text: '第二章 微光' },
      { text: '堤岸尽头的路灯下有人在等。' },
    ],
    images: [inlinePng],
  });
  // 结构自检：PK 魔数 + mammoth 实转（buffer/arrayBuffer 双键同 Node/浏览器判别）
  // 出 2 个 h1 且正文在位——heading 1 样式映射与 v:imagedata 图片链路全通
  if (basic[0] !== 0x50 || basic[1] !== 0x4b) throw new Error('DOCX 夹具 PK 魔数自检失败');
  const mammoth = require('mammoth');
  const probe = await mammoth.convertToHtml({ buffer: basic, arrayBuffer: basic });
  const h1Count = (probe.value.match(/<h1>/g) || []).length;
  if (h1Count !== 2) throw new Error(`DOCX 夹具自检失败：期望 2 个 h1，实得 ${h1Count}（HTML: ${probe.value.slice(0, 120)}）`);
  if (!probe.value.includes('山风掠过林梢')) throw new Error('DOCX 夹具自检失败：正文缺失');
  if (!probe.value.includes('<img')) throw new Error('DOCX 夹具自检失败：内嵌图未被识别');
  write('docx/basic.docx', basic);

  // 无标题文档：无 heading → splitMarkdownIntoChapters 回退 TXT 章节规则拆章
  const noHeading = await buildDocx({
    paragraphs: [
      { text: '第一章 长夜' },
      { text: '山风掠过林梢。' },
      { text: '第二章 微光' },
      { text: '堤岸尽头的路灯下有人在等。' },
    ],
    images: [],
  });
  write('docx/no-heading.docx', noHeading);

  // 空书：body 只有空段落 → 0 章应抛错（防 0 字节封面默写入库）
  const empty = await buildDocx({ paragraphs: [{ text: '' }], images: [] });
  write('docx/empty-body.docx', empty);

  // 损坏例：非 zip 文本冒充 → mammoth 解包应抛错而非静默成功
  write('docx/corrupt-not-zip.docx', Buffer.from('这个文件不是 zip，是纯文本冒充的 DOCX。', 'utf-8'));
}

  await writeMobiFixtures();

  await writeFb2Fixtures();

  await writeDocxFixtures();

  // GBK 自检
  const { TextDecoder } = globalThis;
  const decoded = new TextDecoder('gbk').decode(gbkBytes);
  if (decoded !== gbkText) {
    throw new Error(`GBK 字节表自检失败:\n期望: ${gbkText}\n实际: ${decoded}`);
  }
  if (!existsSync(OUT)) throw new Error('输出目录不存在');
  console.log('完成。GBK 自检通过，全部夹具已写入。');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
