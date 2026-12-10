# 跨端功能契约：桌面端（主窗 + 小程序窗 + 全局快捷窗）与 `web.jiwo.cc` 统一 Arko 浮窗与截屏分享 v1

> 最新编辑时间：2026-12-10 03:28 (UTC-08:00)  
> 状态：`🔵 Phase 1 开发自测中` ｜ 分支：`feat/c20261210-arko-ubiquitous-float-p1`

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **三表面统一复用主对话**：
   - `surface="main"`（`ArkmePersistentShell.tsx`，一次实现同时覆盖桌面端主窗与 `web.jiwo.cc`）：在非 Arko 主对话页（聊天、快记、安排、设置、市集等）展示可拖拽吸边悬浮球与侧浮弹窗；进入 `arko` / `arko-home` / `login` 或弹出小程序时自动抑制防双球。
   - `surface="miniapp"`（`ArkmeMiniAppPlayerModal.tsx`，兼容模态窗与独立 `BrowserWindow`）：挂在小程序宿主框层（沙箱 `<iframe>` 外部，不破坏 `CSP: frame-src 'none'`），消费 `mp.companion.setState` Layer 2 状态与小程序元信息透传至 `companion_screen_context`。
   - `surface="quick-window"`（`standalone-shell.tsx` `?arkmeQuickArko=1`）：承接桌面端全局热键（默认 `Option+Space`）与 Tray 唤起，直连云端个人 Arko 主对话保记忆闭环。
2. **按需零遮挡截屏与确认发送（`screen_screenshot_share.v1`）**：
   - `arko-service.ts` 声明 `screen_screenshot_share.v1` 能力并严格校验/裁剪 `companion_screen_context`（14 字段白名单 + UTF-8 ≤ 16 KiB）；
   - 收到 `client.screen.screenshot_share.v1` 时短暂隐藏浮窗层 1 帧，调 `window.arkmeArkoFloat.captureWindowPage()`（Electron `webContents.capturePage()` 像素级截取底层窗口含小程序 iframe/Canvas/WebGL，设备锁时返回 `privacy_locked`），在卡片内预览确认后支持即我私聊/群直发（`files.stage-bytes` + `files.send`）、复制剪贴板、保存 PNG 或取消回传。
3. **服务端准入急停门禁**：启动后查询 `arko.companion.eligibility`（`GET /api/v1/companion/live/eligibility?domain=desktop|web`），命中 `killSwitch` 立即隐藏。

## 2. 核心源码锚点

- `src/services/service.ts`、`src/services/arko-service.ts`、`src/arkme-service.ts`、`src/host-api.ts`、`src/types.ts`、`src/client/api.ts`
- `src/client/ArkmeFloatingArkoCompanion.tsx`、`src/client/ArkmePersistentShell.tsx`、`src/client/ArkmeMiniAppPlayerModal.tsx`、`src/client/standalone-shell.tsx`
- `tests/arko-floating-companion.test.ts`
