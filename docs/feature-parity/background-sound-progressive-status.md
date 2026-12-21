# 桌面端记忆快照渐进背景音状态与精准静默刷新 v1

> 版本：v1 · 更新日期：2026-12-21
> 配套上游：`jotmo-record`（MR #624，`master@2bc2595d`，`PROD_jotmo-record-backend` #358）、`jotmo-frontend-ios`（MR #435，`master@b735a7b64`）

## 目标与范围

- 仅覆盖本人发送消息的记忆快照只读投影与展示（对端成员无法打开本人记忆快照，且 `jotmo-record` 全链路已剥离非 owner / 委托视角的 `role=4` 背景音与 `RecordingVoiceSource`）。
- 桌面端自身发消息采用先上传后落库，不创建渐进 `pending` 槽位；桌面端负责精确消费移动端的渐进 `role=4` 上传状态：
  1. 全部背景音段均未就绪时：存在 `pending` 显示 `背景音上传中...`，否则存在 `failed` 按 `failure_code` 显示失败原因（`source_missing` → `背景音上传失败（原文件缺失）`，`upload_cancelled` → `背景音上传已取消`，其余含 `upload_expired` → `背景音上传失败`），且隐藏误导性的「去开启」操作，同时短路跳过 `/api/v1/records/media/batch-list` 避免污染 1s 缓存。
  2. 多段背景音部分就绪时：只要至少有 1 段有效 `file_asset_uid` 已就绪，优先归类为 `available` 并仅签发就绪段，避免另一段 `pending`/`failed` 剥夺播放能力。
  3. 已编辑消息（`has_manual_edit=true` 或 `version>1`）读取创建版 v1 快照时：按 `attachment_uid`、`kind=2`、`size>0 && size==origSize`、`generation>=origGen` 与 `latest` 对齐，清除旧 camelCase `mediaRefs` 防止双键污染；若旧端编辑丢弃了 `upload` 描述符，按 `creation_attachment_uid` 从 `/api/v1/records/media/batch-list` 恢复已交付背景音。
  4. 弹窗打开且背景音为 `uploading` / `failed` 时，通过纯逻辑 `ArkmeMessageSnapshotRefreshController` 监听目标消息精准变更信号（P2.2 `syncChanges`、`timeline-changed` 目标 `changeVersion`、`chatDelta.items` 目标项、会话全量失效、`record`/`chat` 投影刷新），免疫同会话无关消息风暴、消除打开在途竞态，并单飞有界刷新（上限 20 次）。

## 源码锚点

- `src/services/chat-service.ts`
- `src/services/media-service.ts`
- `src/client/message-snapshot-live-refresh.ts`
- `src/client/ArkmeMessageSnapshotDialog.tsx`
- `src/client/chat-directory-store.ts`
- `src/client/ArkmeSidebar.tsx`
