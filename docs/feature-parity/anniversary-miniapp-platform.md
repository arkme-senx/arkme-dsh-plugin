# 独立纪念日公开小程序平台契约（12 项原语、安全边界与旧板块下线） v2

> 最新编辑时间：2026-12-07 03:00 (UTC-08:00)

本契约定义独立公开「纪念日」小程序的平台能力边界、双阶段替代策略（先稳后砍）、后端接口与实测避坑点，供 iOS / Android / HarmonyOS / Desktop / Web 及后端仓对齐使用。

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **禁止使用纯 `mp.pipeline` 重写抽取引擎**：必须通过受控平台原语复用既有 V2 六源纪念日引擎（快记 / 私聊 / 群聊 / Arko 对话 / 录音 / 通话，120 题 Strict F1 99.5%），确保老用户已保存的纪念日与忽略决策 100% 无缝继承。
2. **禁止与 `room:*` / `conversation:*` 共存**：`anniversary:read` / `anniversary:write` / `anniversary:manage` 均属于个人敏感数据，强锁定 `range = "all"`，不得出现在房间或群聊挂载小程序中，亦不进入游戏工坊。
3. **禁止跨板块探测或停止其他洞见任务**：`jotmo-intelligent` 内部路由硬锁 `section_type = 4`（纪念日）与 `source_type = 0`，小程序不得透传其他 `section_type` 探测或停止自我档案/目标/里程碑任务。
4. **禁止保留旧端探索入口（Phase 2 切换完成后）**：公开小程序稳定后，iOS / Desktop / Web 端原有「探索-纪念日」板块彻底移除，但必须**保留**：
   - 积分消费标签（`anniversary_insight` / `insight_anniversary`）；
   - 「自动使用额度」中的 `anniversary_insight` 开关（引导文案更新为「市集 → 纪念日小程序」）；
   - 桌面端 `capabilities.ts` 中的 `'anniversary_insight'` 注册项（防止能力路由 502）；
   - 后端 `/api/v1/insight/anniversary/*` 旧接口（兼容历史版本客户端）。

## 2. 权限域与 12 项平台原语（统一契约）

| 权限域 | 敏感级别 | 范围约束 | 操作 ID（`operation_id`） | 客户端桥接方法 | 原生二次确认 |
| :--- | :---: | :---: | :--- | :--- | :---: |
| `anniversary:read` | 常规 | `all` | `getAnniversaryHome` / `getAnniversaryDetail` / `openAnniversaryEvidence` / `getAnniversaryModels` / `getAnniversaryProgress` | `mp.data.anniversary.{home.get,detail.get,evidence.open,models.get,progress.get}` | 否 |
| `anniversary:write` | 常规 | `all` | `confirmAnniversaryCandidate` / `dismissAnniversaryCandidate` / `createManualAnniversary` / `deleteSavedAnniversary` | `mp.data.anniversary.{candidate.confirm,candidate.dismiss,item.create,item.delete}` | `item.delete`（破坏性红按钮） |
| `anniversary:manage` | **高敏** | `all` | `refreshAnniversaryAnalysis` / `stopAnniversaryAnalysis` / `activateAnniversaryModel` | `mp.data.anniversary.{analysis.refresh,analysis.stop,model.activate}` | `analysis.stop`、`model.activate` |

## 3. 路由链路与入参核心字段

- **唯一合法链路**：`Client WebView → jotmo-backend (extensionruntime) → jotmo-openapi (/api/internal/v1/delegate/anniversary/*) → jotmo-intelligent (/api/internal/v1/anniversary-miniapp/*)`。
- **核心字段名（全端统一，严禁另造别名）**：
  - 主键：`candidate_id`（手动新增生成 `manual:<uuid>`，指纹 `annfp:manual:<uuid>`）；
  - 原文校验：`candidate_id` + `message_id`（可选 `result_version`、`source_type`）；
  - 原始历法：`calendar_type`（`solar` | `lunar`）、`origin_year`（`0` 表示年份未知，严禁回填今年）、`origin_month`（1–12）、`origin_day`（1–31）、`is_lunar_leap_month`（公历时必须为 `false`）；
  - 空入参锁定：`models.get`、`progress.get`、`analysis.refresh`、`analysis.stop` 均不接受多余键。

## 4. 关键避坑清单（Gotchas）

1. **首次手动新增前 `view == nil`**：用户从未跑过 AI 分析就手动添加纪念日时，`ApplyDecisionOverlay` 必须合成非空 `HomeView` 返回已保存项；若无任何有效保存项仍返回 `nil` 维持空态。
2. **原文安全回源**：`arko_chat`（及桌面端预览或原生跳转失败场景）必须对证据组内每条相邻消息逐一调用 `evidence.open` 校验 `available == true` 后才展示「已校验原文上下文」，严禁渲染已删除原文；iOS `mp.ui.openEvidence` 已放行 `anniversary:read (range=="all")` 跳转 `record`/`recording`/`call`/`chat_message`。
3. **弹窗确认超时**：`item.delete`、`analysis.stop`、`model.activate` 必须注册进 iOS `MiniAppBridge.modalGatedMethods` 及双端 JS `MODAL_TIMEOUT_MS`（120s），避免用户停留在原生确认弹窗超过 10s 被桥接层误判超时。
4. **通知提醒可选且不阻断**：`notification:send` 在 `manifest.json` 必须 `required: false, default_range: "all"`，仅当用户点击「设提醒」时按需请求权限，拒绝不影响核心纪念日读写；`rule_key` 须满足 `^[a-z0-9][a-z0-9_-]{0,63}$`。

## 5. 跨端验收检查项（Phase 1 + Phase 2 实测结果）

- [x] 首次授权弹窗明确展示 3 项必需权限（`anniversary:manage` 标红高敏）+ 可选通知/活动权限（默认关闭）。
- [x] 老用户既有纪念日与 AI 发现无缝呈现；手动新增公历/农历（含闰月、年份未知）→ 编辑 → 原生红框确认删除闭环无误。
- [x] `查看原文` 在 iOS 正常跳原文，`arko_chat` / 桌面端展示已校验原文上下文并高亮 `关键原句`。
- [x] `重新分析`（0-token 复用提示）、5s 进度轮询 + 停止确认、历史版本回看与模型切换确认全部闭环。
- [x] Phase 2 旧入口下线：桌面端已移除 `EXPLORE_MODULES` `'anniversaries'`、`ExploreNavigation` 纪念日项、`ExploreSurface` 纪念日日期弹窗与 `explore-anniversary` 模型场景；保留 `capabilities.ts` `'anniversary_insight'`、积分消费标签及「自动使用额度」开关（指引更新为 `「市集 → 纪念日小程序」`）。
