# 桌面端团队内部群机制（Team Internal Groups）跨端功能契约 v1

> 最新编辑时间：2026-12-29 11:31 (UTC-08:00)

本契约定义桌面端（`arkme-dsh-plugin`）对「团队内部群」的建群、普通↔内部双向转换、无发言身份切换、向后兼容协议以及成员移除强提醒的契约实现。

## 1. 核心口径与向后兼容红线

1. **旧版桌面端兼容协议（`group-identity/context`）**：
   - `team.app.group.context` 同时接受 `membership_policy === 'independent'` 与 `'team_internal'`，并显式识别 `is_internal_group === true` 与 `can_select_identity === false`。
   - `canChooseTeamGroupIdentity` 在 `isInternalGroup === true`、`canSelectIdentity === false`、`membershipPolicy === 'team_internal'` 或 `'team_roster'` 时一律返回 `false`，确保内部群彻底隐藏发言身份切换器。
2. **建群三选一与 0 团队零噪音**：
   - `ArkmeGroupCreateDialog`（`src/client/ArkmeQuickAdd.tsx`）过滤掉 `agyp_*` 个人工作空间；0 团队用户不展示归属下拉框；≥1 团队用户提供「我（个人普通群）」/「团队内部群（全员同团队）」/「团队对外群（仅 Owner/Admin）」。
   - 选团队内部群时自动隐藏公开群聊勾选并传 `internalTeamRef` + `isPublic: false`，与 `ownerTeamRef` 严格互斥。
3. **普通群 ↔ 内部群双向转换（替代旧 `backend_pending` 占位）**：
   - `TeamInternalGroupDialog.tsx` 接入真实 `group.internal.candidates` / `group.internal.bind` / `group.internal.unbind` 及团队空间建内部群 `group.create(internalTeamRef)`。
   - `ArkmeGroupSettingsMenu.tsx` 对内部群展示 `团队内部群：{name}` 标签、隐藏「公开与展示」与「转让群主给团队」，在群管理中展示「转为普通群」（普通个人群展示「转为团队内部群」）。
4. **团队策略与成员移除强提醒**：
   - `team.app.internal-group-policy.{get,update}` 透传团队创建者级「允许内部群转为普通群」开关。
   - `TeamDetailPane.tsx` 移出成员与退出团队二次确认弹窗明确告知立即退出本团队所有内部群且重入不自动恢复。

## 2. 核心源码锚点

- `src/team-group-contract.ts`
- `src/team-app-contract.ts`
- `src/contracts/chat-records.ts`
- `src/contracts/host-operations.ts`
- `src/services/team-app-service.ts`
- `src/services/group-service.ts`
- `src/host-routes/social-directory.ts`
- `src/client/ArkmeQuickAdd.tsx`
- `src/client/TeamInternalGroupDialog.tsx`
- `src/client/ArkmeGroupSettingsMenu.tsx`
- `src/client/ArkmeGroupChatControls.tsx`
- `src/client/redesign/contacts/TeamDetailPane.tsx`
