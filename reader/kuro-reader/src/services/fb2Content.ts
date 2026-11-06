/**
 * FB2/FBZ 阅读期保真管线：foliate-js（Foliate 阅读器核心，MIT）的 makeFB2 把
 * FictionBook 2.0 XML 转成 XHTML 节集合（title/p/poem/table → XHTML，<binary>
 * base64 图片 → data URI），逐节取文档、图片 object URL 化后复用 EPUB 管线的
 * XHTML→Markdown 转换器产出章节。
 *
 * 与 mobiContent 同构：章节带 markdownDocument 走 Markdown 分页/渲染；
 * 章节内容含运行期 object URL，跨会话失效——不可进 textChapterCache
 * （fileType 源指纹门禁天然拦截非 text/* 源，判例见 warmTextChapterCache）。
 *
 * .fbz（zip 壳内含 .fb2）按字节流判定（PK 魔数）后解包取 .fb2 再进 makeFB2——
 * 不依赖 blob.type（测试环境 jsdom 克隆丢 type，真实安卓也常给 octet-stream）。
 */

import { makeFB2 } from 'foliate-js/fb2.js'

import { convertXhtmlToMarkdown } from '@/services/epubContent'
import type { TextChapter } from '@/services/textContent'
import { registerBlobImageDimensions } from '@/utils/imageSize'
import { parseMarkdownDocument } from '@/utils/markdownDocument'

export const FB2_MIME = 'application/x-fictionbook+xml';
export const FBZ_MIME = 'application/x-zip-compressed-fb2';

/** foliate makeFB2 产物的最小结构面（避免整包类型导入） */
export interface Fb2Section {
  id: number;
  /** 同步产出该节的 XHTML Document（fb2.js 内部已把 <binary> 图片转成 data URI） */
  createDocument: () => Document;
  size: number;
  /** 注释体（notes）等非线性节：foliate 标记 linear='no' */
  linear?: string;
}
export interface Fb2Book {
  sections: Fb2Section[];
  metadata: {
    title?: string;
    author?: { name?: string; sortAs?: string }[];
    language?: string;
  };
  /** 与 sections 同长同序（fb2.js 由 sectionData 直派）；label 为节标题文本 */
  toc?: { label?: string; href: string }[];
  getCover: () => Promise<Blob | null>;
  /** 撤销 makeFB2 为 foliate load 路径创建的节 blob URL（createDocument 路径不依赖它们） */
  destroy?: () => void;
}

/** foliate 产物里可放行的图片链接形态 */
const SAFE_IMAGE_PATTERN = /^(blob:|data:image\/)/i;
/** FB2 根元素（嗅探窗口内必现：XML 声明 + 可选 PI 之后即是） */
const FICTIONBOOK_SNIFF_BYTES = 8192;
/** PK\x03\x04 zip 魔数（十六进制）：.fbz 与 .fb2 的分流依据（不依赖 MIME） */
const ZIP_MAGIC_HEX = '504b0304';
const HEX_RADIX = 16;
/** data URI 的 base64 载荷起始标记（其后即 <binary> textContent 原文） */
const BASE64_DATA_MARKER = ';base64,';

/**
 * FB2/FBZ 判别（fbz 的解包由 loadFB2Chapters 内部按 PK 魔数另判）：MIME 短路两级——
 * 导入期 Fb2Parser 与云端下载 guessBookMimeType 对 .fb2/.fbz 分别写
 * application/x-fictionbook+xml / application/x-zip-compressed-fb2；
 * 两级 MIME 都缺失/失真（octet-stream、text/plain）时才嗅探首部字节里的
 * <FictionBook 根元素——这层只是第三保险：对 .fb2 有效，对 .fbz 仅当 zip 未压缩
 * 内层 XML 头部裸露时碰巧命中（DEFLATE 压缩流嗅探不得到），不能当可靠兜底宣传。
 */
export async function isFb2Blob(blob: Blob): Promise<boolean> {
  const type = blob.type ?? '';
  if (type === FB2_MIME) return true;
  if (type === FBZ_MIME) return true;
  try {
    const head = await blob.slice(0, FICTIONBOOK_SNIFF_BYTES).text();
    return head.includes('<FictionBook');
  } catch {
    return false;
  }
}

/** PK\x03\x04 zip 魔数判定：.fbz 与 .fb2 的分流依据（不依赖 MIME） */
export async function isZipBytes(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, ZIP_MAGIC_HEX.length / 2).arrayBuffer());
  const hex = Array.from(head, (byte) => byte.toString(HEX_RADIX).padStart(2, '0')).join('');
  return hex === ZIP_MAGIC_HEX;
}

/**
 * 解包 .fbz 取内含的 .fb2（zip 壳 FB2）。多入口时取最短路径名的 .fb2
 * （真实 fbz 基本单文件；目录壳里嵌套包一层的文件名更长）。
 */
export async function extractFb2FromFbz(blob: Blob): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(blob);
  const entry = Object.keys(zip.files)
    .filter((name) => !zip.files[name].dir && name.toLowerCase().endsWith('.fb2'))
    .sort((a, b) => a.length - b.length)[0];
  if (!entry) throw new Error('FBZ 内未找到 .fb2 文件');
  const buffer = await zip.files[entry].async('arraybuffer');
  return new Blob([buffer], { type: FB2_MIME });
}

/**
 * 从 FB2 源文档建「<binary> base64 载荷 → <image> alt/title」恢复映射。
 * 背景：fb2.js 的 NS 表缺 XHTML 键（fb2.js:7-10），createDocument(undefined,'html')
 * 整树 null 命名空间，converter 把 alt/title 写成 IDL expando（不反射 attribute），
 * 序列化与 createDocument() 重解析后双双丢失。而 getImageSrc 的 data URI 载荷
 * 与 <binary> textContent 逐字相等（fb2.js 直接拼接），以此为桥把属性带回。
 */
