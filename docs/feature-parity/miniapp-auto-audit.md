# 小程序全维度自动体检引擎与桌面实时体检面板契约 v4

> 最新编辑时间：2026-12-25 02:10 (UTC+08:00)

本契约记录 `arkme-dsh-plugin`（桌面端播放器 + CLI + DSH Agent 工具）与 `jotmo-frontend-ios` 在「小程序全维度自动体检（Phase 3）」上的产品口径、负向红线与避坑要点，供后续 Android / 鸿蒙 / Web 端对齐。

## 1. 产品拍板与负向红线（DO NOTs）

1. **三档分级门禁，绝不阻断高阶作者 / 外部 Agent**：
   - 仅真实协议违规（权限冲突/未声明/敏感指标键）、安全红线（CSP/外链/内联脚本）与运行期硬故障（白屏/未捕获异常/超时超限帧）判为 `error`（`ok: false`）；
   - 所有移动端体验与新能力建议项一律为 `warning` 或 `info`，绝不阻断 `verify` / `pack` / `publish`，并支持官方 `manifest.display` 逃生舱、源码内注释 `/* arkme-audit-ignore: code1, code2 */` 及 CLI `--ignore` / 上级 `jotmo-audit.json` 豁免。
2. **禁止往 `dist/manifest.json` 注入自定义字段（如 `audit_ignore`）**：
   - `jotmo-extension-publish` 对 `manifest.json` 启用了 `dec.DisallowUnknownFields()`；任何体检豁免只能通过上述注释、CLI 参数或包外侧配置完成，严禁修改 `manifest.json` 契约结构。
3. **CLI 保持 `dependencies: {}` 零外部运行时依赖红线**：
   - `@senguoyun/jotmo-miniapp` 不得引入 `playwright` / `puppeteer` 等重型 npm 依赖；无头双视口×双主题运行时体检通过 `cdp-browser.ts` 自动探测本机 Chrome/Chromium/Playwright 缓存二进制并走原生 WebSocket/RFC6455 CDP 驱动，无浏览器时自动降级为全量 8 域静态体检。
4. **终端真机体验零打扰红线**：
   - 移动端容器（iOS / 后续 Android & 鸿蒙）仅在 2.5s 探针确认 **明确白屏** 或捕获 JS 报错时才顶部温和提示「刷新重试 / 让 Arko 修复」；横向轻微溢出与小字号输入框仅静默收集，待用户主动点击「改一改」时再作为脱敏体检上下文自动附带，且不得把正常「改一改」伪装成「升级兼容」流程。

## 2. 8 大体检域与 4 入口统一口径

1. `ux_baseline`：视口与安全区、竖屏 `375×667`/`390×844` 精确横向溢出节点定位、`light`/`dark` WCAG 对比度、`<44px` 触控热区、`<16px` 输入框、硬编码纯黑/纯白无 `--arkme-*`、`≤4×4px` 占位图标、Canvas 缺 `immersive`/`disable_bounce`、全屏 `user-select:none` 误伤输入框、顶部重复自绘导航栏（`runtime_duplicate_navbar`）及二级页内容区重复返回栏（静态 `mobile_duplicate_back_bar` + 运行态 `runtime_duplicate_backbar`，支持 `data-arkme-allow-inline-back` 显式豁免）。
2. `native_ui`：阻塞式 `alert/confirm/prompt`、`pull_to_refresh` 监听与 5s 内 `stopPullRefresh()` 实测、`setBackButton` 配对 `nav.back`、裸调 `mp.ui.{confirm,actionSheet,pick*}` 缺 `window.arkmeUI` 兼容、`min_bridge_version` 校验、`arkme-v1` 可选升级建议。
3. `activity`：敏感指标键拦截、`activity_spec` 接线校验、`begin` 缺 `end` 泄漏检测、运行时 `kind` 核对、`activity_semantic_v1` 升级建议。
4. `conversation`：`conversation:mount/state` 权限依赖与严格共存白名单（禁与 `chat:read`/`record:*`/`room:*`/`notification:send` 共存）、`manifest.conversation` 校验（`collections.<name>.emit_chat_cards` 与 `emit_member_notifications` 均为可选布尔字段，启用时必须同时声明 `conversation:state` 且 `supported_kinds` 包含 `direct` 或 `group`，不得仅支持 `quick_note`，且无需放宽 `notification:send` 互斥红线）、`searchable: true` 需写 `doc.search`、UI 需遵守 `doc.permissions.{can_edit,can_delete}`、禁假设明文 `user_id`/`chat_session_uid`。
5. `room`：实时房间 `authority_seat` 权限护栏、旁观者 `seat_index === -1` 只读护栏、`>4 KiB` 实时帧拦截与 `>45 msg/s` 频控检测。
6. `notification`：静/动态拦截首屏无点击自动调 `requestPermission()`、`schedule.upsert` 缺权限检查、主界面调试按钮残留。
7. `storage_sync`：静/动态拦截 `localStorage`/`sessionStorage`/`document.cookie` 写入（iOS 为 `nonPersistent` 沙箱，关即丢数据）、`mp.collection.sync` 缺 `full_resync_required` 兜底。
8. `runtime_stability`：AI/管线 `ai_budget_exceeded`/`rate_limited` 降级、`ai.required_slots` 对齐、2.5s 首屏白屏探针、零未捕获异常/CSP 拦截/外链请求。

