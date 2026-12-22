# 桌面端钉钉聊天私人归档侧边栏进度与原生阅读器 v1

> 最新编辑时间：2026-12-22 00:46 (UTC-08:00)

## 1. DO NOTs 与隐私红线
- 仅本人可见，严禁将钉钉聊天记录混入即时通讯会话列表、未读计数、通知中心、团队空间、联系人自动合并或 AI 记忆管道。
- 未开放（`archive_disabled`）或无归档且无活动导入批次（`empty`）时，侧边栏**完全不渲染**任何入口，非试点账号会话期负缓存零持续轮询。
- 侧边栏入口与主工作区阅读器统一标注 `data-sensitive="true"` 与 `data-sentry-block="true"`，确保被 `arko-long-screenshot.ts` 与上下文采集自动排除。
- 账号切换（`accountKey` 变更）立即重置内存缓存、重挂载阅读器并中止所有在途请求；消息正文仅纯文本渲染，禁止 HTML 注入或自动展开外链。

## 2. 交互与渐进式查阅边界
- **侧边栏入口**：置于对话目录侧边栏（`ArkmeNavigation`）独立资料区（`ArkmeArkoRow` 之下，隔离于 IM 会话列表）。导入中展示百分比、已入库/总条数、线性进度条与 90s 停滞提示（12s 前台轮询、后台自动暂停）；完成后平滑收拢为常驻「钉钉归档 · 私密」入口。
- **渐进式查阅**：阅读器请求 `chats` / `messages` / `context` 显式传 `includeUploading: true`（映射为 `include_uploading: true`），导入期间已提交分片的正文立即可查；顶部附实时进度条与手动刷新按钮（不自动跳动阅读位置）。
- **附件诚实口径**：`files_available === true` 才开放「下载原件」（512 KiB 分块下载 + SHA-256 整包校验，超 128 MiB 引导至 Web 流式保存）；上传中批次返回 `files_pending: true`，显示「原件待核验完成后可下载」。
- **游标刷新**：渐进分页期间如新分片入库触发 `stale_preview`（`dingtalk-archive-stale`），保留当前屏幕内容并引导「从头刷新」。

## 3. 核心源码锚点
- 契约与服务：`src/dingtalk-archive-contract.ts`、`src/services/dingtalk-archive-service.ts`、`src/arkme-service.ts`、`src/host-api.ts`、`src/types.ts`
- 状态与 UI：`src/client/dingtalk-archive-store.ts`、`src/client/ArkmeDingTalkArchiveSidebarEntry.tsx`、`src/client/ArkmeDingTalkArchiveSurface.tsx`、`src/client/ui-controller.ts`、`src/client/ArkmePersistentShell.tsx`、`src/client/ArkmeVirtualWorkspace.tsx`

## 4. 验收项
- [ ] `tests/service-architecture.test.ts` 与 `tests/dingtalk-archive.test.ts` 全绿，TypeScript 编译无报错。
- [ ] 导入中侧边栏实时显示进度条与已入库条数，点击在右侧主工作区直接查阅已入库会话和消息。
- [ ] 导入完成后侧边栏平滑切换为常驻「钉钉归档」入口，账号切换立即清零隐藏。
