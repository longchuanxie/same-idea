import { Component, type ErrorInfo, type ReactNode } from 'react'

import { ROUTES } from '@/constants/routes'
import { t } from '@/i18n'


interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  error: Error | null
  /** 重试序号：bump 后以新 key 重挂子树， 子组件全部重新初始化 */
  resetKey: number
}

/**
 * 渲染期异常兜底（React 18 class 组件，hooks 无 componentDidCatch）。
 * 阅读器是重自定义渲染区（foliate iframe/分页测量/漫画画布），渲染异常此前直接
 * 白屏无说法；挂阅读路由 element 层，崩溃时给原因与出路（重试 / 返回书架）。
 * 兜底范围只包阅读器——书架等页面渲染崩溃另有各自的错误态，不越权接管。
 */
class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, resetKey: 0 }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary] 渲染异常', error, info.componentStack)
  }

  private handleRetry = (): void => {
    this.setState((state) => ({ error: null, resetKey: state.resetKey + 1 }))
  }

  private handleGoLibrary = (): void => {
    // 整页导航：崩溃后应用状态不可信，干净重初始化优于软路由回退
    window.location.assign(ROUTES.LIBRARY)
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="bg-background text-on-background min-h-[100dvh] flex items-center justify-center">
          <div className="flex flex-col items-center gap-4 px-6 text-center">
            <span className="material-symbols-outlined text-on-surface-variant text-6xl">error</span>
            <p className="font-body text-body-md text-on-surface-variant">{t('页面渲染出错了')}</p>
            <p className="font-label text-label-sm text-on-surface-faint">{t('阅读进度已保存，可重试或先回书架')}</p>
            <div className="flex gap-3">
              <button className="btn-secondary px-6 py-2" onClick={this.handleRetry}>{t('重试')}</button>
              <button className="btn-secondary px-6 py-2" onClick={this.handleGoLibrary}>{t('返回书架')}</button>
            </div>
          </div>
        </div>
      )
    }
    // key 变化强制子树重挂：崩溃过的组件树内部状态不可信
    return <div key={this.state.resetKey} className="contents">{this.props.children}</div>
  }
}

export default ErrorBoundary
