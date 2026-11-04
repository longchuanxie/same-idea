/**
 * 知识任务注册表：定义「从书本内容生成一种知识产物」的完整配方。
 *
 * 每个任务 = 元信息（UI 呈现）+ 分块提示词 + 片段解析 + 合并。
 * 新增产物类型（时间线/设定集/摘要…）时在此追加一个条目即可，
 * 数据层（knowledgeRepo）、Store（useKnowledgeStore）与页面均按注册表驱动。
 */

import type {
  ChapterSummaryData,
  CharacterGraphData,
  ContentKind,
  GlossaryData,
  GraphDetailLevel,
  KnowledgeArtifact,
  KnowledgeArtifactType,
  KnowledgeGenerationOptions,
  MindmapNodeData,
  PaperBriefData,
  StoryBeatsData,
} from '@/types'
import {
  isBeatsEmpty,
  isBriefEmpty,
  isSummaryEmpty,
  mergeBeats,
  mergeBriefs,
  mergeCharacterGraphs,
  mergeGlossary,
  mergeMindmapBranches,
  mergeSummaries,
  parseBeatsPartial,
  parseBriefPartial,
  parseGlossaryPartial,
  parseGraphPartial,
  parseMindmapPartial,
  parseSummaryPartial,
  type BeatsPartial,
  type GlossaryPartial,
  type GraphPartial,
  type InterimBeatsData,
  type InterimBriefData,
  type InterimGlossaryData,
  type InterimGraphData,
  type SummaryPartial,
} from '@/utils/knowledgeMerge'

export interface KnowledgeTaskChunkInput {
  bookTitle: string
  author?: string
  chunkLabel: string
  chunkText: string
  chunkIndex: number
  chunkTotal: number
  /** 内容视角：小说=人物情节 / 学术=论点术语（决定提示词侧重） */
  contentKind: ContentKind
  /** 图谱详细度（仅 character-graph 消费；core=只主要人物 / rich=含重要配角） */
  detail?: GraphDetailLevel
  /** 本片段是否为增量补充的新内容（提示词侧重"接续既有认知"） */
  incremental?: boolean
  /**
   * 前文片段已确认的实体称呼（仅图谱类任务消费）。
   * 注入提示词让后续片段沿用同一称呼（防「黛玉/林黛玉」跨块分裂），
   * 并允许关系端点回连这些早前实体（跨块关系不再因本块未列人物而被丢）。
   */
  knownNames?: string[]
}

export interface KnowledgeChatMessage {
  role: 'system' | 'user'
  content: string
}

/**
 * 知识产物配方。parsePartial/merge 的类型收窄内聚在各任务实现里，
 * 注册表对 Store 暴露统一形状（片段数据对外视为 unknown）。
 */
export interface KnowledgeTask {
  type: KnowledgeArtifactType
  /** UI 名称 */
  label: string
  /** Material Symbols 图标名 */
  icon: string
  /** 一句话说明（生成入口按钮副标） */
  hint: string
  /** 适用内容视角：小说=人物情节 / 学术=论点术语 */
  kinds: ContentKind[]
  /** 产物默认标题 */
  artifactTitle: string
  /**
   * 需要先圈定章节范围的任务（如章节总结）：点任务卡直接弹生成选项
   * （默认起止章模式）——「全书跑一遍」对该类产物既贵又非用户所求。
   */
  requireScope?: boolean
  /**
   * 语料模式：'chunks' 分块通读（默认，逐块分析后合并）；
   * 'digest' 全书骨架单块（全书视野任务：骨架即唯一 chunk，一次调用出全书结论）
   */
  corpusMode?: 'chunks' | 'digest'
  buildMessages(input: KnowledgeTaskChunkInput): KnowledgeChatMessage[]
  /** 解析单块回复；形状不对返回 null（该块作废）。knownNames 供图谱类放行跨块实体 */
  parsePartial(raw: unknown, knownNames?: string[]): unknown | null
  /** 合并全部有效片段为最终数据；base 为增量合并的基底（现有产物数据） */
  merge(bookTitle: string, partials: { label: string; data: unknown }[], base?: unknown): CharacterGraphData | MindmapNodeData | GlossaryData | PaperBriefData | StoryBeatsData | ChapterSummaryData
  /** 结果为空判断（空结果不落库，直接报「提不出」） */
  isEmpty(data: CharacterGraphData | MindmapNodeData | GlossaryData | PaperBriefData | StoryBeatsData | ChapterSummaryData): boolean
}

