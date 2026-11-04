import React, { useState } from 'react';

import { ToggleSwitch } from '@/components/atoms/ToggleSwitch';
import { STORAGE_KEYS } from '@/constants/storage';
import { TEXT_READER_FONT_OPTIONS } from '@/constants/textReaderFonts';
import { t } from '@/i18n';
import { isNativeTtsAvailable } from '@/services/tts/nativeTtsEngine';
import { PROGRESS_INDETERMINATE } from '@/services/tts/piperEngine';
import { SUPERTONIC_PROGRESS_INITIALIZING, SUPERTONIC_VOICE_IDS } from '@/services/tts/supertonicEngine';
import type { PaperType, TextFontFamily, TextAlign, TextLayoutMode, TextReadingMode, TtsEngineOption } from '@/types';
import { cn } from '@/utils/cn';
import { getAllPaperTypes } from '@/utils/paperTexture';

/** 设置面板三 tab（建议书 6.9 动线五）：排版（高频）/ 外观 / 更多 */
type SettingsTab = 'typography' | 'appearance' | 'more';

const SETTINGS_TABS: { key: SettingsTab; label: string; icon: string }[] = [
  { key: 'typography', label: t('排版'), icon: 'format_size' },
  { key: 'appearance', label: t('外观'), icon: 'palette' },
  { key: 'more', label: t('更多'), icon: 'tune' },
];

export interface TextReaderBottomBarProps {
  fontSize: number;
  lineHeight: number;
  paperModeEnabled: boolean;
  paperType: PaperType;
  brightness: number;
  colorTemperature: number;
  textureIntensity: number;
  textFontFamily: TextFontFamily;
  textAlign: TextAlign;
  firstLineIndent: boolean;
  tapZoneEnabled: boolean;
  autoAdvanceTextChapter: boolean;
  autoScrollSpeed: number;
  textReadingMode: TextReadingMode;
  onFontSizeChange: (size: number) => void;
  onLineHeightChange: (lineHeight: number) => void;
  onPaperModeToggle: () => void;
  onPaperTypeChange: (type: PaperType) => void;
  onBrightnessChange: (value: number) => void;
  onColorTemperatureChange: (value: number) => void;
  onTextureIntensityChange: (value: number) => void;
  onTextFontFamilyChange: (family: TextFontFamily) => void;
  onTextAlignChange: (align: TextAlign) => void;
  onFirstLineIndentToggle: () => void;
  verticalWriting: boolean;
  onVerticalWritingToggle: () => void;
  onTapZoneEnabledToggle: () => void;
  onAutoAdvanceTextChapterToggle: () => void;
  onAutoScrollSpeedChange: (speed: number) => void;
  onTextReadingModeChange: (mode: TextReadingMode) => void;
  /** 正文版式（EPUB/MOBI 可切原版式保真渲染） */
  canSwitchLayout: boolean;
  textLayoutMode: TextLayoutMode;
  onTextLayoutModeChange: (mode: TextLayoutMode) => void;
  ttsEngine: TtsEngineOption;
  ttsServerUrl: string;
  ttsServerModel: string;
  ttsServerVoice: string;
  /** Supertonic 音色（F1-F5/M1-M5，试验档） */
  ttsSupertonicVoice: string;
  onSupertonicVoiceChange: (voice: string) => void;
  /** Supertonic 模型下载/初始化状态（null = 空闲；percent -2 = 初始化中） */
  supertonicDownload?: { percent: number; done: number; total: number } | null;
  /** 对话语调区分（引号内对话略高音调） */
  ttsDialogueProsody: boolean;
  onTtsDialogueProsodyToggle: () => void;
  /** 神经网络音色包下载进度（null = 没有下载在进行） */
  neuralDownloadPercent?: number | null;
  onTtsEngineChange: (engine: TtsEngineOption) => void;
  onTtsServerFieldChange: (field: 'url' | 'model' | 'voice', value: string) => void;
  onClose: () => void;
}

