# Arkme 运行环境客户端内热刷新契约 v2

> 最新编辑时间：2026-12-15 11:32 (UTC+08:00)  
> 关联代码：`arkme-dsh-client`（`src/runtime-inplace-refresh.ts`、`src/main.ts`、`src/runtime-update-notice.ts`、`src/standalone-core-supervisor.ts`、`src/call-window.ts`、`src/preload.cts`、`src/runtime/state.ts`、`src/runtime/manager.ts`）、`arkme-dsh-plugin`（`src/standalone-core.ts`、`src/local-recorder/owner.ts`、`src/realtime-dictation-socket.ts`、`src/services/recording-service.ts`、`src/client/app-update-store.ts`、`src/client/standalone-shell.tsx`、`src/client/recordings/ArkmeDirectRecording.tsx`、`src/client/recordings/direct-recording-store.ts`、`src/client/recordings/direct-recording-journal.ts`）

## 1. 触发条件、双向兼容与边界说明

- **页内刷新适用条件**：`app.isPackaged && !masChannel && uprightShellMode && runtimeManager !== null && standaloneCoreSupervisor?.info?.supportsInPlaceRefresh === true && !runtimeResetInProgress && !appExitRequested`。
  - `standalone-core` 启动就绪行 `ARKME_STANDALONE_CORE_READY` 在桌面模式下附带 `inPlaceRefresh: true` 能力声明（Web 模式为 `false`）。
  - **新 Client + 旧 Plugin**：旧插件无 `inPlaceRefresh: true` 声明，自动保留 `activationMode: "restart"`（`app.relaunch(); app.quit()`），且普通停机路径（`onlyIfIdle: false`）在 `supportsInPlaceRefresh === false` 时跳过 `POST /_arkme-core/shutdown`、直接走旧版进程停止，不向旧插件转发控制令牌；若运行时探针返回 `404`（`unsupported`），编排器也会降级回整壳重启。
  - **旧 Client + 新 Plugin**：旧客户端忽略额外 JSON 字段，保持原有整壳重启流程；`state.json` 维持 `schemaVersion: 2` 向前兼容。
  - **Electron 壳升级优先**：若存在可自动安装的壳升级（`runtimeUpdateNotices.isSuppressedByAppUpdate()` 或 `appUpdateNotices.isInstalling()`），页内刷新让位；进入 `installing` 时主进程立即触发 `runtimeRefreshAbort.abort()` 取消刷新。
- **行为与存储边界（诚实约束）**：
  - 本能力采用“受控停旧本地 Standalone Core（及已启动 DSH）+ 启动新版 + 重载主窗口页面”实现免重启 Electron 客户端，不是无中断前端 HMR；同源 URL 的 `search`/`hash`、`localStorage` 及账号会话选择会随同端口保留，但仅存于前端内存 UI store 的视图状态会重置。
  - 同端口复用（`ARKME_CORE_PREFERRED_PORT`）为**尽力而为**；若端口被外部进程占用触发随机端口回退，旧 Origin 下的 `localStorage`/IndexedDB 不会自动跨 Origin 迁移，因此存在同 Origin 任一账号的未提交本地录音或无法读取 IndexedDB 状态时直接禁止刷新。
  - DSH 外部进程未提供活跃任务查询接口，手动点击「立即刷新」不等于已确认 DSH 内部无正在执行的任务；本版本不包含无人值守的空闲自动刷新。

## 2. 安全前置门禁、渲染层事务冻结与持续导航约束（fail-closed）

`executeInPlaceRuntimeRefresh()` 采用两阶段门禁：
- **第一阶段（停机前门禁，尚未停止任何子进程）**：任一命中即中止，不停止 DSH 或 Standalone Core，恢复提示条并展示阻塞原因，允许用户稍后重试；若在 `beginStopPhase()` 取消了原有 DSH 自动预热后于本阶段早退且旧 Core 仍存活，`endRefreshPhase()` 自动恢复预热排程。
- **第二阶段（停 DSH 后、停 Core 前的复核，以及停 Core 后、启新版前的租约持续复核）**：若在停止 DSH 期间新开窗口、触发账号切换、页面重载或 Core 条件停机返回 `409 busy`，在旧 Core 存活时立即恢复 DSH idle/预热状态并中止；若在停止 Core 的异步窗口至准备启动新版前发生意外页面重载，绝不继续启动新版，而是收敛候选并恢复旧版 Core（同端口）。

门禁覆盖项如下：

