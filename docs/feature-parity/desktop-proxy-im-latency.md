# 桌面端全局代理 / 高延迟网络下 IM 传输复用、SSE 无损续传、未读即时消除、发消息超时收敛与媒体连接池隔离契约 v4

> 最新编辑时间：2026-12-24 17:15 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）在全局代理（如 Clash Verge TUN Fake-IP `198.18.0.0/16` + IPv6 `2001:2::/32`）及高 RTT 网络下消除消息收发慢、SSE 重连风暴与未读角标反复回弹的架构边界与负向红线，供各端对齐时先读后改。

## 1. 产品拍板与明确禁止项（DO NOTs）

- **严禁在桌面壳增加「绕过代理 / `--proxy-bypass-list`」开关**：实测 Clash Verge TUN 在操作系统 IP 路由层（`utun`）接管全部 TCP 包，Chromium/Electron `--proxy-bypass-list` 对 TUN 透明劫持完全无效，增加开关只会误导用户并制造虚假预期。
- **严禁在 `source-read-pending` 时把 `source.readSequence` 伪造为已确认值**：前端仅保留乐观未读角标归零（`unreadCount = 0`），`source.readSequence` 必须保持服务端权威值，直到 Host 后台重试成功并下发 `read-ack` 事件后才推进。
- **严禁破坏 `source.mark-read` 的 Host/SDK/Tools 错误契约**：Host 在远端提交失败但本地已持久化读意向时仍必须抛出 `source-read-pending`；仅 UI 层保留乐观角标。
- **严禁对大跨度未读（`latestSequence - readSequence > 20`）跳过远端 `locateFirstUnread`**：超过 20 条序列跨度时首条未读可能不在最新 40 条分页内，必须继续走远端定位跳转，防止直接落底误消深层历史未读。
- **严禁对非幂等写请求（如发消息、撤回、转发）做传输层自动重试**：1 次瞬态 `ECONNRESET` 透明重试仅允许用于只读请求（`GET`/`HEAD`/已登记读接口）与幂等读游标接口（`/api/v1/chats/cursor/update`、`/api/v1/team/conversations/read/advance`）。
- **严禁在 `startArkmeStandaloneCore` 入口层把 `options.fetchImpl` 兜底成 `globalThis.fetch`**：否则下层 `createArkmeCoreRuntime` 的 `providedFetchImpl === undefined` 判定失效，生产独立宿主会静默退回 Node Undici（默认 10s 连接超时 + 4s 短连接保活），完全绕过 `createArkmePooledFetch()`。
- **严禁在发消息/引用延展热路径里同步阻塞 `profile.refreshProfile()`**：`extendSourceMessage` 发送前仅允许从本地零网络缓存 `profile.cachedProfileForSend(userId)` 读取发送者快照，防止代理抖动下 profile 请求超时或挤占发消息时序。
- **严禁对 `发送结果待确认` 的消息同时保留待确认气泡与输入框自动回填双份副本**：`uncertain` 态草稿采用**互斥单主权**——气泡挂起保留冻结快照并给出 `[核对结果]` + `[取回编辑]`，输入框保持清空且停止计时；只有明确确认 `writeOutcome: 'not_written'`（或 `retryable === false && writeOutcomeUnknown !== true`）时，才自动撤回乐观气泡并回填输入框。
- **严禁让只读媒体/头像/导出下载走 `interactive` 连接池或绕过浏览器回环并发准入**：`MediaService`、`TeamAppService`、`RecordExportService`、`RecordDirectoryExportService` 与 `ServiceRuntime.openMediaStream` 的只读下载必须通过 `ServiceRuntime.fetchOnPool('background', ...)` 隔离至 `background` 池（`maxSockets=4`），仅保留 `PUT` 上传在 `interactive` 池；浏览器端同源 `/api/media`、`/api/team/media` 媒体 `<img>`（含 `AdmittedMediaImage` 与 `TeamGalleryImage`）必须统一接入 `browser-request-admission.ts` 的 `media.asset.read`（共享 `image` 2 槽 / `oss` 4 槽上限），防止占满 Chromium 对 `127.0.0.1` 的 6 条 HTTP/1.1 连接饿死发消息与本地 SQLite 快读。
- **严禁在头像下载发生 `image-download-timeout` 时刷新 profile 重跑第二轮下载或在 UI Hook 再套一层 `2s/6s` 重试**：签名过期返回的是 HTTP 403（`image-download-failed`），不是超时；超时立即收敛失败，并由头像 Store 单一 owner 执行有界指数退避。

