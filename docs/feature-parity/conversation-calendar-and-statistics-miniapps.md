# 跨端「对话日历 v2.0」与「对话统计 v1.0」公开小程序契约 v5

> 最新编辑时间：2026-12-28 07:45 (UTC-08:00)

本契约定义官方公开小程序 **「对话日历 v2.0.0」**（PROD `mp-ed1a7c71e6d94147aa2b65e903ce38ae` / TEST `mp-80db86f1f9af4a31b0e0b5effd508996`）与 **「对话统计 v1.0.0」**（PROD `mp-004a442a66c741398f633de45a622e3a` / TEST `mp-789e3f45f7a147d2bde12386dafde325`）在桌面端（`arkme-dsh-plugin`）与移动端（`jotmo-frontend-ios`）统一替代原生会话日历与会话统计的后端委托、安全红线、交互边界与踩坑清单。

## 1. 产品拍板与禁止项（DO NOTs）

1. **双独立公开小程序，零官方特权**：两款小程序均以 `visibility="public"`、`can_customize=true`、`age_rating="12+"` 发布，完全复用公开 MiniApp 权限、安装、授权、改一改与卸载链路。
2. **会话范围与隐私隔离（`B-TOPIC-01`）**：
   - 「对话统计」覆盖普通私聊（`direct`）与普通群聊（`group`）；
   - 「对话日历」在普通私聊（`direct`）、普通群聊（`group`）之上，双端（iOS 与桌面端）统一扩展至「发给自己 / 默认分类 / 普通个人主题」（`quick_note`，复用同一公开小程序，零后端改动）；
   - 严格排除 `team_delegation`、`team_channel`、`privacyLocked` 私聊与私密个人主题（`privacyState === 2` fail-closed 403、双端隐藏小程序入口并保留原生兜底）以及 Arko。
3. **零 ID 泄露与受信宿主定位红线**：
   - 严禁向小程序 WebView 暴露 `chat_session_uid`、`session_uid`、`record_owner_user_id`、`first_record_uid`、`message_uid`、`user_id`；
   - 绑定对话工具（`conversation:mount + chat:read`）强走 Current-Conversation Fence：拒绝跨会话枚举（`listConversations`/`queryConversations`/`resolveConversations`/`listMessageSources`）、强制注入宿主 `chat_session_uid` 并递归剥离响应中 `chat_session_uid`/`session_uid`；
   - `locate_message` 仅允许 `mode="date"`（宿主查本地统计锚点）或 `mode="analysis_source"`（宿主内存持绑定 `chat_session_uid` 调 `/api/v1/chats/{word-frequency|activity-time}/source` 解析），严禁信任前端伪造裸 `(record_uid, owner_user_id)`。
