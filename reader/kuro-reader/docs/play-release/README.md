# Google Play 上架规范调研与本项目对照（2026-10-25）

> 本目录是 Kuro Reader 冦 Google Play 上架的一次性调研 + 合规改造记录。代码改造已随本目录一并落库；
> 剩余需要**人工在 Play Console 操作**的事项见文末清单。

## 一、规范调研结论总表

| # | Play 要求 | 本项目现状（改造前） | 本次动作 | 状态 |
|---|---|---|---|---|
| 1 | **Target API 36**：2026-08-31 起新 app 与更新必须 target Android 16（API 36）；存量 app 需 ≥35 才可被发现 | targetSdk/compileSdk = 35 | `variables.gradle` 与 Manifest `uses-sdk` 升 36；Capacitor 8 官方支持 | ✅ 已改 |
| 2 | **AAB 格式 + Play App Signing**：新 app 只能以 AAB 提交 | 只出 APK | `bundleRelease` 收尾自动改名 `kuro-reader-v<版本>.aab`；Play App Signing 见提交清单 | ✅ 构建就绪 / 人工注册 |
| 3 | **64 位支持**：含原生库的 app 必须带 arm64-v8a | **零原生库**（piper 为 WASM，纯 WebView 应用） | 无需动作 | ✅ 天然合规 |
| 4 | **16 KB 页对齐**：2025-11-01 起针对含原生库的 app（截止日多次延后，以 Console 提示为准） | 零 `.so`，不受 ELF 对齐校验约束 | 无需动作 | ✅ 天然合规 |
| 5 | **All files access（MANAGE_EXTERNAL_STORAGE）**：仅文件管理器/杀毒/备份等核心用途可申报，需演示视频 | 声明了但**代码零使用**（导入走系统文件选择器，数据全在应用私有 IndexedDB） | Manifest 删除该权限及配套 legacy 存储权限（READ/WRITE_EXTERNAL_STORAGE、requestLegacyExternalStorage） | ✅ 已删，免申报 |
| 6 | **精确闹钟（SCHEDULE_EXACT_ALARM）**：使用需在 Console 专项申报核心用途 | 由 local-notifications 插件清单并入，但应用只用「立即上屏」非精确通知 | Manifest `tools:node="remove"` 剔除 | ✅ 已剔，免申报 |
| 7 | **前台服务权限申报**：target API 34+ 使用 FGS 必须填 Console 申报表（类型用途说明 + 演示视频） | mediaPlayback（听书）+ dataSync（知识库生成）两个服务，Manifest 类型声明齐全 | 申报文案与演示视频脚本 → [declarations.md](declarations.md) | 📋 待人工填表 |
| 8 | **预测性返回**：target 36 默认启用 OnBackInvokedCallback 路径，WebView 应用是已知回归高发区 | 返回键走 `@capacitor/app` 的 `OnBackPressedDispatcher`（androidx 现代路径，兼容预测性返回） | Manifest 显式 `enableOnBackInvokedCallback="true"` 表达意图；提交前建议在 API 36 设备冒烟 | ✅ 机制兼容 / 留验证项 |
| 9 | **隐私政策**：所有 app 必须提供公开 URL，商店与应用内均可达 | 无 | 新增 [docs/privacy.html](../privacy.html)（中英双语）；设置页新增入口；商店 URL 填仓库 blob 直链 | ✅ 已建 / 人工填 URL |
| 10 | **Data safety 表单**：必须申报，且需与实际行为一致 | 未申报 | 逐项答案 → [data-safety.md](data-safety.md) | 📋 待人工填表 |
| 11 | **AI 生成内容政策**：面向用户产出 AI 内容的 app 必须内置举报/反馈通道 | 知识库 AI 产物无反馈入口 | 设置「关于」+ 知识库中枢页新增反馈入口（GitHub issue 模板链接） | ✅ 已加 |
| 12 | **账号删除**：提供账号注册的 app 必须支持删除 | 无账号体系（本地优先） | Console 选「应用不支持账号创建」即可 | ✅ N/A |
| 13 | **广告/内购申报** | 无广告、无内购、无遥测 SDK | Console 如实选 No；字体等资源全部自托管 | ✅ N/A |
| 14 | **内容分级问卷** | 工具型阅读器，无内建 UGC 分发 | 建议答案 → [declarations.md](declarations.md) | 📋 待人工填问卷 |
| 15 | **明文流量**：允许但需自律 | `usesCleartextTraffic=true`（rclone 等 http 局域网 WebDAV 是刚需） | 保留；已在隐私政策与 Data safety 中如实披露 | ✅ 保留并披露 |
| 16 | **应用语言**：localeConfig 让 Android 13+ 显示「应用语言」设置、商店语言支持有据可依 | 五语言 i18n 已落地但未登记 | 新增 `locales_config.xml`（zh-CN/zh-TW/en/ja/ko）并挂 Manifest | ✅ 已加 |

