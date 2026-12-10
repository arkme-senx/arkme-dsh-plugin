# 桌面端小程序自适应宽屏布局契约与避坑清单 v1

> 最新编辑时间：2026-12-09 03:00 (UTC+08:00)

## 1. 产品拍板与明确禁止/已下线项（DO NOTs）

- **唯一最小跨端契约**：在 `manifest.json#display` 新增可选字段 `layout?: 'compact' | 'responsive'`（缺省等价 `'compact'`）。不新增 `desktop.*` / `min_width` / `preferred_width` 等冗余桌面专属字段，保持全端（Desktop / iPad / 折叠屏 / Web）统一语义。
- **严禁强行改造存量旧小程序**：未声明 `layout: "responsive"` 的历史小程序默认保持紧凑竖屏容器（若声明 `display.orientation: "landscape"`，则桌面端紧凑模式自动采用横向紧凑画幅而非硬锁竖屏）。**严禁**对旧应用强行注入 `body { max-width: ... }` 覆盖 CSS。
- **用户手动尝鲜宽屏与一键升级**：存量紧凑小程序在桌面端仍提供「尝试宽屏」按钮；切入后顶部展示温和提示条，提供「恢复紧凑视图」与「让 Arko 升级宽屏」（仅预填升级提示，**严禁**自动发送消息或直接改写代码）。
- **单 iframe 无损缩放铁律**：`ArkmeMiniAppPlayerModal` 在「紧凑 / 宽屏 / 全屏」以及开发预览宽度切换时，**必须保持 iframe `key={`${session.sessionId}-${reloadSeq}`}` 稳定不变**，仅调整容器尺寸与 CSS 属性，严禁重载 iframe 导致表单输入、滚动位置或内存态丢失。
- **双模式容器分流**：云端已发布小程序（`sourceKind === 'cloud'`）默认消费体验模式（纯净容器，默认收起 375/390/430 手机仿真条与开发诊断栏，通过「开发预览」一键展开）；本地调试小程序（`sourceKind === 'local'`）默认展开开发预览栏。
- **iOS 15.5+ 样式安全红线**：`arkme-ui.css` 的响应式原语（`.arkme-container` / `.arkme-prose` / `.arkme-canvas` / `.arkme-kpi-grid` / `.arkme-grid` / `.arkme-split` / `.arkme-split-equal` / `.arkme-toolbar`）统一封装在 `@layer arkme-ui` + `:where(...)` 零权重选择器内，仅用标准 Flexbox/Grid + `@media (min-width: 768px)`，**严禁**使用 `@container`、`:has()`、`@scope`、`color-mix()`。
- **独立 Electron 窗口延后**：本期在现有 DSH 模态容器内完成自适应宽屏体验，独立 Electron 多窗口容器留待 Phase 3（`arkme-dsh-client`）另行立项。

## 2. 关键交互口径与视觉边界

- **尺寸档位策略（`src/client/miniapp-player-layout.ts`）**：
  - `responsive` 应用桌面端默认 `wide`（目标宽 `min(1120px, viewportW - 48px)`，高 `min(820px, viewportH - 48px)`）；
  - `compact` 竖屏应用默认 `390px` 紧凑画幅；`orientation: "landscape"` 紧凑应用默认 `760×430` 横屏画幅；
  - `maximized` 铺满视口（留 `24px` 安全边距）；
  - 宽屏与全屏下移除手机外壳拟物圆角与窄屏仿真条，消费模式下呈现清爽桌面应用框；
  - `arkme-ui.js` 在 `@media (min-width: 640px)` 且 `:root[data-arkme-layout-mode="responsive"]` 或 `:root[data-arkme-size-class="expanded"]` 时，降级确认框自动切换居中浮窗（`max-width: 440px`），窄屏保持底部抽屉。