4. **桌面端唯一入口、统一侧栏宿主与受限会话边界**：
   - **常规私聊（`private_chat`）与常规群聊（`group_chat`）**：彻底移除顶栏右上角 `[📅]` / `[📊]` 图标（不受历史 `localStorage` 回滚标记影响），统一由输入框上方 `ArkmeConversationMiniAppStrip` 提供唯一快捷入口（固定排序：`相关安排` → `对话日历` → `对话统计` → `共同群聊`(仅私聊) → 动态挂载小程序；窄窗超宽折叠为带 `maxHeight` + 纵向滚动的 `+N` 弹出菜单）；
   - **未显式挂载保底与卸载联动**：在 `direct` / `group` 会话中，只要官方日历/统计未在市集卸载，即使尚未手动挂载也自动展示保底芯片；市集卸载/重装经 `handleMiniAppUninstalled` / `handleMiniAppInstalledOrGranted` 实时联动隐藏/恢复并关闭已开侧栏；
   - **统一右侧半屏侧栏与授权边界**：点击日历/统计（含用户「改一改」衍生版）统一打开 `ArkmeMiniAppSidebarPanel` → `ArkmeMiniAppPlayerModal`；**仅当节点宿主 `hasBoundConversationChatRead` 校验通过（`grantsConfirmed === true` 且 `chat:read` 范围覆盖当前绑定会话）并下发 `conversationChatReadAuthorized: true` 时**，才允许注入/推送 `reading_date`（含启动脚本、`getContext` 与实时 `context.reading_date` 滚动事件）并在 `mp.host.getSupportedActions` 中合并 `locate_message`；
   - **受限会话与发给自己统一升级**：
     - `privacyLocked` 私聊与 `team_delegation` 群聊严格不挂载输入区小程序条，仅在此两类受限会话的顶栏保留原生 `<ArkmeChatCalendar>` / `<ConversationAnalysis>` 兜底；
     - **发给自己 / 默认分类 / 普通个人主题（非 `privacyLocked`、非 `archiveReadOnly`）**：移除顶栏右上角老旧 `<CalendarBlank>` 与 `<ArkmeSelfCalendarPopover>`，改在输入框左上角（`ArkmeComposerInfoRow` 快捷行，聚焦输入时因无 `destination` 提示保持可见）渲染与移动端一致的 `[📅 N个日期]`（加载中 `日期`，0 天 `0个日期`，由 `calendar.self-statistics` 驱动并响应发消息/归档/删除实时刷新）；点击后在右侧 `ArkmeMiniAppSidebarPanel` 以 `kind="quick_note"` 打开共用的公开「对话日历」小程序，通过本地 `loadBoundConversationStats` 喂入 5 年聚合日历数据（零原始 ID 泄露，其他 `mp.data.chat.*` 与 `analysis_source` 严格 fail-closed 拦截）并通过 `calendarRecords(oldestFirst: true)` 按日期定位当天首条快记；私密主题与只读归档主题保留顶栏原生兜底；`arkme-dsh-client` 零改动。
5. **零新增权限 + 写操作限流**：复用 `chat:read`（允许与 `conversation:mount` 共存，禁与 `conversation:state`/`conversation.collections` 混用）；`words.create` 由 `jotmo-openapi` 强制 `3/min/(user,session)` 与 `60/24h/user` 限流。

## 2. 8 项对话分析委托原语

| JS 桥方法 | `jotmo-backend` OperationID | `jotmo-openapi` 委托路由 | `jotmo-chat` 内部路由 |
| :--- | :--- | :--- | :--- |
| `mp.data.chat.analysis.capabilities` | `getChatAnalysisCapabilities` | `/api/internal/v1/delegate/chat/analysis/capabilities` | `/api/internal/v1/chat/openapi/analysis/capabilities` |
| `mp.data.chat.activity.query` | `queryChatActivity` | `/api/internal/v1/delegate/chat/analysis/activity/query` | `/api/internal/v1/chat/openapi/analysis/activity/query` |
| `mp.data.chat.activity.participants` | `listChatActivityParticipants` | `/api/internal/v1/delegate/chat/analysis/activity/participants` | `/api/internal/v1/chat/openapi/analysis/activity/participants` |
| `mp.data.chat.activity.messages` | `queryChatActivityMessages` | `/api/internal/v1/delegate/chat/analysis/activity/messages` | `/api/internal/v1/chat/openapi/analysis/activity/messages` |
| `mp.data.chat.words.state` | `getChatWordsState` | `/api/internal/v1/delegate/chat/analysis/words/state` | `/api/internal/v1/chat/openapi/analysis/words/state` |
| `mp.data.chat.words.create` | `createChatWordsAnalysis` | `/api/internal/v1/delegate/chat/analysis/words/create` | `/api/internal/v1/chat/openapi/analysis/words/create` |
| `mp.data.chat.words.participants` | `listChatWordsParticipants` | `/api/internal/v1/delegate/chat/analysis/words/participants` | `/api/internal/v1/chat/openapi/analysis/words/participants` |
| `mp.data.chat.words.messages` | `queryChatWordsMessages` | `/api/internal/v1/delegate/chat/analysis/words/messages` | `/api/internal/v1/chat/openapi/analysis/words/messages` |

- 快照过期（下游业务码 `2002`）统一映射 HTTP `409 analysis_snapshot_stale`，前端提示刷新重查；`source_ref` 请求体禁透传至小程序桥。

