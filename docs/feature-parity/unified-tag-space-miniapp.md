> 最新编辑时间：2026-12-28 18:45 (UTC-08:00)

# 统一多级标签管理小程序（「标签空间」Sheet MiniApp）跨端契约 v2

## 1. 功能定位与 DO NOTs 红线
- **统一形态**：全端（iOS / Android / 桌面端）统一使用官方公开 Sheet 小程序「标签空间」（`examples/tag-space` v1.1.0，PROD `mp-ea5cd070844748cbbd41a374f28bd69b` / TEST `mp-801e19df6c39463d826d7fbddb36c8c7`，`presentation: "sheet"`、`sheet_expandable: true`、`boot_cache: "swr"`、`activity_semantic_v1`），严禁另建原生全屏标签页。
- **零原文改写 + 永久可恢复**：手动消除仅写入本人隔离的 `record_tag_suppression` 元数据（`global_tag` 全局隐藏、`record_tag` 单条移除）并附单调 `revision` 防并发误恢复，**严禁改写或删除快记/聊天原始文本**；回收站（「已消除」）永久保留且支持单条/批量恢复。
- **零存在性泄露（B-TOPIC-01 + 聊天硬隔离）**：
  - 严禁返回隐私锁记录、私密主题及其子孙主题、隐私锁私聊/群聊、已撤回/退群消息、`TeamMessage`、非本人发送的聊天消息（`我的` 视图）的任何正文、标签名或计数；`listSuppressedTags` 严格对齐写侧（`include_chat=false`），仅要求 `record:read(range=all)`，只返回 `global_tag` 与 Self/Topic（`OriginKind 1/2`）`record_tag` 规则，不回查 `jotmo-chat`、不暴露聊天内部 `record_uid`，非预期行 fail-closed 静默丢弃且不泄露计数或偏移。
  - `jotmo-record` 聊天标签投影使用 `RecordTagProjectionStateChatVisible = 3`，抑制态落盘为 `RecordTagProjectionStateHidden = 2`，严禁污染旧接口。
  - `mp.activity.emit` 与 `mp.companion.setState` 严禁拼入标签原文、聊天正文、联系人名或 PII（`tag_space.tag.suppressed` / `tag_space.tag.restored` 仅上报固定枚举与标量计数）。
  - 严禁在 Sheet 内放底部自定义固定栏（撤销条/确认条统一置顶）。
- **最小权限与老版本兼容红线**：
  - 消除/恢复走独立最小权限 `tag:manage`（`range: "all"`、`required: false`、`min_bridge_version >= "2.11.0"`，允许与个人 `conversation:mount` 共存，严禁开放给 `strict_isolated` 或自动授予）；**严禁**对 `conversation:mount` 放开 `record:write`。
  - `jotmo-extension-publish` `ResolveInstallWithOptions` 在未指定 `version` 且 `client_bridge_version < latest.min_bridge_version` 时自动回退到最新兼容稳定版（如 iOS 2.10.0 自动命中 `v1.0.2`，2.11.0 命中 `v1.1.0`）。

## 2. 源头防噪与消除/恢复交互边界
1. **源头代码降噪（Parser v2 + Backfill v2）**：
   - `jotmo-record/internal/hashtagparse/parser.go` 跳过严格配对的 Markdown 代码围栏（```` ``` ```` / `~~~`）与配对行内代码（`` `...` ``），并保守排除 `#/` 路由、3/4/6/8 位 CSS 十六进制色值（保留 4 位年份如 `#2026` 及合法英文词如 `#cafe`/`#add`）、常见编译/注释指令（`#include`/`#define`/`#pragma`/`#ifdef`/`#endif`/`#noqa` 等）、Excel 错误与纯符号标签。
   - `AutoTagBackfillVersionCurrent = 2` 自动增量清理存量 `Parser` 来源的代码误提取标签，**100% 保留 `ManualInput` 手工标签与已生效消除规则**。
2. **手动消除与回收站**：
   - 浏览页「整理」进入多选批量消除，内置客户端启发式「勾疑似代码」仅预勾选不自动提交；详情页顶栏「消除」支持同时消除子标签；单条快记/主题卡支持「移出此标签」（聊天记录因无 `record_uid` 仅支持全局消除标签）。
   - 同步读时叠加过滤覆盖 `queryTagTree`、`queryTagRecords` 及旧 `/api/v1/records/tags/list`（含游标补页），消除后立即在标签空间与 `#` 输入联想消失；顶部 Undo 条带 `expected_revision` 支持即时撤销。
3. **跨端入口（含桌面端 3 大入口）**：
   - **快记快捷芯片**：桌面端 `ArkmeConversationComposer` 在 `[N个日期]` 右侧挂载 `ArkmeSelfTagSpaceChip`（`[# 标签]`），侧栏打开 `ArkmeMiniAppSidebarPanel`。
   - **消息气泡 `#xxx` 点击**：快记/主题/私聊/群聊气泡点击 `#xxx` 通过 `ArkmeTagClickContext` 路由至标签空间侧栏（支持 `liveLaunchParams` 热切换无重载），隐私锁来源静默吞掉，未启用/卸载时降级 `showTagSearch`。
   - **桌面左侧主导航**：`ArkmeProductNavigation` 固定核心入口 `# 标签`（`arkmeUi.showTagSpace`）全局随时呼出标签空间。
