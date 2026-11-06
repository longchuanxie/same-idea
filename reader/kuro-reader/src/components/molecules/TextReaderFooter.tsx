import React, { useRef, useState } from 'react';

import { useClickOutside } from '@/hooks/useClickOutside';
import { t } from '@/i18n';
import { cn } from '@/utils/cn';

/** 播报模式：听书（TTS）或自动滚动 */
export type BroadcastMode = 'tts' | 'autoscroll';

/** 长按弹层弹起阈值（ms）：移动端长按标准时长 */
const LONG_PRESS_MS = 500;

interface TextReaderFooterProps {
  visible: boolean;
  showChapterNav: boolean;
  /** 0-based 当前后章下标 */
  chapterIndex: number;
  chapterTotal: number;
  onPrevChapter: () => void;
  onNextChapter: () => void;
  isAutoScrolling: boolean;
  onStopAutoScroll: () => void;
  ttsSupported: boolean;
  ttsActive: boolean;
  /** 听书暂停态（激活态单击 = 暂停/恢复切换） */
  ttsPaused: boolean;
  /** 上次的播报模式（静止态单击直接续跑；默认听书） */
  lastBroadcastMode: BroadcastMode;
  /** 启动指定播报模式（单击 idle 或长按弹层选择） */
  onStartBroadcast: (mode: BroadcastMode) => void;
  /** 听书激活态单击：暂停 ↔ 恢复 */
  onTtsPauseResume: () => void;
  scrollPercent: number;
  dragPercent: number;
  isDragging: boolean;
  onSliderChange: (value: number) => void;
  onSliderDragStart: () => void;
  onSliderCommit: () => void;
  /** 滑杆右侧的页码/格式标（滚动模式为格式徽记，分页模式为页码） */
  rightLabel: string;
}

/** 文本阅读器底栏：章节导航行 + 进度行。
 *  播报组为「单钮智能记忆」：静止=续跑上次模式（默认听书）、播报中=暂停/恢复、
 *  长按弹「听书 | 自动滚动」选择（替代旧版两枚语义重叠的图标圆钮）。 */
