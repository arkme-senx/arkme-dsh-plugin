# 桌面端私聊「共同群聊」首屏加载与点击秒切性能优化契约 v2

> 最新编辑时间：2026-12-22 19:29 (UTC+08:00)

## 1. 产品拍板与明确禁止项（DO NOTs）
- **禁止**在共同群聊同步主路径（`CommonGroupService.sync()`）中同步阻塞等待群头像快照（`/api/v1/chats/group-avatar-snapshots`）与公开成员资料（`/api/v1/auth/get-public-users-by-ids`）后再落库/返回首屏；首屏必须先展示群名与已有本地/实时目录头像，缺失头像走有界、可取消后台补全。
- **禁止**每批同步都无缓存重复调用超重接口 `/api/v1/chats/detail` 获取私聊对端 `user_id`；必须优先复用实时目录与 Host 有界内存缓存。
- **禁止**点击共同群聊列表项时在切换会话前同步阻塞调用 `group.settings`（`/api/v1/chats/detail`）；点击必须立即取消后台共同群同步，走本地 `directory.group.open-chat` 秒切目标群聊（与通讯录 `ConversationProfileDetail`、左侧会话列表对齐）。
- **禁止**点击共同群聊或列表读取触发任何自动入群行为；服务端时间线 `1004/2001` 权威门禁兜底拒绝缓存，并联动清理本地 `common_group_relation` 陈旧行。
- **禁止**在热开对账中跳过 `discover` 阶段（否则漏发现新共同群），也禁止在共同群聊面板中额外渲染群成员人数或“上次同步时间”文案。

## 2. 关键交互口径与性能边界
- **加载路径**：
  - 面板挂载先读 SQLite 本地缓存（热开 `<50ms` 即出）；
  - 冷开 `batch === 0` 及已加载 ≤20 条时直接消费 `group.common.sync` 返回的首页投影，消除冗余二次 `group.common.list`；已翻页 >20 条时按既有前缀重建以移除已退群项；
  - 后台头像补全单 owner、按 `(scope, peer)` 限并发（最多 2 个对端并行、单对端待补队列上限 60、仅写回 `common_group_relation.avatar` 绝不改动 `common_group_sync.revision` 且绝不复活已删行）；完成后经 `common-groups-avatars-updated` 事件静默触发匹配面板重读本地缓存。
- **点击进群路径**：
  - 拆分 `panelLifetime` 与 `syncLifetime`；点击瞬间立即 `abort` 后台同步并重置 `syncing=false`（防止失败后「重试」按钮被锁死），同时在 Host `openDirectoryGroupChat` 取消在途共同群后台头像补全；
  - 仅调用本地 `directory.group.open-chat`，保留行上已有 `groupAvatar` / `avatarRefs` 透传给 `onOpen`，点击行展示 `aria-busy="true"` 与 `…` 轻反馈防连点。
- **读取通道修正**：`GroupService.groupSettings()` 显式使用 `lane: 'interactive-read'`，不再误落默认 `write` 通道。

## 3. 后端接口契约与本仓源码锚点
- 复用既有后端接口（无新增后端改动）：`/api/v1/chats/common-group/query`、`/api/v1/chats/detail`、`/api/v1/chats/group-avatar-snapshots`、`/api/v1/auth/get-public-users-by-ids`。
- 核心实现文件：
  - `src/services/common-group-service.ts`（`CommonGroupService` 共享业务 owner，服务 UI / Tool / SDK）
  - `src/common-group-database.ts`（`updateAvatars` / `removeGroup` 原子无游标竞争写入）
  - `src/client/ArkmeCommonGroupsPanel.tsx`（无阻塞点击秒切、同步抢占取消、首屏零二次 list、静默头像刷新）
  - `src/services/conversation-directory-service.ts`（`privatePeerUserId` / `groupAvatars` 只读内存复用）
  - `src/services/group-service.ts`（`groupSettings` `interactive-read` lane）
  - `src/services/unified-chat-timeline-service.ts` + `src/arkme-service.ts`（`1004/2001` 权威拒绝联动清理陈旧共同群缓存）

## 4. 实测与评审已踩坑清单（Gotchas）
1. **`updateAvatars` 绝不能递增 `common_group_sync.revision`**：否则与在途 `sync()` 持有的 `expected.revision` 乐观锁冲突，导致正常同步批次被静默丢弃。
2. **`CommonGroupService.dispose()` 会在账号登出/切换时被 `clearAccountState` 调用**：不能用永久 `disposed=true` 锁死实例，必须用单调递增 `epoch` 取消旧代后台任务同时允许新账号继续工作。
3. **点击中止 `syncLifetime` 时必须同步 `setSyncing(false)`**：因为被 abort 的 `sync` effect `.finally` 不会清 `syncing`，若不重置，万一 `open-chat` 报错会导致「重试」按钮永久不可点。
4. **`sync()` 合并调用（`SharedReadGroup`）下的后台头像调度**：必须在 `reads.run` 回调内基于 `workSignal` 调度，避免外层某个并发 caller 提前 abort 导致剩余存活 caller 漏调度。
5. **`apply()` 头像列采用不劣化写（`COALESCE(excluded.avatar, common_group_relation.avatar)`）与跨对端同群传播**：防止在途 `sync()` 把并发 `updateAvatars` 刚落库的头像覆写回 `NULL`；`updateAvatars` 按 `(scope, group_uid)` 更新同账号下所有共享该群的行，且仅在落库成功后登记内存去重缓存（避免落库失败后永不重试），同时不在写事务内做全表容量重扫。

## 5. 跨端验收检查项
- [ ] 冷开共同群聊无需等待群头像网络链即在单次 RTT 内渲染群列表；
- [ ] 热开共同群聊直接命中本地缓存，后台对账不阻塞交互且仍能发现新共同群与移除已退群；
- [ ] 缺失头像在后台补全后自动静默刷新显示，不闪动、不跳滚动条；
- [ ] 点击共同群聊立即切入目标群聊（不阻塞于 `group.settings`，保留头像，同时取消后台共同群同步）；
- [ ] 已被移除的陈旧共同群切入后由时间线权威门禁拒绝缓存并自动清出共同群本地记录，绝不自动入群。