/** 提示词中分块正文注入上限（与 bookCorpus 分块粒度解耦：块 6k 字，注入 8k 余量） */
const PROMPT_TEXT_LIMIT_CHARS = 8000

const CHARACTER_SYSTEM_PROMPT = [
  '你是一位严谨的文学分析助手，任务是从书籍片段中提取人物与人物关系。',
  '只依据文本中明确出现或直接陈述的信息，不推测、不补充原作之外的知识。',
  '严格只输出一个 JSON 对象，不要输出任何解释、前后缀或代码围栏。',
].join('\n')

const CONCEPT_SYSTEM_PROMPT = [
  '你是一位严谨的学术阅读助手，任务是从书籍片段中提取核心概念与概念之间的关系。',
  '只依据文本中明确出现或直接陈述的信息，不推测、不补充原作之外的知识。',
  '严格只输出一个 JSON 对象，不要输出任何解释、前后缀或代码围栏。',
].join('\n')

const MINDMAP_SYSTEM_PROMPT = [
  '你是一位严谨的读书笔记助手，任务是把书籍片段整理成层次化大纲（思维导图分支）。',
  '只概括文本中出现的内容，按「主题 → 要点 → 细节」组织。',
  '严格只输出一个 JSON 对象，不要输出任何解释、前后缀或代码围栏。',
].join('\n')

function bookLine(input: KnowledgeTaskChunkInput): string {
  const authorPart = input.author ? `（作者：${input.author}）` : ''
  return `书名：《${input.bookTitle}》${authorPart}。本片段为全书第 ${input.chunkIndex + 1}/${input.chunkTotal} 部分。`
}

/** 实体提取类任务（人物图谱/概念图谱）的详细度要求：人物或概念的取舍上限 */
function detailRequirement(detail: KnowledgeTaskChunkInput['detail']): string {
  if (detail === 'core') return '- 只保留书中最核心的主实体（至多 8 个），一次性的次要实体不收'
  if (detail === 'rich') return '- 尽量完整地提取有明确信息的实体（至多 24 个），含重要的次要实体'
  return '- 只提取本片段中出场、被提及且有明确信息的实体，至多 15 个'
}

/** 跨块称呼一致性提示：前文已确认的实体名单（保持全书同一实体同一叫法） */
function knownNamesRequirement(knownNames: string[] | undefined, entityLabel: '人物' | '概念'): string[] {
  if (!knownNames || knownNames.length === 0) return []
  return [
    `此前片段已确认的${entityLabel}：${knownNames.join('、')}。`,
    `同一${entityLabel}再次出现时必须沿用上述称呼，不要换叫法、不要用简称或全称的另一种写法；`,
    `本片段新出现的${entityLabel}与上述${entityLabel}有直接互动时，关系两端可以直接使用上述称呼。`,
  ]
}

