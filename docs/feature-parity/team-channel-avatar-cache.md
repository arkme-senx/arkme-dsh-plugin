# 团队消息通道列表灰头像根因修复与多级持久化缓存契约 v1

> 最新编辑时间：2026-12-23 11:42 (UTC+08:00)

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **禁止对本地头像缓存做硬过期删除/拒读**：`readAvatarCacheEntry` / `team.app.image` / `team.app.image-cache.batch` 永远允许零等待返回本地已缓存头像字节（永不因超过 24h 退回灰色占位），仅通过独立后台 SWR 校验器按周期静默刷新（OSS URL 24h、微信 CDN 6h，优先带 `If-None-Match` / `If-Modified-Since` 走 `304 Not Modified`）。
2. **禁止在团队/资料/媒体白名单中拒绝微信头像 CDN**：必须放行 `wx.qlogo.cn` 与 `thirdwx.qlogo.cn`（HTTPS、无凭据、禁止非白名单任意域名与内网地址），避免微信登录用户的头像在团队列表与个人资料中永久显示灰色。
3. **禁止用裸群聊行覆盖已有群组合头像**：`groupSourcesAvatars()` 1200ms 仅作前台等待预算（超时时前台秒退 `cachedGroupDirectoryAvatars` 本地已缓存资料，同时后台继续 deduplicated 跑完 6s 补齐 SQLite 缓存）；前端 `mergeTeamWorkspaceGroupAvatars` 在 foreground / prewarm / L2 持久化均禁止用无 `groupAvatar` 的新行覆盖已缓存有效群头像。
4. **禁止 `lazy=true` 时首帧跳过 RAM 缓存**：`useArkmeAvatarImage` 即使 `IntersectionObserver` 尚未触发可见，首帧也必须同步读取并订阅 `store.current(cacheKey)`，仅把网络/盘探针延迟到可见后，杜绝滚动与打开通道时的灰头像一闪。
5. **已注销无头像账号保持灰色默认头像**：例如真实账号 `team_id=2` 中已注销访客后端既无 `avatar_url` 也无 `avatar_fallback`，严禁伪造彩球头像。

## 2. 关键交互与多级缓存分层

| 层级 | 存储介质 | 生效范围 | 行为与约束 |
| :--- | :--- | :--- | :--- |
| **L0 启动水合** | `standalone-bootstrap.ts` (`teamAvatars`) | 桌面冷启前 384KB 缩略图 | 从 Host `teamAvatarManifest`（上限 48 条，覆盖 `conversations` + `workspace`）同步注入 `teamAvatarImages` RAM |
| **L1 浏览器 RAM** | `InMemoryArkmeAvatarImageStore` | 当前账号会话 | `useArkmeAvatarImage` 帧 0 同步读；瞬时错误延迟 `2s / 6s` 有界自动重试（永久 4xx/权限错不重试） |
| **L2 浏览器持久层** | CacheStorage `arkme-team-avatars-v1` | 64 位 hex `team_url_avatar` key + 不可变资产（192 条 / 24MB，按账号 scope 隔离） | 命中即 0ms 渲染，同时后台 `warm` 通道静默对比 Host 本地缓存同步 SWR 更新 |
| **L3 Host SQLite** | `local-database.ts` `avatar_cache` (`thumb128:` 优先 + 原图) | 跨重启永久留存（按 LRU 裁剪，永不读时硬过期） | `team.app.image-cache.batch` 按 32 条自动分片；写入时自动生成 128px WebP 缩略图降低 5–20× 体积 |
| **协议兜底** | `TeamIdentity.avatarFallback` (`phone_avatar://v1/<0..11>/<label>`) + `team_subscription` 渲染 `peerTeam` 头像 | 列表、预览、延展详情、访客快记、转发窗 | `ArkmeUserAvatar` 自动渲染彩色数字头像；订阅团队会话展示对方团队头像/文字徽章 |

## 3. 核心源码锚点

- `src/services/avatar-url-policy.ts`：统一 CDN 白名单（OSS + `wx.qlogo.cn` / `thirdwx.qlogo.cn`）、SWR 周期与 `parseTeamPhoneAvatarFallback`
- `src/services/team-app-service.ts`：`groupSourcesAvatars` 前台降级+后台补齐、`recordTeamAvatarManifest`（48 条）、`image()` 永不硬过期 + 缩略图 + 304 SWR、`readCachedBootstrapAvatars`
- `src/services/{profile-service,media-service,source-service}.ts`：统一白名单 + `cachedPublicProfileSummariesByUserIds` / `cachedGroupDirectoryAvatars`
- `src/local-database.ts` & `src/services/service.ts`：`readAvatarCacheEntry` + `teamAvatarValidators` 持久化 + manifest 上限 48
- `src/client/{use-arkme-avatar-image,avatar-persistent-cache,avatar-image-store,team-avatar-image-runtime,standalone-bootstrap,team-workspace-cache}.ts`
- `src/client/{TeamMessagingPanel,TeamWorkspaceDirectory,TeamConversationPreview,TeamMessageDetail,TeamVisitorRecords,UnifiedForwardDialog}.tsx`

## 4. 实测与评审避坑清单（Gotchas）

- **老测试契约保护**：`tests/team-app-service.test.ts` 要求 `cacheOnly: true` 返回对象仅含 `{ base64, mimeType, imageKey }` 且 mock 的 `readAvatarCache` 未提供 `touchedAt` 时不发外网；`tests/team-mention-avatar-row.test.tsx` 要求失败后立即可观测到的调用次数为 1（因此瞬时重试必须走 `setTimeout(2000)` 并在卸载时清理）。
- **微信头像 URL 不带 `x-oss-expires` 但同 URL 可能更新内容**：因此微信 CDN 后台 SWR 周期设为 6h，OSS 设为 24h，并持久化 `ETag` / `Last-Modified` 优先走 `304`。

## 5. 跨端验收检查项

- [ ] 微信头像（`thirdwx.qlogo.cn` / `wx.qlogo.cn`）在团队列表与资料页正常展示并入库。
- [ ] `avatar_fallback: "phone_avatar://v1/11/01"` 在列表、消息详情、预览与转发窗均渲染彩色数字头像。
- [ ] 超过 24h 的本地 SQLite 头像依然秒开无灰闪，后台发条件请求 `If-None-Match` 且收到 `304` 仅更新校验时间戳。
- [ ] `groupSourcesAvatars` 慢网超时时保留已有群头像或退回本地资料，不把群聊压成灰头像；冷启缺失时 3s 后自动补齐一次。
- [ ] 订阅团队会话（`channelKind === 'team_subscription'`）展示 `peerTeam` 头像或队名徽章而非灰人像。
