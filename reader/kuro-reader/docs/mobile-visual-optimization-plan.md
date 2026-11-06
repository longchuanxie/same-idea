# UI 风格统一与移动端视觉优化方案（kuro-reader）

> 落款：2026-11-06 ｜ 分支 comics（行号以当日工作区为准，含未提交修改；后续合入前按 diff 重新核对）
> 上游：[docs/design-tokens.md](design-tokens.md)（UI 唯一裁定书）；旧上游 [docs/UI_REDESIGN_PROPOSAL.md](UI_REDESIGN_PROPOSAL.md)（关系见 §2.3）
> 验证基线：本次动笔前实跑 `node scripts/check-tokens.mjs` → 「✓ 令牌守卫通过」EXIT=0；`npm run lint` 三关 = eslint + check-tokens + check-i18n（package.json:9）。**审计对象是在这道绿闸之下存活的大面积风格不一致**——守卫只拦 6 条直查令牌字面量的规则（check-tokens.mjs:14-21），本文主题全部是闸外地带。
> 规模口径：§1 各规模数字为 2026-11-06 grep 实测基线（非测试文件）；WP2 扩编守卫落地时，**以守卫实跑输出为准重建 §1 规模表与 §4 挂账清单**，本文数字是下限参考而非终值。

---

## 1. 现状审计结论

口径：每个主题列代表点位（`path:line`，均经读码核实，规模数字来自本次实跑的 grep 全量统计）；severity 沿用审计分级；每主题标注归属工作包。

### 主题 A ｜ 圆角与投影档位出域，守卫闸外放行（shape·high → WP1/WP2）

裁定书 §0.5（design-tokens.md:24）与 §3 角色表（:138-143）只认 `full/card(6px)/lg(8px)/card-lg(10px)` 四档且明言「不新造」；守卫只拦 `rounded-(xl|2xl|3xl)`（check-tokens.mjs:17）。实测（`grep -rhoE '\brounded[-a-zA-Z0-9]*' src --include=*.tsx`）：

| 表外写法 | 处数 | 代表点位 |
|---|---|---|
| 裸 `rounded`（4px） | 47 | FormatBadge.tsx:39（格式章）、BottomNavBar.tsx:61（底栏导航项）、src/components/layouts/DesktopSideBar.tsx:98,119,150,179（侧栏行项）、Import/index.tsx:418 等 |
| `rounded-sm`（2px） | 8 | SubLibrary/index.tsx:302、Home/index.tsx:606、Library/index.tsx:680,1001（小书封） |
| `rounded-md` | 4 | AnnotationPopup.tsx:79,90,99、AnnotationDetailModal.tsx:92（全库孤族别名） |
| 单角 `-l-sm/-b-sm/-br-sm` | 3 | Ask/index.tsx:210 气泡 `rounded-br-sm` 等 |
| 任意值 `rounded-[2px]` | 1 | PdfTextLayerOverlay.tsx:130 |

共约 63 处把四档静默扩成 7 档，守卫全放行（实跑 EXIT=0 复证）。投影同病：MarkdownCodeBlock.tsx:282 Mermaid 缩放浮条用 `shadow-sm`（§3 :145 明定 shadow-sm 仅 kbd 排版装饰，应属 shadow-paper-up）；Library/index.tsx:780 书签角标 `drop-shadow-sm`（三档体系外的 drop-shadow 族）；守卫只拦 `shadow-(md|lg|xl|2xl)`（:18），两者漏网。
**根因**：档值清单有了，但高频语义（书封缩略图/导航行项/格式章/对话气泡）没钉死唯一档，守卫也没兜住表外写法。→ 需先用户裁定（裁定项 A/B），再收编+扩闸。任意值 `rounded-[2px]`（PdfTextLayerOverlay.tsx:130 选区覆盖层）随裁定项 A 一并定档或 §5 立项，收编归属 WP4.11（否则挂账永挂）。

### 主题 B ｜ 同语义元素跨页多方言：书封缩略图（shape·high → WP4）

「书封缩略图」一种元素三种圆角并存，且 `BookCoverImage.tsx` 原子不持形（只透传 className）：

- 直角（无 rounded）：Library/index.tsx:545,763、Search/index.tsx:294
- 2px：SubLibrary/index.tsx:302、Home/index.tsx:606,362、Library/index.tsx:680,1001
- 4px：BookDetail/index.tsx:281,286,289

§3 角色表无「缩略图」条目（grep 封面/缩略图/cover/thumb 全文零命中），属裁定未覆盖。→ 收进 BookCoverImage 原子或 `.book-cover` 配方，全站一档（推荐 card 6px）。

### 主题 C ｜ 按钮与页面控件手拼离配方，配方只立未推（recipe·high → WP3/WP4）

配方类已存在（index.css:401-418），页面在手拼近似形态：

- **复习评分行三键两种圆角**（Review/index.tsx:225-244）：「忘了」`flex-1 py-3 rounded-full border border-seal/60 …`（:227，与 .btn-outline-seal（index.css:413-415）逐 token 等价仅胶囊之差）、「记得」`btn-primary btn-lg`（:234 走配方）、「熟了」`rounded-full border border-outline-variant …`（:240，手拼 .btn-secondary 换胶囊）。§4 迁移清单 design-tokens.md:155 已勾「复习评分 → .btn-outline-seal（2026-09）」，而 `grep -rn btn-outline-seal src --include=*.tsx` **全库 0 消费**——清单虚勾，属迁移回退。
- **Import 采编台页级方言混杂**（Import/index.tsx）：:418/:426/:437/:438 四处按钮 `border border-outline-variant … rounded hover:bg-surface-variant`（手拼 .btn-secondary 但 4px 档错）、:471 输入框手拼 `border … rounded`（偏离 .input-field，同节 :475 textarea 反而正确用了 .input-field——一页两方言）。校正：审计原文「全页零配方消费」夸大，页面实有 btn-seal×4（:417 等）、input-field×1（:475），但混杂本质成立。
- **页面级主 CTA 套用选中态配方**：CustomCloud/index.tsx:514,:536 手拼 `w-full py-4 … rounded … option-active`（绕开 `<Button>`/`bg-seal-strong` 唯一写法）；SubLibrary/index.tsx:406 删除确认主按钮手拼 `rounded`+bg-error/option-active，与同 footer :399 `.btn-secondary`（6px 方角）同行并置，4px/6px 同层肉眼可辨。
- **重试钮组合三处逐字重复未沉淀**（§0.7）：`btn-secondary px-4 py-1.5 btn-sm` 于 HorizontalReaderView.tsx:258,:295、Reader/index.tsx:1242。
- **Profile 圆头像模板残留**（Profile/index.tsx:56）：`w-14 h-14 rounded-full` 头像块，撞 §0.3 判例（design-tokens.md:19「圆形头像块被换成方形藏书印」）与顶栏 ProfileSealButton（TopAppBar.tsx:29 w-11 h-11 rounded-card 方印）同语义两形制。
- **手拼按钮的触控代价**：Ask/index.tsx:174 提问钮 `btn-primary btn-sm px-3 py-1` 实高≈32px（见主题 F）。

### 主题 D ｜ 选中态与语义色错用（激活/危险互串）（recipe·high → WP3）

- **批注族发明第四种选中视觉「淡墨染底」**：`bg-primary/20 text-primary border border-primary/50` 于 AnnotationPopup.tsx:81,:92,:101、AnnotationDetailModal.tsx:94、AnnotationTagPicker.tsx:56；Notes/index.tsx:292 在 `.chip` 底上覆写 active 而非 `.chip-active`。裁定唯一写法是 `.option/.option-active`（index.css:428-433）与 `.chip/.chip-active`（:441-446），正例消费链 12+7 个文件。
- **「当前章节」高亮两个抽屉两种写法**：ChapterDrawer.tsx:77 `bg-primary/10 text-primary` vs ChapterListDrawer.tsx:42 `bg-primary/10 border-l-2 border-l-primary`。
- **主行动钮套用选中态配方**：Reader/index.tsx:1490「下一页」`rounded-full option-active`——option-active 本义是选择块选中（index.css:426-433 注释），动作按钮被上成「已选中」态，且与 :1483「上一页」outline 圆钮不成对；全库另有无条件套用的 Toast.tsx:31、SelectionFloatingButton.tsx:96 两处孤例。
- **危险/错误/告警穿朱砂而非 error 系**：Knowledge/index.tsx:497 删除菜单项 `hover:bg-seal-soft … text-seal`、:536 完整性告警框 `border-seal/40 bg-seal-soft/40`、:606-607 生成错误框；Ask/index.tsx:226-227 错误气泡同款；BookDetail/index.tsx:268 与 Library/index.tsx:1082「移出馆藏」text-seal；KnowledgeSection.tsx:247 错误文案 text-seal。正例：SubLibraryMenu.tsx:100 删除项 text-error、OpdsBrowser.tsx:142,:216 与 Import/index.tsx:401 border-error——同一「删除」动作一处朱砂一处 error，方言分裂，违 §0.4（design-tokens.md:21「error=危险」）。
- **文档/实现双向漂移（回写候选，见裁定项 E）**：§2.4 写「选中=墨底」（design-tokens.md:100,:112），实现 .option-active/.chip-active 是 `bg-seal-strong` 朱砂底（index.css:432,:445）；§2.1 主操作写「墨底纸纸字」（:75），实现 .btn-primary 是 `bg-seal-strong text-on-seal`（index.css:402）、Button primary/accent 两 variant 同为 seal-strong（Button.tsx:18-19）。

