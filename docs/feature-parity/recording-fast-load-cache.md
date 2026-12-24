# 桌面端录音板块极速加载、横向时间轴直跳、持久化缓存与当天跨端实时发现契约 v11

> 最新编辑时间：2026-12-24 09:30 (UTC+08:00)

## 1. 产品拍板与明确禁止项（DO NOTs）

- **禁止全天串行翻页后再跳时间轴**：点击 24h 概览条或详细时间轴片段时，必须先查内存/本地 SQLite，未命中时单次直跳目标时间窗口（`recordings.transcript.seek`），绝不再从早上第一页串行 `pages.through(value)` 扫到目标时刻。
- **禁止重启或切 Tab 清空缓存/丢失日期**：桌面端必须把日历月视图、单日快照/概览/时间索引转写片段与上次停留状态持久化到 Host SQLite（跨重启保留），切回或重启后先瞬时渲染缓存再后台 SWR 校验。
- **禁止落盘音频字节或明文凭据**：SQLite 仅存投影后的 UI DTO（不含音频二进制、登录 Token 或原始 Mongo ObjectID 暴露给渲染层；`raw_snapshot_id` 与 `overview_hash` 仅限 Host 侧用于 `unchanged` 校验）。
- **禁止跨未缓存空洞拼接片段**：非完整缓存日（如仅加载 09:00 首页 + 直跳 18:00 窗口）在 `readDay` 水合时只返回连续前缀 `in_prefix=1`，在 `seekDayItems` 时只返回包含目标时刻的单个连续区间，绝不可把 09:00 与 18:00 直接拼接。
- **禁止旧后端/旧宿主硬失败**：面对不支持 `/transcripts/current/overview`、`/transcripts/current/query` `around_at`、SSE `t=25` `recording_day_changed` 或新 RPC 的旧环境，必须静默降级到时间切片/旧分页/自适应轮询路径。
- **禁止跨端自动发现调用任何有副作用的接口**：桌面端当天跨端自动发现仅走严格只读路径（`recordings.watch`、`recordings.delivery.page`、`recordings.import.history`、`recordings.day`），严禁在监听/探针中触发会续传或修改服务端状态的 `recordings.import.list` 等命令；严禁在 Audio 事务或会话/额度锁内触发 SSE 唤醒推送。

## 2. 关键交互口径与边界态

- **点击横向时间轴直跳**：
  1. 已加载正文或当前直跳窗口已覆盖目标时间 → 0ms 瞬时滚动定位并选中播放位置；
  2. Host SQLite 命中目标连续区间 → ~2ms 返回上下文窗口（目标前 20 条 + 后 60 条）；
  3. 均未命中 → 1 次后端 `around_at`（旧后端降级时间切片）拉取目标附近窗口，顶部展示紧凑提示条 `已定位至 HH:MM:SS 附近` 与 `回到当天开头` 按钮，支持向上/向下无缝加载更早/更晚上下文并锚定滚动位置不跳动。
- **上次停留日期与跨零点规则**：
  - 按账号/环境/时区隔离持久化上次选中日期、可见月份、Tab、总结/时间轴版本及滚动位置；
  - 若上次离开时停留在“当时的今天”且跨过自然日零点，重启后自动切至新的“今天”；若主动选中了历史某一天，重启后继续停留在那一天。
- **日历 SWR 与变更刷新区分**：普通切月/切 Tab/重启优先瞬时渲染 L1/L2 日历不闪白；显式导入/删文件触发刷新时清除旧日历缓存并展示 `更新中`，避免展示已删文件的旧时长。
- **当天跨端实时自动发现与无感刷新（`recordings.watch` + SSE `t=25`）**：
  - 仅在查看当前时区“今天”（含匹配今天窗口的通知跳转，排除异时区冻结通知窗与历史保留版本）且页面可见在线时运行统一只读观测 owner `useRecordingWatch`；
  - `jotmo-audio` 在录音上传/源件回执/封口/子任务完成/失败/编辑时间/删除/改归属/说话人更新等变更**事务提交且释放会话与额度锁之后**，按用户 800ms 首尾合并限流向 IM 下发 SSE `t=25`（`projection.invalidated.v1`, `projection: "recording_day_changed"`，含 `urgent` 绕过），并在 `/api/v1/audio/recordings/query` 返回 `realtime_invalidation: true` 能力声明；
  - SSE 在线时：空闲日仅 60s 低频安全兜底（30 条录音空闲 1 分钟请求数 1–2 次），收到 SSE 唤醒后 200ms 防抖单飞拉取变更；非音频文件页的跨零点兜底探针区分「已由当日 `recordings.watch` 解释的正常白天变更（仅 10s 合并尾检）」与「未解释的潜在跨零点唤醒（0ms 即刻探测）」，避免正常白日上传/转写期重复全量扫描 `delivery.page` / `import.history`；SSE 断连或旧服务端自动回退至空闲 10s / 处理中 3s 有界自适应轮询，切后台或离线零请求；
  - 状态与口径统一对齐 `#1756`（`business_status`/`progress_percent`、`provisional` 待识别说话人、`AC-RD-008` `duration_final` 仅完整物理时长展示，否则 `—`），空日自动退出并展示紧凑状态条（位于滚动容器外零跳动）、正文/直跳/搜索定位/多来源筛选/音频文件页全部原位无感刷新，保留播放、滚动锚点、选区与筛选；已确认删除或移日的录音无条件停止播放并释放媒体，未同步的筛选结果禁止导出不完整正文。