- 壳更新安装/抑制中、账号切换操作或事务进行中（`accountScopeOperationsInFlight > 0 || accountScopeTransitions.active || accountScopeRelaunchScheduled`）；
- 本地引擎安装中（`dshHarnessInstallPromise !== null`）或启动中（`dshEngineStartPromise !== null || desktopDshEngineState.status === "starting"`）；
- 存在未关闭的长文窗口（`longArticleWindows.size > 0`）、独立会话窗口（`conversationWindows.size > 0`）或可见通话窗口（`callWindow.isVisible()`）；
- 渲染层页面状态（`arkme:runtime-update-notice:page-state`）采用四态 `unknown | loading | ready | error`（文档导航/崩溃/关闭后重置为 `unknown`；`ArkmeDirectRecording` 卸载时重置为 `loading`；`DirectRecordingStore` 检查当前账号 `journal.list()` 与同 Origin 跨账号 `journal.countAll()`，未登录页同样异步执行 `checkAnyPendingLocalMicrophoneRecordings()` 检查同 Origin IndexedDB）：非 `ready`、正在录音/保存（`directRecordingBusy`）或存在任一账号未上传录音（`pendingLocalRecordings` / `originHasPending`）均 **fail-closed** 阻塞；
- 进入停机阶段前，主进程通过 `arkme:runtime-update-notice:refresh-guard`（带 `requestId`、主 frame/Origin 与文档 generation 租约校验）向渲染层请求原子 `acquire` 锁，并在渲染桥接层持久保持事务级冻结态（`isDesktopRuntimeRefreshFrozen() = desktopRuntimeRefreshGuardHeld || desktopRuntimeRefreshing`）：
  - `DirectRecordingStore.start()` 在入口及各异步边界（含 `refresh`、`lock`、`membership`、`device`、`capture.onReady`）持续校验冻结态；即使刷新锁在登录页取得后同文档挂载工作区且 journal 尚在加载，冻结态也不随组件挂载/卸载或交接失败而丢失，仅在主进程显式 `release` 或刷新态退出后解除；
  - 若 `acquire` 超时或导航中断，主进程立即下发同一 `requestId` 的 `release` 取消消息，且 `preload` 缓存已取消 `requestId` 防止迟到 `acquire` 反向锁死录音；
  - 刷新事务期间区分事务主动导航（`runtimeRefreshOwnNavigation`）与意外导航：`will-navigate`/`will-redirect` 直接阻断非主动导航；若仍发生重载（如 `location.reload()`）或渲染进程崩溃，`did-start-navigation`/`render-process-gone` 立即失效租约并置位 `unexpectedNavigationDuringRefresh`，新文档亦通过 `runtimeUpdate.snapshot()`/`onChanged`（`kind: "refreshing"`）及主进程 `did-finish-load` 推送继承冻结态；编排器与候选启动/提交链路在停 DSH 后、停 Core 后、恢复前、准备后、配置后、候选 `supervisor.start()` / `updateStandaloneCoreDshTarget()` / 主动 `loadURL()` 前后、健康与首屏校验后，以及 `completeCandidate()` / `deferCandidateTrialUntilHarnessStart()` 内部取得提交队列执行权、`readState()` 返回后与 `writeDurableJson()` 临时文件 `open`/`writeFile` 后及完成 `sync`/`close` 后、提交前复核租约、取消信号与 `unexpectedNavigationDuringRefresh`，并在 `close` 完成后于同一事件循环 turn 内同步执行最后一次 `assertBeforeCommit()` 与原子 `renameSync`（不可分割），确保任一提交前阶段命中意外导航均清理 `.tmp`、不触碰 `state.json`、严格停止已启动候选并回滚恢复旧版 Core（`renameSync` 完成后新版已正式生效，不再回滚）；
  - 若刷新期间发生 `render-process-gone`，主进程暂缓并发调用 `scheduleMainRendererRecovery()` 并记录 `deferredMainRendererCrashDuringRefresh`；若刷新早退（如 `acquire` 失败、停 DSH/停 Core 被拒）且同一崩溃文档未恢复且无退出/重置/壳更新安装，`endRefreshPhase()` 自动重放受控渲染进程恢复，避免页面卡死在崩溃态；
  - 若刷新中止且未切到新文档，`finally` 自动发送 `release` 解锁；
