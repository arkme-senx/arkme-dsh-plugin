# 桌面端更新插件与重启后对话列表及左侧头像秒级恢复契约 v2

> 最新编辑时间：2026-12-22 20:11 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）彻底消除「每次更新插件或重启客户端后对话列表与左侧头像像重新加载一遍一样慢」的端到端架构边界、产品拍板与实测避坑项，供其他客户端对齐时先读后改。

## 1. 产品拍板与明确禁止项（DO NOTs）

- **严禁在 Host 重启目录扫描时对头像预热默认传 `{ refresh: true }`**（`src/arkme-service.ts`）：`ConversationDirectoryService` 的 `warmAvatar` 回调必须走缓存优先语义（`MediaService.warmAvatarImage`），本地 SQLite `avatar_cache` 已有有效字节时触发 **0 次** 上游接口与 OSS 下载。
- **严禁将未发生变化的本地已命中头像通过 SSE `projection.avatarRefs` 广播给浏览器，并严禁浏览器收到 `directory-update` 后再次带着 `refresh: true` 穿透缓存**：`ConversationDirectoryService.startAvatars` 仅推送实际新增/更新的 `updatedRefs`；`realtime-client-events.ts` 收到后必须走 `arkmeAvatarImages.syncActiveFromCache`（先探测本地缓存，不传 `refresh: true`）。
- **严禁对已携带 `imageVersion` 内容签名的 `arkme-profile-image-v1.*` 与 `arkme-bot-image-v1.*` 施加 24h 硬过期悬崖**：仅对无 `imageVersion` 的旧版引用保留 24h 写入时间过期；版本化头像改由 `imageVersion` 变化精准失效 + 256MB 容量 LRU 管理。
- **严禁在 `avatar_cache` 热读取路径执行同步 SQLite `UPDATE touched_at`**：LRU 访问时间更新必须内存缓冲并在下次 `writeAvatarCache()` 或 `close()` 时顺带刷盘，同时 `deleteAvatarCache()` 必须连带清理 `thumb128:<ref>` 衍生缩略图。
- **严禁放宽离线恢复时的群权限与隐私锁防线**：`readCachedOnly()` 与 `/arkme-standalone/bootstrap` 必须完整执行 `ConversationDirectoryService.activate()`（含 `TimelineCacheWorker` 的 `readDirectoryAccess` 过滤 `restrictedSources` / `pendingRecheck`、`privacyLocked` 剥离、`send_to_self` 预览剥离），并把 worker 冷启动通过 `standalone-core` 启动并行预热隐藏在窗口 JS 解析窗口内。
- **严禁向 `index.html` 内联任何用户 PII、对话预览或头像字节，且严禁在 Web 多租户模式（`webMode: true`）暴露 `/arkme-standalone/bootstrap`**。

## 2. 关键交互与并发调度口径

1. **Host 启动并行预热 + 单次无 PII 握手（`src/standalone-core.ts` + `src/client/standalone-bootstrap.ts` + `src/client/standalone-shell.tsx`）**：
   - 桌面模式 `createArkmeCoreRuntime()` 启动即并行预热 `authStatus`、`ConversationDirectoryService.readCachedOnly()`（0 上游网络请求）与首屏前 25 个可见会话（置顶优先，按 `activeAtMillis DESC`，剔除隐藏项）去重后的最多 64 个头像缩略图（单次字节预算 `768 KiB`）。
   - `renderStandaloneShellHtml()` 在主窗口注入无 PII 早期预取脚本（跳过截图/小程序/长文/独立对话/快捷 Arko 子窗），在下载和 V8 解析 `standalone-shell.js` 期间并行拉取 `GET /arkme-standalone/bootstrap`（`Cache-Control: no-store`，仅本机回环 + 同源 `Origin` + `Sec-Fetch-Site` + `x-arkme-bootstrap: 1` 自定义请求头校验，单次消费 + 15s TTL + 切号/登出立即失效）。
   - `standalone-shell.tsx` 并行预加载 `StandaloneAuthenticatedWorkspace` chunk，并在最多 `120ms` 窗口内等待已发起的 bootstrap 落地后同步水合 `providerInstanceId`、`arkmeAuthStore`、`arkmeAvatarImages` 与 `arkmeChatDirectory`，使首帧直接渲染完整对话列表与首屏全部单聊/5 格群聊/Bot 头像（绕过 `IntersectionObserver` 250ms 等待），同时保留 `refreshedAtMillis = 0` 让挂载后的后台增量扫描照常拉取新消息。
2. **Host 128px 缩略图与微批缓存读（`src/services/media-service.ts` + `src/host-api.ts` + `src/sdk/index.ts` + `src/client/avatar-image-runtime.ts`）**：
   - 大于 `24 KiB` 的非 GIF 头像通过 `sharp`（或桌面 `image.thumbnail` 桥）按需生成 `128×128` WebP/JPEG 缩略图（上限 `48 KiB`）并写入 `avatar_cache`（键 `thumb128:<imageRef>`，在淘汰 CTE 中随父引用同步受保护）。
   - 新增 `image.cache.batch`（上限 64 条、默认 2 MiB 预算，公开 SDK `ArkmeClient.readCachedImages` + 能力位 `imageCacheBatch: true`，旧 Provider 自动降级单条探测），`arkmeAvatarImages` 将 `cacheProbeConcurrency` 从默认 `1` 提升至 `64` 并以 `queueMicrotask` 合并同帧探测（兼容 `arkme-profile-image-v1.*` 与 `arkme-bot-image-v1.*`）。
