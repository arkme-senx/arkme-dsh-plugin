# 桌面端钉钉聊天私人归档侧边栏进度与原生对话阅读器 v2

> 最新编辑时间：2026-12-22 02:20 (UTC-08:00)

## 1. DO NOTs 与隐私红线
- 仅本人可见，严禁将钉钉聊天记录混入即时通讯会话列表、未读计数、通知中心、团队空间、联系人自动合并或 AI 记忆管道。
- 未开放（`archive_disabled`）或无归档且无活动导入批次（`empty`）时，侧边栏**完全不渲染**任何入口，非试点账号会话期负缓存零持续轮询。
- 侧边栏入口与主工作区阅读器统一标注 `data-sensitive="true"` 与 `data-sentry-block="true"`，确保被 `arko-long-screenshot.ts` 与上下文采集自动排除。
- 账号切换（`accountKey` 变更）立即重置内存缓存、重挂载阅读器并中止所有在途请求；消息正文仅纯文本渲染，禁止 HTML 注入或自动展开外链。

## 2. 交互与原生对话体验（v2 改版）
- **侧边栏入口**：置于对话目录侧边栏（`ArkmeNavigation`）独立资料区（`ArkmeArkoRow` 之下，隔离于 IM 会话列表）。导入中展示百分比、已入库/总条数、线性进度条与 90s 停滞提示（12s 前台轮询、后台自动暂停）；完成后平滑收拢为常驻「钉钉归档 · 私密」入口。
- **左栏原生对话列表**：取消分段筛选与「全部消息」日志视图，单聊与群聊严格按最新消息时间（`lastAt` 降序）混合呈现；每行 58px 呈现圆形头像（群聊圆角方形）、标题、群标签、智能时间（`HH:mm` / `昨天 HH:mm` / `MM/dd` / `yyyy/MM/dd`）与最新一条消息预览（`张三: 文本` / `[文件] xxx`），首载自动选中最新对话；顶部保留安静搜索框（按需切换「找对话 / 搜全部消息」）。
- **右栏原生聊天气泡窗口**：
  - 时间顺序严格为**旧消息在上 → 新消息在下**（首次打开锚定到底部最新消息，顶部提供「加载更早消息」并保持滚动位置不变）。
  - 居中时间分割线（跨天或间隔 ≥30 分钟）；左右不对称聊天气泡（对方靠左白底、群聊在气泡上方显示发言人名、单聊省略发言人名；本人靠右绿底 `#dff5e3`、不显示发言人名），通过后端按 `scope` 隔离的 `self_sender_by_scope` 与单聊 2 人兜底推断 `inferDirectSelfSenderKey` 精准区分。
  - 搜索/筛选按需通过右上角「查找记录」展开；底部固定只读状态栏「🔒 钉钉私人归档 · 仅本人可见 · 只读查看」。
- **渐进式查阅与附件诚实口径**：`chats` / `messages` / `context` 均传 `includeUploading: true`；`files_available === true` 才开放「下载原件」（512 KiB 分块 + SHA-256 校验，超 128 MiB 引导至 Web 流式保存）；上传中批次显示「原件待核验完成后可下载」。渐进分页触发 `stale_preview` 时引导「从头刷新」。

## 3. 核心源码锚点
- 契约与服务：`src/dingtalk-archive-contract.ts`、`src/services/dingtalk-archive-service.ts`、`src/arkme-service.ts`、`src/host-api.ts`、`src/types.ts`
- 状态与 UI：`src/client/dingtalk-archive-store.ts`、`src/client/ArkmeDingTalkArchiveSidebarEntry.tsx`、`src/client/ArkmeDingTalkArchiveSurface.tsx`、`src/client/ui-controller.ts`、`src/client/ArkmePersistentShell.tsx`、`src/client/ArkmeVirtualWorkspace.tsx`

## 4. 验收项
- [ ] `tests/service-architecture.test.ts`、`tests/dingtalk-archive.test.ts`、`tests/dingtalk-archive-client.test.tsx` 全绿，`tsc` 与 `bundle` 构建无报错。
- [ ] 导入中侧边栏实时显示进度，进入后左侧呈现按时间排序的对话列表与最新消息预览，右侧呈现旧上新下左右气泡聊天界面。
- [ ] 导入完成后侧边栏保留常驻「钉钉归档」入口，账号切换立即清零隐藏。
