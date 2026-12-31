# 团队归属小程序全生命周期管理（创建者/管理员）跨端契约 v1

> 最新编辑时间：2026-12-31 13:25 (UTC+08:00)

本契约沉淀「团队归属小程序」在桌面端插件（`arkme-dsh-plugin`）的四面覆盖（Host Owner / Host Routes / Public SDK / DSH Tools / Browser UI / OpenAPI CLI）与跨端对齐红线。服务端权威策略见 `jotmo-extension-publish/docs/feature-parity/team-publishing-and-homepage.md`。

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **持久团队归属（Team Custody）**：凡 `publisher_type="team"` 归属团队的小程序，下架（`unpublish`）后转为 `visibility="private"` 的 **团队已下架（`release_state="offline"`）**，**严禁**清零团队归属或回退成个人私有；团队回收站恢复（`restore`）也必须恢复到团队已下架态。
2. **严格角色分层**：
   - **团队创建者 / 管理员（`CanManage`）**：拥有全生命周期治理权限——查看全部状态（已上架 / 已下架·草稿 / 审核异常 / 回收站）、直接修改名称/简介、AI 换图标、六向可见性自由流转（`offline ↔ team ↔ public`，含 `public → team` 直接降级）、下架、移入回收站、恢复、彻底删除与推送新版本。
   - **团队普通活跃成员（`CanPublish && !CanManage`）**：仅保留对已上架团队小程序（`public`/`team`）推送预览草稿（`channel="draft"`）的协作权；**严禁**直接上架、下架、改资料、换图标、移入回收站或查看团队已下架/回收站资产。
   - **退队原作者**：对非公开团队资产（`team`/`offline`/`trashed`）立即丧失全部读/写/体验权；对公开团队资产丧失全部写/草稿/下架/删/评管权；仅本人私密 `origin_context` / 未公开 `creation_context` 保持作者独占。
3. **禁止向 Browser / Tools / SDK 泄露裸数字 `team_id` / `publisher_team_id`**：
   - 所有桌面端入口（UI、Host Route、SDK、DSH Tool）一律传不透明 `teamRef` / `team_ref`，由共享 Host Owner（`createTeamMiniAppAdminHostOwner`）在 Host 内解析并剥离返回载荷中的 `team_id` / `publisher_team_id`。
4. **禁止 `extensions.metadata.update` 切换小程序可见性**：
   - 小程序公开上架必须走 `miniapps.visibility.publish`（`/api/v1/miniapps/visibility/publish`），团队上架/降级必须走 `miniapps.team.publish`（`/api/v1/miniapps/visibility/publish-team`），下架必须走 `miniapps.visibility.unpublish`（`/api/v1/miniapps/visibility/unpublish`）；修改名称/简介走 `miniapps.metadata.update`（透传当前不变 `visibility`，支持 `private`/`team`/`public`）。
5. **禁止本地按 `owner_user_id === currentUserId` 裁决管理按钮**：
   - 桌面详情弹窗、团队管理控制台与移动端页面必须严格以服务端 `can_*` 能力位（`can_manage_team`, `can_edit_metadata`, `can_manage_media`, `can_push_draft`, `can_publish_team`, `can_publish_public`, `can_unpublish`, `can_trash`, `can_restore`, `can_purge`, `can_customize`）驱动按钮显隐。

## 2. 四面能力覆盖矩阵

| 能力面 | 入口与契约 | 共享 Owner |
| --- | --- | --- |
| **Host Owner** | `src/extensions/team-miniapp-admin.ts`（`createTeamMiniAppAdminHostOwner`） | 唯一业务与 `teamRef` 解析/剥离 Owner |
| **Host Routes** | `miniapps.detail`, `miniapps.team.manage-list`, `miniapps.team.publish`, `miniapps.visibility.publish`, `miniapps.visibility.unpublish`, `miniapps.metadata.update`, `miniapps.trash`, `miniapps.trash.list`, `miniapps.trash.restore`, `miniapps.trash.purge`, `miniapps.icon.regenerate` | `resolveTeamMiniAppAdminOwner(ctx)` |
| **Public SDK** | `teamMiniAppAdminV1` 能力门控 + 11 项公开方法（`miniAppDetail`, `listTeamManagedMiniApps`, `publishMiniAppTeam`, `publishMiniAppPublic`, `unpublishMiniApp`, `updateMiniAppMetadata`, `trashMiniApp`, `listTrashedMiniApps`, `restoreTrashedMiniApp`, `purgeTrashedMiniApps`, `regenerateMiniAppIcon`） | 同源 Host Route → `teamMiniAppAdminOwner` |
| **DSH Tools** | `arkme_miniapp_list_team`, `arkme_miniapp_detail`, `arkme_miniapp_publish`（支持 `publisher_type="team"+team_ref`）, `arkme_miniapp_publish_team`, `arkme_miniapp_publish_public`, `arkme_miniapp_unpublish`, `arkme_miniapp_update_metadata`, `arkme_miniapp_trash_list`, `arkme_miniapp_trash`, `arkme_miniapp_restore`, `arkme_miniapp_purge`, `arkme_miniapp_regenerate_icon`（写操作全部双轮确认） | `teamMiniAppAdminOwner` |
| **Browser UI** | `TeamMiniAppManageModal.tsx`（4 分组管理台）、`TeamSpacePanel.tsx`（「管理小程序」+ 单卡「管理」）、`ArkmeExtensionDetailModal.tsx`（服务端 `can_*` 治理栏）、`ArkmeExtensionPublishDialog.tsx`（解除 `team` 锁定，支持直切 `team ↔ public`） | 同源 Host Route |
| **OpenAPI CLI** | `jotmo-miniapp list --scope team --team-ref ... [--include-unpublished --state ...]`, `publish --publisher-type team --team-ref ...`, `manage <id> --action ...` | `jotmo-openapi` MCP/REST |

## 3. 实测与避坑清单（Gotchas）

- `ArkmeExtensionEditableVisibility` 仅含 `'private' | 'public'`，不可直接用于 `visibility="team"` 的小程序改资料；小程序资料编辑必须走专用 `miniapps.metadata.update`（允许 `private`/`team`/`public`）。
- `standalone-core.ts` 必须在 `CLOUD_FALLBACK_READ_OPERATIONS`、预发送写白名单及 DSH-not-ready 豁免列表中放行全部新增 `miniapps.*` 云端路由，避免免 DSH Web/独立客户端模式误报 503。
- 新增 SDK 方法需同步登记到 `ARKME_SDK_PUBLIC_METHODS`、`ARKME_SDK_UNPUBLISHED_METHODS` 与 `ARKME_SDK_METHOD_CAPABILITY_REQUIREMENTS`（映射到 `['teamMiniAppAdminV1']`），保证合同测试通过。

## 4. 跨端验收检查项

- [ ] Host Owner 对所有 11 项方法剥离 `team_id` / `publisher_team_id` 且以 `teamRef` 往返；
- [ ] Public SDK 在无 `teamMiniAppAdminV1` 能力时 fail-closed 抛 `CAPABILITY_UNSUPPORTED`；
- [ ] DSH Tools 写操作首轮均返回 `confirmation_required`，读操作零 `team_id` 泄露；
- [ ] `TeamSpacePanel` 仅对 `owner`/`admin` 显示「管理小程序」与卡片「管理」，普通成员隐藏；
- [ ] `TeamMiniAppManageModal` 4 分组切换、行内改名/简介、AI 换图标、团队/公开切换、下架、回收站恢复与彻底删除均按服务端 `can_*` 驱动。