// 字号 / 行距预设值（数值即业务含义，故豁免魔数检查）
// eslint-disable-next-line no-magic-numbers
const FONT_SIZES = [14, 16, 18, 20, 22, 24, 28];
// eslint-disable-next-line no-magic-numbers
const LINE_HEIGHTS = [1.4, 1.6, 1.8, 2.0, 2.2];

const LINE_HEIGHT_MATCH_EPSILON = 0.05;
const COLOR_TEMP_WARM_THRESHOLD = 50;

const READING_MODES: { mode: TextReadingMode; label: string; icon: string }[] = [
  { mode: 'scroll', label: t('上下滚动'), icon: 'swap_vert' },
  { mode: 'paginate', label: t('左右翻页'), icon: 'chevron_left' },
  { mode: 'columns', label: t('双栏阅读'), icon: 'view_week' },
  { mode: 'book', label: t('模拟翻书'), icon: 'menu_book' },
];

/** App 内（安卓 WebView）无 Web Speech：native 选项仅 App 内出现，system 在 App 内必然无声 */
const IS_NATIVE_PLATFORM = isNativeTtsAvailable();

interface TtsEngineOptionView {
  option: TtsEngineOption;
  label: string;
  icon: string;
  /** 当前平台不可用：置灰禁选 */
  unavailable?: boolean;
}

// 命名口径：App 内「系统语音」= Android 系统 TTS 引擎（native）；浏览器 Web Speech 叫「浏览器语音」
const TTS_ENGINE_OPTIONS: TtsEngineOptionView[] = [
  { option: 'auto', label: t('跟随系统'), icon: 'auto_awesome' },
  ...(IS_NATIVE_PLATFORM ? [{ option: 'native' as const, label: t('系统语音'), icon: 'volume_up' }] : []),
  { option: 'system', label: t('浏览器语音'), icon: 'record_voice_over', unavailable: IS_NATIVE_PLATFORM },
  { option: 'neural', label: t('神经网络'), icon: 'graphic_eq' },
  { option: 'supertonic', label: t('Supertonic 语音'), icon: 'neurology' },
  { option: 'server', label: t('自定义服务'), icon: 'dns' },
];

const TTS_INPUT_CLASS =
  'input-field h-10';

const AUTO_ADVANCE_TEXT_CHAPTER_LABELS = {
  title: t('章末自动衔接'),
  enabled: t('无缝续读：读完自动衔接下一章'),
  disabled: t('章末显示继续提示'),
  enableAria: t('开启章末自动衔接下一章'),
  disableAria: t('关闭章末自动衔接下一章'),
} as const;

