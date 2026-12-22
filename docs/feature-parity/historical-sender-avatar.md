# 桌面端历史消息与快记发送时刻头像快照契约 v1

> 最新编辑时间：2026-12-23 00:10 (UTC+08:00)

## 1. 产品拍板与负向红线（DO NOTs）
- **历史不可变性**：聊天消息、延展列表、首页/未分类/主题个人快记流和消息详情页，必须优先渲染消息发送时刻冻结的历史头像，不随用户后续更换头像而改变。
- **严禁写入污染**：
  1. 发送聊天/延展/快记时，**严禁**把动态代理 token（`arkme-profile-image-v1.*`）传入 `sender_avatar_url` 或 `sender_snapshot.avatar`；
  2. **严禁**把带临时签名参数的 7 天过期 OSS URL（`?x-oss-signature=...`）传入 `sender_snapshot.avatar`；仅允许传稳定的 `file_asset://` / 经典 fileID / 非预签名 URL，缺省交由服务端权威落库。
- **严禁读侧覆写**：
  1. 聊天时间线（`chat-service.ts`）与延展列表不得再用 `sealProfileImageRef` 覆写已携带历史快照的真人消息；
  2. 个人记录流（`self-role-presentation.ts`）与详情页延展（`ArkmeNoteDetails.tsx`）遵守「分身角色 > 历史快照 > 仅历史空快照回退当前账号头像」，同时过滤他机私有 `arkme-self-role-image-v1.*` 与动态 `arkme-profile-image-v1.*`。

## 2. 不可变历史头像代理协议（`arkme-avatar-snapshot-v1.`）
- `ProfileService.sealHistoricalAvatarRef(viewerUserId, ownerUserId, rawRef)` 生成确定性 HMAC 引用 `arkme-avatar-snapshot-v1.<base64url>.<sig>`；同一 `(viewer, owner, canonicalRef)` 永久产生相同引用，纳入 `isImmutableAvatarRef`、`isBatchCacheableAvatarRef` 与永久磁盘 + 128px 缩略图缓存。
- `MediaService.readImageUncached` 解封后通过 `POST /api/v1/auth/resolve-avatar-refs`（50 条批量预热 + 240s 内存缓存 + 过期单次重签）下载图片，**绝不回退最新资料头像**。

## 3. 核心源码锚点
- `src/record-sender-snapshot.ts`、`src/client/self-role-presentation.ts`、`src/client/ArkmeNoteDetails.tsx`
- `src/services/profile-service.ts`、`src/services/media-service.ts`、`src/services/chat-service.ts`
- `src/client/avatar-image-store.ts`、`src/client/avatar-image-runtime.ts`
