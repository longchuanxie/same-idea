import React, { useEffect, useMemo, useState } from 'react';

import { useNavigate } from 'react-router-dom';

import { COPY } from '@/constants/copy';
import { AI_CONTENT_REPORT_URL } from '@/constants/externalLinks';
import { ROUTES, askPath, atlasPath, knowledgePath, settingsPath } from '@/constants/routes';
import { t } from "@/i18n";
import { knowledgeArtifactTitleLabel } from '@/services/ai/knowledgeTaskLabels';
import { getKnowledgeTask } from '@/services/ai/knowledgeTasks';
import { subscribeGenerationQueue } from '@/services/knowledge/generationQueue';
import { knowledgeRepo } from '@/services/storage/knowledgeRepo';
import { useLibraryStore } from '@/stores/useLibraryStore';
import type { Book, KnowledgeArtifact, MindmapNodeData } from '@/types';
import { booksHavingKind } from '@/utils/crossBookGraph';
const KIND_LABELS: Record<KnowledgeArtifact['type'], string> = {
    'character-graph': t('人物图谱'),
    'concept-graph': t('概念图谱'),
    mindmap: t('思维导图'),
    glossary: t('术语卡'),
    'paper-brief': t('速览卡'),
    'story-beats': t('叙事节拍'),
    'chapter-summary': t('章节总结'),
};
function artifactMeta(artifact: KnowledgeArtifact, book?: Book): string {
    const parts: string[] = [];
    if (artifact.type === 'character-graph' || artifact.type === 'concept-graph') {
        const graph = artifact.data as {
            nodes?: unknown[];
            edges?: unknown[];
        };
        const entity = artifact.type === 'concept-graph' ? t('概念') : t('人物');
        parts.push(t('{{arg1}} {{entity}} · {{arg2}} 关系', { arg1: graph.nodes?.length ?? 0, entity: entity, arg2: graph.edges?.length ?? 0 }));
    }
    else if (artifact.type === 'mindmap') {
        const countNodes = (node: MindmapNodeData): number =>
            1 + (node.children ?? []).reduce((sum, child) => sum + countNodes(child), 0);
        parts.push(t('{{arg1}} 节点', { arg1: countNodes(artifact.data as MindmapNodeData) }));
    }
    else if (artifact.type === 'glossary') {
        const glossary = artifact.data as {
            terms?: unknown[];
        };
        parts.push(t('{{arg1}} 术语', { arg1: glossary.terms?.length ?? 0 }));
    }
    else if (artifact.type === 'paper-brief') {
        const brief = artifact.data as {
            contributions?: unknown[];
            limitations?: unknown[];
        };
        parts.push(t('{{arg1}} 贡献 · {{arg2}} 局限', { arg1: brief.contributions?.length ?? 0, arg2: brief.limitations?.length ?? 0 }));
    }
    else if (artifact.type === 'story-beats') {
        const beats = artifact.data as {
            beats?: unknown[];
        };
        parts.push(t('{{arg1}} 节拍', { arg1: beats.beats?.length ?? 0 }));
    }
    else if (artifact.type === 'chapter-summary') {
        const summary = artifact.data as {
            sections?: { points?: unknown[] }[];
        };
        const points = summary.sections?.reduce((sum, section) => sum + (section.points?.length ?? 0), 0) ?? 0;
        parts.push(t('{{arg1}} 要点', { arg1: points }));
    }
    if (artifact.meta?.chapterCount)
        // PDF 的「章」实为页：与查看器/档案卡同一口径，学术读者按页码找内容
        parts.push(book?.format === 'pdf'
            ? t('覆盖 {{arg1}} 页', { arg1: artifact.meta.chapterCount })
            : t('覆盖 {{arg1}} 章', { arg1: artifact.meta.chapterCount }));
    // 短日期（9/12）：移动端卡片元信息一行放得下，不再被截断
    parts.push(new Date(artifact.updatedAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }));
    return parts.join(' · ');
}
/** 全局知识库（主菜单直达）：跨书聚合全部 AI 知识产物——
 *  知识件本随书走（档案卡生成），这里给它们一张馆藏总目。 */
