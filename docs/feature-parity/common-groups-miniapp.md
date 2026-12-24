# 共同群聊双端小程序化 × 桌面端侧边栏半屏基建 v3

> 最新编辑时间：2026-12-25 02:18 (UTC+08:00)

## 1. 功能定位与 DO NOTs
- **唯一范围约束**：共同群聊官方公开小程序（`examples/common-groups/`）及对应对话挂载类型 `supported_kinds: ["direct", "team_channel"]` **仅限私聊（`direct`）与团队通道双向（`team_channel`）可用**。
- **严禁**：
  - 严禁在群聊（`group`）、快记（`quick_note`）、只读团队订阅号（`read_only` / `team_subscription`）、被封禁团队通道（`blocked`）、隐私锁私聊（`privacyLocked`）中展示「共同群聊」入口或允许调用 `mp.conversation.listCommonGroups`。
  - 严禁向小程序 JS 暴露原始 `chat_session_uid`、`team_id` 或 `membership_uid`；群列表项一律通过会话级不透明 `group_token`（`cg_*`）和分页游标 `next_after`（`cur_*`）中转，会话关闭/切换/切账号立即销毁。
  - 严禁删除或破坏现有 `CommonGroupService`、`common-group-database.ts`、`sdk.listCommonGroups`、`tools/business/groups` 公开契约；已彻底移除私聊右上角 `··· → 共同群聊` 过渡期菜单项（`PrivateChatActions` 不再包含 `common-groups`），确保输入框上方快捷条为唯一入口（微信导入归档视图独立，不受影响）。
  - 严禁在群聊（`group`）中泄露「共同群聊」：除服务端与 `mp.conversation.listCommonGroups` 拦截外，节点宿主 `miniapps.conversation.resolve`（`src/host-api.ts`）与客户端 `ArkmeConversationMiniAppStrip` 基于共享 `src/miniapps/official-conversation-tools.ts` 双重硬过滤官方共同群聊 ID。
  - 严禁修改 `arkme-dsh-client` Electron 壳（零壳改动）；复用 `manifest.display.presentation="sheet"` 驱动桌面端通用右侧栏半屏槽位。

## 2. 桌面端侧边栏半屏基建契约
- **触发规则**：在 `direct` / `group`（排除 `team_delegation`） / `team_channel` 对话内，输入框上方 `ArkmeConversationMiniAppStrip`（挂载于 `ArkmeComposerInfoRow.shortcuts`，32px 锁高 + `ResizeObserver` 窄窗折叠至可滚动 `+N` 弹出菜单）拉取 `miniapps.conversation.resolve`（携带 `client_bridge_version: "2.6.0"`）；`presentation === "sheet"` 走右侧半屏侧边栏 `ArkmeMiniAppSidebarPanel`，`presentation === "fullscreen"` 仍走独立窗口。
- **容器布局**：`ArkmeMiniAppSidebarPanel` 默认宽 `clamp(380px, 44%, 560px)`，支持左边缘拖拽调宽（持久化宽屏比例），窄窗（`< 420px`）自动 `maxWidth: 100%` 贴合不截断；与现有右侧详情面板互斥；顶栏提供 `[↗ 新窗口打开]`（走 `openPreloadedMiniAppSessionInWindowOrFallback` 保会话弹出）与 `[×]` 关闭（`Escape` 关闭并还原焦点）；对获 `chat:read` 授权的 `direct`/`group` 会话同时承载 `locate_message` 与 `context.reading_date`（对共同群聊等无 `chat:read` 授权应用严格不注入阅读日期）。
- **生命周期**：关闭抽屉、切换对话、切换账号、设备锁屏、隐私锁激活、团队通道变为只读/封禁时立即销毁小程序会话并清空 `group_token` / `next_after` 映射表。