3. **消除冷启冗余 `provider.instance` 往返（`src/client/provider-instance-runtime.ts` + `src/client/chat-directory-store.ts`）**：
   - 新增 `seedObservedArkmeProviderInstance` 与 `reconcileArkmeProviderInstance({ allowSeeded: true })`，在 `bootstrap` 已确立 `providerInstanceId` 时跳过冷启首跳 `provider.instance`；SSE 断线重连仍调用不带 `allowSeeded` 的 `reconcileArkmeProviderInstance()` 强制探测实时的 Host 重启，同时完全兼容既有单测对 `reconcileArkmeProviderInstance` 的 spy/mock。

## 3. 能力矩阵与单仓边界

| 能力面 | 覆盖结论 |
| --- | --- |
| **Host Owner** | `MediaService`（`warmAvatarImage` / `readCachedImagesBatch` / 128px 缩略图）、`ConversationDirectoryService`（`readCachedOnly` / 精准 `updatedRefs`）、`standalone-core`（桌面预热与 `/arkme-standalone/bootstrap`） |
| **UI** | `standalone-bootstrap.ts`、`standalone-shell.tsx`、`ArkmeVirtualWorkspace.tsx`、`avatar-image-runtime.ts`、`avatar-image-store.ts`、`realtime-client-events.ts` |
| **SDK** | `ArkmeClient.readCachedImages(imageRefs, options)` + 能力探测 `features.imageCacheBatch` |
| **Tools** | `N/A`（模型工具已有单图 `arkme_image_read(cache_only: true)` 落盘附件路径；批量 Base64 头像网格水合无 LLM 消费场景且会膨胀模型上下文） |
| **Client 壳** | 无需改动（Phase 1 纯插件已跨随机端口独立生效；是否追加 Phase 2 持久化 `preferredPort` 按分段实测耗时另行评估） |

## 4. 实测与评审避坑清单（Gotchas）

- **`tests/avatar-image-store.test.ts` 路由所有权守卫**：前端仅允许 `avatar-image-runtime.ts` 与 `TeamWorldImages.tsx` 直接调用 `image.read`；微批 `image.cache.batch` 亦集中封装在 `avatar-image-runtime.ts` 内，且对 `file_asset://` 保留单条同步探测契约兼容既有单测。
- **微任务批处理（`queueMicrotask`）优于 `setTimeout(0)`**：同帧挂载的 50+ 头像组件在同一个 React passive effect flush 内入队，`queueMicrotask` 既能 100% 合并成 1 次 `image.cache.batch` 请求，又不会引入额外宏任务延迟。
- **预热不得阻塞测试中未就绪的 `sessionStore` 或 `core.close()`**：`standalone-core` 的桌面预热必须挂载 `startupAbort.signal` 且不阻塞启动返回或关停回收。
- **启动期首次 `accountScope` 鉴权不得误杀启动预热**：`ArkmeAccountSessionOwner.subscribe()` 在首次 `attestCurrent()`（`undefined -> account:<id>`）时会触发一次回调；`stopBootstrapScope` 必须记录 `lastBootstrapScopeKey`，仅在已确立 scope 后发生切号/登出/进入 `__unready__` 时递增 `bootstrapEpoch` 并清空预热，同时在消费预热结果前二次核对 `readyAccountUserId()`。
- **缩略图预算与刷新一致性**：`readImage(..., { thumbnail: true, maxBytes })` 在 `persisted.bytes > maxBytes` 时仍允许从本地原图（`<= maximumBytes`）按需生成 `128px` 缩略图，并仅对最终返回缩略图校验 `<= maxBytes`；联网下载更新或替换为小图/GIF 后必须校验 `assertImageAccount` 并同步覆盖或删除旧的 `thumb128:<ref>`，防止陈旧缩略图残留。

## 5. 跨端验收检查项

- [x] 同一账号重启并分配全新随机端口后，断网/拦截全部上游请求下 `/arkme-standalone/bootstrap` 仍能在单次请求内返回完整目录（含隐私锁预览剥离与 `TimelineCache` 撤权过滤）与首屏全部单聊/5 格群聊/Bot 头像缩略图，OSS 下载次数 = `0`（真实 `user_id=11` 395–445 会话、72h 老化缓存实测：`hostPrewarmed=true`、`hostBuildMs=78–88ms`、首屏 36 头像 / 59 个 `<img>` 秒出）。
- [x] 带 `imageVersion` 的头像在写入超过 `24h`（实测 72h）后重启依然命中本地 `avatar_cache`，不再触发集体 404 重下；换头像后新 `imageVersion` 立即拉新，撤权/删除同步清理 `thumb128:<ref>`。
- [x] 首屏 50+ 头像并发挂载时，`image.cache.batch` 合并为单次本地请求（不再出现 `concurrency=1` 逐个串行 POST）。
- [x] `webMode: true` 下 `/arkme-standalone/bootstrap` 返回 `404`；缺少 `x-arkme-bootstrap: 1`、跨站 `Sec-Fetch-Site` 或跨源 `Origin` 返回 `403`；未登录与登出后绝不返回目录或头像数据。
