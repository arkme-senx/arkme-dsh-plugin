# 桌面端对话秒开本地缓存、未读非阻塞定位与受控空闲预热契约 v5

> 最新编辑时间：2026-12-24 11:25 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）彻底消除「打开已有本地缓存对话仍白屏骨架等待数秒」的端到端架构边界、产品拍板与实测避坑项，供 Android / HarmonyOS / iOS / Web 跨端对齐时先读后改。

## 1. 产品拍板与明确禁止项（DO NOTs）

- **严禁在大未读（`> 20` 条）或小未读（`≤ 20` 条）打开会话时用串行远端 `firstUnread` + `timeline-around` 阻塞本地缓存首帧**：
  - `unreadCount ≤ 20` 且 `0 ≤ latestSequence - readSequence ≤ 20` 时（非重点当前已选会话），直接跳过 `seekUnread` 拦截，走本地 SQLite `cacheOnly` 秒出 + 后台增量拉新；
  - `unreadCount > 20`（或跨度未知）时，必须先做本地 `cacheOnly` 预览秒出并展示顶部轻提示 `正在定位未读消息…`，**严禁清空或跳过自动已读锁**（定位期间锁定 `source.mark-read` 防误消深层未读）。
- **严禁在用户已手动滚动后强制把视口拉回首条未读**：在 `正在定位未读消息…` 期间一旦检测到 `onWheel` / `onTouchStart` / `onPointerDown`，远端定位完成后必须切换为可点击提示 `已定位到首条未读 · 点击跳转`，由用户显式点击后再跳。
- **严禁在 `120ms` 本地预算超时时 `abort()` 在途 `cacheOnly` 读取**：`120ms` 仅作为触发前台网络请求的 head-start 门限；本地与网络并发竞速，网络未返回前迟到的本地数据仍必须立即渲染并消掉骨架屏。
- **严禁在 `UnifiedTimelineCache.read()` / `readLocal()` 中执行同步 SQLite 写操作**（`UPDATE clock` / `UPDATE pages SET touched=?`）：读取路径必须保持纯只读，LRU `touched` 缓冲在内存中并于下一次 `write()` / `close()` 刷盘。
- **严禁让到新消息 `refreshOnly` 提示阻塞 `cacheOnly` 首屏读取，但绝对禁止绕过安全/结构失效屏障**：`deny-scope`、`invalidate`（含撤回/隐私/删除）、`retire-windows`、`invalidateAll` 必须继续强阻塞 `cacheOnly` 与读请求；仅 arrival-only `refreshOnly` 走独立队列、批量 `refresh-hints` 刷盘，且 `cacheOnly` 跳过未落盘队列时必须在内存中把返回页标为 `cache.stale = true`。
- **严禁在 `joinProfileTimedOut` 时把兜底占位名 `'群成员'` 持久化到 SQLite**：冷启 `initial` 仅允许以 `onlyIfMissing: true` 写入剔除 `group_metadata` 后的消息窗口（且返回给前端的 `cache` 仍必须保持 `persistence: 'deferred', stale: true, memberProfilesPending: true`）。
- **严禁全量扫描 500+ 会话做后台预热**：空闲预热严格限定主列表 Top-10 最近活跃非委派聊天与打开的团队通道内 Top-6 活跃私聊/群聊、单并发串行（`concurrency = 1`）、先探测 `cacheOnly`（已缓存 0 网络请求）、前台切换/切后台/离线立即 `abort()` 让路且失败不重试。
- **团队通道群聊（`team_delegation`）严禁绕过撤权防线，亦严禁在单次读取内多次串行无缓存请求 `/api/v1/chats/team-group/access`**：
  - 默认 `cacheOnly: true`（离线、SDK/Tools 独立调用）保持 1 次同步 `authorizeGroupDelegation` 校验，被撤权立即拒绝且不读 SQLite；
  - 在线前台 SWR 预览允许显式传 `optimisticDelegationPreview: true`：仅在本地会话与撤权围栏（`deniedAt < grantedAt`）通过时秒出 SQLite（强制返回 `cache.stale = true`），且 **Host 自身必须单飞触发异步 `authorizeGroupDelegation` 复验**，一旦撤权立即 `deny-scope` 删盘并广播 `restricted` 清屏；
  - 网络读将 `authorizeGroupDelegation` 合并为至多 1 次且与 `/api/v1/chat/timeline/unified/v3` 并发，不再于写盘/返回前重复发 3–4 次 HTTP。