## 3. 接口契约与本仓源码锚点

- **新增 Host RPC（均按 `environment + userId + dayKey(timezone)` 强隔离）**：
  - `recordings.transcript.seek`：支持 `direction: 'around' | 'before' | 'after'` 与可选 `bypassCache: true`，优先本地 SQLite 游标/命中，其次后端 `around_at` + `prev_cursor`/`next_cursor`，再次时间切片降级。
  - `recordings.watch`：纯只读当天录音观测 RPC，合并 `/api/v1/audio/recordings/query`、`/api/v1/audio/recordings/batch-get` 与 `/api/v1/audio/get-session-deal-status`，支持分页游标、`pendingSessionRefs` 批量确认（含 `unavailableTaskKeys` 删除确认）及 `realtimeInvalidation` 能力透传。
  - `recordings.cache.read` / `recordings.cache.calendar` / `recordings.cache.surface-state`：只读/读写 SQLite 持久化缓存（LRU 上限：单账号 60 天 / 96 MiB，单日 16 MiB，24 个月日历，WAL + `0o700/0o600` 私有权限）。
- **单次/分页权威概览升级（对齐 `jotmo-audio` `e5acc9a` + MR #239）**：`recordings.day.overview` 支持 `retainedSnapshot: true` 与 `arkme-recording-retained-page-v1.` 游标，走 `/api/v1/audio/transcripts/current/overview`（2000 条/页、`next_cursor` 分页、`speaker_identity`、`speaker_edit`、`is_background`、`memory_owner_user_id`、`text_count`/`text_total_length`/`text_preview`）并行 `/api/v1/audio/recordings/transcript/metadata`（20 录音/批，无批接口时 2 路降级 `transcript(limit=1)`）与说话人资料，直接为每条可播片段签发真实 `itemRef` 并聚合真实存储/ASR 输入指标；同时在首页附加可选 `known_snapshot_id` + `known_overview_hash` 支持 304 式 `unchanged: true` 零载荷复用（仅限 `source === 'system'`，隔离 `doubao` 增强视图不覆盖 SQLite）；历史 `versionRef` 禁止走 `/current/overview`；404/405/501 老服务端自动降级 `/current/query` 扫描。
- **核心源码入口**：
  - `src/recording-watch.ts`
  - `src/recording-cache-store.ts`
  - `src/services/recording-service.ts`
  - `src/services/recording-transcript-versions.ts`
  - `src/client/recordings/recording-realtime-signal.ts`
  - `src/client/recordings/recording-foreground-lifecycle.ts`
  - `src/client/recordings/recording-cross-day-discovery.ts`
  - `src/client/recordings/recording-watch-state.ts`
  - `src/client/recordings/useRecordingWatch.ts`
  - `src/client/recordings/useRecordingDayWatchSync.ts`
  - `src/client/recordings/useRecordingSeekReconcile.ts`
  - `src/client/recordings/useRecordingLocatedReconcile.ts`
  - `src/client/recordings/useRecordingFilesWatchReconcile.ts`
  - `src/client/recordings/recording-day-cache.ts`
  - `src/client/recordings/useRecordingTranscriptSeek.ts`
  - `src/client/recordings/useRecordingTranscriptLookup.ts`
  - `src/client/recordings/useRecordingTranscriptContext.ts`
  - `src/client/recordings/useRecordingOriginFilter.ts`
  - `src/client/recordings/useRecordingPlayback.ts`
  - `src/client/recordings/ArkmeRecordingFiles.tsx`
  - `src/client/ArkmeRecordingSurface.tsx`

## 4. 实测与交叉评审已踩坑清单（Gotchas）

