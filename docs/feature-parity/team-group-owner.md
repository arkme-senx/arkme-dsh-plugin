# 团队群主与团队加群（DSH Plugin 跨端契约）v5

> 最新编辑时间：2026-12-22 19:35 (UTC+08:00)

## 1. 产品拍板与明确禁止项（DO NOTs）

- **0 团队零噪音**：当用户无任何可管理团队（`owner`/`admin`）时，建群弹窗与公开群聊列表绝不渲染任何团队身份选择器。
- **团队建群不自动写入个人 `chat_member`**：以团队身份建群时仅传递 `owner_kind="team"` 与解析后的 `owner_team_id`，不把创建者个人塞入个人成员列表。
- **同归属群主转让默认「所有历史消息一并转给团队」**：`group.owner.transfer`（Host / Tool `arkme_group_owner_transfer` / SDK `transferGroupOwner` / UI 转让弹窗）默认 `shareHistoryWithTeam = true`（`visible_from_seq = 1`），次选为 `false`（仅开放转让后新消息）。
- **群主转让群内单行提示 + 未知 `kind` 向前兼容**：`/api/v1/chat/timeline/unified/v3` 请求显式携带 `X-Jotmo-Team-Membership-Version: 2`，支持 `owner_transferred_to_team` 与 `owner_transferred_to_user` 居中单行提示；对未来未知 `team_membership.kind` 静默跳过（严禁 `throw invalid()` 阻断整页聊天渲染）。
- **团队发言消息头像叠加真实团队头像**：`TeamRepresentationDisplay` / `TeamRepresentationSnapshot` 透传后端 `representation.avatar_url`，`TeamRepresentationBadge` 在消息头像面向气泡的内下角（自己发言 `side="left"`、他人发言 `side="right"`）渲染带描边切口的真实团队圆形小头像（加载失败或无图回退 `<Users />` 图标）。
- **权限直连团队实时角色**：禁止叠加第二层个人群管理员体系；以服务端 `capabilities`（`canRename` / `canDissolve` / `canTransferOwner` / `hasGovernanceAccess`）为准，群主团队成员（非 Owner/Admin）不可触发治理写操作；团队群主不可被移出或自行退群。
- **不暴露原始内部 ID**：Tools 与公开 SDK 全部使用账号绑定的不透明 `teamRef` / `userRef` / `sourceRef` / `admissionRef`，由 Host 侧 `TeamAppService.resolveTeamId` 统一解封。
- **团队工作区通道首屏稳态展示与群主标签（2026-12-16）**：
  - `TeamConversationDirectory` 仅在服务端明确返回 `team-workspace-unsupported`（`workspaceSupported === false`）时才退化到 `TeamConversationRootDirectory`；当 `folders/query` 仍在加载或瞬时失败（`workspaceSupported === undefined`）时**严禁**回退到仅展示私聊的旧目录视图，必须直接挂载 `TeamWorkspaceDirectory` 拉取 `team.app.workspace`；
  - `TeamWorkspaceDirectory` 在首屏加载（`!page && loading && visibleRows.length > 0`）与异常/部分源不可用（如 `unavailableSources.includes('groups')`）时，必须在列表**顶部**展示状态/重试条，禁止沉底隐藏在长客户会话列表之后；
  - 团队群主群（`owner_kind === 'team' && owner_team_id === teamId` 或 `membership.role === 'owner'`）由 `TeamAppService` 标记 `isOwner: true`，列表行徽标显示「群主」而非通用「群聊」。
- **团队工作区三层持久 SWR 缓存（2026-12-16）**：
  - `src/client/team-workspace-cache.ts` 维护 L1 账户级常驻内存（30s 新鲜期，按 `channel.jotmoId` 稳定键索引，含请求代际围栏）+ L2 脱敏 `localStorage` 首页快照（`dsh-arkme:team-workspace:v1:<accountKey>`，剥离 `nextCursor`、邀请与隐私锁正文，24h 过期，随 `clearLastNavigationCache` 与 `reconcileNavigationProviderInstance` 联动清空）+ 启动延迟 800ms 后台预热 Top-3 含群团队；
  - `TeamWorkspaceDirectory` 同步读取缓存初值，返回主列表再重进 0ms 首帧直出且**不再显示「正在同步团队群聊…」**，仅首次无快照时显示同步提示；后台刷新遇瞬时 `groups` 缺口时保留已授权群聊行并展示顶部重试条；遇 `resetRequired` 或权限撤销错误立即驱逐 L1+L2；
  - `team-conversation-directory.ts` 收到 `subscribeTeamWorkspaceChanges` 时不再清空 `workspaceFolders: []`，仅标脏并静默后台刷新。
- **团队群主唯一入口收口、角标/搜索补齐与双重身份发言切换（2026-12-22）**：
  - `TeamAppService` 解析 `jotmo-team` 无损透传的 `effective_unread_count`、`has_muted_unread`、`has_personal_membership`、`owner_kind`、`owner_team_id`、`membership_role`、`muted`、`privacy_locked` 并在 Host 侧计算不透明布尔 `isOwnerTeam`（严禁将原始 `owner_team_id` 暴露给浏览器）；
  - `mergeTeamDirectoryRows` 仅折叠 `isOwnerTeam === true` 的外部群行至对应群主团队文件夹（团队普通参群保留外部入口，folders 拉取失败时 fail-open 恢复外部入口）；同步将脱敏文件夹摘要持久化到 `dsh-arkme:team-folders:v1:<accountKey>`（剥离 `preview`）实现冷启动 0 闪现；
  - 团队文件夹行按 `effectiveUnread` 区分未静音数字角标与静音红点；Dock 与「对话」Tab 总角标补入去重后的纯团队未读 `computeDelegatedTeamGroupBadgeCount`（不重不漏）；`SourceService.searchConversationNames` 合并授权团队群并按群 UID 去重；
  - 从团队通道进入群聊（无论是否持有活跃个人身份 `has_personal_membership`）时，`team.app.group.context` 均不再下发强锁 `fixedIdentity` 或自动覆盖的 `defaultIdentity`，统一返回 `canSpeakPersonal: true` 与可用团队列表（`teams`）；默认显示并按**个人身份**发言（发送保留 `X-Chat-Access-Ref` 并附带 `X-Chat-Send-Identity: personal`，省略 `body.representation`，撤权仍 fail-closed），可随时在下拉菜单主动切换为「我 · 团队名」代表团队发言；仅 `has_personal_membership == true` 时额外加载个人所属其他团队候选；
  - 转让弹窗保持 `keepPersonalMember` 默认 `true` 并明确说明推送与个人发言影响，拆分 `keepPersonalMember` / `keepOldTeamMember` 独立状态；关闭保留个人身份时立即 `forgetSource` 并刷新团队工作区，且 `team.group.changed` SSE 触发目录对账刷新。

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
