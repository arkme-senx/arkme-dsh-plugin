# 手机端主对话智能调度桌面端 Arko（原 DSH）契约与避坑清单 v5

> 最新编辑时间：2026-12-02 02:23 (UTC-08:00)

## 1. 产品拍板与负向红线（DO NOTs）

1. **单桌面直派、多桌面必让用户选择**：手机端主对话 Arko 遇到重型开发任务或超出云端预算/体量上限的大体积/多文件小程序（如 11 万行小程序）时：
   - 仅检测到 **1 台**在线桌面端 Arko 时，直接自动调用 `thread_manage(action="spawn", executor="desktop")` 派发，并立即告知用户已交由哪台电脑接手；
   - 同时检测到 **≥ 2 台**在线桌面端 Arko 时，除非用户本轮已明确点名具体哪台电脑，否则**必须**先列出所有在线电脑名称（附默认工作区与运行中任务数）让用户选择具体用哪台执行，收到用户选定后再传入对应 `runtime_ref` 派发；**严禁**私自默认挑第一台（包括 `miniapp_read_source` 的 `desktop_delegation` 提示：`requires_desktop_selection=true` 且不填 `primary_runtime_ref`）。
2. **禁止污染用户业务仓库**：桌面端 `arkme_miniapp_pull` 默认将云端小程序安全解压到当前工作区隔离目录 `.arkme-miniapps/<extension_id>`；**禁止**直接解压覆盖工作区根目录，**禁止**跳过 Ed25519 签名、ZIP SHA-256 或 `manifest.json` SHA-256 校验，解压上限严格对齐 `ARKME_MINIAPP_LIMITS.maxExtractedBytes`（12 MiB）。
3. **禁止向静态 Prompt 前缀注入在线桌面动态列表**：在线桌面列表与路由指引必须注入每轮动态上下文（`PersonaMessages`），不得破坏 `jotmo-camellia` v166 静态前缀缓存与小预算模型 Token 余量门槛。
4. **仅云端委托任务回传完成汇报卡（主对话 + 人工独立对话，原位落卡）**：只有经 `workrooms/spawn` 建立并写入 `arko:dsh:delegated:...` 追踪记录的桌面任务，才在完成/失败时回传 `workroom_report` 卡片并触发 `ainotify` + APNs 推送；发起自人工独立对话（`origin="user_manual"`，如小程序改一改/升级、`+ 新对话`）的桌面任务，通过回调字段 `origin_surface="arko_thread"` + `origin_session_id` 直接落卡到原发起对话（原对话已删则自动回退主对话，不重复写主对话）；后台工作间（`main_spawned` / `schedule`）严禁递归派生，桌面端手动发起的普通会话**禁止**刷屏回推。
5. **禁止泄露内部 ID 与工具名**：所有对用户回复不得裸露 `runtime_ref`、`session_ref`、`workroom_id`、`dsh:...` 或 `thread_manage` / `arkme_miniapp_pull` 工具名。
6. **禁止伪造桌面会话或打开已删除会话**：客户端点击桌面汇报卡时，必须以真实同步目录为准，显式拦截已删除 tombstone 会话，**严禁**伪造带猜测 `workspace_ref` 的兜底会话对象以免草稿错写到错误工作区。
7. **子会话来源锚点必须服务端固化（防伪造 & 防非法深链）**：`delegation_origin` 必须由服务端从冻结的发起轮次注入（`jotmo-intelligent` 对 `arko_main` 钉死 `session_id = current_session_id`，对 `user_manual` 独立对话强制钉死 `surface = "arko_thread"`、`session_id = current_session_id` 及服务端清洗后的会话标题），严禁由模型 tool arguments 构造；客户端解析来源深链仅白名单放行 `arkme://workroom-origin?...`，拒绝 `http(s)/javascript` 等任意外链，并强制对显示 `label` 剔除 `[]()\r\n`。
8. **团队公开小程序协作者草稿权限闭环（v5 新增）**：团队公开小程序只要 `can_update_team == true`（`jotmo-extension-publish` 校验活跃团队成员），无论当前操作人是否为原作者，均允许保持原 `extension_id` 以 `mode="draft"` / `channel="draft"` 发布团队预览草稿；**禁止**误判为“非本人作品不能发布草稿”或逼迫走二创 Remix 路线。

## 2. 关键交互口径与视觉边界

