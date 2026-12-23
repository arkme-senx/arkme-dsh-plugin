# 官方「即我统计」小程序 v2.0 跨端替代原生个人统计模块契约 v1

> 最新编辑时间：2026-12-23 22:36 (UTC+08:00)

本契约定义官方「即我统计」小程序（PROD/TEST 权威 ID：`mp-9988b4abbde24a98abe4bf97c6403b73`，发布方：`team_id=2`「即我」，`trust_tier="official"`）全面替代桌面端原有个人统计面板与移动端输入框下方原生统计板块的统一产品口径、桌面宿主 Bridge 补齐、免弹窗授权与避坑清单。

## 1. 产品拍板与明确禁止 / 已下线项（DO NOTs）

1. **桌面端下线旧原生个人统计 UI（禁止重新引入）**：
   - 已移除 `src/client/statistics/{StatisticsSurface.tsx,SelfConversationStatistics.tsx,StatisticsKeywords.tsx,use-statistics.ts,statistics.css}` 及 `ui.mode === 'statistics'` 侧栏挂载。
   - **必须保留（严禁破坏公开 Tool / SDK 契约）**：
     - `arkmeUi.showStatistics(month?: string)` 作为薄启动器转发至 `mp-9988b4abbde24a98abe4bf97c6403b73`（无参传 `{ scope: 'all' }`，传 `YYYY-MM` 传 `{ scope: 'month', month, year, month_num }`）；
     - `PersonalKeywordService`、`StatisticsService`、`src/statistics-contract.ts`、`src/analytics-contract.ts`、`arkme_analytics_read` Tool 与 `src/sdk/index.ts` 的 `personalKeywords` / `personalKeywordRecords` 导出；
     - 无关统计组件：`ConversationAnalysis.tsx`（私聊/群聊会话分析）、`RecordingSpeechStatistics`、`ArkmePointsHistoryDialog`、`ArkmeComposerInputStats`。
2. **全端 100% 免费开放（禁止加 VIP 锁）**。
3. **首开免弹窗授权 + 通用 ConsentSheet `default_range: "all"` 修复**：
   - `ArkmeDesktopMiniAppRuntime.openPreview` 对已通过 Ed25519 验签的官方 `mp-9988b4abbde24a98abe4bf97c6403b73` 自动按 `manifest` 确认 `record:read(all)` + `activity:write(all)` 并调用 `/api/v1/miniapps/grants/upsert` 同步；
   - `ArkmeMiniAppPlayerModal` 权限选择兜底遵循 `perm.default_range === 'all'`，不再硬编码退化为 `created_by_app`。

## 2. 关键交互口径与视觉边界

1. **独立 `1380×900` 宽屏单例窗口与 `0ms` 月份热跳**：
   - `buildMiniAppWindowKey` 对官方统计小程序按账号去重（`cloud:<account>:mp-9988b4abbde24a98abe4bf97c6403b73`），忽略 `launchParams` 差异防止多开重复窗口；
   - 窗口已打开时再次触发 `showStatistics('YYYY-MM')`，聚焦既有窗口并通过 `BroadcastChannel('arkme.miniapp.host-events.v1')` 向 iframe 推送 `launch.params` 事件原位切月。
2. **四个桌面个人统计入口全覆盖**：
   - 左栏「探索 → 统计与分析」；
   - 「发给自己」及个人主题会话顶栏统计图标（`ChartBar` `发给自己统计`）；
   - 个人日历弹窗「本月统计」（自动收起日历弹窗并按该月打开统计窗口）；
   - 统一市集 / 快捷入口打开「即我统计」。
3. **快记原文抽屉（零窗口遮挡）**：
   - 小程序调用 `mp.ui.openEvidence({ kind: 'record', uid })` 时，`ArkmeMiniAppPlayerModal` 直接通过 `record.app.detail` 在当前播放器窗口右侧拉起原生 `ArkmeTimelineDetailDrawer`（支持 Esc 关闭与原文切换），避免 `1380×900` 独立子窗口遮挡主窗口详情。

## 3. 后端接口契约与本仓源码锚点

- **桌面端新增补齐的小程序运行时 Bridge（`src/miniapps/desktop-runtime.ts` + `sdk-runtime.ts` + `validator.ts`）**：
  - `mp.data.stats.{summary,activeTime,longRecords,keywords,keywordRecords}` → `queryRecordStats{Summary,ActiveTime,LongRecords,Keywords,KeywordRecords}`（强制校验 `record:read` 且 `range === 'all'`）；
  - `mp.data.calendar.buckets` → `queryRecordCalendarBuckets`（校验 `record:read` 且 `range === 'all' || range === 'topics'`）；
  - `mp.ui.openEvidence`（`kind === 'record'`）与 `mp.ui.openMiniApp`（跨窗/主窗转发）；
  - `mp.ui.getTheme` 实时响应宿主 `document.body[data-ds-dark-theme]` 深浅色切换。
- **本仓核心源码锚点**：
  - `src/client/statistics-miniapp-config.ts`
  - `src/miniapps/desktop-runtime.ts`、`src/miniapps/validator.ts`、`src/miniapps/sdk-runtime.ts`
  - `src/client/ArkmeMiniAppPlayerModal.tsx`、`src/client/miniapp-window.ts`
  - `src/client/ui-controller.ts`、`src/client/ArkmeSidebar.tsx`

## 4. 实测与评审已踩坑清单（Gotchas）

1. **`buildMiniAppWindowKey` 参数分裂多窗坑**：默认云小程序窗口键包含 `launchParams`，若不对统计单例小程序做白名单归一，从「全部」与「日历本月统计」先后进入会弹出两个窗口。
2. **DSH 深浅色切换失步坑**：DSH 通过 `document.body` 的 `data-ds-dark-theme` 属性表达暗黑模式，播放器必须用 `MutationObserver` 监听并在 `onLoad` 及变更时推送 `set_theme`，且 iframe 本地 `mp.ui.getTheme` 须读取 `currentThemeMode`。
3. **`ui-controller.ts` 循环依赖红线**：`ui-controller.ts` 不可反向导入 `auth-store.ts`，`resolveStatisticsMiniAppExtensionId()` 须支持无参默认解析。

## 5. 跨端验收检查项

- [ ] 桌面端 4 个统计入口均免授权弹窗直接打开/聚焦同一 `1380×900` 宽屏窗口，日历「本月统计」实时切至目标月份；
- [ ] DSH 浅色/暗黑模式切换时，「即我统计」背景、卡片、图表与抽屉即时无白边切换；
- [ ] 点击高频关键词、热力图日期、最长快记及单条快记原文抽屉全链路正常；
- [ ] `sdk.personalKeywords`、`sdk.personalKeywordRecords` 与 `arkme_analytics_read` 单测与契约保持 100% 兼容。
