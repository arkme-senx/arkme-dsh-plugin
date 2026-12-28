# 桌面端小程序独立新窗口契约与避坑清单 v4

> 最新编辑时间：2026-12-28 00:28 (UTC-08:00)

本契约记录 `arkme-dsh-client`（Electron 壳）与 `arkme-dsh-plugin`（桌面插件）协同实现的「桌面端小程序独立新窗口」架构、安全边界、兼容规则与验收红线。

## 1. 产品拍板与明确禁止项（DO NOTs）

- **桌面端打开小程序必须使用独立新窗口（不阻塞主窗口）**：在新版 Electron 壳（`window.arkmeMiniApp.version === 1`）下，全部入口（统一市集、老市集与分享详情、最新开发预览横幅、通知中心小程序卡片、团队详情/全局 `arkmeUi.openMiniApp`、独立会话窗口触发）一律在独立 `BrowserWindow`（`?arkmeMiniApp=1`）中打开小程序；主窗口不得再渲染全屏模态遮罩，用户可并行操作聊天、录音、市集、通知与设置。
- **严禁将 `previewUrl` 作为顶层页面加载或放宽 CSP**：独立窗口必须加载同源 `<mainOrigin>?arkmeMiniApp=1` 最小根页面，并在其内继续使用沙箱 `<iframe sandbox="allow-scripts allow-forms allow-downloads">` 加载 `http://127.0.0.1:<isolatedPort>/miniapp-preview/<sessionId>/...`，保持原有 `frame-ancestors` 与顶层 `sec-fetch-dest !== 'iframe'` 403 拒绝策略不变。
- **严禁在 `presentation="window"` 下重载 iframe 或因误按 `Escape` 关闭整窗**：切换紧凑 / 宽屏 / 全屏及开发预览宽度时保持 `key={`${session.sessionId}-${reloadSeq}`}` 稳定不变；`Escape` 仅关闭内部高危确认弹层、权限设置抽屉或诊断抽屉，整窗关闭走原生标题栏关闭键、`Cmd+W`/`Ctrl+W` 或 `mp.ui.close`。
- **严禁绕过锁屏、热刷新互斥与账号作用域检查**：
  - `arkme-miniapp:open` 必须校验 `desktopDeviceLock?.protected !== true`、`!runtimeRefreshActive`、`!appExitRequested`、发起窗主 frame 同源与发起者身份（仅主窗或活跃独立会话窗）；
  - `runtime-inplace-refresh` 停机前门禁与停 DSH 后复核门禁必须同时检查 `hasOpenMiniAppWindows()`，避免原地热刷新杀死独立窗口依赖的 `StandaloneCore` 隔离端口；
  - 账号切换或登出时主进程立即置位失效并关闭旧账号全部小程序窗口；最多同时开启 `8` 个小程序窗口（低于运行时 `24` 会话上限）。
- **双向滚动兼容（不得阻断老壳用户）**：旧版 `arkme-dsh-client`（`<= 3.0.44` 无 `window.arkmeMiniApp`）自动优雅回落至既有 `ArkmeMiniAppPlayerModal`；`window.arkmeMiniApp.version` 保持 `1` 以兼容全量存量插件，增量能力一律以属性/方法存在性与 `preferredChrome/resolvedChrome` 协商探测为准。`3.0.45–3.0.46` 旧壳返回无 `resolvedChrome` 的上下文时，新版插件自动渲染单行不折行 `34px` 紧凑条；新版壳仅在发起端明确传入 `preferredChrome: 'unified-v1'` 白名单且为 macOS/Windows 时才启用 `36px` 单层融合标题栏（`hidden` + `trafficLightPosition` / `titleBarOverlay`）与命令快捷键透传，旧插件配新壳自动维持原生栏与原按键派发，绝不出现交通灯/系统按钮遮挡或吞键事故。
- **严禁默认对存量小程序（`safe_area.top = 0`）启用悬浮胶囊或内容通顶覆盖**：单层融合标题栏始终独立位于 iframe 上方（`36px`），不得把窗口控件或半透明胶囊压盖在存量小程序内容顶部，亦不得依赖沙箱 iframe 内部 `mousemove`/`scroll` 冒泡控制顶栏显隐。

## 2. 关键交互与生命周期口径

