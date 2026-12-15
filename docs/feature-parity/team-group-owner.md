# 团队群主与团队加群（DSH Plugin 跨端契约）v1

> 最新编辑时间：2026-12-15 13:20 (UTC+08:00)

## 1. 产品拍板与明确禁止项（DO NOTs）

- **0 团队零噪音**：当用户无任何可管理团队（`owner`/`admin`）时，建群弹窗与公开群聊列表绝不渲染任何团队身份选择器。
- **团队建群不自动写入个人 `chat_member`**：以团队身份建群时仅传递 `owner_kind="team"` 与解析后的 `owner_team_id`，不把创建者个人塞入个人成员列表。
- **同归属群主转让默认「所有历史消息一并转给团队」**：`group.owner.transfer`（Host / Tool `arkme_group_owner_transfer` / SDK `transferGroupOwner` / UI 转让弹窗）默认 `shareHistoryWithTeam = true`（`visible_from_seq = 1`），次选为 `false`（仅开放转让后新消息）。
- **权限直连团队实时角色**：禁止叠加第二层个人群管理员体系；以服务端 `capabilities`（`canRename` / `canDissolve` / `canTransferOwner` / `hasGovernanceAccess`）为准，群主团队成员（非 Owner/Admin）不可触发治理写操作；团队群主不可被移出或自行退群。
- **不暴露原始内部 ID**：Tools 与公开 SDK 全部使用账号绑定的不透明 `teamRef` / `userRef` / `sourceRef` / `admissionRef`，由 Host 侧 `TeamAppService.resolveTeamId` 统一解封。

## 2. Host + Tools + SDK + UI 能力矩阵

| 能力 | Host Owner | DSH Tools | Public SDK | Browser UI |
| :--- | :--- | :--- | :--- | :--- |
| 团队身份建群 | `GroupService.createGroup` (`group.create`) | `arkme_group_create` (`owner_team_ref`) | `createGroup(..., { ownerTeamRef })` | `ArkmeQuickAdd.tsx` (`ArkmeGroupCreateDialog`) |
| 同归属转让群主 | `GroupService.transferGroupOwner` (`group.owner.transfer`) | `arkme_group_owner_transfer` | `transferGroupOwner(sourceRef, input)` | `ArkmeGroupChatControls.tsx` |
| 外部团队邀请与审批 | `TeamAppService.groupOperation` (`team.app.group.command` / `invites`) | `arkme_team_groups_read` (`invites`) / `arkme_team_groups_change` (`invite`/`accept_invite`/`decline_invite`) | `teamGroups(request)` | `TeamGroupControls.tsx` / `GroupTeamsSection.tsx` / `TeamWorkspaceDirectory.tsx` |
| 团队管理员设角色 | `TeamAppService` (`team.app.member.set-role`) | `arkme_team_member_set_role` | `setTeamMemberRole(userRef, role)` | `TeamDetailPane.tsx` |
| 公开群团队标识与多身份加群 | `PublicSocialService` (`queryGroups`/`joinGroup`) | `arkme_social_read` (`owner_team_ref`) / `arkme_social_write` (`join_as_team_ref`) | `publicSocialRead` / `publicSocialWrite` | `PublicSocialDirectory.tsx` |

## 3. 核心源码锚点

- Contracts：`src/team-group-contract.ts`、`src/team-app-contract.ts`、`src/public-social-contract.ts`、`src/types.ts`
- Host：`src/services/team-app-service.ts`、`src/services/group-service.ts`、`src/services/public-social-service.ts`、`src/services/source-service.ts`、`src/arkme-service.ts`、`src/host-api.ts`
- Tools & SDK：`src/tools/business/groups/{create,index,public-social}.ts`、`src/tools/business/conversation/team-groups.ts`、`src/tools/business/contacts/team-members.ts`、`src/tools/registry/registrar.ts`、`src/sdk/index.ts`
- UI：`src/client/ArkmeQuickAdd.tsx`、`src/client/ArkmeGroupChatControls.tsx`、`src/client/TeamGroupControls.tsx`、`src/client/GroupTeamsSection.tsx`、`src/client/TeamWorkspaceDirectory.tsx`、`src/client/PublicSocialDirectory.tsx`、`src/client/redesign/contacts/TeamDetailPane.tsx`
