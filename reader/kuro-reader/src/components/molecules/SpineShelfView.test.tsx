import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Book, ReadingProgress } from '@/types';

import { SpineShelfView, type SpineShelfViewProps } from './SpineShelfView';

/** jsdom 无布局：桩化容器宽度 + ResizeObserver，让装箱逻辑有宽度可用 */
function stubLayoutWidth(width: number) {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => width,
  });
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;
}

function makeBook(overrides: Partial<Book> & { id: string; title: string }): Book {
  return {
    author: '',
    cover: '',
    genres: [],
    tags: [],
    description: '',
    status: 'ongoing',
    totalChapters: 3,
    chapters: [],
    addedAt: new Date('2026-01-01'),
    isFavorite: false,
    ...overrides,
  } as Book;
}

const baseBooks: Book[] = [
  makeBook({ id: 'a', title: '三体' }),
  makeBook({ id: 'b', title: '雪国', isFavorite: true }),
  makeBook({ id: 'c', title: '边城' }),
];

function makeProgress(bookId: string, percentage: number): ReadingProgress {
  return {
    bookId,
    chapterId: `${bookId}-ch1`,
    page: 0,
    pageScrollRatio: 0,
    chapterScrollRatio: 0,
    totalPages: 10,
    globalPageIndex: 0,
    totalImages: 0,
    percentage,
  };
}

const baseProgress: Record<string, ReadingProgress> = {
  a: makeProgress('a', 40),
};

function baseProps(overrides: Partial<SpineShelfViewProps> = {}): SpineShelfViewProps {
  return {
    books: baseBooks,
    coverUrls: {},
    readingProgress: baseProgress,
    isSelectMode: false,
    selectedIds: new Set<string>(),
    onToggleSelect: vi.fn(),
    onContinue: vi.fn(),
    bookPointerProps: () => ({}),
    ...overrides,
  };
}

describe('SpineShelfView 书脊墙', () => {
  beforeEach(() => {
    stubLayoutWidth(800);
  });

  it('渲染书脊按钮与层板（每排一块）', () => {
    const { container } = render(<SpineShelfView {...baseProps()} />);
    expect(screen.getByRole('button', { name: '三体' })).toBeInTheDocument();
    expect(container.querySelectorAll('.shelf-board').length).toBeGreaterThanOrEqual(1);
  });

  it('点书脊展开 3D 书盒（aria-expanded），点收起收回但书盒保留挂载（收起动画）', () => {
    const { container } = render(<SpineShelfView {...baseProps()} />);
    const spine = screen.getByRole('button', { name: '三体' });
    expect(spine).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(spine);
    expect(spine).toHaveAttribute('aria-expanded', 'true');
    expect(container.querySelector('.shelf-box')).not.toBeNull();
    expect(container.querySelector('.shelf-box')).toHaveAttribute('aria-hidden', 'false');
    // 收起：书盒仍在 DOM（visibility:hidden 走归位动画），展开态解除
    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    expect(container.querySelector('.shelf-box')).not.toBeNull();
    expect(container.querySelector('.shelf-box')).toHaveAttribute('aria-hidden', 'true');
    expect(spine).toHaveAttribute('aria-expanded', 'false');
  });

  it('全局互斥：开 B 关 A（同屏只展开一本）', () => {
    const { container } = render(<SpineShelfView {...baseProps()} />);
    fireEvent.click(screen.getByRole('button', { name: '三体' }));
    fireEvent.click(screen.getByRole('button', { name: '雪国' }));
    const boxes = container.querySelectorAll('.shelf-box');
    expect(boxes.length).toBe(2);
    const byBook = (title: string) =>
      screen.getByRole('button', { name: title }).parentElement?.querySelector('.shelf-box');
    expect(byBook('三体')).toHaveAttribute('aria-hidden', 'true');
    expect(byBook('雪国')).toHaveAttribute('aria-hidden', 'false');
  });

  it('多选模式：点书脊切选中、不出书盒', () => {
    const onToggleSelect = vi.fn();
    const { container } = render(
      <SpineShelfView {...baseProps({ isSelectMode: true, onToggleSelect })} />
    );
    fireEvent.click(screen.getByRole('button', { name: '三体' }));
    expect(onToggleSelect).toHaveBeenCalledWith('a');
    expect(container.querySelector('.shelf-box')).toBeNull();
  });

  it('在读书脊带进度线（宽=进度），信息条给继续阅读动线', () => {
    const onContinue = vi.fn();
    const { container } = render(<SpineShelfView {...baseProps({ onContinue })} />);
    const prog = container.querySelector('.shelf-spine-prog') as HTMLElement | null;
    expect(prog).not.toBeNull();
    expect(prog!.style.width).toBe('40%');
    fireEvent.click(screen.getByRole('button', { name: '三体' }));
    fireEvent.click(screen.getByRole('button', { name: '继续阅读' }));
    expect(onContinue).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  });

  it('收藏书脊带收藏角标；长按/右键 props 透传到书位', () => {
    const onContextMenu = vi.fn();
    render(
      <SpineShelfView
        {...baseProps({
          bookPointerProps: () => ({ onContextMenu }),
        })}
      />
    );
    const favSpine = screen.getByRole('button', { name: '雪国' });
    expect(favSpine.querySelector('.shelf-spine-fav')).not.toBeNull();
    fireEvent.contextMenu(favSpine);
    expect(onContextMenu).toHaveBeenCalled();
  });

  it('在读完成的书：封面带归架印点，信息条给再读一遍', () => {
    const { container } = render(
      <SpineShelfView
        {...baseProps({
          books: [makeBook({ id: 'd', title: '活着' })],
          readingProgress: {
            d: makeProgress('d', 100),
          },
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '活着' }));
    expect(container.querySelector('.bg-seal.rounded-full')).not.toBeNull();
    expect(screen.getByRole('button', { name: '再读一遍' })).toBeInTheDocument();
  });
});
