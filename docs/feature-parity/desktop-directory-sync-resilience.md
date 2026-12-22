# 桌面端会话目录同步弹性恢复、本机设置快车道与负面反馈剥离契约 v1

> 最新编辑时间：2026-12-22 20:03 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）根治左上角「同步失败（会话列表 重试中 / 本机会话设置 重试）」假故障与高 RTT 代理尾延迟放大机制的产品拍板、技术红线与避坑清单，供各端对齐时先读后改。

## 1. 产品拍板与明确禁止项（DO NOTs）

- **严禁把五类异构状态平级聚合进主会话列表左上角全局「同步失败」横幅**：
  - `本机会话设置`（`local-preferences`）、`群互动`（`group-interactions`）、`团队入口设置`（`team-preferences`）、`团队会话/文件夹`（`team-directory`）以及 `会话列表` 的次级可见性/缺失核验后台补齐，**永久不得**进入主会话列表左上角全局失败提示。
- **严禁在用户已有可用会话目录时弹出常驻「同步失败」制造焦虑**：
  - 只要主会话列表已有可用条目（本地/远端会话、发给自己、Arko/Harness/Codex 已有活动），后台刷新或次级对账重试一律静默自愈；仅当**无任何可用目录且核心目录基础拉取失败**时，在空列表区展示克制的「暂时无法加载会话列表 + 重试」恢复入口。
- **严禁伪造 Host 同步状态**：
  - Host `projection.phase`、`error`、`attentionSummary.stale` 必须保持诚实语义，不得为隐藏 UI 告警把失败扫描谎报为 `complete`；UI 通过可选 `failureScope` / `degradedStages` 与 `hasUsableDirectory` 纯函数推导展示态。
- **严禁为首次无缓存加载增加骨架屏或转圈横条**（沿用 `docs/sidebar-local-first.md` 规范）；`ArkmeMessageSyncBanner` 保持只承载真实消息同步进度。
- **严禁突破浏览器同源 6 连接物理上限**（`browser-request-admission.ts` 保持 `maxConcurrent: 5`，留 1 给 SSE），也不得破坏 `ServiceRuntime` 中 `/api/v1/conversation-list/preferences/query` 的 `independentRead` 单次契约。

## 2. 关键架构与交互口径

1. **浏览器环回本机轻量快车道（`src/sdk/browser-request-admission.ts`）**：
   - 将纯本机 SQLite/元信息操作白名单（`directory.preferences.read/set/migrate`、`conversation.viewport.read/write`、`provider.instance`、`emoji.recent.list/record`、`recordings.cache.read/calendar/surface-state`）纳入预留的 `write` 快车道（`maxConcurrent: 5` 预算内），避免 `<2ms` 本机读被 4 槽慢速 `image` 队列（头像/远端请求）饿死触发 10s 超时。
2. **本机会话设置单实例生命周期与信任保留（`src/client/local-directory-preferences.ts`）**：
   - `useLocalDirectoryPreferenceHydration` 按账号引用计数单实例挂载，消除多组件重复 `window.focus` 监听；
   - 一旦 `loaded === true`，切窗口按 ≥30s 冷却静默刷新，失败仅记录诊断日志并保留已有置顶值，不覆写为失败态；
   - 冷启动首次读取失败启用本地指数退避自愈（`1s → 3s → 10s → 30s → 60s`），账号切换或卸载立即清理定时器；主动置顶写失败继续在操作入口就地 toast 提示。
3. **目录扫描混合批量流水线与阶段级局部恢复（`src/services/conversation-directory-service.ts`）**：
   - 首屏第 1 页（50 条）保持即时查 `source-visibility` 再触发 `ready()`，确保首屏不闪现已隐藏会话；
   - 第 2 页起每攒满 `200` 条（或扫尾）合批查 `source-visibility`，且允许 1 个在途可见性批次与下一页 `chats/list` 并行重叠（502 会话下 visibility 请求由 11 次降至 4 次）；
   - `bot-visibility`（`rememberBots` 扫描模式）接入与 `source-visibility` 一致的降级捕获，不再因单次 504 炸毁整轮目录扫描；
   - 拆分全量 `recoveryScan`（仅基础分页/Bot 列表/缺失核验/待办溢出时触发）与局部精准待办（`pendingVisibilitySourceRefs`、`pendingBotVisibility`），单批可见性超时 1s 后只重查失败批次，不再推倒重扫 11 页 `chats/list`；
   - `MAX_REFRESH_RETRIES = 5` 作为快速重试预算（1–30s），耗尽后对可重试错误转入带抖动的低频后台自愈探测（5min → 10min → 15min），SSE 恢复或手动重试立即唤醒，非重试鉴权/4xx 错误立即停止。
4. **局部区域与写操作反馈归位**：
   - 团队目录失败继续由 `TeamConversationDirectory` 区域内提供局部重试；主动置顶/隐藏写失败继续由 `BuiltinConversationEntryActions` / `NotificationEntryActions` / `setDirectoryActionFeedback` 就地 toast 提示。

## 3. 涉及源码锚点

- `src/sdk/browser-request-admission.ts`
- `src/client/local-directory-preferences.ts`
- `src/services/conversation-directory-service.ts`
- `src/client/directory-sync-presentation.ts`
- `src/client/ArkmeVirtualWorkspace.tsx`
- `src/types.ts`

## 4. 实测与评审已踩坑清单（Gotchas）

- **10s 本机读假超时**：在代理高延迟环境下，头像/远端请求占满 4 槽 `image` 通道长达 11–61s，会直接饿死共享同一队列的 `<1ms` SQLite 读取。
- **单点可见性 504 放大为无限 2 分钟重扫**：`preferences/query` 在全局代理偶发 21s+ 尾延迟，旧逻辑将其标记为 `recoveryScan = true` 并在重扫全程保留 `refreshError`，导致用户持续看到「会话列表 重试中」。
- **单测保护的退避窗口**：`tests/services/conversation-directory-service.test.ts` 校验快速重试 5 次后在 4 分钟窗口内不额外爆发请求；低频自愈探测首跳须 ≥5 分钟且 `reset()/dispose()` 必须清零 timer。

## 5. 跨端验收检查项

- [ ] 4 个长耗时普通请求占满浏览器 `image` 槽时，`directory.preferences.read` 立即发出并在毫秒级完成，不触发超时。
- [ ] 已加载本机置顶后反复切窗口且刷新失败，不回退为失败态、不丢失已加载置顶；冷启动失败后自动退避恢复。
- [ ] 502 会话 + 18 Bot 扫描中，首屏即时查可见性、后续页按 200 条合批；单批 `source-visibility` 或 `bot-visibility` 504 仅触发精准局部重试，不重扫 `chats/list`。
- [ ] 5 次快速重试耗尽后，可重试错误在低频探测窗口自动恢复收敛；`reset()` 后无残留定时器。
- [ ] 已有可用会话时，次级降级、`local-preferences`、`group-interactions`、`team-*` 异常均不展示左上角「同步失败」；无任何可用会话且核心拉取失败时，空态清晰展示「暂时无法加载会话列表」与「重试」并可恢复。