1. **重复点击回调 Bug**：原 `onSelectAtMillis` 同时调用了 `navigateTranscript(value)` 与 `void navigateTranscript(value, true)`，已修复为单次调用。
2. **渲染热点 `JSON.stringify`**：原 `transcriptMatches` 在每次播放 `timeupdate` 渲染时对全天转写文本执行 `JSON.stringify`，空搜索词时必须直接短路返回稳定空数组。
3. **时间切片降级 `viewRef` 污染**：降级路径若用局部时间片的 `page.views` 哈希当全天 `viewRef` 写回 SQLite，会误判 `viewRefChanged` 清空保留快照缓存并导致双向翻页误报 `changed`；降级切片必须返回空 `viewRef` 且不覆盖保留快照。
4. **单次概览元数据失效**：仅凭 `snapshot_id` 无法感知仅修改 `sound_source`/背景音分类的变化，必须双校验 `known_snapshot_id` + `known_overview_hash`。
5. **说话人锚点选择**：时间轴图例一致性与编辑必须优先选取同说话人下具备 `itemRef` 的已补全锚点片段，而非硬取 `speaker.items[0]`。
6. **L2 概览冷启 SWR 校验**：从 SQLite 水合的概览条目在 L1 中须标记 `verified: false`，保持瞬时展示不闪白的同时在后台补发 1 次带 `known_snapshot_id` + `known_overview_hash` 的校验；老宿主返回 `recording-ref-invalid` / `recording-source-invalid` 时须无缝回落旧分页扫描。
7. **跨页长句合并与统一 `itemId`**：SQLite 写入时必须按 `textStartOffset === existing.textEndOffset` 拼接跨页分片长句并保护已合并长句不被首页 SWR 截断，且仅当全部行 `text_complete = 1` 才置 `items_complete = 1`；所有当前转写路径（首页、直跳、单次概览、旧后端概览兜底）对 `playable` 片段统一使用 `SHA256(viewerUserId:sessionId:childId:wireSource:ordinal)` 作为 `itemId`，防止兜底写库产生重复行或覆盖已补全的 `itemRef`。
8. **时间切片降级边界与跨边界重复页**：旧后端无 `around_at` 时，静音扩窗仅在下一轮确会发起请求前推进边界，严禁越过实测 `consumedStart/consumedEnd` 漏跳中间时段；3 次缩窗均触发 `recording-location-range-too-dense` 时须抛出可重试错误而非返回假空页；前端 `loadEdge` 遇到仅包含跨切片边界重复句但 `hasMore && cursorAdvanced` 的页面时必须继续保持 `idle` 允许翻页，不可提前判 `done`。
9. **直跳窗口刷新失效与同快照元数据刷新**：`useRecordingTranscriptSeek` 作用域须绑定 `recordingRefreshRevision` / `fileRefreshRevision` / `dayRetryRevision` 并监听 `day.transcript.viewRef` 变更，确保导入/删文件或快照刷新后立即清空旧直跳窗口（同时避免中止 `applySpeakerUpdate` 主动触发的重定位）；SQLite 合并同 `viewRef` 片段时须分离“完整正文保留”与“元数据刷新”，让最新 canonical SWR 更新 `speakerLabel`/`speakerKey`/`isBackground`/`itemRef`，仅在未补全的可播兜底条目（`itemRef === '' && playable === true`）到达时保留已有 canonical 元数据。
10. **并发失败恢复与局部缓存重叠续页**：再次 `seek()` 失败的错误恢复必须基于已将中止边缘归一为 `idle` 的 `pendingState`，禁止展开旧 `previous` 导致边缘永久卡在 `loading`；非完整日 SQLite 局部连续区间续页必须先通过带 `range` 绑定的条目游标消费完区间内全部剩余条目，到达区间边界后再按 `startAtMillis - 1` / `firstStart + 1`（绝不可按 `endAtMillis`）切换时间切片游标，防止多设备/重叠录音下漏掉较早结束的重叠片段。
11. **权威概览自愈、并发防降级、部分指标与分区身份统一**：当 `metadataByRecordings` 瞬时失败或不完整时，SQLite 仅存离线展示用概览而显式清空 `rawSnapshotId`/`overviewHash`，且同 `viewRef` 下已有完整校验缓存时禁止较晚返回的降级请求覆盖，防止 `unchanged: true` 固化无 `itemRef` 缓存；概览子集录音聚合存储/ASR 指标时必须保持 `unknown_count >= 1`（`partial`/`unavailable`），避免覆盖 `recordings.day(part='metrics')` 的全天权威指标；跨日裁剪/不可播放片段与带 `partition_id` 的可播片段统一使用权威 `speaker.reference` 计算展示 `speakerKey`/`speakerColorIndex`（仅 `itemRef` 内 `speakerIdentity` 保留 `partition:<id>` 供推荐与编辑使用），防止时间轴把同一分区说话人拆成两个图例。
12. **老后端严格 JSON 解码返回业务码 1001（非 HTTP 400）**：`jotmo-audio` `decodeAudioOpenAPIOwnerRequest` 开启 `DisallowUnknownFields()`，遇到老版本不支持的新增字段（`around_at`/`before_count` 或 `known_snapshot_id`/`known_overview_hash`）时返回 HTTP 200 + `{ code: 1001, msg: "参数错误" }`（Host 转为 `ArkmePluginError('arkme-code-1001', ..., httpStatus: 502)`）。客户端降级判定必须包含 `error.code === 'arkme-code-1001'`：`overview()` 自动去掉 `known_*` 重试一次，`recordingTranscriptSeek()` 直接切时间切片直跳并设置 5 分钟负能力冷却避免重复撞墙。
13. **冷启 `surface-state` 竞态中止、卸载账号隔离与回环队头阻塞**：① `useRecordingCurrentLocalDay` 须按 `todayStamp` 原始数值稳定 `Date` 引用，且 `recordings.cache.surface-state` 水合 `useEffect` 严禁在异步请求未结算前抢先锁死 `hydratedSurfaceAccountRef`，否则 StrictMode 或挂载二次渲染触发 `controller.abort()` 会永久跳过跨重启日期恢复；② `ArkmeSidebar` 按账号 `key` 重挂载卸载旧实例时，防抖卸载补写必须校验 `arkmeAuthStore` 实时账号并在 Host `accessRecordingSurfaceState` 校验 `expectedAccountKey`，防止旧账号待写状态污染新账号缓存；③ `recordings.cache.read/calendar/surface-state` 与 `recordings.transcript.seek` 须在客户端标记 `fetchPriority: 'high'` 且先于 `coverage`/`metrics`/`summary-model-config` 发起，避免被 Chromium 127.0.0.1 HTTP/1.1 6 连接池队头阻塞；④ 直跳状态条（`已定位至 … 附近` + `回到当天开头`）须 `position: sticky; top: 0` 并配 `scrollMarginTop: 48`，防止 `scrollIntoView` 后将状态条滚出视口。
14. **SQLite 缓存并发防回退（三层代次基线 + 请求发起序）**：`RecordingCacheStore` 必须同时维护 O(1) 三层单调代次（`accountGenerations + dateGenerations + dayGenerations`，防止重启空 Map 或冷缓存下 `invalidateAccount`/`invalidateDay` 期间在飞的 `writeDayOverview` / 续页 `writeDayItemsWindow` 复活已删除脏数据）与统一请求发起序（`beginDayPartRead` / `requestSeq`，`writeDayPart` 与 `writeDayItemsWindow` 共用，严禁旁路放行 `requestSeq < committedSeq`，也严禁补充 seek 在提交时越过已发起的后序全天读），确保 `presentationRef` 变化（如临时说话人转正式）触发深页缓存失效且绝不回退。
15. **无感刷新与播放/筛选/导出边界**：① 直跳后台协调走独立 `seekWindow.reconcile`（不翻转 `loading`），仅当用户实际滚动导致锚点位移时才重跳，删除/移日录音一次收敛；② 完整单页来源筛选在跨端增长为多页时以 `lastDisplayedLocalFilterRef` 无缝承接（不闪骨架、不断播、按原边界完整还原再提交），但 `originFilterSynced === false` 或刷新报错时阻断完整转写导出；③ 播放控制器以 `RecordingPlaybackDetachedWindowPolicy`（双端边缘可续性 + `watch.removedTaskKeys` 映射）与 `activeSessionKeyRef` 无条件拦截已确认删除/移日的播放、暂停恢复、解析中请求及独立 `playClip`（“播放原音”）和转写 503 残留旧行。

## 5. 跨端验收检查项

- [ ] 切换有大量录音的日期：首屏秒出，横向时间轴不等待全量分页即展示并可点。
- [ ] 点击傍晚（如 18:00）时间轴片段：仅发 1 次 seek（已缓存为 0 网络请求），直接展示 18:00 附近转写，上下滚动无缝衔接，可一键“回到当天开头”。
- [ ] 重启客户端/切走再切回录音板块：保留上次日期与日历时长，无闪白，瞬时呈现本地缓存内容同时后台静默校验更新。
- [ ] 切换账号或时区：缓存与停留日期完全隔离，不串数据、不泄露原始 ID。
- [ ] 停留在今天（含空日、转写直跳/定位/多源筛选、音频文件页或今日通知跳转）：手机/充电盒/吊坠跨端上传后自动退出空日并展示同步/处理进度，完成后原位呈现正文、时长与正式说话人，不打断播放与阅读位置；跨端删除或移日后及时停播并移除。
