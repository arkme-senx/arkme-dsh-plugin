> 最新编辑时间：2026-12-22 19:42 (UTC-08:00)

# 桌面端钉钉聊天私人归档侧边栏进度与原生对话阅读器 v3

## 1. DO NOTs 与隐私红线
- 仅本人可见，严禁将钉钉聊天记录混入即时通讯会话列表、未读计数、通知中心、团队空间、联系人自动合并或 AI 记忆管道。
- 未开放（`archive_disabled`）或无归档且无活动导入批次（`empty`）时，侧边栏**完全不渲染**任何入口，非试点账号会话期负缓存零持续轮询。
- 侧边栏入口、二级会话目录与主工作区阅读器统一标注 `data-sensitive="true"` 与 `data-sentry-block="true"`，确保被 `arko-long-screenshot.ts` 与上下文采集自动排除。
- 账号切换（`accountKey` 变更）立即重置内存缓存、清空预览原图缓存、重挂载阅读器并中止所有在途请求；消息正文仅纯文本渲染，禁止 HTML 注入或自动展开外链。
- 钉钉图片预览必须经 Host `MediaService` 签发绑定 `viewerUserId` 的不透明 `arkme-media-v1.*` 引用，执行 512 KiB 分块拉取、全量 SHA-256 校验、魔数嗅探（严格白名单 JPEG/PNG/GIF/WebP/BMP，严禁 SVG/HTML/XML）与 `X-Content-Type-Options: nosniff`，且强制 `≤2` 并发与引用计数取消；失败自动降级回原件下载卡。

## 2. 交互与原生对话体验（v3 改版）
- **侧边栏统一入口卡片（对齐正常对话行与「微信导入」卡片）**：置于对话目录侧边栏（`ArkmeNavigation`）统一对话行样式（32px 圆形图标、单行标题、副标题与右侧时间/置顶标识，支持右键置顶/取消置顶）。导入中行内展示进度角标与 2px 细进度条（12s 前台轮询、后台暂停）；完成后收拢为「已归档 N 批 · 点击查看」。
- **左侧二级会话目录（互斥钻取，取消右侧嵌套列表）**：点击「钉钉归档」卡片后，左侧边栏直接切入 `ArkmeDingTalkArchiveDirectory` 二级目录（顶栏：返回 + `钉钉归档` + 刷新，与主列表/微信导入/搜索互斥），单聊与群聊按 `lastAt` 降序混合呈现，支持「找对话 / 搜全部消息」切换与分页去重；点击单条会话时左侧二级目录保持不变，仅右侧主工作区切换为该会话。
- **右栏原生聊天气泡窗口 + 图片直接预览**：
  - 时间顺序严格为**旧消息在上 → 新消息在下**（首次打开锚定到底部最新消息，顶部「加载更早消息」保持锚点不跳动）。
  - 左右不对称聊天气泡（`self_sender_by_scope` + 单聊 2 人兜底推断 `inferDirectSelfSenderKey`），右上角按需展开「查找记录」，底部固定只读栏「🔒 钉钉私人归档 · 仅本人可见 · 只读查看」。
  - **图片附件直接预览与原生大图查看**：`available && size <= 25 MiB` 的安全图片附件直接行内渲染缩略图（受限 `≤2` 并发、内存 LRU + 共享取消），点击与正常对话一致直接调用 `openSessionAttachmentPreview` 打开原生图片查看器（支持同对话多图左右切换）；非图片或加载失败自动保留/降级为「下载原件」（512 KiB 分块 + SHA-256 校验，超 128 MiB 引导至 Web 流式保存）。

## 3. 核心源码锚点
- 契约与服务：`src/dingtalk-archive-contract.ts`、`src/services/dingtalk-archive-service.ts`、`src/services/media-service.ts`、`src/arkme-service.ts`、`src/host-api.ts`、`src/local-directory-preferences.ts`
- 状态与 UI：`src/client/dingtalk-archive-store.ts`、`src/client/ArkmeDingTalkArchiveSidebarEntry.tsx`、`src/client/ArkmeDingTalkArchiveDirectory.tsx`、`src/client/ArkmeDingTalkArchiveSurface.tsx`、`src/client/ui-controller.ts`、`src/client/ArkmePersistentShell.tsx`、`src/client/ArkmeVirtualWorkspace.tsx`

## 4. 验收项
- [x] `tests/service-architecture.test.ts`、`tests/dingtalk-archive.test.ts`、`tests/dingtalk-archive-client.test.tsx`、`tests/arkme-persistent-sidebar.test.tsx` 全绿，`tsc` 与完整 bundle 构建无报错。
- [x] 侧边栏入口卡片与正常对话行样式一致，点击后左侧切入二级会话列表而非右侧嵌套列表，选中对话在右侧原生气泡区呈现。
- [x] 图片附件行内预览并点击直接打开原生图片查看器；非图片保留下载原件，切号立即清零并中止在途下载。
