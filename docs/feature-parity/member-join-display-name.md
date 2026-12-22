# 跨端功能契约：群聊入群时间线（`member_join`）昵称防退化与后台有界补查 v1

> 最新编辑时间：2026-12-22 17:56 (UTC+08:00)
> 状态：`已实现（待合入 dev）` ｜ 联动后端：`jotmo-chat/docs/feature-parity/member-join-display-name.md`（MR `!676` 已合入 `master` 并随 `PROD_jotmo-chat-backend #422` 上线）

---

## 1. 产品拍板与明确禁止项（DO NOTs）

- **[DO NOT — 严禁把首屏 30ms/400ms 等待预算直接传给底层 `publicProfileSummariesByUserIds` 中止 HTTP 请求]**
  - 实测线上 `POST /api/v1/auth/get-public-users-by-ids` 耗时冷连接 1.8s–2.6s、热连接 340ms–905ms。若直接用 `AbortSignal.timeout(30 | 400)` 取消底层请求，会导致请求中途自杀、`public_person_cache` 永远写入失败，且 `MAX_MEMBER_PROFILE_RETRIES = 2` 耗尽后永久停留在「你 邀请 群成员 加入群聊」。
  - **正确做法**：首屏/翻页仍按 `30ms`（增量 `newer`）/ `400ms`（首屏/刷新）快速返回并标记 `memberProfilesPending: true`（`persistence: 'deferred'`，不把 `'群成员'` 落盘进时间线缓存）；但超时时仅结束当前等待并解除单次请求 abort 绑定，允许底层 `publicProfileSummariesByUserIds` 在有界 `10s` 后台截止时间内自然完成并落盘 `public_person_cache`（复用 `requestCoordinator` 单飞去重）。
- **[DO NOT — 自主入群不得把 `join_actor_display_name` 当成邀请人]**
  - `memberJoinSource` 仅在 `join_source ∈ {'direct_add', 'invite_accept'}` 时读取 `join_actor_user_id` / `join_actor_display_name`，避免把 `membership_page` / `official_community` 等自主入群错渲染成「某人邀请加入群聊」。
- **[MUST — UI 渲染层回退已加载群成员名录]**
  - `ArkmeMemberJoinNotice` 对非本人且人名为空 / `'群成员'` / `'成员'` 的节点，必须回退读取 `props.membersByRef.get(person.memberRef)?.displayName`（若非占位符），与消息发送人 `arkmeTimelineMessageName` 口径一致。

---

## 2. 接口契约与源码锚点

- **优先读取后端 `unified/v3` 水合字段**：`payload.group_display_name` > `payload.display_name` > `payload.display_name_snapshot` > `extra_json.invitee_display_name` > `joined_display_name` > `join_display_name`；邀请人读取 `join_actor_display_name`（仅 `direct_add`/`invite_accept`）> `inviter_display_name` 等。后端已下发时跳过 `/api/v1/auth/get-public-users-by-ids` 零二次请求。
- **核心源码锚点**：
  - `src/services/chat-service.ts`（`memberJoinSource`、`projectUnifiedMemberJoins`）
  - `src/client/ArkmeSidebar.tsx`（`ArkmeMemberJoinNotice`）
  - `tests/unified-chat-timeline.test.ts`、`tests/chat-member-actions.test.ts`

---

## 3. 验收检查项

- [x] `tests/unified-chat-timeline.test.ts`：覆盖后端 `display_name` 零补查、400ms/30ms 超时不中断后台 cache fill 且补偿刷新命中缓存、10s 有界截止时间自动中止、caller abort 立即传播。
- [x] `tests/chat-member-actions.test.ts`：覆盖 `ArkmeMemberJoinNotice` 将占位 `'群成员'` 回退为 `membersByRef` 真实昵称且保留 `'你'`。
- [x] `pnpm run typecheck`、`pnpm run typecheck:harness-host`、`pnpm run build` 全绿；`pnpm test` 1,736/1,783 文件（20,163 用例）通过，0 本任务回归（20 个失败文件均已确认为本机 Node `v22.23.5` vs `.nvmrc=24` 缺失 `node:sqlite`/`navigator.locks`、时区与缺 `zstd` 的环境基线问题）。
