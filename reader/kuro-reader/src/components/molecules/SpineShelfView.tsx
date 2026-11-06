import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { BookCoverImage } from '@/components/atoms/BookCoverImage';
import { t } from '@/i18n';
import type { Book, ReadingProgress } from '@/types';
import { cn } from '@/utils/cn';
import {
  SPINE_C2_FACTOR,
  shadeHex,
  spineAppearanceFor,
  type SpineAppearance,
} from '@/utils/spineAppearance';

/** rack 左右内边距（px，与 .shelf-rack 的 padding 0 4px 对应） */
const RACK_PADDING = 4;
/** 书位间距（px，与 .shelf-rack 的 gap 对应） */
const RACK_GAP = 4;
/** 展开封面宽 = 书高 × 此比例（原型定稿值） */
const COVER_WIDTH_RATIO = 0.7;
/** 零宽兜底定排宽（px）：jsdom/未布局环境拿不到 clientWidth，按内容最大宽定排保证可渲染 */
const FALLBACK_ROW_WIDTH = 720;
/** 收藏标记的 FILL 变体 */
const ICON_FILLED = "'FILL' 1";

export interface SpineShelfViewProps {
  books: Book[];
  coverUrls: Record<string, string>;
  readingProgress: Record<string, ReadingProgress>;
  isSelectMode: boolean;
  selectedIds: Set<string>;
  /** 多选模式点书脊 = 切换选中 */
  onToggleSelect: (bookId: string) => void;
  /** 信息条「继续阅读」动线 */
  onContinue: (book: Book) => void;
  /** 长按 / 右键情境菜单（Library 统一 pointer 处理，透传） */
  bookPointerProps: (book: Book) => React.HTMLAttributes<HTMLDivElement>;
}

/** 组装单个书位的内联 CSS 变量（尺寸/主色/文字色；写法豁免见 design-tokens §5） */
function slotStyle(app: SpineAppearance): React.CSSProperties {
  return {
    '--spine-w': `${app.width}px`,
    '--spine-h': `${app.height}px`,
    '--cover-w': `${Math.round(app.height * COVER_WIDTH_RATIO)}px`,
    '--spine-c1': app.color,
    '--spine-c2': shadeHex(app.color, SPINE_C2_FACTOR),
    '--spine-ink': app.inkRgb,
  } as React.CSSProperties;
}

/** 立体书脊墙（design-tokens §2.7）：默认书脊朝外（纯 2D，零合成层），
 *  点书脊把书转出来（真 3D 书盒，仅选中那本挂载），再点封面收回。 */
