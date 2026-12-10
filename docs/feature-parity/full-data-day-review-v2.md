# 桌面端日历全数据日总结与时间轴 V2 v2

> 最新编辑时间：2026-12-08 14:55 (UTC+08:00)

## 1. 产品拍板与明确禁止项（DO NOTs）
- **保留 5 源老后端兼容**：`capabilities` 仍兼容旧 5 源 `source_kinds`，仅当后端声明 `activity_source_v1 === true` 且提供 `extended_source_kinds` 时自动开放第 6 源「操作足迹（`activity`）」。
- **时间轴默认「我的主线」**：当时间轴包含 `selfActive === false` 旁观/背景卡时，默认仅展示「我的主线」，顶部提供一键切「全部动态」；禁止默认把大量群聊播报/环境外放平铺淹没主线。
- **严禁忽略 `details` / `parallelActions`**：V2 时间轴必须渲染来源徽标、`同步并行动作` 区块，以及 `details` 中的场景、角色、情绪、待办与可折叠代表性原话。
- **保留隐私撤销清屏红线**：打开证据遇权限拒绝时仍即时清空当前两视图，绝不滞留已撤销隐私内容。
- **一键默认生成 + 设置折叠**：主路径直接单点「生成当天回顾 / 更新回顾」使用默认全源与默认模型生成，不再每次强制弹出模型选择器；数据源勾选、切换模型、自定义提示词与沿用快照折叠收纳在 `生成设置` 面板内。
- **月历徽标与消费闭环**：接入只读 `calendar.day-review.month-status`（老后端缺 `month_status_v1` 时静默降级）在月历格展示 `✦` / `◌`；提供宽屏双栏 `全景` 视图、`昨日回顾 ✦` 与 `←/→` 快捷翻日、`问 Arko`（整天或单条事件）、`复制 Markdown` 与待办 `+ 转安排`。

## 2. 消费面一致性矩阵（UI / Tools / SDK / Host）
- **Host Owner**：`src/services/calendar-day-review-service.ts` 统一负责能力协商、`monthStatus` 月度状态索引（老后端降级）、`availableSourceKinds` 注入、`'activity'` 证据打开与账号隔离。
- **Tools**：`src/tools/business/calendar/day-review.ts` 的 `arkme_day_review_read` 支持 `action: 'month_status'`，`arkme_day_review_generate` 支持 `'activity'`。
- **SDK**：`src/sdk/index.ts` 导出 `DayReviewMonthQuery` / `DayReviewMonthDayStatus` / `DayReviewMonthStatus` 并暴露 `dayReviewMonthStatus()`；导出 `DayReviewSource` / `DayReviewEvent` / `DayReviewPoint` / `DayReviewResult` / `DayReviewState` 的 V2 扩展字段。
- **UI**：`src/client/ArkmePersonalDayCalendar.tsx`、`src/client/ArkmeCalendarSurface.tsx`、`src/client/ArkmeCalendarDayReview.tsx`、`src/client/ArkmeArrangementCreate.tsx`、`src/client/calendar-day-review.css`。

## 3. 核心源码锚点
- `src/calendar-day-review.ts`
- `src/services/calendar-day-review-service.ts`
- `src/tools/business/calendar/day-review.ts`
- `src/sdk/index.ts`
- `src/client/ArkmePersonalDayCalendar.tsx`
- `src/client/ArkmeCalendarSurface.tsx`
- `src/client/ArkmeCalendarDayReview.tsx`
- `src/client/calendar-day-review.css`

## 4. 跨端验收检查项
- [ ] 对接旧后端（无 `month_status_v1` / 无 `activity_source_v1`）平滑降级不报错；对接新后端月历格显示 `✦` 且点击生成后实时刷新。
- [ ] 主路径点击「生成当天回顾 / 更新回顾」一键直发默认模型；点开「生成设置」可切换源/模型/提示词。
- [ ] 宽屏「全景」视图左右同屏展示日总结与时间轴；「问 Arko」「复制 Markdown」与待办「+ 转安排」闭环可用。
- [ ] 卡片内正确渲染来源徽标、`同步并行动作`、场景/角色/情绪/待办与可折叠原话。