## 3. 跨端交互口径与布局边界

- **对话日历 v2.0.0**：桌面宽屏双列多月历、实时同步对话滚动 `context.reading_date` 高亮、内置离线农历/悬停计数条、零 ID `mode="date"` 定位（桌面 `dismiss: false` 保持侧栏打开，移动端 `dismiss: true` 收起 Sheet）。
- **对话统计 v1.0.0**：活跃时间（24h 堆叠柱状图 + 7×24 动态分位热力图）+ 词频统计（Top 榜单 / 词云、手动触发分析与异步轮询）+ 时间范围/发送人筛选 + 命中消息列表钻取与 `mode="analysis_source"` 定位；两端独立卸载互不影响。

## 4. 6 仓源码锚点

- `jotmo-chat`: `internal/chat/openapi_analysis_session_kind.go`、`gin/api/chat_openapi_analysis_internal.go`
- `jotmo-openapi`: `gin/api/internal_delegate_analytics.go`
- `jotmo-backend`: `internal/extensionruntime/miniapp_chat_analysis_policy.go`
- `jotmo-extension-publish`: `examples/conversation-calendar/`、`examples/conversation-statistics/`、`internal/publication/miniapp_validator.go`
- `arkme-dsh-plugin`: `src/client/ArkmeConversationMiniAppStrip.tsx`、`src/client/ArkmeSelfCalendarChip.tsx`、`src/client/ArkmeMiniAppSidebarPanel.tsx`、`src/client/ArkmeMiniAppPlayerModal.tsx`、`src/client/miniapp-player/miniapp-player-grant-actions.ts`、`src/client/conversation-miniapp-locate.ts`、`src/client/ArkmeSidebar.tsx`、`src/services/calendar-service.ts`、`src/miniapps/desktop-runtime.ts`、`src/host-api.ts`
- `jotmo-frontend-ios`: `Sources/JotmoCore/MiniAppBuiltInCalendarPackage.swift`、`Sources/JotmoCore/MiniAppBridge.swift`、`App/NativeChatVisualStatisticsHost.swift`、`App/NativeChatView.swift`、`App/NativeMiniAppShellView.swift`

## 5. 实测与评审踩坑清单（Gotchas）