- **团队通道私聊（Team DM）双层缓存严禁在撤回/编辑/删除/撤权后回流旧内容**：
  - L1 内存缓存（`team-timeline-cache.ts`，按账号隔离、每账号 ≤40 会话、单会话 ≤80 条）全局监听 `subscribeTeamMessageChanges`（即使面板卸载亦即时脱敏/驱逐），并随 `clearLastNavigationCache` / `reconcileNavigationProviderInstance` 全清；
  - L2 Host SQLite 缓存（`TeamTimelineCache`，按 `(environment, user_id, conversation_uid, side)` 隔离、≤100 会话/账号、单条 ≤256 KiB、总量 ≤8 MiB、纯只读 `read()` + 单调 `ticket` 围栏防旧网络包覆盖新失效），通过同一 Host owner `TeamAppService` 同步覆盖 UI / SDK（`readTeamMessages({ cacheOnly })`）/ Tools（`arkme_team_messages(cache_only)`）；
  - 冷态无 L1/L2 缓存时使用 `120ms` 延迟气泡骨架屏（`data-team-timeline-skeleton="true"`）取代白屏文字，并将 `TeamGroupSourceCards` 错峰至首帧后以 `priority: 'background'` 加载。
- **严禁将仅存于进程内存的随机 `mediaRef` 写入 SQLite 时间线缓存后缺乏跨重启/驱逐恢复能力**：
  - 普通聊天（`UnifiedTimelineCache`、`ChatMessageSyncStore`）与「发给自己」（`SelfFeedCache`）的 `arkme-media-v1.*` 图片/视频/原文件句柄必须将无凭据的 `refreshTarget` 元数据异步合批持久化到 `ArkmeLocalDatabase.media_ref_recovery`（按 `(environment, user_id, media_ref)` 隔离、单账号上限 20,000 / 全局 40,000、绝不落盘签名 URL 或 Token），`MediaService.fetchMedia()` 内存未命中时透明恢复并经在线后端重签（单飞合并同消息兄弟项、隐私锁 `content_access_state === 2` 与撤权 fail-closed、瞬时网络错误返回可重试 `502` 且不删盘）；
  - `ChatService.projectChatTimelineItems` 对非委派统一时间线必须显式传 `mediaRefresh`，`ChatMessageSyncService` 后台投影传 `backgroundMediaProjection: true` 防止挤掉前台 `mediaRefs`（上限 4,000，命中升 MRU）；
  - `UnifiedChatTimelineService.read(cacheOnly: true)` 与 `SelfFeedCache` 本地读取前通过 `MediaService.ensureTimelinePageMediaRecoverable` 校验句柄存活，对存量旧缓存页从 `excerptSource`/`fileAssetUid` 现场合成可恢复 `refreshTarget`（同时在返回副本中剔除无法合成的旧死 `thumbnailRef` 消除 404 闪烁），且对含不可恢复句柄（含旧缩略图、转发快照、`team_delegation` `sourceBound`）的缓存页标记 `cache.stale = true`，确保在线 `older`/`newer` 翻页回源升级 SQLite，不再永久裂图。

## 2. 关键交互与并发调度口径

1. **未读打开与防跳动（`ArkmeVirtualWorkspace.tsx` + `ArkmeSidebar.tsx`）**：
   - 小未读（`unreadCount <= 20 && 0 <= latestSequence - readSequence <= 20` 且非重点当前会话）走常规缓存秒出通道。
   - 大未读冷/热进入先通过 `hydrateUnreadLocalPreview` 读 SQLite 秒出已有消息，展示 `data-arkme-unread-locate-banner="locating"`（`正在定位未读消息…`），同时锁定 `activateUnreadFallbackGuard` 与 `visibleReadScope`；若用户未手动滚动则平滑跳转首条未读，若已滚动则切换为 `data-arkme-unread-locate-banner="ready"`（`已定位到首条未读` + `点击跳转`）。
   - `return-to-latest` 回退在冷态下允许 `cacheOnly` + `firstPaint: true`；`source.timeline-around` 在无缓存冷态下允许透传 `firstPaint: true`。