4. **原文回跳**：`本聊` 走 `locate_message({ mode: 'sequence', sequence })`；快记 `我的` 优先 `locate_message({ mode: 'record', record_uid })`（桌面端 `verifyBoundConversationQuickNoteRecordRead` 仅需 `record:read`，不依赖可选 `chat:read`），其他来源或桌面独立窗走 `mp.ui.openEvidence`。

## 3. 接口、权限与核心源码锚点
- **JS Bridge 6 原语（`bridge_version >= 2.11.0`）**：
  - `mp.data.tag.tree` → `queryTagTree`（`record:read` + 可选 `chat:read`）
  - `mp.data.tag.records` → `queryTagRecords`（`record:read` + 可选 `chat:read`）
  - `mp.data.tag.conversationMessages` → `queryConversationTagMessages`（`chat:read`，当前会话硬围栏）
  - `mp.data.tag.suppress` → `suppressTags`（`tag:manage`, `range=="all"`, 批量 1..100，`include_chat: false`）
  - `mp.data.tag.restore` → `restoreTags`（`tag:manage`, `range=="all"`, 批量 1..100，支持 `expected_revision`）
  - `mp.data.tag.listSuppressed` → `listSuppressedTags`（`record:read`, `range=="all"`, `include_chat: false`，仅 `global_tag` 与 Self/Topic `record_tag`）
- **核心锚点**：
  - `jotmo-record`: `internal/hashtagparse/parser.go`, `internal/recordtag/{constants,suppression,repository,mutation}.go`, `gin/compound/{record_tag_auto,record_tag_unified,record_tag,record_tag_suppression}.go`, `gin/api/content_openapi_tag_internal.go`
  - `jotmo-openapi`: `gin/api/{internal_delegate,internal_delegate_tag}.go`
  - `jotmo-backend`: `internal/extensionruntime/{miniapp_policy,miniapp_tag_policy}.go`
  - `jotmo-extension-publish`: `examples/tag-space/{manifest.json,index.html,assets/app.js,assets/style.css}`, `internal/extension/miniapp_models.go`, `internal/publication/{miniapp_validator,miniapp_service,miniapp_open_policy,service}.go`
  - `arkme-dsh-plugin`: `src/miniapps/{types,validator,self-heal,desktop-runtime.ts,desktop-runtime/bridge-script.ts,desktop-runtime/open-policy.ts,desktop-runtime/bridge-dispatch.ts}`, `src/host-routes/extensions-miniapps-remote.ts`, `src/client/{tag-space-miniapp-config,ArkmeSelfTagSpaceChip,ArkmeConversationComposer,ArkmeProductNavigation,ArkmeRichText,ArkmeSidebar,ArkmeMiniAppSidebarPanel,ArkmeMiniAppPlayerHost,ArkmeMiniAppPlayerModal,conversation-miniapp-locate,ui-controller}.ts(x)`
  - `jotmo-frontend-ios`: `Sources/JotmoCore/{MiniAppBridge,MiniAppContainer,MiniAppPackageStore,MiniAppSecurityPolicy}.swift`, `docs/contracts/miniapp-bridge-contract.json`
  - `jotmo-frontend-android`: `core/src/main/kotlin/com/jotmo/runtime/miniapp/{MiniAppBridge,MiniAppWebBridgeCore,MiniAppSecurityPolicy,MiniAppPackageStore}.kt`

## 4. 关键踩坑与验收清单
- **踩坑 1（`selected_chats` 混传）**：`queryTagTree`/`queryTagRecords`/`listSuppressedTags` 主 scope 为 `record:read`，`chat:read` 的 `AllowedChatSessionUIDs` 必须仅放 `GrantedScopes["chat:read"]`，严禁写入顶层 `decision.AllowedChatSessionUIDs`。
- **踩坑 2（快记定位不依赖可选 `chat:read`）**：桌面端 `miniapps.desktop.resolve-conversation-locate` 的 `mode: 'record'` 必须走 `verifyBoundConversationQuickNoteRecordRead`（仅核验 `record:read`），不可误走 `verifyBoundConversationChatRead`。
- **踩坑 3（`record_uid` 零泄露）**：聊天记录不暴露 `record_uid`，因此 `record_tag` 单条移除严格限定 `Self/Topic` 记录；聊天标签清理通过 `global_tag` 全局隐藏完成。
- **验收项**：① Parser v2 与回填 v2 清理代码噪音且保留 `#2026`/`#cafe`/手工标签；② 全局/单条消除立即在标签树、记录与 `#` 联想隐藏且原文零变更；③ 顶部撤销（含并发 `expected_revision` 校验）与回收站永久恢复正常；④ 2.10.0 旧端无缝命中 `v1.0.2`、2.11.0 新端命中 `v1.1.0`；⑤ 桌面端 3 大入口全通且隐私锁 0 泄露；⑥ iOS 真机 0 卡顿。
