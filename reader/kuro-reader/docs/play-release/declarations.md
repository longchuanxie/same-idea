# Play Console 申报材料（App content 各表单）

## 1. Privacy policy（隐私政策）

- URL 填：`https://github.com/longchuanxie/same-idea/blob/main/reader/kuro-reader/docs/privacy.html`
  （合入 main 后即生效的公开直链；若启用 GitHub Pages，换正式域名并同步改 `src/constants/externalLinks.ts`）
- 政策内容与 Data safety 的对应关系见 [data-safety.md](data-safety.md) 末表。

## 2. Foreground service permissions（前台服务申报）

> Console 位置：Policy → App content → Foreground service permissions。
> 上传含 FGS 权限的 AAB 后才会出现该表单。每种类型需：用途说明（英文填写）+ 演示视频链接。

### mediaPlayback（听书后台保活）

- Which feature uses this permission:
  `Read-aloud (TTS) playback of the user's own imported books. The mediaPlayback foreground service keeps playback alive and shows an ongoing media notification when the user locks the screen or backgrounds the app while listening.`
- Is the feature core to the app: `Yes`（听书是核心功能之一）
- How does the user trigger it: `The service starts only when the user explicitly taps play in the reader's read-aloud controls while the app is in the foreground.`

**演示视频（已录制成片，见 [videos/](videos/)）：**

- `fgs-mediaplayback-demo.mp4`（约 60 秒，竖屏）：打开一本书 → 点听书起播（控制条与常驻媒体通知出现）→ 回桌面 → 下拉通知栏展示 ONGOING 媒体通知（书名/正在朗读·章节）→ 点通知回到应用 → 息屏约 10 秒（后台持续播放）→ 亮屏解锁再展示通知仍在 → 停止听书，通知随服务撤场消失。
- `fgs-datasync-demo.mp4`（约 55 秒，竖屏）：书籍详情页 → 人物关系图谱生成表单（全书模式）→ 点开始生成 → 回桌面 → 下拉通知栏展示「Generating 人物关系图谱 · 《书名》 0/3 chunks」进度通知 → **点通知回到应用**（继续在应用内看到进度推进）→ 生成完成任务卡翻转为 Generated → 打开图谱产物页（人物节点与关系边）。

提交流程：两段视频上传 YouTube（非公开/Unlisted），把链接填入 Console 申报表即可。录制要点已验证：进度通知可点回应用（GenerationKeepAliveService 已补 contentIntent）；听书/生成服务均不会因后台 start 竞态崩溃（双插件已加兜底与回前台补投）。

### dataSync（知识库生成后台保活）

- Which feature uses this permission:
  `Optional AI knowledge-base generation (summaries, character graphs, glossaries) over the user's own imported book content, using an AI endpoint the user configures. The dataSync foreground service shows generation progress in a notification and lets long-running generation continue when the app goes to background.`
- Is the feature core to the app: `No, it is an optional feature`（如实：核心是阅读本体）
- How does the user trigger it: `Only when the user explicitly starts a knowledge-base generation task from a book's detail page; the app never starts it on its own.`

**演示视频**：已成片 `fgs-datasync-demo.mp4`（内容与提交流程见上方 mediaPlayback 小节的「演示视频」说明）。

## 3. AI-generated content（AI 生成内容政策合规说明）

已内置反馈通道（政策硬性要求）：
- 入口 1：知识库中枢页底部「AI 生成内容有问题或令人不适？点此反馈」；
- 入口 2：设置 → 关于 → 「报告 AI 生成内容」。
- 均跳转 GitHub issue 模板（`src/constants/externalLinks.ts` 单点维护）。
- 内容边界：AI 仅处理用户自导入书籍并仅输出给本人，无公共分发/社区；审核若问询按此口径回复。

## 4. Content rating questionnaire（内容分级问卷建议答案）

| 问题 | 答案 | 备注 |
|---|---|---|
| App 类别 | Tool / Utility（工具类阅读器） | 无暴力/色情等内建内容 |
| 是否共享用户生成内容（UGC 社区） | **否** | 手记/批注仅本地存储，无任何分享/社区功能 |
| 是否允许用户互动 | 否 | 无聊天/评论 |
| 是否含数字购物 | 否 | 无内购无支付 |
| 是否含赌博 | 否 | |
| 是否收集个人信息用于广告等 | 否 | 见 Data safety |
| AI 生成内容 | 按问卷如实勾选「提供生成式 AI 功能」及安全措施 | 反馈入口已具备 |

预期分级：**Everyone**（或 ESRB 等价最低级）。

## 5. Target audience（目标受众）

- 年龄段勾选：13+（不含 13 岁以下；不定向儿童，避免 Families 政策额外义务）。
- 是否无意面向儿童：按勾选确认。

## 6. Ads / In-app purchases / 其他

- Contains ads：**No**（无任何广告 SDK）。
- In-app purchases：无（Console 在未接商品时无此项）。
- News app / Government app / Financial features / Health features / COVID-19：全部 No。
- App access（功能受限声明）：All functionality is accessible（无登录/受限区）。
- Selectively no declarations：无需。

## 7. Account deletion

- 选：**App does not support account creation**（本地优先，无账号体系；IAP/邮箱登录均不存在）。

## 8. 商店语言

- 默认语言 zh-CN；可加 en、zh-TW、ja、ko 翻译（文案见 [store-listing.md](store-listing.md)，应用本身已五语内置 + localeConfig 登记）。
