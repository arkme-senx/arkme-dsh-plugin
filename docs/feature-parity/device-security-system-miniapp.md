# 桌面端「登录设备管理」接入官方系统小程序 `account-devices` 契约 v1

> 最新编辑时间：2026-12-23 05:18 (UTC-08:00)

本契约对齐 iOS `docs/feature-parity/device-security-system-miniapp.md`（v9），沉淀桌面端（`arkme-dsh-plugin`）将左下角头像菜单「登录设备管理」迁移为调用纯云端官方系统小程序 `account-devices` 的架构边界、安全门禁与避坑清单。

## 1. 产品拍板与负向红线（DO NOTs）

1. **移除桌面端自绘设备管理弹窗，统一调用官方系统小程序 `account-devices`**：
   - 左下角头像菜单 `LoginDeviceEntry` 仅保留轻量汇总行（读 `account.devices.summary` → `/api/v1/login-devices/summary`，显示交互式设备数 `已在{count}台设备上登录` 或默认 `登录设备管理`），点击直接通过 `arkmeUi.openMiniApp({ systemSlug: 'account-devices', launchSource: 'avatar_menu', launchParams: { tab: 'devices', entry: 'settings' }, accountKey })` 走既有独立小程序窗口 / 模态框承载链路，零改 `arkme-dsh-client`。
   - **禁止**在桌面端维护第二套自绘设备管理弹窗 UI（已彻底移除旧 `ArkmeLoginDevices` 弹窗组件、`login-devices.css` 与冗余翻译）；同时保留 `LoginDevicesService`、`account.devices`、`sdk.loginDevices` 与 `tools/business/account/login-devices.ts` 公开契约不受影响。
2. **Ed25519 信任层验签与 `system:*` 零越权硬门禁**：
   - `verifyMiniAppResolutionSignature` 严格按 Go `SigningEnvelope` `omitempty` 规则在 `trust_tier="system" && system_slug != ""` 时将 `trust_tier`、`system_slug` 纳入 canonical JSON 验签（`trust_tier="official"` 仅纳入 `trust_tier`；社区包保持 9 字段兼容），同时校验解压后 `manifest.json` 的 `manifest_sha256`。
   - **禁止**仅凭 manifest、固定 `extension_id` 或未验签响应字段授予系统身份；普通社区包及本地未签名包（`openLocal`）若声明 `system:*` scope 一律拒绝打开。
   - **密钥隔离**：PROD 永不信任 `test-sys-ed25519-*` / `test-off-ed25519-*` 等 TEST 密钥。
   - 仅验签通过的 `trust_tier="system"` 云端小程序自动授予声明权限（免多余授权确认墙）、注入 `window.mp.systemAccount` 并在每次 `handleBridgeCall` 复核 `session.trustTier === 'system'`、授权状态与当前登录用户 ID。
3. **敏感写操作宿主权威解析 + 不可伪造原生确认**：
   - 全部 6 个写操作（`controlDesktop`、`logoutDevice`、`logoutDevicesBatch`、`forgetDevice`、`forgetDevicesBatch`、`revokeExternalCredential`）必经宿主先拉取权威快照（`/overview`、`/trusted`、`api-key/list`、`oauth/grants/list`）解析真实设备名与 `session_ref`/`revision`，生成绑定 `(sessionId, userId, method, canonicalParamsHash, preparedAction)` 的单次消费 `confirmationToken` 弹出宿主原生确认框；禁止信任小程序自报 `device_name` 或透传裸 `client_id`。
   - `jotmo-backend` 的 `/api/v1/login-devices/{logout,forget}` 必须提交完整 `devices.Mutation { client_id, session_ref, revision, request_id }`；当前设备退出走 `/api/v1/auth/logout` + `service.logout()` 并立即刷新 `arkmeAuthStore`；当前电脑锁屏走原生 `service.lockDevice()`。
   - 独立窗口内调用 `openFileTransfer` 无跨窗导航 IPC 时必须返回显式 `not_supported` 提示，**严禁**返回假成功；模态框内直接打开「发给自己」并关闭模态框。
4. **单连接复用防循环**：`ArkmeMiniAppPlayerModal` 订阅既有 `subscribeLoginDeviceChanges`（复用 `DeviceLockService` 单条 `DeviceControlRealtime`）并 500ms 去抖推送 `device_control.changed`；`mp.surface.refresh` 走独立通道 `publishLoginDeviceSurfaceRefresh` 刷新头像菜单计数，绝不回流触发 `device_control.changed`。

## 2. 核心源码锚点

- `src/extensions/trusted-signing-keys.ts`（PROD/TEST 隔离官方与系统公钥环）
- `src/miniapps/system-account-host-bridge.ts`（`mp.systemAccount.*` 12 项宿主桥接、快照归一化、批量并发与 OAuth 204/裸 JSON 适配）
- `src/miniapps/desktop-runtime.ts`（`trust_tier`/`system_slug` 验签、`openCloud({ systemSlug })`、自动授权与每调用门禁）
- `src/services/login-devices-service.ts`、`src/services/device-lock-service.ts`、`src/arkme-service.ts`
- `src/host-api.ts`（`account.devices.summary` 同源守卫、`miniapps.desktop.open` 支持 `systemSlug`）、`src/index.ts`、`src/standalone-core.ts`
- `src/client/{ArkmeLoginDevices,ArkmeProductNavigation,ArkmeMiniAppPlayerHost,ArkmeMiniAppPlayerModal,miniapp-window,ui-controller,login-device-events}.ts(x)`

## 3. 验收检查项

- [ ] 左下角点击头像弹出菜单展示轻量设备入口（实时交互式设备数或默认「登录设备管理」），点击直开云端 `account-devices` 官方小程序且无多余授权确认墙、重复点击聚焦已有窗口。
- [ ] 小程序 3 Tab（登录设备 / AI 与外部授权 / 登录日志）数据完整真实；单机/批量下线、移除可信设备、锁屏、吊销 API Key / OAuth（204）均触发宿主原生确认弹窗且操作后入口计数同步刷新。
- [ ] `tests/miniapps/system-account-devices.test.ts`、`tests/login-devices-ui.test.tsx`、`tests/login-devices-host-api.test.ts`、`tests/service-architecture.test.ts`、构建与 `arkme-gh preflight` 全绿。
