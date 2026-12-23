# 「即我日历 v2.0」公开小程序全平台原语与跨端替换契约 v1

> 最新编辑时间：2026-12-23 21:08 (UTC+08:00)

## 1. 产品拍板与禁止项（DO NOTs）

- **公开普通小程序零特权**：官方「即我日历」（PROD `mp-725b9b53e9084440afa721fb5081139e`）以 `visibility: "public"`、`can_customize: true` 形态发布，不得引入任何仅限官方免授权特权；全部数据走公开 MiniApp 权限体系。
- **严禁前端拼接数据调模型生成日回顾**：全天日回顾（日总结 + 时间轴）必须 100% 通过 `mp.data.dayReview.*` 委托服务端 `jotmo-intelligent` 既有 V2 流水线（固定 `schema_version=1, scope="calendar_day"`），禁止在前端拼接原始数据调 `mp.ai.complete`。
- **严禁违反 B-TOPIC-01 与隐私隔离**：
  - `mp.data.calendar.{heat,dayRecords,firstRecord}` 与 `mp.data.location.query` 均须 fail-closed 过滤私密快记与私密祖先主题，不得泄露任何私密条目；
  - `day_review:read` / `day_review:write` 仅支持 `range="all"`，**严禁**与 `room:*` 或任何 `conversation:*`（含 `conversation:mount` 与 `conversation:state`）共存；
  - iOS 端保留宿主入口级 `PrivacyLockRoute.calendar` Face ID / 生物识别锁。
- **严禁在离线沙箱内直连外网地图瓦片**：日历内位置入口在小程序内展示当日地点聚合摘要与时间线，点击「查看地图」通过 `mp.ui.openEvidence({ kind: "location_day", uid: "YYYY-MM-DD", sub_anchor: { timezone } })` 呼起原生地图（iOS `NativeRecordSearchLocationPage` 日期过滤模式 / 桌面端独立地图窗口 `openBrowseWindow('location', ...)`），保持 `allowed_external_urls: []`。
- **明确替换边界**：全局个人日历入口（iOS 首页快捷栏/3D Touch/统计/录音库日回顾/快记日期；桌面端主导航栏/工作区/统计）统一路由至「即我日历」小程序并下线旧全局原生日历页；保留搜索日期筛选器、录音工作台日期、私密主题行内跳转、桌面端底层共享地图组件 `ArkmeLocationQuickView` 与对话行内日历。

## 2. 14 项新增平台原语与权限映射

| 权限 Scope | 允许 Range | JS 桥方法 | 后端 OperationID | 下游委托路由 |
| :--- | :---: | :--- | :--- | :--- |
| `record:read` | `all` | `mp.data.calendar.heat` | `queryRecordCalendarHeat` | `/api/internal/v1/delegate/record/calendar/heat` |
| `record:read` | `all` / `topics` | `mp.data.calendar.dayRecords` | `queryRecordCalendarDayRecords` | `/api/internal/v1/delegate/record/calendar/day-records` |
| `record:read` | `all` | `mp.data.calendar.firstRecord` | `queryRecordCalendarFirstRecord` | `/api/internal/v1/delegate/record/calendar/first-record` |
| `record:read` | `all` / `topics` | `mp.data.location.query` | `queryRecordLocations` | `/api/internal/v1/delegate/record/location/query` |
| `day_review:read` | `all` | `mp.data.dayReview.capabilities` | `getDayReviewCapabilities` | `/api/internal/v1/delegate/day-review/capabilities` |
| `day_review:read` | `all` | `mp.data.dayReview.monthStatus` | `getDayReviewMonthStatus` | `/api/internal/v1/delegate/day-review/month-status` |
| `day_review:read` | `all` | `mp.data.dayReview.state` | `getDayReviewState` | `/api/internal/v1/delegate/day-review/state` |
| `day_review:read` | `all` | `mp.data.dayReview.result` | `getDayReviewResult` | `/api/internal/v1/delegate/day-review/result` |
| `day_review:read` | `all` | `mp.data.dayReview.models` | `getDayReviewModels` | `/api/internal/v1/delegate/day-review/models` |
| `day_review:read` | `all` | `mp.data.dayReview.prompts` | `getDayReviewPrompts` | `/api/internal/v1/delegate/day-review/prompts` |
| `day_review:read` | `all` | `mp.data.dayReview.source` | `getDayReviewSource` | `/api/internal/v1/delegate/day-review/source` |
| `day_review:read` | `all` | `mp.data.dayReview.evidence` | `getDayReviewEvidence` | `/api/internal/v1/delegate/day-review/evidence` |
| `day_review:write` | `all` | `mp.data.dayReview.create` | `createDayReview` | `/api/internal/v1/delegate/day-review/create` |
| `day_review:write` | `all` | `mp.data.dayReview.resume` | `resumeDayReview` | `/api/internal/v1/delegate/day-review/resume` |

## 3. 交互口径与跨端布局边界

- **移动端（`<640px`）**：顶部 `[ 日 | 月 | 年 ]` 切换，默认进入 **「日」模式 → `全部活动` Tab**（免多点一次），含横向 7 日条 + 日统计与 `📍 当天位置 · 地图›` + `日回顾 ✦` 快捷条；支持 `launchParams` 覆盖（`date`、`view=day|month|year`、`tab=activity|review|topics|arrangements`）。
- **桌面端（`>=1024px`, `display.layout = "responsive"`）**：左栏固定 `360px`（年月选择、今日/昨日回顾、4色点+热力+回顾星标月网格、主题筛选、当日/未来安排）+ 右栏工作台（日头、`📍 当天位置`、`✨ 问 Arko`、5 合 1 记忆态 Tab：`全景`双栏 / `日总结` / `时间轴` / `当日活动` / `主题`；未来日期自动切安排流）；同账号日历复用单实例独立窗口（`singleInstance: true`）。

## 4. 实测与评审避坑清单（Gotchas）

1. **分页必须走完整游标**：`mp.data.calendar.dayRecords` 与 `mp.data.record.query` 不得写死 `limit: 50` 单页截断（如真实账号单日 85+ 条快记）。
2. **位置日期过滤闭环**：`jotmo-record` 公共 `/api/v1/records/location/*` 与内部委托接口统一支持 `start_date`/`end_date`/`timezone`（与 `start_at`/`end_at` 互斥），且内部接口在 `OpenAPIRecordQuery == nil` 时 fail-closed。
3. **静态权限正则**：需允许属性访问运算符两侧换行与空白，并基于 `stripJSComments` 扫描，防止注释误报与多行调用漏检。
4. **更新公开小程序版本**：对已有 PROD `mp-*` 发版须先以 `channel: "draft"` 完成上传，再调 `visibility/publish` 推至公开生效。

## 5. 验收检查项

- [ ] 移动端冷启动直达「日」视图，`日 / 月 / 年` 切换顺畅，单日 85+ 条快记完整分页。
- [ ] 全数据日回顾 V2 支持一键生成、5s 轮询、续跑、版本切换、模型/6数据源设置、原文跳转与内置原文降级。
- [ ] 「全部活动」合并快记/聊天/通话/录音，支持 24h 录音覆盖条、15 分钟聚合/原始时间线切换与来源筛选。
- [ ] 「当天位置」双端可用，点击跳转原生/桌面独立地图并带当日筛选。
- [ ] 桌面端 `1380×900` 双栏自适应与「全景」双栏正常，单实例跨日期跳转不重复弹窗。
