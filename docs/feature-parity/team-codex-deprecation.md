# 桌面端旧版「Codex 同步（`team-codex`）」下线与迁移契约 v2

> 最新编辑时间：2026-12-23 14:12 (UTC+08:00)

## 1. 产品拍板与明确禁止/已下线项（DO NOTs）
- **全面下线旧版桌面端 `team-codex` 同步与 UI**：团队 AI 协作监控统一收敛到 **「AI 作战看板（`team-agent` + 独立采集器 `arkme-agent-sync` + 官方小程序 `team-ai-miniapp` / Web `/team/ai-activity`）」**，严禁在桌面端恢复以下已下线能力：
  - 团队详情页「Codex 同步」按钮、`TeamCodexSyncDialog`、成员行 `TeamMemberCodexEntry`（`codexSync` 状态）；
  - 左侧对话栏 `CodexDirectoryRow` 与 `ui.mode === 'codex'` 主视图（`CodexConversationSurface`）；
  - 常驻 `TeamCodexService`、本地 `bridge.py` Hook 注入、1s `queue_1.sqlite`/rollout 轮询与 `/api/v1/team-codex/*` 上报；
  - 3 个旧版 Arko/DSH 工具（`arkme_codex_work_records`、`arkme_codex_work_record_change`、`arkme_codex_image_read`）、`team.codex.*` / `codex.*` Host API 与 SDK 方法；
  - 未接通的 `CodexDispatchComposer` / `tools/codex-companion/`。
- **严禁误伤的 3 个正交能力**：
  1. **连接外部 AI（External AI MCP OAuth）**：`arkme-dsh-client/src/external-ai-connect.ts`、`arkme-dsh-plugin/src/client/ArkmeExternalAi.tsx`、`src/external-ai*.ts`、iOS/Android `ExternalAIHubPage`（让本机 Codex/Antigravity/Claude Code 连接即我 MCP），与 `team-codex` 完全独立，100% 保留；
  2. **小程序开发者 CLI `--target codex`**：`src/miniapps/cli.ts`、`src/miniapps/external-skill.ts`；
  3. **新版 AI 作战看板采集器 Hook**：`~/.codex/hooks.json` 中指向 `~/.arkme-agent-sync/collector.py` 的 Hook 及用户自定义 Hook。

## 2. 本机残留迁移与历史数据兼容口径
- **版本化幂等清理迁移（`src/legacy-team-codex-cleanup.ts`）**：
  - 在 `standalone-core.ts`（非 web 模式）与 `index.ts` 启动时执行一次轻量幂等检查，Vitest 默认完全禁用（严禁因继承开发者 `CODEX_HOME` 误改本机配置），全新安装且无旧痕迹时**零磁盘写入**；
  - **严格白名单与防误伤**：按旧安装器真实语法做白名单校验——Python 解释器 + 受管 `bridge.py` 路径 + 精确 3 参数 `record` 或 6 参数 `capture <uuid> --home-key <64-hex>`，拒绝任何复合 Shell 命令（`&&`/`;`/`|` 等）、非 Python 解释器或任意子目录路径，显式保护 `arkme-agent-sync/collector.py` 及用户自定义 Hook；
  - **失败安全与防竞态**：独立三态校验 `codexDir` 与 `hooks.json`（权限错误/软链/悬空软链/损坏 JSON/>4 MiB 均原样保留并标记 `retry`）；先写 `0600` 备份与临时替换文件，再紧邻 `renameSync` 前做原字节与类型 CAS 复核，发现并发修改立即清理临时文件与未使用备份并 `retry`；
  - **多 `CODEX_HOME` 与残留引用保护**：删除受管脚本前核对所有 UUID 实例 `claim.json.homeKey` 与当前 `CODEX_HOME`（含 `~` 展开）的匹配关系，并检查保留 Hook 是否仍引用受管 `bridge.py`；存在未覆盖绑定或保留引用时保留共享 `bridge.py` 及未覆盖实例元数据并返回 `retry`；
  - **暂留历史 SQLite**：仅在 `hooks.json` 与绑定核验干净后删除受管脚本/锁/spool（`bridge.py`、`active.json`、`capture-lease.json`、已覆盖 UUID 实例目录下的 `control.json`/`claim.json`/`inbox/`），`journal.sqlite`（含 `-wal`/`-shm`）停止访问并原地保留。
- **历史摘录与转发只读兜底**：
  - 保留 `src/services/excerpt-original.ts` 的 `case 'codex_event'`、`src/record-excerpt.ts` 的 `codex_event` 与 `src/forward-records-presentation.ts` 的 `sourceType: 'codex'`，保证历史已存快记摘录与已转发静态快照卡片正常展示；原文后端关闭后平滑提示不可用而不丢失摘录。

## 3. 后端分阶段衔接（`jotmo-team`）
- **Phase 2A（已同步推进）**：`jotmo-team/gin/api/router.go` 移除 `compound.WithCodexMemberStates(...)` 装饰器，消除 iOS/Android/Web/桌面全端拉取 `/api/v1/team/members/{list,snapshot}` 时的无效 `team_codex_*` 查库（旧桌面插件对缺失 `codex_sync` 默认降级为 `unsupported` 且零重试）。
- **Phase 2B（待老版桌面插件流量收敛后推进）**：再视线上写入流量自然归零（或对停写返回 `403 TEAM_FORBIDDEN` 防旧端 `team-codex-cloud.ts` 退避重试风暴）后清理 `internal/teamcodex`、`jotmo-chat/pkg/codexclient` 与 `jotmo-backend/internal/contentobjects`。

## 4. 源码锚点与验收清单
- 核心源码：`src/legacy-team-codex-cleanup.ts`、`src/standalone-core.ts`、`src/index.ts`、`src/client/redesign/contacts/TeamDetailPane.tsx`、`src/services/excerpt-original.ts`、`jotmo-team/gin/api/router.go`。
- 验收要点：
  - [ ] 团队详情页不再显示「Codex 同步」与成员同步状态，「AI 作战看板」正常可用；
  - [ ] 左侧对话栏不再显示「Codex」虚拟行，不再请求 `team.codex.entry-availability`；
  - [ ] 新旧 Hook 共存于 `~/.codex/hooks.json` 时精准摘旧留新（`arkme-agent-sync` 100% 保留），损坏/软链文件零覆写，`journal.sqlite` 原地保留；
  - [ ] 外部 AI MCP 连接（`ArkmeExternalAi.tsx`）与历史 `codex_event` 摘录回跳测试全绿；
  - [ ] `jotmo-team` `/api/v1/team/members/{list,snapshot}` 不再返回 `codex_sync` 且 0 次 `team_codex_*` 查库。
