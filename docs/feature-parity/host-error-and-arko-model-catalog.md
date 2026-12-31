# 跨端功能契约：Host 边界异常归一化、脱敏诊断日志与 Arko 模型目录护栏 v2

> 最新编辑时间：2026-12-31 19:18 (UTC+08:00)

## 1. 产品拍板与负向红线（DO NOTs）

1. **主题预览卡应用纯本地，绝不可与 Host 报错混为一谈**：
   - 桌面端 Arko 主题预览卡（「应用主题」/「撤销更改」）仅操作本地 `localStorage` 与 CSS `<style>` 注入，不发任何 Host 请求；错误横幅必须携带明确来源前缀（如「恢复 Arko 会话失败：…」「读取待发送消息失败：…」「加载模型目录失败：…」），严禁再把后台 Host 异常裸显示成泛化的 `Arkme 插件处理失败` 导致用户误判主题应用失败。
2. **严禁破坏 `service.post()` 既有内部抛错契约**：
   - 协调器异常（`ArkmeRequestQueueOverflowError`、`ArkmeStaleRequestError`、`AbortError`）统一在 HTTP 边界（`src/host-api.ts` + `src/services/service-error.ts`）归一化，不得修改未传 `trackWriteOutcome` 时 `service.post()` 的原始抛错行为（`tests/service-runtime.test.ts` 契约门禁）。
3. **严禁静默清空损坏的本地 `pending turn` 恢复记录**：
   - `state-store.ts` 抛出 `Arko 发送恢复数据损坏` 等错误时，由 `src/services/arko-service/turn-execution.ts` 映射为带语义的 `ArkmePluginError`（如 `409 arko-recovery-corrupted`、`409 arko-pending-limit`），保留原恢复证据，提示用户显式检查或放弃待发送消息，绝不静默删数据。
4. **模型目录上限 `256 → 1024` 病态护栏（严禁静默截断）**：
   - `ARKO_MODEL_CATALOG_MAX_OPTIONS = 1024`；超过 1024 仍拒收并打安全计数告警 `dsh-arkme: arko_model_catalog_limit_exceeded`，不做静默截断导致用户模型神秘消失。
5. **Host 500 诊断日志零 PII / 零本机路径 / 零调用方任意操作名反射红线**：
   - `dsh-arkme: host_api_internal_error` 仅允许记录经路由表/白名单校验的 `operation`（未注册操作统一记 `unknown`，`team.app.*` 聚合记 `team.app`）、`httpStatus`、`errorName`、符合白名单正则的 `errorCode` 及剥离多行错误消息后仅含 `src/`/`lib/` 下 `basename:line` 的 `stackFrame`，严禁打印请求参数、Token、URL、绝对路径、伪造栈帧或原始 `error.message`。

## 2. 关键交互与错误语义口径

- **Host HTTP 边界归一化**：
  - `ArkmeRequestQueueOverflowError` → `503 arkme-request-queue-full`（`retryable: true`）
  - `ArkmeStaleRequestError` → `409 arkme-stale-request`（`retryable: false`，Arko 前端静默忽略切号过期错误）
  - 未断开连接时的 `AbortError` → `409 arkme-request-aborted`（`retryable: true`）；客户端已断开（`res.destroyed || res.writableEnded`）时静默返回不写响应不打 500 日志
  - 其他未知异常 → `500 internal-error`（`Arkme 插件处理失败`）+ 脱敏结构化 `console.error`
- **纯读接口读写分道**：`arkoModelCatalog`、`/api/v1/qa/latest-session`（`arkoEnsureSession`）、`arkoProfile`、`arkoPersona`、`agentSourceDisplayName` 及 `arkoUpdateThinkingMode` 初读显式使用 `{ lane: 'interactive-read', bypassCache: true }`，不挤占 `write` 队列；`authenticatedIntelligentPost` 默认 `lane: 'write'` 不变。
- **Arko 错误横幅、并发隔离与模型按钮**：
  - 按来源独立持久化错误（`session` > `pending-read` > `model-catalog`）：多个初始化错误并发失败时互不覆盖；单个来源恢复成功后仅清除该来源并自动显露其余未解决错误。
  - 可重试的 `session` / `pending-read` / `model-catalog` 错误横幅提供「重试」按钮（`data-arkme-arko-error-retry="true"`），同时识别浏览器侧 `ArkmeRequestQueueOverflowError`、网络 `TypeError`、`AbortError`/`TimeoutError` 并保持 `ArkmeStaleRequestError` 静默。
  - 异步并发护栏：`contextEpochRef` 解耦历史/活动任务恢复与单次 `session` 重试；无缓存首开确认 `pendingTurn` 成功时建立有效 `session`；`session` 重试与发送准备互斥，持久化后的提前退出统一回滚草稿与乐观气泡。
  - 模型目录后台初始化/聚焦刷新失败不弹出顶部红条干扰纯文本对话，而在底部「模型目录暂不可用」按钮 `title` 悬停展示简要原因与「点击重试」；仅在显式依赖模型目录的交互动作（如发图校验）失败时进入错误队列的 `model-catalog` 槽位并提供重试按钮，目录恢复后自动清除。

## 3. 核心源码锚点

- `src/services/service-error.ts`：`normalizeHostCoordinatorError`、`extractSafeErrorDiagnostic`
- `src/host-api.ts`：HTTP 边界归一化、断开静默与脱敏 500 日志
- `src/services/arko-service/shared.ts`：`ARKO_MODEL_CATALOG_MAX_OPTIONS = 1024` 与触顶安全告警
- `src/services/arko-service/conversations-and-history.ts`：Arko 纯读 POST 显式切 `interactive-read`
- `src/services/arko-service/turn-execution.ts`：本地恢复状态错误类型化（保留证据）
- `src/client/arko/arko-surface-helpers.ts` & `src/client/ArkmeArkoSurface.tsx`：来源前缀、`errorSource` 局部自动清除、重试与悬停提示

## 4. 验收检查项

- [x] `ArkmeRequestQueueOverflowError` / `ArkmeStaleRequestError` / `AbortError` 经 `host-api` 返回语义化状态码（503/409）而非 500 `Arkme 插件处理失败`；客户端断连静默返回不打 500 日志。
- [x] 未知异常触发 500 时仅记录脱敏且经路由白名单校验的 `{ operation, httpStatus, errorName, errorCode?, stackFrame? }`，绝不泄露 Token/正文/绝对路径/未注册操作名。
- [x] 257–1024 个模型（含 `user_id=11` 真实 256 项响应）通过 `arkoModelCatalogFromData`，>1024 在单项解析前拒绝并打安全计数日志。
- [x] 损坏的本地 `pending turn` 返回 `409 arko-recovery-corrupted` 且跨重启完整保留磁盘原记录。
- [x] Arko 错误横幅带来源前缀、按来源独立排队与可重试按钮（覆盖 Host 与浏览器侧故障）、并发竞态安全回滚；主题应用纯本地不受影响。
