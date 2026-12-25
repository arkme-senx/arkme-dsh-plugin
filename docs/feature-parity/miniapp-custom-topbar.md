# 即我小程序顶部自由度与自定义顶栏契约 v1

> 最新编辑时间：2026-12-25 09:05 (UTC-08:00)
> 状态：开发中（`feat/c20261225-miniapp-topbar-freedom`）｜覆盖 6 仓：`jotmo-extension-publish`、`jotmo-camellia`、`arkme-dsh-plugin`、`jotmo-frontend-ios`、`jotmo-frontend-android`、`jotmo-frontend-harmony-v2`。

## 1. 产品决策与禁止项（DO NOTs）

- **布局层面唯一硬约束仅限右上角 `[ ··· | ✕ ]` 胶囊**：宿主原生层独占渲染并保证胶囊始终可点击、不可被网页遮挡；同时应用身份与权限信息由胶囊 `··· → 小程序信息` 保底呈现。
- **顶部其余区域（含左上角）完全交由开发者或 AI 自主决策**：
  - 省略 `display.immersive`：沿用宿主原生标题栏 + 左上角返回键 + `mp.ui.setTitle`（省事默认态，仍须严守非沉浸态不画双顶栏/双返回条红线）。
  - 声明 `display.immersive: true` + `display.scroll_policy: "explicit"`：隐藏原生标题栏并允许工具/内容类小程序将高频操作（如「即我日历」的 `[ 日 | 月 | 年 ]` 切换、`今` 按钮、搜索框或筛选器）直接做到屏幕最顶部与右上角胶囊同行，同时**保留原生弹性滚动（`disable_bounce` 独立控制）与原生下拉刷新（`pull_to_refresh` 独立控制）**。
- **向后兼容红线**：
  - 省略 `display.scroll_policy` 时，各端必须完整保留旧兼容公式（`immersive: true` 隐式禁用 bounce 且不接管原生下拉刷新），防止存量外部手打包游戏回归。
  - `display.scroll_policy` 显式传 `""`、`null` 或非 `"explicit"` 值时，发布服务与全部端侧校验器一律 fail-closed 拒绝（`miniapp_display_invalid` / `manifest_invalid`）。
  - `display.presentation == "sheet"` 仍与 `immersive == true` 互斥（半屏顶栏承载原生拖拽把手与展开手势）。
  - 即使隐藏视觉标题栏，仍建议保留 `display.navigation_title` 供系统任务切换、胶囊身份页与无障碍朗读使用。
  - 严禁写死 `80px` 胶囊避让宽度：须统一使用 `--arkme-capsule-width` / `--arkme-capsule-right` / `--arkme-capsule-top` / `--arkme-capsule-height` / `--arkme-safe-left`（或 `arkme-v1` 原语 `.arkme-topbar`），同时兼容二级页胶囊扩展（`124pt`）、桌面端胶囊归零（`0px`）与 iPad 宽屏移动宿主（`>=960px` 仍有浮动胶囊）。

## 2. 跨端协议与源码锚点

- **协议校验与示例**：`jotmo-extension-publish`
  - `internal/extension/miniapp_models.go`（`MiniAppDisplayDecl.ScrollPolicy`、`ValidMiniAppScrollPolicy`）
  - `internal/publication/miniapp_native_ui.go`、`miniapp_validator.go`、`miniapp_workshop_service.go`
  - 标杆示例：`examples/jiwo-calendar/`（`v2.0.3`：`immersive: true` + `scroll_policy: "explicit"` + `pull_to_refresh: true`，移动端顶栏 `[ 日 | 月 | 年 ]` + 条件 `今` 与胶囊同行对齐）
- **云端工坊**：`jotmo-camellia`
  - `pkg/clients/miniapp.go`、`gin/compound/agent_tools_miniapp.go`（`scroll_policy_v1` 滚动发布日志信封）、`gin/compound/agent_capability_miniapp.go`（严守 `maxAgentSkillContentBytes = 16 KiB` 上限）
- **UI Kit、桌面端宿主与本地/外部 Skill**：`arkme-dsh-plugin`
  - `src/miniapps/native-ui/arkme-ui.css`（`.arkme-page-custom-topbar`、`.arkme-topbar`、`.arkme-topbar-start/end`，通过 `scripts/sync-miniapp-native-ui.mjs` 字节同步至 `publish` 与 `iOS`）
  - `src/miniapps/{types,validator,audit,arko-skill,external-skill}.ts`
  - `src/client/ArkmeMiniAppPlayerModal.tsx`（`pullToRefreshAvailable` 放行 `immersive && scroll_policy === 'explicit'`）
- **移动端宿主**：
  - iOS：`jotmo-frontend-ios/Sources/JotmoCore/{MiniAppPackageStore,MiniAppWaveASupport}.swift`（`MiniAppScrollBehaviorPolicy`）与 `App/NativeMiniAppShellView.swift`（`UIRefreshControl` 在沉浸态按 `safeTopInset` 下移防被灵动岛遮挡）
  - Android：`jotmo-frontend-android/core/src/main/kotlin/com/jotmo/runtime/miniapp/MiniAppPackageStore.kt`（含磁盘缓存序列化）与 `app/src/main/java/com/senqisi/jotmo/nativeinternal/miniapp/ui/{MiniAppWebViewHost,MiniAppShellView}.kt`（`pullSpinner` 顶部按 `sysTop` 避让状态栏）
  - HarmonyOS：`jotmo-frontend-harmony-v2/entry/src/main/ets/features/miniapp/MiniAppSecurityPolicy.ets`（校验 `scroll_policy`；容器本身已不耦合 `immersive` 与 `disable_bounce`/`pullToRefresh`）

## 3. 实测与避坑清单

1. **沉浸态原生下拉刷新遮挡避坑**：iOS `WKWebView.scrollView.contentInsetAdjustmentBehavior = .never` 且 `immersive` 下内容顶边贴屏幕绝对 `y=0`，若不把 `UIRefreshControl` 下移 `safeTopInset` 并置顶，刷新菊花会藏在灵动岛下方；Android `pullSpinner` 同理须加 `sysTop` 顶部偏移。
2. **老客户端降级策略**：未升级的旧客户端已识别 `immersive: true` 可直接隐藏原生标题栏并避让胶囊，但不会触发原生下拉刷新；工具小程序应保留轻量手动 `↻` 刷新入口兜底（日历保留在日头与月/年视图内）。
3. **部署顺序**：先部署 `jotmo-extension-publish`，再部署 `jotmo-camellia`，客户端按版本迭代发布。

## 4. 验收检查项

- [ ] `scroll_policy: "explicit"` 全端解析、缓存序列化与非法值拒绝单测通过；省略时旧游戏保持隐式禁 bounce 与禁下拉刷新。
- [ ] Camellia `miniAppWorkshopSkillGuide` 字节数严格 ≤ 16384 字节且日志信封重放保留 `scroll_policy`。
- [ ] 「即我日历 v2.0.3」在 iOS 真机（灵动岛/375px/暗色）左上角 `[ 日 | 月 | 年 ]` 与右上角胶囊水平对齐、无双顶栏、无遮挡、原生弹性滚动与下拉刷新正常、刷新菊花不被灵动岛遮挡、0 卡顿。
- [ ] 桌面端 `1280×860` 与窄屏预览模式顶部无多余胶囊留白，刷新按钮正常可用。
