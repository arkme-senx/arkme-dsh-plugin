# 桌面端记忆快照渐进背景音状态与精准静默刷新 v1

> 版本：v1 · 更新日期：2026-12-21
> 配套上游：`jotmo-record`（MR #624，`master@2bc2595d`，`PROD_jotmo-record-backend` #358）、`jotmo-frontend-ios`（MR #435，`master@b735a7b64`）

## 目标与范围

- 仅覆盖本人发送消息的记忆快照只读投影与展示（对端成员无法打开本人记忆快照，且 `jotmo-record` 全链路已剥离非 owner / 委托视角的 `role=4` 背景音与 `RecordingVoiceSource`）。
- 桌面端自身发消息采用先上传后落库，不创建渐进 `pending` 槽位；桌面端负责精确消费移动端的渐进 `role=4` 上传状态：
  1. 全部背景音段均未就绪时：存在 `pending` 显示 `背景音上传中...`，否则存在 `failed` 按 `failure_code` 显示失败原因（`source_missing` → `背景音上传失败（原文件缺失）`，`upload_cancelled` → `背景音上传已取消`，其余含 `upload_expired` → `背景音上传失败`），且隐藏误导性的「去开启」操作，同时短路跳过媒体接口查询避免污染缓存。
  2. 多段背景音部分就绪时：只要至少有 1 段有效 `file_asset_uid` 已就绪，优先归类为 `available` 并仅签发就绪段，同时通过 `backgroundSoundUnresolved: true` 独立表达剩余未收敛槽位；快照专用 `issueSnapshotAudioMedia` 查询 `/api/v1/records/media/batch-list` 时使用带版本号命名空间键、绕过 1 秒短缓存并严格校验受保护/缺失记录（`content_access_state === 2` 抛非可重试 `record-privacy-locked`，省略记录抛非可重试 `record-unavailable`）；渐进快照遇瞬时媒体读取失败或仅部分就绪段已交付时，保留已有可播段并维持 `backgroundSoundUnresolved: true`（或抛可重试错误由静默刷新保留当前播放器）；`ArkmeVoiceContent` 在 `playlist` 尾部前缀扩展时保留挂载实例不打断当前播放。
  3. 已编辑消息（`has_manual_edit=true` 或 `version>1`）读取创建版 v1 快照时：通过 `/api/v1/records/revisions/query` 传 `cursor_version: 2, limit: 1` 走索引直达 v1；按 `attachment_uid`、`kind=2`、`size>0 && size==origSize`、`generation>=origGen`、`file_asset_uid!==''` 将创建版 v1 中的 `pending`/`failed` 槽位与 `latest` 对齐并清除旧 camelCase `mediaRefs`/`fileAssetUid`，不混入后续编辑新增音频。
  4. 简单确定性访问失效与零轮询静默刷新：
     - `/api/v1/records/detail` 命中隐私锁（`arkmePrivacyLockedRecord`）直接抛出非可重试 `record-privacy-locked`（403），非活跃 `status !== 1` 直接抛出非可重试 `record-unavailable`（404），均跳过 `revisions/query`、`location/context/get` 与媒体签发；`/chats/records/detail`、`/records/detail`、`/records/revisions/query` 与快照 `media/batch-list` 的访问拒绝均直抛，不吞错也不泄露旧正文/地点。
     - 弹窗打开且仍有未收敛背景音（`uploading`、`failed` 或 `backgroundSoundUnresolved === true`）时，纯逻辑 `ArkmeMessageSnapshotRefreshController` 分离「目标消息通道（P2.2 `syncChanges`、`timeline-changed` 目标 `changeVersion`、目标增量摘要变更或个人快记 `sourceProjectionRevision`）」与「广域兜底通道（会话全量失效、`chat` 投影刷新）」各自独立预算（20 / 5），忽略目标离开滚动 `chatDelta.items` 窗口并在 `publish` 中保留 `fullInvalidationRevision`，消除打开在途竞态与突发合并；直接复用时间线单一可见性事实（`chatDelta.removedItemKeys` 与 P2.2 `syncChanges` 墓碑）生成独立 `targetDeleted` 信号——收到实时删除或 P2.2 删除墓碑时无视在途请求、背景音收敛状态与刷新预算立即取消旧代次并关闭弹窗，同账号个人删除后经 P2.2 正文恢复清除 `removedItemKeys` 与墓碑后可正常重新打开，而全员撤回高版本墓碑拒绝迟到正文回填；100% 纯事件驱动零定时器，静默刷新遇非可重试错误立即 `close()` 并走 `onError` 清空旧 `detail`、就地擦除 `item` 缓存正文/标题并保持脱敏（重试加载及瞬时 502 期间均不回显旧预览，仅在重新获准后展示服务端返回详情），遇可重试网络瞬断保持当前播放器与界面等待下一次推送事件。

## 源码锚点

- `src/services/chat-service.ts`
- `src/services/media-service.ts`
- `src/client/message-snapshot-live-refresh.ts`
- `src/client/ArkmeMessageSnapshotDialog.tsx`
- `src/client/ArkmeVoiceContent.tsx`
- `src/client/chat-directory-store.ts`
- `src/client/ArkmeSidebar.tsx`
