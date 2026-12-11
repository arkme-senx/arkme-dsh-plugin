# 跨端功能契约：桌面端录音设备续航与快照呈现（Host 身份隔离与双轨解耦） v1

> 最新编辑时间：2026-12-12 01:45 (UTC+08:00)
> 状态：`已完成 Host 边界隔离、Track-A 去固件耦合与独立深审收敛，待第 2 轮测试服复验` ｜ 基准分支：`agy/c20261210-recording-device-snapshot` ｜ 配套后端：`jotmo-audio`、`jotmo-device`

## 1. 核心产品拍板 & 明确禁止项（DO NOTs）
- **[MUST] 轨道 A（用户体验）与轨道 B（技术诊断）严格解耦**：桌面插件仅呈现轨道 A 录音快照（音频大小、录制电量百分比、录制结束时可录音空间、温和结束方式、连续佩戴多段摘要）与「佩戴与续航记录」只读聚类弹窗；绝不暴露裸 `mV`、掉电斜率、NAND/BLE 计数或工程固件版本号（`firmware_version`）。
- **[MUST] Node Host 硬件身份与内部 ID 强隔离**：
  - `recordings.wear-sessions.list` 严禁将 `jotmo-audio` 返回的完整 16-hex `recorder_id`、裸 MongoDB `session_ids` 或 `firmware_version` 透传到 Browser/Tool/SDK 层。
  - Host 侧对去重后的唯一吊坠序列号复用 `computePendantShortSuffixMap`（`4 → 6 → 8` 碰撞步进，封顶 8 位）生成 `recorder_suffix`，并基于账号与环境绑定的 HMAC 密钥（`recordingRefKey('arkme-recording-wear-cycle-v1')`）派生稳定、与分段列表解耦的不透明 `cycle_id`（`wear-cycle-v1.<hmac24>`）供前端列表 `key` 使用。
  - `sanitizeRecordingDevicePayload` 在入站与出站双侧均剥离 `firmware_version`、`device_uid` 及未知字段；录音详情弹窗保留 `audio-source-traceability` 既有的本人已校验 `SN` 展示。
- **[DO NOT] 严禁虚构 0% 或吞掉合法 0 B**：无快照的历史录音缺省电量/剩余空间保持 `undefined` 并隐藏对应行；服务端显式返回 `remaining_storage_bytes === 0` 时准确渲染 `0 B`。
- **[DO NOT] 共享副本与非硬件录音隔离**：仅当 `data?.ingest_origin === 2` 时渲染 `capture_telemetry` 与 `wear_context`；共享副本由服务端与前端双层抑制，零发送者硬件信息泄露。

## 2. 关键交互口径与边界条件
- **录音详情弹窗（`RecordingSnapshotDialog`）**：硬件录音展示音频大小、录制电量（`start% → end%`）、可录音空间（录制结束时）、温和结束方式与所属连续佩戴（仅 `segment_count > 1` 时展示 `第 X/Y 段 · 共 时长 · 电量`）；设备行沿用 `#1616` 来源投影与本人 `SN`，不拼接固件版本。
- **佩戴与续航记录弹窗（`DeviceWearSessionsDialog`）**：入口位于 `ArkmeRecordingFiles` 音频文件列表右上角（登录态守卫 `accountKey`），固定展示近 14 天全部录音硬件聚类；单卡片展示起止时间、总时长、录制电量、音频大小、可录音空间（录制结束时）、结束方式、段数与碰撞安全尾号（`吊坠 {sn}`）。
- **截断与空态口径**：当 `truncated === true` 且 `sessions.length === 0` 时展示克制截断提示（`记录较多，仅展示最近部分`），不误报 `暂无佩戴与续航记录`；有列表且截断时在底部展示同文案；请求失败保留原位「重试」按钮。
- **账号切换防护**：`RecordingService.deviceWearSessions` 在请求前、收到上游响应后、派生 `wearKey` 后均校验 `accountKey` 与当前登录 `userId`，不一致即抛 `account-changed`（409）。

## 3. 关键源码锚点
- 契约与纯格式化：`src/recording-snapshot.ts`（`DeviceWearSession`、`recordingByteSizeLabel`、`recordingBatteryRangeLabel`、`recordingCaptureEndStatusLabel`）
- Host 服务与边界脱敏：`src/services/recording-service.ts`（`sanitizeRecordingDevicePayload`、`deviceWearSessions`、`parseRawDeviceWearSession`）、`src/host-api.ts`、`src/types.ts`、`src/arkme-service.ts`
- 客户端弹窗与本地化：`src/client/recordings/RecordingSnapshotDialog.tsx`、`src/client/recordings/DeviceWearSessionsDialog.tsx`、`src/client/recordings/ArkmeRecordingFiles.tsx`、`src/client/locales/en.ts`
- 回归测试：`tests/recording-device-label.test.ts`、`tests/recording-snapshot-service.test.ts`、`tests/recording-snapshot-wear-ui.test.tsx`

## 4. 实测与独立深审已踩坑清单（Gotchas）
1. **Host 边界误透传裸 `recorder_id` / `session_ids`**：必须由 Host 投影为 `cycle_id`（HMAC）+ `recorder_suffix`（`computePendantShortSuffixMap` 去重后计算，避免同吊坠多条周期自撞升宽），严禁把 16-hex 序列号或 Mongo ObjectID 暴露给渲染层。
2. **Track-A 误拼工程固件版本号**：详情弹窗与佩戴卡片均不得拼接 `v2.x.x`，`sanitizeRecordingDevicePayload` 出站白名单同步剥离 `firmware_version`。
3. **空列表截断误报无记录**：当后端扫描窗口边界裁切导致 `sessions: []` 且 `truncated: true` 时，UI 必须优先展示截断提示而非「暂无记录」。

## 5. 最小验收清单
- [ ] `pnpm run typecheck`、`pnpm run build` 与 Vitest（`recording-device-label` / `recording-snapshot-service` / `recording-snapshot-wear-ui` / `recording-day-files-ui` / `service-architecture`）全绿。
- [ ] `deviceWearSessions` 序列化输出零 16-hex `recorder_id`、零 `session_ids`、零 `firmware_version`、零 `mV`；双吊坠后 4 位碰撞自动扩至 6 位，单吊坠多周期保持 4 位。
- [ ] 本地 Web 预览对接测试服账号验证 `RecordingSnapshotDialog` 与 `DeviceWearSessionsDialog` 真实渲染与零 Console/Network 报错。
