# Arko 通用任务表单挂载与「我的表单」参与历史契约 v1

> 最新编辑时间：2026-12-10 07:20 (UTC-08:00)

跨端适用：`jotmo-intelligent`、`jotmo-frontend-web`、`arkme-dsh-plugin`、`jotmo-frontend-ios`

## 1. DO NOTs（严禁破坏的红线）
1. **严禁污染普通主对话**：挂载任务/需求表单期间绝不将表单规范注入普通 Arko 主聊 Prompt，也绝不向 `/api/v1/tasks/sessions/message` 发送 `companion_screen_context`、`client_capabilities` 或主聊 `session_id`。
2. **严禁接受任意外部 URL**：所有端链接解析仅允许严格白名单官方域名（`app.jotmo.cc`、`jotmo-app.senguo.me`、`jiwo.cc`、`www.jiwo.cc`、`app.jiwo.cc`、`web.jiwo.cc`、`jotmo-web.senguo.me`、`arkme.cc`）的 `/f/<code>`、`/app/jump?type=openTaskForm&code=<code>`（及 `/jotmo/jump`）或 `jotmo://action?type=openTaskForm&code=<code>`，分享码严格 `[A-Za-z0-9_-]{6,32}`。
3. **严禁泄露表单私密策略与越权读取**：`my-list` / `my-submission` 严禁暴露 `OwnerBriefRaw` / `LLMCriteria` / `SemanticCriteria`；严格校验 `inst.UserID == userID` 与 `sub.UserID == userID`；严格排除 `ONBOARDING`（`arkme_onboarding_v1`）与 `GROUP_JOIN`（`tdef_group_join_*`）。
4. **严禁账号切换残留**：登出或切换账号必须立即递增 `mountEpoch`、中断在途 SSE、卸载挂载态并清空本地恢复缓存（冷启动首次从未登录过渡到已登录除外，由恢复逻辑校验 `accountKey` 一致性）。

## 2. 核心交互与状态机
- **链接识别与启动预览卡（决策 1A）**：用户在 Web/桌面/小程序/iOS Arko 输入框粘贴或发送白名单链接后，先弹出启动预览卡调用 `POST /api/public/v1/tasks/:code/meta` 展示表单标题、团队规范/对话表单标识、收集字段数；含附带自然语言时提供「仅按普通消息发送」；多链接可切换选择，iOS 确认加载时仅移除所选链接、保留其余文本与未选链接。
- **显式挂载态与退出恢复（决策 2A）**：加载后浮窗切换为独立 TaskSession 对话视图，顶栏与输入框上方显示常驻状态条（标题、必填进度、隐私隔离、CONSENT 快捷授权、核对提交、「退出并保存」）。点击「退出并保存」先递增 `mountEpoch` 丢弃迟到帧，调用 `POST /api/v1/tasks/sessions/defer`（版本冲突自动刷新重试一次），立即恢复普通 Arko 对话。
- **小程序宿主原位挂载（决策 3A）**：桌面端小程序调用 `mp.ui.openTaskForm({ code })` 时，若浮窗已鉴权、有资格、未被高危弹窗抑制且 `code` 符合 6..32 位，原位挂载进 `<ArkmeFloatingArkoCompanion surface="miniapp">`；否则自动降级到受信任外部浏览器 `openUrl`。
- **iOS Arko `...` -> 「我的表单」（决策 4A）**：位于 `伴随记录` 下方，展示未提交草稿徽标；支持 `全部 / 待提交 / 已提交` 游标分页与刷新；点击草稿按精确 `instance_uid` 恢复，长按可「放弃草稿重新开始（`force_restart: true`）」或复制链接；点击已提交查看本人确认凭证与字段明细（即使已退出团队仍可读历史凭证，但 `can_resubmit=false`）。

## 3. 后端接口契约（`jotmo-intelligent`）
- `POST /api/v1/tasks/sessions/my-list`：入参 `{ tab?: "all"|"drafts"|"submitted", before_created_at?, before_instance_uid?, limit? }`（允许空 body）；返回 `{ items[], counts: { total, draft_count, submitted_count }, has_more, next_cursor? }`。稳定游标 `(created_at DESC, instance_uid DESC)`；仅含 `GENERIC` 场景；实时校验 `team_members_only`（含 `ContextMount.TeamID` 回退）输出 `can_resume` / `can_resubmit` / `blocked_reason`。
- `POST /api/v1/tasks/sessions/my-submission`：入参 `{ instance_uid?, submission_uid? }`；返回本人确认凭证 `MyTaskSubmissionDetailResponse`（含 `fields[]`、`summary_card`、`can_resubmit`）。
- `POST /api/v1/tasks/sessions/defer`：放宽所有 `Scene == GENERIC` 存量表单允许退出暂存（`GROUP_JOIN` 仍严格受 `AllowDefer` 约束）；`BuildRespondentDefinitionView` 与 `BuildTaskSpecContextSnapshot` 三方口径统一。
- `POST / GET /api/public/v1/tasks/:code/meta`：增补 `owner_type`、`context_mounted`、`share_url`。

## 4. 关键源码锚点
- 后端：`gin/compound/task_participation.go`、`gin/api/task_session.go`、`internal/taskprotocol/{models,repository,engine}.go`、`gin/compound/{task_definition,task_session}.go`
- Web：`packages/arko-companion/src/{task-link,task-session,ArkoTaskMountViews,ArkoCompanionWidget}.tsx`、`apps/jotmo-web-pages/src/app/team/ai-activity/components/{TeamIntakePanel,IntakeSetupView}.tsx`
- 桌面/小程序：`src/client/{arko-task-link,ArkmeFloatingArkoCompanion,ArkmeMiniAppPlayerModal}.tsx`、`src/services/arko-service.ts`、`src/miniapps/desktop-runtime.ts`、`src/host-api.ts`
- iOS：`Sources/JotmoCore/{TaskFormProposalModels,TaskSessionService}.swift`、`App/{NativeTaskFormLinkRoutes,NativeAgentDirectPage,NativeConversationalTaskView}.swift`

## 5. 已踩坑清单与跨端验收项
- **存量表单 `AllowDefer=false` 坑**：历史团队/个人 `GENERIC` 表单库中 `allow_defer=false`，已在引擎与视图/快照层统一放宽，无需洗库。
- **中文 URL 紧邻坑**：链接提取必须使用 ASCII URL 字符集，避免「`https://jiwo.cc/f/Code123帮我填`」吞入中文导致解析失败。
- **Web 冷启动刷新恢复坑**：首次从 `""` 鉴权为已登录用户不得清掉 `sessionStorage` 挂载键，仅在真实切换账号或登出时清空。
- **iOS 双 Sheet 串行坑**：从「我的表单」Sheet 点击恢复草稿必须通过 `.sheet(..., onDismiss:)` 串行关闭后再触发根路由展示。
- **跨端 E2E 必验**：① 粘贴 `/f/<code>` 弹预览卡并挂载 → 对话 → 退出并保存恢复普通聊；② 团队页/小程序一键在浮窗填写；③ iOS `...` -> 我的表单查草稿/已提交、恢复精确实例与防越权。
