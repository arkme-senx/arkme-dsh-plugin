# 吊坠录音回放自动增益（自然均衡档）桌面端契约（v1）

> 对齐基准：`jotmo-frontend-ios/docs/feature-parity/pendant-playback-loudness.md`
> 最后更新：2026-12-17

## 1. 适用范围与来源白名单

仅当 `jotmo-audio` 返回的可选 `origin_kind ∈ {"pendant", "legacy_hardware"}` 时启用播放侧响度增强；`mobile_mic`、`desktop_mic`、`manual_import`、`legacy_unknown`、缺失字段及 `SharedOrigin` 脱敏场景一律原音直通。

Host 层透传路径：
- `MediaService.issueRecordingPlaybackMedia`（`/api/v1/audio/playback/resolve`）→ `RecordingService.recordingPlayback` / `RecordingStrategyService`（`action: 'playback'`）
- `MediaService.issueContextPlayback`（`/api/v1/audio/context/playback`）→ `OfflineContextPlayback.clips[].originKind`

Client 层播放接入点：
- `src/client/recordings/useRecordingPlayback.ts`
- `src/client/recordings/useRecordingStrategyPlayback.ts`
- `src/client/offline-context/OfflineContextConnected.tsx`

## 2. 自然均衡档 DSP（与 iOS 1:1 数值一致）

参数冻结在 `src/client/recordings/pendant-playback-dsp.ts`（`PENDANT_PLAYBACK_NATURAL_BALANCED`）：
- 每声道独立 2 阶 Butterworth 85 Hz HPF
- 10 ms 帧长、多声道联动底噪追踪人声 AGC（`targetDBFS = -19.0`、`maxGainDB = 26.0`、`noiseCapDBFS = -34.0`、`noiseMarginDB = 5.0`、`absoluteFloorDBFS = -62.0`、`initialGainDB = 18.0`）
- 0 ms 瞬时攻击 / 80 ms 平滑释放软拐点限幅（`ceilingDBFS = -2.0`、`kneeRatio = 0.75`）
- 单声道吊坠输入输出到双声道图时自动镜像到右声道，避免单耳出声；NaN/Inf 归零。

## 3. Web Audio 实测避坑护栏

1. **进程级单例 `AudioContext`**：全渲染进程复用单一 `AudioContext`，避免超浏览器上下文上限。
2. **手势内同步预热**：在点击播放手势中、await Host RPC 之前同步调用 `warmUpPendantPlaybackAudioContext()`。
3. **有界初始化与禁止提前接管 `<audio>`**：模块加载与 `context.resume()` 受 `250 ms` 有界超时保护，超时或失败立刻直通原 `<audio>` 并禁止迟到接管；必须在 `audioWorklet.addModule` 成功且 `context.state === 'running'` 后才可调用 `createMediaElementSource(audio)`。
4. **`WeakMap` 与句柄所有权令牌**：同一 `<audio>` 元素只创建一次 `MediaElementAudioSourceNode`，每次 attach 分配独立 `Symbol` 令牌防止旧句柄 `detach()` 误拆新链；`detach()` 或降级时对已绑定元素重连 `source -> destination` 防止复用静音。
5. **Seek、挂起与异常自愈**：监听 `seeked` 向 worklet 发送 `{ type: 'reset' }`；活跃 worklet 期间监听 `context.onstatechange` 自动恢复挂起；`onprocessorerror` 触发时立刻断开 worklet 并直连 `source -> context.destination` 降级原音。

## 4. 负向红线

- ❌ 不改 `playback_assets` 源文件、不改录制/上传链、不新增用户设置开关。
- ❌ 不对共享/转发录音（`useRecordingSharePlayback`）、通话录音、聊天语音、AI 音乐或未识别来源开启增益。
