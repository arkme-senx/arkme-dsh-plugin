# 小程序 2.0（AI 槽位、双轨向量与声明式管线）跨端契约 v2

> 最新编辑时间：2026-11-26 23:08 (UTC-08:00)

## ① 产品拍板与明确禁止项（DO NOTs）

1. **`chat:read` 严禁静默放宽为 `direct_only`**：当 `manifest.json` 声明 `default_range: "selected_chats"` 或未显式指定时，授权 UI 必须默认选中 `selected_chats`；若用户未提供 `allowed_chat_session_uids`（1..200 个），必须阻断提交并报错，**严禁静默退化或放宽到 `direct_only` / `all`**。
2. **纯多模态小程序不得被强加 `ai:complete`**：仅声明 `ai:multimodal` 且仅调用 `mp.ai.complete({ slot: "multimodal.understand", ... })` 或顶层携带非空 `attachments` 的小程序必须通过静态校验；不得把所有 `mp.ai.complete` 一刀切标为 `ai:complete`，也不得把 `response_schema.properties.attachments` 等嵌套字段误判为多模态。
3. **`mp.collection.vectorSearch` 强制动静态双检 `storage:private` + `ai:embed`**：服务端 `VectorSearchMiniAppCollection`、静态校验（`validator.ts` / `verify-bundle.mjs`）以及桌面运行时/Mock（`desktop-runtime.ts` / `mock-bridge.ts`）均无条件要求同时授予两项权限，缺任一项返回 `permission_denied`。
4. **声明式管线硬性护栏**：`pipelines[]` 上限 4 条、单管线 `steps[]` 1..8 步且必须为无环 DAG、`triggers[]` 1..3 项、`system_prompt` / `user_prompt_template` ≤ 8,000 字符；`schedule` 仅允许每天/每周级 cron（禁止每分钟/每小时高频）；`trigger.sources` **仅允许出现在 `on_data_change`**；声明 `pipelines[]` 必须同时声明 `pipeline:run` 与 `storage:private`，且 `fetch_source.sources` 必须是已声明读权限的子集。
5. **管线入参严格白名单（对齐 `jotmo-backend`）**：`mp.pipeline.list()` **禁止传任何客户端参数**（仅 `{}`）；`mp.pipeline.trigger` 仅允许 `{ pipeline_id, mode?, range_days?, reset_watermark?, async?: true, idempotency_key? }`，严禁传 `lookback_days`、`trigger_kind`、`force` 或 `async: false`。
6. **高敏权限禁止自愈静默补全**：`self-heal.ts` 严禁自动向 `manifest.json` 注入 `chat:read`、`recording:read`、`call:read`、`pipeline:run` 等 Stage 4 高敏权限。

## ② 关键交互口径与视觉边界

- **桌面端权限确认卡（`ArkmeMiniAppPlayerModal.tsx`）**：
  - `chat:read` 下拉提供 4 档：`仅选定会话 (selected_chats)`、`仅单聊 (direct_only)`、`仅群聊 (group_only)`、`全部可见会话 (all)`。
  - 选中 `selected_chats` 时展开会话 UID 输入框（支持逗号/换行/分号分隔并自动去重），为空或超 200 个时在 `[role="alert"]` 提示并阻断提交。
- **历史全量回溯二次确认**：`mp.pipeline.trigger` 当 `mode` 为 `backfill` / `manual_backfill` / `full` 或携带正整数 `range_days` 时，必须经过不可伪造原生确认弹窗；`incremental` 模式直接执行。
- **只读证据跳转（`mp.ui.openEvidence`）**：免额外权限；校验 `kind ∈ {record, recording, call, chat_message, arrangement}` 与非空 `uid`，`sub_anchor` 同时兼容字符串与结构化对象（如 `{ sequence: 101 }`），桌面预览返回 `{ opened: true, kind, uid, sub_anchor?, preview_mode: "desktop" }`。

## ③ 后端接口契约与本仓源码锚点

