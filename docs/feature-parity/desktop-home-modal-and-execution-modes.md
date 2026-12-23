# 桌面端首页弹窗对话模式、单行输入框、四态无感本机执行与三档思考快慢契约 v2

> 最新编辑时间：2026-12-23 14:30 (UTC-08:00)

## 1. 产品拍板与负向红线（DO NOTs）

1. **首页永远停留在首页（`arko-home`），本机结果原位完整闭环（v2 强化）**：
   - 发送消息后直接在首页之上弹出居中对话弹窗（`data-arkme-home-arko-modal="true"`），底层首页全程保留；
   - 在默认 **`🌐 执行·自动`**（或 `本机`）模式下询问本机文件/目录（如「帮我看看我的下载文件夹中有哪些文件」）时，**全过程必须在首页弹窗内原位呈现本机执行状态与完整多行 Markdown 结果**，严禁只展示 120 字截断卡片逼迫用户点击跳离首页进入全屏工作台（工作台入口降级为卡片右下角次级 `在工作台打开 ↗`）。
2. **已安装本机引擎无感唤醒 vs 未安装零静默下载红线（v2 强化）**：
   - 当 `isDesktopDshEngineInstalled(engine) === true` 且处于 `idle` / `starting` 时，输入框聚焦预热及 `auto` / `local` 发送前自动调用 `startDesktopDshEngine()`（零网络下载）并执行有界就绪等待，拉回 `localRuntimeRef` 后再携带 `self_runtime_ref` + `local_engine_state="ready"` 提交（弹窗在点击发送瞬间 0ms 立即弹出，绝不卡死输入按钮）；
   - 当 `installed === false`（`not-installed`）时，**严禁**静默触发下载；若用户在 `auto` 模式下询问本机任务，弹窗内原位挂载一键 `「开启本机引擎」` 引导条，仅在用户显式点击后展示安装面板。
3. **实时 `biz_type === 9`（`WorkroomEvent`）+ 有界对账双通道（v2 新增）**：
   - `ThoughtRealtimeService` 解析 `/api/v1/ainotify/sse/ai` 的 `biz_type === 9` 元数据信号（不信任推送正文），驱动 `ArkmeArkoSurface` 与 `ArkmeArkoThreadPane` 在主 `activeRun` 结束后仍能即时增量拉取 `arko.messages` 与 `arkoWorkroomsStore`；同时在首页弹窗存在活跃本机委托窗口期辅以 2.2s 有界对账轮询兜底 SSE 抖动。
4. **单结果源防重渲染（v2 新增）**：
   - `ArkoWorkroomReportCardView` 自动优先聚合 `remote.session.read` 最新完整 `assistant` 回复与 `messages.content` 全文，在同一卡片内直接渲染完整 Markdown（超长内容提供 `收起 / 展开完整结果` 折叠开关），严禁同一汇报同时重复渲染摘要与正文两遍。

## 2. 跨仓接口契约与源码锚点

| 仓库 | 接口 / 模块 | 核心源码锚点 |
| --- | --- | --- |
| `jotmo-camellia` | `auto` 本机文件夹/系统任务动态路由、多桌面 `self_runtime_ref` 免追问锚定与防跨机误派守卫 | `gin/compound/{agent_execution_mode,agent_workroom_summary,agent_tools_workroom}.go` |
| `jotmo-intelligent` | `desktop-report` 有界 `workrooms/inspect` 全文补齐、`messages.content` 全文落库 + `biz_type=9` 实时通知 | `gin/compound/arko_workroom_report.go`, `gin/api/arko_workrooms.go` |
| `arkme-dsh-plugin` | 已装引擎唤醒门控、`biz_type=9` 实时刷新、首页弹窗原位完整本机 Markdown 结果卡与未装引擎一键引导 | `src/client/{ArkmeArkoSurface,ArkmeArkoWorkroomUI,ArkmeArkoThreadPane,ArkoComposerModePills}.tsx`, `src/services/{thought-realtime-service,arko-service}.ts` |

## 3. 跨端验收检查项

- [ ] 首页空态与初聚焦保持紧凑单行（`22px`），多行自动增高；发消息原地弹窗，`arkmeUi.mode` 全程保持 `arko-home`。
- [ ] `执行·自动` + `DeepSeek V4.1 Flash` 发送「帮我看看我的下载文件夹中有哪些文件」时，已安装 `idle` 引擎自动唤醒、云端触发 `thread_manage(executor="desktop")` 并在首页弹窗内原位直接列出真实下载目录文件清单，无“请拖进输入框”拒答、无 120 字截断强跳。
- [ ] 未安装引擎时不发生任何静默下载，弹窗内提供显式「开启本机引擎」入口。
