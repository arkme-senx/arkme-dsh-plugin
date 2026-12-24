# 桌面端钉钉聊天私聊/说话人绑定通知、非试点对端只读查阅与小程序桥接 v5

> 最新编辑时间：2026-12-25 01:28 (UTC+08:00)

## 1. DO NOTs 与隐私红线
- **侧边栏原生「钉钉归档」入口与阅读器已下线（2026-12-25）**：严禁在桌面端或 iOS 对话列表/侧边栏恢复原生「钉钉归档」入口卡片、二级会话目录、独立只读 Surface、后台轮询或 `dingtalk.archive.*` host-api RPC；钉钉聊天记录导入与私有归档阅读统一收口至官方 `strict_isolated` 导入小程序（`docs/feature-parity/miniapp-chat-import-privacy.md`）。
- 仅本人可见的私有归档绝不混入未确认的即时通讯会话列表、未读计数、通知中心、团队空间、联系人自动合并或 AI 记忆管道；只有导入方显式确认绑定后的「已确认批次交集」才允许向对应即我私聊的对端只读开放。
- 私聊受控通知卡（`dingtalk_chat_bound` / `dingtalk_chat_bind_rejected`）与会话列表摘要（`message-preview.ts`）严格脱敏为 `[钉钉历史聊天记录]` / `[钉钉记录关联已取消]`，严禁透出原始 `text_content`、文件名或检索词。
- 桌面端浏览器层继续遵守不透明引用边界：`dingtalk.bound.list-by-session` 仅收 `sourceRef`（由 `ArkmeService` 解封 `chat_session_uid`），`dingtalk.bound.list-by-speaker` 仅收 `speakerRef`（由 `RecordingService.resolveSpeakerIdForViewer` 解封 `speaker_id`）。
- 手动说话人详情页（`ManualSpeakerDetail`）中挂载的 `ArkmeSpeakerDingTalkBoundSection` 明确标示「仅自己可见」，并在 `upgradeReady` 时仅通过显式二次确认弹窗触发 `dingtalk.bound.upgrade`，严禁静默升级通知。
- MiniApp 桥接注册高敏权限 `dingtalk_archive:bind` 与 `dingtalk_archive:bound_read`（`range == "all"`），按方法名强制校验允许的 `action` 白名单（`boundMutate` 仅放行 `peer-action`）。
- 未开放（`archive_disabled`）或无归档且无活动导入批次（`empty`）时，侧边栏**完全不渲染**任何入口，非试点账号会话期负缓存零持续轮询。
- 侧边栏入口、二级会话目录与主工作区阅读器统一标注 `data-sensitive="true"` 与 `data-sentry-block="true"`，确保被 `arko-long-screenshot.ts` 与上下文采集自动排除。
- 账号切换（`accountKey` 变更）立即重置内存缓存、清空预览原图缓存、重挂载阅读器并中止所有在途请求；消息正文仅纯文本渲染，禁止 HTML 注入或自动展开外链。
- 钉钉图片预览必须经 Host `MediaService` 签发绑定 `viewerUserId` 的不透明 `arkme-media-v1.*` 引用，执行 512 KiB 分块拉取、全量 SHA-256 校验、魔数嗅探（严格白名单 JPEG/PNG/GIF/WebP/BMP，严禁 SVG/HTML/XML）与 `X-Content-Type-Options: nosniff`，且强制 `≤2` 并发与引用计数取消；失败自动降级回原件下载卡。

## 2. 交互与原生对话体验（v4 新增私聊/说话人绑定闭环）
- **私聊受控通知卡与顶栏常驻入口**：`ArkmeRichContent` 渲染 `ArkmeDingTalkBindNoticeCard`（自动回拉 `dingtalk.bound.status` 刷新实时态，对端提供隐藏/恢复显示/不是我立即撤销），1v1 私聊顶栏（`ArkmeSidebar`）挂载 `ArkmeChatDingTalkHeaderEntry` 紧凑「钉钉历史」入口，点击打开独立 `ArkmeDingTalkBoundReaderModal`（按服务端 `senderSide` 翻转气泡、支持搜索、分页与空页游标续查）。
- **手动说话人详情页入口**：`ManualSpeakerDetail` 挂载 `ArkmeSpeakerDingTalkBoundSection`，仅展示当前账号已绑定的钉钉记录并支持 `upgradeReady` 二次确认升级同步到私聊。

## 3. 核心源码锚点
- 契约与服务：`src/types.ts`、`src/message-preview.ts`、`src/services/dingtalk-archive-service.ts`、`src/services/chat-service.ts`、`src/services/recording-service.ts`、`src/arkme-service.ts`、`src/host-api.ts`
- 小程序桥接：`src/miniapps/{types,validator,self-heal,template,sdk-runtime,audit,desktop-runtime}.ts`
- 状态与 UI：`src/client/ArkmeDingTalkBoundViews.tsx`、`src/client/ArkmeRichContent.tsx`、`src/client/ArkmeSidebar.tsx`、`src/client/redesign/contacts/ManualSpeakerDetail.tsx`

## 4. 验收项
- [ ] `tests/dingtalk-bound.test.ts` 与 `tests/service-architecture.test.ts`（`arkme-gh preflight`）全绿。
- [ ] `codex-review-loop` 跨模型评审收敛。