## 2. 关键传输、实时与交互口径

1. **Node 双连接池 HTTP 传输（`src/services/http-transport.ts`）**：
   - 启动时调用 `dns.setDefaultResultOrder('ipv4first')` + 自定义 IPv4 优先 lookup（规避代理 IPv6 Fake-IP 双倍延迟，保留 IPv6 回退）。
   - 拆分 `interactive`（maxSockets=12, maxFreeSockets=8）与 `background`（maxSockets=4, maxFreeSockets=4）独立 `http.Agent`/`https.Agent` 连接池，避免后台头像/目录扫描挤占用户发送与已读提交；`background-read` 与 `image` 归入 `background` 池，其余归入 `interactive` 池。
   - 空闲连接保活上限 `75s`（在 `keepSocketAlive` 中对空闲 socket 定时淘汰并在 `reuseSocket` 取消，避免与 Node undici 默认 `4s` 过早断连或与服务端 keep-alive 冲突），TCP keepAlive 探测间隔 `30s`。
   - SSE（`Accept: text/event-stream`）、`FormData`/`ReadableStream` 及 `NODE_USE_ENV_PROXY=1` 透明回退默认 `fetch`。
   - 统一注入 `Accept-Encoding: gzip, deflate, br` 并对压缩响应透明解压、剥离 `content-encoding`/`content-length`（配套 `jotmo-chat` 的 `gin-contrib/gzip` 中间件）；解压流提前关闭/出错联动拆毁未完成上游 `res`/`req`，避免损坏或取消的压缩响应长期占死槽位。
   - 响应体采用 `highWaterMark: 0` 惰性消费包装 + `unconsumedBodyTimeoutMs`（默认 `30s`）+ `FinalizationRegistry` 回收未被调用方消费或丢弃的响应体，单次在途 `read()` 受 `bodyIdleTimeoutMs`（默认 `60s`，`text/event-stream` 豁免）约束且下游暂停/背压不消耗该预算，彻底防止单个异常响应永久耗尽 `maxSockets=12` 连接池。
2. **SSE `Last-Event-ID` 无损续传（`src/chat-realtime.ts` + `src/services/chat-realtime-service.ts`）**：
   - 按 `userId` 维护最近已消费 SSE 游标（来源：`X-Jotmo-SSE-Cursor` 响应头，或 SSE 帧 `id:` 字段在空行事件边界提交，含 `event: rotate`）；登出、切换账号或 `stop()` 立即清空游标。
   - 重连时附带 `Last-Event-ID`；服务端返回 `X-Jotmo-SSE-Resumed: 1` 且当前账号与注意力基线已就绪时，跳过全量 `reconcileChatConnectionBaseline`（500 会话扫描）、`refreshAttentionSummary`、`invalidateRecordProjection` 与浏览器端全量失效广播，仅发 `{ type: 'reconcile', resumed: true, refresh: 'none' }`。
   - 客户端租约兜底上限调至 `10m15s`，让 `jotmo-im` 10 分钟优雅 `event: rotate` 先携带续传游标平滑切换。
   - 服务端返回 `X-Jotmo-SSE-Resumed: 0` 或未携带头时，无缝回退全量对账。
3. **目录与头像防风暴（`src/services/conversation-directory-service.ts` + `src/services/profile-service.ts`）**：
   - `/api/v1/chats/list` 分页 `PAGE_SIZE` 从 `20` 提至 `50`（500 会话从 25 页减至 10 页）。
   - 首屏主动头像预热上限 `50` 个会话、并发上限 `4`；其余会话滚动按需懒加载。
   - `ProfileService` 缺失用户负缓存 TTL 从 `30s` 提至 `10min`（且不再被调用方 `60s` `maxAgeMillis` 截断）；头像水合查询使用 `PUBLIC_PROFILE_AVATAR_CACHE_TTL_MS`（`10min`）+ `background-read` 队列。
