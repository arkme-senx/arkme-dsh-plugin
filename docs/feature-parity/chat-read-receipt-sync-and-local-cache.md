# 桌面端 IM 已读/未读本地持久化（单聊/群聊/团队通道）与已读上报契约 v1

> 最新编辑时间：2026-12-26 08:45 (UTC-08:00)

## 1. 背景与根因
- 桌面端进入私聊/群聊/团队通道时，消息正文已走本地 SQLite 秒开，但每条消息的已读/未读状态每次切会话都需等待云端回执接口返回；部分场景（超高/裁切行、列表 `unreadCount === 0` 陈旧快照、团队通道已撤回/不可用行、非显式滚动后的发送/回复/断网重连）还会漏报已读游标。

## 2. 明确禁止 / DO NOTs
- **严禁**在本地只读热路径（`source.timeline` / `team.app.timeline` / `*.local-cache`）触发任何 SQLite 写操作（纯只读查询，保留零 WAL 写竞争与秒开性能）。
- **严禁**将群成员或团队成员列表明细（姓名/头像/手机号/PII）持久化到 `records.sqlite3`：本地仅存标量聚合（单聊 `peer_read_seq` 水印、群聊/团队委托 `read_count`/`unread_count`/`total_member_count`/`status`、团队通道 `team_seen_seq`/`visitor_read_seq`/`revision`/`team_read`/`visitor_read`/`read_count`/`unread_count`）。
- **严禁**在 `groupDelegation` 的 `cacheOnly` 离线帧直接回填未核权的本地回执快照，或越过 `visibleFromSeq` 历史地板展示旧快照。
- **严禁**让非本人或反向 `side` 消息污染 `team_seen_seq` / `visitor_read_seq` 水印（必须显式传 `advancesTeamSeen` / `advancesVisitorRead`）。
- **严禁**用单调递增之外的覆盖方式写团队 `team_read`（`NULL` 字段走 `COALESCE` 保留已有布尔值），且吊销权限/撤回消息/成员变更时必须通过 `fence_ticket` 单调围栏或 `purgeChatSnapshots` / `purgeChatScope` / `denyTeamConversation` fail-closed 清理，防止在飞旧请求回写脏数据。
- **严禁**在登出或切换账号后残留上一账号的 `TeamReceiptStore` 或 SQLite 回执缓存（必须同步 `clearAllTeamReceiptStores` 与 `accountResetRegistry` 的 `clearUser`）。

## 3. 核心接口与源码锚点
- `src/local-read-receipts.ts`（`LocalReadReceiptCache`）：`records.sqlite3` 内建 5 张表（`chat_read_watermarks`、`chat_read_receipt_snapshots`、`team_read_receipt_clock`、`team_read_receipt_meta`、`team_read_receipt_messages`），支持单调水位、可空 `COALESCE` 合并、单调 `fence_ticket` 吊销围栏与账号级清理。
- `src/services/chat-service/membership-and-reads.ts` & `src/services/chat-realtime-service.ts`：`source.timeline` 附带 `localReadReceipts`、`source.read-receipts.local-cache`（`localFast`）、实时 `t=18` 直接推进单聊本地水印并透传 `directPeerReadSequence` 实现 0-RTT 翻已读；撤回/成员变更/吊销时立即清理快照。
- `src/services/team-app-service.ts` & `src/client/team-read-receipts.ts`：`team.app.timeline` 附带 `localReceiptSummaries`、`team.app.receipt-summaries.local-cache`（`localFast`）；`TeamReceiptStore` 升级为账号级 LRU 池（上限 40）、访客终态免轮询与 `revision` 渐进退避重拉（`[150, 300, 1500, 3000]ms`，`refreshVisible` 重置）。
- `src/client/message-read-receipt-store.ts` & `src/client/visible-message-read.ts` & `src/client/team-group-read-sync.ts` & `src/client/ArkmeSidebar.tsx` & `src/client/TeamMessagingPanel.tsx`：首帧水合、长消息可见判定、非零已确认水位推进、已撤回/不可用团队消息推进、发送/回复/恢复在线立即刷已读。

## 4. 踩坑与验收清单
- `ArkmeService` 公开方法受 `tests/service-architecture.test.ts` 白名单约束，新增 `messageReadReceiptLocalCache` 须同步登记并通过 `arkme-gh preflight`。
- 验收项：① 私聊已读消息重进 0ms 瞬显已读、未读消息先显未读并在收到 `t=18`/汇总后落盘且次次秒显；② 群聊与团队通道首帧从本地 SQLite 还原已读计数并静默校对；③ 登出/切号/撤回/退群/权限吊销 fail-closed 清理且在飞响应不回写脏数据；④ 15 套专项测试（616 项）与 `arkme-gh preflight` 全绿。
