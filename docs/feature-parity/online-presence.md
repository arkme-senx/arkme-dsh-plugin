# 桌面端在线状态与消息触达可达性（对话列表 + 联系人 + 群/团队成员 + 群/团队消息流 + 已读未读列表） v3

> 最新编辑时间：2026-12-23 14:25 (UTC+08:00)
> 状态：`🔵 群聊/团队通道对话与已读未读列表拓展实现与测试中` ｜ 分支：`codex/c20261223-presence-chat-receipts` ｜ 对齐基线：`jotmo-frontend-ios/docs/feature-parity/online-presence.md`、`jotmo-chat@origin/master`

## 1. 核心产品口径 & 明确禁止项（DO NOTs）
- **[MUST]** 三态口径与 iOS 100% 一致：
  - `online`（90s 前台活跃）：头像右下角实心绿点 `#22c55e` + `1.5px` 背景描边（`corner-shape: round`）。
  - `push_reachable`（可收系统通知）：头像右下角实心蓝点 `#38bdf8` + `1.5px` 背景描边（`corner-shape: round`）。
  - `uncertain` / 缺失 / 未知：全部列表与消息头像均不显示圆点与状态文案。
- **[MUST]** 全覆盖场景口径：
  - **对话列表**（`ArkmeVirtualWorkspace.tsx`）：仅人类单聊（`kind === 'private_chat' && directMessageAdmissionApplicable !== false`）显示圆点，无文案。
  - **联系人列表**（`AlphabeticalContactList.tsx`）：已注册联系人（`kind === 'contact'`）显示圆点 + 右侧短文案。
  - **群聊成员列表 / 群聊对话消息流 / 群聊已读未读列表**（`ArkmeGroupChatControls.tsx` / `ArkmeSidebar.tsx` / `ArkmeMessageReadReceipt.tsx`）：仅活跃普通群聊（`kind === 'group_chat' && accessKind !== 'team_delegation'`）的非本人人类成员展示圆点；**代表团队发言的消息头像（挂 `TeamRepresentationBadge`）必须隐藏个人在线圆点**（防角标冲突与操作者隐私泄露）。
  - **团队详情成员列表 / 团队通道对话消息流 / 团队通道已读未读列表**（`TeamDetailPane.tsx` / `TeamMessagingPanel.tsx` / `TeamReadReceipts.tsx`）：仅团队视角（`side === 'team'`）对同团队内部非本人真人成员展示圆点；**外部访客（`visitor`）与外部视角（`side === 'external'`）一律不查询、不展示、严禁误读同 `teamKey` 缓存**。
  - **已读未读列表视觉与发起私聊闭环**（`ArkmeReadReceiptPanel.tsx`）：
    - 未读行仅头像图片与姓名保持 `opacity: 0.5`，在线圆点置于同级独立覆盖层保持 `100%` 不透明（强凸显「未读但在线」）；
    - 右侧原 `6px` 未读蓝点统一替换为中性弱化文字「未读 / Unread」，消除与 `push_reachable` 蓝点的双点歧义；头像由 `20px` 升级至 `24px` + `8px` 角标；
    - 普通群聊与团队通道已读未读列表**整行均可点击**，关闭浮层并打开 `ArkmeMemberProfileCard`（主按钮「发消息」+「TA的世界」）。
- **[DO NOT]** 严禁暴露对方系统通知关闭或单会话免打扰 `MuteState`。
- **[DO NOT]** 严禁把在线状态写入 SQLite `conversation_directory`、`conversation_member_cache`、消息模型或 `WindowedTimelineRows` 行数据/key；必须通过独立叶组件 `<ArkmeGroupMemberPresenceDot>` / `<ArkmeTeamMemberPresenceDot>` 按单一成员 `useSyncExternalStore` 精细订阅，保持零整行重绘。
- **[DO NOT]** 浏览器层严禁直传原始 `user_id`、`chat_session_uid` 或 `team_id`，群聊走 `source.members.presence`（`sourceRef` + `memberRef[]`），团队走 `team.app.presence`（`teamRef` + 可选 `conversationRef` + `targetRefs[]`）。旧服务端返回 `arkme-code-1001` 时立即清空团队缓存并隐藏圆点，严禁去掉 `team_id` 重试私聊路径。