4. **未读即时消除与切会话防丢（`src/client/visible-message-read.ts` + `src/client/ArkmeSidebar.tsx`）**：
   - `useVisibleMessageRead` 在 `measure()` 时同步采样当前可见最大可读序号至 `pendingObservedRef`，**仅在活跃会话切换（`scope: A → B` 且前台可见性仍允许）**时于 `useLayoutEffect` 立即刷出旧会话快照（绝不读取新会话 DOM）；窗口失焦（`blur`）、隐藏或表面切为非活跃（`scope → undefined`）时立即清空 `pendingObservedRef` 绝不误标已读。
   - `latestSequence - readSequence <= 20` 的常规小未读跳过远端 `locateFirstUnread` 串行往返，直接加载最新页并即时消未读；`findCachedConversationFirstUnread` 与 `unreadCoverage` 允许在 `timelineCache.stale` 时复用已缓存连续消息（`readLoadedTail` 仍严格要求 `!timelineCache.stale`，防跳读误消）。
5. **Standalone Core 传输池激活、引用回复快车道与写结果单次核对（`src/standalone-core.ts` + `src/sdk/browser-request-admission.ts` + `src/services/{service,service-error,profile-service,chat-service}.ts` + `src/client/ArkmeSidebar.tsx`）**：
   - `startArkmeStandaloneCore` 仅在 `options.fetchImpl === undefined` 且 `globalThis.fetch` 未被测试 mock 时创建并持有进程级 `sharedPooledFetch = createArkmePooledFetch()`（传给 `webMode` 与 `desktopMode` 共享，`close()` 统一 `dispose()`），同时向日志输出 `dsh-arkme: standalone_core_transport`（`transport: 'pooled' | 'injected' | 'global'`, `pooled: boolean`），上游 `AbortError` 输出 `dsh-arkme: upstream_timeout` 诊断字段。
   - `browser-request-admission.ts` 将 `source.message-extension.extend` 加入 `criticalOperations`，与 `source.send-text` 同享预留 `write` 快车道（仍严守浏览器回环 `maxConcurrent: 5`）。
   - 写操作语义显式区分 `writeOutcome: 'not_written' | 'unknown'`（并在 `host-api.ts` 随 `writeOutcomeUnknown` 透传）：写前校验/队列溢出/参数失败标记 `not_written`；`/api/v1/chats/extensions/children/create` 与 `/api/v1/chats/records/send` 无条件开启 `trackWriteOutcome: true`。
   - Host 侧 `extendSourceMessage` 在 `/api/v1/chats/extensions/children/create` 遭遇 `writeOutcomeUnknown === true` 且未取消时，自动发起至多 **1 次** 5s 有界只读 `POST /api/v1/chats/records/receipt/get`（按委托/个人身份正确传递 `X-Chat-Access-Ref`）：
     - `accepted === true` 且 `extension_edge.parent_record_uid === reference.recordUid`、代发身份匹配且非想法回复 → 直接收敛为发送成功；
     - `accepted === false` → 改判为 `writeOutcome: 'not_written'`（移除 `writeOutcomeUnknown`），前端自动撤回乐观气泡并回填草稿；
     - 核对超时/网络错误/边信息不匹配 → 保留原始 `writeOutcomeUnknown: true` 错误，交由前端单主权挂起。
   - UI 侧 `ArkmeSidebar` 对真实 `uncertain` 气泡保持单主权（最多保留 16 条账号隔离快照、登出/切账号/卸载/SSE 确认自动释放）：输入框保持清空并停表，气泡下方提供 `[核对结果]`（复用 `loadTimeline(..., 'refresh')`）与 `[取回编辑]`（原子撤回气泡并恢复文本、引用目标、附件、输入采集与幂等 `fileSendIdentity`；若输入框已有新内容则先弹窗确认再替换）。
