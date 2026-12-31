# 跨端功能契约：统一联系人备注、团队通道备注与 Arko 工具 v1

> 最新编辑时间：2026-12-31 19:22 (UTC+08:00)

本仓为桌面端插件（`arkme-dsh-plugin`）Wave 2D 落地，严格对齐后端 Wave 1 冻结契约 `jotmo-chat/docs/feature-parity/contact-remark-unified.md`（与跨仓契约 `contract-u7gg-contact-remark.md`）。

## 1. 产品拍板与明确禁止/已下线项（DO NOTs）
- **个人视角全局统一**：归属键恒为 `(viewer_user_id, target_user_id)`，**仅自己可见**，联系人目录 / 私聊 / 群聊 / 团队通道（`side === 'team'`）/ 成员名片 / Arko 工具共享同一份事实源。
- **墓碑防复活**：统一读取 `POST /api/v1/chats/contacts/remarks/batch-get`；空或已清空目标省略返回，`SourceService.privateRemarksByUserIds` 绝不回退旧 `contacts/list` 或 `chats/list` 的 `private_supplement.remark`。
- **隐私硬红线**：`side === 'external'` 严禁展示、查询、缓存或提供个人备注编辑入口；无站内账号的外部邮件访客（`isExternalEmail` / `external_user_id <= 0`）与团队订阅通道（`channelKind === 'team_subscription'`）隐藏备注编辑入口。
- **零垃圾会话**：给纯团队访客或群成员设置备注绝不创建 `chat_session` 或 `chat_private_supplement`。
- **待合入边界**：Wave 1 后端上线 PROD 前严禁将 `dev` 合入 `master` 发正式 Runtime。

## 2. 校验规则与关键交互口径
- **40 扩展字素簇校验**：`src/contact-remark.ts` 通过 `Intl.Segmenter('zh', { granularity: 'grapheme' })`（带兜底）校验去首尾空白后 `≤ 40` 个扩展字素簇，禁止 C0/C1 控制字符（含 `\n`/`\r`/`\t`）；旧 pending 手机联系人保留 `update-remark`（≤100 字符）兼容分支。
- **清空语义**：UI 弹窗（`ContactRemarkDialog`）移除 `maxLength` 硬截断以完整呈现历史超长备注，标注「仅自己可见，留空保存可清除备注」，提供「清除备注」按钮且允许留空保存，客户端转为 `action: "clear", remark: ""`。
- **Arko 工具与确认门禁**：新增 `arkme_contact_remark_update`（`grant: 'explicit-user-write'`），支持 `target_user_id` 或 `contact_ref`，强制显式 `action: "set" | "clear"`（防空串误清），确认提问与回显包含 `原昵称 / 旧备注 → 新备注（仅自己可见）`。

## 3. 核心接口、SDK 与源码锚点（含首行 `PARITY_SPEC:`）
- 校验共享模块：`src/contact-remark.ts`
- Host 服务与路由：`src/services/source-service.ts`、`src/services/contact-directory-service.ts`、`src/services/team-app-service.ts`、`src/services/chat-realtime-service.ts`、`src/arkme-service.ts`、`src/host-routes/social-directory.ts`（`contacts.remark.get` / `contacts.remark.set` / `contacts.remarks.batch-get`）
- 公开 SDK：`batchGetContactRemarks`、`getContactRemark`、`setContactRemark`（`src/sdk/domains/teams-contacts.ts`、`src/sdk/public-methods.ts`）
- 工具层：`src/tools/business/contacts/remark.ts`、`src/tools/ports/contacts.ts`、`src/tools/registry/registrar.ts`
- 实时失效：SSE `t === 25` (`projection === 'contact_remark'`) → `src/client/realtime-client-events.ts` → `src/client/contact-remark-events.ts`
- UI 入口：`src/client/redesign/contacts/ContactRemarkDialog.tsx`、`src/client/ContactRemarkTargetDialog.tsx`、`src/client/ArkmeSidebar.tsx`、`src/client/TeamConversationTools.tsx`、`src/client/TeamVisitorActions.tsx`、`src/client/ArkmePersonProfileDialog.tsx`、`src/client/ArkmeMemberProfileCard.tsx`、`src/client/use-team-person-names.ts`、`src/client/TeamMessagingPanel.tsx`

## 4. 已踩坑清单（Gotchas）
- `arkme_directory_list` 仅返回不透明 `contactRef`，因此 `arkme_contact_remark_update` 同时支持 `target_user_id` 与 `contact_ref`（二选一），避免模型在目录场景猜数字 ID。
- `useTeamPersonNames` 用 `Object.prototype.hasOwnProperty.call(state.names, personKey)` 区分「尚未查询」与「后端返回空串墓碑」，防止清空后回落到陈旧 `identity.remark`。
- `ContactRemarkDialog` 不设 HTML `maxLength`，保证历史超长备注读取展示与提交校验一致，不被输入框静默截断。

## 5. 跨端验收检查项
- [ ] 中文、肤色修饰 Emoji、ZWJ 家庭 Emoji、国旗、组合重音字符 40 扩展字素簇通过、41 拒绝、控制字符拒绝；
- [ ] `remarks/set` 支持 `set` / `clear` 且 `clear` 带非空 `remark` 被拒绝；
- [ ] 私聊 `···`、团队通道 `···`（仅 `side === 'team'`）、成员资料弹窗、联系人目录共用 `ContactRemarkDialog` 且实时同步；
- [ ] `side === 'external'`、邮件访客、团队订阅通道无编辑入口且不透出个人备注；
- [ ] `arkme_contact_remark_update` 经显式会话确认后写入并回显 `原昵称 / 旧备注 → 新备注（仅自己可见）`。
