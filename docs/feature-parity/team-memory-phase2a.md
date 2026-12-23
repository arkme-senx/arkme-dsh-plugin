# 泛群体团队记忆 Phase 2A（全员公共记忆 `team:<team_id>:all`）跨端契约 v1

> 最新编辑时间：2026-12-23 01:38 (UTC-08:00)

## 1. 核心红线（DO NOTs）
- **严格隔离个人与团队记忆**：物理分库分集合（`team_memory_fact` / `team_memory_source_retract` / `team_memory_source_config` / Milvus `team_memory_fact_vec`），个人 Arko 仅单向只读调用 `team_memory_search`，严禁反向写回团队或跨团队串密。
- **Phase 2A 舱门硬校验**：只接受 `compartment_id == "team:<team_id>:all"`（严禁在 `compartment_id` 中嵌入 `membership_revision`，由 `jotmo-memory-core` 读时无缓存向 `jotmo-team` 核验最新在团状态，移出团队立即 403 / 0 命中）。
- **文档只读公开态（Fail-Closed）**：仅同步 `!acl.RestrictOnly` 且祖先链零受限目录的公开文档；任何文档软删、移入受限目录或收紧为 `RestrictOnly` 时必须同步发 `RetractBySource` 写单调水位墓碑并清空事实与向量。
- **录音划句脱敏不可绕过**：仅允许归档调用方本人录音，提交提炼前必须在 `jotmo-audio` 服务端物理剔除 `redacted_indices`，永不改变个人原录音归属。
- **零技术黑话**：桌面与 iOS 界面仅展示「全员公共记忆」「谁能看」「生效中 / 待确认收件箱 / 来源设置」，禁止出现 `L1/L2/L3`、`compartment_id` 或裸内部 `team_id`。

## 2. 写入分级策略与 5 维模型
- **5 维度**：`decision`（决策与拍板，自动抽取强制 `decision_grade=proposed`，仅管理员确认/手动拍板可置 `ratified`）、`rule_glossary`（规则与术语）、`ownership_map`（分工与找人）、`key_event_retro`（关键复盘）、`open_commitment`（待办承诺）。
- **审核分级**：公开文档 / 手动录入 / 会议录音脱敏归档 → 直接 `active`；企业群聊 → `pending_confirm` 收件箱；家庭群聊日常直入 `active`，健康/用药/儿童敏感项强制进 `pending_confirm`。
- **冷启动**：仅由管理员手动点击「一键扫描现有公开文档」触发，不静默回扫历史受限文档或未开白名单的群聊。

## 3. 核心接口与跨仓锚点
- `jotmo-emb`：`POST /api/v1/team-memory/{upsert,delete,purge,search}`（`team_memory_fact_vec`，`PartitionKey=team_id` + 强前过滤 `compartment_id`）。
- `jotmo-memory-core`：
  - 外部：`/api/v1/team/memory/{list,create,confirm,edit,delete,search,search-mine,sources/get,sources/update,sources/scan-docs}`
  - 内部（Strict Fail-Closed Secret）：`/api/internal/v1/team/memory/{write,retract-by-source,search,search-mine,source-config/get}`
  - KMS Envelope v2 按 `scopeType="team"` + `AAD=compartment_id+"|"+memory_id` 独立加密。
- `jotmo-docs`：`POST /api/internal/v1/team-memory/public-docs` + `SaveDocContent` 公开增量触发 + 删除/移动/收紧权限即时 `RetractBySource`。
- `jotmo-intelligent`：`/api/internal/v1/team-memory/{ingest-doc,scan-docs,ingest-group-batch,ingest-audio-archive}`（逐行剥离提示词注入、闲聊降噪、敏感标记）。
- `jotmo-camellia`：领域 `team_memory`（`CapabilityTeamMemoryRead` + `team_memory_search`，Prompt `v186`），检查点续跑通过 `reconcileCheckpointTeamMemoryFences` 实时校验在团与 `membership_revision`，失权即 scrubbed。
- `jotmo-audio`：`/api/v1/audio/team-memory/{preview,archive}`（实时校验归档人团队成员身份 + 敏感句默认预划）。
- 客户端：`arkme-dsh-plugin`（`team.memory` RPC + `TeamMemoryDialog.tsx` + `TeamDetailPane.tsx` 入口）与 `jotmo-frontend-ios`（`TeamMemoryService.swift` + `NativeTeamMemoryPage.swift` + `NativeExploreTeamsView.swift` 入口）。

## 4. 验收基线
1. 团队公开文档保存 → 自动提炼入库 → Arko `team_memory_search` 带出处召回。
2. 受限文档及受限文件夹子文档被冷启动扫描与增量写入严格跳过；公开文档改为受限或删除后立即撤回（Mongo + Milvus 均清零）。
3. 成员移出团队后实时查询与续跑检查点均立即失权（fail-closed）；个人记忆与跨团队记忆零串联。
4. 会议录音脱敏预览默认划掉敏感句，划掉内容不出现在归档结果与记忆事实中。
5. 桌面端与 iOS 端完整支持生效中列表/5 维筛选/搜索/手动新增/编辑/删除、待确认收件箱拍板/丢弃、来源设置（场景/公共文档冷扫/群白名单/录音脱敏归档）。