### 主题 E ｜ 表单控件旁路唯一写法（recipe·high → WP3）

§2.2 明令「原生 select 系统蓝与主题不符，禁用，用 <DropdownSelect>」（design-tokens.md:92），实测 `grep '<select' src` 页面代码恰 4 处、两种自拼方言：Ask/index.tsx:147（胶囊款，px-2 py-1 实高≈30px 触控不足）、Notes/index.tsx:299,:310（同款胶囊）、Auth/index.tsx:212（rounded-lg px-4 py-3 大输入款）。正例 DropdownSelect.tsx（atoms，支持 option.disabled，Auth 场景原生覆盖）与 Settings 页 4+ 处消费齐备。CSS 侧：`.progress-slider`（index.css:1014-1073）游离在 §2.2 之外——thumb 手写 rgba 阴影（:1039 离三档暖调黑）、var 回退 hex 字面量（:1026,:1035,:1036,:1055）、0.15s 离档时长（:1040），未在 §5 立项（对照 .temperature-ramp 既有注释又有 §5 条目，:168，证明豁免流程在用而它确实漏了）。处置定性见 WP1.2：阅读器进度条与数值滑杆按**两种控件**立档，不按「第二种滑杆方言」收编进 .ink-slider。

### 主题 F ｜ 触控目标偏小，≥44px 无守卫、配方下限不配对（mobile-ux·high → WP3/WP6）

§0.6（design-tokens.md:27）「触达（≥44px）优先于上色」。实测：

- **w-8 h-8（32px）裸图标钮 25 处/17 文件**（grep 非测试文件），危险钮在内：Tags/index.tsx:197 删除、Vocabulary/index.tsx:155 生词删除、Home/index.tsx:273,385 座位移出；审计点名的 KnowledgeSection.tsx:162,176、AnnotationList.tsx:129,139、Library/index.tsx:470,480,720、Atlas/index.tsx:199、CustomCloud/index.tsx:588、Knowledge/index.tsx:752、ReadingRecapSheet.tsx:178、NotesOutlineDialog.tsx:70、SubLibraryMenu.tsx:44、DesktopSideBar.tsx 等全部逐一在案。
- **28px**：w-7 h-7 实测 **12 处/7 文件**（grep 非测试文件）——Knowledge/index.tsx:812,:822,:832,:856、knowledge/ReviseControls.tsx:49,:56,:64、knowledge/BeatsView.tsx:136、knowledge/PaperBriefView.tsx:104、knowledge/MindmapOutlineEditor.tsx:71、AnnotationList.tsx:251、BookDetail/index.tsx:417，行内删除/改绑/编辑钮。
- **顶栏返回钮 40px**：TopAppBar.tsx:148（back）、:165（detail）`p-2 -ml-2` = 24px 图标+16px padding，与同文件 home variant 的 w-11 h-11（:84,:91,:99）自相矛盾；detail 的 more 钮 :173 同为 40px。
- **阅读器底栏系统性偏低**：TextReaderFooter.tsx:148,:163 上一章/下一章 px-3 py-1.5 实高≈28px、:188 播报钮 w-9 h-9=36px；TextReaderBottomBar.tsx:225,:252 字号±钮 btn-icon w-9 h-9（36px，审计原文误标「翻章钮」，实为字号钮，校正）、:241 字号选项 h-8 px-2（32px）、关闭钮 :734（文本）/ReaderBottomBar.tsx:69（漫画）w-8 h-8（32px）。
- **进度条命中区**：TextReaderFooter.tsx:232-247 外层 h-8（32px）但 onChange/onPointerDown 全绑 input 本体，`.progress-slider` 本体 height:8px（index.css:1017）——实际命中 8px；漫画 ReaderProgressTrack.tsx:164 轨道 h-3=12px、thumb w-4 h-4，无热区垫层。同族矮滑杆：.ink-slider h-1.25rem=20px（index.css:1114）、.temperature-ramp h-8px（:1124）。
- **配方自身不配对**：.btn-icon 注释自荐「尺寸自定，推荐 w-9/h-9 起」（index.css:400）= 36px，与 44px 条款冲突；全库无外扩热区机制。

### 主题 G ｜ 图标钮配方旁路与图标字号越阶（recipe·medium → WP3/WP6）

- `.btn-icon` 配方存在（index.css:416-418）却仅 3 处消费（PasteButton.tsx:41、TextReaderBottomBar.tsx:225,:252）；17 处手拼：TextReaderHeader.tsx:50,69,79,88,97,111,124（7 处，:50 亲读 `w-11 h-11 rounded-full … hover:bg-surface-variant/50`，与配方 hover 色不一致）、Reader/index.tsx:1378-1452（7 处）、SpeechBadge.tsx:52,60,68（3 处，hover 实为 bg-on-primary/20，审计概括不准，校正）。
- **图标字号越阶**：裁定「图标尺寸只用 text-icon-sm/md/lg」（design-tokens.md:151，最大 24px）。实测三批：①`material-symbols-outlined` 同行 text-3xl/4xl/5xl/6xl（30/36/48/60px）**全库 56 处**（审计口径三文件 18 处：TextReader/index.tsx:3471 等 9 处、Reader/index.tsx:1119 等 5 处、HorizontalReaderView.tsx:255 等 4 处；另有 AnnotationList.tsx:152,269、InBookSearchPanel.tsx:80,85、OpdsBrowser.tsx:199、ErrorBoundary.tsx:48、BookDetail/index.tsx:134,:290 等 text-5xl/6xl 共 33 处）；②`text-[18px]` 图标（16/20/24 三档之外的中间值）**全库 33 处**：PasteButton.tsx:47、ChapterDrawer.tsx:83、AnnotationDetailModal.tsx:64、InBookSearchPanel.tsx:56、MarkdownCodeBlock.tsx:293,:316、ReaderBottomBar.tsx:208,:225,:243、SpeechBadge.tsx:65,:73、TextReaderBottomBar.tsx:233,:260,:269,:327,:337,:430,:449、ReadingRecapSheet.tsx:231、SelectionFloatingButton.tsx:117,:130,:145,:162,:177、VocabLookupPopup.tsx:70、TranslatePopup.tsx:72、Ask/index.tsx:163,:217、Notes/index.tsx:268、Settings/index.tsx:1299,:1365、Tags/index.tsx:194,:204；③text-2xl 孤例 Import/index.tsx:491。**图标字号挂账合计约 90 处**（56+33+1），以 WP2 扩编守卫实跑输出为准重建。
- **守卫别名漏网**：check-tokens.mjs:19 只拦 `text-[16|20|24]px` 字面量，Import/index.tsx:491 storage 图标 `text-2xl`（=24px）绕过（实跑守卫绿复证）；②批 33 处 `text-[18px]` 非 16/20/24 同样漏网。

### 主题 H ｜ 浮层与底栏形制分裂，z 协议任意值漂移（reader-ux·medium → WP3/WP6）

