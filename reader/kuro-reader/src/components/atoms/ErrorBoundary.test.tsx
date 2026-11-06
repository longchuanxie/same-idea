import { render, screen, act, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi, afterEach } from 'vitest'

import ErrorBoundary from './ErrorBoundary'

/** 会崩溃的子组件：prop 置真后渲染期抛错（reset 后可恢复） */
function Bomb({ exploded }: { exploded: boolean }): React.ReactElement {
  if (exploded) throw new Error('boom')
  return <p>正常内容</p>
}

describe('ErrorBoundary', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('渲染异常落错误占位（原因与出路），不白屏不冒泡崩溃', () => {
    // React 18 会把未捕获渲染错误打到 console.error，测试里静音
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ErrorBoundary>
        <Bomb exploded />
      </ErrorBoundary>
    )
    expect(screen.getByText('页面渲染出错了')).toBeInTheDocument()
    expect(screen.getByText('阅读进度已保存，可重试或先回书架')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回书架' })).toBeInTheDocument()
  })

  it('重试以新 key 重挂子树：修复后内容恢复显示', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { rerender } = render(
      <ErrorBoundary>
        <Bomb exploded />
      </ErrorBoundary>
    )
    expect(screen.getByText('页面渲染出错了')).toBeInTheDocument()

    // 「修复」子组件后点重试
    rerender(
      <ErrorBoundary>
        <Bomb exploded={false} />
      </ErrorBoundary>
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重试' }))
    })
    expect(screen.getByText('正常内容')).toBeInTheDocument()
  })

  it('正常子树原样渲染不受包裹影响', () => {
    render(
      <ErrorBoundary>
        <Bomb exploded={false} />
      </ErrorBoundary>
    )
    expect(screen.getByText('正常内容')).toBeInTheDocument()
  })
})
