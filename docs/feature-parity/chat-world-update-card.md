# 桌面端聊天时间线世界更新内容卡片 v1

> 最新编辑时间：2026-12-22 18:04 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）将群聊与私聊时间线中的世界更新（`world_public`）从单行文本提示升级为消息流风格世界内容卡片（对齐移动端 iOS `NativeChatWorldPostCard.swift`）的产品红线、接口契约与实测避坑清单。

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **严禁把公开正文、图片 URL、原始 `record_uid` 或原始 `user_id` 写入聊天时间线 SQLite 缓存**：
   - `world-public` 时间线事件仅保留不透明密封 `recordRef`（`atw1.`）、`authorName`、可选 `isOwn` 与不透明 `memberRef`；正文与媒体仅在客户端内存按需经 `world.record.read` 水合，确保作者取消公开/撤回后不会从本地磁盘缓存继续可读。
2. **严禁出现 `"Arkme用户"` 兜底，且群聊缺昵称时不得误回退为群名称**：
   - 昵称优先级：群聊 `conversationMember.displayName`（备注/群名片）> 水合后真实 `authorName`（非 `"即我用户"`）> 事件 `authorName` > 本人 `"我"` / 他人 `"即我用户"`。
3. **严禁对委派团队群聊发送 `X-Jotmo-Self-Public-Records: 1`**：
   - 仅非委派（`!source.groupDelegation`）v3 统一时间线请求携带该 Header，使个人群聊可见自己右对齐发布的世界卡片。
4. **严禁把原始 `.mp4` 或未受信 OSS URL 作为预览图密封，也严禁无封面 `video_publication` 渲染灰色空视频框**：
   - 仅通过 `isTrustedWorldImageUrl(url, true)` 校验通过的受控预览图/封面 URL 才密封为 `previewRef`/`coverRef`；无受控封面的 `video_publication` 仅展示正文 + `AI 视频` 标签，不追加空白视频占位槽；视频占位图标不与角标 `Play` 图标重复叠加。
5. **严禁在 `ArkmeWorldRecordDetail` 外层包裹 `ArkmeConversationDetailDismiss`**：
   - `ArkmeWorldRecordDetail` 自身通过 `onPointerDownOutside`（白名单 `[data-world-record-ref],[role="dialog"],[role="menu"]`）处理外点关闭与一键切换相邻世界卡片；额外遮罩会导致点击其他卡片被拦截。
6. **严禁在主聊天抽屉中使用会 15 分钟过期的内存 `item.recordRef` 重验，或把每次渲染新建的 `item` 传给 `commentsRefreshKey`**：
   - 主聊天详情抽屉必须向 `ArkmeWorldRecordDetail` 传入持久化 `readRecordRef={worldDetail.timelineRecordRef}`（`atw1.`），重验成功后保留服务端新签发的 `item.recordRef`（供点赞/评论/撤回操作使用），且不得传 `commentsRefreshKey={item}` 触发无意义评论重拉。

## 2. 关键交互口径与视觉边界

- **对齐与头部**：他人发布左对齐（群聊在卡片上方显示备注/昵称，私聊省略顶部重复昵称）；本人发布右对齐且省略顶部重复昵称；统一复用消息头像列与宽度上限（`min(100%, 400px)`）。
- **四态展示**：加载态 2 条骨架屏（命中实测高度缓存时带 `minHeight` 防滚动回跳）；加载成功渲染 `data-world-record-ref` 卡片（自动兼容 `theme.world_card` 外观主题 CSS）与底部 `回应 N` / `查看 ›`；权威不可用（`404`/`10004`/`world-record-unavailable`）渲染不可点击灰色卡片「这条内容已不可查看」并清该帖媒体图缓存；瞬时网络错误保留「加载失败 · 重试」（TTL 过期后台重验失败时保留旧卡不清空）。
- **结构化发布与详情**：支持 `music_publication` / `theme_publication` / `video_publication` / `extension_publication`（表情包/插件）/ `sound_excerpt` / 语音时长胶囊；卡片剥离尾部 `/app/share/(video|music|...)/...` 提示文案与分享链接；主聊天窗点击打开右侧 `ArkmeWorldRecordDetail` 抽屉（预览弹窗 `ArkmeChatPreviewDialog` 保留模态 `PublicNoteDialog`），且纯结构化无正文动态在详情中渲染 `WorldStructuredDetailFallback` 防止正文空白。