2. **历史阅读位预览不丢锚点（`ArkmeSidebar.tsx`）**：
   - 当已持久化的 `savedViewport` 为 `stickToBottom === false` 且 `anchorId` 本地缓存未命中（在线态）时，先预览本地最新页并展示 `data-arkme-viewport-restore-banner="true"`（`正在恢复上次阅读位置…`），同时锁定 `visibleReadScope` 且不覆写 `initialSavedViewport` / `conversationCacheRef`，待远端历史锚点恢复后自动清除提示。
3. **Host Worker 优先级与配额预留（`timeline-cache-port.ts` + `unified-timeline-cache.ts` + `unified-chat-timeline-service.ts`）**：
   - 新增单次往返命令 `read-local`（合并 `read` + `sync('read')`）与批量 `refresh-hints`，通过 `supportsCombinedLocalRead` / `supportsBatchRefreshHints` 向后兼容旧/Mock Port。
   - `TimelineCacheWorker` 维护独立读/写队列（`inFlight = 1`）：纯读命令（`read`、`read-local`、`sync:read`、`sync:restricted-sources`、`sync:directory-access`）优先于排队的后台 P2.2 `sync` 写与 `refresh-hints`，但绝不越过更早入队的 `deny-scope`/`invalidate`/`write`/`retire-windows`/`close` 屏障；后台 `sync` 写入在 `24/32` 处截流，为前台读硬预留 `8` 个准入槽位。
   - `ArkmeService.readSource` 对普通成员聊天将 `messageSync.preferConversation` 延后至前台 `unifiedTimeline.read()` 完成后再触发。
4. **辅助请求错峰与受控空闲预热（`ArkmeChatCalendar.tsx` + `use-calendar-month.ts` + `conversation-cache-prewarm.ts`）**：
   - `ArkmeChatCalendar` 在首帧完成前通过 `deferPrefetch` 延迟拉取 `calendar.chat-statistics`，首帧后以 `background: true` 静默预取且在 `backgroundPrefetch` 下关闭头部转圈（弹窗打开时仍正常展示加载态）。
   - `sticker-packs` 预热延后至 `timelineStateKey === conversationKey && timelineLoadingKey !== conversationKey` 后触发。
   - `ConversationCachePrewarmer` 在 `8s` 空闲后以 `400ms` 步进串行检查 Top-10 最近活跃聊天。
5. **团队通道私聊/群聊对齐（`TeamMessagingPanel.tsx` + `team-timeline-cache.ts` + `team-channel-prewarm.ts` + `TeamWorkspaceDirectory.tsx` + `team-app-service.ts` + `src/team-timeline-cache.ts`）**：
   - `TeamAppService.groupSource` 映射 `presentation.unread.read_seq` → `readSequence`，使团队群聊同样走小未读直出与大未读本地预览。
   - `UnifiedChatTimelineService` 对 `source.groupDelegation` 开放首帧 `deferHumanAvatars: true` 降低冷加载首屏阻塞。
   - `TeamConversationPane` 挂接 L1 同步直出 + L2 SQLite `raceInitialConversationCache(120ms)` 竞速（兼容旧宿主/Mock 非 `local` 响应不重复发第二次 `team.app.timeline`）+ 视口保持 + 120ms 延迟气泡骨架屏。
   - `TeamChannelPrewarmer` 在团队通道空闲 `1.5s` 后以 `350ms` 步进串行预热顶部 6 条活跃私聊/群聊（先探本地缓存，命中即跳过远端）。

## 3. 实测与评审已踩坑清单（Gotchas）