export const TextReaderBottomBar: React.FC<TextReaderBottomBarProps> = ({
  fontSize,
  lineHeight,
  paperModeEnabled,
  paperType,
  brightness,
  colorTemperature,
  textureIntensity,
  textFontFamily,
  textAlign,
  firstLineIndent,
  tapZoneEnabled,
  autoAdvanceTextChapter,
  autoScrollSpeed,
  textReadingMode,
  onFontSizeChange,
  onLineHeightChange,
  onPaperModeToggle,
  onPaperTypeChange,
  onBrightnessChange,
  onColorTemperatureChange,
  onTextureIntensityChange,
  onTextFontFamilyChange,
  onTextAlignChange,
  onFirstLineIndentToggle,
  verticalWriting,
  onVerticalWritingToggle,
  onTapZoneEnabledToggle,
  onAutoAdvanceTextChapterToggle,
  onAutoScrollSpeedChange,
  onTextReadingModeChange,
  canSwitchLayout,
  textLayoutMode,
  onTextLayoutModeChange,
  ttsEngine,
  ttsServerUrl,
  ttsServerModel,
  ttsServerVoice,
  ttsSupertonicVoice,
  onSupertonicVoiceChange,
  supertonicDownload = null,
  ttsDialogueProsody,
  onTtsDialogueProsodyToggle,
  neuralDownloadPercent = null,
  onTtsEngineChange,
  onTtsServerFieldChange,
  onClose,
}) => {
  const paperTypes = getAllPaperTypes();
  // 旧档位「系统语音」在 App 内实际按 auto 链（系统 TTS 引擎）运行，高亮随之归位
  const selectedEngine: TtsEngineOption = ttsEngine === 'system' && IS_NATIVE_PLATFORM ? 'auto' : ttsEngine;
  // 状态说明写「原因 + 出路」：当前选择在本机的实际走向与失败兜底
  const engineHint = (() => {
    switch (selectedEngine) {
      case 'system':
        return t('浏览器/操作系统内置语音；无响应时自动改用神经网络离线语音');
      case 'native':
        return t('使用 Android 系统语音引擎；可在系统设置安装更高质量的中文音色，引擎缺失时自动改用神经网络');
      case 'neural':
        return ''; // 下载状态由下方进度提示单独接管
      case 'server':
        return t('兼容 OpenAI /v1/audio/speech 接口的自部署 TTS 服务');
      case 'auto':
      default:
        return t('优先使用{{arg1}}；不可用时自动改用神经网络离线语音', { arg1: IS_NATIVE_PLATFORM ? t('系统语音') : t('浏览器语音') });
    }
  })();
  // 记忆上次停留 tab：高频项（阅读模式/发音引擎在「更多」）不必每次重新走三层
  const [activeTab, setActiveTabState] = useState<SettingsTab>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.READER_SETTINGS_TAB);
      return saved && SETTINGS_TABS.some(({ key }) => key === saved) ? (saved as SettingsTab) : 'typography';
    } catch {
      return 'typography';
    }
  });
  const setActiveTab = (tab: SettingsTab) => {
    setActiveTabState(tab);
    try {
      localStorage.setItem(STORAGE_KEYS.READER_SETTINGS_TAB, tab);
    } catch {
      // 隐私模式等存储不可用：仅失去记忆，功能不受影响
    }
  };

  // ── 排版 tab：字号 / 行距 / 字体 / 对齐 / 首行缩进 / 竖排 ──
  const typographyPanel = (
    <>
          {/* 字号控制 */}
          <div className="py-3 px-4 bg-surface-container-lowest rounded-card-lg border border-outline-variant mb-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-on-surface-variant text-icon-md">format_size</span>
                <p className="font-label text-label-md text-on-surface">{t('字号')}</p>
                <span className="font-label text-label-sm text-on-surface-faint">{t('（仅本书正文）')}</span>
              </div>
              <span className="font-mono text-label-sm text-on-surface-variant">{fontSize}px</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                className="btn-icon w-9 h-9 border border-outline-variant disabled:opacity-30"
                onClick={() => {
                  const idx = FONT_SIZES.indexOf(fontSize);
                  if (idx > 0) onFontSizeChange(FONT_SIZES[idx - 1]);
                  else if (fontSize > FONT_SIZES[0]) onFontSizeChange(fontSize - 2);
                }}
                disabled={fontSize <= FONT_SIZES[0]}
              >
                <span className="material-symbols-outlined text-[18px]">remove</span>
              </button>
              <div className="flex-1 flex gap-1.5 justify-center">
                {FONT_SIZES.map((size) => (
                  <button
                    key={size}
                    className={cn(
                      'h-8 px-2 rounded-lg border text-label-sm font-label transition-colors',
                      fontSize === size
                        ? 'option-active'
                        : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:border-primary/50'
                    )}
                    onClick={() => onFontSizeChange(size)}
                  >
                    {size}
                  </button>
                ))}
              </div>
              <button
                className="btn-icon w-9 h-9 border border-outline-variant disabled:opacity-30"
                onClick={() => {
                  const idx = FONT_SIZES.indexOf(fontSize);
                  if (idx >= 0 && idx < FONT_SIZES.length - 1) onFontSizeChange(FONT_SIZES[idx + 1]);
                  else onFontSizeChange(fontSize + 2);
                }}
                disabled={fontSize >= FONT_SIZES[FONT_SIZES.length - 1]}
              >
                <span className="material-symbols-outlined text-[18px]">add</span>
              </button>
            </div>
          </div>

          {/* 行高控制 */}
          <div className="py-3 px-4 bg-surface-container-lowest rounded-card border border-outline-variant mb-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-on-surface-variant text-[18px]">format_line_spacing</span>
                <p className="font-label text-label-md text-on-surface">{t('行距')}</p>
              </div>
              <span className="font-label text-label-sm text-on-surface-variant">{lineHeight.toFixed(1)}</span>
            </div>
            <div className="flex gap-2">
              {LINE_HEIGHTS.map((lh) => (
                <button
                  key={lh}
                  className={cn(
                    'flex-1 h-9 rounded-lg border text-label-sm font-label transition-colors',
                    Math.abs(lineHeight - lh) < LINE_HEIGHT_MATCH_EPSILON
                      ? 'option-active'
                      : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:border-primary/50'
                  )}
                  onClick={() => onLineHeightChange(lh)}
                >
                  {lh.toFixed(1)}
                </button>
              ))}
            </div>
          </div>

          {/* 字体 */}
          <div className="py-3 px-4 bg-surface-container-lowest rounded-card border border-outline-variant mb-4">
            <p className="font-label text-label-md text-on-surface mb-3">{t('字体')}</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {TEXT_READER_FONT_OPTIONS.map(({ family, label, fontFamily }) => (
                <button
                  key={family}
                  className={cn(
                    'h-12 rounded-lg border text-label-sm transition-colors',
                    textFontFamily === family
                      ? 'option-active'
                      : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:border-primary/50'
                  )}
                  style={{ fontFamily }}
                  onClick={() => onTextFontFamilyChange(family)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* 文字对齐 */}
          <div className="py-3 px-4 bg-surface-container-lowest rounded-card border border-outline-variant mb-4">
            <p className="font-label text-label-md text-on-surface mb-3">{t('文字对齐')}</p>
            <div className="flex gap-2">
              <button
                className={cn(
                  'flex-1 h-10 rounded-lg border text-label-sm font-label transition-colors flex items-center justify-center gap-2',
                  textAlign === 'left'
                    ? 'option-active'
                    : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:border-primary/50'
                )}
                onClick={() => onTextAlignChange('left')}
              >
                <span className="material-symbols-outlined text-[18px]">format_align_left</span>{t('左对齐')}</button>
              <button
                className={cn(
                  'flex-1 h-10 rounded-lg border text-label-sm font-label transition-colors flex items-center justify-center gap-2',
                  textAlign === 'justify'
                    ? 'option-active'
                    : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:border-primary/50'
                )}
                onClick={() => onTextAlignChange('justify')}
              >
                <span className="material-symbols-outlined text-[18px]">format_align_justify</span>{t('两端对齐')}</button>
            </div>
          </div>

          {/* 首行缩进 */}
          <div className="flex items-center justify-between py-3 px-4 bg-surface-container-lowest rounded-card border border-outline-variant mb-4">
            <div className="flex items-center gap-3">
              <span className="material-symbols-outlined text-on-surface-variant">format_indent_increase</span>
              <div>
                <p className="font-label text-label-md text-on-surface">{t('首行缩进')}</p>
                <p className="font-body text-body-sm text-on-surface-variant">
                  {firstLineIndent ? t('已开启（2字符）') : t('已关闭')}
                </p>
              </div>
            </div>
            <ToggleSwitch
              checked={firstLineIndent}
              ariaLabel={t('首行缩进')}
              onChange={onFirstLineIndentToggle}
            />
          </div>

          {/* 竖排书写 */}
          <div className="flex items-center justify-between py-3 px-4 bg-surface-container-lowest rounded-card border border-outline-variant mb-4">
            <div className="flex items-center gap-3">
              <span className="material-symbols-outlined text-on-surface-variant">view_agenda</span>
              <div>
                <p className="font-label text-label-md text-on-surface">{t('竖排书写')}</p>
                <p className="font-body text-body-sm text-on-surface-variant">
                  {verticalWriting ? t('已开启（滚动模式）') : t('已关闭')}
                </p>
              </div>
            </div>
            <ToggleSwitch
              checked={verticalWriting}
              ariaLabel={t('竖排书写')}
              onChange={onVerticalWritingToggle}
            />
          </div>

          {/* ── 排版 tab 结束 ── */}
          </>
  );

  // ── 外观 tab：纸张模拟 / 纸张类型 / 纹理强度 / 亮度 / 色温 ──
  const appearancePanel = (
    <>
          {/* 纸张模拟 */}
          <div className="flex items-center justify-between py-3 px-4 bg-surface-container-lowest rounded-card-lg border border-outline-variant mb-4">
            <div className="flex items-center gap-3">
              <span className="material-symbols-outlined text-on-surface-variant">note</span>
              <div>
                <p className="font-label text-label-md text-on-surface">{t('纸张模拟效果')}</p>
                <p className="font-body text-body-sm text-on-surface-variant">
                  {paperModeEnabled ? t('已开启') : t('已关闭')}
                </p>
              </div>
            </div>
            <ToggleSwitch
              checked={paperModeEnabled}
              ariaLabel={t('纸张模拟效果')}
              onChange={onPaperModeToggle}
            />
          </div>

          {/* 纸张类型 */}
          {paperModeEnabled && (
            <div className="py-3 px-4 bg-surface-container-lowest rounded-card border border-outline-variant mb-4">
              <p className="font-label text-label-md text-on-surface mb-3">{t('纸张类型')}</p>
              <div className="flex flex-wrap gap-2">
                {paperTypes.map(({ type, config }) => (
                  <button
                    key={type}
                    className={cn(
                      'flex items-center gap-1.5 px-3 py-2 rounded-lg border whitespace-nowrap transition-colors',
                      paperType === type
                        ? 'option-active'
                        : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:border-primary/50'
                    )}
                    onClick={() => onPaperTypeChange(type)}
                  >
                    <span className="material-symbols-outlined text-icon-sm">{config.icon}</span>
                    <span className="font-label text-label-sm">{config.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 亮度 */}
          <div className="py-3 px-4 bg-surface-container-lowest rounded-card border border-outline-variant mb-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-on-surface-variant text-[18px]">brightness_6</span>
                <p className="font-label text-label-md text-on-surface">{t('亮度')}</p>
              </div>
              <span className="font-label text-label-sm text-on-surface-variant">{brightness}%</span>
            </div>
            <input
              type="range"
              min={20}
              max={100}
              value={brightness}
              onChange={(e) => onBrightnessChange(Number(e.target.value))}
              className="w-full ink-slider cursor-pointer"
            />
          </div>

          {/* 色温 */}
          <div className="py-3 px-4 bg-surface-container-lowest rounded-card border border-outline-variant mb-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-on-surface-variant text-[18px]">thermostat</span>
                <p className="font-label text-label-md text-on-surface">{t('色温')}</p>
              </div>
              <span className="font-label text-label-sm text-on-surface-variant">
                {colorTemperature === 0 ? t('冷光') : colorTemperature <= COLOR_TEMP_WARM_THRESHOLD ? t('暖白') : t('暖光')}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={colorTemperature}
              onChange={(e) => onColorTemperatureChange(Number(e.target.value))}
              className="temperature-ramp w-full ink-slider cursor-pointer"
            />
          </div>


          {/* 纹理强度 */}
          <div className="py-3 px-4 bg-surface-container-lowest rounded-card-lg border border-outline-variant mb-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-on-surface-variant text-icon-md">texture</span>
                <p className="font-label text-label-md text-on-surface">{t('纹理强度')}</p>
              </div>
              <span className="font-mono text-label-sm text-on-surface-variant">{textureIntensity}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={textureIntensity}
              onChange={(e) => onTextureIntensityChange(Number(e.target.value))}
              className="w-full ink-slider cursor-pointer"
            />
          </div>






          {/* ── 外观 tab 结束 ── */}
          </>
  );

  // ── 更多 tab：阅读模式 / 章末连读 / 点击翻页 / 滚动速度 ──
  const morePanel = (
    <>
          <div className="py-3 px-4 bg-surface-container-lowest rounded-card-lg border border-outline-variant mb-4">
            <p className="font-label text-label-md text-on-surface mb-3">{t('阅读模式')}</p>
            <div className="grid grid-cols-4 gap-2">
              {READING_MODES.map(({ mode, label, icon }) => (
                <button
                  key={mode}
                  className={cn(
                    'flex-1 h-12 rounded-lg border text-label-sm font-label transition-colors flex flex-col items-center justify-center gap-1',
                    textReadingMode === mode
                      ? 'option-active'
                      : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:border-primary/50'
                  )}
                  onClick={() => onTextReadingModeChange(mode)}
                >
                  <span className="material-symbols-outlined text-icon-md">{icon}</span>
                  <span className="text-[11px]">{label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* 正文版式：重排版（归一化管线）/ 原版式（foliate-js 保真渲染），仅 EPUB/MOBI 提供 */}
          {canSwitchLayout && (
            <div className="py-3 px-4 bg-surface-container-lowest rounded-card-lg border border-outline-variant mb-4">
              <p className="font-label text-label-md text-on-surface mb-3">{t('正文版式')}</p>
              <div className="grid grid-cols-2 gap-2">
                {([['reflow', t('重排版'), 'subject'], ['original', t('原版式'), 'auto_stories']] as const).map(([mode, label, icon]) => (
                  <button
                    key={mode}
                    className={cn(
                      'flex-1 h-12 rounded-lg border text-label-sm font-label transition-colors flex flex-col items-center justify-center gap-1',
                      textLayoutMode === mode
                        ? 'option-active'
                        : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:border-primary/50'
                    )}
                    onClick={() => onTextLayoutModeChange(mode)}
                  >
                    <span className="material-symbols-outlined text-icon-md">{icon}</span>
                    <span className="text-[11px]">{label}</span>
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-on-surface-faint mt-2">{t('原版式按书的原始排版渲染，划线与听书暂不可用')}</p>
            </div>
          )}

          {/* 章末自动下一章 */}
          <div className="flex items-center justify-between py-3 px-4 bg-surface-container-lowest rounded-card-lg border border-outline-variant mb-4">
            <div className="flex items-center gap-3">
              <span className="material-symbols-outlined text-on-surface-variant">last_page</span>
              <div>
                <p className="font-label text-label-md text-on-surface">{AUTO_ADVANCE_TEXT_CHAPTER_LABELS.title}</p>
                <p className="font-body text-body-sm text-on-surface-variant">
                  {autoAdvanceTextChapter ? AUTO_ADVANCE_TEXT_CHAPTER_LABELS.enabled : AUTO_ADVANCE_TEXT_CHAPTER_LABELS.disabled}
                </p>
              </div>
            </div>
            <ToggleSwitch
              checked={autoAdvanceTextChapter}
              ariaLabel={AUTO_ADVANCE_TEXT_CHAPTER_LABELS.title}
              onChange={onAutoAdvanceTextChapterToggle}
            />
          </div>

          {/* 自动滚动速度 */}
          <div className="py-3 px-4 bg-surface-container-lowest rounded-card-lg border border-outline-variant">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-on-surface-variant text-icon-md">speed</span>
                <p className="font-label text-label-md text-on-surface">{t('自动滚动速度')}</p>
              </div>
              <span className="font-mono text-label-sm text-on-surface-variant">{autoScrollSpeed}</span>
            </div>
            <input
              type="range"
              min={1}
              max={10}
              value={autoScrollSpeed}
              onChange={(e) => onAutoScrollSpeedChange(Number(e.target.value))}
              className="w-full ink-slider cursor-pointer"
            />
          </div>
          {/* 点击区域翻页 */}
          <div className="flex items-center justify-between py-3 px-4 bg-surface-container-lowest rounded-card border border-outline-variant mb-4">
            <div className="flex items-center gap-3">
              <span className="material-symbols-outlined text-on-surface-variant">touch_app</span>
              <div>
                <p className="font-label text-label-md text-on-surface">{t('点击区域翻页')}</p>
                <p className="font-body text-body-sm text-on-surface-variant">
                  {tapZoneEnabled ? t('上下翻页，中间显隐菜单') : t('点击仅显隐菜单')}
                </p>
              </div>
            </div>
            <ToggleSwitch
              checked={tapZoneEnabled}
              ariaLabel={t('点击区域翻页')}
              onChange={onTapZoneEnabledToggle}
            />
          </div>

          {/* 听书发音引擎（按平台如实展示可用性；选项卡随纸型 chip 的选择块配方） */}
          <div className="py-3 px-4 bg-surface-container-lowest rounded-card-lg border border-outline-variant mb-4">
            <p className="font-label text-label-md text-on-surface mb-3">{t('听书发音')}</p>
            <div className="flex flex-wrap gap-2">
              {TTS_ENGINE_OPTIONS.map(({ option, label, icon, unavailable }) => (
                <button
                  key={option}
                  className={cn(
                    'flex items-center gap-1.5 px-3 py-2 rounded-lg border whitespace-nowrap transition-colors',
                    selectedEngine === option
                      ? 'option-active'
                      : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:border-primary/50',
                    unavailable && 'opacity-40 cursor-not-allowed hover:border-outline-variant'
                  )}
                  aria-disabled={unavailable || undefined}
                  onClick={() => {
                    if (!unavailable) onTtsEngineChange(option);
                  }}
                >
                  <span className="material-symbols-outlined text-icon-sm">{icon}</span>
                  <span className="font-label text-label-sm">{label}</span>
                </button>
              ))}
            </div>
            {engineHint && (
              <p className="font-body text-body-sm text-on-surface-variant mt-3">{engineHint}</p>
            )}
            {/* 对话语调区分：本地文本层韵律（引擎 chip 下方即时生效） */}
            <div className="flex items-center justify-between mt-3 pt-3 border-t border-outline-variant/50">
              <div className="flex items-center gap-3">
                <span className="material-symbols-outlined text-on-surface-variant">theater_comedy</span>
                <div>
                  <p className="font-label text-label-md text-on-surface">{t('对话语调区分')}</p>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    {ttsDialogueProsody ? t('对话以略高音调朗读') : t('全部按旁白语调朗读')}
                  </p>
                </div>
              </div>
              <ToggleSwitch
                checked={ttsDialogueProsody}
                ariaLabel={t('对话语调区分')}
                onChange={onTtsDialogueProsodyToggle}
              />
            </div>
            {ttsEngine === 'neural' && (
              <p className="font-body text-body-sm text-on-surface-variant mt-3">
                {neuralDownloadPercent != null
                  ? neuralDownloadPercent === PROGRESS_INDETERMINATE
                    ? t('音色包下载中，完成后自动离线可用。')
                    : t('音色包下载中 {{neuralDownloadPercent}}%，完成后自动离线可用。', { neuralDownloadPercent })
                  : t('离线神经网络中文语音（huayan）。首次使用需下载约 60-80MB 音色包，仅下载一次。')}
              </p>
            )}
            {ttsEngine === 'supertonic' && (
              <>
                {supertonicDownload != null && (
                  <p className="font-body text-body-sm text-on-surface-variant mt-3">
                    {supertonicDownload.percent === SUPERTONIC_PROGRESS_INITIALIZING
                      ? t('模型下载完成，正在初始化（首次约需数分钟，请保持页面打开）')
                      : t('模型下载中 {{done}}/{{total}} 个文件，完成后自动离线可用。', { done: supertonicDownload.done, total: supertonicDownload.total })}
                  </p>
                )}
                {/* 音色组：F 女声 / M 男声，点选即时切换（播放中从当前块生效） */}
                <div className="mt-3 space-y-2">
                  {(['F', 'M'] as const).map((group) => (
                    <div key={group} className="flex items-center gap-2">
                      <span className="font-label text-label-sm text-on-surface-variant w-6">
                        {group === 'F' ? t('女声') : t('男声')}
                      </span>
                      <div className="flex gap-1.5">
                        {SUPERTONIC_VOICE_IDS.filter((v) => v.startsWith(group)).map((voice) => (
                          <button
                            key={voice}
                            className={cn(
                              'px-2.5 py-1.5 rounded-lg border font-label text-label-sm transition-colors',
                              ttsSupertonicVoice === voice
                                ? 'option-active'
                                : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:border-primary/50'
                            )}
                            aria-pressed={ttsSupertonicVoice === voice}
                            onClick={() => onSupertonicVoiceChange(voice)}
                          >
                            {voice}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="font-body text-body-sm text-on-surface-variant mt-2">
                  {t('试验中的高保真神经语音（本地离线推理）。首次使用需下载约 260MB 模型。')}
                </p>
              </>
            )}
            {ttsEngine === 'server' && (
              <div className="mt-3 space-y-2">
                <input
                  type="url"
                  value={ttsServerUrl}
                  placeholder={t('服务地址，如 http://192.168.1.10:9880')}
                  className={TTS_INPUT_CLASS}
                  onChange={(e) => onTtsServerFieldChange('url', e.target.value)}
                />
                <input
                  type="text"
                  value={ttsServerModel}
                  placeholder={t('模型名（可选，默认 tts-1）')}
                  className={TTS_INPUT_CLASS}
                  onChange={(e) => onTtsServerFieldChange('model', e.target.value)}
                />
                <input
                  type="text"
                  value={ttsServerVoice}
                  placeholder={t('音色名（可选，默认 alloy）')}
                  className={TTS_INPUT_CLASS}
                  onChange={(e) => onTtsServerFieldChange('voice', e.target.value)}
                />
              </div>
            )}
          </div>

          {/* ── 更多 tab 结束 ── */}
          </>
  );

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-sheet animate-slide-up"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="bg-surface/95 backdrop-blur-md border-t border-outline-variant/50 px-margin-mobile pb-safe">
        <div className="max-w-max-width-content mx-auto">
          {/* 标题栏 + tab 导航 */}
          <div className="pt-3 flex items-center justify-between">
            <span className="font-label text-label-md text-on-surface-variant">{t('阅读设置')}</span>
            <button
              className="w-8 h-8 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-variant transition-colors"
              onClick={onClose}
              aria-label={t('关闭')}
            >
              <span className="material-symbols-outlined text-icon-md">close</span>
            </button>
          </div>
          <div className="flex gap-1 mt-1 mb-3 border-b border-outline-variant/50" role="tablist" aria-label={t('设置分组')}>
            {SETTINGS_TABS.map(({ key, label, icon }) => (
              <button
                key={key}
                role="tab"
                aria-selected={activeTab === key}
                className={cn(
                  'relative flex-1 h-10 flex items-center justify-center gap-1.5 font-label text-label-md transition-colors',
                  activeTab === key ? 'text-primary' : 'text-on-surface-variant hover:text-primary'
                )}
                onClick={() => setActiveTab(key)}
              >
                <span className="material-symbols-outlined text-icon-md">{icon}</span>
                {label}
                {activeTab === key && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-1/2 -translate-x-1/2 w-10 h-0.5 bg-primary rounded-full"
                  />
                )}
              </button>
            ))}
          </div>

          {/* 当前 tab 内容 */}
          <div
            className="overflow-y-auto scrollbar-hide pb-6"
            style={{
              WebkitOverflowScrolling: 'touch',
              maxHeight: 'calc(100vh - 260px)',
            }}
          >
            {activeTab === 'typography' && typographyPanel}
            {activeTab === 'appearance' && appearancePanel}
            {activeTab === 'more' && morePanel}
          </div>
        </div>
      </div>
    </div>
  );
};

export default TextReaderBottomBar;
