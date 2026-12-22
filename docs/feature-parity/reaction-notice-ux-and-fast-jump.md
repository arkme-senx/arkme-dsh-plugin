# 桌面端会话列表表态角标防误触、就地分批已读与极速跳转 v2

> 最新编辑时间：2026-12-22 18:15 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）对会话列表右下角「表态」角标与副框体验、批量消除与点击跳转性能的统一口径与避坑清单，供后续跨端对齐先读后改。

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **禁止鼠标悬浮或聚焦自动弹出表态副框**：
   - 会话卡片右下角「表态 / 表态 N」位于左侧列表到右侧对话区的高频鼠标必经路径上，**绝对禁止**绑定 `onMouseEnter` / `onFocus` 自动弹出浮窗，也禁止保留 `180ms` 悬浮离开定时关闭逻辑；
   - 必须改为**显式点击切换展开/收起**（并支持键盘 `Enter`/`Space`/`ArrowDown` 打开、`Escape` 关闭并恢复焦点、外部点击/滚动/切换会话关闭）。
2. **禁止在打开副框或普通进入会话时自动消除未读表态**：
   - 仅打开或关闭副框绝不自动标已读；
   - 普通点击进入会话不静默消橙色表态提醒（保留既有 `canAcknowledge` + 副框跳转可见停留语义）。
3. **禁止 `<button>` 嵌套与伪“全部已读”文案**：
   - 副框每条表态拆分为兄弟节点「主体跳转 `<button>` + 右侧独立 `✓` 标为已读 `<button>`」，严禁嵌套按钮；
   - 客户端通知列表分页上限为 4 页（200 条）。仅当 `hasMore === false` 时可展示「全部已读 / 清空所有会话表态（共 N 条）」；当 `hasMore === true` 时必须诚实展示「已读当前 N 条 / 清空已加载的全部表态（N 条）」，且严禁通过边翻页边确认来误消操作后新到达的提醒。
4. **禁止保留最新消息替换或阻塞消息首屏渲染**：
   - 表态始终是独立提醒，绝不能覆盖会话卡片原有最新普通消息或 `[草稿]`；
   - 从副框跳转原消息时，**禁止**在 `source.timeline-around` 提交前 `await prepareTimelineReactions(page.items)`，也禁止用 `afterReactionLayout` 阻挡首次滚动定位。

## 2. 关键交互口径与边界态

- **4 个显式已读入口（共用同一分批确认队列）**：
  1. 副框单条右侧 `✓`：原地消除该条，保持副框打开与列表滚动位置（清空最后一条后自然关闭）；
  2. 副框顶部「全部已读 / 已读当前 N 条」：冻结当前会话快照批量已读并关闭副框；
  3. 会话卡片右键菜单「表态全部已读（N）」（仅该会话存在未读表态时显示）；
  4. 跨会话存量清理：仅当 `≥ 2` 个会话存在未读表态时在副框底部展示，点击后先切为行内二次确认（`[取消]` / `[确认清空]`，不弹浏览器原生 confirm），确认后分批清空当前已加载的跨会话快照。
- **版本化分批确认与失败态**：
  - 复用现有 `notifications-read`（单次最多 50 条）按 50 条串行分块，调用瞬间乐观隐藏匹配 `revision <= acking` 的条目（绝不隐藏新到达的更高 `revision`）；
  - 部分批次失败时保留已成功批次，仅回滚失败及未发送批次，并在副框内展示 `role="alert"` 报错或底部 toast 提示重试；
  - `hasMore === true` 且至少成功确认 1 条时，在队列结束后合并触发一次 `refresh()` 补拉剩余持久化提醒。
- **跳转渲染与轮询调度**：
  - 点击条目跳转先立即提交消息并滚动定位，再异步仅对**单条目标消息**发起 `prepare(..., { interactive: true })`（走 `readPriority: 'interactive'` 独立高优批次），周边消息保持后台拉取；
  - 目标消息表态加载后仅在用户未手动滚动（`wheel`/`pointerdown`/`touchstart`/方向键）且未切会话时做一次有界 rAF 锚点校正（4s 自动释放）；
  - 前台表态通知轮询在结果无变化时自适应退避 `2s → 5s → 15s → 30s`，有变化或窗口切回前台立即重置为 `2s` 并刷新，窗口隐藏暂停。

## 3. 契约与核心源码锚点

- 复用现有 Host/Tools/SDK 契约：`action: 'notifications'`、`action: 'notifications-read'`（max 50）、`action: 'query'`（可选 `readPriority: 'interactive'`），无新增服务端或 Host 路由。
- 核心源码锚点：
  - `src/client/ArkmeReactionNotification.tsx`（点击展开、拆行单条/会话/跨会话已读与行内确认）
  - `src/client/reaction-notifications.ts`（版本化 50 条分批队列、乐观隐藏/部分失败回滚、自适应轮询退避）
  - `src/client/ArkmeVirtualWorkspace.tsx`（右键菜单「表态全部已读」）
  - `src/client/reaction-preview-store.ts`（`prepare` 交互优先级与 `interactive` 独立优先批次）
  - `src/client/reaction-locate-layout.ts`（`watchReactionLayoutCorrection` 非阻塞单次校正）
  - `src/client/ArkmeSidebar.tsx`（消息先渲染定位 + 单目标高优表态补齐）

## 4. 实测与开发避坑清单（Gotchas）

1. **单条 `✓` 消除时的 `onBlur` 误关浮窗**：单条乐观移除会导致按钮卸载、`relatedTarget === null`，因此浮窗 `onBlur` 仅在 `event.relatedTarget !== null && !inside(event.relatedTarget)` 时关闭，外部点击由 `document` `pointerdown` 处理。
2. **跳转 `consumeConversationTarget` 误杀异步表态预热**：消息定位完成会立刻清理 `ui.conversationTarget`，因此单目标交互表态 `AbortController` 与 `watchReactionLayoutCorrection` 清理函数必须挂在组件级 ref（随切会话/新导航/卸载释放），绝不可绑在 `conversationTarget` effect 的局部清理中。
3. **无 `hasMore` 时不额外补刷**：`hasMore === false` 时 `seen()` 已本地同步剔除确认项，不再多发一次冗余 `notifications` 查询。
4. **表态异步校正不得与 180ms `scrollConversationTo` 动画竞争**：跳转已加载消息若在 `scrollConversationTo` 180ms 补间动画期间完成表态水合，直接调用 `body.scrollTo()` 会被后续动画帧覆盖回旧坐标；校正时必须优先通过 `retargetConversationScroll(body, correctedTop)` 重定向在途补间并保留原 `finished` 回调（仅在无在途非跟底补间时回退到 `cancelConversationFollow` + `body.scrollTo`），同时避免干扰 `followConversationBottom`。

## 5. 跨端验收检查项

- [ ] 鼠标快速扫过或停留在会话卡片右下角 `表态 N` 上，绝不自动弹出副框；点击才展开，再点/点外部/按 Esc/切会话关闭。
- [ ] 副框内可点单条 `✓` 原地消除不关框、点顶部一键清当前会话、右键卡片一键清当前会话；多会话积压时底部可见二次确认清空全部。
- [ ] 批量 >50 条自动按 50 条分批确认，单批失败仅回滚未成功项并有可见报错。
- [ ] 点击副框条目跳转立即渲染目标消息并定位，不等待全页表态加载；后台无新表态时轮询自动退避至 30s。
