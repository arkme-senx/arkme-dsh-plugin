# 桌面端记忆快照渐进背景音状态与精准静默刷新 v1

> 版本：v1 · 更新日期：2026-12-21
> 配套上游：`jotmo-record`（MR #624，`master@2bc2595d`，`PROD_jotmo-record-backend` #358）、`jotmo-frontend-ios`（MR #435，`master@b735a7b64`）

## 目标与范围

- 仅覆盖本人发送消息的记忆快照只读投影与展示（对端成员无法打开本人记忆快照，且 `jotmo-record` 全链路已剥离非 owner / 委托视角的 `role=4` 背景音与 `RecordingVoiceSource`）。
- 桌面端自身发消息采用先上传后落库，不创建渐进 `pending` 槽位；桌面端负责精确消费移动端的渐进 `role=4` 上传状态：
  1. 全部背景音段均未就绪时：存在 `pending` 显示 `背景音上传中...`，否则存在 `failed` 按 `failure_code` 显示失败原因（`source_missing` → `背景音上传失败（原文件缺失）`，`upload_cancelled` → `背景音上传已取消`，其余含 `upload_expired` → `背景音上传失败`），且隐藏误导性的「去开启」操作，同时短路跳过媒体接口查询避免污染缓存。
  2. 多段背景音部分就绪时：只要至少有 1 段有效 `file_asset_uid` 已就绪，优先归类为 `available` 并仅签发就绪段，同时通过 `backgroundSoundUnresolved: true` 独立表达剩余未收敛槽位；`ArkmeVoiceContent` 在 `playlist` 尾部前缀扩展时保留挂载实例不打断当前播放。
  3. 已编辑消息（`has_manual_edit=true` 或 `version>1`）读取创建版 v1 快照时：通过 `/api/v1/records/revisions/query` 传 `cursor_version: 2, limit: 1` 走索引直达 v1；按 `attachment_uid`、`kind=2`、`size>0 && size==origSize`、`generation>=origGen` 与 `latest` 对齐并清除旧 camelCase `mediaRefs`；若旧端编辑丢弃了部分或全部 `upload` 描述符，按槽位原序统一合并直接就绪段与 owner 单条 `/api/v1/records/media/list`（`content_access_state === 1`）经 `creation_attachment_uid` 恢复的已交付背景音。
  4. 弹窗打开且仍有未收敛背景音槽位（`uploading`、`failed` 或 `backgroundSoundUnresolved === true`）时，通过纯逻辑 `ArkmeMessageSnapshotRefreshController` 分离「目标消息通道（P2.2 `syncChanges`、`timeline-changed` 目标 `changeVersion`、目标增量摘要变更）」与「广域兜底通道（会话全量失效、`record`/`chat` 投影刷新）」各自独立预算（20 / 5），忽略目标离开滚动 `chatDelta.items` 窗口且在 `publish` 中保留 `fullInvalidationRevision`，消除打开在途竞态，并对末次信号瞬时读取失败保留有限退避重试（关闭/切换/新信号接管时取消定时器）。

## 源码锚点

- `src/services/chat-service.ts`
- `src/services/media-service.ts`
- `src/client/message-snapshot-live-refresh.ts`
- `src/client/ArkmeMessageSnapshotDialog.tsx`
- `src/client/ArkmeVoiceContent.tsx`
- `src/client/chat-directory-store.ts`
- `src/client/ArkmeSidebar.tsx`