- **多开与去重**：不同小程序（或不同 `launchParams`，如不同团队 `team_jotmo_id` / 不同通知路由）支持同时开多个独立窗口并按级联偏移排布；相同 `(accountKey, extensionId, canonicalLaunchParams)` 重复点击先走 `focusExisting` 还原并聚焦既有窗口，不重复创建会话也不丢失页面状态；本地开发预览（`local:${accountKey}:${extensionId}`）重新打开时经 `context-changed` 原地热切新会话并补偿关闭旧会话。
- **尺寸联动与手动缩放记忆**：默认桌面宽屏内容区采用 `1080×760`（外窗 `1096×796`，保持 `>=1024px` `expanded` 断点且不遮满小屏）；开窗前基于 `arkme_miniapp_size_mode:v1:<accountKey>:<extensionId>` 与 `arkme_miniapp_wide_bounds:v1:<accountKey>:<extensionId>` 计算初始尺寸并夹紧到当前显示器 `workArea`。用户在桌面宽屏态手动调整窗口大小后，切至手机样式前即时捕获普通态外窗 bounds（优先走 `arkme-miniapp:get-bounds` 原生 `getNormalBounds()`，老壳回落至 `window.outerWidth/outerHeight` 并自动过滤最大化/全屏与程序化 `setBounds` 过渡期防回声污染），切回电脑样式及关闭重开时准确还原用户自定义尺寸，且绝不重载 iframe。
- **单窗热待命预热与轻量化冷启**：Electron 壳在登录后/开窗后维护至多 1 个零账号态、零 iframe 的隐藏待命窗口（不占用 `MAX_MINIAPP_WINDOWS=8` 配额，通过 `arkme-miniapp:context` 挂起交接，90s 空闲 TTL 自动回收，切号/锁屏/作用域切换/`closeAll` 立即销毁，可用 `ARKME_MINIAPP_DISABLE_STANDBY=1` 关停）；插件侧 `ArkmeMiniAppPlayerModal` 将非首屏重型抽屉（`ArkmeTimelineDetailDrawer`/`ArkmeLocationDialog`/`ArkmeCallDetailDrawer`/`ArkmeFloatingArkoCompanion`）改为按需懒加载，`ArkmeMiniAppWindow` 并发执行 `auth.refresh()` 与 `bridge.active()` 且待命期零轮询。
- **单层 36px 融合标题栏与渐进披露**：独立窗口顶部统一为永不折行的单行栏（macOS/Windows 融合态 `36px`；旧壳/Linux 回退态 `34px`），标题与高频切换（宽窗 `[桌面|手机]` + `[⟳]`，`<520px` 窄窗自动收敛为一键互切 `[🖥↔📱]`，始终保底连续拖拽区）常驻，完整标题/形态徽标/版本来源、最大化、条件模拟下拉刷新、权限与通知设置、条件复制链接及开发预览与体验体检全部收纳于 `[⋯]` 菜单且零丢失；支持 `⌘R/Ctrl+R`、`⌘,/Ctrl+,`、`⌘⇧M/Ctrl+Shift+M` 经主进程 `before-input-event` 透传（聚焦沙箱 iframe 内同样生效）；弹层、菜单或权限面板打开期间自动禁用 drag 区域，权限面板左侧明确显示「返回小程序」不与 `nav.back` 混淆；macOS 原生全屏自动收起左侧交通灯占位，Windows 主题切换同步更新 `setTitleBarOverlay`。
- **跨窗回主窗与崩溃回收**：小程序内「让 Arko 修复 / 升级宽屏」走 `arkme-miniapp:prefill-arko` IPC 唤醒并聚焦主窗口写入草稿（锁屏期主进程强制拒绝）；子窗 `visit-open` 向主进程登记 `{ sessionId, visitId, openedAtMs }`，子窗关闭或渲染进程崩溃时由主进程经 `arkme-miniapp:closed` 通知主窗补发幂等 `miniapps.desktop.close`（主进程 `close(id)` 附 1.5s 超时升级 `destroy()` 兜底，账号切换/作用域变更/退出时主进程立即 `destroy()` 回收；应用退出停机时由 `ArkmeDesktopMiniAppRuntime.close()` 统一结清活跃会话）。

## 3. 核心源码锚点

- `arkme-dsh-client`：`src/miniapp-windows.ts`、`src/miniapp-window-ipc.ts`、`src/preload.cts`、`src/main.ts`、`src/runtime-inplace-refresh.ts`、`tests/miniapp-windows.test.ts`、`tests/fixtures/miniapp-window-electron.cjs`
- `arkme-dsh-plugin`：`src/client/miniapp-window.ts`、`src/client/ArkmeMiniAppWindow.tsx`、`src/client/ArkmeMiniAppWindowHeader.tsx`、`src/client/miniapp-window-root.tsx`、`src/client/ArkmeMiniAppPlayerModal.tsx`、`src/client/ArkmeMiniAppPlayerHost.tsx`、`src/client/ArkmeUnifiedMarketPage.tsx`、`src/client/ArkmeMarketplace.tsx`、`src/client/ArkmeNotificationCenter.tsx`、`src/client/standalone-shell.tsx`、`src/client/StandaloneAuthenticatedWorkspace.tsx`、`src/client/index.tsx`、`src/standalone-core.ts`、`tests/miniapps/desktop-miniapp-window.test.tsx`

## 4. 验收检查项

- [x] `arkme-dsh-client` 单元测试（含 `miniapp-windows.test.ts` 与热刷新门禁）、构建与 `preload-smoke.cjs` 全绿；
- [x] `arkme-dsh-plugin` 类型检查、小程序及市集/Core 相关单测与产物构建全绿；
- [x] 真实 Electron 43.2.0 多窗口 E2E（`miniapp-window-electron.cjs`）验证：双小程序同时新窗运行、主窗口无遮罩并行点击、沙箱 iframe + CSP + `mp.ui.setTitle`、宽屏无损缩放、Arko 预填回主窗、锁屏拦截、切号自动失效关闭与双视口截图核验。
