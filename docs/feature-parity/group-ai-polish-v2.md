# 群聊 AI 润色 V2 跨端功能契约与避坑清单（Desktop / arkme-dsh-plugin） v1

> 最新编辑时间：2026-12-01 12:00 (UTC-08:00)

## 1. 产品拍板与明确禁止项（DO NOTs）
- **彻底下线发送前阻塞润色**：`sendGroupSourceTextWithAiPolish` 不再在发送前同步调用 `/api/v1/chats/ai-polish/text/polish`，也不再展示发送中 `polishing` 乐观锁等待态；直接调用 `sendChatSourceTextRaw` 立即发送，润色由服务端异步完成并通过 `MessageReedited` SSE 原地刷新。
- **权限默认仅群主**：`allow_member_manage` 默认 `false`；模型选择（默认 `DeepSeek V4.1 Flash`）与 `allow_member_manage` 开关永远严格仅限群主（`canManageModel`），并在面板明确提示群主承担全部费用。
- **关闭润色保留 `activeRuleUid`**：停用时不再清空 `active_rule_uid`；支持 `Disabled (notice_kind = 3)` 灰条与 `extra.actor_display_name`；支持软删除非启用规则（`status = 2`）。

## 2. 接口契约与源码锚点
- 新增 UI RPC 操作（`src/types.ts` / `src/arkme-service.ts` / `src/host-api.ts`）：
  - `source.ai-polish.models` → `POST /api/v1/chats/ai-polish/models/query`
  - `source.ai-polish.update-owner-options` → `POST /api/v1/chats/ai-polish/settings/update`
  - `source.ai-polish.delete-rule` → `POST /api/v1/chats/ai-polish/rules/upsert`（`status: 2`）
  - `source.ai-polish.preview` → `POST /api/v1/chats/ai-polish/text/preview`
- 核心锚点：
  - `src/types.ts`
  - `src/services/group-ai-polish-service.ts`
  - `src/client/ArkmeGroupChatControls.tsx`
  - `src/client/ArkmeSidebar.tsx`

## 3. 实测与评审避坑（Gotchas）
- 权限不足报错信息须保留「服务端未授予」文案以维持既有契约测试与错误分类稳定。
- 删除规则前必须在客户端与服务端双重拦截「正在启用中的当前规则」。

## 4. 跨端验收检查项
- [ ] 发送群消息不再触发 `/text/polish`，零延迟上屏，等待 SSE 异步刷新。
- [ ] 群主在 `GroupAiPolishPanel` 可见模型选择器、群主费用提示、成员共管开关、账单异常告警横幅、规则删除按钮与「试润色」沙盒。