- **React `finally` 块中 `setState` 顺序竞态（`R7-003`）**：在 `loadTimeline` 的 `finally` 块内，**必须先执行 `timelineRequestsRef.current.delete(direction)` 与 `finishScheduledRead()`，之后才能按需调用 `setRestoringSavedViewportKey`**；否则在 `act`/同步调度下 `setState` 会同步刷出已排队的 `interwovenRefreshRevision` 副作用，导致新刷新看到旧请求仍在 `timelineRequestsRef` 中而被误判为 `covered` 丢弃。
- **`browser-request-admission.ts` 车道契约不可改**：不要将非 `cacheOnly` 网络 `source.timeline` 移出默认 `interactive-read` / `oss` 车道（`tests/client/member-profile-retry-budget.test.tsx` 显式灌满该车道测试队列溢出）；仅对前台纯本地 SQLite 读取（`team.app.timeline(cacheOnly: true)` 与 `source.timeline(cursor.unified.cacheOnly: true)` 且非 `background`）透传 `localFast: true` 走保留快车道，同时将 `team.app.image` / `team.app.image-cache.batch` 归入 `image` 车道限流（上限 2），防止冷刷新时团队头像批次和慢远端请求把 1–10ms 的 SQLite 本地读饿死在 120ms 骨架屏阈值之外。
- **`sticker-packs.subscriptions.list` 3 参契约不可改**：不要追加第 4 参（`tests/sticker-keyword-suggest-composer.test.tsx` 精确断言 3 参调用）。
- **`deferredTouches` 刷盘 LRU 顺序**：在 `UnifiedTimelineCache.write()` 刷新 `deferredTouches` 时，如果刷出了延后触达项，当前写入页的 `pages.touched` 必须使用重新分配的 `writeTouched = this.reserve()`（保留原 `ticket` 作为版本/fence），避免刚写入的新页比旧读页更早被淘汰。
- **`viewportPersistence.hydrate()` 跳过条件与 `return-to-latest` 边界**：常规冷启仅根据 `viewportPersistence.isHydrated()` 判断是否跳过，严禁因 `localStorage` 已有旧值就跳过首次 durable hydrate（会破坏 `saved=durable-bottom` 语义）；但 `intent === 'return-to-latest'` 显式表示回到底部，**绝不可**等待 `viewportPersistence.hydrate()`（否则会与 `syncReset` 的 `return-to-latest` 抢占竞态并触发历史 `around` 请求）。
- **大未读手动滚动防误消守卫**：`locateFirstUnread` 检测到用户已手动滚动、将顶部提示从 `'locating'` 切换为 `'ready'`（`已定位到首条未读 · 点击跳转`）并提前返回时，必须同步调用 `activateUnreadFallbackGuard(visibleUnreadLocateKey, after)`，防止热内存缓存会话在 `'locating'` 锁解除后于尾部滚动误发 `source.mark-read` 消掉深层未读。
- **团队通道私聊首帧单次 `team.app.timeline` 兼容边界**：`TeamConversationPane` 首帧冷读先发 `team.app.timeline(cacheOnly: true)`；仅当响应显式携带 `cache.origin === 'local'` 或抛出 `team-timeline-cache-miss` 时再继续发网络读，避免旧宿主或单测 Mock 返回普通响应时触发双倍请求。
- **`requestKey` 必须剥离 `optimisticDelegationPreview`**：`UnifiedChatTimelineService` 计算 SQLite `requestKey` 时必须剔除 `optimisticDelegationPreview`，否则与网络写盘的 `requestKey` 失配导致缓存永远 miss。

## 4. 跨端验收检查项

- [ ] 打开有 `1–20` 条未读且本地已有缓存的会话：首帧秒出本地消息，无白屏骨架，无远端 `firstUnread` + `timeline-around` 串行阻塞，切走/停留正常推进已读。
- [ ] 打开有 `> 20` 条未读且本地已有缓存的会话：先秒出本地缓存 + 顶部 `正在定位未读消息…`，定位期间不误发 `source.mark-read`；未滚动时自动定位首条未读，手动滚动后切换为可点击 `已定位到首条未读 · 点击跳转` 不强拉视口。
- [ ] 刚打开会话时顶栏日历图标不再反复转圈，`calendar.chat-statistics` 与 `sticker-packs` 均延后至首帧后以低优先级/错峰执行。
- [ ] `UnifiedTimelineCache.read()` / `readLocal()` 零 SQLite 写入；500 会话 `refreshHint` 突发不阻塞前台 `cacheOnly`；后台 P2.2 同步写入满载时前台 `read-local` 仍能越队抢占预留槽位秒出。
- [ ] 进入团队通道后，点开已缓存的**团队私聊**与**团队群聊**（含切走再切回、冷重启后首次点开）：均毫秒级直出本地消息无白屏/骨架长等；冷开首次加载 120ms 后呈现一致的气泡骨架屏；撤回/编辑/删除/撤权后本地缓存即刻失效不回流。
- [ ] 冷重启或触发大量后台消息同步后，打开已缓存的私聊/群聊/「发给自己」并上滑历史分页：图片、原图预览与下载均自动重签加载成功（无 `404 media-ref-invalid` 裂图），存量旧缓存页自动自愈且团队委派群聊重试可触发窗口刷新恢复。
