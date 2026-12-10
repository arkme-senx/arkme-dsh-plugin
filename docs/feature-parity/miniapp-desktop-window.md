# 桌面端小程序独立新窗口契约与避坑清单 v2

> 最新编辑时间：2026-12-10 03:22 (UTC-08:00)

本契约记录 `arkme-dsh-client`（Electron 壳）与 `arkme-dsh-plugin`（桌面插件）协同实现的「桌面端小程序独立新窗口」架构、安全边界、兼容规则与验收红线。

## 1. 产品拍板与明确禁止项（DO NOTs）

- **桌面端打开小程序必须使用独立新窗口（不阻塞主窗口）**：在新版 Electron 壳（`window.arkmeMiniApp.version === 1`）下，全部入口（统一市集、老市集与分享详情、最新开发预览横幅、通知中心小程序卡片、团队详情/全局 `arkmeUi.openMiniApp`、独立会话窗口触发）一律在独立 `BrowserWindow`（`?arkmeMiniApp=1`）中打开小程序；主窗口不得再渲染全屏模态遮罩，用户可并行操作聊天、录音、市集、通知与设置。
- **严禁将 `previewUrl` 作为顶层页面加载或放宽 CSP**：独立窗口必须加载同源 `<mainOrigin>?arkmeMiniApp=1` 最小根页面，并在其内继续使用沙箱 `<iframe sandbox="allow-scripts allow-forms allow-downloads">` 加载 `http://127.0.0.1:<isolatedPort>/miniapp-preview/<sessionId>/...`，保持原有 `frame-ancestors` 与顶层 `sec-fetch-dest !== 'iframe'` 403 拒绝策略不变。
- **严禁在 `presentation="window"` 下重载 iframe 或因误按 `Escape` 关闭整窗**：切换紧凑 / 宽屏 / 全屏及开发预览宽度时保持 `key={`${session.sessionId}-${reloadSeq}`}` 稳定不变；`Escape` 仅关闭内部高危确认弹层、权限设置抽屉或诊断抽屉，整窗关闭走原生标题栏关闭键、`Cmd+W`/`Ctrl+W` 或 `mp.ui.close`。
- **严禁绕过锁屏、热刷新互斥与账号作用域检查**：
  - `arkme-miniapp:open` 必须校验 `desktopDeviceLock?.protected !== true`、`!runtimeRefreshActive`、`!appExitRequested`、发起窗主 frame 同源与发起者身份（仅主窗或活跃独立会话窗）；
  - `runtime-inplace-refresh` 停机前门禁与停 DSH 后复核门禁必须同时检查 `hasOpenMiniAppWindows()`，避免原地热刷新杀死独立窗口依赖的 `StandaloneCore` 隔离端口；
  - 账号切换或登出时主进程立即置位失效并关闭旧账号全部小程序窗口；最多同时开启 `8` 个小程序窗口（低于运行时 `24` 会话上限）。
- **双向滚动兼容（不得阻断老壳用户）**：旧版 `arkme-dsh-client`（`<= 3.0.44` 无 `window.arkmeMiniApp`）自动优雅回落至既有 `ArkmeMiniAppPlayerModal`；新壳配旧插件因旧插件不调用新 IPC 而零影响。

## 2. 关键交互与生命周期口径

- **多开与去重**：不同小程序（或不同 `launchParams`，如不同团队 `team_jotmo_id` / 不同通知路由）支持同时开多个独立窗口并按级联偏移排布；相同 `(accountKey, extensionId, canonicalLaunchParams)` 重复点击先走 `focusExisting` 还原并聚焦既有窗口，不重复创建会话也不丢失页面状态；本地开发预览（`local:${accountKey}:${extensionId}`）重新打开时经 `context-changed` 原地热切新会话并补偿关闭旧会话。
- **尺寸联动**：开窗前基于既有 `arkme_miniapp_size_mode:v1:<accountKey>:<extensionId>` 与 `display.layout/orientation` 计算初始窗口尺寸并夹紧到当前显示器 `workArea`；窗内切换桌面（`1380×900`）/ 手机 / 全屏通过 `arkme-miniapp:set-bounds` 调整原生窗口 bounds/最大化；`presentation="window"` 隐藏与 OS 标题栏重复的内嵌关闭按钮避免窄窗头部换行。
- **跨窗回主窗与崩溃回收**：小程序内「让 Arko 修复 / 升级宽屏」走 `arkme-miniapp:prefill-arko` IPC 唤醒并聚焦主窗口写入草稿（锁屏期主进程强制拒绝）；子窗 `visit-open` 向主进程登记 `{ sessionId, visitId, openedAtMs }`，子窗关闭或渲染进程崩溃时由主进程经 `arkme-miniapp:closed` 通知主窗补发幂等 `miniapps.desktop.close`（主进程 `close(id)` 附 1.5s 超时升级 `destroy()` 兜底，账号切换/作用域变更/退出时主进程立即 `destroy()` 回收；应用退出停机时由 `ArkmeDesktopMiniAppRuntime.close()` 统一结清活跃会话）。

## 3. 核心源码锚点

- `arkme-dsh-client`：`src/miniapp-windows.ts`、`src/miniapp-window-ipc.ts`、`src/preload.cts`、`src/main.ts`、`src/runtime-inplace-refresh.ts`、`tests/miniapp-windows.test.ts`、`tests/fixtures/miniapp-window-electron.cjs`
- `arkme-dsh-plugin`：`src/client/miniapp-window.ts`、`src/client/ArkmeMiniAppWindow.tsx`、`src/client/miniapp-window-root.tsx`、`src/client/ArkmeMiniAppPlayerModal.tsx`、`src/client/ArkmeMiniAppPlayerHost.tsx`、`src/client/ArkmeUnifiedMarketPage.tsx`、`src/client/ArkmeMarketplace.tsx`、`src/client/ArkmeNotificationCenter.tsx`、`src/client/standalone-shell.tsx`、`src/client/StandaloneAuthenticatedWorkspace.tsx`、`src/client/index.tsx`、`src/standalone-core.ts`、`tests/miniapps/desktop-miniapp-window.test.tsx`

## 4. 验收检查项

- [x] `arkme-dsh-client` 单元测试（含 `miniapp-windows.test.ts` 与热刷新门禁）、构建与 `preload-smoke.cjs` 全绿；
- [x] `arkme-dsh-plugin` 类型检查、小程序及市集/Core 相关单测与产物构建全绿；
- [x] 真实 Electron 43.2.0 多窗口 E2E（`miniapp-window-electron.cjs`）验证：双小程序同时新窗运行、主窗口无遮罩并行点击、沙箱 iframe + CSP + `mp.ui.setTitle`、宽屏无损缩放、Arko 预填回主窗、锁屏拦截、切号自动失效关闭与双视口截图核验。
