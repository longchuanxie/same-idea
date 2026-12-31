import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Book, ReadingProgress } from '@/types';
import { spineAppearanceFor } from '@/utils/spineAppearance';
import { fitSpineTitle, spineTitleBox } from '@/utils/spineTitle';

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
    onOpenDetail: vi.fn(),
    onMenu: vi.fn(),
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
    expect(container.querySelector('.shelf-info')).toBeNull();
  });

  it('点书脊抽出 3D 书盒并压暗其余（aria-expanded / has-open）；点封面直接开读（方案 B），书不收回', () => {
    const onContinue = vi.fn();
    const { container } = render(<SpineShelfView {...baseProps({ onContinue })} />);
    const spine = screen.getByRole('button', { name: '三体' });
    expect(spine).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(spine);
    expect(spine).toHaveAttribute('aria-expanded', 'true');
    expect(container.querySelector('.shelf-box')).toHaveAttribute('aria-hidden', 'false');
    expect(container.querySelector('.shelf-wall')).toHaveClass('has-open');

    // 封面即「继续阅读」：点了去开读，而不是把书收回
    fireEvent.click(screen.getByRole('button', { name: '继续阅读' }));
    expect(onContinue).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
    expect(spine).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('button', { name: '收起' })).toBeNull();
  });

  it('点空白处 / Esc 归架；收起后书盒保留挂载（归位动画）；点在托盘或书务菜单上不算空白', () => {
    const { container } = render(<SpineShelfView {...baseProps()} />);
    const spine = screen.getByRole('button', { name: '三体' });
    fireEvent.click(spine);
    // 托盘里的按钮
    fireEvent.pointerDown(screen.getByRole('button', { name: '书籍档案' }));
    expect(spine).toHaveAttribute('aria-expanded', 'true');
    // 书务菜单抽屉
    const overlay = document.createElement('div');
    overlay.setAttribute('data-shelf-overlay', '');
    document.body.appendChild(overlay);
    fireEvent.pointerDown(overlay);
    expect(spine).toHaveAttribute('aria-expanded', 'true');
    overlay.remove();

    fireEvent.pointerDown(document.body);
    expect(spine).toHaveAttribute('aria-expanded', 'false');
    expect(container.querySelector('.shelf-wall')).not.toHaveClass('has-open');
    // 书盒仍在 DOM（visibility:hidden 走归位动画），展开态解除
    expect(container.querySelector('.shelf-box')).not.toBeNull();
    expect(container.querySelector('.shelf-box')).toHaveAttribute('aria-hidden', 'true');

    fireEvent.click(spine);
    expect(spine).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(spine).toHaveAttribute('aria-expanded', 'false');
  });

  it('全局互斥：开 B 关 A（同屏只抽出一本），托盘跟着换排', () => {
    const { container } = render(<SpineShelfView {...baseProps()} />);
    fireEvent.click(screen.getByRole('button', { name: '三体' }));
    fireEvent.click(screen.getByRole('button', { name: '雪国' }));
    const byBook = (title: string) =>
      screen.getByRole('button', { name: title }).parentElement?.querySelector('.shelf-box');
    expect(container.querySelectorAll('.shelf-box').length).toBe(2);
    expect(byBook('三体')).toHaveAttribute('aria-hidden', 'true');
    expect(byBook('雪国')).toHaveAttribute('aria-hidden', 'false');
    expect(container.querySelectorAll('.shelf-row.has-tray').length).toBe(1);
    expect(container.querySelector('.shelf-tray-inner .truncate')?.textContent).toBe('雪国');
  });

  it('多选模式：点书脊切选中、不出书盒、不出托盘', () => {
    const onToggleSelect = vi.fn();
    const { container } = render(
      <SpineShelfView {...baseProps({ isSelectMode: true, onToggleSelect })} />
    );
    fireEvent.click(screen.getByRole('button', { name: '三体' }));
    expect(onToggleSelect).toHaveBeenCalledWith('a');
    expect(container.querySelector('.shelf-box')).toBeNull();
    expect(container.querySelector('.shelf-row.has-tray')).toBeNull();
    expect(container.querySelector('.shelf-wall')).not.toHaveClass('has-open');
  });

  it('在读书脊带进度线（宽=进度）；托盘在层板下、在流内，给出书籍档案与书务菜单', () => {
    const onOpenDetail = vi.fn();
    const onMenu = vi.fn();
    const { container } = render(<SpineShelfView {...baseProps({ onOpenDetail, onMenu })} />);
    const prog = container.querySelector('.shelf-spine-prog') as HTMLElement | null;
    expect(prog).not.toBeNull();
    expect(prog!.style.width).toBe('40%');

    fireEvent.click(screen.getByRole('button', { name: '三体' }));
    const row = container.querySelector('.shelf-row.has-tray') as HTMLElement | null;
    expect(row).not.toBeNull();
    // 托盘紧跟层板、是排的子节点（不在书位里悬着压下一排）
    expect(row!.querySelector('.shelf-board + .shelf-tray .shelf-tray-inner')).not.toBeNull();
    expect(row!.textContent).toContain('读到 40%');
    fireEvent.click(screen.getByRole('button', { name: '书籍档案' }));
    expect(onOpenDetail).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
    fireEvent.click(screen.getByRole('button', { name: '书务菜单' }));
    expect(onMenu).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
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

  it('读完的书：封面带归架印点，封面按钮是再读一遍，托盘副行写已归架', () => {
    const onContinue = vi.fn();
    const { container } = render(
      <SpineShelfView
        {...baseProps({
          onContinue,
          books: [makeBook({ id: 'd', title: '活着', author: '余华' })],
          readingProgress: {
            d: makeProgress('d', 100),
          },
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '活着' }));
    expect(container.querySelector('.bg-seal.rounded-full')).not.toBeNull();
    expect(container.querySelector('.shelf-tray-inner')?.textContent).toContain('余华 · 已归架');
    fireEvent.click(screen.getByRole('button', { name: '再读一遍' }));
    expect(onContinue).toHaveBeenCalledWith(expect.objectContaining({ id: 'd' }));
  });

  it('行尾的书转出放不下时整盒镜像向左转（is-flip）；一排放得下就不翻', () => {
    const widths = baseBooks.map((b) => spineAppearanceFor(b.id, undefined).width);
    // 排宽恰好装满三本：末本的封面必然伸出一排右缘
    const tightWidth = 8 + widths.reduce((sum, w) => sum + w, 0) + 4 * (widths.length - 1);
    stubLayoutWidth(tightWidth);
    const { container } = render(<SpineShelfView {...baseProps()} />);
    const slots = [...container.querySelectorAll('.shelf-slot')];
    expect(slots.length).toBe(3);
    expect(slots[slots.length - 1]).toHaveClass('is-flip');
  });

  it('宽排里没有书需要翻', () => {
    const { container } = render(<SpineShelfView {...baseProps()} />);
    expect(container.querySelector('.is-flip')).toBeNull();
  });

  it('长书名按书高截断加省略号：2D 书脊与 3D 书脊侧面同一段书名，完整书名留在 aria-label', () => {
    const title = '关于我转生变成史莱姆这档事';
    const { container } = render(
      <SpineShelfView {...baseProps({ books: [makeBook({ id: 'long', title })] })} />
    );
    const box = spineTitleBox({});
    const expected = fitSpineTitle(title, spineAppearanceFor('long', undefined).height, box);
    expect(expected.endsWith('…')).toBe(true);
    expect(expected.length).toBeLessThan(title.length);

    // 无障碍名是完整书名，书脊上显示的是截断后的
    const spine = screen.getByRole('button', { name: title });
    const shown = spine.querySelector('.shelf-spine-title') as HTMLElement;
    expect(shown.textContent).toBe(expected);
    expect(shown.style.getPropertyValue('--spine-title-top')).toBe(`${box.top}px`);
    expect(shown.style.getPropertyValue('--spine-title-bottom')).toBe(`${box.bottom}px`);
    // 截断过的书名悬停给全名
    expect(spine).toHaveAttribute('title', title);

    fireEvent.click(spine);
    const faceTitle = container.querySelector('.shelf-box-spineface .shelf-spine-title');
    expect(faceTitle?.textContent).toBe(expected);
  });

  it('放得下的书名不截断、不加悬停全名', () => {
    render(<SpineShelfView {...baseProps()} />);
    const spine = screen.getByRole('button', { name: '三体' });
    expect(spine.querySelector('.shelf-spine-title')?.textContent).toBe('三体');
    expect(spine).not.toHaveAttribute('title');
  });
});