## 2. 后端接口契约与源码锚点
- **群聊作用域**（`source.members.presence` → `ChatService.sourceMembersPresence` → `POST /api/v1/chats/presence/batch-get` + `chat_session_uid`）：由 `GroupMemberPresenceStore` 统一协调消息流（`priority=2, debounceMs=150`）、已读未读弹窗（`priority=1, debounceMs=0`）与群成员抽屉（`priority=3`）三类消费者共享同一内存缓存与 60s 负缓存（`absentEntries`）。
- **团队作用域**（`team.app.presence` → `TeamAppService` → `POST /api/v1/chats/presence/batch-get` + `team_id`）：由 `TeamMemberPresenceStore` 统一协调团队通道消息流、团队通道已读未读与团队详情成员列表，按 `(account, teamKey)` 隔离，支持 `scope_revoked=true` 立即中止分片并清空团队缓存、`1002 ServerBusy` 保留未过期缓存原时间戳。
- **核心源码锚点**：
  - `src/presence.ts`（`applyScopedPresenceBatch`、60s TTL 与负缓存、`150ms` 防抖常量）
  - `src/services/chat-service.ts`、`src/services/team-app-service.ts`（`team.app.presence`、`teamKey`、`personKey`）
  - `src/client/group-member-presence-store.ts`、`src/client/team-member-presence-store.ts`
  - `src/client/ArkmePresenceDot.tsx`（`ArkmeGroupMemberPresenceDot`、`ArkmeTeamMemberPresenceDot`）
  - `src/client/ArkmeReadReceiptPanel.tsx`、`src/client/ArkmeMessageReadReceipt.tsx`、`src/client/TeamReadReceipts.tsx`
  - `src/client/ArkmeSidebar.tsx`、`src/client/TeamMessagingPanel.tsx`、`src/client/redesign/contacts/TeamDetailPane.tsx`

## 3. 已踩坑与防回归要点（Gotchas）
1. **头像 `overflow: hidden` 与超椭圆裁剪**：`.arkme-contact-directory-avatar`、`.arkme-team-member-avatar` 与 `MessageAvatar` 均设 `overflow: hidden`，必须由外层 `position: relative` 不裁剪容器承接角标，且消息头像外层角标设 `pointerEvents: 'none'` 防止拦截头像点击。
2. **滚动负缓存防风暴**：群聊消息流含大量已退群历史成员或隐身成员，成功响应中缺失的目标必须记入 60s 内存负缓存（`absentEntries`），否则每次滚动或切回都会重复触发无效 `batch-get`。
3. **部分分片失败严禁重置时间戳 & 独立到期定时器**：分片失败或 `arkme-code-1002` 保留未满 60s 旧值时严禁重置原 `updatedAtMillis`；到期定时器使用独立 `expiryGeneration`。
4. **回执右侧未读标识与团队代表角标防冲突**：回执右侧改「未读」文案防与 `push_reachable` 蓝点混淆；挂 `TeamRepresentationBadge` 的消息头像不叠加个人在线圆点。

## 4. 跨端最小验收清单
- [ ] 普通群聊消息流：活跃非本人真人消息头像右下角显示绿/蓝圆点；自己、Bot、退群者、代表团队发言头像、`team_delegation` 无圆点；点击头像打开名片发起私聊。
- [ ] 普通群聊已读/未读弹窗：命中缓存秒显圆点，未读行头像/姓名 0.5 透明但在线角标 100% 清晰，右侧显示「未读」文案；点击整行关闭弹窗并打开 `ArkmeMemberProfileCard` 发起私聊。
- [ ] 团队通道（`side=team`）：内部成员消息头像与已读未读「团队成员」区展示绿/蓝圆点，外部访客无圆点；点击任意成员行打开名片；`side=external` 一律无圆点。
- [ ] 团队详情成员列表：活跃非本人成员头像右下角展示绿/蓝圆点；移除成员/退出团队即时清空。