export const KnowledgeHubPage: React.FC = () => {
    const navigate = useNavigate();
    const { books, loadBooks } = useLibraryStore();
    const [artifacts, setArtifacts] = useState<KnowledgeArtifact[] | null>(null);
    useEffect(() => {
        loadBooks();
        let cancelled = false;
        const refresh = () => {
            knowledgeRepo.getAll().then((all) => {
                if (!cancelled)
                    setArtifacts(all);
            });
        };
        refresh();
        // 后台队列在别处落库（用户可能正停在别的书/别的页面）：任务成功即刷新，
        // 新知识件当场出现在总目，不等重进页面
        const unsubscribe = subscribeGenerationQueue((event) => {
            if (event.type === 'settled' && event.ok)
                refresh();
        });
        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [loadBooks]);
    const bookById = useMemo(() => new Map(books.map((b) => [b.id, b])), [books]);
    // 按书分组，书按最新产物排序；书内产物新者在前
    const groups = useMemo(() => {
        if (!artifacts)
            return [];
        const byBook = new Map<string, KnowledgeArtifact[]>();
        for (const artifact of artifacts) {
            const list = byBook.get(artifact.bookId) ?? [];
            list.push(artifact);
            byBook.set(artifact.bookId, list);
        }
        return [...byBook.entries()]
            .map(([bookId, list]) => ({
            bookId,
            book: bookById.get(bookId),
            artifacts: list.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
        }))
            .sort((a, b) => new Date(b.artifacts[0].updatedAt).getTime() -
            new Date(a.artifacts[0].updatedAt).getTime());
    }, [artifacts, bookById]);
    const total = artifacts?.length ?? 0;
    // 跨书图谱入口：至少两本书有同类知识件才亮（否则是死路）
    const atlasAvailable = useMemo(() => {
        if (!artifacts)
            return false;
        const live = artifacts.filter((a) => bookById.has(a.bookId));
        return (booksHavingKind(live, 'character-graph').length >= 2 ||
            booksHavingKind(live, 'concept-graph').length >= 2 ||
            booksHavingKind(live, 'glossary').length >= 2);
    }, [artifacts, bookById]);
    return (<div className="mx-auto max-w-3xl px-4 pt-3">
      {/* 页名由顶栏承载；不放页内标题与引导文案，保持列表直达 */}

      {/* 知识库的两张活口：问藏书（活问活答）+ 跨书图谱（同名实体并网） */}
      <div className={`mb-5 grid gap-2 ${atlasAvailable ? 'sm:grid-cols-2' : ''}`}>
        <button type="button" className="flex w-full items-center gap-3 rounded-card border border-primary/40 bg-primary/5 p-3 text-left transition-colors hover:bg-primary/10" onClick={() => navigate(askPath())}>
          <span className="material-symbols-outlined text-[22px] text-primary" style={{ fontVariationSettings: "'FILL' 1" }}>
            psychology_alt
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-label text-label-md text-primary">{COPY.askLibrary.pageName}</span>
          <span className="mt-0.5 block font-label text-label-sm text-on-surface-variant truncate">
            {COPY.askLibrary.pageHint}
          </span>
        </span>
        <span className="material-symbols-outlined text-icon-md text-on-surface-variant">chevron_right</span>
        </button>

        {atlasAvailable && (<button type="button" className="card-link flex w-full items-center gap-3 p-3" onClick={() => navigate(atlasPath())}>
            <span className="material-symbols-outlined text-[22px] text-primary" style={{ fontVariationSettings: "'FILL' 1" }}>
              hub
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-label text-label-md text-primary">{COPY.atlas.pageName}</span>
              <span className="mt-0.5 block font-label text-label-sm text-on-surface-variant truncate">
                {COPY.atlas.pageHint}
              </span>
            </span>
            <span className="material-symbols-outlined text-icon-md text-on-surface-variant">chevron_right</span>
          </button>)}
      </div>

      {artifacts !== null && total === 0 && (<div className="rounded-card border border-outline-variant bg-surface-container-low p-8 text-center">
          <span className="material-symbols-outlined text-[44px] text-on-surface-faint">psychology</span>
          <p className="font-label text-label-lg text-on-surface-variant mt-3">{t('馆藏知识件还空着')}</p>
          <p className="font-label text-label-sm text-on-surface-faint mt-1">{t('到书籍档案卡的「知识库」区块，先在设置里配好 AI 服务再生成')}</p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button type="button" className="btn-seal px-5 py-2" onClick={() => navigate(ROUTES.LIBRARY)}>{t('去书库挑一本书')}</button>
            <button type="button" className="btn-secondary px-4 py-2" onClick={() => navigate(settingsPath('ai'))}>{t('去配置 AI 服务')}</button>
          </div>
        </div>)}

      {groups.map(({ bookId, book, artifacts: list }) => (<section key={bookId} className="mb-5">
          <div className="mb-1.5 flex items-baseline gap-2">
            <h2 className="font-display text-title-sm text-on-surface truncate">
              {book?.title ?? t('已删书籍')}
            </h2>
            <span className="font-mono text-label-xs text-on-surface-faint flex-shrink-0">
              {list.length}{t('件')}</span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {list.map((artifact) => {
                const task = getKnowledgeTask(artifact.type);
                return (<button key={artifact.id} type="button" className="card-link flex items-start gap-2.5 p-3 active:bg-surface-container" onClick={() => navigate(knowledgePath(bookId, artifact.id))}>
                  <span className="material-symbols-outlined text-icon-md text-primary mt-0.5">
                    {task.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 font-label text-label-md text-on-surface truncate">
                        {knowledgeArtifactTitleLabel(artifact.type)}
                      </span>
                      <span className="font-label text-label-xs text-on-surface-faint flex-shrink-0 rounded-full border border-outline-variant px-1.5 leading-4">
                        {KIND_LABELS[artifact.type]}
                      </span>
                    </span>
                    <span className="mt-0.5 block font-mono text-label-xs text-on-surface-variant truncate">
                      {artifactMeta(artifact, book)}
                    </span>
                  </span>
                </button>);
            })}
          </div>
        </section>))}

        {/* AI 生成内容反馈通道（Google Play「AI-generated content」政策要求；设置-关于有同款入口） */}
        <p className="mt-2 mb-2 text-center font-label text-label-sm text-on-surface-faint">
          <a className="underline" href={AI_CONTENT_REPORT_URL} target="_blank" rel="noreferrer">
            {t('AI 生成内容有问题或令人不适？点此反馈')}
          </a>
        </p>
    </div>);
};
export default KnowledgeHubPage;