- **z 梯外档**：实测 `z-[nn]` 任意值 **17 处**（AnnotationDetailModal.tsx:57 z-[65]、SelectionFloatingButton.tsx:96 z-[69]、LongPressActionMenu.tsx:31 z-[46]、FullscreenViewer.tsx:227 z-[100]、Reader/index.tsx:1505 与 TextReader/index.tsx:3620 遮罩 z-[45]、GenerationOptionsSheet.tsx:95/BookEditDialog.tsx:47/InBookSearchPanel.tsx:37/ReaderBottomBar.tsx:61/AnnotationList.tsx:85/CustomCloud/index.tsx:582 等 z-[60]、ChapterDrawer.tsx:38/AnnotationPopup.tsx:52/VocabLookupPopup.tsx:41/TranslatePopup.tsx:48/UndoToast.tsx:15 z-[70]）+ 裸 **z-50 15 处**（Library/index.tsx×4、SubLibrary×2、BottomNavBar/TopAppBar/DropdownSelect/ChapterListDrawer/SubLibraryMenu/TextReaderFooter/Reader/CustomCloud/TextReader 各 1）+ 裸 **z-40 9 处**（TopAppBar.tsx:67 sticky 顶栏、layouts/DesktopSideBar.tsx:80 固定侧栏、ChapterEndPrompt.tsx:15、AutoScrollBadge.tsx:7、SpeechBadge.tsx:30、Reader/index.tsx:1339,:1350,:1358 顶部悬浮徽标、SubLibrary/index.tsx:178 sticky 页头——均为「抽屉 40」档浮层裸值）。**z 挂账合计 41 处**（17+15+9）。后果实例：ChapterDrawer 无 createPortal（全库唯一 createPortal 使用者是 DropdownSelect.tsx:221）、渲染于 TextReader/index.tsx:3754 页面内（DOM 在 App.tsx:139 `<ToastHost />` 之后，:140 `<Routes>`），z-[70] 与 z-toast(70) 同层靠后者居上，**Toast 会被抽屉压住**；SelectionFloatingButton z-[69]→70 后与 Toast 同层同理。§4 挂账只登记了 z-50（design-tokens.md:160），bracket 与 z-40 均不入账、守卫零 z 规则。同层冲突的处置方向见裁定项 F。
- **同角色浮层双方言**：漫画阅读设置面板 ReaderBottomBar.tsx:61 `z-[60]` vs 文本 TextReaderBottomBar.tsx:725 `z-sheet`（令牌）。
- **底部浮层三种层板线/两种圆头**：全局底栏 BottomNavBar.tsx:48 `bg-background/85 backdrop-blur-md border-t border-surface-tint/60`（合规 §2.5）；两个阅读器底栏 TextReaderFooter.tsx:138 与 Reader/index.tsx:1464 `bg-surface/60 backdrop-blur-md pb-safe` 无 border-t；两个设置面板 ReaderBottomBar.tsx:64、TextReaderBottomBar.tsx:728 `bg-surface/95 border-t border-outline-variant/50` 另一种线；圆头：InBookSearchPanel.tsx:42 `rounded-t-card-lg`（合规 §2.3）vs 两个设置面板平角。
- **批量选择浮条整条胶囊**：Library/index.tsx:850 `… rounded-full z-50 …`（内部 :852 按钮也 rounded-full）、SubLibrary/index.tsx:344 同款——rounded-full 白名单（§3 :140）不含工具栏，§2.3 无悬浮工具条形制，§5 未立项，且与同屏 BottomNavBar 两种栏体语言并存。
- **弹窗形制偏离**：BookEditDialog.tsx:51 `rounded-lg`+border+无 shadow-raised（对照 ConfirmDialog.tsx:37 `bg-surface-bright rounded-card-lg shadow-raised` 与 §2.3 :105）。
- **底部抽屉动画走一半**：GenerationOptionsSheet.tsx:95,:101 移动分支 `items-end` + `rounded-t-card-lg` 对了，但 `animate-scale-in`（原位缩放）应属 §2.3 的 `animate-slide-up`。

### 主题 I ｜ 动效体系离档且无降级（reader-ux·medium → WP5）

- **时长离三档**（instant 120/flow 200/ritual 480，tailwind.config.js:120-124）：实测 duration-300×11 + duration-500×6 = **17 处**（Reader/index.tsx:1339,:1369,:1372,:1464 顶底栏滑入家族、TextReaderHeader.tsx:44、TextReaderFooter.tsx:138、TextReader/index.tsx:3555、Collapsible.tsx:44、TextProgressHint.tsx:21、Import:396、Search:93,:299、Home:607、Library:553,:771 封面缩放、Profile:93、Stats:142 进度条）+ duration-150×1（ReaderProgressTrack.tsx:171 进度填充条）= **18 处**。守卫无 duration 规则，§5 无立项。
- **守卫扫描面盲区**：check-tokens.mjs:7,:27 只扫 `src/**/*.tsx`——`.ts` 文件与 index.css 全部闸外：热区/滑动常量（TextReader/index.tsx:141-142、textReaderNavigation.ts、readerPagination.ts）、index.css 离档动画时长（slide-in 0.3s :312-318、text-page 0.6s :736-750、book-flip 900ms :823-848）永不进闸，靠 WP5.4 顺手归档（见该节）。
- **零降级**：`grep -rn "prefers-reduced-motion" src/` → **0 命中**；阅读器恰是动效最重场景（textPageEnter/Exit 0.6s index.css:736-750、book-flip 900ms :823-848、slide-in-right/left :312-318），违 §3「必须可中断、响应 prefers-reduced-motion」（design-tokens.md:147）。

### 主题 J ｜ 手势一致性缺口（reader-ux·medium → WP5）

- **拖拽无 cancel 兜底**：ReaderProgressTrack.tsx:144-147 只注册 mousemove/mouseup/touchmove/touchend，无 touchcancel——系统手势/来电打断后 isDraggingRef 不复位，全局 touchmove 持续 preventDefault 阻断底层滚动、进度预览冻结（:127-137）；TextReaderFooter.tsx:240-241 滑杆仅 onPointerDown/onPointerUp，isProgressDragging 卡 true（复位点全库唯一在 TextReader/index.tsx:1009-1010）。旁证：库内其他手势组件均有兜底（HorizontalReaderView.tsx:221 onTouchCancel、knowledge/PanZoom.tsx:172 onPointerCancel、Library/index.tsx:347 onPointerCancel）。
- **热区三套常量手感不一**：文本分页 30%/70%（textReaderNavigation.ts:1-2）、原版式同源 0.3（OriginalTextView.tsx:62）、漫画三分 TAP_ZONE_COUNT=3（readerPagination.ts:14，左右各 33.3%）、文本滚动模式 25%/75% 且要求 x、y 双轴入带（TextReader/index.tsx:141-142,:1595）；滑动判据亦分裂：TextReader/index.tsx:2170 位移>50px 无时限 vs Reader/index.tsx:912-913 位移+500ms 双判据。

### 主题 K ｜ i18n 裸串漏网：属性级文案（mobile-ux·low → WP3）

TopAppBar.tsx:174 detail variant 更多钮 `aria-label="more"` 裸英文（全 src 唯一孤例；同文件 :83 `t('搜索')`、:98 `t('更多')` 均合规）。读屏用户听到英文 more。「更多」key 四语已在（zh.json:332 / en.json:315 "More" / ja、ko、zh-Hant 均有），改 `t('更多')` 零翻译成本。根因：check-i18n 裸中文检测扫不到纯英文属性值（scripts/check-i18n.mjs HAS_CN 规则），aria 属性不在扫描面。

### 主题 L ｜ 移动端条款缺口：裁定书没有移动端章节（→ WP1 裁定项 D）

裁定书现有移动端内容仅四点：触控 ≥44px 一句（§0.6，嵌在结构先于颜色里）、底部抽屉形制（§2.3 :104）、移动底栏形制（§2.5 :121）、微字号默许档（§4 :159）。代码里已有而裁定书未收录的移动端资产：**安全区工具类** .pt-safe~.mb-safe（index.css:467-489）+ tailwind spacing safe-*（tailwind.config.js:95-98），实测 **13 个文件**消费（BottomNavBar/TopAppBar/两 Reader 底栏/FullscreenViewer 等）；**移动 WebView 滚动锁** html{height:100%;overflow:hidden;overscroll-behavior:none}（index.css:117-126）。明确缺口五条：

1. 无触控密度配对规则（≥44px 之外无目标间距、无按钮最小高度下限；Button sm=h-8 32px（Button.tsx:12）、md=h-10 40px（:13）本身低于 44px，.btn-icon 注释 36px 自荐——三处与 §0.6 冲突）；
2. 无小屏字号下限（body 16px 只是默认值 index.css:133，text-[10px]/[11px] 仍属 §4 默许档）；
3. 安全区用法未入裁定书，新页面无从知晓必须 pb-safe；
4. 无断点/响应式条款（margin-mobile/margin-desktop、display-lg-mobile 令牌在 tailwind.config.js:73,:92-93 而无使用规则）；
5. 守卫不拦触控目标与安全区。

属新增规则，**须走用户裁定，不由解读者发明**（裁定项 D）。

### 1.x ｜ unconfirmed / 已剔除条目（单独标注，不入工作包主线）

- **ChapterEndPrompt.tsx:15（审计条目 31，mobile-ux·low）——复核判 refuted，剔除主线**。组件唯一真实消费方是 TextReader/index.tsx:3546（scroll 模式条件渲染，:3545 行条件），审计引用的漫画 Reader 底栏证据张冠李戴，「垂直悬空/水平被盖」两条后果定性均不成立。残值仅：`bottom-40`（160px）与实际底栏 102~136px 悬空 24~58px，作 low 级「锚定底栏偏移而非写死魔法数」优化参考，可随 WP5 顺手处理，不单独立项。
- **FullscreenViewer.tsx:232（审计条目 33，mobile-ux·low）——降权为文档精度小修**。代码证据属实（bg-white/10 text-white 族 + bg-black/95），但「未在 §5 登记」主体指控不成立：design-tokens.md:167 §5 首行已登记「FullscreenViewer.tsx｜bg-white/10 text-white｜媒体之上恒用白」，守卫 check-tokens.mjs:8-11 文件级放行。残值：豁免条目字面未穷举 bg-white/5、text-white/20 等变体，并入 WP1 文档修订顺手精确化。

---

## 2. 目标与原则

### 2.1 总目标

把审计出的约 200 处闸外风格不一致**统一到既有令牌与配方上，不发明新形态**；同时把裁定书缺失的移动端章节（安全区、触控密度、小屏字号）以用户裁定形式立项补齐，并用守卫扩编把全部裁定变成机器可查的硬闸，防止回潮。

### 2.2 三条铁律（全部对齐 §0，不新立原则）

