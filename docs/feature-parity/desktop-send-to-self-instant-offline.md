# 桌面端「发给自己」本地缓存秒开与全离线读写契约 v1

> 最新编辑时间：2026-12-28 08:17 (UTC-08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）消除进入「发给自己」长等待并实现完全离线可进入、可读缓存、可撰写发送且联网自动云同步的架构口径、隐私安全底线与避坑项，供 Android / HarmonyOS / iOS / Web 跨端对齐参考。

## 1. 产品拍板与明确禁止项（DO NOTs）

- **严禁让进入「发给自己（全部）」被远端 `sources.list(directory: 'send_to_self')` 阻塞**：
  - 左侧或顶部切入「发给自己」时，`ArkmeSidebar` 必须通过当前账号已激活的 `arkmeChatDirectory.projection.sendToSelf`（强制剥离 `latestPreview` 与活跃时间，零未核验预览泄露）或 `<1ms` 纯本地 `sources.self-target` 立即确立 `effectiveAggregateSource`，让 SQLite `SelfFeedCache` 读取与输入区同步解锁，不再等待 5 端点远端目录返回。
  - **例外（强门禁）**：在线态下若 `selfTopicDirectory` 明确返回权威错误（`activeSelfSourcesResolution.status === 'error'`，如 `login-required`「请重新登录」或硬隐私失败），严禁回退 `localSelfTarget`，必须保持输入区卸载并展示错误与重试入口；仅在明确离线（`navigator.onLine === false`）且本地隐私权威仍允许缓存时才可回退。
- **严禁以离线容错名义放松个人隐私锁 fail-closed 防线**：
  - `ArkmePrivacyVisibilityService` 仅对**纯传输层断网不可达**（`ArkmePluginError` 且 `code === 'arkme-network-error' && upstreamStatus === undefined`）放行保留当前本地状态、不污染 `unavailableUsers` 与不误发硬撤销；
  - 凡带 `upstreamStatus` 的上游失败（如 HTTP `502`/`500`）、超时、不完整或畸形 `/api/v1/records/privacy/visibility-snapshot`、隐私 epoch 推进或 `content_access_state === 2`，必须继续触发去重硬撤销、清空预览、扣留 `cacheOnly` 与拒收旧响应，直至后续 `200` 快照核验通过；**已处于 unverified 状态后再断网绝不可清除 unverified 标记**。
  - `self_feed_locks` 与 `self_feed_deletions` 必须持续过滤 SQLite `self_feed_rows`、`record_cache` 待同步项以及 `fileSendTasks`（同时过滤 `task.recordUid` 与 `task.result?.itemUid`）。
  - `SelfTopicDirectoryCache` 冷启仍只保留剥离 `latestPreview` 的固定入口（`send_to_self`/`default_category`），绝不在未获当前 Host 核验前暴露任何主题行。
- **严禁将离线暂存发送展示成刺眼的红字失败噪音，亦严禁在离线创建时依赖任何远端写接口**：
  - 离线进入「发给自己」发纯文本/本机已暂存附件直接落 `FileTransfers` 本地持久账本（`text-sends.json` / `state.json`）并立即展示在消息流底部；
  - 当 `selfWorkspace` 处于离线且任务因可重试网络错误处于 `failed` 时，状态行展示平静中性文案 `已存本机，联网后同步`（保留点击恢复菜单）；
  - `send_to_self`（全部）聚合展示同账号下 `send_to_self:`、`default_category:`、`topic:` 的个人未完成任务（严格隔离 `private_chat`/`group_chat`，且切入具体 `topic`/`default_category` 时仍严格按单源过滤）。
- **严禁无界刷盘或破坏既有 `ConversationCachePrewarmer.setSources()` 契约**：
  - `setSources()` 继续过滤 `send_to_self`；「发给自己」空闲预热通过显式 `setSelfSource(source)` 接入，先查 `arkmeSelfPrivacyAuthority.canUseLocalSelfCache(accountKey)` 再探 `cacheOnly`（SQLite 已有提交则 0 远端请求），离线/切后台/前台切入即时让路。
- **严禁新增 `ArkmeService` 公开 Facade 方法破坏架构门禁**：联网重连唤醒复用既有 `fileSendTasks(sourceRef?, watchTaskRefs?, wake)` 与 `'files.send.tasks'` 路由（`params.wake === true`，同账号 `1500ms` 节流防网络抖动风暴）。

## 2. 关键交互与调度口径

1. **首帧竞速与车道预留**：
   - `sources.self-target` 与 `files.capabilities` 纳入 `browser-request-admission.ts` 的 `localFastOperations` 保留快车道，即使远端 `oss` 车道满载仍毫秒级直通。
   - `send_to_self` 冷入对齐私聊/群聊采用 `raceInitialConversationCache(120ms)`，迟到缓存通过 `lateResult` 补绘；`deferredLocalEntry` 仅接受 `items.length > 0 || cache.persistence === 'committed'`，绝不伪造未命中空页为已提交。
   - `ArkmeSelfCalendarChip` 与 `recordArchiveStore.refresh` 在首帧落稳前通过 `deferPrefetch` 错峰，且离线跳过远端拉取、监听 `online` 自动恢复。
2. **全离线降级与联网自动续传**：
   - `ArkmeUiController.resumeSendToSelf()` 离线时若上次记住的是非聚合 `topic`/`default_category`，自动回落至 `send_to_self`（全部）本机缓存；显式留在空缓存 `topic`/`default_category` 时跳过注定挂起的远端拉取并展示 `查看全部本机缓存` 快捷按钮。
   - `ArkmePersistentShell` 启动期及 `SelfTopicDirectoryCache.ensure()` 检测到 `navigator.onLine === false` 时跳过 doomed 远端 `sources.list` 保留既有本地状态，并在 `online` 事件恢复后自动刷新。
   - `realtime-client-events.ts`（全局）与 `ArkmeSidebar.tsx`（当前自空间视图）的 `online` 监听统一触发 `files.send.tasks({ wake: true })` → `realtime.reconnect()` + `fileTransfers.resumeAfterReconnect()`，立即唤醒重试次数已耗尽（`retryAttempts >= 6`）的离线发送任务，并在收到 `/api/v1/records/create` 与 `/api/v1/topics/records/create` 权威回执时写入 `SelfFeedCache`。

## 3. 核心源码锚点

- Host 缓存、隐私边界与传输：`src/self-feed-cache.ts`、`src/services/privacy-visibility.ts`、`src/services/record-service.ts`、`src/services/file-transfers.ts`、`src/arkme-service.ts`、`src/host-routes/chat-messages.ts`
- 浏览器准入与预热：`src/sdk/browser-request-admission.ts`、`src/client/conversation-cache-prewarm.ts`、`src/client/ArkmeVirtualWorkspace.tsx`
- 客户端秒开、离线降级与联网恢复：`src/client/ArkmeSidebar.tsx`、`src/client/self-topic-directory-cache.ts`、`src/client/ArkmeTopicDirectoryPopover.tsx`、`src/client/ArkmePersistentShell.tsx`、`src/client/ArkmeSelfCalendarChip.tsx`、`src/client/ArkmeConversationComposer.tsx`、`src/client/ConversationMessageRow.tsx`、`src/client/ui-controller.ts`、`src/client/realtime-client-events.ts`

## 4. 实测踩坑清单（Gotchas）

- **在线目录报错与 `localSelfTarget` 回退互斥**：当在线 `sources.list(directory: 'send_to_self')` 明确返回 `login-required` 等错误时，若无条件用 `localSelfTarget` 兜底会导致输入区不卸载且遮盖「请重新登录」提示；必须由 `allowLocalSelfTargetFallback` 严格约束。
- **空缓存 `deferredLocalEntry` 防误标 `committed`**：`SelfFeedCache` 冷态空读若直接返回未提交空页，会把 `hasCachedTimeline` 误判为已提交；未命中时必须抛出 `self-feed-cache-miss`。
- **`/api/v1/topics/records/create` 回执字段兼容**：主题创建回执可能返回 `record_status`/`record_version` 或 `status`/`version`，写入 `SelfFeedCache.acknowledge()` 前需双字段兼容读取。
- **Vitest 中 `api.js` 循环导入**：`api.ts → auth-store.ts → self-privacy-coordinator.ts → self-topic-directory-cache.ts → api.ts` 存在环；单测 `vi.mock('./api.js')` 不可调用 `importOriginal()`，否则 `SelfTopicDirectoryCache` 会绑定到未 mock 的真实 SDK。

## 5. 跨端验收检查项

- [ ] 在线进入「发给自己」即使远端 `sources.list` 与云端时间线慢响应/挂起，仍瞬时展示 SQLite 本地记录且输入区立即可用。
- [ ] 完全断网（含冷重启）进入「发给自己」可秒开浏览缓存、切回主题时自动回落本机全部缓存、撰写并发送新快记后本地立即落盘展示 `已存本机，联网后同步`。
- [ ] 恢复联网后无需手动重试即自动唤醒离线发送任务同步上云，同时刷新主题目录与最新时间线。
- [ ] 上游 HTTP 502 / 畸形隐私快照 / 隐私锁加锁仍 100% fail-closed（扣留本地缓存与待发任务），且进入 unverified 后再断网绝不绕过锁定。
