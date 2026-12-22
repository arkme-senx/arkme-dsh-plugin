# 桌面端聊天时间线世界更新内容卡片 v3

> 最新编辑时间：2026-12-22 20:45 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）将群聊与私聊时间线中的世界更新（`world_public`）从单行文本提示升级为消息流风格世界内容卡片（对齐移动端 iOS `NativeChatWorldPostCard.swift`）的产品红线、接口契约与实测避坑清单。

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **严禁把公开正文、图片 URL、原始 `record_uid` 或原始 `user_id` 写入聊天时间线 SQLite 缓存**：
   - `world-public` 时间线事件仅保留不透明密封 `recordRef`（`atw1.`）、`authorName`、可选 `isOwn` 与不透明 `memberRef`；正文与媒体仅在客户端内存按需水合，确保作者取消公开/撤回后不会从本地磁盘缓存继续可读。
2. **严禁出现 `"Arkme用户"` 兜底，且群聊缺昵称时不得误回退为群名称**：
   - 昵称优先级：群聊 `conversationMember.displayName`（备注/群名片）> 水合后真实 `authorName`（非 `"即我用户"`）> 事件 `authorName` > 本人 `"我"` / 他人 `"即我用户"`。
3. **严禁对委派团队群聊发送 `X-Jotmo-Self-Public-Records: 1`**：
   - 仅非委派（`!source.groupDelegation`）v3 统一时间线请求携带该 Header，使个人群聊可见自己右对齐发布的世界卡片。
4. **严禁把原始 `.mp4` 或未受信 OSS URL 作为预览图密封，也严禁无封面 `video_publication` 渲染灰色空视频框**：
   - 仅通过 `isTrustedWorldImageUrl(url, true)` 校验的受控预览图/封面 URL 才密封为 `previewRef`/`coverRef`；无受控封面的 `video_publication` 仅展示正文 + `AI 视频` 标签，不追加空白视频占位槽；视频占位图标不与角标 `Play` 图标重复叠加。
5. **严禁在 `ArkmeWorldRecordDetail` 外层包裹 `ArkmeConversationDetailDismiss`**：
   - `ArkmeWorldRecordDetail` 自身通过 `onPointerDownOutside` 处理外点关闭与一键切换相邻世界卡片。
6. **严禁在主聊天抽屉中使用会 15 分钟过期的内存 `item.recordRef` 重验，或把每次渲染新建的 `item` 传给 `commentsRefreshKey`**：
   - 主聊天详情抽屉必须向 `ArkmeWorldRecordDetail` 传入持久化 `readRecordRef={worldDetail.timelineRecordRef}`（`atw1.`），重验成功后保留服务端新签发的 `item.recordRef`。
7. **严禁对 40 行 chunk 屏外卡片无门控全量抢拉，或为每张卡片单发 `provider.capabilities` + 单条 `world.record.read`**：
   - 卡片水合与骨架屏兜底头像（`ArkmeUserAvatar`）均须受 `.arkme-conversation-body` 的 `IntersectionObserver`（`rootMargin: '400px 0px'`）门控；水合请求须经单一 50ms 共享定时器按实时视口中心距离重排后合批（单批 ≤ 8 条、最多 2 个并发批）直调 `world.record.previews`，避免大群中屏外旧卡与头像把 4 槽回环车道打爆导致当前屏内永久骨架屏。

## 2. 关键交互口径与视觉边界

- **对齐与头部**：他人发布左对齐（群聊在卡片上方显示备注/昵称，私聊省略顶部重复昵称）；本人发布右对齐且省略顶部重复昵称；宽度上限 `min(100%, 400px)`。
- **四态展示**：加载态 2 条骨架屏（命中实测高度缓存带 `minHeight` 防跳动）；加载成功渲染 `data-world-record-ref` 卡片（自动兼容 `theme.world_card` 外观主题 CSS）与底部 `回应 N` / `查看 ›`；权威不可用（`null` 槽位 / `404` / `10004` / `world-record-unavailable`）渲染不可点击灰色卡片「这条内容已不可查看」并清该帖媒体图缓存；瞬时网络错误或 15s 独立超时结算切换为「加载失败 / 加载超时，请重试」支持一键重试（TTL 过期后台重验失败时保留旧卡不清空）。
- **结构化发布与详情**：支持 `music_publication` / `theme_publication` / `video_publication` / `extension_publication` / `sound_excerpt` / 语音时长胶囊；剥离尾部 `/app/share/...` 提示与分享链接；主聊天窗打开右侧 `ArkmeWorldRecordDetail` 抽屉（预览弹窗 `ArkmeChatPreviewDialog` 保留模态 `PublicNoteDialog`），纯结构化无正文动态渲染 `WorldStructuredDetailFallback`。

## 3. 后端接口契约与本仓源码锚点

