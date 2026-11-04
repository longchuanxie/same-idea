import React, { useCallback, useEffect, useState, useRef } from 'react';

import { useSearchParams } from 'react-router-dom';

import { Collapsible } from '@/components/atoms/Collapsible';
import { DropdownSelect } from '@/components/atoms/DropdownSelect';
import { PasteButton } from '@/components/atoms/PasteButton';
import { ToggleSwitch } from '@/components/atoms/ToggleSwitch';
import { ConfirmDialog } from '@/components/molecules/ConfirmDialog';
import { GestureLock } from '@/components/organisms/GestureLock';
import { COPY } from '@/constants/copy';
import { AI_CONTENT_REPORT_URL, PRIVACY_POLICY_URL } from '@/constants/externalLinks';
import { STORAGE_KEYS } from '@/constants/storage';
import {
  LANGUAGE_LABELS,
  SUPPORTED_LANGUAGES,
  getAppLanguage,
  setAppLanguage,
  type AppLanguage,
} from '@/i18n';
import { t } from '@/i18n';
import { listModels, normalizeAiBaseUrl } from '@/services/ai/aiClient';
import {
  CUSTOM_PROVIDER_ID,
  KNOWLEDGE_AI_PROVIDERS,
  findKnowledgeAiProvider,
  matchProviderByBaseUrl,
} from '@/services/ai/providers';
import { SYNC_VERSION, applyMergedPayloadToLocal, runCloudSync, type SyncCredentials, type SyncPayload } from '@/services/cloudSync';
import { annotationRepo } from '@/services/storage/annotationRepo';
import { bookmarkRepo } from '@/services/storage/bookmarkRepo';
import { knowledgeRepo } from '@/services/storage/knowledgeRepo';
import { progressRepo } from '@/services/storage/progressRepo';
import { reviewCardRepo } from '@/services/storage/reviewCardRepo';
import { tombstoneRepo } from '@/services/storage/tombstoneRepo';
import { vocabRepo } from '@/services/storage/vocabRepo';
import { exportUsageSignalsJson } from '@/services/telemetry/usageSignals';
import { useAppStore } from '@/stores/useAppStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { useStatsStore } from '@/stores/useStatsStore';
import type { Annotation, Bookmark, KnowledgeArtifact, PaperType, ReadingProgress, ReviewCard, UserSettings, VocabEntry } from '@/types';
import { stripSensitiveSettings } from '@/utils/backupSettings';
import { isNativePlatform } from '@/utils/capacitor';
import {
  PAPER_INK_COLOR,
  computePaperOpacity,
  getAllPaperTypes,
  getPaperBaseOpacity,
  getPaperConfig,
} from '@/utils/paperTexture';
import { toast } from '@/utils/toast';

/** AI 未配置深链：滚动等待与高亮驻留时长 */
const AI_FOCUS_SCROLL_DELAY_MS = 150;
const AI_FOCUS_HIGHLIGHT_MS = 2500;

/** 备份格式版本：v2 起包括书签与批注；v3 起包括阅读时长簿；v4 起包括知识库产物；v5 起包括生词本与复习卡。导入时兼容 v1-v4 */
const BACKUP_VERSION = 5;
// eslint-disable-next-line no-magic-numbers -- 历史备份版本号枚举，无业务阈值语义
const LEGACY_BACKUP_VERSIONS = [1, 2, 3, 4];

/** 待确认恢复的备份内容（经版本校验后暂存，用户确认覆盖后才写入） */
interface PendingBackup {
  settings?: Partial<UserSettings>;
  readingProgress?: Record<string, ReadingProgress>;
  bookmarks?: Bookmark[];
  annotations?: Annotation[];
  stats?: { readingSessions: { date: string; minutes: number; bookId: string }[]; dailyGoalMinutes: number };
  /** v4 起：知识库产物 */
  knowledgeArtifacts?: KnowledgeArtifact[];
  /** v5 起：生词本与复习卡（排期是劳动成果） */
  vocabEntries?: VocabEntry[];
  reviewCards?: ReviewCard[];
}

const TEXTURE_INTENSITY_WEAK_MAX = 33;
const TEXTURE_INTENSITY_MEDIUM_MAX = 66;
/** 输完地址/密钥后自动测试连接的防抖间隔 */
const AI_AUTO_TEST_DELAY_MS = 800;
/** 阅读时长簿序列化体积护栏（字节）：超出降级为按日聚合（牺牲按书维度保住载荷体积） */
const STATS_SESSIONS_PAYLOAD_LIMIT_KB = 200;
const STATS_SESSIONS_PAYLOAD_LIMIT_BYTES = STATS_SESSIONS_PAYLOAD_LIMIT_KB * 1024;
type SessionEntry = { date: string; minutes: number; bookId: string };

/** 时长簿体积护栏：明细超阈值时按 (date,bookId) 聚合（通常已聚合；防御极端记录碎片） */
function compactSessions(sessions: SessionEntry[]): SessionEntry[] {
  if (JSON.stringify(sessions).length <= STATS_SESSIONS_PAYLOAD_LIMIT_BYTES) {
    return sessions;
  }
  const byKey = new Map<string, number>();
  for (const s of sessions) {
    const key = `${s.date}|${s.bookId}`;
    byKey.set(key, (byKey.get(key) ?? 0) + s.minutes);
  }
  return [...byKey.entries()].map(([key, minutes]) => {
    const [date, bookId] = key.split('|');
    return { date, bookId, minutes };
  });
}
// 锁定超时预设（分钟，数值即业务含义）
// eslint-disable-next-line no-magic-numbers
const LOCK_TIMEOUT_MINUTES = [1, 3, 5, 15, 30] as const;
const LOCK_TIMEOUT_OPTIONS = LOCK_TIMEOUT_MINUTES.map((minutes) => ({
  value: minutes * 60 * 1000,
  label: t('{{minutes}} 分钟', { minutes: minutes }),
}));

const MAX_ATTEMPTS_OPTIONS = [
  { value: 3, label: t('3 次') },
  { value: 5, label: t('5 次') },
  { value: 10, label: t('10 次') },
];

const SECURITY_QUESTIONS = [
  t('你第一只宠物的名字是什么？'),
  t('你出生的城市是哪里？'),
  t('你母亲的姓名是？'),
  t('你最喜欢的书是什么？'),
  t('你小学的名字是？'),
  t('你最好的朋友叫什么？'),
  t('你最喜欢的电影是什么？'),
  t('你第一个老师的名字是？'),
];