const characterGraphTask: KnowledgeTask = {
  type: 'character-graph',
  label: '人物关系图谱',
  icon: 'hub',
  hint: '出场人物、身份与彼此关系，一图看全',
  kinds: ['fiction'],
  artifactTitle: '人物关系图谱',
  buildMessages: (input) => [
    { role: 'system', content: CHARACTER_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        bookLine(input),
        '',
        '请从下面的片段中提取出场人物与人物关系，输出 JSON：',
        '{"characters":[{"name":"人物名（用原文最常用称呼）","role":"身份或阵营（≤20字）","description":"一句话小传（≤60字）"}],"relationships":[{"source":"人物A","target":"人物B","relation":"关系（师徒/恋人/父子/敌对等，2-8字）","description":"依据（≤40字）","evidence":"支撑该关系的原文短句（从片段正文逐字摘录，≤30字）"}]}',
        '要求：',
        // 详细度决定人物取舍（用户对图谱"看主次"的核心诉求）
        detailRequirement(input.detail),
        ...knownNamesRequirement(input.knownNames, '人物'),
        '- 关系只记录有直接互动或文本明确陈述的，两端人物必须在 characters 里',
        '- evidence 必须逐字摘自片段正文，不要改写、不要翻译、不要自行补全',
        '- 没有人物关系时 relationships 可为空数组，但 characters 给出出场人物',
        '',
        '片段正文：',
        input.chunkText.slice(0, PROMPT_TEXT_LIMIT_CHARS),
      ].join('\n'),
    },
  ],
  parsePartial: (raw, knownNames) => parseGraphPartial(raw, knownNames),
  merge: (_bookTitle, partials, base) =>
    mergeCharacterGraphs(
      partials.map((partial) => partial.data as GraphPartial),
      base as InterimGraphData | undefined,
      // 小说人物开别名归并：黛玉/林黛玉这类子集称呼收敛为同一节点
      { mergeAliases: true }
    ),
  isEmpty: (data) => {
    const graph = data as CharacterGraphData
    return graph.nodes.length === 0 || graph.edges.length === 0
  },
}

/** 概念关系图谱：学术读者的"人物图谱"——概念为点、上位/组成/依赖/对比为边，证据回原文 */
const conceptGraphTask: KnowledgeTask = {
  type: 'concept-graph',
  label: '概念关系图谱',
  icon: 'share',
  hint: '概念织成网络：上位、组成、依赖与对比，一点回原文',
  kinds: ['academic'],
  artifactTitle: '概念关系图谱',
  buildMessages: (input) => [
    { role: 'system', content: CONCEPT_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        bookLine(input),
        '',
        '请从下面的片段中提取核心概念与概念之间的关系，输出 JSON：',
        '{"characters":[{"name":"概念名（用书中原文用词）","role":"概念类别（机制/模型/度量/方法/现象等，≤12字）","description":"一句话解释（≤60字）"}],"relationships":[{"source":"概念A","target":"概念B","relation":"关系类型（上位/组成/依赖/对比/相关，2-4字）","description":"关系说明（≤40字）","evidence":"支撑该关系的原文短句（从片段正文逐字摘录，≤30字）"}]}',
        '要求：',
        detailRequirement(input.detail),
        ...knownNamesRequirement(input.knownNames, '概念'),
        '- 关系必须有文本依据，两端概念必须在 characters 里；is-a 用「上位」、part-of 用「组成」、依赖/前提用「依赖」、对照用「对比」',
        '- evidence 必须逐字摘自片段正文，不要改写、不要翻译、不要自行补全',
        '- 没有明确概念关系时 relationships 可为空数组，但 characters 给出核心概念',
        '',
        '片段正文：',
        input.chunkText.slice(0, PROMPT_TEXT_LIMIT_CHARS),
      ].join('\n'),
    },
  ],
  // 概念图与人物图同构：解析/合并直接复用图谱机械（人名归一化即概念名归一化）；
  // 跨块称呼一致性同样受益，但不开别名归并（子集概念是上下位层级，不是同一概念）
  parsePartial: (raw, knownNames) => parseGraphPartial(raw, knownNames),
  merge: (_bookTitle, partials, base) =>
    mergeCharacterGraphs(
      partials.map((partial) => partial.data as GraphPartial),
      base as InterimGraphData | undefined
    ),
  isEmpty: (data) => {
    const graph = data as CharacterGraphData
    return graph.nodes.length === 0 || graph.edges.length === 0
  },
}

