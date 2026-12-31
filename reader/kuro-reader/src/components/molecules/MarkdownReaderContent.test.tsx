import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { parseMarkdownDocument } from '@/utils/markdownDocument'

import { MarkdownReaderContent } from './MarkdownReaderContent'

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn().mockResolvedValue({ svg: '<svg aria-label="流程图"></svg>' }),
  },
}))

const renderMarkdown = (markdown: string) => render(
  <MarkdownReaderContent
    document={parseMarkdownDocument(markdown)}
    annotations={[]}
    color="#222222"
    firstLineIndent={false}
    onAnnotationClick={vi.fn()}
  />
)

const renderMarkdownWithInternalLink = (markdown: string, onInternalLink: (href: string) => void) => render(
  <MarkdownReaderContent
    document={parseMarkdownDocument(markdown)}
    annotations={[]}
    color="#222222"
    firstLineIndent={false}
    onAnnotationClick={vi.fn()}
    onInternalLink={onInternalLink}
  />
)

describe('MarkdownReaderContent', () => {
  it('renders semantic markdown formatting without source markers', () => {
    renderMarkdown('### 小标题\n\n这是 **重点** 和 `代码`。\n\n> 一段引用')

    expect(screen.getByRole('heading', { name: '小标题' })).toHaveAttribute('aria-level', '3')
    expect(screen.getByText('重点').tagName).toBe('SPAN')
    expect(screen.getByText('重点').closest('strong')).not.toBeNull()
    expect(screen.getByText('代码').closest('code')).not.toBeNull()
    expect(screen.getByText('一段引用').closest('blockquote')).not.toBeNull()
    expect(screen.queryByText('**重点**')).not.toBeInTheDocument()
  })

  it('wraps the speech highlight range in a speech-reading span', () => {
    const markdown = '第一段内容。\n\n第二段内容。'
    render(
      <MarkdownReaderContent
        document={parseMarkdownDocument(markdown)}
        annotations={[]}
        color="#222222"
        firstLineIndent={false}
        highlightRange={{ start: 8, end: 14 }}
        onAnnotationClick={vi.fn()}
      />
    )

    expect(screen.getByText('第二段内容。').closest('.speech-reading')).not.toBeNull()
    expect(screen.getByText('第一段内容。').closest('.speech-reading')).toBeNull()
  })

  it('批注用 mark 包住带锚点的 span，而不是把 span 替换成裸 mark', () => {
    const markdown = '这是第一章的正文内容，用于锚点断言。'
    const doc = parseMarkdownDocument(markdown)
    const phrase = '一章的正文内'
    const start = doc.text.indexOf(phrase)
    const end = start + phrase.length

    const { container } = render(
      <MarkdownReaderContent
        document={doc}
        annotations={[
          {
            id: 'ann-md-anchor-1',
            bookId: 'b1',
            chapterIndex: 0,
            chapterTitle: '第一章',
            selectedText: doc.text.slice(start, end),
            note: '',
            startOffset: start,
            endOffset: end,
            style: 'highlight',
            createdAt: new Date('2026-09-01'),
            updatedAt: new Date('2026-09-01'),
          },
        ]}
        color="#222222"
        firstLineIndent={false}
        onAnnotationClick={vi.fn()}
      />
    )

    // 关键不变量：命中批注的段必须仍是 <mark> 包住 [data-source-start] 的 span。
    // 一旦退化成裸 <mark>（把 span 顶掉），在已高亮文字上继续选词就取不到偏移，
    // 表现为浮动动作条不出现 / 落库静默失败——该回归曾在纯文本路径上真实发生过。
    const mark = container.querySelector('mark')
    expect(mark).not.toBeNull()
    const anchor = mark!.querySelector('[data-source-start]')
    expect(anchor).not.toBeNull()
    expect(anchor!.getAttribute('data-source-start')).toBe(String(start))
  })

  it('allows safe links and leaves unsafe links inert', () => {
    renderMarkdown('[安全链接](https://example.com) [危险链接](javascript:alert(1))')

    expect(screen.getByRole('link', { name: '安全链接' })).toHaveAttribute('href', 'https://example.com')
    expect(screen.getByText('危险链接').closest('a')).toBeNull()
  })

  it('delegates page-internal heading links to the paginated reader', () => {
    const onInternalLink = vi.fn()
    renderMarkdownWithInternalLink('[跳转](#目标章节)\n\n### 目标章节', onInternalLink)

    screen.getByRole('link', { name: '跳转' }).click()
    expect(onInternalLink).toHaveBeenCalledWith('#目标章节')
  })

  it('renders images, heading anchors and nested list depth', () => {
    const { container } = renderMarkdown('### 图片章节\n\n![封面](https://example.com/cover.png)\n\n- 父项\n  - 子项')

    expect(screen.getByRole('heading', { name: '图片章节' })).toHaveAttribute('id', '图片章节')
    expect(screen.getByRole('img', { name: '封面' })).toHaveAttribute('loading', 'lazy')
    expect(container.querySelector('[data-list-depth="1"]')).toHaveTextContent('子项')
  })

  it('有 alt 的独图段落渲染图注并块级居中', () => {
    const { container } = renderMarkdown('![风景画](blob:book-image-1)')

    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    // 独图块：块级形态 + 水平居中（旧实现是占一行的 inline-block 左对齐）
    expect(img!.className).toContain('block')
    expect(img!.className).toContain('mx-auto')
    // alt 文本显示为图注
    expect(screen.getByText('风景画')).not.toBeNull()
  })

  it('无 alt 的行内图不渲染图注文本', () => {
    const { container } = renderMarkdown('文字与![](blob:book-image-2)混排。')

    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    // 图注 = alt 非空才显示：alt 缺省时不出现在页面文本里
    expect(screen.queryByText('Markdown 图片')).not.toBeInTheDocument()
  })

  it('点击图片打开全屏查看器并可关闭', () => {
    const { container } = renderMarkdown('![画](blob:book-image-3)')

    const contentImage = container.querySelector('img')
    expect(contentImage).not.toBeNull()
    fireEvent.click(contentImage!)
    // 查看器以同源打开：容器内出现第二张同 src 的图
    expect(container.querySelectorAll('img[src="blob:book-image-3"]')).toHaveLength(2)
    // Escape 关闭（查看器内置键盘处理）
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelectorAll('img[src="blob:book-image-3"]')).toHaveLength(1)
  })

  it('图片加载失败时同样广播 markdown-media-load，让分页按新高度重排', () => {
    const onMediaSettled = vi.fn()
    window.addEventListener('markdown-media-load', onMediaSettled)
    try {
      const { container } = renderMarkdown('![插图](https://example.com/a.png)')
      const image = container.querySelector('img')
      expect(image).not.toBeNull()

      fireEvent.error(image!)

      expect(onMediaSettled).toHaveBeenCalled()
      expect(screen.getByText('图片加载失败：插图')).toBeInTheDocument()
    } finally {
      window.removeEventListener('markdown-media-load', onMediaSettled)
    }
  })

  it('分页切片切在图片起点：图片只出现在后一页，前页不残留占位文本', () => {
    // 含图块现在可按图片边界拆页（断点落在图片 span 起点）：
    // 前一页只剩图前文字，后一页才渲染整张图，两页都不出现 [图片] 占位文本
    const doc = parseMarkdownDocument('前段文字![插图](blob:book-image-9)后段文字')
    const imageSpan = doc.spans.find((span) => span.type === 'image')
    expect(imageSpan).toBeDefined()

    const { container: before } = render(
      <MarkdownReaderContent
        document={doc}
        startOffset={0}
        endOffset={imageSpan!.start}
        annotations={[]}
        color="#222222"
        firstLineIndent={false}
        paginated
        onAnnotationClick={vi.fn()}
      />
    )
    const { container: after } = render(
      <MarkdownReaderContent
        document={doc}
        startOffset={imageSpan!.start}
        endOffset={doc.text.length}
        annotations={[]}
        color="#222222"
        firstLineIndent={false}
        paginated
        onAnnotationClick={vi.fn()}
      />
    )

    expect(before.querySelector('img')).toBeNull()
    expect(before.textContent).toBe('前段文字')
    expect(after.querySelectorAll('img')).toHaveLength(1)
    // 后页文本 = 图注（alt）+ 图后文字；占位文本 [图片：…] 不出现
    expect(after.textContent).toContain('后段文字')
    expect(after.textContent).not.toContain('[图片')
  })

  it('renders markdown tables with semantic table elements', () => {
    const { container } = renderMarkdown('| 名称 | 数量 |\n| :--- | ---: |\n| 苹果 | 2 |')

    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '名称' })).toHaveStyle({ textAlign: 'left' })
    expect(screen.getByRole('columnheader', { name: '数量' })).toHaveStyle({ textAlign: 'right' })
    expect(screen.getByRole('cell', { name: '苹果' })).toBeInTheDocument()
    expect(container.querySelector('[data-reader-horizontal-scroll]')).toBeInTheDocument()
  })

  it('exposes stable block boundaries for paginated measurement', () => {
    const { container } = renderMarkdown('## Heading\n\nParagraph')
    const blocks = container.querySelectorAll('[data-markdown-block-index]')

    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toHaveAttribute('data-markdown-block-type', 'heading')
    expect(blocks[1]).toHaveAttribute('data-markdown-block-type', 'paragraph')
  })

  it('renders complete mermaid blocks as diagrams', async () => {
    const { container } = renderMarkdown('```mermaid\ngraph TD\n  A --> B\n```')

    expect(screen.getByText('Mermaid')).toBeInTheDocument()
    await waitFor(() => expect(container.querySelector('svg[aria-label="流程图"]')).not.toBeNull())
  })

  it('renders math, footnotes and safe inline HTML', async () => {
    const { container } = renderMarkdown('公式 $E = mc^2$[^math]，按 <kbd>Ctrl</kbd>。\n\n[^math]: 质能方程。')

    expect(screen.getByText('Ctrl').closest('kbd')).not.toBeNull()
    expect(container.querySelector('#footnote-math')).toHaveTextContent('质能方程')
    expect(screen.getByRole('link', { name: '返回脚注引用位置' })).toHaveAttribute('href', '#footnote-ref-math')
    await waitFor(() => expect(container.querySelector('.katex')).not.toBeNull())
  })

  it('renders task-list checkboxes without duplicating text markers', () => {
    renderMarkdown('- [x] 已完成\n- [ ] 未完成')

    expect(screen.getByRole('checkbox', { name: '已完成任务' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '未完成任务' })).not.toBeChecked()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })

  it('highlights supported fenced-code languages without losing source offsets', async () => {
    const { container } = renderMarkdown('```javascript\nconst answer = 42\n```')

    await waitFor(() => expect(container.querySelector('.hljs-keyword')).toHaveTextContent('const'))
    expect(container.querySelector('code[data-source-start]')).not.toBeNull()

    const wrapButton = screen.getByRole('button', { name: '开启代码自动换行' })
    fireEvent.click(wrapButton)
    expect(screen.getByRole('button', { name: '关闭代码自动换行' })).toHaveAttribute('aria-pressed', 'true')

    const lineNumberButton = screen.getByRole('button', { name: '显示代码行号' })
    fireEvent.click(lineNumberButton)
    expect(screen.getByRole('button', { name: '隐藏代码行号' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: '复制代码' }))
    expect(await screen.findByText('复制失败')).toBeInTheDocument()
  })

  it('top-aligns multi-line code with its line-number gutter', () => {
    const { container } = renderMarkdown('```text\nAgent\nRunner\nTools\n```')
    const lineNumbers = container.querySelector('[data-code-line-numbers]')
    const code = container.querySelector('code[data-source-start]')
    const pre = code?.closest('pre')

    expect(lineNumbers?.textContent).toBe('1\n2\n3')
    expect(lineNumbers).toHaveClass('self-start')
    expect(pre).toHaveClass('flex', 'items-start')
    expect(code).toHaveClass('block', 'flex-1')
  })

  it('offers zoom controls for rendered Mermaid diagrams', async () => {
    renderMarkdown('```mermaid\ngraph TD\n  A --> B\n```')

    const zoomIn = await screen.findByRole('button', { name: '放大图表' })
    fireEvent.click(zoomIn)
    expect(screen.getByRole('button', { name: '重置图表缩放' })).toHaveTextContent('125%')
  })
})
