# 桌面端表情包 P1 体验闭环（简化发现市场 + 异步制作实时进度卡）v4

> 最新编辑时间：2026-11-26 22:47 (UTC-08:00)

## 1. 产品拍板与明确禁止/已下线项（DO NOTs）

- **发现市场极简平铺（砍掉全部筛选栏）**：彻底移除「发现市场」Tab 的搜索框、静态/动态模式切换、热门/最新排序按钮与风格标签栏（`STICKER_MARKET_STYLE_TAGS`）；**禁止**在他端保留或恢复旧版多维筛选工具条。
- **严禁裸露工坊任务原始链接**：消息正文中的 `[label](arkme://sticker-workshop/job/<job_uid>[?count=N])` 与裸链 `arkme://sticker-workshop/job/<job_uid>[?count=N]` 必须在 Markdown 渲染前彻底剥离，不得在气泡内展示原始 URL 或可点击外链。
- **严禁同消息重复渲染成品卡，且严禁吞掉编辑新版本或被旧任务回退**：若同一条 Arko 消息同时包含 `arkme://sticker-workshop/job/<job_uid>` 与显式 `arkme-sticker-pack://open/<pack_id>[?v=...]`，任务落盘就绪后必须按 SemVer 单调比较（含 `-draft.N` 预发布号），仅在产出版本更新时升级显式成品卡，再折叠任务卡，确保只展示 1 张卡且始终指向最新版本。

## 2. 关键交互口径与视觉边界

- **发现市场 (`discover`)**：固定以 `{ sort: 'latest', limit: 20, cursor }` 请求并按最新公开上架时间倒序平铺全部公开表情包，保留底部「加载更多」分页。
- **我的创作 (`mine`)**：
  - 每次切换到「我的创作」Tab 时（若未在加载中）自动重置并重载第 1 页；
  - 监听工坊任务完成事件（`arkmeStickerPackStore.notifyWorkshopJobCompleted` 与 `window` 事件 `arkme:sticker-workshop-job-completed`），已打开的市场弹窗即时刷新「我的创作」与「已添加」；
  - 私有套包卡片徽标明确展示 `私有 · 可上架市场`，引导用户点击进详情审阅并上架。
- **工坊异步进度卡 (`ArkmeStickerWorkshopJobCard` / `ArkmeMessageStickerCards`)**：
  - 挂载且 `document.visibilityState !== 'hidden'` 时每 3 秒轮询一次（上限 120 次 / 连续瞬态错误上限 4 次 / `ArkmeClientError.body.retryable === false` 首错即停），提供手动「重试」按钮；页面隐藏时暂停轮询，切回前台立即补拉。
  - **制作中 / 写入中态**：展示 `✨ 正在制作 · <packName>`、进度条（`已完成 X/N 张` 或 `生成完成，正在写入「我的创作」…`）与 4 列已生成贴纸静态缩略图网格（不自动播放动图）。当 `status ∈ {ready, partial_ready, succeeded}` 且 `publish_status ∈ {pending, publishing}`（即便后端同时返回 `has_pending_regenerations: true`）且非草稿时，进入「写入中」态。
  - **落盘就绪态**（`status ∈ {ready, partial_ready, succeeded}` 且 `publish_status === 'succeeded'` 且 `!has_pending_regenerations` 且有 `pack_id`）：停止轮询，触发订阅与作者创作刷新，原地无缝切换为 `ArkmeStickerPackLaunchCard`（或将同消息显式卡按 SemVer 单调升级至最新 `published_version` 后消隐）。
  - **不可发布部分失败态**（`partial_ready` 且未处于写入/已写入/草稿/重绘态，且 `base_items/base_item_count + ready_count < 4`）：立即停止轮询，展示 `部分失败` 卡片与原因提示（至少需要 4 张才能成套写入），保留已成功缩略图与手动「刷新状态」按钮。
  - **失败 / 取消态**：展示错误/已取消卡片并停止轮询。
  - **多任务折叠**：单消息默认先挂载 4 张进度卡（限制并发轮询），超出 4 个任务时展示「展开其余 N 个制作任务」按钮；抽取上限与剥离上限严格一致（`STICKER_WORKSHOP_JOB_MAX_UNIQUE_REFS = 50`）。
  - **纯标记消息**：剥离工坊标记后若正文为空，隐藏空气泡仅渲染进度卡，且 `ArkoLocalMarks.project` 不生成空标记引用。

