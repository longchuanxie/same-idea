import React from 'react';

import { t } from '@/i18n';

interface SpeechBadgeProps {
  rate: number;
  paused: boolean;
  /** 当前引擎显示名(如 系统语音/浏览器语音/神经网络/自定义服务) */
  engineLabel?: string;
  /** 正在合成音频(神经网络/服务端引擎合成耗时可见) */
  synthesizing?: boolean;
  /** 引擎下载/初始化进度（-2 = 不确定态、0-99 = 百分比、null = 无）：替代盲转圈 */
  downloadPercent?: number | null;
  onCycleRate: () => void;
  onPauseResume: () => void;
  onStop: () => void;
}

/** 听书进行中的悬浮控制条：引擎/倍速 / 暂停恢复 / 停止 */
export const SpeechBadge: React.FC<SpeechBadgeProps> = ({
  rate,
  paused,
  engineLabel,
  synthesizing = false,
  downloadPercent = null,
  onCycleRate,
  onPauseResume,
  onStop,
}) => (
  <div className="fixed bottom-36 right-4 z-40">
    <div className="bg-primary/80 backdrop-blur-sm rounded-full px-2 py-1 flex items-center gap-1 shadow-paper-up">
      <span className="font-label text-label-sm text-on-primary pl-1.5">{t('听书 {{rate}}', { rate: rate })}x{engineLabel ? ` · ${engineLabel}` : ''}
      </span>
      {synthesizing && (
        <span className="material-symbols-outlined text-icon-sm text-on-primary animate-spin" aria-label={t('合成中')}>
          progress_activity
        </span>
      )}
      {downloadPercent != null && (
        <span
          className="font-label text-label-sm text-on-primary/90 tabular-nums flex items-center gap-0.5"
          aria-label={downloadPercent >= 0 ? t('下载中 {{downloadPercent}}%', { downloadPercent: downloadPercent }) : t('下载中')}
        >
          {downloadPercent < 0 ? (
            <span className="material-symbols-outlined text-icon-sm animate-spin">progress_activity</span>
          ) : (
            `${downloadPercent}%`
          )}
        </span>
      )}
      <button
        className="w-11 h-11 rounded-full flex items-center justify-center text-on-primary hover:bg-on-primary/20 transition-colors"
        onClick={onCycleRate}
        aria-label={t('切换倍速')}
        data-ui-control
      >
        <span className="material-symbols-outlined text-icon-sm">speed</span>
      </button>
      <button
        className="w-11 h-11 rounded-full flex items-center justify-center text-on-primary hover:bg-on-primary/20 transition-colors"
        onClick={onPauseResume}
        aria-label={paused ? t('继续播报') : t('暂停播报')}
        data-ui-control
      >
        <span className="material-symbols-outlined text-[18px]">{paused ? 'play_arrow' : 'pause'}</span>
      </button>
      <button
        className="w-11 h-11 rounded-full flex items-center justify-center text-on-primary hover:bg-on-primary/20 transition-colors"
        onClick={onStop}
        aria-label={t('停止听书')}
        data-ui-control
      >
        <span className="material-symbols-outlined text-[18px]">close</span>
      </button>
    </div>
  </div>
);