6. **媒体连接池隔离、浏览器回环 `<img>` 统一准入与头像超时退避收口（`src/services/{http-transport,service,media-service,team-app-service,record-export-service,record-directory-export-service}.ts` + `src/rich-media-routes.ts` + `src/sdk/browser-request-admission.ts` + `src/client/{admitted-media-image,team-gallery-image,attachment-preview-window,ArkmeRichContent,ArkoImageAttachments,ArkmeSearchCategories,ArkmeSearchSurface,ArkmeEmojiPicker,ArkmeExtensionParentPreview,ArkmeStickerMedia,ArkmeComposerResourcePicker,ArkmeLongArticleBody,ArkmeDingTalkArchiveSurface,avatar-image-store,avatar-image-runtime,team-avatar-image-runtime,use-arkme-avatar-image}.ts(x)`）**：
   - `ServiceRuntime.fetchOnPool(pool, url, init)` 与兼容 helper `fetchWithRuntimePool` 作为唯一底层连接池入口：所有只读 OSS/CDN/媒体/头像/团队附件/导出下载统一路由至 `background` 池（`maxSockets=4`，GET/HEAD 开启 `retryOnStaleSocket: true`，POST 保持关闭），所有 `PUT` 上传留在 `interactive` 池；并在 `http-transport.ts` 按上游 origin 将 `backgroundPriority: 'bulk'`（导出、大媒体流、后台 304 校验）并发限制在 `max(1, backgroundMaxSockets - 1)` 且许可持有至响应体完成/取消，确保每个同源至少保留 1 条连接给可见头像与 8s 源缩略图（`'short'`）。
   - `browser-request-admission.ts` 将 `media.asset.read` 并入 `imageOperations` 并导出 `runArkmeBrowserMediaSlot`；全仓同源 `/api/media`、`/api/team/media` 媒体 `<img>`（`AdmittedMediaImage` 覆盖聊天画廊、视频封面、全局搜索图片墙与大图、收藏表情、表情包封面、贴纸、引用缩略图、资源选择器、长文正文图、钉钉导入图、Arko 图片，以及 `TeamGalleryImage`、`ReusablePreviewImage` 与 `AttachmentPreviewImages` 相邻预取）均受控于同一 `image`（2 槽）与 `oss`（4 槽）总预算，确保第 5 槽始终留给发消息与 `localFast` SQLite 快读，第 6 槽留给 Harness SSE。
   - `createArkmeTeamMediaHandler` 响应头超时与 `createArkmeMediaHandler` 对齐为 `options.requestTimeoutMs ?? 35_000`，响应头到达后立即 `clearTimeout` 不误杀大流传输；`TeamAppService.fetchMedia` 与 `ServiceRuntime.authenticatedTeamPost` 在 401 刷新令牌等待时透传调用方 `signal`（仅脱离当前等待者，不取消共享刷新），确保超时准点返回 502。
   - `MediaService.downloadSignedImageDirect` 单次超时上限收敛为 `Math.min(requestTimeoutMs, 15_000)`；`readImageUncached` 在历史快照、本人头像、公开头像三路径遭遇 `image-download-timeout`（含超时拆毁触发的底层流错误）时不再刷新 profile 重跑第二轮下载（HTTP 403 `image-download-failed` 仍保留 1 次刷新重试）。
   - `InMemoryArkmeAvatarImageStore` 持有唯一有界 LRU（`<= 256`）指数失败退避（生产运行时配置 `[5_000, 15_000, 30_000, 60_000]`）：仅约束远端下载而不拦截本地缓存探测（`persistentCache` / `cachedReader` / `syncActiveFromCache`），保留最新旋转授权引用，并为仍挂载的活跃订阅安排有界到期自动恢复（退避期满自动试 1 次；卸载最后订阅/切号/成功/显式 `refresh=true` 立即取消定时器并清零）；`useArkmeAvatarImage` 遇 `image-download-timeout`、`image-load-backoff` 或 Store 已持退避时不再叠层触发 `[2s, 6s]` 重试。

## 3. 实测与评审已踩坑清单（Gotchas）

