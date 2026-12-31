# 聊天展示时间倒挂防护：桌面端 newer 熔断与尾部锁定快照未读消退契约 v2

> 最新编辑时间：2026-12-31 03:35 (UTC-08:00)

## 1. 背景与根因
当群聊存在存量高 `seq` 低 `display_order_at` 消息（或合法历史时间卡片/不可见尾部）时，`unified_timeline` 最新窗口返回 `complete: true, newer_has_more: false`，但 `windowMessageSequence < knownLatestSequence` 且服务端每次 0-item `mode="newer"` 响应都会随墙上时间铸造新的 `newer_cursor`：
1. `ArkmeSidebar.tsx` 原 `newerTailMissing` 恒为 `true`，触发 `newer` → 250ms `refresh` → 重置 `newerPreloadRef` → `newer` 无限轮询风暴；
2. `readLoadedTail` 恒为 `false`，且 `loadedTailReadSequence` 仅扫描 `displayRows`，导致未读数永远无法清零。

## 2. 核心契约与红线（DO NOTs）
- **有界熔断状态机（`src/client/chat-tail-exhaustion.ts`）**：
  - 仅在 `sourceIsChat && mode === 'latest' && authoritativeRead && unified.complete && messages.status === 'ready' && !newerHasMore && latestAfterRead > unifiedMessageSequence` 时生效。
  - `direction === 'newer'` 要求本次读取确为零进展（`unifiedMessageSequence <= previousMessageSequence`）且允许首次触发 1 次 250ms catchup `refresh` 容忍短暂同步延迟；catchup 后仍未覆盖则锁存 `newerTailExhausted = { sourceKey, windowRevision, sequence: latestAfterRead }`，并将 `exhaustedLatestSequence` 写入 `ArkmeConversationTimelineSnapshot`（防止 `arkmeShouldRefreshChatTimeline` 在 TTL 内反复触发刷新）。
  - **自动解除**：一旦 `knownLatestSequence > exhausted.sequence`（真实新消息到达）、切换会话或缓存 TTL 到期刷新，熔断立刻失效并恢复正常 `newer` 拉取。
  - **持久化 `around` 来源保护（`aroundOriginProtectRef`）**：所有由 `around` 提升而来的 `newer` 窗口（无论 `newerCursor` 是否轮换，也不受 `deferred` 回退清空 catchup ref 影响）绝不锁存熔断，保留 `继续加载后续消息` 手动入口，仅在真实追平（`latestAfterRead <= unifiedMessageSequence`）或显式回到最新（`initial` / `return-to-latest`）时清除保护。
- **无条件双端边界校验（严禁在 `around` 或未读空洞窗口吸收未读）**：
  - `canAbsorbExhaustedTailReadSequence` 不依赖 `unreadFallbackGuard` 是否存在，无条件校验 `confirmedReadSequence !== undefined` 且窗口已加载序号双端覆盖已读边界（`minLoaded <= confirmedRead + 1 && maxLoaded >= confirmedRead`，或 `confirmedRead === 0 && !olderHasMore`）；存在任何未看空洞时严格返回 `0`。
  - 吸收目标锁定为触发熔断时的 `newerTailExhausted.sequence`（严禁使用提交时刻新到达但未渲染的 `chatDelta.latestSequence`）。

## 3. 源码锚点
- `src/client/chat-tail-exhaustion.ts`
- `src/client/conversation-memory-cache.ts`
- `src/client/ArkmeSidebar.tsx`
- 配套契约：`jotmo-chat/docs/feature-parity/chat-display-order-inversion.md`、`jotmo-frontend-ios/docs/feature-parity/chat-display-order-inversion.md`

## 4. 验收项
1. 模拟 `latestSequence=50, readSequence=49, unreadCount=1` + 轮换 `newerCursor` 的 0-item `newer`/`refresh`：`newerCalls <= 2`、`refreshCalls <= 1`、底部触发 `source.mark-read(50)`，随后新消息 `seq=51` 到达自动解除熔断并拉取渲染。
2. `around` 来源（含轮换游标与 `deferred` 刷新）与无 `fallbackGuard` 未读空洞均绝不锁存、绝不吸收 `last_seq`。
