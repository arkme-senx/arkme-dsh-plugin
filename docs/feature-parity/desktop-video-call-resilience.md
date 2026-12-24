# 桌面端视频通话信令优先、摄像头死锁隔离与 macOS 原生权限桥契约 v2

> 最新编辑时间：2026-12-24 22:46 (UTC+08:00)

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **呼叫信令严禁被摄像头权限或采集阻塞**：`startOutgoingCall()` 发出呼叫信令前**仅**申请麦克风权限并开启麦克风，立即调用 `state.engine.calls(...)`，再异步申请摄像头权限并启动本地摄像头；`acceptIncomingCall()` 同样先开麦并 `accept()` 再异步开摄像头。**严禁**在 `engine.calls()` 或 `engine.accept()` 之前同步阻塞等待摄像头权限弹窗或 `openCamera()`。
2. **旧版 macOS 客户端（≤ 3.0.50）禁止任何摄像头采集与设备枚举旁路，但保留视频通话类型**：缺少 `com.apple.security.device.camera` entitlement 的旧版 macOS Electron 客户端（通过 `Boolean(window.arkmeCallWindow) && isMacOS && typeof arkmeCallWindow.requestMediaPermissions !== 'function'` 探测）不得调用 `getUserMedia({ video: true })`，且在 `cameraUnsupportedClient` / `cameraPipelineTainted` / 未获摄像头授权前禁止 hover/focus 摄像头按钮触发 `engine.getDeviceList('camera')`；同时**保持 `VIDEO_CALL` 类型不变**，提示「当前桌面端版本需更新才能开启摄像头，已关闭本地画面继续通话」，确保对端正常振铃且桌面端仍能看见对方视频画面。
3. **禁止复用已发生摄像头超时的 TRTC/WebContentsView 实例，且挂断不得被死锁 `closeCamera` 阻塞**：`@trtc/call-engine-lite-js` / `trtc-sdk-v5` 内部 `startLocalVideo` / `stopLocalVideo` 共享串行队列，且 `TUICallEngine.hangup()` 会先 `await this.closeCamera()` 再发远端挂断信令。一旦超时或挂断时 `openCamera` 仍在执行，必须标脏（`cameraPipelineTainted` + `media_tainted`），挂断时绕过死锁 `closeCamera` 确保远端挂断信令正常发出，迟到 resolve 的 `openCamera` 立刻触发有界 `closeCamera` 防静默推流；宿主在 `releaseLease` 完成后重新判定 `keepIM`（含监听态迟到 `media_tainted` 立即隔离重建），销毁重建 `WebContentsView` 并重拉 receiver。
4. **提示文案禁止误报切换语音通话**：摄像头未授权、打开失败或超时时统一告知「已关闭本地画面继续通话」，不误报「已切换为语音通话」。

## 2. 关键交互与跨端边界

- **macOS 新版桌面端（≥ 3.0.51）**：优先经 `window.arkmeCallWindow.requestMediaPermissions({ camera, microphone })` 走主进程 `systemPreferences.getMediaAccessStatus` / `askForMediaAccess` 原生 TCC 授权，不再依赖不可靠的 `getUserMedia` 试探。
- **Windows 桌面端与纯 Web 浏览器**：不命中旧版 macOS 跳过分支，保持原有 `getUserMedia` 权限检测流程；但同样享受信令优先、4s `openCamera` / 1.5s `closeCamera` 超时保护与脏引擎隔离重建。
- **会话代际与操作所有权防误关（`sessionGeneration` + `cameraOpenOpId` / `cameraOwnerOpId`）**：`ON_CALL_BEGIN` 回填 `activeCallId` 后不得将仍在执行中的 `outgoing_async_camera` 误判为旧会话并误关摄像头；跨通或连续开关摄像头时，旧 op 的迟到回调绝不关闭新 op 持有的摄像头或覆盖新状态。

## 3. 契约与本仓源码锚点

- Bridge 事件新增：`media_tainted`（透传 `reason`、`message`；兼容旧版客户端 `call-preload.cts` 既有字段白名单）。
- 原生桥新增可选方法：`window.arkmeCallWindow.requestMediaPermissions({ camera, microphone }) => Promise<{ supported, platform?, cameraStatus?, microphoneStatus?, cameraGranted?, microphoneGranted? }>`。
- 核心入口文件：
  - `tools/desktop-call/src/index.js`（产出于 `assets/desktop_call/bundle.js`）
  - `src/client/outgoing-call-bridge.ts`
  - `src/client/outgoing-call-runtime.ts`
  - `src/client/native-call-window.ts`

## 4. 实测避坑清单（Gotchas）

- **0-frame 假成功陷阱**：macOS Hardened Runtime 缺失 `com.apple.security.device.camera` 时，`cameracaptured` 返回 `no error`，Chromium `getUserMedia({ video: true })` 会 resolve 一个 0-frame 的 live track；Call #1 因 TRTC `mirror:"both"` 2D canvas 侥幸通过，但 `setVideoEncoderMirror(false)` 后 Call #2 切换 `mirror:"view"` 在 `<video>.play()` 永久挂起，导致 `engine.calls()` 永远不发出且后台 35s `call_start_fallback` 兜底静默关闭窗口。
- **`TUICallEngine.hangup()` 隐藏死锁陷阱**：`hangup()` 内部串行 `await this.closeCamera() -> closeMicrophone() -> JSCallNativeFunctionPromise("hangup")`，必须在脏引擎上绕过 `closeCamera()` 才能把远端挂断信令发出。
- **`getDeviceList('camera')` 悬停旁路陷阱**：`TUICallEngine.getDeviceList('camera')` 内部会调用 `_checkDevicePermission({ video: true })` 触发裸 `getUserMedia({ video: true })`，在旧版 macOS 客户端或未授权前必须阻止摄像头设备列表弹出与刷新。
- **跨仓字段兼容**：3.0.50 `call-preload.cts` 会丢弃 `diag.detail`，因此影响控制流的状态通知（`media_tainted`）必须作为独立 `type` 并携带顶层 `reason`/`message` 字段。

## 5. 跨端验收检查项

- [ ] 无头 Chrome 0-frame 轨道连续发起 3 次视频通话：`engine.calls()` 每次均即时触发，`openCamera` 4s 超时降级且不阻塞挂断，通话结束后销毁重建视图。
- [ ] 旧版 macOS 客户端（无 `requestMediaPermissions`）发起视频通话跳过本地摄像头采集、阻止 hover 设备枚举、保留 `VIDEO_CALL` 并提示升级，对端正常收到来电。
- [ ] 新版签名客户端（含 `com.apple.security.device.camera` + `requestMediaPermissions`）正常触发系统 TCC 弹窗并完成双向视频通话。
