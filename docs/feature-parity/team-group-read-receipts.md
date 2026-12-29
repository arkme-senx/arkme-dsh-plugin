# 团队通道群聊（`team_delegation`）消息级已读/未读回执（桌面端契约）v2

> 最新编辑时间：2026-12-24 21:42 (UTC-08:00)

## 1. 产品口径与硬禁止项（DO NOTs）
- **解除 `team_delegation` 一刀切屏蔽**：从团队通道进入的群聊（含群主团队唯一入口折叠群与普通参群），本人发出的公开可见消息（无论代表团队还是切换个人身份发出）均在消息卡片左下角展示已读/未读状态，并支持点击展开群成员已读详情弹窗。
- **Host/SDK/Tools 一致透传 `X-Chat-Access-Ref`**：`ChatService.messageReadReceiptSummaries` 与 `messageReadReceiptDetail` 移除 `requirePersonalReadReceiptSource` 阻断，通过 `sourceChatPost` 自动携带 `source.groupDelegation.accessRef`（`cacheMs: 0, bypassCache: true`）；严禁把原始内部 `team_id` / `user_id` 暴露给浏览器 UI。
- **作用域缓存键隔离 + 规范群键实时失效**：
  - `ArkmeMessageReadReceiptStore` 缓存键继续严格使用团队作用域 `sourceKey`（严禁把 `canonicalChatSourceKey` 合并为缓存键导致不同团队作用域串用）；
  - `invalidate(sourceKey, throughSequence)` 同时匹配 `target.sourceKey` 与 `target.canonicalSourceKey`，确保 `chat-realtime-service` 发出的 `chatDirectorySourceKey` 实时游标失效事件能精准驱动团队通道群已读刷新。
- **纯团队群分母与零成员终态**：
  - 后端 `team_delegation` 视角统计分母为「活跃真人个人 `chat_member` UNION 观者本团队实时活跃成员」，纯团队群 `totalMemberCount > 0` 时正常展示未读点 / 部分已读人数 / 全员已读双勾与点击展开详情列表（`basicOnly` 对缓存缺失的纯团队成员按需批量补齐 `avatarRef` 与昵称）；
  - 仅当群内真正无其他成员（`totalMemberCount === 0 && readCount === 0 && unreadCount === 0`）时，`status` 映射为 `'unread'`（严禁标成 `'read'`），Store 记为 `status: 'ready'` 并停止 15s 轮询，UI 渲染 1×1 透明隐藏锚点保持 `IntersectionObserver` 注册并复位 `detailOpen`；
  - 非可重试错误（`retryable === false`，如撤权 `code=1004`）停止后台轮询，且在 `reconcile()` / `invalidate()` 下保持停表，仅在显式点击重试、`sourceRef` 变更或切换账号时恢复请求。
- **在线状态红线不变**：`ArkmeMessageReadReceiptDetailPanel` 对 `team_delegation` 继续保持群在线绿点关闭（`useGroupPresenceDemand` disabled）。

## 2. 核心源码锚点
- Host：`src/services/chat-service.ts`
- Client Store & UI：`src/client/message-read-receipt-store.ts`、`src/client/ArkmeMessageReadReceipt.tsx`、`src/client/ArkmeSidebar.tsx`
- 回归单测：`tests/team-group-message-actions.test.ts`、`tests/message-read-receipt-ui.test.tsx`、`tests/message-read-receipt-store.test.ts`
- 后端主契约：`jotmo-chat/docs/feature-parity/team-group-read-receipts.md`
