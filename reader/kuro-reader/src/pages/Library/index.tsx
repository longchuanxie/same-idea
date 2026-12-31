import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';

import { useNavigate, useLocation } from 'react-router-dom';

import { BookCoverImage } from '@/components/atoms/BookCoverImage';
import { FormatBadge } from '@/components/atoms/FormatBadge';
import { BookEditDialog } from '@/components/molecules/BookEditDialog';
import { ConfirmDialog } from '@/components/molecules/ConfirmDialog';
import { SpineShelfView } from '@/components/molecules/SpineShelfView';
import { SubLibraryMenu } from '@/components/molecules/SubLibraryMenu';
import { ROUTES, bookDetailPath, readerPathForBook, subLibraryPath } from '@/constants/routes';
import { t } from '@/i18n';
import { useLibraryStore } from '@/stores/useLibraryStore';
import type { Book } from '@/types';
import { cn } from '@/utils/cn';

const LIBRARY_VIEW_KEY = 'kuro-library-view';
const LONG_PRESS_MS = 500;


export const LibraryPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    books,
    subLibraries,
    tags,
    coverUrls,
    readingProgress,
    isLoading,
    loadBooks,
    removeBook,
    batchDelete,
    batchMarkAsRead,
    toggleFavorite,
    updateBook,
    createSubLibrary,
    addBooksToSubLibrary,
    renameSubLibrary,
    deleteSubLibrary,
    batchDeleteSubLibraries,
    getBooksByTag,
  } = useLibraryStore();

  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedSubLibIds, setSelectedSubLibIds] = useState<Set<string>>(new Set());
  const [showNewSubLibDialog, setShowNewSubLibDialog] = useState(false);
  const [showAddToSubLibDialog, setShowAddToSubLibDialog] = useState(false);
  const [newSubLibName, setNewSubLibName] = useState('');
  const [editingBook, setEditingBook] = useState<Book | null>(null);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [activeTagId, setActiveTagId] = useState<string | null>(null);
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'title' | 'addedAt' | 'lastReadAt'>('addedAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [showSortMenu, setShowSortMenu] = useState(false);
  /** 书架视图：书脊墙（立体书架，默认）/ 网格（封面）/ 列表（书脊行），记忆用户选择。
   *  存量 'grid' 一次性迁到书脊墙（2026-11-06 用户裁定书架变立体书架）；'list' 是显式紧凑选择，保留 */
  const [viewMode, setViewMode] = useState<'grid' | 'list' | 'shelf'>(() => {
    const stored = localStorage.getItem(LIBRARY_VIEW_KEY);
    if (stored === 'list') return 'list';
    if (stored === 'grid') return 'shelf';
    return 'shelf';
  });
  /** 长按呼出的情境菜单目标书（动线四：书务动线） */
  const [menuBook, setMenuBook] = useState<Book | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    variant?: 'danger' | 'default';
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
  });

  useEffect(() => {
    loadBooks();
  }, [loadBooks]);

  useEffect(() => {
    if (location.state?.selectMode) {
      setIsSelectMode(true);
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state, location.pathname, navigate]);

  // 已归入特藏室（子书库）的书籍与外层书架互斥展示：外层不再重复罗列，
  // 仍可在特藏室、检索与首页阅读动线中找到
  const subLibraryBookIds = useMemo(
    () => new Set(subLibraries.flatMap((sl) => sl.bookIds)),
    [subLibraries]
  );

  const displayedBooks = (() => {
    let result = (activeTagId ? getBooksByTag(activeTagId) : books).filter(
      (b) => !subLibraryBookIds.has(b.id)
    );
    if (showFavoritesOnly) {
      result = result.filter((b) => b.isFavorite);
    }
    result = [...result].sort((a, b) => {
      let cmp = 0;
      switch (sortBy) {
        case 'title':
          cmp = a.title.localeCompare(b.title, 'zh');
          break;
        case 'addedAt':
          cmp = new Date(a.addedAt).getTime() - new Date(b.addedAt).getTime();
          break;
        case 'lastReadAt': {
          const aTime = a.lastReadAt ? new Date(a.lastReadAt).getTime() : 0;
          const bTime = b.lastReadAt ? new Date(b.lastReadAt).getTime() : 0;
          cmp = aTime - bTime;
          break;
        }
      }
      return sortOrder === 'asc' ? cmp : -cmp;
    });
    return result;
  })();

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = useCallback(() => {
    const allBookIds = new Set(displayedBooks.map((b) => b.id));
    const allSubLibIds = new Set(subLibraries.map((sl) => sl.id));
    const allSelected =
      selectedIds.size === displayedBooks.length &&
      displayedBooks.length > 0 &&
      selectedSubLibIds.size === subLibraries.length &&
      subLibraries.length > 0;

    if (allSelected) {
      setSelectedIds(new Set());
      setSelectedSubLibIds(new Set());
    } else {
      setSelectedIds(allBookIds);
      setSelectedSubLibIds(allSubLibIds);
    }
  }, [displayedBooks, subLibraries, selectedIds, selectedSubLibIds]);

  const exitSelectMode = () => {
    setIsSelectMode(false);
    setSelectedIds(new Set());
    setSelectedSubLibIds(new Set());
  };

  // 批量管理模式下 Ctrl+A / Cmd+A 全选/取消（桌面键盘路径；焦点在输入框时不抢）
  useEffect(() => {
    if (!isSelectMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'a') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      e.preventDefault();
      selectAll();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSelectMode, selectAll]);

  const openConfirm = (
    title: string,
    message: string,
    onConfirm: () => void,
    variant?: 'danger' | 'default'
  ) => {
    setConfirmDialog({ isOpen: true, title, message, onConfirm, variant });
  };

  const closeConfirm = () => {
    setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
  };

  const handleSingleDelete = (bookId: string, bookTitle: string) => {
    openConfirm(
      t('删除书籍'),
      t('确定要删除《{{bookTitle}}》吗？此操作不可恢复。', { bookTitle: bookTitle }),
      async () => {
        await removeBook(bookId);
        closeConfirm();
      },
      'danger'
    );
  };

  const handleBatchDelete = async () => {
    if (selectedIds.size === 0) return;
    openConfirm(
      t('批量删除'),
      t('确定要删除选中的 {{size}} 本书籍吗？此操作不可恢复。', { size: selectedIds.size }),
      async () => {
        await batchDelete(Array.from(selectedIds));
        setSelectedIds(new Set());
        if (books.length <= selectedIds.size) {
          setIsSelectMode(false);
        }
        closeConfirm();
      },
      'danger'
    );
  };

  const handleBatchMarkAsRead = () => {
    if (selectedIds.size === 0) return;
    batchMarkAsRead(Array.from(selectedIds));
    setSelectedIds(new Set());
  };

  const handleSaveBook = async (
    id: string,
    updates: Partial<Pick<Book, 'title' | 'author' | 'description' | 'status'>>
  ) => {
    await updateBook(id, updates);
    setShowEditDialog(false);
    setEditingBook(null);
  };

  const handleCreateSubLibrary = useCallback(async () => {
    if (!newSubLibName.trim()) return;
    await createSubLibrary(newSubLibName.trim(), Array.from(selectedIds));
    setShowNewSubLibDialog(false);
    setNewSubLibName('');
    exitSelectMode();
  }, [newSubLibName, selectedIds, createSubLibrary]);

  const handleAddToSubLibrary = useCallback(async (subLibraryId: string) => {
    if (selectedIds.size === 0) return;
    await addBooksToSubLibrary(subLibraryId, Array.from(selectedIds));
    setShowAddToSubLibDialog(false);
    exitSelectMode();
  }, [selectedIds, addBooksToSubLibrary]);

  const handleCreateEmptySubLibrary = useCallback(async () => {
    if (!newSubLibName.trim()) return;
    await createSubLibrary(newSubLibName.trim());
    setShowNewSubLibDialog(false);
    setNewSubLibName('');
  }, [newSubLibName, createSubLibrary]);

  const handleRenameSubLibrary = async (id: string, name: string) => {
    await renameSubLibrary(id, name);
  };

  const handleDeleteSubLibrary = (id: string, name: string) => {
    openConfirm(
      t('删除子书库'),
      t('确定要删除子书库「{{name}}」吗？其中的书籍不会被删除。', { name: name }),
      async () => {
        await deleteSubLibrary(id);
        closeConfirm();
      },
      'danger'
    );
  };

  const toggleSubLibSelect = (id: string) => {
    setSelectedSubLibIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatchDeleteSubLibraries = () => {
    if (selectedSubLibIds.size === 0) return;
    const selectedSubLibs = subLibraries.filter((sl) => selectedSubLibIds.has(sl.id));
    const totalBooks = selectedSubLibs.reduce((sum, sl) => sum + sl.bookIds.length, 0);
    const names = selectedSubLibs.map((sl) => `「${sl.name}」`).join('、');

    openConfirm(
      t('移除子书库'),
      t('确定要移除{{names}}共 {{size}} 个子书库及其中的 {{totalBooks}} 本书籍吗？此操作不可恢复。', { names: names, size: selectedSubLibIds.size, totalBooks: totalBooks }),
      async () => {
        await batchDeleteSubLibraries(Array.from(selectedSubLibIds), true);
        setSelectedSubLibIds(new Set());
        if (selectedIds.size === 0 && selectedSubLibIds.size <= 1) {
          setIsSelectMode(false);
        }
        closeConfirm();
      },
      'danger'
    );
  };

  // ── 长按情境菜单（动线四）：触屏 500ms 长按 / 桌面右键，替代 hover-only 操作 ──
  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const startLongPress = useCallback(
    (book: Book) => {
      if (isSelectMode) return;
      clearLongPress();
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        suppressClickRef.current = true;
        setMenuBook(book);
      }, LONG_PRESS_MS);
    },
    [isSelectMode, clearLongPress]
  );

  useEffect(() => clearLongPress, [clearLongPress]);

  const setView = (mode: 'grid' | 'list' | 'shelf') => {
    setViewMode(mode);
    try {
      localStorage.setItem(LIBRARY_VIEW_KEY, mode);
    } catch {
      // localStorage 不可用时仅本次会话生效
    }
  };

  const handleBookClick = useCallback((bookId: string) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (isSelectMode) {
      toggleSelect(bookId);
    } else {
      navigate(bookDetailPath(bookId));
    }
  }, [isSelectMode, navigate]);

  const handleBookPointerProps = (book: Book) => ({
    onPointerDown: () => startLongPress(book),
    onPointerMove: clearLongPress,
    onPointerUp: clearLongPress,
    onPointerCancel: clearLongPress,
    onContextMenu: (e: React.MouseEvent) => {
      if (isSelectMode) return;
      e.preventDefault();
      setMenuBook(book);
    },
  });

  if (isLoading) {
    return (
      <div className="flex-grow flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-4">
          <span className="material-symbols-outlined text-primary text-4xl animate-spin">progress_activity</span>
          <p className="font-body text-body-md text-on-surface-variant">{t('加载中...')}</p>
        </div>
      </div>
    );
  }

  if (books.length === 0 && subLibraries.length === 0) {
    return (
      <div className="flex-grow flex flex-col items-center justify-center px-margin-mobile max-w-max-width-content mx-auto w-full min-h-[60vh]">
        <div className="flex flex-col items-center text-center max-w-md w-full">
          <div className="w-64 h-64 mb-8 opacity-80 flex items-center justify-center">
            <span className="material-symbols-outlined text-on-surface-variant" style={{ fontSize: '120px' }}>
              auto_stories
            </span>
          </div>
          <h2 className="font-display text-headline-md text-primary mb-4 tracking-tight">{t('书架还空着')}</h2>
          <p className="font-body text-body-md text-on-surface-variant mb-12">{t('从采编台带回第一本书吧')}</p>
          <div className="flex flex-col w-full gap-4">
            <button
              className="btn-seal w-full py-4 px-6"
              onClick={() => navigate(ROUTES.IMPORT)}
            >{t('去采编')}</button>
            <button
              className="w-full bg-transparent text-primary font-label text-label-md py-4 px-6 rounded-card hover:bg-surface-container transition-colors border border-outline-variant"
              onClick={() => navigate(ROUTES.SEARCH)}
            >{t('去检索台看看')}</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-max-width-content mx-auto px-margin-mobile md:px-0 pt-8 pb-16">
      <div className="flex justify-between items-end mb-6">
        <div className="flex items-baseline gap-3">
          <h2 className="font-display text-headline-md text-primary">{t('我的书架')}</h2>
          {isSelectMode && (
            <span className="font-label text-label-sm text-on-surface-variant">{t('已选')}{selectedIds.size + selectedSubLibIds.size}{t('项')}</span>
          )}
        </div>
        {isSelectMode ? (
          <div className="flex items-center gap-3">
            <button
              className="font-label text-label-md text-primary hover:opacity-80 transition-opacity"
              onClick={selectAll}
            >{t('全选')}</button>
            <button
              className="font-label text-label-md text-on-surface-variant hover:text-primary transition-colors"
              onClick={exitSelectMode}
            >{t('取消')}</button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <span className="font-label text-label-sm text-on-surface-variant">{t('{{length}} 本', { length: displayedBooks.length })}</span>
            <div className="relative">
              <button
                className="btn-ghost text-on-surface-variant px-2.5 py-1.5 flex items-center gap-1"
                onClick={() => setShowSortMenu(!showSortMenu)}
              >
                <span className="material-symbols-outlined text-lg text-seal">sort</span>{t('排序')}</button>
              {showSortMenu && (
                <div className="absolute right-0 top-full mt-2 menu-surface z-50 min-w-[160px] overflow-hidden animate-scale-in">
                  <button
                    className={cn(
                      'w-full text-left px-4 py-2.5 font-label text-label-md hover:bg-surface-container transition-colors flex items-center gap-2',
                      sortBy === 'addedAt' ? 'text-primary' : 'text-on-surface-variant'
                    )}
                    onClick={() => { setSortBy('addedAt'); setShowSortMenu(false); }}
                  >
                    <span className="material-symbols-outlined text-lg">schedule</span>{t('添加时间')}{sortBy === 'addedAt' && <span className="material-symbols-outlined text-sm ml-auto">{sortOrder === 'desc' ? 'arrow_downward' : 'arrow_upward'}</span>}
                  </button>
                  <button
                    className={cn(
                      'w-full text-left px-4 py-2.5 font-label text-label-md hover:bg-surface-container transition-colors flex items-center gap-2',
                      sortBy === 'lastReadAt' ? 'text-primary' : 'text-on-surface-variant'
                    )}
                    onClick={() => { setSortBy('lastReadAt'); setShowSortMenu(false); }}
                  >
                    <span className="material-symbols-outlined text-lg">auto_stories</span>{t('最近阅读')}{sortBy === 'lastReadAt' && <span className="material-symbols-outlined text-sm ml-auto">{sortOrder === 'desc' ? 'arrow_downward' : 'arrow_upward'}</span>}
                  </button>
                  <button
                    className={cn(
                      'w-full text-left px-4 py-2.5 font-label text-label-md hover:bg-surface-container transition-colors flex items-center gap-2',
                      sortBy === 'title' ? 'text-primary' : 'text-on-surface-variant'
                    )}
                    onClick={() => { setSortBy('title'); setShowSortMenu(false); }}
                  >
                    <span className="material-symbols-outlined text-lg">title</span>{t('标题')}{sortBy === 'title' && <span className="material-symbols-outlined text-sm ml-auto">{sortOrder === 'desc' ? 'arrow_downward' : 'arrow_upward'}</span>}
                  </button>
                  <div className="border-t border-outline-variant" />
                  <button
                    className="w-full text-left px-4 py-2.5 font-label text-label-md text-on-surface-variant hover:bg-surface-container transition-colors flex items-center gap-2"
                    onClick={() => { setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc'); setShowSortMenu(false); }}
                  >
                    <span className="material-symbols-outlined text-lg">{sortOrder === 'asc' ? 'arrow_upward' : 'arrow_downward'}</span>
                    {sortOrder === 'asc' ? t('升序') : t('降序')}
                  </button>
                </div>
              )}
            </div>
            <button
              className="btn-ghost text-on-surface-variant px-2.5 py-1.5 flex items-center gap-1"
              onClick={() => navigate(ROUTES.TAGS)}
              aria-label={t('分类目录')}
              title={t('分类目录')}
            >
              <span className="material-symbols-outlined text-lg text-seal">sell</span>{t('分类')}</button>
            <div className="flex items-center border border-outline-variant rounded overflow-hidden">
              <button
                className={`w-8 h-8 flex items-center justify-center transition-colors ${
                  viewMode === 'shelf' ? 'option-active' : 'text-on-surface-variant hover:text-primary'
                }`}
                onClick={() => setView('shelf')}
                aria-label={t('书脊视图')}
                title={t('书脊视图')}
              >
                <span className="material-symbols-outlined text-icon-sm">shelves</span>
              </button>
              <button
                className={`w-8 h-8 flex items-center justify-center transition-colors border-l border-outline-variant ${
                  viewMode === 'grid' ? 'option-active' : 'text-on-surface-variant hover:text-primary'
                }`}
                onClick={() => setView('grid')}
                aria-label={t('网格视图')}
                title={t('网格视图')}
              >
                <span className="material-symbols-outlined text-icon-sm">grid_view</span>
              </button>
              <button
                className={`w-8 h-8 flex items-center justify-center transition-colors border-l border-outline-variant ${
                  viewMode === 'list' ? 'option-active' : 'text-on-surface-variant hover:text-primary'
                }`}
                onClick={() => setView('list')}
                aria-label={t('列表视图')}
                title={t('列表视图')}
              >
                <span className="material-symbols-outlined text-icon-sm">view_agenda</span>
              </button>
            </div>
            <button
              className="btn-ghost text-on-surface-variant px-2.5 py-1.5 flex items-center gap-1"
              onClick={() => setIsSelectMode(true)}
            >
              <span className="material-symbols-outlined text-lg">checklist</span>{t('管理')}</button>
          </div>
        )}
      </div>

      {/* 特藏室：入口位置固定（有库=网格末尾虚线卡；无库=本区常驻虚线卡），不再随状态漂移 */}
      {(subLibraries.length > 0 || !isSelectMode) && (
        <section className="mb-8">
          <h3 className="font-label text-label-sm text-on-surface-variant uppercase tracking-widest mb-4">{t('特藏室')}{subLibraries.length > 0 ? ` · ${subLibraries.length}` : ''}
          </h3>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4 md:gap-6">
            {subLibraries.map((subLib) => {
              const isSubLibSelected = selectedSubLibIds.has(subLib.id);
              return (
              <article
                key={subLib.id}
                className="group cursor-pointer flex flex-col relative"
                onClick={() => {
                  if (isSelectMode) {
                    toggleSubLibSelect(subLib.id);
                  } else {
                    navigate(subLibraryPath(subLib.id));
                  }
                }}
              >
                {isSelectMode && (
                  <div className="absolute top-2 left-2 z-10">
                    <div
                      className={`w-6 h-6 rounded grid place-content-center border transition-colors ${
                        isSubLibSelected ? 'bg-primary border-primary' : 'bg-surface-bright/80 border-outline'
                      }`}
                    >
                      {isSubLibSelected && (
                        <div className="w-3.5 h-3.5" style={{
                          clipPath: 'polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%)',
                          backgroundColor: 'white',
                        }} />
                      )}
                    </div>
                  </div>
                )}
                {!isSelectMode && (
                <div className="absolute top-2 right-2 z-10 opacity-0 group-hover:opacity-100 transition-opacity">
                  <SubLibraryMenu
                    subLibraryId={subLib.id}
                    subLibraryName={subLib.name}
                    onRename={handleRenameSubLibrary}
                    onDelete={(id) => handleDeleteSubLibrary(id, subLib.name)}
                  />
                </div>
                )}
                <div className={`w-full border bg-surface-container aspect-[2/3] overflow-hidden mb-3 relative ${
                  isSelectMode && isSubLibSelected ? 'border-primary' : 'border-outline-variant'
                }`}>
                  {isSelectMode && isSubLibSelected && <div className="absolute inset-0 bg-primary/5 mix-blend-multiply z-0" />}
                  {subLib.bookIds.length > 0 && coverUrls[subLib.bookIds[0]] ? (
                    <BookCoverImage
                      url={coverUrls[subLib.bookIds[0]]}
                      title={subLib.name}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                    />
                  ) : (
                    <div className="w-full h-full bg-surface-variant flex items-center justify-center">
                      <span className="material-symbols-outlined text-on-surface-variant text-5xl">folder</span>
                    </div>
                  )}
                  <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-primary/80 to-transparent p-3">
                    <p className="font-label text-label-sm text-on-primary">{t('{{arg1}} 本', { arg1: subLib.bookIds.length })}</p>
                  </div>
                </div>
                <h4 className="font-body text-body-lg text-primary leading-tight truncate">{subLib.name}</h4>
              </article>
              );
            })}
            {!isSelectMode && (
            <article
              className="group cursor-pointer flex flex-col"
              onClick={() => {
                setNewSubLibName('');
                setShowNewSubLibDialog(true);
              }}
            >
              <div className="w-full border border-dashed border-outline-variant bg-surface-container-low aspect-[2/3] overflow-hidden mb-3 flex flex-col items-center justify-center hover:bg-surface-container transition-colors">
                <div className="w-12 h-12 rounded-card border border-outline-variant flex items-center justify-center mb-3 bg-background group-hover:scale-105 transition-transform">
                  <span className="material-symbols-outlined text-seal">add</span>
                </div>
                <span className="font-label text-label-md text-on-surface-variant group-hover:text-primary transition-colors">{t('新建子书库')}</span>
              </div>
              <div className="font-body text-body-lg text-on-surface-variant leading-tight" aria-hidden="true">&nbsp;</div>
            </article>
            )}
          </div>
        </section>
      )}

      {(tags.length > 0 || books.some((b) => b.isFavorite)) && (
        <section className="mb-6">
          <div className="flex items-center gap-2 overflow-x-auto pb-2 scrollbar-hide">
            <button
              className={cn(
                'chip px-3 py-1.5',
                activeTagId === null && !showFavoritesOnly
                  ? 'chip-active'
                  : ''
              )}
              onClick={() => {
                setActiveTagId(null);
                setShowFavoritesOnly(false);
              }}
            >{t('全部')}</button>
            {books.some((b) => b.isFavorite) && (
              <button
                className={cn(
                  'px-3 py-1.5 rounded-full font-label text-label-sm whitespace-nowrap transition-colors border flex items-center gap-1',
                  showFavoritesOnly
                    ? 'chip-active'
                    : ''
                )}
                onClick={() => {
                  setShowFavoritesOnly(!showFavoritesOnly);
                  if (!showFavoritesOnly) setActiveTagId(null);
                }}
              >
                <span className="material-symbols-outlined text-[14px]" style={showFavoritesOnly ? { fontVariationSettings: "'FILL' 1" } : undefined}>bookmark</span>{t('收藏')}</button>
            )}
            {tags.map((tag) => (
              <button
                key={tag.id}
                className={cn(
                  'chip px-3 py-1.5',
                  activeTagId === tag.id
                    ? 'text-on-primary border-transparent'
                    : ''
                )}
                style={activeTagId === tag.id ? { backgroundColor: tag.color } : undefined}
                onClick={() => {
                  setActiveTagId(activeTagId === tag.id ? null : tag.id);
                  setShowFavoritesOnly(false);
                }}
              >
                {tag.name}
                <span className="ml-1.5 opacity-70">· {tag.bookIds.length}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 木质书架横板（结构性装饰，全页唯一木质元素） */}
      <div className="h-px bg-wood/40 mb-6" aria-hidden="true" />

      {displayedBooks.length > 0 ? (
        viewMode === 'shelf' ? (
          <SpineShelfView
            books={displayedBooks}
            coverUrls={coverUrls}
            readingProgress={readingProgress}
            isSelectMode={isSelectMode}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
            onContinue={(book) => navigate(readerPathForBook(book))}
            onOpenDetail={(book) => navigate(bookDetailPath(book.id))}
            onMenu={setMenuBook}
            bookPointerProps={handleBookPointerProps}
          />
        ) : viewMode === 'list' ? (
          <div className="flex flex-col">
            {displayedBooks.map((book) => {
              const isSelected = selectedIds.has(book.id);
              const progress = readingProgress[book.id];
              const pct = progress ? Math.round(progress.percentage) : 0;
              return (
                <article
                  key={book.id}
                  className={cn(
                    'group relative flex items-center gap-3 px-2 py-2.5 -mx-2 rounded-card cursor-pointer transition-colors',
                    isSelectMode && isSelected ? 'bg-surface-container' : 'hover:bg-surface-container-low'
                  )}
                  onClick={() => handleBookClick(book.id)}
                  {...handleBookPointerProps(book)}
                >
                  {isSelectMode && (
                    <div
                      className={cn(
                        'w-5 h-5 flex-shrink-0 grid place-content-center border rounded',
                        isSelected ? 'bg-primary border-primary' : 'bg-surface-bright/80 border-outline'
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
                  )}
                  <div className="w-10 h-14 flex-shrink-0 rounded-sm overflow-hidden bg-surface-container border border-outline-variant">
                    {coverUrls[book.id] ? (
                      <BookCoverImage url={coverUrls[book.id]} title={book.title} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <span className="material-symbols-outlined text-on-surface-faint text-icon-md">auto_stories</span>
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <h4 className="font-body text-body-md text-primary truncate flex-1">{book.title}</h4>
                      <FormatBadge format={book.format} />
                    </div>
                    <p className="font-label text-label-sm text-on-surface-variant mt-0.5 truncate">
                      {book.author || (book.status === 'completed' ? t('已完结') : t('{{totalChapters}} 话', { totalChapters: book.totalChapters }))}
                    </p>
                    {progress && (
                      <div className="flex items-center gap-2 mt-1">
                        <span className="font-mono text-label-sm text-on-surface-variant flex-shrink-0">{pct}%</span>
                        <span className="flex-1 h-0.5 bg-surface-container-highest overflow-hidden rounded-full">
                          <span
                            className={cn('block h-full rounded-full', pct >= 100 ? 'bg-seal' : 'bg-seal/80')}
                            style={{ width: `${pct}%` }}
                          />
                        </span>
                      </div>
                    )}
                  </div>
                  {book.isFavorite && !isSelectMode && (
                    <span
                      className="material-symbols-outlined text-icon-sm text-primary flex-shrink-0"
                      style={{ fontVariationSettings: "'FILL' 1" }}
                      aria-label={t('已收藏')}
                    >
                      bookmark
                    </span>
                  )}
                  {!isSelectMode && (
                    <button
                      className="w-8 h-8 flex-shrink-0 flex items-center justify-center rounded text-on-surface-variant hover:text-primary hover:bg-surface-container transition-colors"
                      aria-label={t('书务菜单')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenuBook(book);
                      }}
                    >
                      <span className="material-symbols-outlined text-icon-md">more_vert</span>
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4 md:gap-6">
          {displayedBooks.map((book) => {
          const isSelected = selectedIds.has(book.id);
          return (
            <article
              key={book.id}
              className="group cursor-pointer flex flex-col relative"
              onClick={() => handleBookClick(book.id)}
              {...handleBookPointerProps(book)}
            >
              {isSelectMode && (
                <div className="absolute top-2 left-2 z-10">
                  <div
                    className={`w-6 h-6 rounded grid place-content-center border transition-colors ${
                      isSelected ? 'bg-primary border-primary' : 'bg-surface-bright/80 border-outline'
                    }`}
                  >
                    {isSelected && (
                      <div className="w-3.5 h-3.5" style={{
                        clipPath: 'polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%)',
                        backgroundColor: 'white',
                      }} />
                    )}
                  </div>
                </div>
              )}


              <div className={`w-full border bg-surface-container aspect-[2/3] overflow-hidden mb-3 relative ${
                isSelectMode && isSelected ? 'border-primary' : 'border-outline-variant'
              }`}>
                {isSelectMode && isSelected && <div className="absolute inset-0 bg-primary/5 mix-blend-multiply z-0" />}
                {coverUrls[book.id] ? (
                  <BookCoverImage
                    url={coverUrls[book.id]}
                    title={book.title}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                  />
                ) : (
                  <div className="w-full h-full bg-surface-variant flex items-center justify-center">
                    <span className="material-symbols-outlined text-on-surface-variant text-5xl">auto_stories</span>
                  </div>
                )}
                {book.isFavorite && !isSelectMode && (
                  <div className="absolute bottom-2 left-2">
                    <span className="material-symbols-outlined text-primary text-icon-md drop-shadow-sm" style={{ fontVariationSettings: "'FILL' 1" }}>bookmark</span>
                  </div>
                )}
                {/* 书的生命状态（建议书 2.8-1）：在读=书脊进度丝带；读完=归架印点 */}
                {!isSelectMode &&
                  (() => {
                    const progress = readingProgress[book.id];
                    if (!progress) return null;
                    const pct = Math.round(progress.percentage);
                    if (pct >= 100) {
                      return (
                        <span
                          className="absolute top-2 right-2 w-2.5 h-2.5 rounded-full bg-seal"
                          aria-label={t('已归架')}
                          title={t('已归架')}
                        />
                      );
                    }
                    if (pct > 0) {
                      return (
                        <span
                          className="absolute top-0 right-2 w-1.5 bg-seal rounded-b-sm"
                          style={{ height: `${Math.max(10, pct)}%` }}
                          aria-label={t('读到 {{pct}}%', { pct: pct })}
                        />
                      );
                    }
                    return null;
                  })()}
              </div>
              <div className="flex items-center gap-1.5 mb-0.5 min-w-0 w-full">
                <FormatBadge format={book.format} />
                <h4 className={`font-body text-body-lg leading-tight truncate min-w-0 ${
                  isSelectMode && isSelected ? 'text-primary' : 'text-primary'
                }`}>{book.title}</h4>
              </div>
              <p className="font-label text-label-md text-on-surface-variant mt-1">
                {book.author || (book.status === 'completed' ? t('已完结') : t('{{totalChapters}} 话', { totalChapters: book.totalChapters }))}
              </p>
            </article>
          );
        })}
        </div>
        )
      ) : books.length > 0 && (activeTagId !== null || showFavoritesOnly) ? (
        <div className="text-center py-16">
          <span className="material-symbols-outlined text-on-surface-variant text-5xl mb-4 block">filter_alt_off</span>
          <p className="font-body text-body-md text-on-surface-variant mb-6">{t('该筛选下没有书——换个分类或清除筛选')}</p>
          <button
            className="btn-secondary px-6 py-2"
            onClick={() => {
              setActiveTagId(null);
              setShowFavoritesOnly(false);
            }}
          >{t('清除筛选')}</button>
        </div>
      ) : (
        <div className="text-center py-16">
          <span className="material-symbols-outlined text-on-surface-variant text-5xl mb-4 block">auto_stories</span>
          <p className="font-body text-body-md text-on-surface-variant mb-6">
            {books.length > 0 ? t('藏书已全部归入特藏室') : t('主书架暂无书籍')}
          </p>
          <button
            className="btn-secondary px-6 py-2"
            onClick={() => navigate(ROUTES.IMPORT)}
          >{t('去导入')}</button>
        </div>
      )}

      {isSelectMode && (
        <div className="fixed bottom-gutter md:bottom-gutter left-1/2 -translate-x-1/2 w-[calc(100%-48px)] max-w-md bg-surface-container-highest border border-outline-variant rounded-full z-50 flex justify-around items-center p-2 gap-2 lg:mb-0 mb-20">
          {(selectedIds.size > 0 || selectedSubLibIds.size > 0) && (
            <button
              className="flex flex-col items-center justify-center rounded-full px-4 py-2 transition-all group text-on-surface-variant hover:bg-surface-dim"
              onClick={() => {
                if (selectedSubLibIds.size > 0 && selectedIds.size > 0) {
                  // 同时选中了子书库和书籍
                  const selectedSubLibs = subLibraries.filter((sl) => selectedSubLibIds.has(sl.id));
                  const subLibBookCount = selectedSubLibs.reduce((sum, sl) => sum + sl.bookIds.length, 0);
                  openConfirm(
                    t('批量删除'),
                    t('确定要删除选中的 {{size}} 本书籍和 {{arg1}} 个子书库（含其中 {{subLibBookCount}} 本书籍）吗？此操作不可恢复。', { size: selectedIds.size, arg1: selectedSubLibIds.size, subLibBookCount: subLibBookCount }),
                    async () => {
                      await batchDelete(Array.from(selectedIds));
                      await batchDeleteSubLibraries(Array.from(selectedSubLibIds), true);
                      setSelectedIds(new Set());
                      setSelectedSubLibIds(new Set());
                      setIsSelectMode(false);
                      closeConfirm();
                    },
                    'danger'
                  );
                } else if (selectedSubLibIds.size > 0) {
                  handleBatchDeleteSubLibraries();
                } else {
                  handleBatchDelete();
                }
              }}
            >
              <span className="material-symbols-outlined group-hover:text-primary mb-1">delete</span>
              <span className="font-label text-label-sm group-hover:text-primary">
                {selectedSubLibIds.size > 0 && selectedIds.size === 0 ? t('移除') : t('删除')}
              </span>
            </button>
          )}
          {selectedIds.size > 0 && (
            <>
              <button
                className="flex flex-col items-center justify-center rounded-full px-4 py-2 transition-all group border-l border-outline-variant/50 pl-6 text-on-surface-variant hover:bg-surface-dim"
                onClick={handleBatchMarkAsRead}
              >
                <span className="material-symbols-outlined group-hover:text-primary mb-1">done_all</span>
                <span className="font-label text-label-sm group-hover:text-primary">{t('标为已读')}</span>
              </button>
              <button
                className="flex flex-col items-center justify-center rounded-full px-4 py-2 transition-all group border-l border-outline-variant/50 pl-6 text-on-surface-variant hover:bg-surface-dim"
                onClick={() => setShowAddToSubLibDialog(true)}
              >
                <span className="material-symbols-outlined group-hover:text-primary mb-1">create_new_folder</span>
                <span className="font-label text-label-sm group-hover:text-primary">{t('归入')}</span>
              </button>
            </>
          )}
          {selectedIds.size === 0 && selectedSubLibIds.size === 0 && (
            <p className="font-label text-label-md text-on-surface-variant/60 py-2">{t('点击选择书籍或子书库')}</p>
          )}
        </div>
      )}

      {showNewSubLibDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-on-background/40">
          <div className="bg-surface-bright border border-outline-variant rounded-lg p-6 mx-margin-mobile max-w-md w-full">
            <h3 className="font-display text-headline-md text-primary mb-4">{t('新建子书库')}</h3>
            <input
              type="text"
              value={newSubLibName}
              onChange={(e) => setNewSubLibName(e.target.value)}
              placeholder={t('输入子书库名称')}
              className="input-field mb-4"
              autoFocus
            />
            <div className="flex gap-3 justify-end">
              <button
                className="btn-secondary px-6 py-2"
                onClick={() => setShowNewSubLibDialog(false)}
              >{t('取消')}</button>
              <button
                className="btn-primary px-6 py-2"
                onClick={isSelectMode && selectedIds.size > 0 ? handleCreateSubLibrary : handleCreateEmptySubLibrary}
                disabled={!newSubLibName.trim()}
              >
                {isSelectMode && selectedIds.size > 0 ? t('创建并加入 {{size}} 本', { size: selectedIds.size }) : t('创建')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddToSubLibDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-on-background/40">
          <div className="bg-surface-bright border border-outline-variant rounded-lg p-6 mx-margin-mobile max-w-md w-full">
            <h3 className="font-display text-headline-md text-primary mb-4">{t('归入子书库')}</h3>
            {subLibraries.length > 0 ? (
              <div className="flex flex-col gap-2 max-h-60 overflow-y-auto mb-4">
                {subLibraries.map((subLib) => (
                  <button
                    key={subLib.id}
                    className="card-link w-full p-3 flex items-center gap-3"
                    onClick={() => handleAddToSubLibrary(subLib.id)}
                  >
                    <span className="material-symbols-outlined text-on-surface-variant">folder</span>
                    <div className="flex-1">
                      <p className="font-label text-label-md text-primary">{subLib.name}</p>
                      <p className="font-label text-label-sm text-on-surface-variant">{t('{{arg1}} 本', { arg1: subLib.bookIds.length })}</p>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <p className="font-body text-body-md text-on-surface-variant mb-4">{t('暂无子书库，请先创建')}</p>
            )}
            <div className="flex gap-3 justify-end">
              <button
                className="btn-secondary px-6 py-2"
                onClick={() => setShowAddToSubLibDialog(false)}
              >{t('取消')}</button>
              <button
                className="text-primary font-label text-label-md px-6 py-2 hover:bg-surface-variant transition-colors flex items-center gap-1"
                onClick={() => {
                  setShowAddToSubLibDialog(false);
                  setShowNewSubLibDialog(true);
                  setNewSubLibName('');
                }}
              >
                <span className="material-symbols-outlined text-lg">add</span>{t('新建')}</button>
            </div>
          </div>
        </div>
      )}

      <BookEditDialog
        book={editingBook}
        isOpen={showEditDialog}
        onSave={handleSaveBook}
        onCancel={() => {
          setShowEditDialog(false);
          setEditingBook(null);
        }}
      />

      {/* 书务情境菜单（长按/右键/⋯ 呼出）：触屏可达的关键补齐。
          data-shelf-overlay：书脊墙判定「点空白归架」时把这张抽屉算作选中之内 */}
      {menuBook && (
        <div
          className="fixed inset-0 z-sheet flex items-end justify-center bg-on-background/40 animate-fade-in"
          data-shelf-overlay
          onClick={() => setMenuBook(null)}
        >
          <div
            className="w-full max-w-max-width-content bg-surface-bright rounded-t-card-lg shadow-raised animate-slide-up pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 p-4 border-b border-outline-variant">
              <div className="w-10 h-14 flex-shrink-0 rounded-sm overflow-hidden bg-surface-container border border-outline-variant">
                {coverUrls[menuBook.id] ? (
                  <BookCoverImage url={coverUrls[menuBook.id]} title={menuBook.title} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center">
                    <span className="material-symbols-outlined text-on-surface-faint text-icon-md">auto_stories</span>
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-display text-headline-sm text-primary truncate">{menuBook.title}</p>
                <p className="font-label text-label-sm text-on-surface-variant mt-0.5 truncate">
                  {menuBook.author || (menuBook.status === 'completed' ? t('已完结') : t('{{totalChapters}} 话', { totalChapters: menuBook.totalChapters }))}
                </p>
              </div>
            </div>
            <div className="p-2">
              <button
                className="w-full flex items-center gap-3 px-4 py-3 rounded-card font-label text-label-md text-on-surface hover:bg-surface-container transition-colors"
                onClick={() => {
                  const target = menuBook;
                  setMenuBook(null);
                  navigate(readerPathForBook(target));
                }}
              >
                <span className="material-symbols-outlined text-icon-md">auto_stories</span>{t('继续阅读')}</button>
              <button
                className="w-full flex items-center gap-3 px-4 py-3 rounded-card font-label text-label-md text-on-surface hover:bg-surface-container transition-colors"
                onClick={() => {
                  const target = menuBook;
                  setMenuBook(null);
                  navigate(bookDetailPath(target.id));
                }}
              >
                <span className="material-symbols-outlined text-icon-md">info</span>{t('书籍档案')}</button>
              <button
                className="w-full flex items-center gap-3 px-4 py-3 rounded-card font-label text-label-md text-on-surface hover:bg-surface-container transition-colors"
                onClick={() => {
                  const target = menuBook;
                  setMenuBook(null);
                  setEditingBook(target);
                  setShowEditDialog(true);
                }}
              >
                <span className="material-symbols-outlined text-icon-md">edit</span>{t('编辑档案')}</button>
              <button
                className="w-full flex items-center gap-3 px-4 py-3 rounded-card font-label text-label-md text-on-surface hover:bg-surface-container transition-colors"
                onClick={async () => {
                  const target = menuBook;
                  setMenuBook(null);
                  await toggleFavorite(target.id);
                }}
              >
                <span
                  className="material-symbols-outlined text-icon-md"
                  style={menuBook.isFavorite ? { fontVariationSettings: "'FILL' 1" } : undefined}
                >
                  {menuBook.isFavorite ? 'bookmark' : 'bookmark_border'}
                </span>
                {menuBook.isFavorite ? t('取消收藏') : t('收藏')}
              </button>
              <button
                className="w-full flex items-center gap-3 px-4 py-3 rounded-card font-label text-label-md text-on-surface hover:bg-surface-container transition-colors"
                onClick={() => {
                  const target = menuBook;
                  setMenuBook(null);
                  setSelectedIds(new Set([target.id]));
                  setShowAddToSubLibDialog(true);
                }}
              >
                <span className="material-symbols-outlined text-icon-md">create_new_folder</span>{t('移入特藏室')}</button>
              <button
                className="w-full flex items-center gap-3 px-4 py-3 rounded-card font-label text-label-md text-on-surface hover:bg-surface-container transition-colors"
                onClick={() => {
                  setMenuBook(null);
                  setIsSelectMode(true);
                }}
              >
                <span className="material-symbols-outlined text-icon-md">checklist</span>{t('选择多本')}</button>
              <div className="h-px bg-outline-variant my-1 mx-2" aria-hidden="true" />
              <button
                className="w-full flex items-center gap-3 px-4 py-3 rounded-card font-label text-label-md text-seal hover:bg-seal-soft transition-colors"
                onClick={() => {
                  const target = menuBook;
                  setMenuBook(null);
                  handleSingleDelete(target.id, target.title);
                }}
              >
                <span className="material-symbols-outlined text-icon-md">delete</span>{t('移出馆藏')}</button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        title={confirmDialog.title}
        message={confirmDialog.message}
        onConfirm={confirmDialog.onConfirm}
        onCancel={closeConfirm}
        variant={confirmDialog.variant}
        confirmLabel={t('确认')}
        cancelLabel={t('取消')}
      />
    </div>
  );
};

export default LibraryPage;