1. **一种控件一种方言**（§0.2）：本方案所有收编都是「归位到 §2 配方」，禁止借机发明第三种写法；高频样式第二次出现前必须沉淀配方类再全量消费（§0.7/§0.8）。
2. **结构先于颜色、颜色即语义**（§0.4/§0.6）：flex 色块 shrink-0、min-w-0 截断、触控 ≥44px 永远优先于上色讨论；seal=激活/进度、error=危险、lamp 禁交互——本方案的主题 D 全部按此归位，不引入新语义色。
3. **存量挂账、增量归零**（§0.10）：守卫扩编（WP2）落地时点起，新代码零容忍（lint 红 ≠ 合入）；存量以 §4 挂账白名单放行、随 WP3-WP6 收敛逐条摘除，不强求一次清零。

交付门槛沿用裁定书双过（§0.9/§0.10）：`npm run lint` 三关绿 + 亮/暗双模式截图人眼验收。守卫绿 ≠ 验收过。

### 2.3 与《UI 重构建议书》（UI_REDESIGN_PROPOSAL.md，v1.0 2026-08-29）的关系

**token 层已被裁定书收编取代，以 design-tokens.md 为准**：现 tailwind.config.js 的投影三档（提案 §2.6→tailwind.config.js:109-114）、z 协议（§4.2→:125-132）、动效三档（§2.7→:115-124）、四字体栈（§2.4→:62-68）与 Button 组件（文件头自注「建议书 7.1」）均出自提案，已全部落地并被裁定书收编为条款。已失效条款不再引用：书签切角母题（提案 §2.5/§7.1，被 §0.1 判例废除）、提案 Dialog=rounded-card（§7.2，被 §2.3 的 rounded-card-lg+z-dialog 取代）、提案 primary=ink 底（§7.1，与 Button.tsx:18-19 现状不符）。

**本方案吸收提案的移动端细化条款**——它们至今只存在于这份旧文档，裁定书均无对应：§5.1 贴边底栏+safe-area-inset-bottom、§3.2 触达 ≥44×44px+相邻目标间距 ≥8px+图标钮 44×44、§2.10-4 密度分区（圣域/街区/工具间）、§6.9 阅读器底栏精简。**升格进 design-tokens.md 须先经用户裁定**（裁定项 D），本方案只搬运不代决。继续有效可作验收参照的：提案 §2.10 人文质感红线、§7.8 图书馆语气库（裁定书 §0.12 的上游，落地于 src/constants/copy.ts）。

### 2.4 需用户裁定的前置项（WP1 开工条件，解读者不代决）

| # | 议题 | 选项 | 方案推荐（仅供参考） |
|---|---|---|---|
| A | 表外圆角档处置（约 63 处：裸 rounded 47/rounded-sm 8/rounded-md 4/单角 3/任意值 1） | a) 新增 4px（含 2px）小档写进 §3 角色表；b) 全量归位 card/lg 档 | b) 全量归位：4px 与 6px 肉眼难分、双小档徒增心智；裸 rounded→rounded-card、rounded-sm→rounded-card（缩略图走 .book-cover 统一档）、rounded-md→.option/.btn-ghost 配方吸收；任意值 `rounded-[2px]`（PdfTextLayerOverlay.tsx:130 选区覆盖层）随本项归小档，或 §5 立项「选区高亮矩形」豁免（收编随 WP4.11） |
| B | 格式章形状（FormatBadge.tsx:39 `rounded` 与 §3 :140「徽标归 rounded-full」正面冲突） | a) 徽标全档改胶囊；b) §3「徽标」精确为「圆点徽标」+给矩形格式章立档 | b) 格式章是矩形钤印观感，胶囊化破坏印章语义；随裁定项 A 一并落 |
| C | 批注族胶囊形输入（AnnotationTagPicker.tsx:87 胶囊描边新标签输入、Notes/Ask 胶囊 select 所在的紧凑过滤行） | a) 胶囊输入在 §5 立项保留为「内嵌紧凑过滤」专用形制；b) 一律归 .input-field | a) 立项保留：过滤行是密集 UI，胶囊有信息密度价值；立项时写明只限内嵌过滤场景 |
| D | 移动端四条新规则升格进裁定书（新增章节） | 按下方草案裁定每条数值 | 安全区：固定底栏/顶栏必须 p[tblr]-safe；触控：图标钮/行内小控件命中区 ≥44×44px、相邻目标间距 ≥8px、文字主按钮移动端用 md/lg 档（h-10 起）且页面级 CTA ≥h-11，.btn-icon 配方注释下限同步改；小屏字号下限：界面文字 ≥12px（text-label-sm 为最小档），text-[10px]/[11px] 仅存量徽章豁免、新增禁用；断点：内容区 ≤max-width-content、页面边距移动 margin-mobile/桌面 margin-desktop，display-lg-mobile 仅移动端页头 |
| E | 选中态底色方向（文档「墨底」vs 实现 seal-strong 朱砂底，双向漂移） | a) 实现改回墨底（影响 option-active 12 文件 + chip-active 7 文件消费方）；b) 文档改朱砂底（零代码） | b) 文档跟随实现：朱砂底与「激活/选中=唯一强调色」语义自洽，且 19 文件消费已成事实惯例；主操作「墨底纸字」（§2.1 :75）与 Button.tsx:6 注释一并按材料指示以代码现状为准回写为朱砂底 |
| F | 浮层同层冲突：ChapterDrawer z-[70] 与 z-toast(70) 同层且 DOM 在 ToastHost 之后（App.tsx:139/:140、TextReader/index.tsx:3754，无 createPortal），Toast 被压住；SelectionFloatingButton z-[69] 归 70 后同理 | a) 两者降档 z-sheet（抽屉/浮钮语义本低于 Toast）；b) z-toast 上调 80（同步 §3 协议表与 tailwind.config.js:125-132）；c) ChapterDrawer 改 createPortal 至 ToastHost 之后 | a) 降档：协议语义本来如此（抽屉 40~50 < Toast 70），零协议改动；需真机目验与阅读器 chrome（Reader:1367 z-50 UI 容器）的叠放次序，若被 chrome 盖住再议 b) |
| G | 「修订模式」类 aria-pressed 模式切换钮（Knowledge/index.tsx:553-557 实读）既非 §2.4 chip（语义=标签筛选）也非 §2.2 ToggleSwitch（布尔开关） | a) §2.4 chip 语义扩条目（允许 chip 表达模式开关）；b) 沉淀 `.toggle-pill` 配方进 §2（按压切换钮专属形制）；c) 改用 ToggleSwitch | b) 沉淀 .toggle-pill：模式钮与标签/开关语义均不同，第三种控件形态值得唯一写法；保留 aria-pressed 无障碍语义 |
| H | ①FAB 形制（Knowledge/index.tsx:899-905 现状 rounded-full+bg-surface-bright+shadow-raised，.btn-outline-seal 透明底无投影、改后浮起感无处安放）；②阅读器成对翻页钮圆头（prev 现状 rounded-full 圆钮 Reader:1483，next 若改 .btn-seal rounded-card 方角则不同形制） | ①a) 立项 `.fab` 配方（surface-bright 底 + shadow-raised + 命中区 ≥44px，rounded-full 走悬浮靶语义）；b) 改 .btn-outline-seal + 使用处补 shadow-paper-up 并挂账。②a) 成对钮统一 rounded-full 图标悬浮靶（.btn-icon 语义，next 换 seal-strong 底去 option-active 误用）；b) 统一 rounded-card 方角 | ①a) 立项 .fab：悬浮操作钮是潜在全站复用形态。②a) 统一 rounded-full：两钮均在阅读器 chrome 内，图标悬浮靶语义成立，改动最小 |

---

## 3. 分期工作包

> 通用验收门槛（每包重复引用为「标准门槛」）：① `npm run lint` 三关绿（eslint --max-warnings 0 + check-tokens + check-i18n）；② `npm run typecheck` 绿；③ `npm run test` 全量 vitest 绿；④ 亮/暗双模式截图人眼验收（§0.9）；⑤ 新增文案一律 t()，`node scripts/collect-i18n-keys.mjs` 重建 keys 后补 en/ja/ko/zh-Hant 四语（AGENTS.md 第 4 条）。各包只写增量要求。

### WP1 ｜ 令牌与配方补齐（含用户裁定落地）—— 所有迁移包的原料

**范围**：纯 docs / tailwind.config.js / index.css / Button.tsx 注释，零运行时行为变更，`npm run lint:tokens` 保持绿即可独立验收。