- **单一事实来源（iframe Layout Adapter）**：
  - 桥脚本（`desktop-runtime.ts`）内直接通过 `ResizeObserver` + `window.resize`（rAF 合并、同值去重、`pagehide/unload` 释放）维护 `:root` 属性 `data-arkme-host="desktop"`、`data-arkme-layout-mode`、`data-arkme-size-class`（`<640 compact` / `640..1023 medium` / `>=1024 expanded`）、`data-arkme-size-mode` 与 `--arkme-viewport-width/height`；
  - 同源驱动 `mp.device.getInfo()`、`mp.device.getLayout()`、`mp.ui.setOrientation()` 及 `layout.changed` 事件，并向父容器回传 `__arkme_miniapp_layout_metrics__`（带单调 `layoutGen`），父容器实时体检丢弃过期代次采样，避免缩放过渡帧误报横向溢出。

## 3. 后端接口契约与本仓源码锚点

- `manifest.json#display.layout`: `'compact' | 'responsive'`（与 `jotmo-extension-publish` 严格校验及 `jotmo-camellia` `responsive_layout_v1` journal 标记一致）。
- 可选平台能力 ID：`responsive_layout_v1`（`Tier: optional`，不阻断旧版发布，仅在自动体检 `capabilityHints` 呈现可选升级建议）。
- 核心源码锚点：
  - `src/miniapps/types.ts`、`src/miniapps/validator.ts`
  - `src/miniapps/native-ui/arkme-ui.css`、`src/miniapps/native-ui/arkme-ui.js`（及 `native-ui.generated.ts`）
  - `src/miniapps/desktop-runtime.ts`、`src/miniapps/openapi-sync.ts`、`src/miniapps/sdk-types.generated.d.ts`、`src/miniapps/sdk-runtime.ts`
  - `src/client/miniapp-player-layout.ts`、`src/client/ArkmeMiniAppPlayerModal.tsx`
  - `src/miniapps/audit.ts`、`src/miniapps/blueprints.ts`、`src/miniapps/arko-skill.ts`、`src/miniapps/external-skill.ts`

## 4. 实测与评审已踩坑清单（Gotchas）

- **上线发布顺序铁律**：`jotmo-extension-publish` 开启了严格 JSON 校验（`DisallowUnknownFields`），**必须先发布 `jotmo-extension-publish`**，再发布 `jotmo-camellia` 与桌面端插件，防止新声明 `display.layout` 发布报未知字段错误。
- **`sdk-types.generated.d.ts` 同步校验**：`tests/miniapp-room.test.ts` 强断言 `sdk-types.generated.d.ts` 与 `openapi-sync.ts` 逐字符一致，新增 `mp.device.getInfo/getLayout`、`mp.ui.setOrientation`、`layout.changed` 必须双侧同步更新。
- **`audit.ts` 无头宽屏体检**：`1080×760` 宽屏 pass 必须传 `Emulation.setDeviceMetricsOverride({ mobile: false })` 与 `__audit_host=desktop`，否则媒体查询和 `data-arkme-host` 仍按移动端模拟。
- **`--static-only` 透明告知**：当声明了 `layout: "responsive"` 却跳过了无头浏览器体检时，输出 `info` 级别 `responsive_wide_runtime_unverified`，不误报为已通过宽屏实测。

## 5. 跨端验收检查项

- [ ] `responsive` 小程序（如 `insight-dashboard` / `ledger-list` / `ai-utility`）桌面端打开自动展开宽屏并呈现多栏布局。
- [ ] 切换「紧凑 / 宽屏 / 全屏」时 iframe 不刷新，输入框草稿与内存态 100% 保留，`layout.changed` 准确触发。
- [ ] 旧 `compact` 小程序默认保持紧凑竖屏，点击「尝试宽屏」展示温和提示条，支持一键恢复或预填「让 Arko 升级宽屏」。
- [ ] 无头体检对 `responsive` 小程序自动执行 6 组视口（375/390/1080 × 浅/深）及 `390→1080→390` 状态保活缩放校验。
