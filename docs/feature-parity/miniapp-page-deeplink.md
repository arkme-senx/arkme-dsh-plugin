# 通用小程序特定页面深链基建、桌面端对话直达与本机 Antigravity 一键手机远程开工契约 v3

> 最新编辑时间：2026-12-23 15:42 (UTC-08:00)

本契约定义即我全平台（Web / 桌面插件 / iOS / Android / 鸿蒙）统一的「小程序特定页面深链」协议、不可信 URL 清洗与宿主核权边界、以及桌面端对话内点击直达小程序的实现规范。

## 1. 产品拍板与明确禁止项（DO NOTs）

- **全平台统一规范入口（复用现有 Apple 4.7.4 / AASA / App Links 路径）**：
  - 标准深链：`https://<allowedHost>/app/miniapp/<extension_id>?page=<route>&<k>=<v>...`（`page` 缺省保持打开首页；`v`/`version` 维持版本选择语义）；
  - 兼容入口适配器：`jotmo://action?type=openMiniApp&extension_id=<id>&...`、`arkme-miniapp://open/<id>?...`、以及历史团队 AI 看板链接 `https://<allowedHost>/team/ai-activity?...` / `/app/team/ai-activity?...` / `jotmo://team/ai-activity?...` 统一归一为同一 `MiniAppLinkIntent`。
- **严禁将未核权的原始 `team_id` 或宿主保留键从 URL 直接透传给小程序**：
  - URL 查询参数属于不可信外部输入（可来自群聊/外部消息），必须单次解码、拒收编码穿越（`%25/%2f/%5c/%2e`）、重复键、大小写归一冲突、控制字符、原型污染键（`__proto__/constructor/prototype`）与超长值（`>256` 字符）或超量键（`>16` 键）；
  - 严禁透传 `launch_source`、`notification_uid`、`notification_route`、`space_id`、`target_doc_id`、`team_id`（及其大小写变体）、`token`/`access_token`/`refresh_token`/`auth`/`authorization`/`cookie`/`session`/`secret`/`api_key`/`bot_token`；
  - 团队参数（`team_ref` / `team_id` / `team_jotmo_id`）必须通过宿主 `TeamAppService.resolveMiniAppDeepLinkTeamHint` 核验当前登录账号 `/api/v1/team/list-mine` 成员身份后再注入权威 `team_id`；**无权访问目标团队时返回 403 明确提示，严禁静默落入用户默认团队，也严禁向 Renderer 暴露原始数字 `team_id`**。
- **严禁破坏修饰键、右键复制与普通外链**：仅在允许域名/路径且普通左键点击（无 `Cmd/Ctrl/Shift/Alt`）时拦截并拉起 `arkmeUi.openMiniApp`，保留原生 `<a href>` 复制、修饰键外开及普通外链行为；禁止接受任意不可信 `fallbackWebUrl`。
- **严禁跨环境静默替换未知小程序 ID**：测试服域名（`jotmo-app.senguo.me`）或测试服 `team-ai` ID 与生产账号环境不匹配时不得静默打开错误环境；Host 侧亦基于 `launchTeamHint.expectedEnvironment` 复核运行态环境一致。
- **团队邀请链接不拦截（交由网页版承接）**：`team-ai-miniapp` `v1.3.3` 无邀请加入团队 UI，凡携带 `invite` / `invite_code` / `inviteCode` 的团队 AI 看板链接一律返回 `undefined` 透传给外部浏览器。
- **无宿主独立窗口与消息多选态绝不吞掉点击**：仅在当前窗口已挂载 `<ArkmeMiniAppPlayerHost />`（`arkmeUi.hasMiniAppHost()`）且未处于 `[data-arkme-message-selecting="true"]` 多选模式时拦截点击；`ArkmeConversationWindow` 须同步挂载 `<ArkmeMiniAppPlayerHost />` 以支持独立聊天窗直拉桌面小程序。

## 2. 桌面端接管覆盖面与能力矩阵

- **对话接管覆盖面**：
  - Bot 对话（`ArkmeBotConversationSurface` → `ArkmeLinkText`）
  - 私聊 / 群聊 / 团队通道（`ArkmeMessageRichText` → `ArkmeTextLink` / `ArkmeMarkdownBody`）
  - Arko 主对话 / 独立线程 / 悬浮 Arko（`ArkmeMarkdownBody`）
  - DSH 内嵌对话（`DeepSeekHarnessSurface` → `enhanceHarnessMiniAppLinks`）
