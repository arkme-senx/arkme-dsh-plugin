> 最新编辑时间：2026-12-26 06:05 (UTC-08:00)

# 群聊反垃圾骚扰治理机制跨端契约（Group Anti-Spam Governance）v1

本契约锁定桌面端（`arkme-dsh-plugin`）与 `jotmo-chat`、iOS、Android 在群成员移除连带撤回、事后补撤回、群主撤回无头像折叠占位、入群双视角警戒、管理操作记录及定向治理通知上的产品红线与接口边界。

## 1. 产品红线与明确禁止项（DO NOTs）

1. **权限硬门禁（`CanModerateSpam`）**：
   - 个人群仅当前有效群主（`selfRole === 'owner'`）可勾选 `purge_messages`、执行 `purge-member-messages` 与读取 `moderation/logs`；个人群普通管理员不开放批量撤回。
   - 团队群（`owner_kind === 'team'`，含 `team_delegation` `X-Chat-Access-Ref` 委托态）按服务端 `capabilities.canManageMembers && capabilities.canWithdrawOthers` 判定。
2. **团队操作员隐私与 Host/Client IPC 隔离**：
   - 面向普通群成员、被移除用户及跨群入群警戒的文案统一只展示「群主」，严禁泄露团队内个人操作员 `user_id` 或昵称。
   - 桌面端浏览器层严禁接触裸 `target_user_id` 或 `chat_session_uid`；事后补撤回与管理操作记录分页一律经 Host HMAC 签名的不透明引用（`memberRef`、`retroactivePurgeRef`、`arkme-moderation-log-cursor-v1`）调用。
3. **群主撤回占位零残留**：
   - `unified/v3` 中 `kind === "message_recalled"` 且 `payload.recalled_by_role === "owner"` 时，强制清空 `recallSender` 与 `snapshotRef`，仅渲染居中灰色系统提示 **`消息已被群主撤回`**（无头像、无用户名、不可点击私聊、不可查看撤回快照）。
   - 时间线相邻连续 2 条及以上的 `recalled_by_role === "owner"` 项必须在展示层折叠为 **1 条** **`消息已被群主撤回`**；会话列表最新摘要同步展示 `消息已被群主撤回`。

## 2. 接口与交互契约

1. **移出群聊弹窗升级（`POST /api/v1/chats/members/update`）**：
   - `action = 2`，新增 `purge_messages: boolean`、`prevent_rejoin: boolean`、`client_operation_uid: string`。
   - UI 默认不勾选 `同时撤回其在本群的全部消息`；用户勾选该项时**自动联动勾选** `禁止其再次加入本群`（允许手动取消）；成功后立即刷新当前群时间线与会话列表摘要。
2. **残留消息事后补撤回（`POST /api/v1/chats/governance/moderation/purge-member-messages`）**：
   - 入口 A：群聊消息右键菜单新增 **「撤回该成员本群全部消息」**（Host 路由 `group.moderation.purge-member-messages`）；
   - 入口 B：「群管理 → 管理操作记录」中对 `can_retroactive_purge === true` 的记录点击 **「补撤回全部消息」**。
3. **高频违规用户加新群双防线警戒**：
   - 入群审批（`POST /api/v1/chats/governance/join/list`）解析 `moderation_warning_note` 与 `(extra.)ai_summary_card.platform_notes` 渲染警示标签；
   - 入群时间线（`unified/v3` `group_metadata/member_join`）解析 `payload.moderation_warning`：`active === true` 时在入群提示下方展示警示条（`self_view` 展示 `self_notice_text`，非本人展示 `notice_text`；`viewer_can_remove === true` 附快捷 **「移出」** 按钮）。
4. **群管理操作记录（`POST /api/v1/chats/governance/moderation/logs`）**：
   - 在群聊设置「群管理」子菜单新增「管理操作记录」抽屉（Host 路由 `group.moderation.logs`），展示 `remove_and_purge` / `remove_only` / `retroactive_purge` / `withdraw_single` 流水与清理状态。
5. **定向治理通知与阶梯限权错误提示**：
   - `OfficialNotificationService` 并入 `POST /api/v1/chats/governance/notices/{summary,list,read}`（`govn_<notice_uid>` 命名空间，辅助流异常时 fail-open 不阻断常规官方公告）；
   - `ServiceRuntime` 对 `GROUP_MODERATION_MENTION_ALL_RESTRICTED`、`GROUP_MODERATION_APPROVAL_REQUIRED`、`GROUP_MODERATION_FEATURE_RESTRICTED` 统一映射为不可重试（`retryable: false`）的友好中文错误提示。

## 3. 核心源码锚点与验收清单

- **核心源码**：
  - Host：`src/services/chat-service/membership-and-reads.ts`、`src/services/unified-chat-timeline-service.ts`、`src/services/official-notification-service.ts`、`src/services/public-social-service.ts`、`src/services/service.ts`、`src/chat-activity-preview.ts`
  - Client：`src/client/ArkmeChatMemberActions.tsx`、`src/client/ArkmeMessageWithdrawalDialog.tsx`、`src/client/ArkmeGroupModerationLogsPanel.tsx`、`src/client/ConversationMessageRow.tsx`、`src/client/conversation-row-helpers.tsx`、`src/client/PublicGroupJoinRequests.tsx`、`src/client/ArkmeSidebar.tsx`
- **验收项**：
  - [x] 移除弹窗勾选联动、补撤回双入口、无裸 `user_id` 泄露；
  - [x] `消息已被群主撤回` 无头像无私聊入口、相邻连续折叠为 1 条、会话摘要同步；
  - [x] 入群审批卡与 `member_join` 双视角警戒条（含快捷「移出」）、官方通知聚合与 3 类限权中文提示；
  - [x] `tests/group-anti-spam-governance.test.tsx` 与 `tests/service-architecture.test.ts` 全绿。
