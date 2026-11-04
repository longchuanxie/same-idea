import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { SpeechBadge } from '@/components/molecules/SpeechBadge'

const baseProps = {
  rate: 1,
  paused: false,
  onCycleRate: vi.fn(),
  onPauseResume: vi.fn(),
  onStop: vi.fn(),
}

describe('SpeechBadge 下载进度透传（替代盲转圈）', () => {
  it('downloadPercent 百分比原样上屏', () => {
    render(<SpeechBadge {...baseProps} engineLabel="神经网络" downloadPercent={47} />)
    expect(screen.getByText('47%')).toBeTruthy()
  })

  it('downloadPercent 不确定态（-2）渲染旋转指示而非百分比', () => {
    const { container } = render(<SpeechBadge {...baseProps} engineLabel="神经网络" downloadPercent={-2} />)
    expect(screen.queryByText(/%/)).toBeNull()
    expect(container.querySelector('.animate-spin')).toBeTruthy()
  })

  it('downloadPercent 缺省（null）不渲染进度位', () => {
    const { container } = render(<SpeechBadge {...baseProps} engineLabel="系统语音" downloadPercent={null} />)
    expect(container.querySelectorAll('.animate-spin').length).toBe(0)
    expect(screen.queryByText(/%/)).toBeNull()
  })
})