- **独立会话窗口（`ArkmeConversationWindow`）**：同步挂载 `<ArkmeMiniAppPlayerHost />`，点击 Bot / 私聊 / 群聊深链直接拉起桌面小程序独立窗（非 opener 的长文窗/小程序窗因未挂载宿主自动透传外链）。
- **Tools / SDK / UI 能力覆盖评估**：
  - **UI**：上述 4 类对话渲染器普通点击拦截 → `openMiniAppDeepLink` → `arkmeUi.openMiniApp` → Electron 独立小程序窗（或旧壳 Modal 回退）。
  - **Host owner**：`TeamAppService.resolveMiniAppDeepLinkTeamHint` + `host-api.ts` (`miniapps.desktop.open`) 统一校验团队成员资格并在沙箱隔离层注入权威 `team_id`；`sanitizeMiniAppSessionForRenderer` 继续剥离 `team_id`。
  - **Tools / SDK**：`N/A`（`miniapps.desktop.open` 为桌面端交互式 Electron 窗口拉起通道，无非交互模型工具或仓外插件数据读写语义；模型与外部插件只需在对话文本中输出标准 `https://app.jiwo.cc/app/miniapp/<ext_id>?page=...` 链接即可由全端 UI 自动接管）。

## 3. 核心源码锚点

- `src/miniapp-deeplink.ts`：零 DOM 纯解析、安全清洗、环境匹配与规范 URL 构造（供浏览器、Host 与跨端测试共用）
- `src/client/miniapp-deeplink-open.ts`：桌面端统一点击拦截、标签格式化、`arkmeUi.openMiniApp` 调度与 DSH 内嵌 DOM 增强
- `src/client/ArkmeLinkText.tsx`、`src/client/ArkmeMarkdownBody.tsx`、`src/client/DeepSeekHarnessSurface.tsx`、`src/client/ArkmeConversationWindow.tsx`：全对话面与独立会话窗链接接管入口（`ArkmeTextLink` / `ArkmeMarkdownBody` 订阅 `arkmeAuthStore` 防止冷启首帧未水合漏绑点击，且传 React 合成事件确保 `stopPropagation()` 生效）
- `src/client/ui-controller.ts`、`src/client/ArkmeMiniAppPlayerHost.tsx`、`src/client/miniapp-window.ts`：`launchTeamHint` 透传与跨团队窗口键隔离
- `src/services/team-app-service.ts`、`src/arkme-service.ts`、`src/host-api.ts`：Host 侧 `resolveMiniAppDeepLinkTeamHint` 实时成员核权与安全注入
- `src/antigravity-remote-dispatch.ts`、`src/client/ArkmeExternalAi.tsx`、`src/index.ts`：「设置 → 连接外部 AI → Antigravity → 手机远程开工与对话实况」一键开启闭环（纯本机 loopback 限定，探测 `~/.gemini/antigravity/daemon/hub_*.json` 活跃 `ConversationService`、零团队自动调用 `/api/v1/team-agent/personal/provision` 初始化 `agyp_*` 私有空间与 `~/.arkme-agent-sync/config.json` 并保留既有团队采集配置、自动创建/复用专属 `openclaw` 私聊 Bot 连接 `/ws/v1/bot/gateway`、收到手机消息创建本地新对话并调 `/api/v1/team-agent/conversations/bind` 返回 `owner_only` 对话上下文深链回执）

## 4. 跨端实测与避坑清单（Gotchas）

- **桌面窗口键隔离与新旧格式收敛坑**：`sanitizeMiniAppSessionForRenderer` 会从 Renderer 侧剥离 `team_id`，因此 `buildMiniAppWindowKey` 须优先采用已解析的 `launchParams.team_jotmo_id`（无则回退 `launchTeamHint.teamId` / `launchTeamRef`），使历史 `?team_id=2` 链接与新 `?team_jotmo_id=arkme_cn` 链接在 Host 解析后收敛至同一 `finalWindowKey`，既避免跨团队误复用、也避免同工单开双窗。
- **单次解码防二次绕过**：不可直接盲信 `URL.searchParams`（其会吞掉重复键与非法编码）；必须直接拆分原始 `query` 字符串执行单次 `decodeURIComponent`，遇到重复键或大小写归一冲突立即拒收。
- **团队 AI 看板旧参数兼容**：旧 `/team/ai-activity?tab=activity` 统一归一为 `tab=realtime`；`ticketUid`/`taskId`/`turnId`/`userId` 统一归一为 snake_case（冲突即拒收），并对 `user_id` 校验正整数；`list-mine` 未命中时仅重试 1 次并在两次均复核账号一致性（409）。
- **Bot 欢迎语与试跑防回环双建会话坑**：向用户自己的专属 Bot 调用 `sendBotPrivateChatMessage` 会作为用户上行消息经 `jotmo-bot` 路由回 `bot.route.message`；首次欢迎必须等 `bot.connect.ok` 后发送 `"/help"` 由网关以 Bot 身份答复在线卡片，`testDispatch` 必须先注册带 TTL 的 `preboundTestReceipts` 再发试跑消息，防止同一试跑被网关重复创建第 2 个本地 Antigravity 会话。
