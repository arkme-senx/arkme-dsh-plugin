# 桌面端充电盒与在仓吊坠 USB 管理与升级契约 v1

> 更新时间：2026-12-24 17:00 (UTC+08:00)  
> 关联代码：`src/local-case/{contract,state,uart-client,owner,upgrade-runner}.ts`、`src/client/recordings/{LocalCaseDetail,LocalRecorderEntry}.tsx`

## 1. 范围与单向权威事实

桌面端通过本地 USB 串口（CP210x）管理即我充电盒与在仓吊坠，严守以下边界：

- **硬件与协议无差异暴露**：不在 UI 或诊断导出中泄露板型名（`CHARGE_V0_2`/`CHARGE_V1_3`）、分区偏移、NVS 原文、HMAC 密钥、本机绝对路径或 16 位原始吊坠序列号。
- **跨仓 `pendant_key` 哈希契约（与 `jotmo-device` 严格对齐）**：
  - `computeUsbPlanPendantKey(caseId, proofNonce, serial)` 必须使用域前缀 `jotmo-usb-pendant-ref-v1\n` + `${caseId.trim()}\n${proofNonce.trim()}\n${serial.trim().toUpperCase()}` 的 SHA-256 前 16 字节（**32 位小写十六进制**），与 `jotmo-device/gin/compound/firmware_usb.go` `computeUSBPendantKey` 字节级一致，并保留硬编码跨仓 golden vector 回归测试（严禁仅用被测函数自身构造 mock 响应）。
- **跨环境与未授权隔离红线**：
  - 充电盒运行环境（`test`/`production`/`null`）与当前即我登录环境不一致，或云端归属鉴权拒绝（`40301/40302/40303/40306/40100`），或首次未缓存设备网络核验失败时：
    - 绝不向磁盘写入 `case.json` 缓存；
    - 绝不在 UI 或诊断导出中暴露 Wi-Fi SSID、SD 容量、固件版本号或在仓吊坠列表；
    - 通过 `LocalCaseDevice.telemetryRedacted = true` 显式标记受限态，由 UI 诚实展示受限提示，**严禁**伪装为「当前版本未知」「供电状态正常」「较早固件未上报存储卡详情」「0 / 2 未放入吊坠」或「当前未检测到在仓吊坠」。
  - `buildMpIdentitySnapshot()` 仅对应产线保护态的 `DEVICE_IDENTITY` 真实只读身份（有真实版本号与外接供电信息），不设 `telemetryRedacted = true`。

## 2. CP210x 复位冷启动与分时 Mux 扫描收敛

macOS 打开 CP2102N 串口会硬件复位 ESP32-S3，且 `CHARGE_V1_3` 为 2 仓分时 USB Mux：

1. **环境不符首帧早退**：`queryStatusSettled()` 接收 `expectedEnv`（`owner.ts` 与 `upgrade-runner.ts` 均须透传）；首帧 `STATUS` 若 `environment !== expectedEnv`（含 `null`）立刻返回，不浪费后续等待预算。
2. **早启与稳态解耦（`uart-client.ts`）**：
   - `powerUnsettled` / `sdUnsettled`（含 `sd_state="unmounted"`）/ `wifiUnsettled` 仍严格门控于冷启动窗口（`uptimeMs < 3500`，SD 容量采样 `< 6000`），避免已开机无卡盒或老固件空等；
   - `usbUnsettled`（`rail !== 'off' && (usbScanPending || usbSnapshotValid === false || hasUnidentifiedFreshRecorder)`）**不受 `uptimeMs >= 3500` 截断**，在有界预算（默认 `8500ms` + `maxAttempts` 双界限流）内覆盖 `CHARGE_V1_3` 冷启双仓扫描（~4.2–7.5s）及稳态每 10s Mux 轮转切仓（~0.5–3.5s）；
   - 兼容存量 `CHARGE_V0_2`（Hub）冷启早帧：`rail !== 'off' && uptimeMs < 2500 && recorders.length === 0 && usbSnapshotValid !== false` 时继续等过 CH334 枚举窗（~1.3–2.5s）；
   - 追采阶段遇到非 abort / 非断口超时时，回落返回最近一次有效 `STATUS` 而不破坏整次发现/刷新。
3. **扫描未完成态诚实透出**：若超过预算仍 `!isLiveScanComplete(status)`，通过 `LocalCaseDevice.usbScanPending = true`（及诊断导出同名字段）透出，UI 区分在线扫描中与离线缓存待复核（含空列表与部分观测 1/2），不与「真 0 吊坠」混淆。

## 3. 分时 Mux 停泊仓吊坠与 Stage 2 升级前检

