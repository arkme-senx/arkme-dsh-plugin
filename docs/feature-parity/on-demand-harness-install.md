# 桌面端按需下载启动 DeepSeek Harness 与入口门控契约 v2

> 最新编辑时间：2026-12-01 21:23 (UTC-08:00)  
> 关联代码：`src/client/ArkmeDshEnginePanel.tsx`、`src/client/desktop-engine-store.ts`、`src/client/screenshot-ask-dsh.ts`、`src/client/ArkmePersistentShell.tsx`、`src/client/ArkmeNotificationCenter.tsx`、`src/client/ArkmeUnifiedMarketPage.tsx`、`src/extensions/cloud-market-client.ts`、`src/standalone-core.ts`、`src/services/sharp-loader.ts`

## 1. 引擎状态机与确认边界

- 状态集合：`not-installed` | `downloading` | `installing` | `idle` | `starting` | `ready` | `failed`（区分 `failureStage: 'install' | 'start'`）。
- **硬红线**：在 `not-installed` 状态下，进入 Arko 首页/主对话/分支切本机、Harness 工作台、隔离后的老版「桌面插件」、老 DSH 分享链接、通知小程序、原生菜单（「选择项目…」「重新启动 Harness」）或「截图问 DSH」均**不得静默触发下载**；必须展示介绍卡片或统一提示，由用户显式点击「下载并启动」调用 `arkmeDesktopEngine.installAndStart()`。
- **统一市集免 DSH 红线（v2 变更）**：**禁止**在点击侧边栏「市集」入口时用 `<ArkmeDshEnginePanel>` 整页拦死，也禁止在 `ArkmePersistentShell` 中因进入市集无条件唤起本地 DSH 引擎。市集内的主题、表情包、AI 音乐、云端小程序浏览/详情/图标/云端我的作品管理及桌面云端小程序运行均由 `standalone-core`（`ArkmeCloudMarketClient` + 懒加载 `ArkmeDesktopMiniAppRuntime`）独立承载；仅当用户主动点进右上角隔离后的 **`桌面插件`（旧版 DSH）** 或需要本地磁盘未发布草稿/本机 Agent 改写时，才在局部子视图/非阻塞提示条内按需引导下载或启动 Harness（且保留 `← 返回市集` 退路）。
- 安装完成后自动启动并恢复默认 2.2s 后台预热（同时严格尊重用户手动开启的 `dshLazyMode`）。

## 2. 入口续接体验

- **原生菜单**：收到 `arkmeDesktopEngine.onNavigate` 后切入统一 Harness 面板；若带有 `pendingAction: 'choose-workspace'`，展示待续接提示并在引擎 `ready` 后由主进程自动弹出目录选择器。
- **截图问 DSH**：
  - `idle` / `starting`：若为 `idle` 立即触发 `startDesktopDshEngine()` 并等待挂载完成后自动填入附件，不再误报死循环。
  - `not-installed` / `downloading` / `installing` / `failed(install|start)`：按当前账号作用域将截图暂存到 `pendingScreenshotAskDshStore`，关闭全屏截图浮层并切到 Harness 面板提供对应下载/重试/安全模式修复按钮；引擎 `ready` 且草稿桥挂载后自动填入输入框，避免要求用户重新截图。
- **通知小程序**：点击本机小程序通知时若引擎未就绪，暂存目标通知并在就绪后自动续开（支持手动取消）。

## 3. Standalone Core 自包含运行依赖

- `@deepseek-ai/dsh-session/surface` 由 `tsdown` 内联进 `lib/standalone-core.js` 并直接注入 `DshAccountSessions`，保障无 Harness 环境下云端远程会话原生日志校验完整可用且静态外部导入 `@deepseek-ai/*` 为零。
- 图像能力通过 `src/services/sharp-loader.ts` 分层解析：优先加载本地 `sharp` 或宿主动态注入的 `ARKME_HARNESS_NODE_MODULES` 中的 `sharp`；在未安装 Harness 的纯插件模式下，使用纯 JS 头部/结构检查 + Electron 宿主 `/v1/image` 能力桥完成头像裁剪、头像校验与照片尺寸/预览生成，不因缺少 `sharp` 抛出 `ERR_MODULE_NOT_FOUND`。