**逐文件改法**：
1. **落裁定项 A/B（含 PdfTextLayerOverlay 定档）**：tailwind.config.js:100-108 按裁定处置 borderRadius（推荐：不加档）；design-tokens.md §3 角色表（:138-143）补条目——「书封缩略图=card 档（.book-cover）」「导航行项=card 档」「格式章=裁定结果」「对话气泡=裁定形制（或去裁角统一 card-lg）」「选区覆盖层=裁定结果（或 §5 立项）」。
2. **index.css @layer components 新配方**（先 §2 配方表登记，再写类，消费方 WP3/WP4 才接入）：
   - `.btn-icon-hit`：命中区 ≥44px 的裸图标靶——视觉图标 20~24px + padding 外扩（或 44px 透明 ::after 热区），hover:bg-surface-variant 与 .btn-icon 一致；供 25 处 w-8 h-8 与 28px 钮替换。
   - `.book-cover`：书封缩略图唯一档（rounded-card + border-outline-variant + overflow-hidden），或直接把形状收进 BookCoverImage 原子（二选一在 WP1 定死）。
   - `.nav-item`：底栏/侧栏导航行项（rounded-card + duration-instant），§2.5 补一行使条款有据。
   - `.current-chapter`：当前章高亮唯一类（按裁定项 E 的选中态底色方向定色），ChapterDrawer/ChapterListDrawer 共消费。
   - `.progress-slider` 立为独立控件：去 rgba 手写阴影（改 shadow-paper 语义或删）、删 var 回退 hex（:1026,:1035,:1036,:1055）、时长归 120ms（:1040）。**裁定书回写时明确「阅读器进度条（进度语义 + 44px 热区）与数值滑杆（表单语义 .ink-slider）为两种控件」**，§2.2 分两行登记（进度条行 / 数值滑杆行），消除「第二种滑杆方言」的表述——它不是 .ink-slider 的变体，是另一种控件。
   - 章节导航钮与重试钮：明确「上一章/下一章/重试=`.btn-secondary` + 密度内边距随使用处」写进 §2.1 备注，不新造配方（重试钮组合已有配方等价物，只差全量消费）。
3. **tailwind.config.js fontSize 补 `icon-xl` 档（数值须裁定）**：实测 text-5xl/6xl/7xl 图标共 33 处，48px 一档装不下 text-6xl=60px 场景（如 TextReader/index.tsx:3471 附近空态、BookDetail/index.tsx:290 menu_book、ErrorBoundary.tsx:48 error）。裁定时明确 icon-xl 像素值（48/56/60 三选）并逐场景裁定 text-6xl 是降档还是保留更大档，或按用途拆档（空态主图标 vs spinner）——WP3.6 的映射以此为准。
4. **design-tokens.md 回写（消除文档/注释/实现三处漂移）**：
   - §2.1 :75「墨底纸字」→「朱砂底纸字（bg-seal-strong）」（按材料指示以代码现状为准）；Button.tsx:5-7 注释同步更正（primary/accent 同为 seal-strong 的事实写明，variant 是否合并 accent→primary 顺手裁定）。
   - §1 :58「primary=主按钮底」更正为「primary=墨色文字/描边（暗色反转）；主按钮底=seal-strong」。
   - §2.4 :100,:112「选中=墨底」按裁定项 E 对齐（推荐改为朱砂底）；**同时回写 index.css:427 `.option` 注释**（「选中 = 墨底」与 .option-active 实现 bg-seal-strong 同样漂移，不回写会让下个读者按注释写回墨底）；.chip 注释（index.css:440）经查无色描述、无需改，核对动作记入本条。
   - §4 挂账新增条目：z（bracket 17 + 裸 z-50 15 + 裸 z-40 9 = 41 处）、离档时长 18 处（duration-300×11 + 500×6 + 150×1，分配：7 随 WP6.5、7 随 WP4 的 4.1/4.5/4.6、3 随 WP3.9、1 随 WP6.2）、表外圆角 ~63 处、rounded-md 4 处、drop-shadow 1 处、shadow-sm 浮条 1 处、图标字号 ~90 处（大字阶 56 + text-[18px] 33 + text-2xl 1）、原生 select 4 处、触控 37+ 处（w-8 h-8 25 + w-7 h-7 12，另有 40px/32px/28px 零散）——每条写明「摘除随 WPn#条目」。
   - §5 豁免表：FullscreenViewer 条目（:167）字面精确化为 bg-white/5、text-white/20、bg-black/95 等实际变体；按裁定项 C 增补「批注胶囊输入」条目（若裁 a）。
   - **新增移动端章节（裁定项 D 落定后）**：§2.7「移动端形制」四条——安全区（固定顶/底栏必须 p[tblr]-safe，引用 index.css:467-489 既有配方与 tailwind spacing safe-*）、触控密度（裁定数值 + 相邻间距 ≥8px，溯源旧提案 §3.2）、小屏字号下限、断点使用规则；并把 §0.6 的 44px 一句改为指向新章节。

**新令牌/立项**：icon-xl 档（进 §3 字阶表）；.btn-icon-hit/.book-cover/.nav-item/.current-chapter 进 §2 配方表（非豁免）；§5 只新增裁定项 C 结果与 FullscreenViewer 字面修订。

**风险**：低——零运行时变更；唯一风险是配方先立而消费方未接（过渡期两套写法并存），靠 WP2 挂账白名单标注过渡期。

**工作量**：**M**（八项用户裁定 A-H + 约 6 个新配方 + 两处文档章节，纯文案/样式类改动）。

**验收**：标准门槛；另加——design-tokens.md §2/§3/§5 与 tailwind.config.js/index.css 三方一致（新配方在 §2 有行、§5 无漏登），`npm run lint:tokens` 绿。

### WP2 ｜ 守卫扩编与存量挂账白名单

**范围**：scripts/check-tokens.mjs、scripts/check-i18n.mjs、docs/design-tokens.md §4（挂账清单）。

**逐文件改法**：
1. **check-tokens.mjs RULES 扩编**（草案，全部硬闸，存量白名单放行）：

