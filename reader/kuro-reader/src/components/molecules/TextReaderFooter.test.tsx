import { fireEvent, render, screen, act } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'

import { TextReaderFooter } from './TextReaderFooter'

vi.useFakeTimers()

const baseProps = {
  visible: true,
  showChapterNav: false,
  chapterIndex: 0,
  chapterTotal: 1,
  onPrevChapter: vi.fn(),
  onNextChapter: vi.fn(),
  isAutoScrolling: false,
  onStopAutoScroll: vi.fn(),
  ttsSupported: true,
  ttsActive: false,
  ttsPaused: false,
  lastBroadcastMode: 'tts' as const,
  onStartBroadcast: vi.fn(),
  onTtsPauseResume: vi.fn(),
  scrollPercent: 33,
  dragPercent: 33,
  isDragging: false,
  onSliderChange: vi.fn(),
  onSliderDragStart: vi.fn(),
  onSliderCommit: vi.fn(),
  rightLabel: '12/34',
}

const getBroadcastButton = () =>
  screen.getByRole('button', { name: '开始听书' })

describe('TextReaderFooter 播报单钮（智能记忆）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('静止态单击：续跑上次模式（默认听书）', () => {
    render(<TextReaderFooter {...baseProps} />)
    fireEvent.click(getBroadcastButton())
    expect(baseProps.onStartBroadcast).toHaveBeenCalledWith('tts')
  })

  it('上次模式为自动滚动时，静止态单击续跑滚动', () => {
    render(<TextReaderFooter {...baseProps} lastBroadcastMode="autoscroll" />)
    fireEvent.click(getBroadcastButton())
    expect(baseProps.onStartBroadcast).toHaveBeenCalledWith('autoscroll')
  })

  it('上次是听书但设备不支持语音：落到自动滚动', () => {
    render(<TextReaderFooter {...baseProps} ttsSupported={false} />)
    fireEvent.click(getBroadcastButton())
    expect(baseProps.onStartBroadcast).toHaveBeenCalledWith('autoscroll')
  })

  it('听书激活态：图标随暂停态切换，单击走暂停/恢复', () => {
    const { rerender } = render(<TextReaderFooter {...baseProps} ttsActive />)
    expect(screen.getByRole('button', { name: '暂停播报' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '暂停播报' }))
    expect(baseProps.onTtsPauseResume).toHaveBeenCalledTimes(1)
    expect(baseProps.onStartBroadcast).not.toHaveBeenCalled()

    rerender(<TextReaderFooter {...baseProps} ttsActive ttsPaused />)
    expect(screen.getByRole('button', { name: '继续播报' })).toBeInTheDocument()
  })

  it('自动滚动激活态：单击停止滚动', () => {
    render(<TextReaderFooter {...baseProps} isAutoScrolling />)
    fireEvent.click(screen.getByRole('button', { name: '停止自动滚动' }))
    expect(baseProps.onStopAutoScroll).toHaveBeenCalledTimes(1)
    expect(baseProps.onStartBroadcast).not.toHaveBeenCalled()
  })

  it('长按 500ms 弹「听书 | 自动滚动」选择，选择即启动；长按后的 click 被吞', () => {
    render(<TextReaderFooter {...baseProps} />)
    const btn = getBroadcastButton()
    fireEvent.pointerDown(btn)
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.pointerUp(btn)
    // 长按弹层就位
    expect(screen.getByRole('menu', { name: '选择播报方式' })).toBeInTheDocument()
    // 长按松手触发的 click 不启动
    fireEvent.click(btn)
    expect(baseProps.onStartBroadcast).not.toHaveBeenCalled()
    // 选择自动滚动 → 启动滚动并收起弹层
    fireEvent.click(screen.getByRole('menuitem', { name: '自动滚动' }))
    expect(baseProps.onStartBroadcast).toHaveBeenCalledWith('autoscroll')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('长按吞 click 只吞一次：弹层关闭后的下一次 click 恢复正常启动', () => {
    render(<TextReaderFooter {...baseProps} />)
    const btn = getBroadcastButton()
    fireEvent.pointerDown(btn)
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.pointerUp(btn)
    fireEvent.click(btn) // 被吞
    // 用户从弹层外点关闭（clickOutside）后再单击主钮：应正常启动
    fireEvent.click(btn)
    expect(baseProps.onStartBroadcast).toHaveBeenCalledWith('tts')
  })

  it('短按不弹层（500ms 内松手直接走单击启动）', () => {
    render(<TextReaderFooter {...baseProps} />)
    const btn = getBroadcastButton()
    fireEvent.pointerDown(btn)
    act(() => { vi.advanceTimersByTime(300) })
    fireEvent.pointerUp(btn)
    fireEvent.click(btn)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(baseProps.onStartBroadcast).toHaveBeenCalledWith('tts')
  })

  it('指针滑出按钮取消长按', () => {
    render(<TextReaderFooter {...baseProps} />)
    const btn = getBroadcastButton()
    fireEvent.pointerDown(btn)
    act(() => { vi.advanceTimersByTime(300) })
    fireEvent.pointerLeave(btn)
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('设备不支持语音时菜单里听书项禁用', () => {
    render(<TextReaderFooter {...baseProps} ttsSupported={false} />)
    const btn = getBroadcastButton()
    fireEvent.pointerDown(btn)
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.pointerUp(btn)
    const ttsItem = screen.getByRole('menuitem', { name: '听书' })
    expect(ttsItem).toBeDisabled()
    // 自动滚动可选
    fireEvent.click(screen.getByRole('menuitem', { name: '自动滚动' }))
    expect(baseProps.onStartBroadcast).toHaveBeenCalledWith('autoscroll')
  })
})
