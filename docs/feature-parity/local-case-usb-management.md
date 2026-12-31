# 桌面端充电盒与在仓吊坠 USB 管理与升级契约 v6

> 最新编辑时间：2026-12-31 04:32 (UTC-08:00)  
> 关联代码：`src/local-case/{contract,state,uart-client,owner,upgrade-runner}.ts`、`src/local-recorder/{contract,owner,routes,v4-packager,pendant-usb-bridge}.ts`、`src/local-device/{cloud-contract,cloud-device-service,projection}.ts`、`src/client/recordings/{LocalCaseDetail,LocalRecorderEntry,CloudCaseDetail,PendantDetailView}.tsx`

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



## 6. v2 跨端对齐演进（零固件变更 · 云端设备中心 + 高频 USB 控制 + 业务体验隔离）

> 更新时间：2026-12-29  
> 新增关联代码：`src/local-device/{port-lease,cloud-contract,cloud-device-service,projection}.ts`、`src/local-case/{session,wifi-uart,sd-clean-uart}.ts`、`src/host-routes/devices.ts`、`src/client/recordings/{DeviceIcons,BoxUploadPill,UpgradeConfirmDialog,CloudCaseDetail,PendantDetailView,CaseWifiSheet,CaseStorageSheet}.tsx`、`src/client/locales/recorder-devices-en.ts`

- **零自动打开串口与物理端口租约**：
  - 打开「本地设备」弹窗绝不自动打开 CP210x 串口（防止 macOS 打开 CP2102N 触发 ESP32-S3 硬件复位，打断后台 Wi-Fi 上传或手机 BLE OTA）；
  - 全局单一 `LocalUsbPortLease` 规范化 macOS `/dev/tty.*`↔`/dev/cu.*` 与 Windows `COMx`，并在充电盒自身 `FW_BLE_COMMIT` / ROM `otadata` 写前持久化 `pendingCaseVerification` 与跨账号非 PII 物理安全锁；
  - `case.json` 遥测缓存与 `pending-verifications.json` 安全检查点物理分文件存储，账号/环境拒权立即吊销前者而不丢失后者；网络计划失败标记 `plan.stale=true` 且禁止触发升级。
- **云端设备中心与 4 组正交事实投影（Desktop & Web 双端可用）**：
  - 优先读取原子 `/api/v1/device/hardware/inventory`，仅在 HTTP 404/405 时降级 `/get-bound-ls` + `/hardware/list` 并标记 `atomic=false`（禁用整套移除）；`/api/v1/device/case/status` 自动 `<=16` 分批；不调用面向移动端的 `/api/v1/device/firmware/check`；
  - 采用 `ownership` / `observation` / `authorization` / `operation` 四组正交事实 + 纯投影 `projectDeviceCenterOverview()`：跨盒借插吊坠在 Host 内部按完整 16 位序列号裁决唯一物理宿主，保留原属卡片位置并展示「在充电盒 XXXX 中」；`rail="off"` 与物理离盒隔离；受限 USB 卡片严禁与云端卡片合并或回填；
  - 对标 iOS v3.2 实体亲密详情页：**连接/来源头卡（含云端在途上传/OTA 时连线前安全提醒）→「吊坠」实体卡（行内同步进度、待添加收养、借插/他人只充）→ 统一「充电盒」实体卡（头右 4 态自包含液态上传胶囊，严格仅 `queue_total_known===true && 0<=bytes<=total` 算百分比且封顶 99%「保存中…」；Wi-Fi / 存储 / 电量三行，外电隐藏 `%`、零 `mV`、`degraded` 零橙扰）→「关于」卡 → 危险区「移除这套设备」**；
  - 升级前弹窗冻结目标版本、真实包体积（绝不伪造耗时）、版本说明与勿拔线警示；账号级同步设置 `/api/v1/audio/device-sync/settings/{get,set}` 严禁在读取或开关切换时覆盖用户时区。
- **充电盒 USB Wi-Fi 配网与 SD 存储管理**：
  - 全部 USB 写操作复用独占 `LocalUsbPortLease` + 单次 `SingleCaseSerialSession`，写前重验物理 `caseId`、环境、当前账号权限、`!ownershipWiping`、`!otaBusy`、`!pendingCaseVerification`；
  - Wi-Fi 保留合法尾随空格、拒前导空格/逗号/控制符、提示仅支持 2.4GHz 与 4-AP 淘汰、消解 `" (open)"` 后缀歧义、两检确认目标连接且零密码落盘/日志；
  - 存储管理支持 `SET sd_auto_clean on|off` 与 `SD_CLEAN <op_id>` / `STATUS` 单操作持久化对账（断连/重启/`idle` 诚实报「无法确认」绝不自动重提交，0 清理且 `usedBytes > 0` 展示 iOS 原口径说明），严禁暴露格式化 SD 卡或清空全部入口。
