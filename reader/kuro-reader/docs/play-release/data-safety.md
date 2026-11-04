# Data Safety 表单逐项答案（Play Console → App content → Data safety）

> 口径基于 Google 官方定义：**Collection** = 数据离开设备传给开发者或第三方。
> Kuro 无开发者服务器、无遥测 SDK；唯一的设备外传输都发生在「用户自己配置的端点」上。
> 推荐采用**保守方案 A**：把 AI 触发时的书籍片段传输如实申报为收集（勾 Ephemeral），
> 其余一律不收集。审核一致性最稳，且与 docs/privacy.html 第 2 节完全对应。

## 第一层：Does your app collect or share any of the required user data types?

选 **Yes**（按方案 A；仅一项，见下）。

## 第二层：数据类型逐项

| 数据类型 | 是否收集 | 说明 |
|---|---|---|
| **Other user-generated content**（其他用户生成内容） | ✅ 收集 | 用户触发知识库生成时，所选书籍正文片段从设备直发用户自配的 AI 端点 |
| Location / Personal info / Financial info / Health & fitness / Messages / Photos & videos / Audio / Files & docs / Calendar / Contacts / App activity（浏览历史等）/ Web browsing / Device or other IDs（安装 ID 等） | ❌ 全不收集 | 无遥测/广告 SDK；阅读记录、进度、批注全部只存设备本地 |

## 第三层：Other user-generated content 的字段

| 表单问题 | 答案 | 理由 |
|---|---|---|
| Collected（收集） | ✅ | 触发生成时片段离开设备 |
| Shared（与第三方共享） | ❌ | 开发者不经手、不中转；接收方是用户自己配置的端点 |
| Processed ephemerally（临时处理） | ✅ | 服务端仅推理，应用不落任何远端存储；结果只回设备 |
| Purposes → App functionality | ✅ 唯一用途 | 知识库生成功能本体 |
| Data encrypted in transit | ❌（如实） | 支持用户自配 http 局域网端点（rclone 等场景）；https 端点天然加密，但表单按最保守口径答「否」并在描述说明 |
| Users can request deletion | ✅ | 数据在设备上，用户删书/清数据即全部删除（隐私政策第 1 节） |

## 其余章节答案

- **Is data collected optional or required?**：可选（不配置 AI 服务完全不产生传输）。
- **Account deletion**：App does not support account creation（无账号体系，整个章节免答）。
- **Security practices 页**：如上表答「encrypted in transit: No」时 Console 会提示将向用户展示「未加密」字样——这是如实口径；若团队裁定主场景均为 https，可改答「Yes」，但 http WebDAV 场景仍在，故默认建议保持「No」+ 描述披露。

## 与隐私政策的对应关系（审核一致性）

| Data safety 声明 | 隐私政策条款 |
|---|---|
| 仅收集 Other user content / ephemeral / app functionality | §2 AI 功能（BYOK 直发用户端点） |
| 不共享、不出售 | §6 无广告无追踪无出售 |
| 设备本地删除 | §1 数据存储（卸载即删） |
| 不收集 ID/位置等 | §5 权限用途表（无敏感权限） |
| Android Auto Backup | §5（备份进用户自己的 Google 账号，Google 官方口径不算收集，无需申报） |
