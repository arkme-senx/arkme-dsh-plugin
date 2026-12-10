# 桌面端在线状态与消息触达可达性（对话列表 + 联系人列表 + 群聊成员列表） v2

> 最新编辑时间：2026-12-10 08:09 (UTC-08:00)
> 状态：`🟠 2 轮交叉评审收敛 + 469 条单测全绿 + Chrome 浅深色验真，待发版` ｜ 分支：`feat/c20261210-desktop-online-presence` ｜ 对齐基线：`jotmo-frontend-ios/docs/feature-parity/online-presence.md`、`jotmo-chat@origin/master` (`fbb385d6`)

## 1. 核心产品口径 & 明确禁止项（DO NOTs）
- **[MUST]** 三态口径与 iOS 100% 一致：
  - `online`（90s 前台活跃）：头像右下角实心绿点 `#22c55e` + `1.5px` 背景描边（`corner-shape: round`）。
  - `push_reachable`（可收系统通知）：头像右下角实心蓝点 `#38bdf8` + `1.5px` 背景描边（`corner-shape: round`）。
  - `uncertain` / 缺失 / 未知：三处列表均不显示圆点与状态文案。
- **[MUST]** 三个列表的差异化展示：
  - **对话列表**（`ArkmeVirtualWorkspace.tsx`）：仅人类单聊（`kind === 'private_chat' && directMessageAdmissionApplicable !== false`，且排除 Bot 单聊、自己、未注册占位会话、群聊与内置入口）显示头像右下角圆点，无文案，不改排序。
  - **联系人列表**（`AlphabeticalContactList.tsx`）：仅已注册联系人（`kind === 'contact'`）显示头像外层不裁剪包装右下角圆点 + 右侧短文案（`online` -> `在线`/`Online` 绿色；`push_reachable` + `today` -> `今日活跃`/`Alerts on` 三级色；`push_reachable` 其他 -> `可收通知`/`Alerts on` 三级色）；不改字母分组排序。
  - **群聊成员列表**（`ArkmeGroupChatControls.tsx`）：仅活跃非本人人类成员（`status === 'active' && !isSelf`）显示头像右下角圆点，无文案，不改排序；自己、历史/已移出成员、Bot、团队、`team_delegation` 群一律不显示。
- **[DO NOT]** 严禁暴露对方是否关闭系统通知或单会话免打扰 `MuteState`。
- **[DO NOT]** 严禁把 `counterpartPresence` / `presenceObservedAtMillis` 写入 SQLite `conversation_directory` 或 `conversation_member_cache`；写库与冷启动读库均必须双向剥离。
- **[DO NOT]** 严禁对对话列表/联系人列表调用不带 `chat_session_uid` 的 `/api/v1/chats/presence/batch-get`（服务端按 `PresenceSceneDetail` 放行，会绕过 `chat_only` 展示策略）。
- **[DO NOT]** 浏览器层严禁直传原始 `user_id` / `chat_session_uid` 查询群成员在线状态，必须通过 UI 私有操作 `source.members.presence` 仅传不透明 `sourceRef` + `memberRef[]`。

## 2. 后端接口契约与源码锚点
- **对话列表**：复用 `POST /api/v1/chats/list`（`PresenceSceneList`）与 `POST /api/v1/chats/detail` 的 `counterpart_presence`；`display-snapshots` / `sessions-delta` / `read-ack` 等稀疏更新缺失字段视为“无新观测”保留旧值且不刷新时间戳，权威水合省略则显式置 `null` 立即清除。
- **联系人列表**：复用 `POST /api/v1/chats/contacts/list` 与 `POST /api/v1/chats/list?session_kind=1`；`contacts/list` 对其返回联系人的状态具有权威性（缺失不被 `chats/list` 复活），`chats/list` 仅补缺纯私聊联系人。
- **群聊成员列表**：新增 UI 私有 Host 操作 `source.members.presence` -> `ChatService.sourceMembersPresence` -> 校验 `sourceRef` 与每个 `memberRef` 的账号与群归属、跳过自己与 `team_delegation`、按 `<=100` 串行分片调用 `POST /api/v1/chats/presence/batch-get`（必传 `chat_session_uid`）。
- **核心源码锚点**：
  - `src/presence.ts`（纯解析、三态合并、60s TTL 与批次归约）
  - `src/client/ArkmePresenceDot.tsx`（跨三列表共用圆点组件）
  - `src/client/group-member-presence-store.ts`（群成员纯内存 45s 单飞刷新 + 60s 独立 `expiryGeneration` 到期清理）
  - `src/services/source-service.ts`、`src/services/conversation-directory-service.ts`、`src/local-database.ts`
  - `src/services/contact-directory-service.ts`、`src/services/chat-service.ts`
  - `src/client/ArkmeVirtualWorkspace.tsx`、`src/client/redesign/contacts/AlphabeticalContactList.tsx`、`src/client/ArkmeGroupChatControls.tsx`

## 3. 已踩坑与防回归要点（Gotchas）
1. **联系人头像裁剪与超椭圆变形**：`.arkme-contact-directory-avatar` 设了 `overflow: hidden`，必须增加外层 `.arkme-contact-directory-avatar-wrap` 承接圆点；Harness 全局超椭圆规则需在 `.arkme-presence-dot` 显式加 `corner-shape: round`。
2. **`DirectoryItemRow` 禁止直接调用 Hook**：历史单测会以纯函数形式调用 `DirectoryItemRow(...)`，locale 订阅保持在父组件与 `ArkmePresenceDot`。
3. **部分分片失败严禁重置时间戳 & 独立到期定时器**：群成员分片失败保留未满 60s 旧值时必须保留原 `updatedAtMillis`；到期定时器使用独立 `expiryGeneration`，不被 45s 刷新中止误杀。
4. **切后台/关抽屉/移除成员/隐私关闭**：切后台、关抽屉、切账号、`display_mode=off`、401/403 立即清空；移除成员即时删除且在途响应不可复活。

## 4. 跨端最小验收清单
- [ ] 对话列表：在线/可收通知人类单聊头像右下角展示绿/蓝圆点；群聊、Bot、自己、未注册占位会话无圆点；重启冷启动不闪现僵尸绿点。
- [ ] 联系人列表：已注册联系人展示圆点 + 右侧 `在线` / `今日活跃` / `可收通知` 文案，圆点不被头像裁剪；群聊/Bot/团队/说话人无圆点无文案。
- [ ] 群聊成员列表：打开活跃群成员抽屉后活跃非本人成员展示圆点，自己/Bot/团队/`team_delegation` 无圆点；抽屉打开 60s 后未刷新成功项自动过期消失，移出成员即时消失。