- `GET /api/v3/chat/unified-timeline`（非委派请求头 `X-Jotmo-Self-Public-Records: 1`）：`src/services/unified-chat-timeline-service.ts`、`src/unified-chat-timeline.ts`、`src/services/chat-service.ts`。
- `POST /api/public/v1/world/previews`（批量 ≤ 12 项，经 Host/SDK 操作 **`world.record.previews`** 走 `{ lane: 'interactive-read' }`，严格校验数组类型/长度/字符串元素不漂移槽位；逐槽返回 `ArkmeWorldFeedItem | null`，撤回/无效引用隔离为 `null`；旧 Host 返回 `operation-unknown` 时自动回退单条 `world.record.read`）：`src/services/world-service.ts`、`src/arkme-service.ts`、`src/host-api.ts`、`src/sdk/index.ts`、`src/types.ts`。
- `POST /api/public/v1/world/read`（详情抽屉重验与旧 Host 回退，上游 HTTP 404 / `arkme-code-404` / `10004` 统一归口 `world-record-unavailable`）：`src/services/world-service.ts`。
- 客户端单 owner 内存水合 Store（`accountKey` 隔离，50ms 单一共享合批定时器、单批 ≤ 8、并发 ≤ 2 批、15s 独立超时结算屏蔽迟到响应、LRU 128 + 活跃消费保护、高度 LRU 256、撤回清图缓存与事件失效）：`src/client/timeline-world-card-store.ts`。
- 卡片与详情抽屉：`src/client/ArkmeTimelinePublicNote.tsx`、`src/client/ArkmeWorldRecordDetail.tsx`、`src/client/ArkmeSidebar.tsx`、`src/client/ArkmeChatPreviewDialog.tsx`、`src/client/locales/actions-en.ts`。

## 4. 实测与评审避坑清单（Gotchas）

1. **单卡独立定时器与屏外抢占（v3.0.126 线上回归根因）**：40 行 chunk 一次挂载 20–28 张卡时，每卡独立 `setTimeout(150ms)` 会让 `y=-4000px` 的屏外卡先抢光全部并发槽；必须改为「`IntersectionObserver` 视口门控 + 全局唯一 50ms 共享定时器 + `world.record.previews` 批量预览」且直调底层 `sdk/index.js` `callArkme` 去掉每卡 `provider.capabilities` 与避免 `client/api.ts` 循环依赖。
2. **超时必须独立结算**：`setTimeout(15s)` 回调必须自身置 `settled=true`、释放 `activeBatches`/`inFlight` 槽位、写入超时错误并继续 `pump()`，不得指望底层 Promise 一定响应 `AbortSignal`。
3. **Host 批量参数不可静默过滤**：`world.record.previews` 禁止使用会静默过滤非字符串的 `stringListParam`，必须先校验数组类型、长度 ≤ 12 且全为字符串，防止结果槽位错位或绕过上限。
4. **首帧群备注闪烁 & 离屏撤回监听保活**：非团队帖 `seededItem.authorName` 保留群备注；`maybeUnbindGlobals()` 只要 `entries`/`heights` 非空就保持全局监听，`invalidateAll()` 递增 `generation` 并中止在途请求。
5. **骨架屏兜底头像离屏门控**：`WorldTimelineAvatar` 在 `nearViewport === false` 时不得把 `fallbackAvatarRef` 传给非懒加载 `ArkmeUserAvatar`，避免 903 人大群离屏骨架卡抢占 4 槽回环带宽。
6. **回环 `image` 车道与交互式读车道隔离（903 人大群实测避坑）**：`src/sdk/browser-request-admission.ts` 须将图片/头像读取（`image.read` / `world.image.read` / `codex.image.read` / `team.codex.image`）归入 `lane: 'image'`（并发上限 2），其余非写读操作归入更高优先级的 `lane: 'interactive-read'`（并发上限 4），两者共享 `service: 'oss'`（总量上限 4，继续严格为 `write` 保留第 5 槽、为 Harness SSE 保留第 6 条 HTTP/1.1 连接）；防止大群 30s 超时的慢头像把 4 槽回环全部占满导致 `world.record.previews` 排队超时。同时 `/api/public/v1/world/previews` 在 `src/services/service.ts` 纳入 `registeredIndependentRead` 支持陈旧长连自动重试。

## 5. 跨端验收检查项

- [ ] 903 人大群（如「即我群聊1号群」）与多世界动态群（如「即我「听见」内测群」）进入后，当前视口内世界卡片通过单次 `world.record.previews` 批量在 1–3 秒内全部出内容，屏外卡片未滚动到附近时不发水合与头像请求。
- [ ] 撤回或 404/10004/`null` 槽位动态立即转为「这条内容已不可查看」并清图缓存；请求超时 15s 必收敛到「加载超时，请重试」且释放并发槽位。
- [ ] 旧 Host 返回 `operation-unknown` 时自动无感降级到单条 `world.record.read`；停留 >15 分钟后点击卡片仍可正常打开右侧详情抽屉并点赞评论。
