# 桌面端首页弹窗对话模式、单行输入框、四态执行模式与三档思考快慢契约 v1

> 最新编辑时间：2026-12-23 06:00 (UTC-08:00)

## 1. 产品拍板与负向红线（DO NOTs）

1. **首页永远停留在首页（`arko-home`）**：
   - 在首页输入框聚焦或仅输入草稿但未发送时，**严禁**弹出空弹窗或切换页面；
   - 发送消息后，直接在首页之上弹出居中对话弹窗（`data-arkme-home-arko-modal="true"`，写入用户唯一主对话），底层首页（问候语、建议胶囊、入口卡片）全程保留；
   - 关闭弹窗（`×`、点击遮罩、`Esc`）后**必须**仍停留在首页：若当前轮次已完成或已查看终态，关闭后首页 100% 干净、零残留横条；若当前轮次仍在运行/等待确认/中断，关闭后在首页输入框正上方展示轻量任务胶囊条（点击重新展开弹窗，完成后点击 `×` 消除）。
2. **默认单行紧凑输入框**：
   - 首页未展开弹窗时，输入框空态与空聚焦态高度严格保持单行（`min-height: 22px`，移除旧版 `62px` 多行起步与 `194px` 本地 Harness iframe 预留空白）；
   - 仅当输入/粘贴内容自动折行或按 `Shift+Enter` 换行时才逐行平滑增高（上限 `132px` 约 6 行，超出内部滚动）。
3. **下线顶部 `[云端 | 本机]` 双 Tab，升级四态执行模式胶囊**：
   - 首页、主对话、云端分支对话与本机工作台顶栏统一隐藏旧版 `ArkoExecutionModeTabs`（本机工作台顶栏提供 `← 回到首页`，对话下拉提供 `打开本机工作台` 进阶入口）；
   - 输入框工具栏挂载四态执行模式胶囊（默认 **`自动`** / **`云端`** / **`本机`** / **`云电脑`**），持久化于本机 `localStorage`（按设备物理能力隔离：纯 Web 禁用 `本机` 并自动回退 `自动`；`cloud_workspace_supported=false` 时禁用 `云电脑`）；
   - **严禁静默下载本机引擎**：当本机 Harness 处于 `not-installed` 时，`自动` 模式不强派本机且绝不后台调 `installAndStart()`；用户手动选 `本机` 时在首页弹窗内原位展示显式开启引导卡。
4. **桌面端对齐移动端三档思考快慢（`✨ 自动` / `⚡ 快速` / `🧠 深度思考`）**：
   - 读写账号级云端偏好 `POST /api/v1/agent/profile/{query,update}`（`thinking_mode`），采用单调序号 `latest-wins` 乐观更新（防旧响应回跳，仅最新请求失败时回滚并提示）；每轮 `POST /api/v1/qa/new-msg-v2/v3/v4` 显式携带 `thinking_mode`。
5. **严格反序列化与跨仓发布顺序硬红线**：
   - `jotmo-camellia`（`DisallowUnknownFields`）与 `jotmo-intelligent`（`UnmarshalBodyStrict`）均开启严格字段校验，部署顺序**必须**为 **`jotmo-camellia` → `jotmo-intelligent` → `arkme-dsh-plugin`**；
   - 桌面端仅当 `/api/v1/agent/model/list` 返回 `execution_modes_supported === true` 时才在消息请求中携带 `execution_mode` 与 `client_context.{self_runtime_ref,local_engine_state}`，确保对旧服务端零 400 报错。
6. **禁止按 `execution_mode` 动态裁剪静态工具 Schema**：
   - `jotmo-camellia` 必须保持静态工具定义前缀 SHA 恒定以命中 KV Prefix Cache，在 Runtime 工具分发层执行 Fail-Closed 门禁并通过动态 `PersonaMessages` 注入模式指引与当前电脑锚点。

## 2. 四态执行模式服务端门禁与本机自动锚定矩阵