- `StandaloneCoreSupervisor.getBusyStatus()`（`GET /_arkme-core/busy-status`，`x-arkme-core-control-token` 鉴权，Web 模式一律 `403`）严格区分 `idle / busy / unsupported / error`：
  - `busy`：覆盖录音笔串口发现/准备/同步/导入（`LocalRecorderOwner.hasActiveWork()` 含 `preparing`）、录音流式上传接收与后台导入队列（`recording-import`）、实时听写 WebSocket 会话（`realtime-dictation`）以及正在执行中的桌面端非后台只读 API/写请求与代理写/普通 RPC 请求（`active-request`；`supportsBackgroundRead()` 显式后台只读轮询（含经 `/arkme-self/api` 转发至 DSH 的后台只读请求）、本地及 DSH 代理的 `GET`/`HEAD`/`OPTIONS` 只读/事件流路由，以及上游返回 `Content-Type: text/event-stream` 的代理长连接流均**绝不**计入阻塞，避免连接本地 DSH 引擎时因长连 SSE 触发永久 `active-request` 死锁；客户端在仅命中瞬态 `active-request` 时于预检与条件停机处执行有界 3s 可取消等待，真实长任务仍立即阻塞）；
  - `unsupported`（仅严格 `404`）：降级 `fallbackToRestart: true`；
  - `error`（`500`、超时、畸形 JSON 或 Core 未运行）：**fail-closed** 拒绝刷新；
- 草稿通过 `conversationWindows.prepareToClose()` 落盘，遇 `ConversationDraftSaveError` 立即阻塞。

## 3. 跨生命周期互斥、严格停止屏障与原子停机

- **跨生命周期互斥与取消贯穿**：进入停机阶段内置位 `runtimeRefreshActive = true`、递增 `dshEngineGeneration` 并取消 `dshWarmupScheduler`（同步置 `warmupScheduled: false`，早退且旧 Core 存活时在 `endRefreshPhase()` 自动恢复预热），阻断并发 DSH IPC 启动/重启/预热与 `attest/prepare/commit` 账号切换入口（`attest/prepare/commit/abort` 共享 `accountScopeOperationsInFlight` 计数并在关键 `await` 后二次复核 `runtimeRefreshActive`，防止覆盖 `activeAccountScope`）；`stopHarnessForExit()` 先触发 `runtimeRefreshAbort.abort()` 并等待在途刷新结束再清理子进程；`AbortSignal` 完整贯穿刷新编排器、正向启动路径与回退恢复路径（`configureAccountScopeForRuntime`、`startUprightStandaloneCore`、`restoreFallbackRuntime` 的磁盘重解析/配置/启动、`updateStandaloneCoreDshTarget`、`loadURL`、健康/首屏校验与提交/延迟确认前），若在 `supervisor.start()` 之后命中取消则立即执行 `stopStandaloneCoreAfterFailureStrict()` 清理已启动子进程，破坏性取消（退出/重置/壳更新安装）期间不渲染恢复失败页。
- **DSH 严格停止屏障**：先停止 DSH `controller`（不吞 `stop("restart")` 异常、不提前清空句柄），经 `assertPreviousHarnessExited()` 确认后才继续。
- **跨平台优雅停止、防迟到请求体与退出确认**：
  - `standalone-core` 提供桌面独占、受控令牌鉴权的 `POST /_arkme-core/shutdown`（返回 `{ ok: true, shuttingDown: true }`），支持 `{ onlyIfIdle: true }`：
    - `onlyIfIdle: true`（热刷新停机路径）同步检查 `desktopRuntime.busyStatus()` 与 `activeDesktopHandlers > 0`（覆盖本地非后台只读业务 handler 以及代理转发至 DSH 的非 `GET`/`HEAD`/`OPTIONS`、非 `isBackgroundRead`、非 `text/event-stream` 请求响应；DSH `GET`/SSE 长连接与后台只读请求不计入，且响应头确认为 `text/event-stream` 时立即释放计数，客户端提前断开时同步 `destroy()` 上游代理连接避免半开泄漏），只要存在任何忙碌原因或在途受保护请求立即返回 `409 Conflict`（含 `active-request` 等原因）且**不**锁存 `shuttingDown`、保持 Core 存活；仅在完全空闲且 `activeDesktopHandlers === 0` 时同步锁存 `shuttingDown = true`，拒绝后续新 HTTP/WS（`503`），并在 `POST /arkme-self/api` 的 `readRequestBody()` 完成后二次校验 `shuttingDown`（返回 `503` 禁止派发新业务），确保进入 `desktopRuntime.close()` 时无在途 handler 与数据库/stateStore 关闭竞争。
    - `onlyIfIdle: false`（应用正常退出路径）同步锁存 `shuttingDown = true` 后，在 `close()` 中尽力等待最多 1.5s 排空已在途的桌面端 handler，再执行 `desktopRuntime.close()`（flush `activityLedger`、关闭 SQLite/串口/WS/HTTP server 与 `closeAllConnections()`）并退出。
  - `StandaloneCoreSupervisor.stop()` 校验 `{ ok: true, shuttingDown: true }` ACK，共享/串行等待停止任务，强杀后等待真实 `exit` 确认；未确认时清空 `readyInfo`、保留 `child` 句柄并抛错。候选启动失败清理（`stopStandaloneCoreAfterFailureStrict()`）严禁吞掉 `stop()` 异常；只要存在未退出子进程（`hasUnexitedChild === true`），禁止回收候选目录或并发启动回退版 Core。
  - `onExit` 回调在 `runtimeRefreshActive === true` 期间同样即时清理已退出 Core 引用并记录 `deferredCoreCrashDuringRefresh`：若刷新在停机前早期中止且 Core 已崩溃，编排器按 `recovery-failed` 汇报（不再误报 `blocked`），并在 `endRefreshPhase()` 重放受控崩溃恢复流程；提交/延迟确认后同样复核 `isCoreRunning()`，避免丢弃崩溃事件并误报成功。

