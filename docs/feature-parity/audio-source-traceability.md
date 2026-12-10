# 跨端功能契约：桌面端录音来源追溯、Host 令牌隔离与多源筛选 v1

> 最新编辑时间：2026-12-10 (UTC+08:00)
> 状态：`已完成基线冲突合并与模式 B 闭环收敛，待合入 dev` ｜ 基准提交：`ce3dacdac` ｜ 配套后端：`jotmo-audio@c3314e2`

## 1. 核心产品拍板 & 明确禁止项（DO NOTs）
- **[MUST]** Host 边界严禁泄露原始硬件身份：服务端公开 `Origin` 已前置移除原始 16 位吊坠序列号并对 `origin_key`（`pendant:<shortHash12>` / `client:<platform>:uid:<shortHash12>`）单向哈希；Node Host 在此之上进一步对下发到 Browser/Tool/SDK 的 `originKey` 做绑定 `(environment, viewerUserId)` 的 SIV 风格 AES-256-GCM 纵深加密并做规范 base64url 校验；吊坠仅下发碰撞安全的 `shortSuffix`（2→4→6→8 步进）。
- **[MUST]** 直录与导入严格解耦：本机回环桌面直录上报 `pc_direct` + `deriveDesktopDeviceUid`；远程浏览器直录仅上报 `{platform:'desktop', upload_channel:'pc_direct'}`（**禁止泄露宿主机名/UID**）；手动/目录/工具导入仅上报 `pcImportChannelDevice(sourceTag)`（**禁止附带电脑硬件信息**）。
- **[DO NOT]** 当 Host 已在 `/new-session` 写入 `recording_device`（`hostOwnsDevice`）时，保存 `upload_location` 不得重复发送浏览器侧 `recording_device`，避免改名冲突；因此**线上必须先 100% 全量发布 `jotmo-audio` 再发桌面端**。
- **[DO NOT]** 视觉符号与说话人实心圆点正交：来源微图标统一线性描边（`fill="none"`），`manual_import` 与 `legacy_unknown` 使用中性色，多源切换不得出现全空白页（反空白规则：取消最后一个可见来源自动复位为全部可见）。

## 2. 关键交互口径与边界条件
- **单源 vs 多源展示与视觉降噪**：
  - 单源日期仅在日期栏右侧展示安静胶囊 `SingleOriginHeaderPill`（零行内噪声）；多源日期展示 `RecordingOriginBar` 图例筛选条（内联最多 5 项 + 溢出菜单、支持单选/仅看/复位）与行内 `TranscriptOriginBadge`（共享单实例浮层）。
  - **有效单源自动隐藏行内标记**（`shouldShowInlineOriginBadges`）：无论自然单源还是用户手动点击隐藏其它来源后只剩 1 个来源，转写气泡内 `[09]` 徽标与切换分割线自动隐藏，文件列表亦自动隐藏匹配该单一来源的重复行内芯片。
  - **一键隐藏全部来源标识**：页签栏右侧与 `RecordingOriginBar` 均提供持久化的「来源标识显示/隐藏」开关（`arkme:recording-origin-indicators`）；关闭时隐藏顶部来源条、单源胶囊、所有行内徽标与分割线，并**自动复位已激活的来源筛选**，防止隐形过滤遮蔽录音。
- **音频文件列表信息架构**：硬件采集与直录无自定义文件名（含空名、`长录音...`、`即我录音-...`）时以起止时间段为主标题（跨分钟 `15:49–20:14`、同分钟精确到秒 `17:41:48–17:41:56`）配来源芯片与可读时长（`4小时24分` / `<1秒`），`<1秒` 误触片段按时间顺序保留并弱化视觉权重；外部导入保留原始文件名；不呈现底层分片/段数。
- **跨天与定位保护**：`useRecordingOriginFilter` 在 `dayScope` 变化时立即重置旧筛选防止 `Day 1 -> Day 2 -> Day 1` 复活；实体定位 `locateEntity` 在 `await filteredPages.through(...)` 返回后重读 `originSpeakerSyncRef.current`，仅在仍处于排除或服务端分页缺失时复位来源筛选并提示。
- **国际化口径**：`localizedOriginDisplayName` 仅对无 `hasCustomAlias` 的后端默认文案（`吊坠 {v0}`、`录音吊坠`、`录音硬件`、`电脑麦克风`、`手机麦克风`、`PC 手动上传`、`手机手动导入`、`手动上传`、`客户端录音`）走 `tr()` 翻译，用户自定义别名与 `sourceTag` 原样保留。

## 3. 关键源码锚点
- Host 加密/归属/写入：`src/recording-origin.ts`、`src/recording-device.ts`、`src/services/recording-service.ts`、`src/services/recording-import-gateway.ts`、`src/state-store.ts`
- 客户端筛选与展示：`src/client/recordings/useRecordingOriginFilter.ts`、`src/client/recordings/recording-origin-presentation.ts`、`src/client/recordings/RecordingOriginBadge.tsx`、`src/client/recordings/RecordingOriginBar.tsx`、`src/client/recordings/RecordingSnapshotDialog.tsx`、`src/client/ArkmeRecordingSurface.tsx`、`src/client/locales/en.ts`
- 回归测试：`tests/recording-origin.test.ts`、`tests/recording-origin-ui.test.tsx`、`tests/recording-snapshot-outbox.test.ts`、`tests/recording-snapshot-service.test.ts`

## 4. 实测与评审已踩坑清单（Gotchas）
1. **重复词条覆盖**：`src/client/locales/en.ts` 尾部追加词条时须避免与既有 `来源`、`全部` 重键。
2. **老后端降级**：`buildRawOriginCatalog` 仅服务于未返回 `origins` 的老后端，上线配套新后端走服务端 `recordingorigin.Catalog`。
3. **发布与回滚顺序**：新桌面端上线后禁止单独回滚 `jotmo-audio`（否则桌面直录仅在 `/new-session` 发送 `recording_device` 会在老后端丢失，需先回滚桌面端）。

## 5. 最小验收清单
- [ ] `pnpm run typecheck`、`typecheck:harness-host`、Vitest 全部录音来源/快照/导入套件与离线 `.tgz` SDK 校验通过。
- [ ] `README.md`、`package.json`、`pnpm-lock.yaml` 保持 0 diff；中英文下所有默认来源名称与提示词条完整无漏翻。

## 6. 2026-12-09 基线合并约束
- 保留基线权威 `speaker_identity` / `speaker_edit` 校验、概览元数据补全、失败自愈及双向直跳；来源标识同时投影到有说话人身份与旧数据降级的概览分支。
- 时间轴沿用基线按时间区间分桶，桶内合并所有来源；旧后端时间切片降级的每一页继续携带来源筛选条件。