## 3. 后端接口契约与本仓源码锚点

- `GET /api/v3/chat/unified-timeline`（只读复用，新增非委派请求头 `X-Jotmo-Self-Public-Records: 1`）：`src/services/unified-chat-timeline-service.ts`、`src/unified-chat-timeline.ts`、`src/services/chat-service.ts`。
- `POST /api/public/v1/world/read`（通过既有 `world.record.read` 复用，不新增 Host 路由；补齐结构化发布字段解析，并将上游 HTTP 404 / `arkme-code-404` / `arkme-code-10004` 统一归口为 `world-record-unavailable`）：`src/services/world-service.ts`、`src/types.ts`。
- 客户端单 owner 内存水合 Store（按 `accountKey` 隔离，LRU 128 / 高度 LRU 256 / 队列上限 256 / 并发 ≤ 3 / 150ms 防抖 / 视口优先 / 撤回即删与事件全量失效）：`src/client/timeline-world-card-store.ts`。
- 卡片与详情抽屉：`src/client/ArkmeTimelinePublicNote.tsx`、`src/client/ArkmeWorldRecordDetail.tsx`、`src/client/ArkmeSidebar.tsx`、`src/client/ArkmeChatPreviewDialog.tsx`、`src/client/locales/actions-en.ts`。

## 4. 实测与评审避坑清单（Gotchas）

1. **首帧群备注闪烁**：打开抽屉前需用解析后的群备注覆盖非团队帖的 `seededItem.authorName`，否则首帧会先显示全局昵称再跳回群备注。
2. **离屏切页漏听撤回**：`TimelineWorldCardStore.maybeUnbindGlobals()` 只要内存 `entries` 或 `heights` 非空就必须保持全局监听，避免在「世界」页撤回动态后回到聊天仍命中 5 分钟旧缓存；且 `invalidateAll()` 必须递增 `generation` 并中止全部在途请求，防止撤回前发出的慢响应回写缓存。
3. **LRU 淘汰在屏卡片**：`trimEntries()` 不得淘汰仍有活跃 `consumers` 或 `inFlight` 的条目，应在最后消费者卸载时立即裁剪多余空闲条目。
4. **大图并发争抢**：老帖原图可达 8MB+，`TimelineWorldImage` 需用 `IntersectionObserver`（`rootMargin: 240px 0px`）延迟离屏图拉取并仅做 1 次有界 1.5s 重试，避免挤爆图片通道。
5. **私聊预览头像**：`ArkmeChatPreviewDialog` 中仅在 `!event.isOwn` 时将 `source.avatarRef` 作为私聊头像兜底，防止本人发布误显示对方头像。

## 5. 跨端验收检查项

- [ ] 群聊与私聊世界更新均显示内容卡片，无旧版「的世界有更新」纯文本提示与 `"Arkme用户"` 兜底。
- [ ] 他人发布左对齐（群聊显备注名、私聊不重复顶名），本人发布右对齐且不重复顶名，切换卡片/滚动无明显跳动。
- [ ] 撤回或 404/10004 动态在卡片与详情中立即转为「这条内容已不可查看」并清图缓存，切换页面再返回不会闪回旧正文。
- [ ] 纯音乐/主题/AI 视频动态在卡片与详情抽屉均展示结构化摘要无空白正文，且停留 >15 分钟后仍能正常打开详情并点赞评论。