- **吊坠 USB 直连分类与老款 V2 加固**：
  - 识别并隔离 MCUboot 恢复端口 `2FE3:0003`（不探测，直接引导手机端处理）；为 `local-recorder/serial.ts` 增加 `open`/`flush`/`write`/`close` 超时保护；
  - 基于 `0x02 INFO` 能力位 + `DEVICE_IDENTITY` 公开版本 + `0x03` 读能力正向实证区分新款加密 V4/LC3 吊坠（`0x08` 保活展示版本/容量与放回充电盒/手机同步引导，绝不视作断连）与老款 V2；老款新导出 WAV 脱敏去掉设备序列号同时保持已有 receipt 身份兼容，支持有界批量导入与日历刷新。

## 7. v3 演进：已绑定吊坠电脑 USB 直连高速同步、投影融合与受控空间释放

> 更新时间：2026-12-30  
> 新增关联代码：`src/local-recorder/{v4-packager,pendant-usb-bridge}.ts`、`src/local-recorder/{contract,owner,routes}.ts`、`src/local-device/{cloud-contract,cloud-device-service,projection}.ts`、`src/client/recordings/{LocalRecorderEntry,CloudCaseDetail,PendantDetailView}.tsx`

- **零开串口即刻融合（杜绝「未在盒中」与底部重复）**：
  - `LocalRecorderOwner.snapshot()` 通过只读 `serial.list()` 暴露 `presentRecorderSerials` 与 `pendantUsbBySerial`（零串口打开）；
  - `projectDeviceCenterOverview()` 按完整 16 位大写序列号将已绑定吊坠与 USB 直连端口精准融合：未在盒且 USB 已插时显示 **`USB 直连`**（或 **`USB 同步中`** / **`USB 上传中`** / **`释放空间中`**）而非「未在盒中」，并从 `overview.directRecorders` 剔除已融合项防止底部重复；他人/未绑定/老款 V2 录音器继续严格隔离在 `directRecorders`。
- **零密钥外泄无状态桥接与三段式托管流**：
  - 通过 `jotmo-device` `/api/v1/device/recorder/usb-bridge/{begin,finish,read-step,control-step}` 在零固件改动下操作 `JW_Recoder v2.5.6`，桌面端永不接触 `PairKey` 或 `(tx_key, rx_key)`；
  - **① 只读本机保全**：严格按 `JW_Station` 顺序执行 `0x11 PREPARE_RETENTION`（单往返 `prepare_retention_continue` 最多 64 步，建立 `retention.ready` 并通过元数据检查点封口半满尾块、不改写历史音频；`status=4` 时按只读路径降级继续）→ `0x10 PREPARE_EXPORT`（支持单往返 `prepare_export_continue` 最多 600 步及 `completed/total` 进度展示）→ `0x14 LIST_BLOCKS`（严格使用 64 位复合键 `(sequence << 32) | physical` 游标与单往返 `list_blocks_continue`）→ 16 块流水线 `0x17 READ_HANDOFF_RAW`（单块 `BUSY` 自动重试、`BAD_BLOCK(7)`/`UNAUTHORIZED(8)` 跳过且永不入可释放集、429 限流自动退避）+ `AKRH` CRC32/JRH1 校验 + 本地 `rawSha256Hex` 断点续传校验，**不自动擦除吊坠**；
  - **② 零转码打包与硬件直传**：`v4-packager.ts` 1:1 对齐 iOS `PendantCapturePackager`（64B `JLC3` / 44B `WAV`、`type=10` 同 boot 最早时间锚点，无锚点绝不伪造本机时间），通过 `/api/v1/device/recorder/upload/*`（`carrier_kind="desktop_usb"`）幂等上传（与充电盒按 `SessionID` 去重），封口后自动进入云端转写与整理；
  - **③ 人工二次确认后台释放空间（R2）**：仅当块内无损坏/未解析页且覆盖的全部 `capture_id` 均收到云端 `complete` 回执时解锁；经前端二次确认弹窗后以后台任务启动（避免满盘 ~1874 块长耗时触发 HTTP/关窗中断），先按 `JW_Recoder v2.5.6` 协议执行 `0x11 PREPARE_RETENTION`（`requireRetention=true`，校验 `volumeId` 未变更）+ `0x10 PREPARE_EXPORT`（否则 `0x13` 会返回 `status=5 BUSY`）；每批 16 块以 4 路并发调用 `POST /verify-reclaim-block`（带 429 退避）获取服务端 `reclaim_tickets`，发送 `0x13` 前检查通道剩余 TTL 及固件 60s `channel_deadline`（40s 主动续签），对冷缓存 16 页协作切片返回的 `status=5` 通过单往返 `reclaim_handoff_continue` 最多重试 512 次（60B 回包走 `unseal_only` 快捷路径）；每批签收成功立即落盘更新 `mirror-manifest.json` 并删本地原始块，随即以 `maintain_batch` / `maintain_batch_continue`（每突发 4~16 帧）驱动 `0x15 MAINTAIN` 擦除+空校验直至 `more=0`，完成后刷新 `0x0A STORAGE` 并支持安全暂停续跑；同时提供「校准设备时间」（`0x0E` 服务端可信时间）。
