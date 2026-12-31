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
import {
  fitSpineTitle,
  spineTitleBox,
  SPINE_TITLE_FONT_PX,
  SPINE_TITLE_TRACKING_EM,
  type SpineTitleBox,
} from '@/utils/spineTitle';

/** rack 左右内边距（px，与 .shelf-rack 的 padding 0 4px 对应） */
const RACK_PADDING = 4;
/** 书位间距（px，与 .shelf-rack 的 gap 对应） */
const RACK_GAP = 4;
/** 展开封面宽 = 书高 × 此比例（原型定稿值） */
const COVER_WIDTH_RATIO = 0.7;
/** 书盒转出角（度）：正角让书脊侧面朝观察者露出透视窄条（原型定稿值，与 .shelf-box 配方同步） */
const OPEN_ANGLE_DEG = 28;
const HALF_TURN_DEG = 180;
const DEG_TO_RAD = Math.PI / HALF_TURN_DEG;
/** 零宽兜底定排宽（px）：jsdom/未布局环境拿不到 clientWidth，按内容最大宽定排保证可渲染 */
const FALLBACK_ROW_WIDTH = 720;
/** 托盘推完（与书盒归位同为 0.48s）再把它滚进视口 */
const TRAY_REVEAL_DELAY_MS = 520;
/** 收藏标记的 FILL 变体 */
const ICON_FILLED = "'FILL' 1";

/** 书位：书 + 外观 + 在排内的落位 */
interface ShelfItem {
  book: Book;
  app: SpineAppearance;
  /** 书位左缘在排内的偏移（px） */
  left: number;
  col: number;
  /** 行尾放不下转出的封面：整盒镜像，向左转出 */
  flip: boolean;
}

export interface SpineShelfViewProps {
  books: Book[];
  coverUrls: Record<string, string>;
  readingProgress: Record<string, ReadingProgress>;
  isSelectMode: boolean;
  selectedIds: Set<string>;
  /** 多选模式点书脊 = 切换选中 */
  onToggleSelect: (bookId: string) => void;
  /** 点转出的封面 = 直接开读 */
  onContinue: (book: Book) => void;
  /** 托盘「书籍档案」动线 */
  onOpenDetail: (book: Book) => void;
  /** 托盘「⋯」= 书务情境菜单 */
  onMenu: (book: Book) => void;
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
    '--spine-title-size': `${SPINE_TITLE_FONT_PX}px`,
    '--spine-title-tracking': `${SPINE_TITLE_TRACKING_EM}em`,
  } as React.CSSProperties;
}

/** 书名区上下内缩注入配方（--spine-title-top/bottom），2D 书脊与 3D 书脊侧面共用同一区（转出时书名不跳位） */
function titleBoxStyle(box: SpineTitleBox): React.CSSProperties {
  return {
    '--spine-title-top': `${box.top}px`,
    '--spine-title-bottom': `${box.bottom}px`,
  } as React.CSSProperties;
}

/** 指针落点是否还在「选中」之内：转出的书、托盘、书务菜单 */
function insideSelection(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('.shelf-slot.is-open') ||
      target.closest('.shelf-tray') ||
      target.closest('[data-shelf-overlay]')
  );
}

/** 立体书脊墙（design-tokens §2.7）：默认书脊朝外（纯 2D，零合成层），点书脊把书转出来
 *  （真 3D 书盒，仅选中那本挂载，其余书脊压暗），点封面直接开读；
 *  动作收在层板下推出的托盘里；点空白处 / Esc 归架（2026-12-06 用户裁定方案 B）。 */