## 3. Bridge 2.6.0 与宿主接口锚点
- `DESKTOP_MINIAPP_BRIDGE_VERSION = '2.6.0'`（[src/miniapps/types.ts](file:///Users/tison/arkme/.agy-worktrees/c20261223-common-groups-miniapp/arkme-dsh-plugin/src/miniapps/types.ts)）
- 校验规则（[src/miniapps/validator.ts](file:///Users/tison/arkme/.agy-worktrees/c20261223-common-groups-miniapp/arkme-dsh-plugin/src/miniapps/validator.ts)）：`chat:common_groups.read` 仅允许 `range="all"`、强制同时声明 `conversation:mount`、允许进入个人对话工具白名单、与 `conversation:state` 互斥；声明 `team_channel` 时禁止 `conversation:state`；声明 `team_channel` 或 `chat:common_groups.read` 强制 `min_bridge_version >= "2.6.0"`。
- 运行时桥（[src/miniapps/desktop-runtime.ts](file:///Users/tison/arkme/.agy-worktrees/c20261223-common-groups-miniapp/arkme-dsh-plugin/src/miniapps/desktop-runtime.ts)）：
  - `mp.conversation.listCommonGroups({ after, known_group_tokens })` → 宿主注入当前绑定对话 `chat_session_uid` 与 `team_side` 调 `queryCommonGroups`，响应改写为不透明 `group_token` + `next_after`；空 `known_group_tokens: []` 等同省略走正常首屏拉取。
  - `mp.host.dispatchAction({ action: 'open_common_group', payload: { group_token }, dismiss: true })` → 宿主反查 `group_token` 并调用 `queryCommonGroups(known_group_uids)` 实时复验资格（失效即清令牌并返回 `removed`），通过后个人在群直接开群，团队委托经 `TeamAppService.resolveDelegatedTeamGroupSource` 拿有效访问上下文打开并自动关闭侧边栏（团队目录截断抛 503 重试而不误判 `removed`）。
- UI 与入口：
  - [src/client/ArkmeMiniAppSidebarPanel.tsx](file:///Users/tison/arkme/.agy-worktrees/c20261223-common-groups-miniapp/arkme-dsh-plugin/src/client/ArkmeMiniAppSidebarPanel.tsx)
  - [src/client/ArkmeConversationMiniAppStrip.tsx](file:///Users/tison/arkme/.agy-worktrees/c20261223-common-groups-miniapp/arkme-dsh-plugin/src/client/ArkmeConversationMiniAppStrip.tsx)
  - [src/client/ArkmeMiniAppPlayerModal.tsx](file:///Users/tison/arkme/.agy-worktrees/c20261223-common-groups-miniapp/arkme-dsh-plugin/src/client/ArkmeMiniAppPlayerModal.tsx)
  - [src/client/common-groups-miniapp-config.ts](file:///Users/tison/arkme/.agy-worktrees/c20261223-common-groups-miniapp/arkme-dsh-plugin/src/client/common-groups-miniapp-config.ts)
  - [src/client/ArkmeSidebar.tsx](file:///Users/tison/arkme/.agy-worktrees/c20261223-common-groups-miniapp/arkme-dsh-plugin/src/client/ArkmeSidebar.tsx) / [src/client/TeamMessagingPanel.tsx](file:///Users/tison/arkme/.agy-worktrees/c20261223-common-groups-miniapp/arkme-dsh-plugin/src/client/TeamMessagingPanel.tsx)

## 4. 验收项
1. 私聊 & 团队通道双向（团队侧 + 外部侧）输入框上方出现「共同群聊」入口，点击右侧半屏侧边栏打开，支持拖拽宽度、弹出新窗口与切会话销毁。
2. 群聊（含 Host API `miniapps.conversation.resolve` 与前端 Strip 双重过滤）、快记、只读团队订阅号、封禁通道、隐私锁私聊中绝不出现「共同群聊」入口；私聊右上角 `···` 菜单不再出现「共同群聊」。
3. 点击共同群聊条目触发 `open_common_group` 后直接切换至对应群聊（团队委托自动走团队身份）并收起侧边栏；共同群聊侧栏不接收任何 `reading_date` 事件或引导字段。
4. 卸载官方共同群聊/对话日历/对话统计小程序后，输入框上方对应入口与已开侧栏同步隐藏/关闭；重装后恢复。