| `execution_mode` | 含义与客户端口径 | `jotmo-camellia` Runtime 工具门禁（Fail-Closed，含派生云端子工作间继承） |
| --- | --- | --- |
| `auto`（默认） | 云端统一大脑编排，按需自动调度当前电脑或云电脑 | 全工具按常规权限开放；当 `client_context.self_runtime_ref` 命中当前账号在线桌面且 `local_engine_state` 可用时，多台电脑同时在线亦**免追问直派当前发消息的这台电脑** |
| `cloud` | 仅使用云端对话、知识与个人记忆 | 硬拦截 `cloud_workspace_exec/write_file/export_artifact` 与 `thread_manage(executor="desktop")` / 桌面 `follow_up` |
| `local` | 优先在本机电脑操作文件、代码仓与本地工具 | 硬拦截 `cloud_workspace_*`，并在动态轮提示优先向当前电脑发起 `executor="desktop"` 委托 |
| `cloud_workspace` | 在云端隔离沙箱运行代码、处理表格与生成文档 | 硬拦截 `thread_manage(executor="desktop")` / 桌面 `follow_up`，优先使用云工作区沙箱工具 |

## 3. 跨仓接口契约与源码锚点

| 仓库 | 接口 / 模块 | 核心源码锚点 |
| --- | --- | --- |
| `jotmo-camellia` | `ExecutionMode` Runtime 门禁、子工作间传播、多桌面 `self_runtime_ref` 免追问自动锚定、动态轮提示 | `pkg/agentclientcontext/client_context.go`, `internal/agentrun/models.go`, `internal/agentruntime/runtime.go`, `gin/compound/agent_execution_mode.go`, `gin/compound/agent_tools_workroom.go` |
| `jotmo-intelligent` | `new-msg-v2/v3/v4` 与 `workrooms/{spawn,follow-up}` 透传 `execution_mode`、`agent/model/list` 下发 `execution_modes_supported: true` | `pkg/agentclientcontext/client_context.go`, `pkg/mq/agent_runtime.go`, `gin/api/{session,session_agent_images,session_agent_runtime,arko_workrooms_control,agent_model}.go` |
| `arkme-dsh-plugin` | 首页弹窗 + `HomeArkoSheetWindow`（抗时钟漂移基线窗口）+ 单行输入框 + 执行/思考双胶囊 + 浮窗思考胶囊 | `src/client/{ArkmeArkoSurface,ArkoComposerModePills,ArkmeArkoThreadPane,ArkmeFloatingArkoCompanion,ArkmeHarnessHeaderBar,ArkmePersistentShell}.tsx`, `src/client/{arko-home-sheet-window,arko-execution-preferences}.ts`, `src/services/arko-service.ts` |

## 4. 实测踩坑与跨端验收清单

1. **抗时钟漂移弹窗窗口（`HomeArkoSheetWindow`）**：严禁用客户端 `Date.now()` 过滤首页弹窗消息（本机时钟快于服务端会导致新回复秒消失）；必须对齐 iOS v20 以发送前 `baselineMessageIds` + `baselineMaxServerMessageId` + `localMessageIds` 判定，并在恢复运行中任务时通过 `startRecoveringCurrentTurnWindow` 排除活跃轮次。
2. **桌面弹窗拖拽白名单守卫**：居中模态框（`role="dialog" aria-modal="true"`）**严禁**添加 `data-arkme-drag-safe-floating="true"`，以便复用标准遮罩锁滚与 `Esc` 拦截栈。
3. **验收项**：
   - [ ] 桌面首页空态与空聚焦态均为单行高度，输入多行自动增高；发送后原位弹窗对话，`arkmeUi.mode` 全程保持 `arko-home`。
   - [ ] 生成中按 `Esc` 或点 `×` 关闭弹窗后首页显示顶部任务胶囊条，完成后重开并关闭则零残留回到干净首页；点 `完整对话 ↗` 进入完整主对话。
   - [ ] 四态执行胶囊与三档思考快慢胶囊切换流畅、状态持久化符合设备/账号分层，且服务端对 `cloud`/`local`/`cloud_workspace` 执行硬门禁。
