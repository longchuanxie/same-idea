import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

const holder = vi.hoisted(() => ({
  library: null as unknown as ReturnType<typeof import('@/test/pageSmokeFactories').makeLibraryStoreState>,
}))

vi.mock('@/stores/useLibraryStore', async () => {
  const f = await import('@/test/pageSmokeFactories')
  holder.library ??= f.makeLibraryStoreState()
  return { useLibraryStore: f.wrapAsStoreMock(holder.library) }
})
vi.mock('@/utils/capacitor', () => ({ isNativePlatform: () => false }))

import { ImportPage } from '@/pages/Import'

describe('Import 页面冒烟', () => {
  it('渲染导入中心与支持格式说明', () => {
    render(
      <MemoryRouter>
        <ImportPage />
      </MemoryRouter>
    )
    expect(screen.getByText('导入中心')).toBeTruthy()
  })

  it('书籍类型可切换并随导入选项传给 store', async () => {
    const { container } = render(
      <MemoryRouter>
        <ImportPage />
      </MemoryRouter>
    )
    const autoBtn = screen.getByRole('button', { name: '自动识别' })
    const comicBtn = screen.getByRole('button', { name: '漫画' })
    expect(autoBtn.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(comicBtn)
    expect(comicBtn.getAttribute('aria-pressed')).toBe('true')
    expect(autoBtn.getAttribute('aria-pressed')).toBe('false')

    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['x'], '扫描漫画.pdf', { type: 'application/pdf' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    fireEvent.change(input)
    await waitFor(() => {
      expect(holder.library.importFile).toHaveBeenCalledWith(file, { declaredType: 'comic' })
    })
  })
})