export const SpineShelfView: React.FC<SpineShelfViewProps> = ({
  books,
  coverUrls,
  readingProgress,
  isSelectMode,
  selectedIds,
  onToggleSelect,
  onContinue,
  onOpenDetail,
  onMenu,
  bookPointerProps,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [rowWidth, setRowWidth] = useState(0);
  /** 当前展开的书（全局同时只展开一本，跨排互斥） */
  const [openId, setOpenId] = useState<string | null>(null);
  /** 开过的书保留书盒挂载：收起走旋转归位动画而非瞬间消失 */
  const [everOpened, setEverOpened] = useState<ReadonlySet<string>>(() => new Set());
  /** 托盘最近承载的书与所在排：收起时内容留到折叠动画走完 */
  const [tray, setTray] = useState<{ book: Book; row: number } | null>(null);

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
    if (tray && !books.some((b) => b.id === tray.book.id)) setTray(null);
  }, [books, openId, tray]);

  const hasOpen = Boolean(openId) && !isSelectMode;

  // 点空白处 / Esc 归架；书务菜单开着时不算空白
  useEffect(() => {
    if (!openId || isSelectMode) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!insideSelection(e.target)) setOpenId(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('[data-shelf-overlay]')) return;
      setOpenId(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openId, isSelectMode]);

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
    const packed: ShelfItem[][] = [];
    let row: ShelfItem[] = [];
    let left = RACK_PADDING;
    for (const book of books) {
      const app = appearances.get(book.id);
      if (!app) continue;
      if (row.length > 0 && left - RACK_PADDING + app.width > available) {
        packed.push(row);
        row = [];
        left = RACK_PADDING;
      }
      // 封面绕书脊中轴转出后的横向伸展（余弦上界，不计透视收缩）：够不着一排右缘才向右转
      const coverReach = Math.round(app.height * COVER_WIDTH_RATIO) * Math.cos(OPEN_ANGLE_DEG * DEG_TO_RAD);
      row.push({
        book,
        app,
        left,
        col: row.length,
        flip: left + app.width / 2 + coverReach > effectiveWidth - RACK_PADDING,
      });
      left += app.width + RACK_GAP;
    }
    if (row.length > 0) packed.push(row);
    return packed;
  }, [books, appearances, rowWidth]);

  /** 每本书在书脊上的书名（放不下即截断）及其可用区：收藏角标 / 进度线占位不同，按书算 */
  const spineTitles = useMemo(
    () =>
      new Map(
        books.map((book) => {
          const pct = Math.round(readingProgress[book.id]?.percentage ?? 0);
          const box = spineTitleBox({ favorite: Boolean(book.isFavorite), reading: pct > 0 && pct < 100 });
          return [
            book.id,
            { text: fitSpineTitle(book.title, appearances.get(book.id)?.height ?? 0, box), box },
          ];
        })
      ),
    [books, appearances, readingProgress]
  );

  const openRowIndex = openId ? rows.findIndex((row) => row.some((item) => item.book.id === openId)) : -1;
  const trayRowIndex = openRowIndex >= 0 ? openRowIndex : tray?.row ?? -1;

  // 托盘推出后若落在视口外，轻轻滚进来
  useEffect(() => {
    if (!openId) return;
    const timer = window.setTimeout(() => {
      const el = wrapperRef.current?.querySelector('.shelf-row.has-tray .shelf-tray-inner');
      if (!el || typeof el.scrollIntoView !== 'function') return;
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
    }, TRAY_REVEAL_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [openId]);

  const handleSpineClick = useCallback(
    (book: Book) => {
      if (isSelectMode) {
        onToggleSelect(book.id);
        return;
      }
      setEverOpened((prev) => (prev.has(book.id) ? prev : new Set(prev).add(book.id)));
      if (openId === book.id) {
        setOpenId(null);
        return;
      }
      setTray({ book, row: rows.findIndex((row) => row.some((item) => item.book.id === book.id)) });
      setOpenId(book.id);
    },
    [isSelectMode, onToggleSelect, openId, rows]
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

  /** 托盘副行：作者 · 在读进度 / 已归架 */
  const metaOf = useCallback(
    (book: Book) => {
      const { pct, done, reading } = progressOf(book);
      const status = done ? t('已归架') : reading ? t('读到 {{pct}}%', { pct }) : '';
      return status ? `${authorOf(book)} · ${status}` : authorOf(book);
    },
    [progressOf, authorOf]
  );

  return (
    <div ref={wrapperRef} className={cn('shelf-wall flex flex-col', hasOpen && 'has-open')}>
      {rows.map((row, rowIndex) => {
        const trayHere = rowIndex === trayRowIndex;
        const trayBook = tray?.book;
        return (
          <div key={row[0].book.id} className={cn('shelf-row', hasOpen && trayHere && 'has-tray')}>
            <div className="shelf-rack">
              {row.map(({ book, app, col, flip }) => {
                const spineTitle = spineTitles.get(book.id);
                if (!spineTitle) return null;
                const open = openId === book.id;
                const { pct, done, reading } = progressOf(book);
                const lean = app.lean && col > 0;
                const isSelected = selectedIds.has(book.id);
                return (
                  <div
                    key={book.id}
                    className={cn(
                      'shelf-slot',
                      open && 'is-open',
                      lean && 'is-lean',
                      flip && 'is-flip'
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
                      title={spineTitle.text !== book.title ? book.title : undefined}
                      onClick={() => handleSpineClick(book)}
                    >
                      {book.isFavorite && (
                        <span className="shelf-spine-fav material-symbols-outlined text-icon-sm" style={{ fontVariationSettings: ICON_FILLED }} aria-hidden="true">
                          bookmark
                        </span>
                      )}
                      <span className="shelf-spine-title" style={titleBoxStyle(spineTitle.box)}>
                        {spineTitle.text}
                      </span>
                      {reading && (
                        <span className="shelf-spine-prog" style={{ width: `${pct}%` }} aria-hidden="true" />
                      )}
                    </button>
                    {everOpened.has(book.id) && (
                      <div className="shelf-box" aria-hidden={!open}>
                        <span className="shelf-box-face shelf-box-back" aria-hidden="true" />
                        <span className="shelf-box-face shelf-box-edge" aria-hidden="true" />
                        <span className="shelf-box-face shelf-box-spineface" aria-hidden="true">
                          <span className="shelf-spine-title" style={titleBoxStyle(spineTitle.box)}>
                            {spineTitle.text}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="shelf-box-front"
                          onClick={() => onContinue(book)}
                          aria-label={goLabelOf(pct)}
                          title={goLabelOf(pct)}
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
                  </div>
                );
              })}
            </div>
            <div className="shelf-board" aria-hidden="true" />
            <div className="shelf-tray">
              {trayHere && trayBook && (
                <div className="shelf-tray-inner">
                  <div className="flex-1 min-w-0">
                    <p className="font-display text-body-md font-semibold text-primary leading-tight truncate">{trayBook.title}</p>
                    <p className="font-label text-label-md text-on-surface-variant truncate mt-0.5">{metaOf(trayBook)}</p>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      type="button"
                      className="btn-secondary h-10 px-3.5"
                      onClick={() => onOpenDetail(trayBook)}
                    >
                      {t('书籍档案')}
                    </button>
                    <button
                      type="button"
                      className="btn-icon w-10 h-10"
                      aria-label={t('书务菜单')}
                      title={t('书务菜单')}
                      onClick={() => onMenu(trayBook)}
                    >
                      <span className="material-symbols-outlined text-icon-md" aria-hidden="true">more_vert</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
