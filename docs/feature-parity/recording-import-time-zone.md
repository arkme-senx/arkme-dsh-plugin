# 录音导入来源时区与历史校正边界 v1

> 更新时间：2026-12-03 20:10 (UTC-08:00)

## 产品决策与禁止恢复项

- 文件名中的年月日时分秒是来源地的民用时间，不是 UTC 时间戳。电脑时区不代表录音来源。
- 来源时区、绝对 UTC 毫秒、日历/归档时区是三个独立概念；不得以操作系统 `new Date(y,m,d,h)` 猜来源。
- 普通上传默认来源为通用设置的当前有效时区，允许逐文件覆盖；新批次归档时区取添加文件时的显示设置快照。
- 以后切换电脑/通用设置时区只改变显示，不重解释队列中已确认的 UTC 瞬间或已冻结批次。
- 带 Z/数值偏移的文件名已经表示绝对瞬间；切换来源标签时保留瞬间，不二次加减时差。
- 继续遵守 [recording-import-time.md](./recording-import-time.md)：没有相对当前时间的上限。
- 历史校正只生成逐文件预览；禁止自动全库减 16 小时、按当前显示日期批量改时间或重新上传覆盖。

## UX 与边界

- 上传窗口：来源时区默认值、逐文件时区、确认所选时间与时区、可见日历/归档时区。
- 修改来源时区保留民用时间并重算瞬间；修改带偏移文件的来源标签则保留其绝对瞬间。
- 未识别文件名时间只提供建议值，必须人工确认/编辑；文件修改时间不是录音时间依据。
- 无来源上下文的旧本地队列禁止自动续传，需明确确认；不静默使用重启后电脑/显示时区。
- 旧 Host 中尚未创建 owner 的普通文件任务缺归档时区时暂停；已有 owner 的任务可恢复，不移动其时间。
- DST 缺失时间拒绝导入；重复时间必须选择明确 UTC 偏移。非法日期不得被 Date 自动进位到另一天。
- 真实跨午夜按原始时间跨度跨日；文件的来源日期不代表所有音频片段都属于同一天。
- Unix epoch、格式/内容/大小/时长、权限、账号隔离、重复校验及批次期限保持有效。

## API 与源码锚点

- `src/recording-import-time.ts`：严格 IANA 时区、民用时间候选瞬间、DST 与来源上下文。
- `ArkmeRecordingImportDialog.tsx`：选择/拖入、确认/编辑、持久队列与冻结批次；`ArkmeRecordingFiles.tsx` 编辑沿用明确显示时区。
- `recording-import-journal.ts`：向后兼容可选 `timeContext`；version/sourceTimeZone/archiveTimeZone/basis/wallClock/startAtMillis/offsetMinutes。
- `recording-directory-import.ts`：sourceTimeZone/ archiveTimeZone；无来源时区的朴素文件名返回 time_required，显式 UTC startTimes 不再转换。
- 目录预检冻结来源、归档时区和每条 UTC；确认前改变时区必须重新预检；缺时区的旧预检不得继续。
- SDK/工具 startAtMillis 始终是 UTC 毫秒；可传 timeZone 指定归档（默认 UTC）；目录归档默认来源时区，否则 UTC。
- `recording-tool-import.ts` / `recording-tool-workflow.ts`：工具批次不再读取 Host OS 时区，重试保留既有批次。
- 麦克风从开始录音时保存归档时区；设备 UTC 开始时间使用显示时区编辑（含毫秒/DST 选择），导入请求明确携带归档时区，不改写设备原始 UTC。
- Host job 单独持久保存 timeZone，即使服务器明确不支持 workflow；`state-store.ts` 恢复时不得丢失。
- `recording-import-gateway.ts`：new-session 的 tz_offset 使用 job/批次明确时区；modify-session-start 使用编辑时区。
- Audio API 不变：start_at 为 UTC 毫秒，tz_offset 为该瞬间的归档时区偏移（毫秒）；不得发送民用时间伪时间戳。

## 原生兼容、实测与历史预览

- 原生 v1 upload 严格限制请求头/路径。禁止直接新增 X-Arkme-Time-Zone；会被已安装桌面壳拒绝。
- 沿用 X-Arkme-Import-Batch：正常批次 JSON 不变；无 workflow 用独立 envelope `{kind:"archive-time-zone-v1",timeZone:"Asia/Shanghai"}`。
- 只有键完全匹配的显式 envelope 可作为非批次；损坏/缺字段的普通批次不得降级成非批次上传。
- 本地预览使用端口 3164、已安装桌面登录；云端元数据只读。合成录音仅在本地候选/隔离 mock 边界验证。
- 只读历史扫描 3,628 条；用户确认的 12 月 3 日纯时间文件名 17 份全部匹配旧 LA 解析，比中国来源晚 16h，11 份开始日期错分到 4 日。
- 其他命名/日期不自动判定来源。校正预览保留每份原跨度，记录快照与证据，执行前须再次核对当前值和派生日期数据。
- 真账号 Chrome 实测：选择 China 来源的 23:59:59 文件显示次日 00:00:00 +1；刷新恢复仍保留文件 China 来源，即使窗口默认已回到 LA。候选已移除，未提交云端。
- 最终录音相关复测 873 项全通过；构建与类型检查通过。全量扫描末次目录修订已由独立复测覆盖，历史写入仍为 0。
- 新源码测试、本地 Web、已安装客户端和生产发版必须分别报告；本次未改云端历史数据。

## 跨平台验收清单

- [ ] US OS + China source/display：所有 3 日来源开始时间正确落在中国 3 日。
- [ ] 来源与显示时区不同：UTC 不变；显示跨日符合明确选择，不能误称为数据错误。
- [ ] OS 或通用设置变化、队列恢复/重启、上传重试不重解释已确认瞬间与批次。
- [ ] 无时间文件名需确认；旧队列暂停；Z/偏移不二次换算；非法日期、DST 缺失/重复明确处理。
- [ ] 非整点偏移、30 分钟 DST、跨午夜长录音保持真实跨度；未来时间照常允许。
- [ ] 目录预检/文件选择/拖入/SDK/工具与手动修改都明确时区，原生 v1 whitelist 不变。
- [ ] 历史只有预览，逐条有旧值/建议值/证据，未经授权不写生产。