- **权限与配置持久化**：`POST /api/v1/miniapps/grants/upsert` 透传 `grants[].allowed_chat_session_uids`、`model_overrides`、`pipeline_settings`。
- **双轨向量与管线响应契约（严格对齐 `jotmo-intelligent`）**：
  - Track B（私有集合向量）：`POST /api/v1/miniapps/collection/upsert`（支持 `vector_text` ≤ 2,000 字符）、`POST /api/v1/miniapps/collection/vector-search`（返回 `{ stored_schema_version, latest_seq, items: [{ doc, score }] }`，字段名为 `items` 非 `hits`）。
  - 声明式管线返回结构：`mp.pipeline.list() -> { pipelines: [{ pipeline_id, name?, state, latest_run? }] }`；`mp.pipeline.trigger(...) -> { run }`；`mp.pipeline.cancel(...) -> { run }`（无 `cancelled` 布尔字段，`run.status === "canceled"` 单 `l`）；`mp.pipeline.getStatus(...) -> { run?, state?, runs? }`。
  - 其他 `extensionruntime` 操作：`aiComplete` / `aiMultimodalComplete` / `aiEmbed`、`semanticSearch`（`{ items, backend }`）、6 个 `recording.*`、3 个 `call.*`、11 个 `chat.*`。
- **新增错误码与宿主事件**：错误码 `ai_slot_unconfigured`、`pipeline_busy`、`pipeline_paused`；事件 `ai.stream.chunk`、`pipeline.progress`。
- **核心源码锚点**：
  - `src/miniapps/types.ts`（Manifest v1/v2、21 个权限 scope、AI 槽位、Pipeline DAG 与全量 DTO 类型）
  - `src/miniapps/validator.ts` & `src/miniapps/template.ts`（静态校验与 `scripts/verify-bundle.mjs` 100% 对齐）
  - `src/miniapps/sdk-runtime.ts` & `src/miniapps/openapi-sync.ts` & `src/miniapps/sdk-types.generated.d.ts`（强类型 SDK 与 `.d.ts` 同步）
  - `src/miniapps/desktop-runtime.ts` & `src/miniapps/mock-bridge.ts`（桌面预览路由、本地余弦向量检索引擎与范围隔离 Mock）
  - `src/client/ArkmeMiniAppPlayerModal.tsx`（桌面端 `selected_chats` 授权确认与桥接面板）

## ④ 实测与交叉评审已踩坑清单（Gotchas）

1. **全局宿主前缀漏检**：静态识别 `mp.ai.complete` 时必须放行 `window.mp`、`globalThis.mp`、`self.mp`（含 `?.` 可选链），同时忽略无关对象（如 `otherObj.mp`）与引号字面量。
2. **长 Prompt 截断与嵌套 Schema 误判**：`extractBalancedGroup` 禁止 4,000 字上限；`isMultimodalAICompleteArgs` 必须按深度仅扫描首个参数对象的顶层键（`braceDepth === 1 && bracketDepth === 0 && parenDepth === 0`），避免 `response_schema.properties.{attachments,slot}` 误触 `ai:multimodal`。
3. **正则回溯导致 `attachments: []` 误判**：禁止使用 `\battachments\s*:\s*(?!...)`；使用 $O(n)$ 词法扫描跳过注释与字符串后再校验非空值。
4. **Mock 语义检索与向量检索权限一致**：`MockMiniAppBridge.handleSemanticSearch` 必须按 `record:read` 范围（`topics`/`created_by_app`/`all`）过滤 `records`；`mp.collection.vectorSearch` 必须动静态同步校验 `storage:private` + `ai:embed`。
5. **类型同步门禁**：修改 `sdk-types.generated.d.ts` 必须同步修改 `openapi-sync.ts`；新增 SDK 辅助函数严禁返回 `Promise<unknown>`。

## ⑤ 跨端验收检查项

- [ ] `chat:read` 默认 `selected_chats`，空 UID 阻断提交，非空 UID 端到端写入 `grants/upsert` 并生效于检索隔离。
- [ ] `mp.pipeline.{list,trigger,cancel,getStatus}` 入参白名单与返回 DTO 与 `jotmo-backend` / `jotmo-intelligent` 100% 一致。
- [ ] 纯 `ai:multimodal`、`window.mp.ai.complete`、>4,500 字 Prompt、`attachments: []` 及嵌套 `response_schema` 在 `validator.ts` 与 `verify-bundle.mjs` 结果一致。
- [ ] 缺少 `ai:embed` 时调用 `mp.collection.vectorSearch` 在静态校验、Mock 与桌面运行时均被拦截。
- [ ] 两个官方样板（`anniversary-radar`、`personal-dimension-profile`）均以 0 error 通过校验，生成模板 `src/sdk/mp.ts` 严格 `tsc` 零报错。
