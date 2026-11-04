// 生成 Google Play 商店图形资产（一次性可重跑）：
//   docs/play-release/assets/icon-512.png          —— 应用图标 512×512（全出血方角，Play 不收透明/圆角）
//   docs/play-release/assets/feature-graphic.png   —— 特色图片 1024×500
// 品牌要素与 docs/icon.svg、下载页（#0A0A0A/#FDF8F8/#E53E3E）同源。
// 用法：node scripts/generate-play-assets.mjs
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const OUT_DIR = new URL('../docs/play-release/assets/', import.meta.url);
await mkdir(OUT_DIR, { recursive: true });

// ── 512 图标：复用 docs/icon.svg，方角化并放大 ──
const iconSvg = await readFile(new URL('../docs/icon.svg', import.meta.url), 'utf8');
const icon512Svg = iconSvg
  .replace('width="200" height="200"', 'width="512" height="512"')
  .replace('rx="48"', 'rx="0"');
const iconPng = await sharp(Buffer.from(icon512Svg)).resize(512, 512).png().toBuffer();
await writeFile(new URL('icon-512.png', OUT_DIR), iconPng);
console.log('icon-512.png', iconPng.length, 'bytes');

// ── 特色图片 1024×500：暗底 + 书脊母题 + 字标 ──
const fgSvg = `<svg width="1024" height="500" viewBox="0 0 1024 500" xmlns="http://www.w3.org/2000/svg">
  <rect width="1024" height="500" fill="#0A0A0A"/>
  <rect x="0" y="0" width="1024" height="6" fill="#E53E3E"/>
  <!-- 书脊母题（放大版 icon 核心图形，左区） -->
  <g transform="translate(150,130) scale(2.6)">
    <rect x="0" y="26" width="8" height="60" rx="4" fill="#FDF8F8"/>
    <rect x="15" y="16" width="8" height="80" rx="4" fill="#FDF8F8"/>
    <rect x="17" y="81" width="4" height="6" rx="1" fill="#E53E3E"/>
    <rect x="30" y="21" width="8" height="70" rx="4" fill="#FDF8F8"/>
    <rect x="32" y="28" width="4" height="2" rx="1" fill="#0A0A0A" fill-opacity="0.6"/>
    <rect x="32" y="33" width="4" height="2" rx="1" fill="#0A0A0A" fill-opacity="0.6"/>
    <rect x="45" y="12" width="8" height="80" rx="4" fill="#E53E3E"/>
    <rect x="60" y="30" width="8" height="60" rx="4" fill="#FDF8F8"/>
  </g>
  <!-- 字标（右区） -->
  <text x="460" y="225" font-family="Segoe UI, Arial, sans-serif" font-size="88" font-weight="800" fill="#FDF8F8">Kuro Reader</text>
  <rect x="462" y="252" width="120" height="6" rx="3" fill="#E53E3E"/>
  <text x="460" y="330" font-family="Microsoft YaHei, Segoe UI, Arial, sans-serif" font-size="34" fill="#A8A2A2">本地优先的私人图书馆</text>
  <text x="460" y="385" font-family="Segoe UI, Arial, sans-serif" font-size="28" fill="#A8A2A2">Comics · Books · PDF · Notes · TTS</text>
</svg>`;
const fgPng = await sharp(Buffer.from(fgSvg)).png().toBuffer();
await writeFile(new URL('feature-graphic.png', OUT_DIR), fgPng);
console.log('feature-graphic.png', fgPng.length, 'bytes');
