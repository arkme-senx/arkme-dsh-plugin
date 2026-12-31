# 桌面端「我的设备」官方系统小程序（`system_slug="hardware-devices"`）并行验证契约 v1

> 最新编辑时间：2026-12-31 02:15 (UTC-08:00)

本契约定义桌面端（`arkme-dsh-plugin`）在 Phase 1 零删除既有「录音板块 → 本地设备」功能前提下，为官方个人硬件系统小程序（`system_slug="hardware-devices"`、`scope="system:hardware.devices"`、`min_bridge_version="2.17.0"`）提供的薄语义宿主桥与可逆并行验证入口。

## 1. DO NOTs（安全与物理防变砖红线）
- **零自动开 CP210x 串口**：`mp.systemHardware.getSnapshot({ probe_usb: false })` 严禁自动打开 CP2102N 串口，仅在用户显式点击「查找本地 USB」触发 `probe_usb: true` / `usb.probe` 时经唯一共享 `LocalUsbPortLease` 探测。
- **严守 `telemetryRedacted`**：跨环境或归属受限设备必须隐藏 Wi-Fi SSID、SD 容量、固件版本号与在仓吊坠列表，严禁在桥接 DTO 中回填。
- **常驻安全横幅留原生**：折叠态 3s 被动「升级中请勿拔线」安全横幅及后台升级任务继续由原生 `LocalRecorderEntry` + `LocalCaseOwner` 持有；关闭小程序面板绝不中断刷机或清理。
- **封闭语义白名单**：`mp.systemHardware.*` 仅对 `trust_tier=="system" && system_slug=="hardware-devices"` 放行，严禁透传裸串口写、原始密钥或未注册动作。

## 2. 核心源码锚点
- 宿主桥接：`src/miniapps/system-hardware-host-bridge.ts`、`src/miniapps/desktop-runtime/{bridge-dispatch,bridge-script,open-policy,types}.ts`、`src/miniapps/desktop-runtime.ts`、`src/platform-runtime-factory.ts`
- Phase 1 并行宿主：`src/client/hardware-devices-miniapp-pref.ts`、`src/client/recordings/HardwareDevicesMiniAppPanel.tsx`、`src/client/recordings/LocalRecorderEntry.tsx`、`src/client/use-scoped-miniapp-workspace.ts`
- 单测：`tests/miniapps/hardware-devices-system-miniapp.test.ts`