async function collectFb2ImageMeta(fb2Blob: Blob): Promise<Map<string, { alt: string; title: string }>> {
  const map = new Map<string, { alt: string; title: string }>();
  try {
    const doc = new DOMParser().parseFromString(await fb2Blob.text(), 'application/xml');
    const imageHrefs = Array.from(doc.getElementsByTagName('image')).map((el) => ({
      el,
      href: el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '',
    }));
    for (const bin of Array.from(doc.getElementsByTagName('binary'))) {
      const id = bin.getAttribute('id') ?? '';
      const payload = bin.textContent ?? '';
      if (!id || !payload) continue;
      const refs = imageHrefs.filter(({ href }) => href.endsWith(`#${id}`));
      map.set(payload, {
        alt: refs.map(({ el }) => el.getAttribute('alt') ?? '').find(Boolean) ?? '',
        title: refs.map(({ el }) => el.getAttribute('title') ?? '').find(Boolean) ?? '',
      });
    }
  } catch {
    // 映射失败只影响 alt/title 保真，图片本身照常走 objectURL 管线
  }
  return map;
}

/**
 * 把节文档里的图片引用替换成 object URL：makeFB2 默认把 <binary> 图片内联成
 * data URI——大图多图的书整段 base64 会跟随 Markdown 字符串驻留内存（峰值翻倍），
 * 先转 object URL 再序列化，与 MOBI 管线的 recindex 替换同待遇。
 * 解析失败的图移除（不留破图标）；已是 blob: 的直通。
 */
async function replaceFb2Images(doc: Document, metaMap: Map<string, { alt: string; title: string }>): Promise<void> {
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const src = img.getAttribute('src') ?? '';
    if (!SAFE_IMAGE_PATTERN.test(src)) {
      img.remove();
      continue;
    }
    // data URI 载荷反查 <binary> → 源 <image> 的 alt/title（foliate 转换途中丢失，见 collectFb2ImageMeta）
    const payloadIndex = src.indexOf(BASE64_DATA_MARKER);
    const meta = payloadIndex >= 0
      ? metaMap.get(src.slice(payloadIndex + BASE64_DATA_MARKER.length))
      : undefined;
    const alt = meta?.alt || img.getAttribute('alt') || '';
    if (alt) img.setAttribute('alt', alt);
    const title = meta?.title || img.getAttribute('title') || '';
    if (title) img.setAttribute('title', title);
    try {
      const blob = await fetch(src).then((r) => r.blob());
      const url = src.startsWith('blob:') ? src : URL.createObjectURL(blob);
      if (!src.startsWith('blob:')) img.setAttribute('src', url);
      // 尺寸预读注册（PNG/JPEG 头）：渲染层加载前占正确高度，分页不等图
      registerBlobImageDimensions(img.getAttribute('src') ?? src, blob);
    } catch {
      img.remove();
    }
  }
}

/**
 * 解包 fb2.js 节文档的 <section>/<header> 包装：convertXhtmlToMarkdown 对
 * section/header 走 inlineOf 行内化分支（EPUB 的 h1 直挂在 body 下走标题分支），
 * 不解包则整章标题/小节标题全被压平成纯文本。解包后 h1-h6 直达 body，
 * 产物与 EPUB/MOBI 管线同构（章题走 markdownDocument 标题块）。
 */
function unwrapSectionWrappers(doc: Document): void {
  for (const wrapper of Array.from(doc.querySelectorAll('section, header'))) {
    const parent = wrapper.parentNode;
    if (!parent) continue;
    while (wrapper.firstChild) parent.insertBefore(wrapper.firstChild, wrapper);
    parent.removeChild(wrapper);
  }
}

/**
 * 把 FB2 全书转成阅读器章节（与 loadEpubChapters/loadMobiChapters 产物同构）。
 * 章节标题取 FB2 节内 <title>（foliate toc 直派，比 MOBI 的 INDX 老书可靠），
 * 缺失时按「第 N 章」编号兜底——与 EPUB 无 NCX 标题时的行为一致。
 */
export async function loadFB2Chapters(blob: Blob): Promise<TextChapter[]> {
  const fb2Blob = await isZipBytes(blob) ? await extractFb2FromFbz(blob) : blob;
  const book = (await makeFB2(fb2Blob)) as Fb2Book;
  const imageMeta = await collectFb2ImageMeta(fb2Blob);
  const chapters: TextChapter[] = [];
  try {
    for (const section of book.sections) {
      let doc: Document | null = null;
      try {
        doc = section.createDocument();
        await replaceFb2Images(doc, imageMeta);
        unwrapSectionWrappers(doc);
      } catch {
        // 单节损坏不拖垮整书：跳过该节继续
        continue;
      }
      if (!doc) continue;
      const html = new XMLSerializer().serializeToString(doc);
      const markdown = convertXhtmlToMarkdown(html, (src) =>
        SAFE_IMAGE_PATTERN.test(src) ? src : null);
      if (!markdown.trim()) continue;
      const chapterIndex = chapters.length + 1;
      chapters.push({
        id: `ch${chapterIndex}`,
        title: book.toc?.[section.id]?.label?.trim() || `第${chapterIndex}章`,
        content: markdown,
        markdownDocument: parseMarkdownDocument(markdown),
      });
    }
  } finally {
    // 撤销 makeFB2 为 foliate load 路径创建的节 blob URL（本文只用 createDocument）
    book.destroy?.();
  }
  if (chapters.length === 0) throw new Error('FB2 内容为空');
  return chapters;
}
