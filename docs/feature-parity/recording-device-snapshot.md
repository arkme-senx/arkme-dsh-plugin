# 桌面端录音设备状态快照与详情白名单隔离（Phase 1）跨端契约 v1

> 后端权威契约：`jotmo-audio/docs/feature-parity/recording-device-snapshot.md`
> 源码锚点：`src/recording-snapshot.ts`、`src/recording-origin-shared.ts`、`src/recording-origin.ts`、`src/services/recording-service.ts`、`src/client/recordings/RecordingSnapshotDialog.tsx`

## 1. 架构与安全红线

1. **严格出站白名单投影（彻底移除 `...rest` 透传）**：`RecordingService.recordingSnapshot` 通过 `projectWhitelistedRecordingSnapshot` 逐字段校验并投影顶层字段、`upload_location`、`capture_telemetry` 与 `continuous_recording`，禁止任何未知字段、原始 `recorder_id`、原始电压 `mV` 或分段序号跨入 Browser/Renderer。
2. **修复历史跨端缺口 `mobile_ble`**：在 `ArkmeRecordingUploadChannel`、`UPLOAD_CHANNELS`、`OUTBOUND_RECORDING_DEVICE_CHANNELS` 及 `originUploadChannelLabel` 中补齐 `'mobile_ble'`（「手机蓝牙同步」），避免手机蓝牙同步录音的 `origin` 在桌面端被丢弃。
3. **Phase 1 范围与展示口径（100% 对齐 iOS）**：
   - 不新增桌面端 14 天佩戴历史弹窗。
   - 手机蓝牙同步片段（`capture_telemetry.is_window_slice === true` 或 `origin.uploadChannel === 'mobile_ble'`）一律在 Host 投影层收口为 `{ is_window_slice: true }`，详情弹窗仅展示「手机蓝牙同步片段」说明，绝不展示电量与剩余空间。
   - 充电盒同步完整录音展示：音频大小（1024 进制，`0 B` 显式展示）、录音电量（双向/单边 + 低电量标注，零 `mV`）、录音结束剩余空间（`0 B` 显式展示、`undefined` 隐藏）、四态结束状态白名单、连续录音摘要（`is_final` 区分「本次连续录音」/「截至本段连续录音」，零段号）。