- **停泊仓健康语义**：进入 `dockedPendants` 的吊坠已通过 `fresh` 门禁（`usbLive === true || observedAgeS <= 15`）。`CHARGE_V1_3` 扫描完另一仓后，停泊仓健康吊坠的 `usb_live` 天然为 `false`。UI **严禁**以 `!pendant.usbLive` 抢占 `plan.action` 或误标「未检测到触点」；真实接触异常由 `readReason` 展示（不受云端回填版本号遮挡），`blocked_by_case` 需按 `reasonCode`（`case_usb_scan_pending` / `case_pending_verify` / `case_ota_unconfirmed` / 其他）区分提示。
- **Stage 2 刷写前检（`upgrade-runner.ts`）**：
  - 复用 `isLiveScanComplete(st)`，使用可配置预算（默认 `6000ms`，步长 `400ms`）跨过稳态 Mux 切仓窗口；
  - 对多吊坠顺序升级时前一颗刷写（30–90s）或慢速下载导致停泊仓 `observed_age_s > 15` 的目标吊坠：只要完整扫描确认其仍在有效 `recorders` 列表且 `rail !== 'off'`，允许在预算内等刷新或交由 `JW_Station` 的 `recorder_usb_begin_targeted_update_for(serial)` 实切核验（物理缺席时固件在写盘前返回 `E8003`）。

## 4. 已知物理边界

- `CHARGE_V0_2`（Hub）存量固件在 `usb_host_install()` 后立即上报 `usb_snapshot_valid: true`，PC 端冷启 `< 2500ms && recorders.length === 0` 兜底可覆盖 0→1 枚举；若 Hub 双仓先后在 1.8s 与 2.3s 出现，极端情况下可能只采到第 1 颗，点击「刷新状态」即可补齐。

## 5. 桌面端呈现规则（v1.1 单栏仪表盘）

只改呈现、不改上述数据契约。每项事实只在一个位置出现，未观测的事实不得被渲染成“空”或“正常”。

- **布局**：设备切换上移到弹窗标题栏（仅 ≥ 2 台设备时可选择，原生 `select` 透明覆盖保留键盘/读屏）；充电盒与无设备态为单栏仪表盘，仅录音器保留「存储/同步/录音列表」侧栏。Hero 承载名称、连接、固件版本与环境（生产环境为纯文本，测试/待核对为橙色胶囊），右上角仅保留「刷新状态 / 重新连接」。日常主区按使用频率与物理层级自上而下排布：**设备状态 → 在仓吊坠 → 底部「设备维护」（固件更新 + 设备诊断）**，为未来 Wi-Fi 配网、存储清理、吊坠管理等高频能力留出中部空间；有新固件但未开始升级时，固件更新仍留在底部，Hero 版本号旁给出可点击的轻量跳转提示；正在升级、失败、阻塞或 `doNotUnplug` 时，固件更新自动置顶到 Hero 正下方，防止进度条与勿拔线警示被滚出首屏。受限态（`telemetryRedacted`）保留单张受限说明卡与底部「导出诊断」。
- **读取域优先级**：`telemetryRedacted` → 单张受限说明卡（隐藏状态条/固件卡/槽位）；`firmwarePlan.caseReasonCode === 'mp_mobile_ota_required'`（产线身份快照）→ 只显示固件卡（手机 App 更新）与“仅可读取设备身份”说明，隐藏状态条与槽位；`!connected` → 遥测标注「上次连接时的数据」，不回放充电/同步/上传、`pending_verify`、`ownershipWiping` 等实时态，隐藏升级主按钮并以「重新连接」为主操作。
- **固件主按钮**：仅在存在可升级项且已连接时渲染；被 `pending`/解绑清理/`PENDANT_COMMIT_OUTCOME_UNKNOWN` 暂时占用时禁用；升级进行中由步骤条与进度条唯一表达，不再渲染禁用的「正在升级…」。`job.doNotUnplug` 独立驱动勿拔线警示（含 `blocked`），运行中的升级在标题栏全局可见（切换设备后仍可见并可跳回）；任意 `completed` 任务以完成回执呈现。
- **槽位视图**：恒定 2 个物理槽位。`bay ∈ {1,2}` 的吊坠落对应槽并标号；`bay` 缺失/越界/冲突的吊坠按序填空槽且不标号，此时空槽也不标号；`> 2` 颗时追加渲染并显示真实数量。硬件插画只点亮已证明槽位。扫描中未知槽显示「扫描中…/待复核」；`power.rail === 'off'`（固件 `case_status.c` 此时上报 0 颗）显示「槽位未供电」，均不得显示「未放入吊坠」。