- **Node `Agent.prototype.keepSocketAlive` 类型陷阱**：`@types/node` 将其声明为 `void`，但 Node 运行时依赖其返回值（布尔值，`undefined` 会被视为 `false` 并立即销毁 socket！）。子类覆写**必须** `return (super.keepSocketAlive(socket) as unknown as boolean) !== false`。
- **`http.Agent({ timeout })` 误杀在途请求**：Node `AgentOptions.timeout` 同时作用于活跃 socket，慢接口/大文件会被误断；必须只在 `keepSocketAlive` 为空闲 socket 挂载定时淘汰并在 `reuseSocket` 清除。
- **Node `--experimental-strip-types` 参数属性限制**：类构造避免 `constructor(private readonly x)` 简写，改用显式字段声明以兼容 Node 22 原生 TS 执行。
- **`tests/service-architecture.test.ts` 白名单校验**：在 `src/services/` 新增文件必须同步登记到 `expectedServiceFiles`。
- **Gzip 空响应体防护**：`Content-Encoding: gzip` 且 `Content-Length: 0` 时不可接入 `zlib.createGunzip()`，否则会抛出 `Z_BUF_ERROR`。
- **`useVisibleMessageRead` 失焦与非活跃守卫**：不可在 `scope → undefined`（保留层切为 `active={false}`）或 `blur` 后刷出 `pendingObservedRef`，否则会破坏前台可见性守卫测试（`tests/arkme-surface-refresh-boundaries.test.tsx`）。
- **`standalone-core` `options.fetchImpl ?? fetch` 静默回退坑**：入口层一旦把 `undefined` 规范化为全局 `fetch`，下层 `providedFetchImpl === undefined` 的连接池自动启用逻辑就会变成死代码，且不会触发任何单测失败，必须在 `startArkmeStandaloneCore` 暴露 `transportMode` 并用单测锁死。
- **`writeOutcomeUnknown: true` 与 `retryable: false` 共存防误判**：部分写后核对错误可能同时带 `retryable: false` 与 `writeOutcomeUnknown: true`；前端判断 `definitelyNotWritten` 时必须显式校验 `writeOutcomeUnknown !== true`，严禁误删可能已落库的气泡。
- **实时 SSE 先于 HTTP 超时到达时的防重复挂起**：`messageMerge.fail` 与 `messageMerge.settleNotWritten` 均会在条目已被实时增量确认为 `status === 1 && timelineEventId` 时保留确认态并清空 `sendFailure`；`catch` 分支（含 `definitelyNotWritten` 与 `uncertain` 两条路径）必须先核验 `confirmedByLiveDelta`，已确认则绝不删除消息、绝不解绑角色且不回填重复草稿。
- **Host 写前准备层与 `receipt/get` 单次严格边界**：`ArkmeService.extendSourceMessage` 在真正调用 `chat.extendSourceMessage` 前的能力/引用/上下文读取与附件上传超时统一标记 `writeOutcome: 'not_written'`（清空附件上传自身可能携带的 `writeOutcomeUnknown`）；`receipt/get` 必须显式设置 `refreshOnUnauthorized: false` 防 401/403 触发 30s 刷新与二次请求，并严格校对 `chat_session_uid`/`record_uid`/`rel_uid` 三元组与 `seq > 0`；用户确认 `[取回编辑]` 替换输入框新草稿时，`recordInputCaptureOwner.restoreForRetry` 必须传 `{ replaceExisting: true }` 避免新草稿的计时/位置/背景音串用到旧消息。

## 4. 跨端验收检查项

- [ ] 全局代理开启下，独立宿主启动日志记录 `dsh-arkme: standalone_core_transport { transport: 'pooled', pooled: true }`；间隔 `> 6s` 发起连续 IM 请求时 `ArkmePooledFetch.stats().interactive.reused > 0`，耗时稳定在单次 RTT（无冷 TLS 抖动与 Undici `UND_ERR_CONNECT_TIMEOUT`）。
- [ ] 引用/延展回复进入 `write` 预留快车道且发送前零网络 `refreshProfile()`；写阶段超时自动做 1 次 5s `receipt/get` 核对（确认已落库则直转成功；明确 `accepted: false` 则自动撤回气泡并回填草稿；双失联则输入框保持清空停表，气泡显示 `[核对结果]` 与 `[取回编辑]`，点击 `[取回编辑]` 原子撤回气泡并复用原 `recordUid`/`relationUid`）。
- [ ] `POST /api/v1/sse/chat/noty` 断开后带 `Last-Event-ID` 重连返回 `X-Jotmo-SSE-Resumed: 1`，日志记录 `sse_resumed` 且不触发 `/api/v1/chats/list` 全量扫描；`X-Jotmo-SSE-Resumed: 0` 时回退全量对账。
- [ ] 点击含 `1–20` 条未读的会话后立即（<16ms）切到另一会话，原会话未读角标立即清零且不回弹；`source-read-pending` 期间角标保持 0 且 `readSequence` 待 `read-ack` 推进。
- [ ] `jotmo-chat` 开启 `gzip` 后 `/api/v1/chats/list` 体积压缩 `≥ 5x`，`/api/v1/sse/` 与 `/api/internal/` 保持透传不压缩。
- [ ] 多图聊天、搜索媒体墙与团队图片在加载期间最多占用 2 个 `image` 回环槽（与普通读共享 4 槽），第 5 槽发消息与 `directory.preferences.read` 零队头阻塞；OSS/头像/媒体下载全部计入 `ArkmePooledFetch.stats().background`，头像超时单次 `<= 15s` 且触发有界指数退避不再形成 60s/180s 重试风暴。
