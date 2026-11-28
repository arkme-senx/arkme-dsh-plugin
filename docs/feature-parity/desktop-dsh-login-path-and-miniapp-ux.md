# 桌面端 DSH 工具链 PATH、小程序体验与发布审核状态直出契约 v1

> 最新编辑时间：2026-11-27 21:24 (UTC-08:00)

## 1. 产品拍板与禁止项（DO NOTs）

- **严禁在桌面冷启动或安装阶段探测登录 Shell `PATH`**：`standalone-core.ts` 与 Electron 冷启动路径与 DeepSeek Harness 保持完全解耦；`PATH` 补齐只允许在真正加载/启动 DSH 运行时（`arkme-dsh-plugin/src/index.ts` 与 `arkme-dsh-client/src/harness-supervisor.ts:launch`）时执行。
- **严禁把内置 `harness/node_modules/.bin` 排在用户工具链之前**：内置 `node` shim 会以 `ELECTRON_RUN_AS_NODE=1` 包装 Electron，若排在前面会破坏用户本机 `npm`/`npx`（`#!/usr/bin/env node`）。POSIX 固定顺序：`用户登录 Shell 目录 → 常见工具链兜底目录 → 系统目录(/usr/bin 等) → 内置 harness/node_modules/.bin 置尾`。
- **严禁未通过终态审核就向用户宣称「已私有上架」或抢先打开本地预览**：`MiniAppPublishClient.publishDirectory` 遇 HTTP 202 `validating/running` 必须轮询至终态（`published` / `audit_rejected` / `rejected`），仅在 `status === 'published'` 时允许 `openLocal` 并返回已上架成功文案。
- **严禁将未过审/校验失败/停用记录伪装为「已发布」**：Marketplace `我的扩展` 卡片与详情弹窗必须直出真实状态徽章与原因，隐藏「体验」「编辑」，保留「删除」（审核中提供「刷新状态」）。

## 2. 关键交互口径与视觉边界

- **桌面端小程序「体验」**：`standalone-core.ts` 将 `miniapps.*` 转发给 DSH 并附 `x-arkme-frame-ancestor-origin: http://127.0.0.1:<port>`；DSH `host-api.ts` 仅接受 loopback origin 注册到 `ArkmeDesktopMiniAppRuntime` 的 CSP `frame-ancestors`；DSH 未就绪时明确返回 `503 dsh-engine-not-ready`。
- **所有扩展展示创建/更新时间**：Marketplace 4 个 Tab（发现、已安装、我的扩展、更新）优先展示 `更新于 YYYY-MM-DD HH:mm`（当 `updated_at > created_at`），否则 `创建于 YYYY-MM-DD HH:mm`（hover tooltip 同时给出创建与更新时间；已安装本地无云端时间时回退 `安装于`）；详情弹窗同时展示「创建时间」与「更新时间」。
- **旧版可用 + 新版失败**：保留旧版（如 `v1.0.0`）的「体验」能力，同时在卡片内直出新版（如 `v1.0.1`）审核未通过/审核中提示条。
- **编辑可见性保护**：`ArkmeExtensionEditDialog` 对小程序（须走移动端上架审核）及尚无可用版本的扩展禁用「公开」选项并给出说明。

## 3. 核心源码锚点

- `arkme-dsh-plugin`：`src/login-shell-path.ts`、`src/index.ts`、`src/standalone-core.ts`、`src/host-api.ts`、`src/miniapps/desktop-runtime.ts`、`src/miniapps/publisher.ts`、`src/tools/miniapps/index.ts`、`src/client/my-extension-model.ts`、`src/client/ArkmeMarketplace.tsx`、`src/client/ArkmeExtensionEditDialog.tsx`
- `arkme-dsh-client`：`src/login-shell-path.ts`、`src/harness-supervisor.ts`、`src/main.ts`

## 4. 实测避坑清单（Gotchas）

- **协议相对 URL 陷阱**：`standalone-core.ts` `proxyHttpRequest` / `proxyUpgradeRequest` 必须先归一化 `req.url` 去掉重复前导斜杠，避免 `//arkme-self/api` 被 `new URL` 解析为外域 host 报 502。
- **向后兼容 `formatMarketplaceDate`**：保持既有 `formatMarketplaceDate`（`YYYY/MM/DD`）不破坏老单测，新增 `formatMarketplaceDateTime`（24h `YYYY-MM-DD HH:mm`）与 `formatExtensionTimeMeta`。
- **Windows `Path` 大小写兼容**：宿主层 `withBundledPackageManagerEnvironment` 在 Windows 保持前置行为，仅 POSIX 走 `appendBundledBin: true`。

## 5. 跨端验收检查项

- [ ] macOS GUI 启动后 DSH `bash` 能找到用户真实 `node`/`npm`，且冷启动阶段零探测；
- [ ] `standalone-core` 模式下点击小程序「体验」可正常转发加载且 iframe 不被 CSP 拦截；
- [ ] 4 个市集 Tab 与详情弹窗均展示时间；8 类异常发布态直出徽章/原因且禁用误导按钮。
