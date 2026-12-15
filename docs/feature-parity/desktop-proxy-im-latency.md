# 桌面端全局代理 / 高延迟网络下 IM 传输复用、SSE 无损续传与未读即时消除契约 v2

> 最新编辑时间：2026-12-15 10:17 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）在全局代理（如 Clash Verge TUN Fake-IP `198.18.0.0/16` + IPv6 `2001:2::/32`）及高 RTT 网络下消除消息收发慢、SSE 重连风暴与未读角标反复回弹的架构边界与负向红线，供各端对齐时先读后改。

## 1. 产品拍板与明确禁止项（DO NOTs）

- **严禁在桌面壳增加「绕过代理 / `--proxy-bypass-list`」开关**：实测 Clash Verge TUN 在操作系统 IP 路由层（`utun`）接管全部 TCP 包，Chromium/Electron `--proxy-bypass-list` 对 TUN 透明劫持完全无效，增加开关只会误导用户并制造虚假预期。
- **严禁在 `source-read-pending` 时把 `source.readSequence` 伪造为已确认值**：前端仅保留乐观未读角标归零（`unreadCount = 0`），`source.readSequence` 必须保持服务端权威值，直到 Host 后台重试成功并下发 `read-ack` 事件后才推进。
- **严禁破坏 `source.mark-read` 的 Host/SDK/Tools 错误契约**：Host 在远端提交失败但本地已持久化读意向时仍必须抛出 `source-read-pending`；仅 UI 层保留乐观角标。
- **严禁对大跨度未读（`latestSequence - readSequence > 20`）跳过远端 `locateFirstUnread`**：超过 20 条序列跨度时首条未读可能不在最新 40 条分页内，必须继续走远端定位跳转，防止直接落底误消深层历史未读。
- **严禁对非幂等写请求（如发消息、撤回、转发）做传输层自动重试**：1 次瞬态 `ECONNRESET` 透明重试仅允许用于只读请求（`GET`/`HEAD`/已登记读接口）与幂等读游标接口（`/api/v1/chats/cursor/update`、`/api/v1/team/conversations/read/advance`）。

## 2. 关键传输、实时与交互口径

1. **Node 双连接池 HTTP 传输（`src/services/http-transport.ts`）**：
   - 启动时调用 `dns.setDefaultResultOrder('ipv4first')` + 自定义 IPv4 优先 lookup（规避代理 IPv6 Fake-IP 双倍延迟，保留 IPv6 回退）。
   - 拆分 `interactive`（maxSockets=12, maxFreeSockets=8）与 `background`（maxSockets=4, maxFreeSockets=4）独立 `http.Agent`/`https.Agent` 连接池，避免后台头像/目录扫描挤占用户发送与已读提交；`background-read` 与 `image` 归入 `background` 池，其余归入 `interactive` 池。
   - 空闲连接保活上限 `75s`（在 `keepSocketAlive` 中对空闲 socket 定时淘汰并在 `reuseSocket` 取消，避免与 Node undici 默认 `4s` 过早断连或与服务端 keep-alive 冲突），TCP keepAlive 探测间隔 `30s`。
   - SSE（`Accept: text/event-stream`）、`FormData`/`ReadableStream` 及 `NODE_USE_ENV_PROXY=1` 透明回退默认 `fetch`。
   - 统一注入 `Accept-Encoding: gzip, deflate, br` 并对压缩响应透明解压、剥离 `content-encoding`/`content-length`（配套 `jotmo-chat` 的 `gin-contrib/gzip` 中间件）。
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

## 3. 实测与评审已踩坑清单（Gotchas）

- **Node `Agent.prototype.keepSocketAlive` 类型陷阱**：`@types/node` 将其声明为 `void`，但 Node 运行时依赖其返回值（布尔值，`undefined` 会被视为 `false` 并立即销毁 socket！）。子类覆写**必须** `return (super.keepSocketAlive(socket) as unknown as boolean) !== false`。
- **`http.Agent({ timeout })` 误杀在途请求**：Node `AgentOptions.timeout` 同时作用于活跃 socket，慢接口/大文件会被误断；必须只在 `keepSocketAlive` 为空闲 socket 挂载定时淘汰并在 `reuseSocket` 清除。
- **Node `--experimental-strip-types` 参数属性限制**：类构造避免 `constructor(private readonly x)` 简写，改用显式字段声明以兼容 Node 22 原生 TS 执行。
- **`tests/service-architecture.test.ts` 白名单校验**：在 `src/services/` 新增文件必须同步登记到 `expectedServiceFiles`。
- **Gzip 空响应体防护**：`Content-Encoding: gzip` 且 `Content-Length: 0` 时不可接入 `zlib.createGunzip()`，否则会抛出 `Z_BUF_ERROR`。
- **`useVisibleMessageRead` 失焦与非活跃守卫**：不可在 `scope → undefined`（保留层切为 `active={false}`）或 `blur` 后刷出 `pendingObservedRef`，否则会破坏前台可见性守卫测试（`tests/arkme-surface-refresh-boundaries.test.tsx`）。

## 4. 跨端验收检查项

- [ ] 全局代理开启下，间隔 `> 6s` 发起连续 IM 请求时 `ArkmePooledFetch.stats().interactive.reused > 0`，耗时稳定在单次 RTT（无冷 TLS 抖动）。
- [ ] `POST /api/v1/sse/chat/noty` 断开后带 `Last-Event-ID` 重连返回 `X-Jotmo-SSE-Resumed: 1`，日志记录 `sse_resumed` 且不触发 `/api/v1/chats/list` 全量扫描；`X-Jotmo-SSE-Resumed: 0` 时回退全量对账。
- [ ] 点击含 `1–20` 条未读的会话后立即（<16ms）切到另一会话，原会话未读角标立即清零且不回弹；`source-read-pending` 期间角标保持 0 且 `readSequence` 待 `read-ack` 推进。
- [ ] `jotmo-chat` 开启 `gzip` 后 `/api/v1/chats/list` 体积压缩 `≥ 5x`，`/api/v1/sse/` 与 `/api/internal/` 保持透传不压缩。
