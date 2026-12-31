# 跨端功能契约：桌面端（主窗 + 小程序窗 + 全局快捷窗）与 `web.jiwo.cc` 统一 Arko 浮窗与截屏分享（含长屏/整页截图、四层小程序界面感知与长任务持续对账） v8

> 最新编辑时间：2026-12-31 21:00 (UTC+08:00)
> 状态：`🔵 长任务终态持续对账（waitSeconds: 15 + 废除 30 轮硬上限 + 获焦/手动刷新单飞对账 + assistantMsgId 短重试回填 + model_timeout 告警卡与换模型直达）已实现` ｜ 分支：`codex/c20261231-floating-arko-reconcile`

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **三表面 + 主对话统一复用与协议对齐**：
   - `surface="main"`（`ArkmePersistentShell.tsx`，一次实现同时覆盖桌面端主窗与 `web.jiwo.cc`）：在非 Arko 主对话页展示可拖拽吸边悬浮球与侧浮弹窗；进入 `arko` / `arko-home` / `login` 或弹出小程序时自动抑制防双球。
   - `surface="miniapp"`（`ArkmeMiniAppPlayerModal.tsx`，兼容模态窗与独立 `BrowserWindow`）：挂在小程序宿主框层（沙箱 `<iframe>` 外部，严禁加 `allow-same-origin`），通过 `postMessage` 独立信封完成 Layer 1 按需 `<15ms`（内部预算 10ms / 宿主等待 50ms、≤500 节点、`data-arko-ignore` 硬屏蔽、PII 正则脱敏、大 `<canvas>` 检测、携带 `protocolVersion`/`sessionId`/`requestId`/`docGen` 防陈旧）语义 DOM 探针、Layer 2 `window.mp.companion.setState/clearState` 整份原子声明态（`view`/`summary`/`state` 全对齐 iOS），以及会话级内存环形缓冲 `activity_semantic_v1 → recent_signals`（仅收录 `ok&&queued&&granted`、上限 8 条 / TTL 120s / 2s 相邻折叠、`mp.activity.end` 不清环、切号/切会话/升级隔离立即清空）。`privacy_tier="strict_isolated"` 在浮窗挂载、运行时注入、探针应答、状态/缓冲接收与发送出口四层全阻断。
   - `surface="quick-window"`（`standalone-shell.tsx` `?arkmeQuickArko=1`）：承接桌面端全局热键（默认 `Option+Space`）与 Tray 唤起，直连云端个人 Arko 主对话保记忆闭环。**满高红线**：登录态与未登录态根节点必须统一应用 `QUICK_WINDOW_ROOT_STYLE`（`position: fixed; inset: 0; width: 100%; height: 100%; overflow: hidden`），内部主面板使用 `role="region"`（严禁用 `role="dialog"` 误命中 `modal-interactions.css`）、`height: 100%; minHeight: 0; overflow: hidden`，消息滚动区必带 `minHeight: 0`，顶栏（`≥36px`、`userSelect: none`、`WebkitAppRegion: drag`，操作按钮 `no-drag`）与输入区必带 `flexShrink: 0`，杜绝窗口底部出现空白带。
   - **桌面端主 Arko 对话同步支持截屏卡**：`arko-service.ts` 对全部非委托（`delegated === undefined`）个人轮次始终声明 `screen_screenshot_share.v1`，`ArkmeArkoSurface.tsx` 与 `ArkmeArkoThreadPane.tsx` 直接内联渲染 `DesktopScreenshotConfirmCard` 并在结束/取消/切换时清理旧 `runUid` 卡片。
2. **按需零遮挡截屏与真实线协议对齐（`screen_screenshot_share.v1`）**：
   - 严格解析后端 `ClientActionProjection` 真实字段 `kind: "client.screen.screenshot_share.v1"`（兼容 `clientActionKind`/`client_action_kind`），并在浮窗 `arko.ask` 使用有效参数 `waitSeconds: 15`（快请求单次直返，长任务第 15s 切入可观测进度条）+ 持续终态对账器 `reconcileFloatingArkoRun`（`src/client/arko/floating-run-reconciler.ts`：**严禁硬编码 30 轮/95s 早退放弃轮询**，持续追踪直至 `!isArkoSurfaceRunActive(status)` 或 30 分钟安全上限，支持错误指数退避 + `arko.messages` 终态兜底 + 窗口获焦/可见性恢复单飞唤醒 + 终态按 `surfaceAssistantMsgId || assistantMsgId` 精准短重试回填正文 + 可点击「立即刷新 / 前往完整对话 ↗ / 停止等待」且严禁无气泡裸灰字）；
   - Electron 端收到动作后短暂隐藏浮窗/卡片自身（含独立 `selfHiding` 状态兜底）调 `captureWindowPage()`；浏览器端（`web.jiwo.cc` / 小程序）以非报错信息条呈现主 CTA `📸 截取当前标签页`，在 `delivery_mode === 'system_share'` / `preferred_channel === 'photos'` 时高亮 `💾 保存 PNG 到本地`；
   - 暂存图片/文件统一走 `createArkmeSdk().stageFile(...)`（严禁走 64 KiB 上限的 `files.stage-bytes`），直发私聊/群聊回传 `target_type` 严格规范化为 Camellia 枚举 `'private_chat' | 'group_chat'`；
   - **长屏/整页截图（Phase 2，零后端协议改动）**：`DesktopScreenshotConfirmCard` 保持默认单屏快截并在探测到可滚动内容时展示 `[ 当前屏 | 截整页长图 ]` 切换；Electron 宿主走主进程 `probeLongPage` / `captureLongPage` / `abortLongPage`（原生穿透沙箱小程序 `<iframe>` 与内层滚动面板），纯浏览器（`web.jiwo.cc`）走同步克隆脱敏 + SVG `foreignObject` 分片 DOM 降级并在遇到跨域小程序 `<iframe>` 时诚实提示不可拼接；强制校验 `expires_at` 过期门禁、分片进度与 `Esc`/停止中止保留原图、以及 Lightbox「按宽纵滑 / 整图总览」双模预览。
