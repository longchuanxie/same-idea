import { t } from '@/i18n';
import type { KnowledgeArtifactType } from '@/types';

/**
 * 知识任务文案的 UI 显示层出口（i18n 裁定补齐 2026-10-25）。
 *
 * 注册表（knowledgeTasks.ts）的 label/hint/artifactTitle 是提示词组装与持久化
 * 数据的一部分，保持 zh 原文不随语言变；一切「显示给人看」的场景（任务卡、生成
 * 表单、通知、搜索/中枢列表）改走本模块——字面量 t() 保证 key 能被
 * collect-i18n-keys 扫描收集，调用时求值保证语言切换（reload）后即时生效。
 */

/** 任务名（任务卡/表单标题/通知/搜索位） */
export function knowledgeTaskLabel(type: KnowledgeArtifactType): string {
  switch (type) {
    case 'character-graph':
      return t('人物关系图谱');
    case 'concept-graph':
      return t('概念关系图谱');
    case 'mindmap':
      return t('全书思维导图');
    case 'glossary':
      return t('概念术语卡');
    case 'paper-brief':
      return t('论文速览与批判');
    case 'story-beats':
      return t('叙事节拍');
    case 'chapter-summary':
      return t('章节总结');
  }
}

/** 任务提示语（任务卡副文案） */
export function knowledgeTaskHint(type: KnowledgeArtifactType): string {
  switch (type) {
    case 'character-graph':
      return t('出场人物、身份与彼此关系，一图看全');
    case 'concept-graph':
      return t('概念织成网络：上位、组成、依赖与对比，一点回原文');
    case 'mindmap':
      return t('情节、人物与设定织成的层次大纲');
    case 'glossary':
      return t('关键概念与书内定义，一点回原文');
    case 'paper-brief':
      return t('TL;DR、贡献强度、局限与审稿人问题——读完即带走');
    case 'story-beats':
      return t('开篇、转折、高潮落在哪一章——长书的结构导航');
    case 'chapter-summary':
      return t('圈定起止章的剧情/论点回顾——追更补课、久别找回');
  }
}

/** 产物名：落库（generationRunner）仍写注册表原文保证存储稳定，显示位用本函数 */
export function knowledgeArtifactTitleLabel(type: KnowledgeArtifactType): string {
  switch (type) {
    case 'character-graph':
      return t('人物关系图谱');
    case 'concept-graph':
      return t('概念关系图谱');
    case 'mindmap':
      return t('全书思维导图');
    case 'glossary':
      return t('概念术语卡');
    case 'paper-brief':
      return t('论文速览');
    case 'story-beats':
      return t('叙事节拍');
    case 'chapter-summary':
      return t('章节总结');
  }
}