1. **旧迁移群聊 `policy == nil`**：`jotmo-chat` 中 `LoadChatPolicy` 对未建策略行旧群返回 `(nil, nil)`，须按 `BuildDefaultChatPolicy` 兜底（与 `buildReadableConversationOwnerItems` 对齐），避免旧群聊误报 404。
2. **原生 source 定位契约**：`/api/v1/chats/{word-frequency|activity-time}/source` 必传 `scope` 与 `schema_version=1`，且返回 `record_owner_user_id` 为**字符串**（桌面与 iOS 均须兼容 string/int）。
3. **严格参数校验**：`conversation_activity` 定位强制 `hour ∈ [0,23]`、`weekday ∈ [1,7] | null`；日期校验须做 UTC Date 回环校验拒绝 `2026-02-31` 等假日期；`sender > 200` 失败闭合。
4. **本地统计 Provider 与 `mutual_active_days`**：绑定会话下 `mp.data.chat.stats` 优先走 `/api/v1/chats/session/statistics` 宿主本地统计并剥离裸坐标，确保 TEST 与 PROD 行为一致。
5. **iOS 桥与 Dock 竞态**：`MiniAppBridge.handleHostDispatchAction` 必须放行 `analysis_source` 并强检 `chat:read`；三处 `locate_message` 在 `await` 后均须重检 `isCurrent/dockIsCurrent`；Dock 日历/统计可见性回调须用同步镜像布尔防 `NativeMainQueueStateRelay` 竞态。
6. **桌面端授权弹窗 `conversation:mount` / `room:*` 固定范围红线**：`miniapp-player-helpers.ts` / `miniapp-player-grant-actions.ts` / `ArkmeMiniAppConsentOverlays.tsx` / `ArkmeMiniAppSettingsAndDiag.tsx` 必须将 `conversation:mount` / `conversation:state` 固定映射为 `range="conversation"`、将 `room:session` / `room:state` 固定映射为 `range="room"`，严禁落入默认 `range="created_by_app"` 导致启动前权限确认报 `conversation:mount 权限仅支持 range="conversation"`。
7. **桌面端 `quick_note` 上下文严格隔离与 `supported_kinds` 兼容**：live 公开「对话日历 v2.0.2」manifest 声明 `supported_kinds: ["direct", "group"]`，桌面运行时 `validateManifestConversationContext`（含在线 `openCloud` 与本地缓存 `tryOpenCloudFromLocalCache` 两条路径均须传入 `extensionId`）对官方对话日历 ID 放行 `quick_note` 上下文，并在 `bridge-dispatch.ts` 对 `quick_note` 实施强围栏（仅允许 `mp.data.chat.stats` 走本地 `loadBoundConversationStats`，其余 `mp.data.chat.*` 与任何显式 `chat_session_uid` 一律 fail-closed 拒绝）。
8. **桌面端秒开与离线可用（零小程序重发）**：
   - `desktop-runtime.ts` 对已确认授权（`grantsConfirmed === true`）的 `single_card` 放行 Local-First 0ms 打开并支持 30 天有界离线传输错误兜底；
   - `CalendarService` 将非私密/非委派会话的 `selfStatistics`、`chatStatistics` 持久化至 SQLite `calendar_stats_cache`（与仅留宿主内部的 `calendar_day_anchor_cache` 分表，且写入/读取双点核验隐私锁，先缓存后上锁即刻驱逐）；
   - `http-server.ts` 在 `hasBoundConversationChatRead(session)` 时于首帧注入脱敏 `window.__ARKME_BOOTSTRAP__.chat_stats`（对齐 iOS `MiniAppChatSheetBootstrap`），令线上 `v2.0.2` 0ms 首绘且断网不清空日历；`ArkmeMiniAppSidebarPanel` 透传 `timezone`/`timezoneOffsetMillis` 并延迟 180ms 展示「正在加载…」消除快开闪烁；
   - 离线点选日期定位：`direct`/`group` 命中宿主持久化 `anchor` 0ms 定位；`quick_note` 优先命中 `calendar_day_anchor_cache` 及 `send_to_self` 本地 `self_feed_rows` / `record_cache`（剔除锁定与删除记录，无本地记录诚实提示联网），绝不伪造跳转成功。
9. **PROD 发版顺序红线**：必须先发布 4 个后端仓 PROD → 发布「对话日历 v2.0.0」与「对话统计 v1.0.0」公开版并回填 `releaseExtensionID` → 再发布桌面端与 iOS TestFlight。

## 6. 跨端验收检查项

- [ ] 私聊与旧迁移群聊下 8 个分析原语全通，响应零敏感 ID 字段泄露，`privacyLocked` 返回统一 404 且隐藏入口；
- [ ] 桌面端常规私聊与常规群聊顶栏无 `[📅]` / `[📊]` 图标，统一从输入框上方快捷条打开右侧半屏侧栏，滚动实时同步 `reading_date`（未获确认 `chat:read` 授权的小程序零泄露），点击定位保持侧栏打开；
- [ ] 隐私锁私聊与团队委托群聊不渲染输入区小程序条，仅顶栏保留原生兜底；发给自己 / 默认分类 / 普通个人主题顶栏无老日历图标、输入框左上角展示 `[📅 N个日期]`（聚焦保持可见）并点击打开共用「对话日历」右侧侧栏，私密/归档主题保留顶栏原生兜底；
- [ ] 桌面端首次手动授权「对话日历」（及任意 `conversation:mount`/`conversation:state`/`room:*` 小程序）点击「同意授权并启动」一次通过，零 `仅支持 range="conversation"` 报错；
- [ ] iOS 物理真机对话底部 Dock 展示 `[对话日历]` 与 `[对话统计]`，Sheet 打开/钻取/定位闭环且全过程 0 `即我 xxx ms` 卡顿。