const mindmapTask: KnowledgeTask = {
  type: 'mindmap',
  label: '全书思维导图',
  icon: 'account_tree',
  hint: '情节、人物与设定织成的层次大纲',
  kinds: ['fiction', 'academic'],
  artifactTitle: '全书思维导图',
  buildMessages: (input) => [
    { role: 'system', content: MINDMAP_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `${bookLine(input)}（${input.chunkLabel}）`,
        '',
        '请把下面的片段整理成思维导图分支，输出 JSON：',
        '{"title":"本部分主题（≤14字）","children":[{"title":"要点（≤14字）","detail":"一句话补充（≤40字，可省略）","children":[]}]}',
        '要求：',
        // 内容视角决定导图的「肉」：小说读者要情节回顾，学术读者要论证链条
        ...(input.contentKind === 'academic'
          ? [
              '- 层级不超过 3 层，每层至多 8 个子节点',
              '- 按「核心论点 → 分论点/论证 → 证据与方法」组织，呈现作者的推理链',
              '- 关键定义、实验/数据、反例与局限单独成枝',
            ]
          : [
              '- 层级不超过 3 层，每层至多 8 个子节点',
              '- 覆盖主要情节推进、关键人物动向、重要设定三类内容',
            ]),
        '- 节点标题使用短语，不要整句；叶子节点的 children 省略',
        '',
        '片段正文：',
        input.chunkText.slice(0, PROMPT_TEXT_LIMIT_CHARS),
      ].join('\n'),
    },
  ],
  parsePartial: (raw) => parseMindmapPartial(raw),
  merge: (bookTitle, partials, base) =>
    mergeMindmapBranches(
      bookTitle,
      partials.map((partial) => ({ label: partial.label, tree: partial.data as MindmapNodeData })),
      base as MindmapNodeData | undefined
    ),
  isEmpty: (data) => (data as MindmapNodeData).children?.length === 0,
}

const GLOSSARY_SYSTEM_PROMPT = [
  '你是一位严谨的学术阅读助手，任务是从书籍片段中提取关键概念与术语。',
  '只提取片段中正式出现或反复使用的概念，定义必须来自书中表述，不引入外部知识。',
  '严格只输出一个 JSON 对象，不要输出任何解释、前后缀或代码围栏。',
].join('\n')

const glossaryTask: KnowledgeTask = {
  type: 'glossary',
  label: '概念术语卡',
  icon: 'abc',
  hint: '关键概念与书内定义，一点回原文',
  kinds: ['academic'],
  artifactTitle: '概念术语卡',
  buildMessages: (input) => [
    { role: 'system', content: GLOSSARY_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `${bookLine(input)}（${input.chunkLabel}）`,
        '',
        '请从下面的片段中提取本书的关键概念与术语，输出 JSON：',
        '{"terms":[{"term":"术语（用书中原文用词）","definition":"书中给出的定义或解释（≤60字）","evidence":"定义所在的原文短句（从片段正文逐字摘录，≤30字）"}]}',
        '要求：',
        '- 只提取反复出现或首次被正式定义的概念，至多 12 个',
        '- definition 用书中的表述概括，不要外部知识',
        '- evidence 必须逐字摘自片段正文，不要改写',
        '',
        '片段正文：',
        input.chunkText.slice(0, PROMPT_TEXT_LIMIT_CHARS),
      ].join('\n'),
    },
  ],
  parsePartial: (raw) => parseGlossaryPartial(raw),
  merge: (_bookTitle, partials, base) =>
    mergeGlossary(partials.map((partial) => partial.data as GlossaryPartial), base as InterimGlossaryData | undefined),
  isEmpty: (data) => (data as GlossaryData).terms.length === 0,
}

