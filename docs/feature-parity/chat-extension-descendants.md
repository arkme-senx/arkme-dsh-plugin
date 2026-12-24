# 桌面端聊天消息延展全子树计数与逻辑详情呈现契约 v1

> 最新编辑时间：2026-12-23 17:07 (UTC-08:00)

本契约定义桌面端（`arkme-dsh-plugin`）私聊/群聊消息卡片延展计数升级为全子树可见后代总数、以及右侧详情抽屉多级延展逻辑呈现的跨端口径与避坑清单。

## 1. 负向红线（DO NOTs）
- **严禁将 `quotes(item)` 原文划词高亮改为包含孙子节点**：卡片底部/悬浮角标计数优先消费 `descendantCount ?? commentCount`（当 `descendantComplete !== false`），但原文划词下划线锚点严格只读 `summary.anchors`（仅直接引用当前消息的延展），避免 `C` 引用 `B` 错误高亮到 `A`。
- **严禁把旧版分页游标（无 `publicMode` 字段）误发往 `/subtree/page`**：升级过渡期间可能存在持久化 `uniqueCode` 签发的旧 `arkme-extension-page-v1` 游标；缺失 `publicMode` 时必须默认走 `'tree'` 并沿用 `chatExtensionPageCursor`（保留 `created_at`）。
- **严禁无上限缩进导致窄抽屉挤压正文**：详情页采用 **2 级视觉缩进封顶**（直系延展 0 缩进，二级及更深后代统一 30px 缩进挂在所属直系分支下），并严格在每条嵌套回复上方展示被回复对象的真实作者与原文/划词预览。

## 2. 接口与容错边界
- **汇总批量读取（`POST /api/v1/chats/extensions/summaries/batch`）**：`readExtensionSummaryBatch` 兼容解析可选 `descendant_count` / `descendant_complete`，校验 `accessible && complete` 时 `descendant_count >= comment_count`、不可达/未完成时必为 `0`。当 `descendantComplete === false` 时，`MessageQuoteThreadStore.thread()` 回退使用完整的 `commentCount`。
- **全子树分页读取（`POST /api/v1/chats/extensions/subtree/page`）**：
  - 优先调用 `/subtree/page`，解析每项 `depth`（映射为 `level = depth + 1`）、`branch_root_record_uid`、`total_visible_count` 与 `truncated`（详情标题在 `truncated` 时显示 `+`）。
  - 首页遇 `404/405/501` 自动降级 `/tree/page` 并将 `publicMode: 'tree'` 写入签名游标；翻页中途遇 `404/405/501` 或真实上游 `code=2002 / data.reason="extension_cursor_stale"`（`ArkmeUpstreamResponseError.responseData.reason`）时，非分页模式绕过首页缓存重拉 1 次，分页模式映射为 `extension-cursor-stale` 驱动 `readDetailExtensionPages` 自动从第 1 页重拉 1 次。
- **详情逻辑排序（`orderedDetailExtensions`）**：直系分支按最新优先（兼容既有抽屉排序契约），每个分支内部按迭代 DFS 先序 + 时间升序（`B → C → D`）展示，带断链父先于子与防环守卫。

## 3. 核心源码锚点
- `src/message-extension-summary.ts`（`descendant_count` / `descendant_complete` 严格校验）
- `src/client/message-quote-threads.ts`（`thread()` 全子树计数消费、`quotes()` 直系锚点隔离、`commentParent()` 嵌套父作者归属）
- `src/services/chat-service.ts`（`/subtree/page` 主路径、旧游标兼容、`404/405/501` 回退、`extension_cursor_stale` 检测与 `truncated` 透传）
- `src/client/detail-extension-pages.ts`（`truncated` 跨页合并与 `extension-cursor-stale` 单次自愈）
- `src/client/ArkmeNoteDetails.tsx`（`orderedDetailExtensions` 逻辑 DFS 排序、2 级缩进与嵌套父引用展示）

## 4. 验收项
1. `A ← B ← C`：卡片角标显示 `2`；`C` 对 `B` 的划词仅高亮在 `B` 上；点击 `A` 打开详情，展示 `B`（直系）及其下缩进的 `C`（附回复 `B` 的作者预览）。
2. 打开中间节点 `B` 的详情，仅展示 `B` 往下的后代（如 `C`, `D`）并可继续对 `C`/`D` 发起延展。
3. 旧后端 `/subtree/page` 返回 `404` 时无缝回退 `/tree/page`，无报错、无白屏。