export const SpineShelfView: React.FC<SpineShelfViewProps> = ({
  books,
  coverUrls,
  readingProgress,
  isSelectMode,
  selectedIds,
  onToggleSelect,
  onContinue,
  bookPointerProps,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [rowWidth, setRowWidth] = useState(0);
  /** 当前展开的书（全局同时只展开一本，跨排互斥） */
  const [openId, setOpenId] = useState<string | null>(null);
  /** 开过的书保留书盒挂载：收起走旋转归位动画而非瞬间消失 */
  const [everOpened, setEverOpened] = useState<ReadonlySet<string>>(() => new Set());

  useLayoutEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    setRowWidth(el.clientWidth);
    // 无 ResizeObserver 环境（jsdom 冒烟/老内核）以首测宽度定排，仅失去响应式重排
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      setRowWidth(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 多选模式禁用展开；书被移除时收回展开态
  useEffect(() => {
    if (isSelectMode) setOpenId(null);
  }, [isSelectMode]);

  useEffect(() => {
    if (openId && !books.some((b) => b.id === openId)) setOpenId(null);
  }, [books, openId]);

  /** 每本书的稳定外观（厚度/高度/斜靠/主色），哈希派生跨会话不漂移 */
  const appearances = useMemo(
    () => new Map(books.map((b) => [b.id, spineAppearanceFor(b.id, b.spineColor)])),
    [books]
  );

  /** 贪心按宽度装箱成排：超出容器宽即断排，排尾由 .shelf-board 收口 */
  const rows = useMemo(() => {
    // 零宽（jsdom/未布局）按兜底宽定排：真实浏览器 clientWidth 恒 > 0，不触发
    const effectiveWidth = rowWidth > 0 ? rowWidth : FALLBACK_ROW_WIDTH;
    const available = effectiveWidth - RACK_PADDING * 2;
    const packed: Book[][] = [];
    let row: Book[] = [];
    let acc = 0;
    for (const book of books) {
      const w = appearances.get(book.id)?.width ?? 0;
      if (row.length > 0 && acc + w > available) {
        packed.push(row);
        row = [];
        acc = 0;
      }
      row.push(book);
      acc += w + RACK_GAP;
    }
    if (row.length > 0) packed.push(row);
    return packed;
  }, [books, appearances, rowWidth]);

  const handleSpineClick = useCallback(
    (book: Book) => {
      if (isSelectMode) {
        onToggleSelect(book.id);
        return;
      }
      setEverOpened((prev) => {
        if (prev.has(book.id)) return prev;
        const next = new Set(prev);
        next.add(book.id);
        return next;
      });
      setOpenId((prev) => (prev === book.id ? null : book.id));
    },
    [isSelectMode, onToggleSelect]
  );

  const progressOf = useCallback(
    (book: Book): { pct: number; done: boolean; reading: boolean } => {
      const pct = Math.round(readingProgress[book.id]?.percentage ?? 0);
      return { pct, done: pct >= 100, reading: pct > 0 && pct < 100 };
    },
    [readingProgress]
  );

  const authorOf = useCallback(
    (book: Book) =>
      book.author ||
      (book.status === 'completed' ? t('已完结') : t('{{totalChapters}} 话', { totalChapters: book.totalChapters })),
    []
  );

  const goLabelOf = useCallback(
    (pct: number) => (pct >= 100 ? t('再读一遍') : pct > 0 ? t('继续阅读') : t('开始阅读')),
    []
  );

  return (
    <div ref={wrapperRef} className="flex flex-col">
      {rows.map((row) => (
        <div key={row[0].id}>
          <div className="shelf-rack">
            {row.map((book, colIndex) => {
              const app = appearances.get(book.id);
              if (!app) return null;
              const open = openId === book.id;
              const { pct, done, reading } = progressOf(book);
              const lean = app.lean && colIndex > 0;
              const isSelected = selectedIds.has(book.id);
              return (
                <div
                  key={book.id}
                  className={cn(
                    'shelf-slot',
                    open && 'is-open',
                    lean && 'is-lean'
                  )}
                  style={slotStyle(app)}
                  {...bookPointerProps(book)}
                >
                  {isSelectMode && (
                    <div className="absolute -top-1.5 -left-1.5 z-10">
                      <div
                        className={cn(
                          'w-5 h-5 grid place-content-center border rounded bg-surface-bright/90',
                          isSelected ? 'border-primary bg-primary' : 'border-outline'
                        )}
                      >
                        {isSelected && (
                          <div
                            className="w-3 h-3"
                            style={{
                              clipPath: 'polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%)',
                              backgroundColor: 'white',
                            }}
                          />
                        )}
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    className="shelf-spine"
                    aria-expanded={open}
                    aria-label={book.title}
                    onClick={() => handleSpineClick(book)}
                  >
                    {book.isFavorite && (
                      <span className="shelf-spine-fav material-symbols-outlined text-icon-sm" style={{ fontVariationSettings: ICON_FILLED }} aria-hidden="true">
                        bookmark
                      </span>
                    )}
                    <span className="shelf-spine-title">{book.title}</span>
                    {reading && (
                      <span className="shelf-spine-prog" style={{ width: `${pct}%` }} aria-hidden="true" />
                    )}
                  </button>
                  {everOpened.has(book.id) && (
                    <div className="shelf-box" aria-hidden={!open}>
                      <span className="shelf-box-face shelf-box-back" aria-hidden="true" />
                      <span className="shelf-box-face shelf-box-edge" aria-hidden="true" />
                      <span className="shelf-box-face shelf-box-spineface" aria-hidden="true">{book.title}</span>
                      <button
                        type="button"
                        className="shelf-box-front"
                        onClick={() => setOpenId(null)}
                        aria-label={t('收起')}
                        tabIndex={open ? 0 : -1}
                      >
                        <span className="shelf-cover">
                          {coverUrls[book.id] ? (
                            <BookCoverImage url={coverUrls[book.id]} title={book.title} className="shelf-cover-img" />
                          ) : (
                            <>
                              <span className="shelf-cover-title">{book.title}</span>
                              <span className="shelf-cover-author">{authorOf(book)}</span>
                            </>
                          )}
                          {reading && (
                            <span className="shelf-cover-bar" style={{ height: `${Math.max(10, pct)}%` }} aria-hidden="true" />
                          )}
                          {done && (
                            <span
                              className="absolute top-2 right-2 w-2.5 h-2.5 rounded-full bg-seal z-[2]"
                              aria-label={t('已归架')}
                              title={t('已归架')}
                            />
                          )}
                        </span>
                      </button>
                    </div>
                  )}
                  {open && (
                    <div className="shelf-info">
                      <p className="font-label text-label-sm text-primary font-semibold whitespace-nowrap truncate">{book.title}</p>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="font-label text-label-sm text-on-surface-faint whitespace-nowrap truncate">
                          {authorOf(book)}
                          {(done || reading) && ` · ${done ? t('已归架') : t('读到 {{pct}}%', { pct })}`}
                        </span>
                        <button
                          type="button"
                          className="ml-auto flex-shrink-0 rounded-full bg-seal-strong text-on-seal font-label text-label-sm px-2.5 py-1 hover:opacity-90 transition-opacity"
                          onClick={() => onContinue(book)}
                        >
                          {goLabelOf(pct)}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="shelf-board" aria-hidden="true" />
        </div>
      ))}
    </div>
  );
};
