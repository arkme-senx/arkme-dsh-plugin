# 桌面端日历全数据日总结与时间轴 V2 v1

> 最新编辑时间：2026-12-08 00:31 (UTC+08:00)

## 1. 产品拍板与明确禁止项（DO NOTs）
- **保留 5 源老后端兼容**：`capabilities` 仍兼容旧 5 源 `source_kinds`，仅当后端声明 `activity_source_v1 === true` 且提供 `extended_source_kinds` 时自动开放第 6 源「操作足迹（`activity`）」。
- **时间轴默认「我的主线」**：当时间轴包含 `selfActive === false` 旁观/背景卡时，默认仅展示「我的主线」，顶部提供一键切「全部动态」；禁止默认把大量群聊播报/环境外放平铺淹没主线。
- **严禁忽略 `details` / `parallelActions`**：V2 时间轴必须渲染来源徽标、`同步并行动作` 区块，以及 `details` 中的场景、角色、情绪、待办与可折叠代表性原话。
- **保留隐私撤销清屏红线**：打开证据遇权限拒绝时仍即时清空当前两视图，绝不滞留已撤销隐私内容。

## 2. 消费面一致性矩阵（UI / Tools / SDK / Host）
- **Host Owner**：`src/services/calendar-day-review-service.ts` 统一负责能力协商、`availableSourceKinds` 注入、`'activity'` 证据打开（走 `/evidence` 通用原文抽屉）与账号隔离。
- **Tools**：`src/tools/business/calendar/day-review.ts` 的 `arkme_day_review_generate` 参数枚举同步支持 `'activity'`。
- **SDK**：`src/sdk/index.ts` 直接导出 `DayReviewSource`、`DayReviewEvent`、`DayReviewPoint`、`DayReviewResult`、`DayReviewState` 的 V2 扩展字段，外部消费者零破坏升级。
- **UI**：`src/client/ArkmeCalendarDayReview.tsx` + `calendar-day-review.css` + `locales/en.ts`。

## 3. 核心源码锚点
- `src/calendar-day-review.ts`
- `src/services/calendar-day-review-service.ts`
- `src/tools/business/calendar/day-review.ts`
- `src/client/ArkmeCalendarDayReview.tsx`
- `src/client/calendar-day-review.css`

## 4. 跨端验收检查项
- [ ] 对接旧 5 源后端仅显示 5 项复选框，不抛契约不兼容错误；对接 V2 后端自动出现「操作足迹」。
- [ ] 日总结按 `sectionTitle` 分 6 段清晰展示，时间轴默认「我的主线」并可一键切「全部动态」。
- [ ] 卡片内正确渲染来源徽标、`同步并行动作`、场景/角色/情绪/待办与可折叠原话。