3. **真 Markdown 渲染、自由拖拽缩放与图片/文件/剪贴板粘贴**：
   - 浮窗助手回复复用 `<ArkmeMarkdownBody>` + `arkmeMarkdownStyles` 渲染完整 Markdown；
   - 展开抽屉（`surface="main"` / `surface="miniapp"`）同时支持顶栏拖动移位与边缘自由缩放：采用 `idle | pending-drag | dragging | resizing` 互斥指针状态机（`≥4px` 启动、排除按钮/输入/缩放手柄、统一 `left/top/width/height` 坐标防冲突、`rAF` 节流、会话内记忆位置、`↺` 或双击顶栏还原）；并通过 `clampFloatingDrawerRect` 强制预留顶部安全保护带（主窗 `84px`、小程序 `48px`），配合显式审计标记 `data-arkme-drag-safe-floating="true"` 收敛 `modal-interactions.css` 对主窗顶部原生拖拽区的全局误锁（任何居中模态、截图大图预览 Lightbox 或未豁免弹层打开时仍严格禁用全部原生拖拽区，严禁仅凭 `!aria-modal` 放行）。
   - 输入框升级为多行 `<textarea>`（`Enter` 发送、`Shift+Enter` 换行），通过 `useLayoutEffect` + `ResizeObserver` 在 `34–112px` 间随内容与窗宽自适应增高（空态与未超上限时 `overflowY: hidden`，快捷窗 placeholder 精简为单行防裁切），支持选图（1–9 张 ≤20 MiB）、单文件（≤100 MiB，严格对齐 `jotmo-intelligent` 白名单并与图片互斥）、`Cmd/Ctrl+V` 直接粘贴剪贴板截图及拖拽上传；单文件轮次经 `arkoAsk`/`arkoPrepareTurn`/`arkoResumeTurn` 透传 `inputFileRef`（执行 `withReferences` 固定），仅向 `/api/v1/qa/new-msg-v4` 传 `input_attachment: { type: 'file', file_asset_uid }` 与能力 `dsh.arko.input-attachment.v1`。
4. **服务端准入急停门禁**：启动后查询 `arko.companion.eligibility`（`GET /api/v1/companion/live/eligibility?domain=desktop|web`），命中 `killSwitch` 立即隐藏。
5. **发送失败告警卡、模型切换直达与防重复发送守卫（严禁裸灰气泡「参数错误」）**：
   - 任何 `status === 'failed'` 助手回合（含空内容、流式部分内容后失败与后端 `model_timeout` / `execution_deadline_exceeded` 超时失败）统一通过 `formatFloatingArkoError` 渲染红色告警卡（`role="alert"` / `data-arko-float-error-bubble="true"`），兜底翻译裸 `1001 参数错误`；命中识图/模型能力或模型超时错误码（`1206`、`arko-images-unavailable`、`image_input_unsupported`、`model_timeout`、`execution_deadline_exceeded` 等）时在非快捷窗提供 `去切换模型` 按钮直达 `arkmeUi.openDshSettings('arkme-models')`；
   - **严格区分接收前失败 vs 接收后失败**：仅 `catch` 侧确认服务端未落库的接收前失败自动恢复输入框文字与暂存附件（`draftRef` 同步防快失败漏恢复、`isComposerMatchingSnapshot` 顺序无关匹配、预览 Blob URL 经 `shouldRevokeAttachmentPreviewUrl` 保护不提前吊销）并提供一次性 `重试`（发起新发送时 `clearStaleRetryPayloads` 清除旧 `retryPayload` 与 `draftRestored`）；服务端已接收的 `run.status === 'failed'` 或流式中断错误（`arko-stream-network-error` / `arko-stream-empty` / `arko-stream-cancelled`）严禁附加原始 `retryPayload` 或恢复草稿，统一引导 `前往完整对话 ↗` 防重复写入用户消息。

## 2. 核心源码锚点

- `src/arko-turn-contract.ts`、`src/services/arko-service.ts`、`src/arkme-service.ts`、`src/host-api.ts`、`src/sdk/index.ts`、`src/types.ts`、`src/client/api.ts`
- `src/client/ArkmeFloatingArkoCompanion.tsx`、`src/client/arko/floating-run-reconciler.ts`、`src/client/arko/floating-companion-helpers.ts`、`src/client/modal-interactions.css`、`src/client/ArkmeMiniAppWindow.tsx`、`src/client/arko-long-screenshot.ts`、`src/client/ArkmeArkoSurface.tsx`、`src/client/ArkmeArkoThreadPane.tsx`、`src/client/ArkmePersistentShell.tsx`、`src/client/ArkmeMiniAppPlayerModal.tsx`、`src/client/standalone-shell.tsx`
- `tests/arko-floating-companion.test.ts`、`tests/arko-floating-reconciler.test.ts`、`tests/arko-floating-companion-layout.test.tsx`、`tests/modal-interactions.test.tsx`、`tests/arko-long-screenshot.test.ts`