export const TextReaderFooter: React.FC<TextReaderFooterProps> = ({
  visible,
  showChapterNav,
  chapterIndex,
  chapterTotal,
  onPrevChapter,
  onNextChapter,
  isAutoScrolling,
  onStopAutoScroll,
  ttsSupported,
  ttsActive,
  ttsPaused,
  lastBroadcastMode,
  onStartBroadcast,
  onTtsPauseResume,
  scrollPercent,
  dragPercent,
  isDragging,
  onSliderChange,
  onSliderDragStart,
  onSliderCommit,
  rightLabel,
}) => {
  const broadcastActive = isAutoScrolling || ttsActive;
  const [isModeMenuOpen, setIsModeMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 长按已触发标记：松手后的 click 不再当作单击启动 */
  const longPressFiredRef = useRef(false);

  useClickOutside(menuRef, isModeMenuOpen, () => setIsModeMenuOpen(false));

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current != null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  /** 单击行为（三态）：静止=续跑上次模式；听书=暂停/恢复；滚动=停止 */
  const handleBroadcastClick = () => {
    if (longPressFiredRef.current) {
      // 只吞长按松手的那一次 click（标记随消费复位——后续无 pointerdown 前置的
      // click，如键盘/辅助技术触发，不被误吞）
      longPressFiredRef.current = false;
      return;
    }
    if (ttsActive) {
      onTtsPauseResume();
      return;
    }
    if (isAutoScrolling) {
      onStopAutoScroll();
      return;
    }
    // 静止：续跑上次模式；上次是听书但设备不支持语音时落到自动滚动
    const mode = lastBroadcastMode === 'tts' && !ttsSupported ? 'autoscroll' : lastBroadcastMode;
    onStartBroadcast(mode);
  };

  const handlePointerDown = () => {
    longPressFiredRef.current = false;
    clearLongPressTimer();
    longPressTimerRef.current = setTimeout(() => {
      longPressFiredRef.current = true;
      setIsModeMenuOpen(true);
    }, LONG_PRESS_MS);
  };

  const handlePointerUp = () => {
    clearLongPressTimer();
  };

  const handleModeSelect = (mode: BroadcastMode) => {
    setIsModeMenuOpen(false);
    onStartBroadcast(mode);
  };

  const buttonIcon = ttsActive
    ? (ttsPaused ? 'play_arrow' : 'pause')
    : isAutoScrolling
      ? 'pause'
      : 'volume_up';
  const buttonLabel = ttsActive
    ? (ttsPaused ? t('继续播报') : t('暂停播报'))
    : isAutoScrolling
      ? t('停止自动滚动')
      : t('开始听书');

  return (
    <div
      className={cn(
        'w-full pointer-events-auto bg-surface/60 backdrop-blur-md pb-safe pt-4 px-margin-mobile transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]',
        visible ? 'translate-y-0' : 'translate-y-full'
      )}
    >
      <div className="max-w-max-width-content mx-auto">
        {/* 章节导航行：mono 页码（第 N/M 章，点击语义交给章节抽屉） */}
        {showChapterNav && (
          <div className="flex items-center justify-between mb-3">
            <button
              className={cn(
                'flex items-center gap-1 px-3 py-1.5 rounded-full text-label-sm font-label transition-colors',
                chapterIndex > 0
                  ? 'bg-surface-container-high text-on-surface hover:bg-surface-container-highest'
                  : 'bg-surface-container-high/50 text-on-surface-variant/50 cursor-not-allowed'
              )}
              onClick={onPrevChapter}
              disabled={chapterIndex === 0}
              data-ui-control
            >
              <span className="material-symbols-outlined text-icon-sm">chevron_left</span>{t('上一章')}</button>
            <span className="font-mono text-label-sm text-on-surface-variant tabular-nums">
              {chapterIndex + 1}/{chapterTotal}
            </span>
            <button
              className={cn(
                'flex items-center gap-1 px-3 py-1.5 rounded-full text-label-sm font-label transition-colors',
                chapterIndex < chapterTotal - 1
                  ? 'bg-surface-container-high text-on-surface hover:bg-surface-container-highest'
                  : 'bg-surface-container-high/50 text-on-surface-variant/50 cursor-not-allowed'
              )}
              onClick={onNextChapter}
              disabled={chapterIndex === chapterTotal - 1}
              data-ui-control
            >{t('下一章')}<span className="material-symbols-outlined text-icon-sm">chevron_right</span>
            </button>
          </div>
        )}
        {/* 进度行：播报单钮（智能记忆）+ mono 百分比 + 滑杆 + 页码 */}
        <div className="flex items-center gap-3">
          <div className="relative" ref={menuRef}>
            <div
              className={cn(
                'flex items-center rounded-full p-1 border transition-colors',
                broadcastActive
                  ? 'bg-primary/10 border-primary/40'
                  : 'bg-surface-container-high border-transparent'
                )}
              >
              <button
                className={cn(
                  'w-9 h-9 rounded-full flex items-center justify-center transition-colors select-none',
                  broadcastActive
                    ? 'option-active'
                    : 'text-on-surface-variant hover:bg-surface-container-highest'
                )}
                onClick={handleBroadcastClick}
                onPointerDown={handlePointerDown}
                onPointerUp={handlePointerUp}
                onPointerLeave={handlePointerUp}
                onContextMenu={(e) => { e.preventDefault(); }}
                data-ui-control
                aria-label={buttonLabel}
                aria-pressed={broadcastActive}
                title={t('播报')}
              >
                <span className="material-symbols-outlined text-icon-md">{buttonIcon}</span>
              </button>
            </div>
            {isModeMenuOpen && (
              <div className="absolute left-0 bottom-full mb-2 w-44 menu-surface py-1 z-50 animate-fade-in" role="menu" aria-label={t('选择播报方式')}>
                <button
                  className="w-full flex items-center gap-3 px-4 py-3 hover:bg-surface-variant transition-colors text-on-surface-variant hover:text-primary"
                  onClick={(e) => { e.stopPropagation(); handleModeSelect('tts'); }}
                  disabled={!ttsSupported}
                  role="menuitem"
                >
                  <span className="material-symbols-outlined text-icon-md" aria-hidden="true">volume_up</span>
                  <span className="font-label text-label-md">{t('听书')}</span>
                </button>
                <div className="border-t border-outline-variant my-1" />
                <button
                  className="w-full flex items-center gap-3 px-4 py-3 hover:bg-surface-variant transition-colors text-on-surface-variant hover:text-primary"
                  onClick={(e) => { e.stopPropagation(); handleModeSelect('autoscroll'); }}
                  role="menuitem"
                >
                  <span className="material-symbols-outlined text-icon-md" aria-hidden="true">keyboard_double_arrow_down</span>
                  <span className="font-label text-label-md">{t('自动滚动')}</span>
                </button>
              </div>
            )}
          </div>
          <span className="font-mono text-label-sm text-on-surface-variant tabular-nums w-10 text-right">
            {isDragging ? dragPercent : scrollPercent}%
          </span>
          <div className="flex-1 relative h-8 flex items-center group">
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={isDragging ? dragPercent : scrollPercent}
              onChange={(e) => onSliderChange(Number(e.target.value))}
              onPointerDown={onSliderDragStart}
              onPointerUp={onSliderCommit}
              className="progress-slider w-full"
              data-ui-control
            />
          </div>
          <span className="font-mono text-label-sm text-on-surface-variant">{rightLabel}</span>
        </div>
      </div>
    </div>
  );
};