## 3. 核心源码锚点

- `arkme-dsh-plugin`：
  - `src/miniapps/audit-probe.ts`（跨无头与桌面播放器复用的 DOM 探针与基线 CSS）
  - `src/miniapps/cdp-browser.ts`（零外部依赖无头 Chrome/Chromium CDP 驱动）
  - `src/miniapps/audit.ts`（统一 8 域静/动态体检引擎与结构化修复提示词）
  - `src/miniapps/validator.ts` / `src/miniapps/types.ts` / `src/miniapps/publisher.ts` / `src/miniapps/self-heal.ts`（补齐 `conversation:*` 与 Phase 2 尾项）
  - `src/miniapps/cli.ts`（`jotmo-miniapp audit`） & `src/tools/miniapps/index.ts`（`arkme_miniapp_audit`）
  - `src/miniapps/desktop-runtime.ts` & `src/client/ArkmeMiniAppPlayerModal.tsx`（375/390/430 视口切换、浅/深色热切换、实时「体验体检」Tab、溢出红框高亮与「一键让 Arko 修」）
- `jotmo-frontend-ios`：
  - `Sources/JotmoCore/MiniAppSecurityPolicy.swift`（`MiniAppRuntimeHealthProbeResult` 脱敏与不可信围栏提示词）
  - `Sources/JotmoCore/MiniAppServiceClient.swift`（`MiniAppCustomizeFlowDescriptor.diagnosticSummary`）
  - `Sources/JotmoCore/MiniAppContainer.swift`（2.5s 只读 `runtimeHealthProbeJS` 调度与取消生命周期）
  - `App/NativeMiniAppShellView.swift`（克制型白屏恢复条 + 「改一改」体检诊断开关胶囊）

## 4. 实测与交叉评审已踩坑清单（Gotchas）

1. **沙箱 iframe 与 `localStorage` 捕获**：桌面播放器 iframe 使用 `sandbox="allow-scripts allow-forms allow-downloads"`（无 `allow-same-origin`），直接访问 `window.localStorage` 会抛 `SecurityError`；除独立 `try/catch` 挂钩外，`window.onerror` 必须将 Storage `SecurityError` 同步映射为 `storage_sync/local_storage_write` 提示。
2. **不可信 DOM 快照安全围栏**：播放器收到 `postMessage` 回传的 DOM 快照必须经 `sanitizeLiveDomAuditSnapshot` 白名单校验、`requestId` 防过期匹配，且拼进「一键让 Arko 修」的提示词必须包裹在 `<<<UNTRUSTED_MINIAPP_AUDIT_DATA>>>` 围栏内。
3. **两段式白屏确认与 Shadow DOM 防误报**：无头 CLI（默认 `375×667`/`390×844 × light/dark` 4 组矩阵）与桌面播放器均须对 `whiteScreen` 做二次延迟确认（`~2.2–2.5s`），并遍历 open `shadowRoot`、`iframe`、CSS `background-image` 及 `::before`/`::after` 图标伪元素，避免异步 SPA 或 Web Components 被误判白屏。
4. **Vitest `jsdom` 与 CDP WebSocket**：`jsdom` 会覆写全局 `WebSocket` 导致回环 CDP 握手失败，`cdp-browser.ts` 须在检测到 `globalThis.window` 时强制回退纯 Node `node:http` RFC 6455 Upgrade 实现。
5. **溢出红框右侧裁剪与深色对比度基线**：溢出节点高亮框宽度须 `Math.min(vw - boxLeft - 2, rect.width)` 防止 `+Npx` 角标被右边缘裁掉；深色主题 `--arkme-accent` 使用 `#2563EB`（对白字对比度 `5.17:1`）满足 WCAG AA。

## 5. 跨端验收检查项

- [x] `jotmo-miniapp audit ./dist --fix --json` 与 `arkme_miniapp_audit` 在无头 4 组视口×主题下能拦截白屏并定位精确横向溢出选择器与深色对比度问题；
- [x] `@senguoyun/jotmo-miniapp` `package.json` 保持 `dependencies: {}`；
- [x] DSH 播放器支持 `375 / 390 / 430` 视口切换、`浅 / 深` 无重载热切换、实时「体验体检」评分、溢出节点红框高亮与「一键让 Arko 修」预填（已完成真浏览器截图验收）；
- [ ] iOS 正常小程序零打扰，白屏 2.5s+1.2s 二次确认后温和浮出「刷新重试 / 让 Arko 修复」，横溢等体检项仅在「改一改」里通过可勾选胶囊脱敏附带。