/** 论文速览：研究型读者的读前分流与批判性阅读——自闭环，全部条目可回原文 */
const paperBriefTask: KnowledgeTask = {
  type: 'paper-brief',
  label: '论文速览与批判',
  icon: 'rate_review',
  hint: 'TL;DR、贡献强度、局限与审稿人问题——读完即带走',
  kinds: ['academic'],
  artifactTitle: '论文速览',
  buildMessages: (input) => [
    {
      role: 'system',
      content: [
        '你是一位严谨的学术评审助手，任务是为研究者生成论文速览与批判性阅读卡。',
        '只依据文本中明确出现或直接陈述的信息，不推测、不补充论文之外的知识（不引用外部文献、不编造实验数字）。',
        '严格只输出一个 JSON 对象，不要输出任何解释、前后缀或代码围栏。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        bookLine(input),
        '',
        '请阅读下面的片段，输出 JSON：',
        '{"tldr":"一句话速览：解决什么问题、用什么方法、结果强在哪（≤80字）","contributions":[{"point":"贡献点（≤50字）","strength":"支撑强度：experiment=有实验支撑/theory=有理论证明/partial=部分支撑/claim=仅声称","evidence":"支撑该贡献的原文短句（逐字摘录，≤30字）"}],"limitations":[{"point":"局限或软肋（≤50字），含论文自认的 limitation 与你依据文本指出的软肋","evidence":"依据的原文短句（逐字摘录，≤30字，可省略）"}],"questions":[{"question":"研究者视角的疑问（≤60字），如方法选择依据、基线公平性、泛化性","evidence":"疑问指向的原文短句（逐字摘录，≤30字，可省略）"}]}',
        '要求：',
        '- contributions 2-4 条，limitations 2-4 条，questions 2-4 条',
        '- evidence 必须逐字摘自片段正文，不要改写、不要翻译；找不到依据就省略该字段',
        '- limitations 要区分论文自认与文本可见的软肋，不要凭空质疑',
        '- questions 站在研究者/审稿人视角，问到方法与实验的关键决策上',
        '',
        '片段正文：',
        input.chunkText.slice(0, PROMPT_TEXT_LIMIT_CHARS),
      ].join('\n'),
    },
  ],
  parsePartial: (raw) => parseBriefPartial(raw),
  merge: (_bookTitle, partials, base) =>
    mergeBriefs(partials.map((partial) => partial.data as InterimBriefData), base as InterimBriefData | undefined),
  isEmpty: (data) => isBriefEmpty(data as PaperBriefData),
}

/** 叙事节拍：全书骨架单轮定位——「高潮在哪一章，直接看」的结构导航 */
const BEATS_SYSTEM_PROMPT = [
  '你是一位严谨的叙事结构分析助手，任务是从全书骨架中梳理叙事节拍。',
  '只依据骨架文本中明确呈现的信息，不推测、不补充原作之外的知识。',
  '严格只输出一个 JSON 对象，不要输出任何解释、前后缀或代码围栏。',
].join('\n')

const storyBeatsTask: KnowledgeTask = {
  type: 'story-beats',
  label: '叙事节拍',
  icon: 'graphic_eq',
  hint: '开篇、转折、高潮落在哪一章——长书的结构导航',
  kinds: ['fiction'],
  artifactTitle: '叙事节拍',
  corpusMode: 'digest',
  buildMessages: (input) => [
    { role: 'system', content: BEATS_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `${bookLine(input)}（${input.chunkLabel}）`,
        '',
        '请从下面的全书骨架中梳理叙事节拍，输出 JSON：',
        '{"beats":[{"role":"hook|inciting|rising|turn|midpoint|low|climax|resolution","title":"节拍标记事件（≤12字，具体事件名）","detail":"一句话说明（≤40字，可省略）","chapterIndex":0,"evidence":"支撑该节拍的骨架原文摘句（逐字摘录，≤30字，可省略）"}]}',
        '要求：',
        '- 每种 role 至多一条（rising 可至多 3 条），beats 总数 5-12 条',
        // 骨架行首是 1 起展示序号，模型最易在此错位——显式折算规则
        '- 骨架行首的「第N章」是 1 起展示序号；chapterIndex 一律填 N-1（0 起章序号）',
        '- role 语义：hook=开局悬念、inciting=打破日常的事件、rising=推进铺垫、turn=重大转折、midpoint=中点反转、low=最低谷、climax=最高潮、resolution=结局收束',
        '- 拿不准就用 rising；结构特殊套不进术语就选最接近的一档，不要硬套',
        '- evidence 逐字摘自骨架文本，不要改写、不要拼接',
        '',
        '全书骨架：',
        input.chunkText.slice(0, PROMPT_TEXT_LIMIT_CHARS),
      ].join('\n'),
    },
  ],
  parsePartial: (raw) => parseBeatsPartial(raw),
  merge: (_bookTitle, partials, base) =>
    mergeBeats(partials.map((partial) => partial.data as BeatsPartial), base as InterimBeatsData | undefined),
  isEmpty: (data) => isBeatsEmpty(data as StoryBeatsData),
}

