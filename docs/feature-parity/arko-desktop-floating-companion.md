# 跨端功能契约：桌面端（主窗 + 小程序窗 + 全局快捷窗）与 `web.jiwo.cc` 统一 Arko 浮窗与截屏分享（含长屏/整页截图） v5

> 最新编辑时间：2026-12-10 11:37 (UTC-08:00)  
> 状态：`🟠 Phase 2 R1–R2 跨模型评审与自主自审收敛 + 39/39 单测 + 真实 Chromium 长图 E2E 通过，合入 dev 待发 master` ｜ 分支：`feat/c20261210-long-screenshot`

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **三表面 + 主对话统一复用与协议对齐**：
   - `surface="main"`（`ArkmePersistentShell.tsx`，一次实现同时覆盖桌面端主窗与 `web.jiwo.cc`）：在非 Arko 主对话页展示可拖拽吸边悬浮球与侧浮弹窗；进入 `arko` / `arko-home` / `login` 或弹出小程序时自动抑制防双球。
   - `surface="miniapp"`（`ArkmeMiniAppPlayerModal.tsx`，兼容模态窗与独立 `BrowserWindow`）：挂在小程序宿主框层（沙箱 `<iframe>` 外部，不破坏 `CSP: frame-src 'none'`），消费 `mp.companion.setState` Layer 2 状态与小程序元信息透传至 `companion_screen_context`。
   - `surface="quick-window"`（`standalone-shell.tsx` `?arkmeQuickArko=1`）：承接桌面端全局热键（默认 `Option+Space`）与 Tray 唤起，直连云端个人 Arko 主对话保记忆闭环。
   - **桌面端主 Arko 对话同步支持截屏卡**：`arko-service.ts` 对全部非委托（`delegated === undefined`）个人轮次始终声明 `screen_screenshot_share.v1`，`ArkmeArkoSurface.tsx` 与 `ArkmeArkoThreadPane.tsx` 直接内联渲染 `DesktopScreenshotConfirmCard` 并在结束/取消/切换时清理旧 `runUid` 卡片。
2. **按需零遮挡截屏与真实线协议对齐（`screen_screenshot_share.v1`）**：
   - 严格解析后端 `ClientActionProjection` 真实字段 `kind: "client.screen.screenshot_share.v1"`（兼容 `clientActionKind`/`client_action_kind`），并在浮窗 `arko.ask` 使用有效参数 `waitSeconds: 55` + `arko.run.status` 对账轮询（支持中止按钮统一收敛 `streaming` 状态）；
   - Electron 端收到动作后短暂隐藏浮窗/卡片自身（含独立 `selfHiding` 状态兜底）调 `captureWindowPage()`；浏览器端（`web.jiwo.cc` / 小程序）以非报错信息条呈现主 CTA `📸 截取当前标签页`，在 `delivery_mode === 'system_share'` / `preferred_channel === 'photos'` 时高亮 `💾 保存 PNG 到本地`；
   - 暂存图片/文件统一走 `createArkmeSdk().stageFile(...)`（严禁走 64 KiB 上限的 `files.stage-bytes`），直发私聊/群聊回传 `target_type` 严格规范化为 Camellia 枚举 `'private_chat' | 'group_chat'`；
   - **长屏/整页截图（Phase 2，零后端协议改动）**：`DesktopScreenshotConfirmCard` 保持默认单屏快截并在探测到可滚动内容时展示 `[ 当前屏 | 截整页长图 ]` 切换；Electron 宿主走主进程 `probeLongPage` / `captureLongPage` / `abortLongPage`（原生穿透沙箱小程序 `<iframe>` 与内层滚动面板），纯浏览器（`web.jiwo.cc`）走同步克隆脱敏 + SVG `foreignObject` 分片 DOM 降级并在遇到跨域小程序 `<iframe>` 时诚实提示不可拼接；强制校验 `expires_at` 过期门禁、分片进度与 `Esc`/停止中止保留原图、以及 Lightbox「按宽纵滑 / 整图总览」双模预览。
3. **真 Markdown 渲染、自由拖拽缩放与图片/文件/剪贴板粘贴**：
   - 浮窗助手回复复用 `<ArkmeMarkdownBody>` + `arkmeMarkdownStyles` 渲染完整 Markdown；
   - 展开抽屉支持上边、内侧边、顶角对角线自由拖拽调整宽高并持久化至 `localStorage`（按 `surface` 隔离，窗口缩放自动 clamp，支持双击手柄与顶栏 `↺` 恢复默认）；
   - 输入框升级为多行 `<textarea>`（`Enter` 发送、`Shift+Enter` 换行），支持选图（1–9 张 ≤20 MiB）、单文件（≤100 MiB，严格对齐 `jotmo-intelligent` 白名单并与图片互斥）、`Cmd/Ctrl+V` 直接粘贴剪贴板截图及拖拽上传；单文件轮次经 `arkoAsk`/`arkoPrepareTurn`/`arkoResumeTurn` 透传 `inputFileRef`（执行 `withReferences` 固定），仅向 `/api/v1/qa/new-msg-v4` 传 `input_attachment: { type: 'file', file_asset_uid }` 与能力 `dsh.arko.input-attachment.v1`。
4. **服务端准入急停门禁**：启动后查询 `arko.companion.eligibility`（`GET /api/v1/companion/live/eligibility?domain=desktop|web`），命中 `killSwitch` 立即隐藏。
5. **发送失败告警卡、模型切换直达与防重复发送守卫（严禁裸灰气泡「参数错误」）**：
   - 任何 `status === 'failed'` 助手回合（含空内容与流式部分内容后失败）统一通过 `formatFloatingArkoError` 渲染红色告警卡（`role="alert"` / `data-arko-float-error-bubble="true"`），兜底翻译裸 `1001 参数错误`；命中识图/模型能力错误码（`1206`、`arko-images-unavailable`、`image_input_unsupported` 等）时在非快捷窗提供 `去切换模型` 按钮直达 `arkmeUi.openDshSettings('arkme-models')`；
   - **严格区分接收前失败 vs 接收后失败**：仅 `catch` 侧确认服务端未落库的接收前失败自动恢复输入框文字与暂存附件（`draftRef` 同步防快失败漏恢复、`isComposerMatchingSnapshot` 顺序无关匹配、预览 Blob URL 经 `shouldRevokeAttachmentPreviewUrl` 保护不提前吊销）并提供一次性 `重试`（发起新发送时 `clearStaleRetryPayloads` 清除旧 `retryPayload` 与 `draftRestored`）；服务端已接收的 `run.status === 'failed'` 或流式中断错误（`arko-stream-network-error` / `arko-stream-empty` / `arko-stream-cancelled`）严禁附加原始 `retryPayload` 或恢复草稿，统一引导 `前往完整对话 ↗` 防重复写入用户消息。

## 2. 核心源码锚点

- `src/arko-turn-contract.ts`、`src/services/arko-service.ts`、`src/arkme-service.ts`、`src/host-api.ts`、`src/sdk/index.ts`、`src/types.ts`、`src/client/api.ts`
- `src/client/ArkmeFloatingArkoCompanion.tsx`、`src/client/arko-long-screenshot.ts`、`src/client/ArkmeArkoSurface.tsx`、`src/client/ArkmeArkoThreadPane.tsx`、`src/client/ArkmePersistentShell.tsx`、`src/client/ArkmeMiniAppPlayerModal.tsx`、`src/client/standalone-shell.tsx`
- `tests/arko-floating-companion.test.ts`、`tests/arko-long-screenshot.test.ts`