## 4. 连续更新（A→B→C）、事务收敛与回滚/恢复失败区分

- **同端口 / 同 Origin 复用与强制绕缓存重载**：显式 `--port` / `ARKME_CORE_PORT` / `PORT` 统一严格校验 `1..65535`，非法值直接报错；可选 `ARKME_CORE_PREFERRED_PORT` / `--preferred-port` 优先绑定并在 `EADDRINUSE`/`EACCES` 时回退随机端口 `0`。当新版 Core 复用同一端口且目标 URL 与当前文档同源同路径同 query（含 `#hash`）时，主进程通过 `resolveStandaloneLaunchNavigationMode()` 改用 `webContents.reloadIgnoringCache()`（若 `#hash` 变更则先更新 fragment 再绕缓存重载），规避 Chromium 对同文档 `#hash` `loadURL()` 的无刷新短路，确保加载新版 `standalone-shell.js`。
- **已安装 Harness + `dshLazyMode` 连续刷新（A→B→C）**：
  - 懒启动候选 B 通过 Standalone Core 与首屏校验后写入 `candidateStandaloneVerified: true` 并清除 `candidateAttemptedAt`，保留 `activeReleaseId = A` 为完整 Harness 回退基线且不预热 DSH。
  - C 到达时覆盖延迟候选 B 并记录 `supersededCandidateReleaseId = B`（不提前删除 B 目录）；B→C 成功后清理 `supersededCandidateReleaseId` 并回收 B；若 C 暂存期间用户在 B 上启动 DSH，按 `expectedReleaseId` 精准隔离提交/回滚/崩溃恢复，不波及 C。
  - 若 B→C 刷新失败回滚 C，`rollbackCandidate`/`quarantineCandidate` 回收 B 并返回可靠基线 `A`；即使回滚已在内层 helper 完成，外层 `convergePreparedCandidate` 也会调用 `manager.resolveActiveRelease()` 重新从磁盘解析当前 `activeReleaseId`（`A`），确保 `restoreFallbackRuntime` 不会尝试启动已被回收的 B 目录。
- **fail-closed 收敛与显式失败区分**：
  - `convergePreparedCandidate` 严禁吞掉 `activeCandidateReleaseId()` 读取异常；仅在磁盘状态写入或读取验证成功后才置 `candidateConverged = true`。
  - 区分 `rolled-back`（候选已收敛且旧版 Core 已恢复并存活）与 `recovery-failed`（状态收敛失败、存在未退出子进程、停机前 Core 崩溃或旧版恢复失败）：前者展示“已自动回退到当前版本”，后者明确展示恢复未完成提示与 `refresh-recovery-failed` 诊断；刷新中（`kind: "refreshing"`）允许侧栏 `open(messageId)` 重新展示进度卡片。
- **验证边界**：本地单测与类型检查通过不等于打包实机验收通过；合并发布前仍需在 macOS 与 Windows 打包包体上完成真实退出、端口释放、文件锁、A→B→C、直接录音/IndexedDB 与取消交错的端到端实机验证。