export const SettingsPage: React.FC = () => {
  const {
    settings,
    togglePaperMode,
    updateSettings,
    setTheme,
    updateAuthConfig,
    setupGestureLock,
    disableGestureLock,
  } = useAppStore();

  // 云端同步状态
  const [syncServer, setSyncServer] = useState('');
  const [syncUsername, setSyncUsername] = useState('');
  const [syncPassword, setSyncPassword] = useState('');
  const [isSyncing, setIsSyncing] = useState(false);
  const syncInFlightRef = useRef(false);
  // 界面语言（切换由 setAppLanguage 落偏好并整页 reload 生效，此 state 只喂下拉选中态）
  const [appLanguage, setAppLanguageState] = useState<AppLanguage>(getAppLanguage);
  // AI 未配置深链：?focus=ai 直达知识库组（滚动+瞬时高亮），配完少走「页顶找起」的弯路
  const [searchParams] = useSearchParams();
  const aiSectionRef = useRef<HTMLElement | null>(null);
  const [aiSectionHighlighted, setAiSectionHighlighted] = useState(false);
  const aiFocusRequested = searchParams.get('focus') === 'ai';
  useEffect(() => {
    if (!aiFocusRequested) return;
    const timer = setTimeout(() => {
      aiSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setAiSectionHighlighted(true);
      setTimeout(() => setAiSectionHighlighted(false), AI_FOCUS_HIGHLIGHT_MS);
    }, AI_FOCUS_SCROLL_DELAY_MS);
    return () => clearTimeout(timer);
  }, [aiFocusRequested]);
  const [syncMessage, setSyncMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  // 知识库 AI 服务状态（凭据存 settings，随 useAppStore persist 落 localStorage）
  const [aiModels, setAiModels] = useState<string[]>([]);
  const [isFetchingAiModels, setIsFetchingAiModels] = useState(false);
  const [aiStatus, setAiStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const fetchAiModels = useCallback(async () => {
    setIsFetchingAiModels(true);
    try {
      const models = await listModels({
        baseUrl: settings.knowledgeAiUrl,
        apiKey: settings.knowledgeAiKey,
        model: settings.knowledgeAiModel,
      });
      setAiModels(models);
      // 模型列表拉回后若尚未选过模型，自动落第一个——否则受控 select 的 value=""
      // 会以首项示人，而 store 仍为空，知识库守卫会误判“未配置”
      if (models.length > 0 && !settings.knowledgeAiModel) {
        updateSettings({ knowledgeAiModel: models[0] });
      }
      setAiStatus({
        ok: true,
        text: models.length > 0
          ? t('已连接，拉回 {{length}} 个模型——可用模型与用量额度以服务商返回为准', { length: models.length })
          : t('连接成功，但服务商没有返回任何模型'),
      });
    } catch (e) {
      setAiStatus({ ok: false, text: (e as Error).message || t('连接失败') });
    } finally {
      setIsFetchingAiModels(false);
    }
  }, [settings.knowledgeAiUrl, settings.knowledgeAiKey, settings.knowledgeAiModel, updateSettings]);

  // 地址/密钥就绪后自动测试连接并拉取模型列表（输完 Key 即触发；本机服务免 Key）
  useEffect(() => {
    const base = normalizeAiBaseUrl(settings.knowledgeAiUrl);
    const key = settings.knowledgeAiKey.trim();
    const preset = matchProviderByBaseUrl(base);
    if (!base) return;
    // 预设服务商需等密钥；Ollama 等本机服务（needsKey=false）地址就绪即试
    if (preset ? preset.needsKey && !key : !key) return;
    const timer = window.setTimeout(() => void fetchAiModels(), AI_AUTO_TEST_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [settings.knowledgeAiUrl, settings.knowledgeAiKey, fetchAiModels]);

  // 当前服务商：按地址反查预设，反查不到即自定义
  const aiProvider = matchProviderByBaseUrl(settings.knowledgeAiUrl);
  const aiProviderId = aiProvider?.id ?? CUSTOM_PROVIDER_ID;
  const aiNeedsKey = aiProvider?.needsKey ?? true;

  /** 选服务商：预设一键带入地址与默认模型；切到自定义时清空地址供手填（已是自定义则保留原输入） */
  const handleSelectProvider = (id: string) => {
    if (id === aiProviderId) return;
    if (id !== CUSTOM_PROVIDER_ID) {
      const preset = findKnowledgeAiProvider(id);
      if (preset) {
        updateSettings({ knowledgeAiUrl: preset.baseUrl, knowledgeAiModel: preset.models[0] ?? '' });
        setAiModels([]); // 上一家的实拉模型列表不再适用
      }
    } else if (aiProviderId !== CUSTOM_PROVIDER_ID) {
      updateSettings({ knowledgeAiUrl: '' });
      setAiModels([]);
    }
  };

  // 模型列表以服务商实拉结果为准：拉取成功前用预设官方模型保底（配置阶段就有得选），
  // 拉取成功后只认实拉列表；已配置但不在列表里的值保留为一项，不静默丢失
  const aiModelSource = aiModels.length > 0 ? aiModels : (aiProvider?.models ?? []);
  const currentAiModel = settings.knowledgeAiModel.trim();
  const aiModelOptions =
    currentAiModel && !aiModelSource.includes(currentAiModel)
      ? [...aiModelSource, currentAiModel]
      : [...aiModelSource];

  // 纸张类型预览（与 TextReader 渲染同源）：底色恒纸型色，文字用纸型墨色或缺省暖墨
  const paperConfig = getPaperConfig(settings.paperType);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const { books, tags, subLibraries, readingProgress } = useLibraryStore();

  const handleExportData = async () => {
    const [bookmarks, annotations, knowledgeArtifacts, vocabEntries, reviewCards] = await Promise.all([
      bookmarkRepo.getAll(),
      annotationRepo.getAll(),
      knowledgeRepo.getAll(),
      vocabRepo.getAll(),
      reviewCardRepo.getAll(),
    ]);
    const statsState = useStatsStore.getState();
    const data = {
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      // 敏感凭据不入备份：导出文件可能经网盘/分享流转；恢复端 Partial 合并，缺字段即保留本机现值
      settings: stripSensitiveSettings(settings),
      books,
      tags,
      subLibraries,
      readingProgress,
      bookmarks,
      annotations,
      // v3 起：阅读时长簿（热力图/连击/今日之灯的数据源）
      stats: {
        readingSessions: statsState.readingSessions,
        dailyGoalMinutes: statsState.dailyGoalMinutes,
      },
      // v4 起：知识库产物（人物图谱/思维导图）
      knowledgeArtifacts,
      // v5 起：生词本与复习卡（排期是劳动成果）
      vocabEntries,
      reviewCards,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kuro-reader-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  /** 使用信号导出：本地计数（回原文/节拍/替换），给路线图验证信号用的诊断文件 */
  const handleExportUsageSignals = () => {
    const blob = new Blob([exportUsageSignalsJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kuro-reader-usage-signals-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const [pendingBackup, setPendingBackup] = useState<PendingBackup | null>(null);

  /** 用户确认后执行覆盖恢复 */
  const restoreBackup = async (data: PendingBackup) => {
    try {
      // 阅读进度：覆盖写入 IndexedDB 并刷新内存状态。
      // 用不记墓碑的 deleteAll 清库（与书签/批注同语义）——恢复的是旧快照，
      // 逐条 remove 记下的墓碑会把快照里旧时间戳的进度在下次云同步连本地带远端一并判死。
      // 字段缺失的旧备份不清库（与书签/批注的存在性守卫对齐），避免恢复一个
      // 无进度载荷却把本地全部进度静默清空
      const importedProgress: Record<string, ReadingProgress> = data.readingProgress || {};
      if (data.readingProgress != null) {
        await progressRepo.deleteAll();
      }
      await Promise.all(
        Object.values(importedProgress)
          .filter((p) => p && typeof p.bookId === 'string')
          .map((p) => progressRepo.save(p))
      );

      // 书签与批注（v2 备份起包含）；缺 id 的坏记录跳过，不让单条脏数据中断整体恢复
      if (Array.isArray(data.bookmarks)) {
        await bookmarkRepo.deleteAll();
        await Promise.all(
          (data.bookmarks as Bookmark[])
            .filter((b) => b && typeof b.id === 'string')
            .map((b) => bookmarkRepo.add({ ...b, createdAt: new Date(b.createdAt) }))
        );
      }
      if (Array.isArray(data.annotations)) {
        await annotationRepo.deleteAll();
        await Promise.all(
          (data.annotations as Annotation[])
            .filter((a) => a && typeof a.id === 'string')
            .map((a) =>
              annotationRepo.add({
                ...a,
                createdAt: new Date(a.createdAt),
                updatedAt: new Date(a.updatedAt),
              })
            )
        );
      }

      // 知识库产物（v4 备份起包含；旧备份无此字段则保留本地）
      if (Array.isArray(data.knowledgeArtifacts)) {
        await knowledgeRepo.deleteAll();
        await Promise.all(
          (data.knowledgeArtifacts as KnowledgeArtifact[])
            .filter((a) => a && typeof a.id === 'string')
            .map((a) =>
              knowledgeRepo.save({
                ...a,
                createdAt: new Date(a.createdAt),
                updatedAt: new Date(a.updatedAt),
              })
            )
        );
      }

      // 生词本与复习卡（v5 备份起包含；旧备份无此字段则保留本地）
      if (Array.isArray(data.vocabEntries)) {
        await vocabRepo.deleteAll();
        await Promise.all(
          (data.vocabEntries as VocabEntry[])
            .filter((entry) => entry && typeof entry.id === 'string')
            .map((entry) =>
              vocabRepo.save({
                ...entry,
                createdAt: new Date(entry.createdAt),
                updatedAt: new Date(entry.updatedAt),
              })
            )
        );
      }
      if (Array.isArray(data.reviewCards)) {
        await reviewCardRepo.deleteAll();
        await Promise.all(
          (data.reviewCards as ReviewCard[])
            .filter((card) => card && typeof card.id === 'string')
            .map((card) =>
              reviewCardRepo.save({
                ...card,
                createdAt: new Date(card.createdAt),
                updatedAt: new Date(card.updatedAt),
              })
            )
        );
      }

      await useLibraryStore.getState().loadBooks();

      // 阅读时长簿（v3 备份起包含；旧备份无此字段则保留本地）
      if (data.stats && Array.isArray(data.stats.readingSessions)) {
        useStatsStore.getState().restoreStats(data.stats);
      }

      // 设置最后生效：恢复中途失败时不留下"设置已改、数据没到"的混合状态
      if (data.settings) updateSettings(data.settings);

      toast(COPY.toast.backupRestored);
    } catch {
      // 恢复失败必须出声：此时本地可能只写入了一半，提示用户重试
      toast(COPY.toast.backupRestoreFailed);
      await useLibraryStore.getState().loadBooks();
    }
  };

  const handleImportData = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const data = JSON.parse(event.target?.result as string);
        if (data.version !== BACKUP_VERSION && !LEGACY_BACKUP_VERSIONS.includes(data.version)) {
          toast(COPY.toast.backupVersionUnsupported);
          return;
        }
        setPendingBackup(data as PendingBackup);
      } catch {
        toast(COPY.toast.backupBroken);
      }
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };
  const [showDirectionOptions, setShowDirectionOptions] = useState(false);
  // 净化自定义关键词的输入草稿（失焦时去重清洗并落库；避免每敲一个字触发全量缓存 rev 变更）
  const [sanitizeKeywordsDraft, setSanitizeKeywordsDraft] = useState(
    settings.contentSanitize.customKeywords.join('\n')
  );
  const [showFontOptions, setShowFontOptions] = useState(false);
  const [showLockTimeoutOptions, setShowLockTimeoutOptions] = useState(false);
  const [showMaxAttemptsOptions, setShowMaxAttemptsOptions] = useState(false);
  const [showGestureSetup, setShowGestureSetup] = useState(false);
  const [showGestureChange, setShowGestureChange] = useState(false);
  const [gestureError, setGestureError] = useState<string | null>(null);
  const [pendingGesturePoints, setPendingGesturePoints] = useState<number[] | null>(null);
  const [showQuestionsSetup, setShowQuestionsSetup] = useState(false);
  const [securityQuestions, setSecurityQuestions] = useState<{ question: string; answer: string }[]>([
    { question: '', answer: '' },
    { question: '', answer: '' },
  ]);

  // 读取已保存的同步配置与上次同步时间
  useEffect(() => {
    setLastSyncedAt(localStorage.getItem(STORAGE_KEYS.CLOUD_SYNC_LAST));
    const saved = localStorage.getItem(STORAGE_KEYS.CLOUD_SYNC);
    if (!saved) return;
    try {
      const config = JSON.parse(saved) as SyncCredentials;
      setSyncServer(config.serverAddress ?? '');
      setSyncUsername(config.username ?? '');
      setSyncPassword(config.password ?? '');
    } catch {
      // 损坏配置忽略
    }
  }, []);

  const persistSyncConfig = (server: string, user: string, pass: string) => {
    localStorage.setItem(
      STORAGE_KEYS.CLOUD_SYNC,
      JSON.stringify({ serverAddress: server, username: user, password: pass } satisfies SyncCredentials)
    );
  };

  const handleSyncNow = async () => {
    if (!syncServer.trim()) {
      setSyncMessage({ ok: false, text: t('请先填写 WebDAV 地址') });
      return;
    }
    // 同步重入锁：setIsSyncing 异步生效，同一事件循环内的快速连点会双开
    // 两次 GET-MERGE-PUT 互踩（后者整文件覆盖前者合并结果）
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    persistSyncConfig(syncServer, syncUsername, syncPassword);
    setIsSyncing(true);
    setSyncMessage(null);
    try {
      const credentials: SyncCredentials = {
        serverAddress: syncServer,
        username: syncUsername || undefined,
        password: syncPassword || undefined,
      };
      const [progressList, bookmarks, annotations, tombstones, knowledgeArtifacts, vocabEntries, reviewCards] = await Promise.all([
        progressRepo.getAll(),
        bookmarkRepo.getAll(),
        annotationRepo.getAll(),
        tombstoneRepo.getAll(),
        knowledgeRepo.getAll(),
        vocabRepo.getAll(),
        reviewCardRepo.getAll(),
      ]);
      const readingProgress: Record<string, ReadingProgress> = {};
      for (const p of progressList) readingProgress[p.bookId] = p;

      const statsState = useStatsStore.getState();
      const localPayload: SyncPayload = {
        version: SYNC_VERSION,
        exportedAt: new Date().toISOString(),
        readingProgress,
        bookmarks,
        annotations,
        // v3 起：删除墓碑随载荷同步，阻止远端副本复活本地已删的记录
        tombstones: tombstones.map(({ kind, key, deletedAt }) => ({ kind, key, deletedAt })),
        // v4 起：知识库产物随载荷同步（多端知识库不丢）
        knowledgeArtifacts,
        // v5 起：生词与复习排期随载荷同步（劳动成果不丢）
        vocabEntries,
        reviewCards,
        // v2 起：阅读时长簿随载荷同步（连击/热力图不再换机失忆）；
        // 明细超阈值时降级为按日聚合（牺牲按书维度，保住载荷体积）
        stats: {
          readingSessions: compactSessions(statsState.readingSessions),
          dailyGoalMinutes: statsState.dailyGoalMinutes,
        },
      };
      const result = await runCloudSync(credentials, localPayload);
      // 多端拉取：合并结果落地本地 IndexedDB（此前只 PUT 远端，另一台设备永远拉不到）
      if (result.direction === 'merged') {
        await applyMergedPayloadToLocal(result.payload);
        await useLibraryStore.getState().loadBooks();
      }

      // 同步已成功：此刻的本地写失败（隐私模式/配额）不该把整轮 GET-MERGE-PUT 误报成失败
      try {
        localStorage.setItem(STORAGE_KEYS.CLOUD_SYNC_LAST, result.exportedAt);
      } catch {
        // 尽力而为，下次成功同步再补记
      }
      setLastSyncedAt(result.exportedAt);
      setSyncMessage({
        ok: true,
        text:
          result.direction === 'merged'
            ? t('已合并同步：进度 {{arg1}} 本 · 批注 {{arg2}} 条 · 书签 {{arg3}} 条 · 知识件 {{arg4}} 件 · 生词 {{arg5}} · 复习卡 {{arg6}}', { arg1: result.counts.progress, arg2: result.counts.annotations, arg3: result.counts.bookmarks, arg4: result.counts.knowledge, arg5: result.counts.vocab, arg6: result.counts.review })
            : t('已上传：进度 {{arg1}} 本 · 批注 {{arg2}} 条 · 书签 {{arg3}} 条 · 知识件 {{arg4}} 件 · 生词 {{arg5}} · 复习卡 {{arg6}}', { arg1: result.counts.progress, arg2: result.counts.annotations, arg3: result.counts.bookmarks, arg4: result.counts.knowledge, arg5: result.counts.vocab, arg6: result.counts.review }),
      });
    } catch (e) {
      setSyncMessage({ ok: false, text: (e as Error).message || t('同步失败') });
    } finally {
      syncInFlightRef.current = false;
      setIsSyncing(false);
    }
  };

  const directionLabel = settings.readingDirection === 'rtl' ? t('从右至左 (日式传统)') : t('从左至右');
  const fontLabel = `${settings.fontFamily === 'literata' ? 'Literata' : 'Inter'}, ${settings.fontSize}px`;
  const themeLabel = settings.theme === 'dark' ? t('深色') : settings.theme === 'light' ? t('浅色') : t('跟随系统');
  const auth = settings.auth;
  const lockTimeoutLabel = LOCK_TIMEOUT_OPTIONS.find((o) => o.value === auth.lockTimeout)?.label ?? t('5 分钟');
  const maxAttemptsLabel = MAX_ATTEMPTS_OPTIONS.find((o) => o.value === auth.maxAttempts)?.label ?? t('5 次');

  const handleGestureSetupComplete = (points: number[]) => {
    setPendingGesturePoints(points);
    setGestureError(null);
    setShowGestureSetup(false);
    setShowQuestionsSetup(true);
  };

  const handleGestureChangeComplete = (points: number[]) => {
    setPendingGesturePoints(points);
    setGestureError(null);
    setShowGestureChange(false);
    setShowQuestionsSetup(true);
  };

  const handleSubmitSecurityQuestions = async () => {
    if (!pendingGesturePoints) return;
    const validQuestions = securityQuestions.filter((q) => q.question && q.answer.trim());
    if (validQuestions.length < 1) {
      setGestureError(t('请至少设置 1 个安全问题'));
      return;
    }
    try {
      await setupGestureLock(pendingGesturePoints, validQuestions);
      setShowQuestionsSetup(false);
      setPendingGesturePoints(null);
      setGestureError(null);
      setSecurityQuestions([{ question: '', answer: '' }, { question: '', answer: '' }]);
    } catch {
      setGestureError(t('设置失败，请重试'));
    }
  };

  const handleDisableLock = () => {
    disableGestureLock();
  };

  if (showGestureSetup || showGestureChange) {
    return (
      <div className="bg-background text-on-background min-h-screen flex flex-col items-center justify-center noise-overlay antialiased relative">
        <main className="w-full max-w-[400px] px-margin-mobile flex flex-col items-center gap-8 z-10">
          <GestureLock
            mode={showGestureChange ? 'change' : 'setup'}
            onComplete={showGestureChange ? handleGestureChangeComplete : handleGestureSetupComplete}
            onError={setGestureError}
            onBack={() => {
              setShowGestureSetup(false);
              setShowGestureChange(false);
              setGestureError(null);
            }}
          />
          {gestureError && (
            <p className="font-body text-body-sm text-error text-center">{gestureError}</p>
          )}
        </main>
      </div>
    );
  }

  if (showQuestionsSetup) {
    return (
      <div className="bg-background text-on-background min-h-screen flex flex-col items-center justify-center noise-overlay antialiased relative">
        <main className="w-full max-w-[400px] px-margin-mobile flex flex-col items-center gap-6 z-10 py-12">
          <header className="flex flex-col items-center text-center gap-2 w-full">
            <div className="w-12 h-12 flex items-center justify-center rounded-card border border-outline-variant text-primary mb-2">
              <span className="material-symbols-outlined text-icon-lg">question_mark</span>
            </div>
            <h1 className="font-display text-headline-sm text-primary">{t('设置安全问题')}</h1>
            <p className="font-body text-body-sm text-on-surface-variant">{t('忘记密码时可通过安全问题重置，请至少设置 1 个')}</p>
          </header>

          <div className="w-full space-y-6">
            {securityQuestions.map((q, idx) => (
              <div key={idx} className="space-y-2">
                <label className="font-label text-label-sm text-on-surface-variant">{t('安全问题')}{idx + 1}</label>
                <DropdownSelect
                  ariaLabel={t('安全问题 {{arg1}}', { arg1: idx + 1 })}
                  variant="filled"
                  value={q.question}
                  onChange={(question) => {
                    const next = [...securityQuestions];
                    next[idx] = { ...next[idx], question };
                    setSecurityQuestions(next);
                  }}
                  options={[
                    { value: '', label: t('-- 请选择问题 --') },
                    ...SECURITY_QUESTIONS.map((sq) => ({
                      value: sq,
                      label: sq,
                      // 已被其他问题占用的选项置灰，防止重复
                      disabled: securityQuestions.some((o, i) => i !== idx && o.question === sq),
                    })),
                  ]}
                />
                <input
                  className="input-field"
                  placeholder={t('输入答案')}
                  value={q.answer}
                  onChange={(e) => {
                    const next = [...securityQuestions];
                    next[idx] = { ...next[idx], answer: e.target.value };
                    setSecurityQuestions(next);
                  }}
                />
              </div>
            ))}
          </div>

          {gestureError && (
            <p className="font-body text-body-sm text-error text-center">{gestureError}</p>
          )}

          <div className="flex gap-3 w-full">
            <button
              className="btn-secondary flex-1 py-3"
              onClick={() => {
                setShowQuestionsSetup(false);
                setPendingGesturePoints(null);
                setGestureError(null);
                setSecurityQuestions([{ question: '', answer: '' }, { question: '', answer: '' }]);
              }}
            >{t('取消')}</button>
            <button
              className="btn-primary flex-1 py-3"
              onClick={handleSubmitSecurityQuestions}
            >{t('完成设置')}</button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="relative z-10 w-full max-w-max-width-content mx-auto px-margin-mobile md:px-0 pt-8 pb-16">
      <header className="mb-12">
          <h1 className="font-display text-headline-md md:text-display-lg-mobile text-primary mb-2">{t('设置')}</h1>
          <p className="font-body text-body-sm text-on-surface-variant">{t('个性化您的阅读体验。')}</p>
      </header>

      <div className="space-y-12">
        <section>
          <h2 className="font-label text-label-sm text-secondary uppercase tracking-widest mb-4 ml-2">{t('通用')}</h2>
          <div className="bg-surface rounded-lg border border-outline-variant overflow-hidden">
            <div className="p-6 flex justify-between items-center gap-4 bg-surface-container-lowest">
              <div className="flex items-center gap-4 min-w-0">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">translate</span>
                </div>
                <div className="min-w-0">
                  <h3 className="font-display text-headline-xs text-on-surface">{t('语言')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('界面语言，切换后自动刷新')}</p>
                </div>
              </div>
              <DropdownSelect
                ariaLabel={t('界面语言')}
                options={SUPPORTED_LANGUAGES.map((lang) => ({ value: lang, label: LANGUAGE_LABELS[lang] }))}
                value={appLanguage}
                onChange={(lang) => {
                  setAppLanguageState(lang as AppLanguage);
                  setAppLanguage(lang as AppLanguage);
                }}
              />
            </div>
          </div>
        </section>

        <section>
          <h2 className="font-label text-label-sm text-secondary uppercase tracking-widest mb-4 ml-2">{t('隐私与安全')}</h2>
          <div className="bg-surface rounded-lg border border-outline-variant overflow-hidden">
            <div className="p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest">
              <div className="flex items-center gap-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">lock</span>
                </div>
                <div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('应用锁')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">
                    {auth.isEnabled ? t('已启用手势密码保护') : t('未启用，任何人均可访问')}
                  </p>
                </div>
              </div>
              <ToggleSwitch
                checked={auth.isEnabled}
                ariaLabel={t('应用锁')}
                onChange={(next) => {
                  if (next) {
                    setShowGestureSetup(true);
                  } else {
                    handleDisableLock();
                  }
                }}
              />
            </div>

            {auth.isEnabled && (
              <>
                <button
                  className="w-full p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest cursor-pointer hover:bg-surface-container-low transition-colors group text-left"
                  onClick={() => setShowGestureChange(true)}
                >
                  <div className="flex items-center gap-4">
                    <div className="icon-tile">
                      <span className="material-symbols-outlined">gesture</span>
                    </div>
                    <div>
                      <h3 className="font-display text-headline-xs text-on-surface">{t('修改手势密码')}</h3>
                      <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('更换当前的手势密码')}</p>
                    </div>
                  </div>
                  <span className="material-symbols-outlined text-on-surface-variant group-hover:text-primary transition-colors">chevron_right</span>
                </button>

                <button
                  className="w-full p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest cursor-pointer hover:bg-surface-container-low transition-colors group text-left"
                  onClick={() => setShowLockTimeoutOptions(!showLockTimeoutOptions)}
                >
                  <div className="flex items-center gap-4">
                    <div className="icon-tile">
                      <span className="material-symbols-outlined">timer</span>
                    </div>
                    <div>
                      <h3 className="font-display text-headline-xs text-on-surface">{t('自动锁定')}</h3>
                      <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('离开应用后 {{lockTimeoutLabel}} 需重新验证', { lockTimeoutLabel: lockTimeoutLabel })}</p>
                    </div>
                  </div>
                  <span className="material-symbols-outlined text-on-surface-variant group-hover:text-primary transition-colors">
                    {showLockTimeoutOptions ? 'expand_less' : 'chevron_right'}
                  </span>
                </button>

                <Collapsible isOpen={showLockTimeoutOptions}>
                  <div className="bg-surface-container-low px-6 py-3 space-y-2">
                    {LOCK_TIMEOUT_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-colors ${
                          auth.lockTimeout === option.value
                            ? 'option-active'
                            : 'option'
                        }`}
                        onClick={() => {
                          updateAuthConfig({ lockTimeout: option.value });
                          setShowLockTimeoutOptions(false);
                        }}
                      >
                        <span className="material-symbols-outlined">schedule</span>
                        <span className="font-label text-label-md">{option.label}</span>
                      </button>
                    ))}
                  </div>
                </Collapsible>

                <button
                  className="w-full p-6 flex justify-between items-center bg-surface-container-lowest cursor-pointer hover:bg-surface-container-low transition-colors group text-left"
                  onClick={() => setShowMaxAttemptsOptions(!showMaxAttemptsOptions)}
                >
                  <div className="flex items-center gap-4">
                    <div className="icon-tile">
                      <span className="material-symbols-outlined">pin</span>
                    </div>
                    <div>
                      <h3 className="font-display text-headline-xs text-on-surface">{t('最大尝试次数')}</h3>
                      <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('连续错误 {{maxAttemptsLabel}} 后临时锁定', { maxAttemptsLabel: maxAttemptsLabel })}</p>
                    </div>
                  </div>
                  <span className="material-symbols-outlined text-on-surface-variant group-hover:text-primary transition-colors">
                    {showMaxAttemptsOptions ? 'expand_less' : 'chevron_right'}
                  </span>
                </button>

                <Collapsible isOpen={showMaxAttemptsOptions}>
                  <div className="bg-surface-container-low px-6 py-3 space-y-2">
                    {MAX_ATTEMPTS_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-colors ${
                          auth.maxAttempts === option.value
                            ? 'option-active'
                            : 'option'
                        }`}
                        onClick={() => {
                          updateAuthConfig({ maxAttempts: option.value });
                          setShowMaxAttemptsOptions(false);
                        }}
                      >
                        <span className="material-symbols-outlined">numbers</span>
                        <span className="font-label text-label-md">{option.label}</span>
                      </button>
                    ))}
                  </div>
                </Collapsible>
              </>
            )}

            {!auth.isEnabled && (
              <div className="p-6 bg-surface-container-lowest">
                <p className="font-body text-body-xs text-on-surface-variant">{t('启用应用锁后，每次打开应用或从后台返回时需要验证手势密码，保护您的阅读隐私。')}</p>
              </div>
            )}
          </div>
        </section>

        <section>
          <h2 className="font-label text-label-sm text-secondary uppercase tracking-widest mb-4 ml-2">{t('外观')}</h2>
          <div className="bg-surface rounded-lg border border-outline-variant overflow-hidden">
            <button
              className="w-full p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest cursor-pointer hover:bg-surface-container-low transition-colors group text-left"
              onClick={() => {
                const themes: Array<'light' | 'dark' | 'auto'> = ['light', 'dark', 'auto'];
                const currentIndex = themes.indexOf(settings.theme);
                const nextTheme = themes[(currentIndex + 1) % themes.length];
                setTheme(nextTheme);
              }}
            >
              <div className="flex items-center gap-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">brightness_medium</span>
                </div>
                <div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('主题')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">{themeLabel}</p>
                </div>
              </div>
              <span className="material-symbols-outlined text-on-surface-variant group-hover:text-primary transition-colors">chevron_right</span>
            </button>

            <div className="p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest">
              <div className="flex items-center gap-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">fullscreen</span>
                </div>
                <div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('隐藏状态栏')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('沉浸全屏阅读，隐藏系统状态栏（App 内生效）；顶部下滑可临时呼出。')}</p>
                </div>
              </div>
              <ToggleSwitch
                checked={settings.hideStatusBar}
                ariaLabel={t('隐藏状态栏')}
                onChange={(next) => updateSettings({ hideStatusBar: next })}
              />
            </div>

            <div className="p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest">
              <div className="flex items-center gap-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>note</span>
                </div>
                <div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('纸张模式')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('模拟真实纸张的纹理与色调，减少视觉疲劳。')}</p>
                </div>
              </div>
              <ToggleSwitch
                checked={settings.paperMode}
                ariaLabel={t('纸张模式')}
                onChange={() => togglePaperMode()}
              />
            </div>

            <Collapsible isOpen={settings.paperMode}>
              <div className="p-6 border-b border-outline-variant bg-surface-container-lowest">
                <div className="flex items-center gap-4 mb-4">
                  <div className="icon-tile">
                    <span className="material-symbols-outlined">category</span>
                  </div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('纸张类型')}</h3>
                </div>
                <div className="flex flex-col gap-3">
                  {/* 效果预览：与阅读器渲染同源——纸型底色 + 同强度纹理层 + 纸型墨色文字 */}
                  <div className="relative h-28 rounded-lg border border-outline-variant overflow-hidden isolate">
                    <div className="absolute inset-0" style={{ backgroundColor: paperConfig.bgColor }} />
                    <div
                      aria-hidden="true"
                      className="absolute inset-0"
                      style={{
                        backgroundImage: paperConfig.svgFilter(
                          computePaperOpacity(settings.textureIntensity, getPaperBaseOpacity(settings.paperType), false)
                        ),
                        mixBlendMode: paperConfig.blendMode as 'multiply' | 'screen',
                      }}
                    />
                    <div
                      className="relative h-full flex flex-col justify-center gap-1.5 px-5"
                      style={{ color: paperConfig.inkColor ?? PAPER_INK_COLOR }}
                    >
                      <p className="font-body text-body-md leading-snug">{t('纸上得来终觉浅，绝知此事要躬行。')}</p>
                      <p className="font-body text-body-sm leading-snug opacity-80">{t('旧书不厌百回读，熟读深思子自知。')}</p>
                    </div>
                  </div>
                  <DropdownSelect
                    ariaLabel={t('纸张类型')}
                    options={getAllPaperTypes().map(({ type, config }) => ({ value: type, label: config.label }))}
                    value={settings.paperType}
                    onChange={(type) => updateSettings({ paperType: type as PaperType })}
                  />
                  <p className="font-body text-body-sm text-on-surface-variant">{paperConfig.description}</p>
                </div>
              </div>
            </Collapsible>

            <div className="p-6 bg-surface-container-lowest">
              <div className="flex justify-between items-center mb-4">
                <div className="flex items-center gap-4">
                  <div className="icon-tile">
                    <span className="material-symbols-outlined">texture</span>
                  </div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('纹理强度')}</h3>
                </div>
                <span className="font-label text-label-sm text-on-surface-variant">
                  {settings.textureIntensity <= TEXTURE_INTENSITY_WEAK_MAX ? t('弱') : settings.textureIntensity <= TEXTURE_INTENSITY_MEDIUM_MAX ? t('中等') : t('强')}
                </span>
              </div>
              <div className="px-2 pt-2">
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={settings.textureIntensity}
                  onChange={(e) => updateSettings({ textureIntensity: Number(e.target.value) })}
                  className="w-full ink-slider cursor-pointer"
                />
                <div className="flex justify-between text-xs text-on-surface-variant mt-2 font-label text-label-sm">
                  <span>{t('弱')}</span>
                  <span>{t('强')}</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section>
          <h2 className="font-label text-label-sm text-secondary uppercase tracking-widest mb-4 ml-2">{t('阅读偏好')}</h2>
          <div className="bg-surface rounded-lg border border-outline-variant overflow-hidden">
            <button
              className="w-full p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest cursor-pointer hover:bg-surface-container-low transition-colors group text-left"
              onClick={() => setShowDirectionOptions(!showDirectionOptions)}
            >
              <div className="flex items-center gap-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">swap_horiz</span>
                </div>
                <div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('阅读方向')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">
                    {directionLabel}
                  </p>
                </div>
              </div>
              <span className="material-symbols-outlined text-on-surface-variant group-hover:text-primary transition-colors">
                {showDirectionOptions ? 'expand_less' : 'chevron_right'}
              </span>
            </button>

            <Collapsible isOpen={showDirectionOptions}>
              <div className="bg-surface-container-low px-6 py-3 space-y-2">
                <button
                  className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-colors ${
                    settings.readingDirection === 'rtl'
                      ? 'option-active'
                      : 'option'
                  }`}
                  onClick={() => {
                    updateSettings({ readingDirection: 'rtl' });
                    setShowDirectionOptions(false);
                  }}
                >
                  <span className="material-symbols-outlined">format_textdirection_r_to_l</span>
                  <span className="font-label text-label-md">{t('从右至左 (日式传统)')}</span>
                </button>
                <button
                  className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-colors ${
                    settings.readingDirection === 'ltr'
                      ? 'option-active'
                      : 'option'
                  }`}
                  onClick={() => {
                    updateSettings({ readingDirection: 'ltr' });
                    setShowDirectionOptions(false);
                  }}
                >
                  <span className="material-symbols-outlined">format_textdirection_l_to_r</span>
                  <span className="font-label text-label-md">{t('从左至右')}</span>
                </button>
              </div>
            </Collapsible>

            <div className="p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest">
              <div className="flex items-center gap-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">swipe</span>
                </div>
                <div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('滑动翻页')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">
                    {settings.pageTurnGestures ? t('已启用，左右滑动翻页') : t('已关闭，仅点击翻页')}
                  </p>
                </div>
              </div>
              <ToggleSwitch
                checked={settings.pageTurnGestures}
                ariaLabel={t('滑动翻页')}
                onChange={(next) => updateSettings({ pageTurnGestures: next })}
              />
            </div>

            <button
              className="w-full p-6 flex justify-between items-center bg-surface-container-lowest cursor-pointer hover:bg-surface-container-low transition-colors group text-left"
              onClick={() => setShowFontOptions(!showFontOptions)}
            >
              <div className="flex items-center gap-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">text_format</span>
                </div>
                <div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('排版与字体')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">{fontLabel}</p>
                </div>
              </div>
              <span className="material-symbols-outlined text-on-surface-variant group-hover:text-primary transition-colors">
                {showFontOptions ? 'expand_less' : 'chevron_right'}
              </span>
            </button>

            <Collapsible isOpen={showFontOptions}>
              <div className="bg-surface-container-low px-6 py-3 space-y-2">
                <button
                  className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-colors ${
                    settings.fontFamily === 'literata'
                      ? 'option-active'
                      : 'option'
                  }`}
                  onClick={() => {
                    updateSettings({ fontFamily: 'literata' });
                    setShowFontOptions(false);
                  }}
                >
                  <span className="font-body text-body-lg" style={{ fontFamily: 'Literata, serif' }}>Aa</span>
                  <span className="font-label text-label-md">Literata</span>
                </button>
                <button
                  className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-colors ${
                    settings.fontFamily === 'inter'
                      ? 'option-active'
                      : 'option'
                  }`}
                  onClick={() => {
                    updateSettings({ fontFamily: 'inter' });
                    setShowFontOptions(false);
                  }}
                >
                  <span className="font-body text-body-lg" style={{ fontFamily: 'Inter, sans-serif' }}>Aa</span>
                  <span className="font-label text-label-md">Inter</span>
                </button>
                <div className="px-4 py-3">
                  <div className="flex justify-between items-center mb-2">
                    <span className="font-label text-label-sm text-on-surface-variant">{t('字号')}</span>
                    <span className="font-label text-label-sm text-on-surface">{settings.fontSize}px</span>
                  </div>
                  <input
                    type="range"
                    min="12"
                    max="24"
                    step="1"
                    value={settings.fontSize}
                    onChange={(e) => updateSettings({ fontSize: Number(e.target.value) })}
                    className="w-full ink-slider cursor-pointer"
                  />
                  <div className="flex justify-between text-xs text-on-surface-variant mt-1 font-label text-label-sm">
                    <span>12px</span>
                    <span>24px</span>
                  </div>
                </div>
              </div>
            </Collapsible>
          </div>
        </section>

        <section>
          <h2 className="font-label text-label-sm text-secondary uppercase tracking-widest mb-4 ml-2">{t('阅读净化')}</h2>
          <div className="bg-surface rounded-lg border border-outline-variant overflow-hidden">
            <div className="p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest">
              <div className="flex items-center gap-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">cleaning_services</span>
                </div>
                <div className="min-w-0">
                  <h3 className="font-display text-headline-xs text-on-surface">{t('净化原文')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('下载的 TXT 常夹广告水印与排版噪音；本地规则清理，不联网、不调用 AI，原始文件保留')}</p>
                </div>
              </div>
              <ToggleSwitch
                checked={settings.contentSanitize.enabled}
                ariaLabel={t('净化原文')}
                onChange={(next) => updateSettings({ contentSanitize: { ...settings.contentSanitize, enabled: next } })}
              />
            </div>

            {settings.contentSanitize.enabled && (
              <>
                <div className="p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest">
                  <div className="flex items-center gap-4">
                    <div className="icon-tile">
                      <span className="material-symbols-outlined">block</span>
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-display text-headline-xs text-on-surface">{t('广告与水印清理')}</h3>
                      <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('整行剔除站点推广、链接、群号等强特征内容；每本书首次打开时先征求确认')}</p>
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.contentSanitize.ads}
                    ariaLabel={t('广告与水印清理')}
                    onChange={(next) => updateSettings({ contentSanitize: { ...settings.contentSanitize, ads: next } })}
                  />
                </div>

                <div className="p-6 border-b border-outline-variant flex justify-between items-center bg-surface-container-lowest">
                  <div className="flex items-center gap-4">
                    <div className="icon-tile">
                      <span className="material-symbols-outlined">format_align_left</span>
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-display text-headline-xs text-on-surface">{t('排版清理')}</h3>
                      <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('折叠连续空行、规范段首缩进、中文语境统一全角标点')}</p>
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.contentSanitize.typography}
                    ariaLabel={t('排版清理')}
                    onChange={(next) => updateSettings({ contentSanitize: { ...settings.contentSanitize, typography: next } })}
                  />
                </div>

                <div className="p-6 bg-surface-container-lowest">
                  <div className="flex items-center gap-4 mb-2">
                    <div className="icon-tile">
                      <span className="material-symbols-outlined">label</span>
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-display text-headline-xs text-on-surface">{t('自定义关键词')}</h3>
                      <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('命中关键词的短行按广告剔除，一行一个；用于内置规则没覆盖的站点水印')}</p>
                    </div>
                  </div>
                  <textarea
                    className="input-field min-h-[88px] resize-y font-body"
                    aria-label={t('净化自定义关键词')}
                    placeholder={t('一行一个关键词，如：某某小说网')}
                    value={sanitizeKeywordsDraft}
                    onChange={(e) => setSanitizeKeywordsDraft(e.target.value)}
                    onBlur={() => {
                      const keywords = sanitizeKeywordsDraft
                        .split('\n')
                        .map((line) => line.trim())
                        .filter((line) => line.length > 0)
                        .filter((line, index, all) => all.indexOf(line) === index);
                      setSanitizeKeywordsDraft(keywords.join('\n'));
                      if (keywords.join('\n') !== settings.contentSanitize.customKeywords.join('\n')) {
                        updateSettings({ contentSanitize: { ...settings.contentSanitize, customKeywords: keywords } });
                      }
                    }}
                  />
                </div>
              </>
            )}
          </div>
        </section>

        <section
          ref={aiSectionRef}
          className={aiSectionHighlighted ? 'outline outline-2 outline-primary outline-offset-4 rounded-lg' : undefined}
        >
          <h2 className="font-label text-label-sm text-secondary uppercase tracking-widest mb-4 ml-2">{t('知识库')}</h2>
          <div className="bg-surface rounded-lg border border-outline-variant overflow-hidden">
            <div className="p-6 bg-surface-container-lowest">
              <div className="flex items-center gap-4 mb-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">psychology</span>
                </div>
                <div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('AI 分析服务')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('人物图谱与思维导图由它通读全书生成。选好服务商、贴上 Key 即自动连接并列出可选模型；凭据只存在本机，仅在你点「生成」时调用')}</p>
                </div>
              </div>
              <div className="flex flex-col gap-3 mb-4">
                <label className="font-label text-label-sm text-on-surface-variant" htmlFor="knowledge-ai-provider">{t('服务商')}</label>
                {/* 弹层自绘：原生 select 展开列表由系统渲染（白底+系统蓝高亮），与主题不符；副标说明展示在框下 */}
                <DropdownSelect
                  id="knowledge-ai-provider"
                  ariaLabel={t('服务商')}
                  options={KNOWLEDGE_AI_PROVIDERS.map((preset) => ({ value: preset.id, label: preset.label }))}
                  value={aiProviderId}
                  onChange={handleSelectProvider}
                />
                <p className="font-body text-body-sm text-on-surface-faint">
                  {findKnowledgeAiProvider(aiProviderId)?.hint}
                </p>
                <div className="relative">
                  <input
                    className="input-field pr-11"
                    placeholder={
                      isNativePlatform()
                        ? t('服务地址，如 https://api.example.com')
                        : t('服务地址，如 https://api.example.com 或 http://127.0.0.1:11434/v1')
                    }
                    aria-label={t('AI 服务地址')}
                    value={settings.knowledgeAiUrl}
                    disabled={aiProviderId !== CUSTOM_PROVIDER_ID}
                    onChange={(e) => updateSettings({ knowledgeAiUrl: e.target.value })}
                  />
                  {aiProviderId === CUSTOM_PROVIDER_ID && (
                    <PasteButton onPaste={(text) => updateSettings({ knowledgeAiUrl: text.trim() })} />
                  )}
                </div>
                <div className="relative">
                  <input
                    className="input-field pr-11"
                    placeholder={aiNeedsKey ? t('API Key（输入后自动测试连接）') : t('API Key（本机服务可留空）')}
                    aria-label={t('AI 服务 API Key')}
                    type="password"
                    value={settings.knowledgeAiKey}
                    onChange={(e) => updateSettings({ knowledgeAiKey: e.target.value })}
                  />
                  <PasteButton onPaste={(text) => updateSettings({ knowledgeAiKey: text.trim() })} />
                </div>
                <label className="font-label text-label-sm text-on-surface-variant" htmlFor="knowledge-ai-model">{t('模型')}</label>
                {aiModelOptions.length > 0 ? (
                  <DropdownSelect
                    id="knowledge-ai-model"
                    ariaLabel={t('AI 模型')}
                    value={settings.knowledgeAiModel}
                    onChange={(model) => updateSettings({ knowledgeAiModel: model })}
                    options={aiModelOptions.map((model) => ({
                      value: model,
                      // 已配置但不在权威列表（实拉或预设）里的值保留为一项，避免受控下拉静默改值
                      label:
                        model === settings.knowledgeAiModel.trim() && !aiModelSource.includes(model)
                          ? t('{{model}}（当前配置）', { model: model })
                          : model,
                    }))}
                  />
                ) : (
                  <input
                    className="input-field"
                    placeholder={t('模型名（连接成功后自动列出可选模型）')}
                    aria-label={t('AI 模型名')}
                    value={settings.knowledgeAiModel}
                    onChange={(e) => updateSettings({ knowledgeAiModel: e.target.value })}
                  />
                )}
              </div>
              <div className="flex items-center gap-3">
                <button
                  className="btn-primary flex-1 py-3 px-4"
                  onClick={() => void fetchAiModels()}
                  disabled={isFetchingAiModels || !settings.knowledgeAiUrl.trim()}
                >
                  {isFetchingAiModels && <span className="material-symbols-outlined animate-spin text-[18px]">progress_activity</span>}
                  {isFetchingAiModels ? t('正在连接…') : t('拉取模型')}
                </button>
              </div>
              {aiStatus && (
                <p className={`font-body text-body-sm mt-3 ${aiStatus.ok ? 'text-primary' : 'text-error'}`}>
                  {aiStatus.text}
                </p>
              )}
              <p className="font-label text-label-sm text-on-surface-faint mt-3">{t('可用模型与用量额度以服务商返回为准，应用不做本地限制。')}</p>
            </div>
          </div>
        </section>

        <section>
          <h2 className="font-label text-label-sm text-secondary uppercase tracking-widest mb-4 ml-2">{t('系统管理')}</h2>
          <div className="bg-surface rounded-lg border border-outline-variant overflow-hidden">
            {/* 馆容量可视化由 Profile 页与桌面侧栏承载（真实进度条），此处不再摆禁用占位假入口 */}
            <div className="p-6 bg-surface-container-lowest">
              <div className="flex items-center gap-4 mb-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">cloud_sync</span>
                </div>
                <div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('云端同步')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('通过 WebDAV 在多台设备间同步进度、批注与书签')}</p>
                </div>
              </div>
              <div className="flex flex-col gap-3 mb-4">
                <div className="relative">
                  <input
                    className="input-field pr-11"
                    placeholder={t('WebDAV 地址，如 http://nas:5005/dav')}
                    value={syncServer}
                    onChange={(e) => { setSyncServer(e.target.value); persistSyncConfig(e.target.value, syncUsername, syncPassword); }}
                  />
                  <PasteButton onPaste={(text) => { const v = text.trim(); setSyncServer(v); persistSyncConfig(v, syncUsername, syncPassword); }} />
                </div>
                <div className="flex gap-3">
                  <div className="relative flex-1 min-w-0">
                    <input
                      className="input-field pr-11"
                      placeholder={t('用户名')}
                      value={syncUsername}
                      onChange={(e) => { setSyncUsername(e.target.value); persistSyncConfig(syncServer, e.target.value, syncPassword); }}
                    />
                    <PasteButton onPaste={(text) => { const v = text.trim(); setSyncUsername(v); persistSyncConfig(syncServer, v, syncPassword); }} />
                  </div>
                  <div className="relative flex-1 min-w-0">
                    <input
                      className="input-field pr-11"
                      placeholder={t('密码')}
                      type="password"
                      value={syncPassword}
                      onChange={(e) => { setSyncPassword(e.target.value); persistSyncConfig(syncServer, syncUsername, e.target.value); }}
                    />
                    <PasteButton onPaste={(text) => { const v = text; setSyncPassword(v); persistSyncConfig(syncServer, syncUsername, v); }} />
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <button
                  className="btn-primary flex-1 py-3 px-4"
                  onClick={handleSyncNow}
                  disabled={isSyncing || !syncServer.trim()}
                >
                  {isSyncing && <span className="material-symbols-outlined animate-spin text-[18px]">progress_activity</span>}
                  {isSyncing ? t('正在同步...') : t('立即同步')}
                </button>
                {lastSyncedAt && (
                  <span className="font-label text-label-sm text-on-surface-variant">{t('上次同步：')}{new Date(lastSyncedAt).toLocaleString()}
                  </span>
                )}
              </div>
              {syncMessage && (
                <p className={`font-body text-body-sm mt-3 ${syncMessage.ok ? 'text-primary' : 'text-error'}`}>
                  {syncMessage.text}
                </p>
              )}
            </div>
            <div className="border-t border-outline-variant" />
            <div className="p-6 bg-surface-container-lowest">
              <div className="flex items-center gap-4 mb-4">
                <div className="icon-tile">
                  <span className="material-symbols-outlined">backup</span>
                </div>
                <div>
                  <h3 className="font-display text-headline-xs text-on-surface">{t('数据备份')}</h3>
                  <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('导出或导入应用数据')}</p>
                </div>
              </div>
              <div className="flex gap-3">
                <button
                  className="btn-primary flex-1 py-3 px-4"
                  onClick={handleExportData}
                >{t('导出备份')}</button>
                <button
                  className="btn-secondary flex-1 py-3 px-4"
                  onClick={() => fileInputRef.current?.click()}
                >{t('导入恢复')}</button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={handleImportData}
                />
              </div>
              <div className="flex items-center justify-between gap-4 mt-4 pt-4 border-t border-outline-variant/50">
                <div className="min-w-0">
                  <p className="font-label text-label-md text-on-surface">{t('使用数据')}</p>
                  <p className="font-body text-body-xs text-on-surface-variant mt-0.5">{t('回原文/节拍/替换与净化动作的本地计数——不上报，导出用于产品验证信号')}</p>
                </div>
                <button
                  className="btn-ghost shrink-0 py-2 px-3"
                  onClick={handleExportUsageSignals}
                >{t('导出使用数据')}</button>
              </div>
            </div>
          </div>
        </section>

        <section>
          <h2 className="font-label text-label-sm text-secondary uppercase tracking-widest mb-4 ml-2">{t('关于')}</h2>
          <div className="bg-surface rounded-lg border border-outline-variant overflow-hidden">
            {/* 应用内可达的隐私政策：Google Play 要求商店与应用内都提供入口 */}
            <a
              className="flex items-center gap-4 p-6 bg-surface-container-lowest active:bg-surface-container"
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noreferrer"
            >
              <div className="icon-tile shrink-0">
                <span className="material-symbols-outlined">policy</span>
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="font-display text-headline-xs text-on-surface">{t('隐私政策')}</h3>
                <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('本地优先阅读器：书籍与手记只存在你的设备上，开发者不收集任何数据')}</p>
              </div>
              <span className="material-symbols-outlined text-icon-md text-on-surface-variant shrink-0">open_in_new</span>
            </a>
            <div className="border-t border-outline-variant" />
            {/* AI 生成内容反馈通道：Google Play「AI-generated content」政策要求 */}
            <a
              className="flex items-center gap-4 p-6 bg-surface-container-lowest active:bg-surface-container"
              href={AI_CONTENT_REPORT_URL}
              target="_blank"
              rel="noreferrer"
            >
              <div className="icon-tile shrink-0">
                <span className="material-symbols-outlined">flag</span>
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="font-display text-headline-xs text-on-surface">{t('报告 AI 生成内容')}</h3>
                <p className="font-body text-body-xs text-on-surface-variant mt-1">{t('知识库 AI 产物有问题或令人不适？点此向我们反馈')}</p>
              </div>
              <span className="material-symbols-outlined text-icon-md text-on-surface-variant shrink-0">open_in_new</span>
            </a>
          </div>
        </section>
      </div>

      <ConfirmDialog
        isOpen={pendingBackup !== null}
        title={COPY.dialog.backupRestoreTitle}
        message={COPY.dialog.backupRestoreMessage}
        confirmLabel={COPY.dialog.backupRestoreConfirm}
        cancelLabel={COPY.dialog.backupRestoreCancel}
        variant="danger"
        onConfirm={() => {
          const backup = pendingBackup;
          setPendingBackup(null);
          if (backup) void restoreBackup(backup);
        }}
        onCancel={() => setPendingBackup(null)}
      />
    </div>
  );
};