主要来源（官方）：
- Target API：[developer.android.com/google/play/requirements/target-sdk](https://developer.android.com/google/play/requirements/target-sdk)、[Play 政策页](https://support.google.com/googleplay/android-developer/answer/16561298)
- 16 KB：[developer.android.com/guide/practices/page-sizes](https://developer.android.com/guide/practices/page-sizes)
- All files access：[support.google.com .../10467955](https://support.google.com/googleplay/android-developer/answer/10467955)、[developer.android.com/training/data-storage/manage-all-files](https://developer.android.com/training/data-storage/manage-all-files)
- FGS 申报：[support.google.com .../13392821](https://support.google.com/googleplay/android-developer/answer/13392821)
- AI 生成内容：[support.google.com .../13985936](https://support.google.com/googleplay/android-developer/answer/13985936)（2024-01-31 生效）
- 预测性返回：[Behavior changes: Android 16](https://developer.android.com/about/versions/16/behavior-changes-16)
- Capacitor 8 SDK 36：[capacitorjs.com/docs/updating/8-0](https://capacitorjs.com/docs/updating/8-0)

## 二、本次代码改造明细

1. `android/variables.gradle`：compileSdk/targetSdk 35 → **36**；`android/gradle.properties` 加 `android.suppressUnsupportedCompileSdk=36`（AGP 8.7.3 官方验证到 35，构建兼容，抑制提示）。
2. `android/app/src/main/AndroidManifest.xml`：
   - 删 `MANAGE_EXTERNAL_STORAGE` / `READ_EXTERNAL_STORAGE` / `WRITE_EXTERNAL_STORAGE` / `requestLegacyExternalStorage`；
   - `tools:node="remove"` 剔除插件并入的 `SCHEDULE_EXACT_ALARM`；
   - 加 `android:localeConfig="@xml/locales_config"`、`android:enableOnBackInvokedCallback="true"`；
   - `uses-sdk` target 36。
3. `android/app/src/main/res/xml/locales_config.xml`：登记五语言。
4. `android/app/build.gradle`：`bundleRelease` 收尾自动把 `app-release.aab` 复制为 `kuro-reader-v<版本>.aab`（产物名与 APK 规则对齐，纯 ASCII 命名守约）。
5. `src/constants/externalLinks.ts`（新）：隐私政策与 AI 内容反馈两个站外链接的唯一出口。
6. 设置页新增「关于」区（隐私政策 + 报告 AI 生成内容两行）；知识库中枢页底部新增 AI 内容反馈链接；i18n 四语补译 6 keys。
7. `docs/privacy.html`（新）：中英双语隐私政策；下载页 footer 增链。

### 权限最终形态（合并清单口径）

`INTERNET`、`ACCESS_NETWORK_STATE`、`WAKE_LOCK`、`FOREGROUND_SERVICE`、
`FOREGROUND_SERVICE_MEDIA_PLAYBACK`、`FOREGROUND_SERVICE_DATA_SYNC`、`POST_NOTIFICATIONS`、
`RECEIVE_BOOT_COMPLETED`（插件并入，恢复已排定通知）。
全部有明确用途且在隐私政策第 5 节逐一披露；无任何存储/位置/通讯录等敏感权限。

## 三、提交流程（人工步骤清单）

1. **开发者账号**：个人账号一次性 $25。注意 2023-11 后注册的**个人**账号需先走封闭测试（约 20 名测试者 opted-in 持续 14 天，以 Console 实际提示为准）才能申请生产访问；组织账号无此要求（需 DUNS 验证）。
2. **创建应用**：默认语言选 zh-CN，名称/简介见 [store-listing.md](store-listing.md)。
3. **Play App Signing**：首次上传 AAB 时按引导开启（推荐让 Google 托管上传密钥；本仓库 `keystore.jks` 作为上传密钥，**切勿丢失**，丢失后需重置并等待数天生效）。上传 `android/app/build/outputs/bundle/release/kuro-reader-v<版本>.aab`。
4. **App content 逐项申报**：见 [declarations.md](declarations.md)（隐私政策 URL、Data safety、FGS、内容分级、目标受众、广告、账号删除）。
5. **商店素材**：见 [store-listing.md](store-listing.md) 与 `assets/` 目录（icon-512、feature-graphic 已生成；截图复用 `docs/screenshots/`，注意发布前重截 v1.39 界面）。
6. **测试轨道**：internal → closed testing 满足个人账号门槛 → production。
7. **审核预期**：工具类阅读器 + 权限已最小化，主要人工审查点是 FGS 演示视频与 Data safety 一致性；预发布报告（Pre-launch report）跑完无崩溃再提审。

## 四、遗留风险与验证项

- **API 36 真机/模拟器冒烟**：预测性返回在 Android 16 上默认启用，`@capacitor/app` 的 dispatcher 路径理论兼容，提交前建议在 API 36 设备实测「返回键：浮层→路由后退→退出」三段行为。
- **dataSync 6 小时上限**（Android 15+ 平台行为）：单次连续生成超 6h 会被系统 onTimeout 终止服务，与听书 mediaPlayback 同一平台边界，非提交阻断项。
- **明文流量**：`usesCleartextTraffic` 为 rclone/http 局域网场景保留；若未来 Play 政策收紧，可改 networkSecurityConfig 收窄域名面。
- **隐私政策 URL**：当前用仓库 blob 直链（免部署）；若要求更正式可开 GitHub Pages，只需改 `src/constants/externalLinks.ts` 与 Console 一处。
