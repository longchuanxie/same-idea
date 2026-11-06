/**
 * DOCX（Office Open XML 文字文档）阅读期保真管线：mammoth（npm，语义 HTML
 * 设计哲学）把 .docx 转成结构化 HTML，图片默认 base64 内联会随 Markdown 字符串
 * 驻留内存（峰值翻倍）——自定义 convertImage 转 object URL（PNG/JPEG 头尺寸注册，
 * 分页不等图），再复用 EPUB 管线的 XHTML→Markdown 转换器产出章节（与
 * loadFB2Chapters/loadMobiChapters 同构）。
 *
 * 章节拆分：mammoth 把 Heading 1/2 样式映射为 <h1>/<h2>，转出的 Markdown 用
 * splitMarkdownIntoChapters 按一二级标题拆章；无标题文档回退 TXT 章节规则
 * （splitTextIntoChapters）。DOCX 无内建目录/元数据标题，书名走文件名提取。
 *
 * 明示边界（mammoth 设计哲学即语义 HTML）：字体/艺术字/文本框/浮动定位/复杂
 * 排版刻意不保留，表格转 GFM 有损；不接原版式（mammoth 产物非 foliate 可渲染，
 * isEpub 门控不含 docx）。章节内容含运行期 object URL，跨会话失效——不可进
 * textChapterCache（fileType 源指纹门禁天然拦截非 text/* 源，EPUB 投毒判例）。
 */

import { convertXhtmlToMarkdown } from '@/services/epubContent'
import { splitMarkdownIntoChapters } from '@/services/parsers/utils'
import type { TextChapter } from '@/services/textContent'
import { registerBlobImageDimensions } from '@/utils/imageSize'
import { parseMarkdownDocument } from '@/utils/markdownDocument'

export const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** 阅读期管线可放行的图片链接形态（object URL 由本管线生成） */
const SAFE_IMAGE_PATTERN = /^blob:/i

/** mammoth 消费面的最小类型（npm 包自带 d.ts 为 export = 风格，动态导入 + 窄面断言收敛） */
interface MammothImage {
  contentType: string
  readAsArrayBuffer: () => Promise<ArrayBuffer>
}
interface MammothApi {
  convertToHtml: (
    input: { buffer: ArrayBuffer; arrayBuffer: ArrayBuffer },
    options?: { convertImage?: unknown }
  ) => Promise<{ value: string; messages: { type: string; message: string }[] }>
  images: {
    imgElement: (
      fn: (image: MammothImage) => Promise<{ src: string }>
    ) => unknown
  }
}

/** 动态导入 mammoth（vite 预打包 CJS 互操作：default 或 namespace 双形态兜底） */
async function mammothOf(): Promise<MammothApi> {
  const mod = (await import('mammoth')) as unknown as { default?: MammothApi } & MammothApi
  return mod.default ?? mod
}

/**
 * mammoth 输入双键：vite 构建/浏览器走 browser/unzip.js 认 arrayBuffer，
 * vitest（node 环境）走 lib/unzip.js 认 buffer——双键同传通吃两条解包分支。
 */
function mammothInput(arrayBuffer: ArrayBuffer): { buffer: ArrayBuffer; arrayBuffer: ArrayBuffer } {
  return { buffer: arrayBuffer, arrayBuffer }
}

export interface DocxConversion {
  /** 全书 Markdown（图片已按 mode 处理） */
  markdown: string
  /** 第一张内嵌图（导入期作封面候选；无图/读取失败为 undefined） */
  firstImageBlob?: Blob
}

/**
 * DOCX → Markdown 核心转换（导入期与阅读期共用）。
 * mode 'discard'：图片不进 HTML（src 置空，Markdown 侧再丢弃），适合导入期
 * 统计拆章；collectFirstImage 时顺手收集第一张图作封面候选。
 * mode 'objectUrl'：每图转 object URL 并注册尺寸（阅读期保真）。
 * 单图读取失败降级丢弃（不拖垮整书），mammoth 转换本身失败向上抛。
 */
export async function convertDocxToMarkdown(
  arrayBuffer: ArrayBuffer,
  mode: 'discard' | 'objectUrl',
  collectFirstImage = false
): Promise<DocxConversion> {
  const mammoth = await mammothOf()
  let firstImageBlob: Blob | undefined

  const convertImage = mammoth.images.imgElement(async (image) => {
    if (mode === 'discard') {
      if (collectFirstImage && !firstImageBlob && image.contentType.startsWith('image/')) {
        try {
          firstImageBlob = new Blob([await image.readAsArrayBuffer()], { type: image.contentType });
        } catch {
          // 封面收集失败非致命：仍按无封面处理
        }
      }
      return { src: '' };
    }
    try {
      const blob = new Blob([await image.readAsArrayBuffer()], { type: image.contentType });
      const url = URL.createObjectURL(blob);
      // 尺寸预读注册（PNG/JPEG 头）：渲染层加载前占正确高度，分页不等图
      registerBlobImageDimensions(url, blob);
      return { src: url };
    } catch {
      // 单图失败降级丢弃（src 空串在 Markdown 侧被 resolveImageHref 丢弃）
      return { src: '' };
    }
  })

  const result = await mammoth.convertToHtml(mammothInput(arrayBuffer), { convertImage });
  const markdown = convertXhtmlToMarkdown(
    result.value,
    mode === 'objectUrl' ? (src) => (SAFE_IMAGE_PATTERN.test(src) ? src : null) : () => null
  );
  return { markdown, firstImageBlob };
}

/**
 * DOCX 判别：优先 MIME——导入期 DocxParser 与云端 guessBookMimeType 都写
 * DOCX_MIME；MIME 缺失/失真（octet-stream、jsdom 克隆丢 type）时解包嗅探
 * word/document.xml 兜底。DOCX 与 EPUB/CBZ/FBZ 同为 PK zip 魔数，字节级不可
 * 判别，只能按包结构判（EPUB/MOBI/FB2 判别在前短路，此成本仅失真 MIME 付出）。
 */
export async function isDocxBlob(blob: Blob): Promise<boolean> {
  const type = blob.type ?? '';
  if (type === DOCX_MIME) return true;
  try {
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(blob);
    return !!zip.file('word/document.xml');
  } catch {
    return false;
  }
}

/**
 * 把 DOCX 全书转成阅读器章节（与 loadEpubChapters/loadMobiChapters 产物同构）。
 * 章节标题取 Heading 1/2 映射出的 Markdown 标题（splitMarkdownIntoChapters），
 * 首个标题前的内容归「前言」章；无任何标题时回退 TXT 章节规则拆分。
 */
export async function loadDocxChapters(blob: Blob): Promise<TextChapter[]> {
  const arrayBuffer = await blob.arrayBuffer();
  const { markdown } = await convertDocxToMarkdown(arrayBuffer, 'objectUrl');
  const parsedChapters = splitMarkdownIntoChapters(markdown);
  const chapters: TextChapter[] = [];
  for (const ch of parsedChapters) {
    if (!ch.content.trim()) continue;
    const chapterIndex = chapters.length + 1;
    chapters.push({
      id: `ch${chapterIndex}`,
      title: ch.title.trim() || `第${chapterIndex}章`,
      content: ch.content,
      markdownDocument: parseMarkdownDocument(ch.content),
    });
  }
  if (chapters.length === 0) throw new Error('DOCX 内容为空');
  return chapters;
}