```js
// 圆角：白名单档 = full/card/card-lg/lg 及其 t-/r-/l-/b-/tl-… 单角家族；其余全拦
[/\brounded-(?!(?:t|r|b|l|tl|tr|bl|br)?-?(?:card|card-lg|lg|full))(?:[a-z0-9-]+)?\b|\brounded\b(?=[\s"'`]|$)/, '表外圆角档（用 rounded-card / rounded-card-lg / rounded-lg / rounded-full）'],
[/\brounded-\[\d/, '圆角任意值（档位不新造，见 design-tokens §3）'],
// 投影：sm 出域（kbd 豁免走文件白名单）+ drop-shadow 族
[/\bshadow-sm\b/, 'shadow-sm 仅 kbd 排版装饰（浮起元素用 shadow-paper-up）'],
[/\bdrop-shadow/, '体系外投影族（三档暖调黑见 §3；§5 豁免除外）'],
// z 协议：任意值 + 浮层裸值（z-0/10/20 局部层叠不拦）
[/\bz-\[\d+\]/, 'z 任意值（用 z-menu/z-drawer/z-sheet/z-dialog/z-toast）'],
[/\bz-(?:30|40|50|60|70)\b/, '浮层裸 z 值（用五档令牌类）'],
// 动效时长：三档外全拦
[/\bduration-(?:75|100|150|300|500|700|1000)\b/, '动效时长离三档（instant/flow/ritual）'],
// 图标字号：图标字体同行的大字阶 + 全部 px 魔数扩展
[/material-symbols-outlined[^]*?\btext-(?:2xl|3xl|4xl|5xl|6xl|7xl)\b/, '图标字号越阶（用 text-icon-sm/md/lg[/icon-xl]）'],
[/text-\[\d+px\]/, '字号 px 魔数（正文走字阶令牌；text-[10px]/[11px] 存量徽章挂账）'],
// 表单：原生 select 禁用
[/<select[\s>]/, '原生 <select> 禁用（用 <DropdownSelect>，§2.2）'],
```

   白名单机制从现有 EXTRA_allowlist（文件级，:8-11）升级为**规则级挂账清单**：`{ file, rule, reason, 摘除随 }`（摘除随字段指向 WP3-6 的具体条目），与 design-tokens.md §4 同步；每收编一条删一行白名单。
2. **触控目标启发式硬闸（块级扫描）**：此类按钮全为多行 JSX、className 行与图标子行分离（Home:273、Tags:197、Vocabulary:155 三处实证），**行级正则必成片漏报**——改为按钮元素块级扫描：以 `<button`…`</button>`（或自闭合 `<button … />`）为块，块内同时命中尺寸类 `\bw-(?:6|7|8|9)\s+h-(?:6|7|8|9)\b` 与图标字样（`material-symbols-outlined`）→ 报警「图标钮命中区 <44px（用 .btn-icon-hit）」；若正则块匹配误报偏高，升级为 eslint AST 插件级判断（JSXElement 为 button 且 className 含尺寸类 + 子节点含图标类）。存量 w-8 h-8 25 处 + w-7 h-7 12 处（共 37+，另 40px/32px 零散）挂账放行；**落地前先对全库预演一轮误报**（「零误报」须同时验证不误报与不漏报）。安全区暂不机器化（fixed bottom-0 未必是栏，误报高），靠 WP1 §2.7 条款 + §6 自查清单第 7 条约束。
3. **check-i18n.mjs 补 aria 覆盖**：新增扫描——JSX 属性 `aria-label|aria-placeholder|title|placeholder|alt` 的引号字面量（非 `{t(…)}` 包裹）即违规，不限中文（现 HAS_CN 规则放走了纯英文 more）。存量仅 TopAppBar.tsx:174 一处，直接红，随 WP3 修。
4. **自证**：扩编后对存量逐条复现红 → 挂白名单转绿；对已收编文件（如 Settings 页）确认为绿；跑 `npm run lint` 三关 + 故意写一行 `rounded` 验证命中。

**风险**：正则误伤（如字符串文案里出现 "rounded" 单词）——规则限定 className 语境与词边界，试跑全量 grep 预演后再落；白名单粒度过粗会让挂账永不摘除——挂账条目必须带 file+line。

**工作量**：**M**（两条脚本 + 挂账清单，核心难度在正则预演）。

**验收**：标准门槛；另加——对存量逐条复现红 → 挂白名单转绿，**挂账清单与 §1 规模表以扩编守卫实跑输出为准重建**（本文 §1 数字为 grep 基线下限，允许守卫扫出更多存量；二者不一致时以守卫输出为准回写 §1/§4），豁免与挂账项不误伤、已收编目录绿。

### WP3 ｜ 存量统一·全局高频机械迁移（依赖 WP1 配方与 WP2 白名单机制）

**范围**：components 侧（molecules/atoms/layouts）与无 WP4 条目的页面（Tags/Vocabulary/Atlas/Notes/Auth/Stats）的高频机械项，每项独立成提交、独立验收。**文件归属切分（§5.1）：Home/Library/Knowledge/Import/CustomCloud/Ask/BookDetail/SubLibrary 八个 pages 文件在两包均有条目，其散点整体并入 WP4 对应页面；Reader/TextReader 两页及其专属组件归 WP5/WP6；SpeechBadge/ReaderBottomBar/TextReaderBottomBar/BookEditDialog/GenerationOptionsSheet 归属 WP5/WP6 对应条目——本包不含以上文件。**

1. **触控 44px·本包侧**（主题 F）：AnnotationList.tsx:129,139,:251、knowledge/KnowledgeSection.tsx:162,176、knowledge/ReviseControls.tsx:49,:56,:64、knowledge/BeatsView.tsx:136、knowledge/PaperBriefView.tsx:104、knowledge/MindmapOutlineEditor.tsx:71、ReadingRecapSheet.tsx:178、NotesOutlineDialog.tsx:70、SubLibraryMenu.tsx:44 的 w-8 h-8/w-7 h-7 → `.btn-icon-hit`；TopAppBar.tsx:148,:165,:173 返回/更多钮 p-2 → w-11 h-11（保留 -ml-2 对齐补偿）；pages 侧 Tags:197,:204、Vocabulary:155、Atlas:199 同批（无 WP4 条目）。
2. **原生 select → `<DropdownSelect>`**：Notes/index.tsx:299,:310、Auth/index.tsx:212（Auth 的 disabled 重复项组件原生支持）；紧凑过滤行外框按裁定项 C 结果处理。Ask:147 随 WP4.10。
3. **批注族选中态收编**（主题 D）：AnnotationPopup.tsx:79-101、AnnotationDetailModal.tsx:92-96 → `.option/.option-active`；AnnotationTagPicker.tsx:56 → `.chip/.chip-active`；Notes/index.tsx:292 → `.chip-active`；ChapterDrawer.tsx:77 与 ChapterListDrawer.tsx:42 → `.current-chapter`（WP1 配方）。
4. **seal→error 语义归位·本包侧**（主题 D）：knowledge/KnowledgeSection.tsx:247 → error 系；Knowledge/Library/BookDetail/Ask 四页同族点位随 WP4。
5. **z 层级归档·本包侧**（主题 H）：bracket 值按语义对号五档——AnnotationDetailModal.tsx:57/InBookSearchPanel.tsx:37/AnnotationList.tsx:85 z-[60]→z-dialog、遮罩 z-[45]（Reader:1505/TextReader:3620 随 WP6）→z-drawer、LongPressActionMenu.tsx:31 z-[46]→z-menu、ChapterDrawer.tsx:38 与 AnnotationPopup.tsx:52/VocabLookupPopup.tsx:41/TranslatePopup.tsx:48/UndoToast.tsx:15 z-[70]→z-toast **且同层冲突按裁定项 F 处置**（降档 z-sheet 或 portal，改完目验 Toast 可见）、SelectionFloatingButton.tsx:96 z-[69] 同裁定、FullscreenViewer.tsx:227 z-[100] 显式豁免入 §5；裸值：BottomNavBar/TopAppBar/DropdownSelect/ChapterListDrawer/SubLibraryMenu/TextReaderFooter 的 z-50 → z-drawer/z-sheet 对号，z-40 四处（TopAppBar:67、DesktopSideBar:80、AutoScrollBadge:7；SpeechBadge:30 随 WP6.3）→ z-drawer。改到哪个浮层顺手归档（§4 既有方针）。
6. **图标字号归档·本包侧**（主题 G，约 21 处）：text-[18px] 按视觉尺寸逐处映射 text-icon-sm(16px)/md(20px)——18px 介于两档之间，**不得一律放大到 lg=24px（放大约 33%）**；大字阶组件侧（HorizontalReaderView/AnnotationList/InBookSearchPanel/OpdsBrowser/ErrorBoundary 等）→ text-icon-lg 或 WP1 裁定的 icon-xl；TextReaderBottomBar/ReaderBottomBar 的 10 处随 WP6.3、Ask 两处随 WP4.10、Reader/TextReader 页内随 WP6.5。
7. **aria 补 t()**：TopAppBar.tsx:174 → `aria-label={t('更多')}`（四语零新增）。
8. **导航行项**：BottomNavBar.tsx:61、src/components/layouts/DesktopSideBar.tsx:98,119,150,179 裸 rounded → `.nav-item`。
9. **动效时长归档·本包侧**（主题 I）：Stats/index.tsx:142、Collapsible.tsx:44、TextProgressHint.tsx:21 → 按语义归三档（滑入/淡入→flow、微反馈→instant）；Search:93,:299 随 WP4.6、Profile:93 随 WP4.5、Import:396 随 WP4.1、Home:607/Library:553,:771 随 WP4.6；阅读器 7 处随 WP6.5；ReaderProgressTrack:171 duration-150 随 WP6.2。
10. **投影出域·本包侧**（主题 A）：MarkdownCodeBlock.tsx:282 shadow-sm → shadow-paper-up；Library:780 drop-shadow-sm 随 WP4.7。

**风险**：量大但每处机械；触控抬升可能挤压密集列表行高（AnnotationList/SubLibraryMenu 行内多钮并排）——.btn-icon-hit 设计为外扩热区不占布局，逐屏截图核对；z 归档改变浮层相对次序（尤其裁定项 F 的 ChapterDrawer/SelectionFloatingButton 降档）——每处改完真机目验；图标字号 18px→16/20 的视觉变化逐处截图比对。

**工作量**：**L**（约 25 个文件、10 个主题项；机械但触面广）。

**验收**：标准门槛；逐项要求——每个主题项一个提交，亮/暗截图覆盖 Tags/Vocabulary/Atlas/Notes/Auth/批注弹层/设置面板七屏；真机抽查删除钮命中区。

### WP4 ｜ 存量统一·页面级方言收编（与 WP3 并行，依赖 WP1）

**范围**：八个 pages 文件（Home/Library/Knowledge/Import/CustomCloud/Ask/BookDetail/SubLibrary）的**全量收编**——这些文件同时含配方归位与 WP3 类散点（触控/select/语义色/z/图标字号/动效），按文件归属切分后每文件只属本包，整页一次改完一次验收（§5.1）。逐文件改法：

1. **Import 采编台**：:418,:426,:437,:438 → `.btn-secondary`；:452,:477 → `.btn-outline-seal` 或 `.btn-secondary`；:471 输入框 → `.input-field`；:490-492 云端入口圆形图标底块（`rounded-full bg-primary/10`）→ `.icon-tile`（配方自带 shrink-0）；:491 text-2xl → text-icon-md；:396 duration-300 → duration-flow。
2. **CustomCloud**：:514,:536 主 CTA → `<Button variant="primary" className="w-full">`；:582 z-[60] → z-dialog；:588 w-8 h-8 → `.btn-icon-hit`。
3. **Knowledge**：:553-557 修订模式开关 → **按裁定项 G 先裁定后迁移**（aria-pressed 模式钮既非 chip 语义也非 ToggleSwitch，不直接换类名洗成第三方言）；:901 FAB → **按裁定项 H①**（立项 `.fab` 配方，或 `.btn-outline-seal` + 使用处补 shadow-paper-up 挂账——.btn-outline-seal 透明底无投影，现状浮起感 shadow-raised 必须有去处）；:497,:536,:606-607 seal→error 系；:812,:822,:832,:856 w-7 h-7 → `.btn-icon-hit`。
4. **Review 评分行**：:227 → `.btn-outline-seal`、:240 → `.btn-secondary`（text-primary 与现码 on-surface-variant 的差异随归位校正）、:234 已合规——落实 §4 :155 虚勾的真正迁移。
5. **Profile**：:56 圆头像块 → 方印形制（对齐 ProfileSealButton）；:93 duration-500 → duration-flow。
6. **书封圆角 + 封面动效**（主题 B/I）：Library/index.tsx:545,:763,:680,:1001、Search/index.tsx:294、SubLibrary/index.tsx:302、Home/index.tsx:362,:606、BookDetail/index.tsx:281,:286,:289 → 全部消费 WP1 定死的 `.book-cover`/BookCoverImage 持形，全站一档；封面缩放 duration-500（Home:607、Library:553,:771）与 Search:299 在 `.book-cover` 配方定义内定死 duration-flow，消费方不再手写时长。
7. **Library 页收尾**：批量浮条 :850,:852 → 面板形制（rounded-card-lg + z-sheet + shadow-raised，两处裸 z-50 同步归 z-sheet；若用户裁定保留胶囊则 §5 立项统一）；:1082「移出馆藏」text-seal → text-error；:470,:480,:720 w-8 h-8 → `.btn-icon-hit`；:780 drop-shadow-sm → 去投影或 §5 立项。
8. **BookEditDialog**：:51 → rounded-card-lg + shadow-raised、去 border（对齐 ConfirmDialog.tsx:37）；:47 z-[60] → z-dialog。
9. **SubLibrary**：:406 删除确认主按钮 → ConfirmDialog 形制（bg-error text-on-error + rounded-card 方角，与 :399 .btn-secondary 取消键同层方角）；:178 裸 z-40 → z-drawer；:302 书封随第 6 条；:344 浮条随第 7 条。
10. **Ask**：:210 问气泡 vs :216 起答气泡 → 按 WP1 裁定形制统一（推荐两侧纯 card-lg 去裁角，或立 `.chat-bubble` 配方镜像裁角）；:147 select → `<DropdownSelect>`；:174 提问钮 → h-11；:226-227 错误气泡 seal → error 系；:163,:217 text-[18px] → text-icon-sm/md 逐处映射。
11. **PdfTextLayerOverlay**：:130 `rounded-[2px]` 按裁定项 A 定档或 §5 立项「选区高亮矩形」豁免（挂账摘除随本条）。
12. **BookDetail 页收尾**：:268「移出馆藏」text-seal → text-error；:417 w-7 h-7 → `.btn-icon-hit`；书封随第 6 条。

**风险**：页面级改版观感变化最明显（Import 整页、批量浮条形制、书封档位、Knowledge 开关/FAB 形制）——必须逐页亮/暗截图与改前对比留档；书封统一档会让 Library 直角封面出现圆角，属预期变化需在提交说明里写明；裁定项 G/H 未落定前第 3 条不得开工。

**工作量**：**L**（吸收八文件散点后由 M 上调；8 个页面文件、12 项）。

**验收**：标准门槛；逐页（Home/Library/Knowledge/Import/CustomCloud/Ask/BookDetail/SubLibrary）亮暗双截图对比 + lint 三关绿；§4 挂账对应条目按本包归属勾销。

### WP5 ｜ 移动端体验补课·行为与可达性（不依赖 WP1/WP2 的样式，排后因回归面大）

**范围**：样式之外的交互行为修复，行为级验收。

1. **拖拽 cancel 兜底**（主题 J）：ReaderProgressTrack.tsx:144-147 补 `window.addEventListener('touchcancel', handleTouchEnd)`（cleanup 同步 :149-154）；TextReaderFooter.tsx:240-241 补 `onPointerCancel={onSliderCommit}` 与 `onLostPointerCapture` 复位。与裁定书「动效与手势必须可中断」对齐。
2. **prefers-reduced-motion 全局降级层**（主题 I）：index.css 新增 `@media (prefers-reduced-motion: reduce)` 块——装饰动画（shimmer/stagger/bounce）直接关停；阅读器翻页降级：textPageEnter/Exit、book-flip-*、slide-in-* 改 opacity 淡入或直切（保留位置正确性）；同步 WP1 §2.7 写入条款。
3. **GenerationOptionsSheet 移动分支**（该文件归本包，见 §5.1 切分）：:101 `animate-scale-in` → `animate-slide-up`（与 items-end 对位）；:95 `z-[60]` → `z-dialog`（z 与动画同文件同提交，不拆 WP3）。
4. **热区/滑动判据共享模块**（主题 J）：新建 `src/utils/tapZones.ts`（或并入既有 textReaderNavigation.ts），收编 textReaderNavigation.ts:1-2、OriginalTextView.tsx:62、readerPagination.ts:14、TextReader/index.tsx:141-142 与两处 SWIPE 判据（TextReader:107,:2170 vs Reader:54-56,:912-913）——三形态同源消费（分页 30/70、漫画三分、滚动双轴可为三个具名常量，但出自同一模块同一注释来源）；滑动时限（有无 500ms 窗口）统一为一处常量。**顺带补守卫盲区**：这些常量在 .ts 文件、守卫扫不到（check-tokens.mjs:7,:27 仅 .tsx）；index.css 三组离档动画时长（slide-in 0.3s :312-318、text-page 0.6s :736-750、book-flip 900ms :823-848）同步改为引用 tailwind 三档时长变量（翻书 900ms 若无对应档则 §5 立项豁免），CSS 侧不留离档时长盲区。
5. **顺手项（low，非主线）**：ChapterEndPrompt.tsx:15 `bottom-40` 改由消费方传入底栏实际偏移（refuted 条目残值，见 §1.x），同文件的 z-40→z-drawer 归档并入本条同提交（该文件条目归本包，不入 WP3.5）。

**风险**：两阅读器手势是最高回归风险区——拖拽兜底需真机验证三种打断（来电、边缘手势、系统返回）；reduced-motion 只影响开启该偏好的环境，需在 WebView DevTools 模拟验证；tapZones 抽取改三处手感常量，若用户对现有手感有肌肉记忆，数值必须逐一保持不变（本项只收敛出处不改值）。

**工作量**：**M**（代码量不大，回归验证重）。

**验收**：标准门槛；另加——真机走查：进度条拖拽中被系统手势打断后能恢复滚动与推进；两阅读器翻页/翻书/抽屉在 reduce 动效下直切不出错位；滚动/分页/漫画三种形态热区手感回归比对。

### WP6 ｜ 阅读器专项（依赖 WP1 配方修订，验收含真机）

**范围**：问题密度最高的两个阅读器整体走查，样式与触控一起收。

1. **底栏触控抬高**（主题 F）：TextReaderFooter.tsx:148,:163 上一章/下一章 → `.btn-secondary`（WP1 §2.1 备注的密度写法）且命中区 ≥h-11（视觉可 36px 外扩热区）；:188 播报钮 w-9 h-9 → w-11 h-11；TextReaderBottomBar.tsx:225,:252 字号钮、:241 字号选项 h-8、关闭钮 :734 与 ReaderBottomBar.tsx:69 → ≥44px。
2. **进度条 44px 热区**（主题 F）：TextReaderFooter.tsx:232-247——`.progress-slider` 加 44px 透明热区垫层（伪元素扩大命中区，thumb 视觉 18px 不变；input 事件绑在垫层透传）；ReaderProgressTrack.tsx:164 轨道 h-3 外包 44px 高透明命中层；连带 `.ink-slider`（index.css:1112-1117）与 `.temperature-ramp`（:1121-1129）矮滑杆同法；**同文件 :171 进度填充条 duration-150 → duration-instant**（离档时长归档）。
3. **17 处 .btn-icon 手拼收编 + 阅读器图标字号**（主题 G）：TextReaderHeader.tsx:50,69,79,88,97,111,124、Reader/index.tsx:1378-1452（7 处）、SpeechBadge.tsx:52,60,68、ReaderBottomBar.tsx:69、TextReaderBottomBar.tsx:734 → `.btn-icon` + 命中区类；index.css:400 配方注释「推荐 w-9/h-9 起」同步改为「命中区 ≥44px（w-11 h-11 或 .btn-icon-hit 外扩）」（随裁定项 D）。**SpeechBadge 整页归本条**：:30 z-40 → z-drawer、:65,:73 text-[18px] → text-icon-sm/md；TextReaderBottomBar:233,:260,:269,:327,:337,:430,:449 与 ReaderBottomBar:208,:225,:243 的 text-[18px]（10 处）同批逐处映射；Reader 页内大字阶（:1119,:1130,:1240,:1246,:1309）与 TextReader 页内（:2846,:3199,:3258,:3268,:3332,:3471,:3478,:3488,:3491）→ text-icon-lg 或 WP1 裁定的 icon-xl。
4. **底部浮层层板线/圆头/z 统一**（主题 H）：TextReaderFooter.tsx:138、Reader/index.tsx:1464 补 `border-t border-surface-tint/60`（对齐 §2.5 :121）；ReaderBottomBar.tsx:64、TextReaderBottomBar.tsx:728 的 outline-variant/50 线 → surface-tint/60；两个设置面板补 rounded-t-card-lg（对齐 §2.3 :104 与 InBookSearchPanel.tsx:42 正例）；ReaderBottomBar.tsx:61 z-[60] → z-dialog。
5. **阅读器动效与 z 归档**（主题 I/H）：Reader/index.tsx:1339,:1369,:1372,:1464、TextReaderHeader.tsx:44、TextReaderFooter.tsx:138、TextReader/index.tsx:3555 的 duration-300 → duration-flow（滑入类）；Reader 页三处 z-40（:1339 页码徽标、:1350,:1358 顶部提示）→ z-drawer、:1505 与 TextReader:3620 遮罩 z-[45] → z-drawer、:1367 z-50 → 对号令牌——与 WP5 的 reduced-motion 降级同批验证。
6. **语义成对**（主题 D）：Reader/index.tsx:1483-1495 上一页/下一页**先按裁定项 H② 裁定统一圆头再迁移**（推荐统一 rounded-full 图标悬浮靶 + next 换 seal-strong 底去 option-active 误用；若裁方角则两钮同 rounded-card）；Toast.tsx:31、SelectionFloatingButton.tsx:96 两处无条件 option-active 一并归位（SelectionFloatingButton 的 z 与降档随 WP3.5 裁定项 F）。

**风险**：底栏加 border-t/圆头会改变阅读器 chrome 观感，须与「阅读器全屏 chrome 豁免域」（§5 :172）边界对齐——底栏属正文 UI 不在豁免域，改法成立但截图留档；进度条热区垫层不能误吞点击翻页区（热区严格限宽于滑杆容器内）。

**工作量**：**M**（两个阅读器约 8 文件，走查+真机验收占一半工时）。

**验收**：标准门槛；另加——两阅读器亮/暗全 chrome 截图；真机拖动进度条（起拖/中断/提交）、翻页、呼出/收起设置面板走查；`z-sheet` 归档后面板与 Toast 叠放目验。

---

## 4. 机制补强：把裁定变成机器可查的硬闸

### 4.1 check-tokens.mjs 覆盖面扩编（细则见 WP2）

现状 6 条规则只拦直查令牌字面量（check-tokens.mjs:14-21）。扩编后覆盖矩阵：

| 维度 | 新规则 | 机器可判性 | 存量规模（挂账） |
|---|---|---|---|
| 圆角档位 | 白名单正则（full/card/card-lg/lg+单角家族）外全拦 + 任意值 | 精确 | ~63 处 |
| 投影 | shadow-sm 出域 + drop-shadow 族 | 精确 | 2 处 |
| z 协议 | z-[nn] 任意值 + 浮层裸值 30-70 | 精确 | 41 处（17 bracket + 15 z-50 + 9 z-40） |
| 动效时长 | 三档外全拦 | 精确，**仅 tsx 可判**（index.css 与 .ts 闸外，CSS 三组离档动画随 WP5.4 归档） | 18 处 |
| 图标字号 | 图标同行大字阶 + 全 px 魔数 | 精确（行级） | ~90 处（大字阶 56 + text-[18px] 33 + text-2xl 1） |
| 表单 | `<select` 标签 | 精确 | 4 处 |
| 触控目标 | 图标钮**块级**扫描（button 块内尺寸类+图标字样）或 eslint AST | 块级启发式，**需预演误报与漏报**（行级实现已实证漏报：Home:273、Tags:197、Vocabulary:155 多行 JSX） | 37+ 处（w-8 25 + w-7 12，另 40px/32px 零散） |
| 安全区 | 不机器化，走 §2.7 条款 + §6 自查清单 | 不可判 | — |
| i18n 属性 | check-i18n 扫 aria/title/placeholder/alt 裸字面量 | 精确 | 1 处 |

**扫描面边界**：check-tokens.mjs 只扫 `src/**/*.tsx`（:7 ROOT=src、:27 仅 .tsx）——`.ts` 文件与 index.css 永远闸外，属结构性盲区；本方案不为扩扫描面而改脚本架构（把 .ts/css 纳入扫描是独立立项），靠 WP5.4 归档 CSS 时长 + WP2 图标字号/触控规则覆盖主要面。

原则：**机器可判的进闸，不可判的进文档与验收清单**——不为了「守卫全覆盖」而写高误报规则，误报会训练团队忽略红灯；启发式规则（触控块级）必须先全库预演误报与漏报再转硬闸。

### 4.2 挂账白名单机制

- 白名单条目 = `{ file, line, rule, reason, 摘除随: 'WPn#条目' }`，与 design-tokens.md §4 迁移清单一一对应；WP3-6 每收编一条，代码与白名单同提交摘除，§4 勾选。
- 豁免（§5，长期合法）与挂账（§4，短期放行）严格分表：FullscreenViewer、temperature-ramp 等属豁免不占挂账。
- 白名单总量只许降不许升：新代码命中即红（§0.10 零容忍），唯一例外是 WP1 新配方落地前的过渡窗口（在挂账条目里注明）。

### 4.3 文档与代码的同步纪律

WP1 完成后，design-tokens.md §2/§3/§5 与 tailwind.config.js/index.css/Button.tsx 注释四方一致；后续每次 UI 合入按 §6 自查清单执行（新增第 7 条：固定底栏是否带 p[tblr]-safe、图标钮命中区是否 ≥44px）。

---

## 5. 实施顺序、依赖与回滚

### 5.1 顺序与依赖

```
WP1 令牌与配方补齐（含八项用户裁定 + 文档回写）        ← 开工前置：裁定项 A-H 落定
  ├─→ WP2 守卫扩编与挂账白名单（依赖 WP1 的配方名与档位终稿）
  │     ├─→ WP3 全局高频机械迁移（依赖 WP1 配方 + WP2 白名单放行）
  │     └─→ WP4 页面级方言收编（依赖 WP1 配方；与 WP3 并行，按文件归属切分）
  └─→ WP5 移动端行为与可达性（不依赖样式包；排后因回归面大，样式统一后一次走查）
        └─→ WP6 阅读器专项（依赖 WP1 配方注释修订 + WP5 的 reduced-motion 层同批验证）
```

- **WP3 与 WP4 按文件归属切分后并行**：实读证实 Home/Library/Knowledge/Import/CustomCloud/Ask/BookDetail/SubLibrary 八个 pages 文件两包都有条目（如 Knowledge 兼有 WP3 的语义色/触控与 WP4 的开关/FAB；Library 兼有语义色/z-50×4/书封/浮条/drop-shadow），并行必产生同文件提交冲突与 §4 挂账重复勾销——故**这八个文件的全部散点归 WP4（整页一次收编），WP3 只做 components 侧与无交叉页面（Tags/Vocabulary/Atlas/Notes/Auth/Stats），每文件只属一包**；§4 挂账「摘除随」字段按最终归属改写。WP6 在 WP5 之后串行（两包都动 TextReader/Reader/TextReaderFooter/ReaderProgressTrack，共享真机手势验收窗口）；WP5 与 WP3/WP4 文件不交叉（GenerationOptionsSheet 的 z+动画同在 WP5.3 一并做）。
- 每包独立合入独立发布，不存在「半套配方导致页面坏掉」的耦合——WP1 只加配方不改消费方，消费方迁移全在 WP3-6 且逐项可停。

### 5.2 每包回滚方式

| 包 | 回滚方式 |
|---|---|
| WP1 | git revert 单提交；配方类是纯增量（无人消费时零影响），文档回写按段落还原 |
| WP2 | revert 脚本提交即恢复旧守卫；白名单是数据文件，摘错一条白名单单行加回即可 |
| WP3 | 按主题项分提交（触控/select/选中态/语义色/z/字号/aria/导航项各一个），单主题 revert 不影响其他主题 |
| WP4 | 按页面分提交，单页 revert；书封统一档若用户验收否决，revert 对应提交即恢复各页原档 |
| WP5 | 手势兜底是纯增量监听，revert 单提交零残留；reduced-motion 是新增 @media 块，删除即回退；tapZones 抽取保持数值不变，revert 后旧常量原地恢复 |
| WP6 | 按条目分提交（触控/热区/层板线/动效/成对钮），单条 revert；底栏 border-t/圆头若验收否决单独撤 |

### 5.3 总验收（全部包合入后）

1. `npm run lint` 三关 + `npm run typecheck` + `npm run test` 全绿；
2. 守卫挂账白名单清零（§4 全部勾销，§5 豁免表只剩长期合法项）；
3. 亮/暗双模式全页面截图走查一遍（§0.9），重点：Library/Import/Knowledge/Review/两阅读器；
4. 真机走查：全部列表页危险钮命中区、两阅读器手势与进度条、浮层叠放次序——**判据（裁定项 F 落地后验证）：打开章节抽屉（ChapterDrawer）与选区浮钮（SelectionFloatingButton）时触发 Toast，Toast 可见不被压住**（ChapterDrawer 现状 z-[70] 与 z-toast 同层且 DOM 在 ToastHost 之后、无 createPortal，按降档/portal 裁定改法处置后必须复测此场景）。

---

## 附：本方案未覆盖与显式不做

- 不重排信息架构与动线（旧提案 §4.3/§5.3 不在本案范围）；不做版本 bump 与出包；
- 不动「阅读器全屏 chrome」豁免域（§5 :172）的内部语言；不动 FullscreenViewer 黑场白字（已豁免）；
- ChapterEndPrompt 重锚定为 backlog（refuted 条目残值）；提案 §2.10-4 密度分区只随裁定项 D 摘要升格，不整章搬入；
- 各项数值（44px 之外的目标间距、小屏字号下限具体值、icon-xl 像素值、选中态底色方向）均为**建议值**，最终以用户裁定为准。