## 3. 后端接口契约与本仓源码锚点

- **接口路径**：`POST /api/v1/sticker-workshop/jobs/query`（**intelligent 上游**，走 `authenticatedIntelligentPost`，禁用缓存 `bypassCache: true, cacheMs: 0`，校验 `status` 非空，切号返回 409；**注意不要误走到 extensionPublishBaseUrl**）。
- **Host Operation**：`sticker-workshop.jobs.query`（兼容 `job_uid` / `jobId` / `input.job_uid`）。
- **核心源码**：
  - `src/sticker-pack-contract.ts`、`src/markdown.ts`、`src/services/arko-local-marks.ts`
  - `src/services/sticker-pack-service.ts`、`src/host-api.ts`、`src/arkme-service.ts`、`src/types.ts`、`src/sdk/index.ts`
  - `src/client/sticker-pack-store.ts`、`src/client/ArkmeStickerMarketModal.tsx`、`src/client/ArkmeStickerWorkshopJobCard.tsx`
  - `src/client/ArkmeMarkdownBody.tsx`、`src/client/ArkmeArkoSurface.tsx`、`src/client/ArkmeArkoThreadPane.tsx`

## 4. 实测与交叉评审已踩坑清单（Gotchas）

1. **上游域名区分**：`sticker-packs/*` 走 `extensionPublishBaseUrl`，而 `sticker-workshop/jobs/query` 走 `intelligentBaseUrl`（与 `model-hub/media/jobs/query` 同鉴权与切号校验模式）。
2. **引用/划线原文投影同步（Codex R1-F1）**：`arkmeMarkdownPlainText`（`src/markdown.ts`）须同步剥离工坊标记并保持 `quoteSourceContent` 哈希原始 `item.text`，确保选区引用与 `ArkoLocalMarks` 校验一致。
3. **不可发布 `partial_ready` 终态防误判（Codex R1-F2）**：发布最低门槛为 `base + ready >= 4`；新建套包 `< 4` 张时停止轮询并提示部分失败，禁止误报「正在写入」。
4. **抽取上限与剥离上限严格一致（Codex R1-F3）**：首屏挂载 4 张卡 + 展开其余任务，且只剥离上限内的唯一 `jobId`。
5. **同包多任务单调 SemVer 升级去重（Codex R2-F1 / R3-F1）**：通过 `ArkmeMessageStickerCards` + `pickNewerStickerPackVersion` 按 SemVer 单调比较显式版本、当前覆盖版本与新任务产出版本，既防止旧显式链接吞掉新版草稿，也防止同包旧任务乱序晚到把成品卡回退到旧版本。
6. **后端 `pending` + `has_pending_regenerations=true` 组合（Codex R2-F2）**：后端在 `publish_status="pending"` 等待发布时也会返回 `has_pending_regenerations=true`；「写入中」态须优先依据明确 `publish_status ∈ {pending, publishing}` 判定，仅在最终切换成品卡时严格要求 `!has_pending_regenerations`。
7. **SDK 不可重试错误契约（Codex R3-F2）**：`callArkme` 抛出 `ArkmeClientError` 时重试标记位于 `error.body.retryable` 而非顶层 `error.retryable`，轮询错误处理须检查 `error.body.retryable === false` 以首错即停。
8. **防刷新风暴 & 架构测试清单**：`notifyWorkshopJobCompleted` 去重并附 `fromStore: true`；`ArkmeService` 新方法须同步 `tests/service-architecture.test.ts`。

## 5. 跨端验收检查项

- [ ] 「发现市场」无筛选栏、固定 `sort='latest', limit=20` 平铺分页；「我的创作」切 Tab 自动刷新、私有卡标 `私有 · 可上架市场`、任务完成即时刷新。
- [ ] Arko 主对话与分支线程无裸露工坊链接且选区引用/划线正常；3s 可见性感知轮询（首错不可重试即停）、4 列静态缩略图、`pending` 写入中态、落盘无缝切换成品卡、同包多任务单调版本升级去重、失败/取消/不可发布部分失败（<4张）正确停轮询、>4 任务可展开。