- **四层智能路由**：轻量对话/查询/小改 → 主对话直答；云端长任务/多源调研/单文件 ≤32 KiB 小程序 → 云端工作间（`executor="cloud"`）；大代码量/多文件小程序（`>32 KiB`、`>800` 行、含 `extra_files`、命中 >2 MiB 上游响应上限、或触发 `evidence_budget_exhausted`）/全栈工程 → 在线桌面端 Arko（`executor="desktop"`）；全部桌面离线时给出打开桌面端的明确提示，绝不硬读爆预算。
- **汇报卡跨端一致样式**：`workroom_report` 载荷新增可选字段 `executor_kind: "desktop_dsh"`、`workroom_id`、`runtime_ref`、`session_ref`、`desktop_name`（向后完全兼容旧云端卡片）。客户端识别 `isDesktop` 后展示电脑图标 + `电脑端 · <desktopName>` 胶囊标签与「查看电脑端任务」入口，点击直接跳转对应桌面端会话（iOS 走 `NativeDSHPage`，桌面端走 `openAccountHarnessSessionFromArko` / 本机直达）。
- **子会话双向来源超链接（v4 新增，通用可扩展）**：
  - 统一结构化来源 `delegation_origin`：`{ surface, label, session_id, message_id, run_uid, target_uid }`（当前 `surface="arko_main"` / `label="Arko 主对话"`，未来群聊/私聊/话题/笔记复用同一结构）。
  - **电脑端 DSH 子会话**：`jotmo-backend` 初始委托与补充指令首行分别输出 `来自 [<label>](arkme://workroom-origin?...) 的委托任务：<title>` / `的补充指令：`；iOS（`NativeDSHConversationPage`）与桌面端（`DeepSeekHarnessSurface` 同源 iframe 增强器）均将其渲染为蓝色可点击超链接，且**向后兼容解析**历史旧纯文本 `[来自手机主对话 Arko 的委托任务：<title>]`。
  - **云端 Arko 工作间子会话**：`extra.delegation_origin`（兼容旧版 `delegated_from_main: true`）在 iOS `NativeAgentDelegatedHandoffCardView` 与桌面端 `ArkoDelegatedHandoffCardView` 顶部渲染为可点击来源行（`来自 <label> ↗ · 查看原消息 >`），正文点击仍查看详情。
  - **回跳落点与降级**：点击来源链接关闭子会话并跳回来源会话，精准滚动并短暂高亮发起消息 `message_id`（超出首屏自动拉 `historyWindowAroundMessage` / `run_uid` 兜底）；原消息已删时降级打开来源会话末尾并轻提示「原消息已不存在，已为你打开来源对话」。

## 3. 跨仓接口契约与源码锚点

| 仓库 | 核心接口 / 能力 | 源码锚点 |
| :--- | :--- | :--- |
| `jotmo-realtime` | `POST /api/internal/v1/realtime/modules/dsh_remote/operations/host.rpc`（双通道 `sessions_v1` / legacy + 严格白名单 + `sender_role=="host"` + `dsh.remote-fragment` 重组） | `internal/dshremote/host_rpc.go`, `internal/dshremote/controls.go` |
| `jotmo-backend` | `/api/internal/v1/dsh-remote/workrooms/{digest,spawn,inspect,follow-up,cancel}` + `delegation_origin` 持久化 + `arkme://workroom-origin` 提示词首行 + `desktop-report` 回调 | `gin/api/dsh_remote_workrooms_control.go`, `gin/api/dsh_remote_workroom_digest.go`, `internal/dshremote/realtime_client.go` |
| `jotmo-intelligent` | `workrooms/{digest,spawn,inspect,follow-up,cancel}` 桌面代理透传 `origin` + 云端 `delegation_origin` 落库 + `desktop-report` 幂等落库与推送 | `gin/api/arko_workrooms_control.go`, `gin/api/arko_workrooms_desktop_proxy.go`, `gin/api/arko_workrooms.go`, `gin/compound/arko_workroom_report.go` |
| `jotmo-camellia` | `thread_manage` 扩展 + 冻结透传 `origin`（`surface/label/session_id/message_id/run_uid`）+ `miniapp_read_source` 硬信号 + `v166` | `gin/compound/agent_tools_workroom.go`, `gin/compound/agent_workroom_summary.go`, `gin/compound/agent_tools_miniapp.go` |
| `arkme-dsh-plugin` | `arkme_miniapp_pull` + 汇报卡 + `workroom-origin-link.ts` 同源 iframe 链接增强 + `ArkoDelegatedHandoffCardView` 回跳 + `showArkoOrigin` 定位高亮 | `src/miniapps/desktop-runtime.ts`, `src/client/ArkmeArkoWorkroomUI.tsx`, `src/client/workroom-origin-link.ts`, `src/client/DeepSeekHarnessSurface.tsx`, `src/client/ArkmeArkoSurface.tsx` |
| `jotmo-frontend-ios` | `WorkroomDelegationOrigin` / `WorkroomDelegatedPromptHeader` + `NativeDSHPage`/`NativeDSHConversationPage` + `NativeAgentDelegatedHandoffCardView` + 首页/侧边栏/全页回跳与锚点高亮 | `Sources/JotmoCore/AgentDirectService.swift`, `App/NativeDSHPage.swift`, `App/NativeDSHConversationPage.swift`, `App/NativeAgentDirectPage.swift`, `App/NativeAgentConversationSwitcher.swift`, `App/NativeHomeFeedView.swift` |

