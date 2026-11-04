import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// jsdom 缺 matchMedia（useLandscapeViewport 与初始视口判定需要）
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
    configurable: true,
  })
}
// jsdom 缺 Element.scrollTo（换章回顶用；无此 stub 换章即抛错）
if (!Element.prototype.scrollTo) {
  Object.defineProperty(Element.prototype, 'scrollTo', {
    value: () => undefined,
    configurable: true,
    writable: true,
  })
}

const fullSettings = {
  theme: 'auto' as const,
  paperMode: false,
  paperType: 'rice' as const,
  textureIntensity: 50,
  readingDirection: 'ltr' as const,
  pageTurnGestures: true,
  fontSize: 18,
  fontFamily: 'literata' as const,
  brightness: 100,
  colorTemperature: 0,
  auth: { isEnabled: false, lockTimeout: 300000, maxAttempts: 5 },
  textFontFamily: 'literata' as const,
  textAlign: 'left' as const,
  firstLineIndent: true,
  textLineHeight: 1.8,
  tapZoneEnabled: true,
  autoAdvanceTextChapter: false,
  autoScrollSpeed: 40,
  textReadingMode: 'scroll' as const,
  verticalWriting: false,
  ttsEngine: 'auto' as const,
  ttsModelPromptDismissed: false,
  ttsServerUrl: '',
  ttsServerModel: '',
  ttsServerVoice: '',
}

vi.mock('@/stores/useAppStore', () => ({
  useAppStore: Object.assign(
    vi.fn(() => ({ settings: fullSettings, theme: 'auto' })),
    { getState: vi.fn(() => ({ settings: fullSettings, updateSettings: vi.fn() })) }
  ),
}))

/** 章节内容：ch-1 空白（空章节自动续播起点）、ch-2 有正文 */
const chaptersData = [
  { id: 'ch-1', title: '第一章', content: '   \n  ' },
  { id: 'ch-2', title: '第二章', content: '第二章的正文内容，用于断言自动续播起播。' },
]

const makeBook = (chapters: { id: string; title: string }[]) => ({
  id: 'b1',
  title: '空章测试小说',
  format: 'text',
  isFavorite: false,
  addedAt: new Date('2026-08-01'),
  chapters,
  genres: [],
})

let currentChapters = chaptersData
let currentBook = makeBook([{ id: 'ch-1', title: '第一章' }, { id: 'ch-2', title: '第二章' }])

vi.mock('@/stores/useLibraryStore', () => ({
  useLibraryStore: Object.assign(
    vi.fn(() => ({
      books: [currentBook],
      getBookById: vi.fn(() => currentBook),
      updateProgress: vi.fn(),
      toggleFavorite: vi.fn(),
    })),
    {
      getState: vi.fn(() => ({
        books: [currentBook],
        readingProgress: {},
        loadBooks: vi.fn(),
        updateProgress: vi.fn(),
        toggleFavorite: vi.fn(),
      })),
    }
  ),
}))

vi.mock('@/services/textContent', () => ({
  loadTextContentDetailed: vi.fn(async () => ({
    chapters: currentChapters,
    isEpub: false,
    isMarkdown: false,
    sanitize: { pendingAdHitCount: 0, adSamples: [] },
  })),
  // 按 chapterId 真实解析（常量 0 会让换章导航被位置恢复 effect 打回第一章，无限循环）
  resolveTextChapterIndex: vi.fn(
    (chapters: { id: string }[], _bookChapters: unknown, _bookId: string, chapterId?: string) =>
      chapterId ? chapters.findIndex((chapter) => chapter.id === chapterId) : 0
  ),
}))

vi.mock('@/services/storage/annotationRepo', () => ({
  annotationRepo: { getByBookId: vi.fn(async () => []), add: vi.fn(), update: vi.fn(), remove: vi.fn() },
}))
vi.mock('@/services/storage/bookmarkRepo', () => ({
  bookmarkRepo: { getByBookId: vi.fn(async () => []), add: vi.fn(), update: vi.fn(), remove: vi.fn() },
}))
vi.mock('@/hooks/useReadingStats', () => ({ useReadingStats: vi.fn() }))
vi.mock('@/hooks/useWakeLock', () => ({ useWakeLock: vi.fn() }))
vi.mock('@/hooks/useAutoScroll', () => ({
  useAutoScroll: vi.fn(() => ({ isAutoScrolling: false, toggleAutoScroll: vi.fn() })),
}))
vi.mock('@/hooks/useEstimatedTimeLeft', () => ({ useEstimatedTimeLeft: vi.fn(() => null) }))

// useSpeech 以受控 mock 注入（真实 hook 的驱动链由 useSpeech.test/engines.test 覆盖；
// 本文件聚焦 TextReader 侧：空章节不再裸早退，而是驱动换章起播路径）
const speechStartMock = vi.fn()
vi.mock('@/hooks/useSpeech', () => ({
  useSpeech: vi.fn(() => ({
    supported: true,
    speaking: true,
    paused: false,
    rate: 1,
    currentIndex: null,
    currentChunkRange: null,
    chunkCount: 1,
    engineLabel: '浏览器语音',
    synthesizing: false,
    start: (...args: unknown[]) => speechStartMock(...args),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    cycleRate: vi.fn(),
    refreshEngine: vi.fn(),
  })),
}))

import { TextReaderPage } from '@/pages/TextReader'

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/text-reader/b1']}>
      <Routes>
        <Route path="/text-reader/:bookId/:chapterId?" element={<TextReaderPage />} />
      </Routes>
    </MemoryRouter>
  )

beforeEach(() => {
  vi.clearAllMocks()
  currentChapters = chaptersData
  currentBook = makeBook([{ id: 'ch-1', title: '第一章' }, { id: 'ch-2', title: '第二章' }])
})

describe('空章节听书死态（ttsActive 假活）', () => {
  it('开启听书落在空白章：自动推进到下一非空章并以其正文起播（不再永久转圈）', async () => {
    renderPage()
    const toggle = await screen.findByRole('button', { name: '开始听书' })
    fireEvent.click(toggle)

    // 空章不再裸早退：换章 → 第二章正文作为起播文本送达 speech.start
    await waitFor(() => {
      expect(speechStartMock).toHaveBeenCalled();
      const startedText = speechStartMock.mock.calls[0]?.[0] as string | undefined;
      expect(startedText).toContain('第二章的正文内容');
    }, { timeout: 4000 });
    // 换章真实发生（正文上屏），ttsActive 保持真（续播中，非死态收敛）
    expect(await screen.findByText('第二章的正文内容，用于断言自动续播起播。')).toBeTruthy();
  })

  it('全空书：开启听书后 ttsActive 收敛 false（无永久 synthesizing，无新式死循环）', async () => {
    currentChapters = [{ id: 'ch-1', title: '第一章', content: '  \n' }]
    currentBook = makeBook([{ id: 'ch-1', title: '第一章' }])
    renderPage()
    const toggle = await screen.findByRole('button', { name: '开始听书' })
    fireEvent.click(toggle)

    // 无下一章：与 onFinished 同款收尾（停听书），从未向引擎送过文本
    await waitFor(() => {
      expect(toggle.getAttribute('aria-label')).toBe('开始听书');
    }, { timeout: 3000 });
    expect(speechStartMock).not.toHaveBeenCalled();
  })
})
