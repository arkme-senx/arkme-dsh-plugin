# 桌面端团队外部邀请链接分享与门禁人脸/远程开关入口契约 v1

> 最新编辑时间：2026-12-31 13:08 (UTC+08:00)

## 1. 产品拍板与禁止项（DO NOTs）
- **通用团队外链与录脸解耦**：团队详情页在「＋ 添加成员」旁固定提供「分享邀请链接」入口，展示 `https://jiwo.cc/team/join?invite=<code>` 二维码与一键复制（管理员可暂停/重置/调上限）；不再耦合钉钉或强制录脸。
- **桌面端门禁人脸与开关**：团队详情页功能区提供「门禁人脸与开关」入口，展示本人在各门禁机的真实录脸状态、策略受控远程开门（多门控制器必填 1~64 门号、非幂等未知结果锁定查询不自动重试）、管理员开门策略切换（仅允许切 `admin_only`/`all_members`，已有 `whitelist` 只读展示人数），以及扫码/浏览器打开 `/team/face-enroll?team_id=<id>`（端到端加密录脸，桌面插件零接触人脸照片与设备 E2EE 公钥）。
- **UI + SDK + DSH Tools 三面统一单 Host Owner**：6 项操作统一由 `TeamAppService` 持有，并在 `src/sdk/domains/teams-contacts.ts` 与 `src/tools/business/contacts/team-members.ts`（含 `registrar.ts` 显式确认词）完整暴露。

## 2. 核心源码锚点
- Host & Contract：`src/team-app-contract.ts`、`src/services/team-app-service.ts`、`src/arkme-service.ts`、`src/contracts/host-operations.ts`、`src/host-routes/team.ts`
- SDK & Tools：`src/sdk/domains/teams-contacts.ts`、`src/sdk/public-methods.ts`、`src/sdk/index.ts`、`src/tools/ports/contacts.ts`、`src/tools/business/contacts/team-members.ts`、`src/tools/registry/registrar.ts`
- UI：`src/client/redesign/contacts/{TeamDetailPane,TeamInviteShareDialog,TeamHardwareAccessDialog}.tsx`