## 4. 实测与踩坑清单（Gotchas）

1. **`sessions_v1` 必须先 `session.prompt(mode="queue")` 再 `session.rename`**：`session.prompt(mode="queue")` 触发宿主 `recoverOpening` 确保 `epoch > 0`，`session.rename` 仅作 best-effort。
2. **`dsh.remote-fragment` 分片摘要格式**：DSH 宿主发出的 `payload_sha256` 为 **43 字符 unpadded base64url**（`base64.RawURLEncoding`），绝非 64 字符 hex；且传输层 `CommandID` 须哈希定长（≤128 字节）。
3. **四跳超时预算与结果不确定保护**：`jotmo-backend` RPC（`10s+10s+2.5s=22.5s`）< `jotmo-intelligent`（`28s`）< `jotmo-camellia` HTTP 客户端与 `callAgentOwnerWriteWithBudget`（`30s`）；且 `desktop_rpc_failed` 属结果不确定错误，绝不可归类为确定性业务拒绝而删除 `prepared` 恢复记录。
4. **静态前缀 Token 预算红线**：`jotmo-camellia` 静态工具定义受 `TestStaticPrefixV154PreservesProgressiveSkillsHeadroom` 与小模型预算单测约束，`thread_manage` schema 保持极致精简，详细路由口径放动态上下文，动态摘要不得截断真实长度 `runtime_ref`/`workroom_id`。
5. **客户端桌面汇报卡冷启动跳转**：iOS 在 `dsh.conversations` 尚未命中时须等待/执行一次 `dsh.reload()` 再读取真实会话，显式拦截 `deletedAt > 0` tombstone，**禁止**伪造 `workspaceRef` 兜底会话；桌面端冷启动须 `ensureDesktopIdentity` 等待 `localRuntimeRef` 解析后再路由本机（`local: true, runtimeRef: ""`）或远端会话。
6. **回传报告优雅等待与通知可恢复**：`sync-sessions` 需按最新 turn 状态推导 `completed`/`failed`/`canceled`（不可硬编码 `completed`）；`jotmo-backend` 先回调 `jotmo-intelligent` 成功后再写终态；`jotmo-intelligent` 分别对落库、`ainotify`、`push` 做独立幂等键以便 MQ 短暂故障后无重卡补发。
7. **重复回跳同一原消息与 SwiftUI 按钮嵌套坑**：iOS 重复点击回跳同一 `messageID` 必须搭配刷新 `nonce`（不能只用 `targetID` 作 `.task(id:)`）；卡片顶部来源链接与正文详情点击须拆为平级非嵌套 `Button`；首页从 `homeDesktopVisible` 切往 `agentVisible` 须等 pop 收敛后再 push 防导航动画冲突。

## 5. 跨端验收检查项

- [ ] 仅一台桌面端在线时，主对话处理 >32 KiB / 多文件 / >2 MiB 小程序自动派发至桌面端并返回电脑名，零额外追问。
- [ ] 多台桌面端在线且用户未点名时，主对话必须列出全部在线电脑名称让用户选择，严禁私自默认选第一台；选定后真实派发至所选桌面端；全部离线时返回友好打开提示且不强读爆预算。
- [ ] 桌面端 `arkme_miniapp_pull` 验证签名与双 SHA-256（≤12 MiB），解压至 `.arkme-miniapps/<id>`，拒绝目录穿越与未授权覆写非空目录。
- [ ] 桌面端任务完成后主对话收到带 `电脑端 · <名称>` 标识的 `workroom_report` 卡片，iOS（首页/底部弹窗/全页）与桌面端冷/热启动点击均可直达该桌面会话，已删会话给出「已删除」提示不误打开。
- [ ] 电脑端 DSH 子会话（含新格式 `arkme://workroom-origin` 与历史旧纯文本 `[来自手机主对话 Arko 的委托任务：...]`）及云端 Arko 工作间内，点击来源超链接均可直接跳回原发起对话并滚动高亮对应消息（原消息已删时优雅降级提示）。
- [ ] 桌面端手动新建的普通会话完成后**不**向手机主对话推送汇报卡。
