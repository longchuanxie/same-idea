# 商店文案与素材（Store listing）

> 字数硬限：App name ≤30 字符；Short description ≤80 字符；Full description ≤4000 字符。
> 下面 zh 版为主店（默认语言 zh-CN），en 版为英文店（可直接复用作 en/zh-TW/ja/ko 店的起点）。

## App name

- zh-CN：`Kuro Reader 私人图书馆`（13 字符）
- en：`Kuro Reader: Books & Comics`（27 字符）

## Short description（≤80）

- zh-CN：`本地优先的漫画/文本/PDF 阅读器：书架·批注·摘抄墙·听书·知识库，数据不出设备`（约 38 字）
- en：`Local-first reader for comics, books & PDF — notes, TTS, AI study aids. No data leaves your device.`

## Full description

### zh-CN（约 900 字）

```
Kuro Reader 是一座只属于你的私人图书馆——漫画、文本、PDF 统一收藏，本地优先，你的书只存在你的设备上。

【核心阅读】
· 漫画：ZIP/CBZ、RAR/CBR，条漫/页漫双模式，自适应缩放与双页阅读
· 文本：TXT / Markdown / EPUB，EPUB 还可切换「原版式」保真渲染（作者排版/表格/SVG 全保留）
· PDF 文档阅读
· 阅读进度、阅读模式、主题按书记忆；竖排书写（vertical-rl）支持
· TTS 听书：系统语音 / 端内神经语音 / 自建 Piper 服务三路引擎，息屏不断流
· 手势密码应用锁，保护阅读隐私

【手记 · 知识采集】
· 划线/批注分离：水彩笔、下划线、波浪线三种笔触，锚点稳定
· 摘抄墙：跨书聚合、检索、标签筛选，一键回到原句
· 书内全文检索；单书与整墙 Markdown 导出（Obsidian/Notion 兼容）
· 阅读统计：日历热力图、每日目标、连续达标

【知识库（BYOK，自带 AI Key）】
· 章节总结、人物图谱、概念图谱、术语卡、思维导图、叙事节拍
· 连接你自己信任的 AI 服务，书籍内容直发你配置的端点，开发者不经手任何数据
· 生成任务后台运行，进度通知实时可见

【内容管理】
· 本地压缩包导入、多文件合并、文件夹批量导入
· WebDAV / FTP / OPDS 云端来源；WebDAV 多端同步（进度/批注/书签/统计）
· 标签、收藏、子书库分类管理

【隐私承诺】
无广告、无追踪、无账号。除你自己配置的服务器与 AI 端点外，应用不与任何服务器通信。详见隐私政策。
```

### en

```
Kuro Reader is a private library that belongs to you alone — comics, books and PDF in one local-first app. Your library lives only on your device.

CORE READING
· Comics: ZIP/CBZ, RAR/CBR — webtoon & paged modes, zoom fit, two-page spread
· Text: TXT / Markdown / EPUB, plus a faithful "original layout" mode that preserves publisher typography, tables and SVG
· PDF documents
· Progress, mode and theme remembered per book; vertical writing (vertical-rl) supported
· Read-aloud (TTS): system voice, on-device neural voice, or your own Piper server — keeps playing with the screen off
· Gesture lock to protect your reading privacy

NOTES & HIGHLIGHTS
· Highlights and notes kept separate: three stroke styles with stable anchors that survive re-layout
· Excerpt wall: cross-book aggregation, search, tag filters, jump back to the exact sentence
· Full-text in-book search; Markdown export for single books or the whole wall (Obsidian/Notion friendly)
· Reading stats: calendar heatmap, daily goals, streaks

KNOWLEDGE BASE (bring your own AI key)
· Chapter summaries, character & concept graphs, glossaries, mindmaps, story beats
· Connects to the AI endpoint YOU configure — book content goes directly from your device to your endpoint; the developer never sees it
· Generation runs in the background with live progress notifications

LIBRARY MANAGEMENT
· Local archive import, multi-file merge, batch folder import
· WebDAV / FTP / OPDS sources; WebDAV sync across devices (progress, notes, bookmarks, stats)
· Tags, favorites, sub-libraries

PRIVACY
No ads, no tracking, no accounts. Apart from servers and AI endpoints you configure yourself, the app talks to no one. See our privacy policy for details.
```

## 分类与标签

- App category：**Books & Reference**
- Tags（最多 5）：`comic reader`、`manga`、`epub reader`、`reading`、`pdf`

## 图形素材

| 素材 | 规格 | 状态 |
|---|---|---|
| App icon | 512×512 PNG ≤1MB，全出血方形（勿透明/圆角） | ✅ `assets/icon-512.png`（由 docs/icon.svg 方角化渲染） |
| Feature graphic | 1024×500 PNG/JPEG | ✅ `assets/feature-graphic.png` |
| Phone screenshots | 至少 2 张，建议 4–8，边长 320–3840，PNG/JPEG | ⚠️ 复用 `docs/screenshots/demo-*.png` 13 张（建议发布前用 v1.37 界面重截：首页/书库/文本阅读+批注/漫画/摘抄墙/统计/知识库） |
| 7/10 寸平板截图 | 可选 | 暂缺，非阻断 |

> 截图不得含「Beta」「测试」字样、不得引用设备品牌、不得有 Play 之外商店的按钮。

## 联系方式（Console 必填）

- Email：填你的公开邮箱（必填项）
- Website（可选）：仓库或下载页 URL
- Phone（可选）：可留空
