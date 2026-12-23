# 桌面端历史消息与快记发送时刻头像快照与跨端同步契约 v2

> 最新编辑时间：2026-12-23 11:02 (UTC+08:00)

## 1. 产品拍板与负向红线（DO NOTs）
- **历史不可变性**：聊天消息（含首屏分页、实时 SSE 推入 `chatTimelineItems`、后台本地同步 `chat-message-sync`）、延展列表、首页/未分类/主题个人快记流和消息详情页，必须优先渲染消息发送时刻冻结的历史头像，不随用户后续更换头像而改变。
- **严禁写入污染**：
  1. 发送聊天/延展/快记/发布到世界时，**严禁**把动态代理 token（`arkme-profile-image-v1.*`）传入 `sender_avatar_url`、`sender_snapshot.avatar` 或世界发布 `avatar`；
  2. **严禁**把带临时签名参数的 7 天过期 OSS URL（`?x-oss-signature=...`）传入快照字段；仅允许传稳定的 `file_asset://` / 经典 fileID / 非预签名 URL，缺省交由服务端权威落库。
- **严禁读侧覆写与漏投影**：
  1. `projectChatTimelineItems`、`chatTimelineItems`（实时推送与后台同步）及延展列表必须共享同一套逐候选归一化规则（`firstHistoricalAvatarSnapshotRef`），禁止前序污点字段短路吞掉后续有效快照，也不得用 `sealProfileImageRef` 覆写已携带合法历史快照的真人消息；
  2. 个人记录流（`self-role-presentation.ts`）与详情页延展（`ArkmeNoteDetails.tsx`）遵守「分身角色 > 历史快照 > 仅历史空快照回退当前账号头像」，同时过滤他机私有 `arkme-self-role-image-v1.*` 与动态 `arkme-profile-image-v1.*`。

## 2. 不可变历史头像代理与版本化自身头像协议
- **历史快照（`arkme-avatar-snapshot-v1.`）**：
  - `ProfileService.sealHistoricalAvatarRef(viewerUserId, ownerUserId, rawRef)` 生成确定性 HMAC 引用 `arkme-avatar-snapshot-v1.<base64url>.<sig>`；同一 `(viewer, owner, canonicalRef)` 永久产生相同引用，纳入 `isImmutableAvatarRef`、`isBatchCacheableAvatarRef` 与永久磁盘 + 128px 缩略图缓存。
  - `MediaService.readImageUncached` 解封后通过 `POST /api/v1/auth/resolve-avatar-refs`（50 条批量预热 + 240s 内存缓存 + 过期单次重签）下载图片，**绝不回退最新资料头像**；后台全量同步（`chat-message-sync-service.ts`）传 `prefetchHistoricalAvatars: false` 避免后台批量请求风暴。
- **跨端修改头像实时同步（自身资料视图）**：
  - `user_profile_cache` 持久化 `avatar_asset_ref` 列，重启不丢失稳定资产引用，也不依赖易失内存 `avatarRevisions`。
  - `ProfileService.refreshProfileForSession` 在检测到自身 `head_img` 变更时主动失效自身 `publicProfile` 缓存、强刷最新公开资料 URL，并将内容版本锚点（`avatarUrl ?? avatarAssetRef`）编入 `sealProfileImageRef`（`imageVersion`），自动穿透 24h 无版本 `avatar_cache`；`MediaService.readImageUncached` 同步校验 `matchesProfileImageVersion`，同时兼容 `avatarUrl` 与 `avatarAssetRef` 两条自身下载路径。
  - 资料变更时 Host 通过实时事件 `self-profile-updated` 广播，Browser 统一走 `publishProfileChange` 驱动侧栏/聊天/Arko/导航同步更新；`ArkmePersistentShell` 单一生命周期 owner 在启动延迟 1.5s 后及窗口切回（`focus`/`visibilitychange`，60s 节流、单飞可取消）静默触发 `user.profile.refresh`；当投影到 `sendAtMillis > cachedAtMillis` 且头像与本地缓存不同的自己新消息时，`observeSelfMessageAvatarSnapshot` 触发 10s 防抖单飞刷新（绝不因翻看老历史消息误触发）。
- **聊天发送提示（`sender_avatar_url`）**：`/api/v1/chats/records/send` 全部 4 个入口（文本/富文本/收藏表情/贴纸包）以 0 网络阻塞本地读取稳定 `cachedStableAvatarRef` 透传 `sender_avatar_url`，与 iOS 对齐触发 `jotmo-chat` 0s 穿透 30s L1 缓存。

## 3. 存量本地缓存自愈（`chat-timeline-v2.sqlite3` `PRAGMA user_version = 3`）
- 首次升级打开 `UnifiedTimelineCache` 时，一次性清理含旧版无快照 `arkme-profile-image-*` 的缓存窗口（整页移除防残页），并将受影响的 `message_sync_work` 可用记录重置为待重投影（`stored_revision=-1, stored_version=-1, pending=1`），保留权限授权/拒绝记录与已合法快照记录。

## 4. 核心源码锚点
- `src/record-sender-snapshot.ts`、`src/local-database.ts`、`src/unified-timeline-cache.ts`
- `src/services/{profile-service,media-service,chat-service,chat-message-sync-service}.ts`、`src/arkme-service.ts`
- `src/client/{ArkmePersistentShell,ArkmeArkoSurface,ArkmeNoteDetails}.tsx`、`src/client/{realtime-client-events,self-role-presentation,avatar-image-store,avatar-image-runtime}.ts`