/** 章节总结：指定起止章的剧情/论点回顾——追更补课、久别找回，圈哪段总结哪段 */
const SUMMARY_SYSTEM_PROMPT = [
  '你是一位严谨的读书助手，任务是为读者总结书籍片段的关键内容。',
  '只依据给定文本总结，不推测后续剧情、不引入文本之外的知识。',
  '严格只输出一个 JSON 对象，不要输出任何解释、前后缀或代码围栏。',
].join('\n')

const chapterSummaryTask: KnowledgeTask = {
  type: 'chapter-summary',
  label: '章节总结',
  icon: 'summarize',
  hint: '圈定起止章的剧情/论点回顾——追更补课、久别找回',
  kinds: ['fiction', 'academic'],
  artifactTitle: '章节总结',
  // 总结的对象是「读者圈定的那段」：默认必须选范围，全书跑一遍既贵又非所求
  requireScope: true,
  buildMessages: (input) => [
    { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `${bookLine(input)}（${input.chunkLabel}）`,
        '',
        '请总结下面的片段，输出 JSON：',
        '{"points":["关键情节或论点（每条≤40字，按发生/论述顺序）"],"closing":"这段结束时人物处境或论证落点（≤30字，可省略）"}',
        '要求：',
        // 内容视角决定「总结什么」：小说读者要情节回顾，学术读者要论证推进
        ...(input.contentKind === 'academic'
          ? [
              '- points 概括论点推进：核心主张、关键论证、重要证据与转折，至多 5 条',
              '- closing 点明这段论述落到哪一步',
            ]
          : [
              '- points 概括情节推进：转折、人物动向、影响理解的新设定，至多 5 条',
              '- closing 是这段结束时的场景与悬念，不剧透后文',
            ]),
        '- 不虚构文本中没有的内容，不写「本章讲述了」这类空话',
        '',
        '片段正文：',
        input.chunkText.slice(0, PROMPT_TEXT_LIMIT_CHARS),
      ].join('\n'),
    },
  ],
  parsePartial: (raw) => parseSummaryPartial(raw),
  merge: (_bookTitle, partials, base) =>
    mergeSummaries(partials.map((partial) => partial as { label: string; data: SummaryPartial }), base as ChapterSummaryData | undefined),
  isEmpty: (data) => isSummaryEmpty(data as ChapterSummaryData),
}

/** 注册表：新产物类型在此追加 */
export const KNOWLEDGE_TASKS: Record<KnowledgeArtifactType, KnowledgeTask> = {
  'character-graph': characterGraphTask,
  'paper-brief': paperBriefTask,
  'concept-graph': conceptGraphTask,
  mindmap: mindmapTask,
  glossary: glossaryTask,
  'story-beats': storyBeatsTask,
  'chapter-summary': chapterSummaryTask,
}

export function getKnowledgeTask(type: KnowledgeArtifactType): KnowledgeTask {
  return KNOWLEDGE_TASKS[type]
}

/**
 * 重新生成时沿用的选项（任务卡 ↻ 与查看器「重新生成」的唯一真源）：
 * 范围件仍是原范围——不悄悄升级成全书，既符合预期也省 token；
 * 全书件不带选项（增量/详细度不在重生成路径上复用，需要时走 tune）。
 */
export function regenerateOptionsFor(
  artifact: Pick<KnowledgeArtifact, 'meta'> | undefined
): KnowledgeGenerationOptions | undefined {
  return artifact?.meta?.scope ? { scope: artifact.meta.scope } : undefined
}

/** 某内容视角下可生成的任务（学术书不摆人物图谱，小说书不摆术语卡） */
export function getKnowledgeTasksForKind(kind: ContentKind): KnowledgeTask[] {
  return Object.values(KNOWLEDGE_TASKS).filter((task) => task.kinds.includes(kind))
}
