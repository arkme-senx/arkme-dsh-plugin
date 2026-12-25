// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createIMBridge, imBridgePayload } from '../tools/desktop-call/src/im-bridge.js'
import {
  LOCAL_VIDEO_ID,
  REMOTE_VIDEO_ID,
  CALL_MEDIA,
  CALL_PHASE,
  IOS_OFFLINE_PUSH_TYPE_VOIP,
  state,
  initCallState,
  safeString,
  safeNumber,
  createBridgeProtocol,
} from '../tools/desktop-call/src/bridge-protocol.js'
import { createDomView } from '../tools/desktop-call/src/dom-view.js'
import { createMediaControls } from '../tools/desktop-call/src/media-controls.js'
import { createTrtcSession } from '../tools/desktop-call/src/trtc-session.js'

const DESKTOP_CALL_SOURCE_PATH = path.resolve(process.cwd(), 'tools/desktop-call/src/index.js')
const DESKTOP_CALL_BODY = readFileSync(DESKTOP_CALL_SOURCE_PATH, 'utf8')
  .replace(/^import\s+TencentChat\s+from\s+["']@tencentcloud\/lite-chat\/basic["'];?\s*$/m, '')
  .replace(/^import\s+\{\s*createIMBridge\s*,\s*imBridgePayload\s*\}\s+from\s+["']\.\/im-bridge\.js["'];?\s*$/m, '')
  .replace(/^import\s+\*\s+as\s+import_call_engine_lite_js\s+from\s+["']@trtc\/call-engine-lite-js["'];?\s*$/m, '')
  .replace(/^import\s+\{[\s\S]*?createBridgeProtocol\s*\}\s+from\s+["']\.\/bridge-protocol\.js["'];?\s*$/m, '')
  .replace(/^import\s+\{\s*createDomView\s*\}\s+from\s+["']\.\/dom-view\.js["'];?\s*$/m, '')
  .replace(/^import\s+\{\s*createMediaControls\s*\}\s+from\s+["']\.\/media-controls\.js["'];?\s*$/m, '')
  .replace(/^import\s+\{\s*createTrtcSession\s*\}\s+from\s+["']\.\/trtc-session\.js["'];?\s*$/m, '')

type MockEngine = {
  on: ReturnType<typeof vi.fn>
  off: ReturnType<typeof vi.fn>
  emitEvent: (name: string, payload?: Record<string, unknown>) => Promise<void>
  login: ReturnType<typeof vi.fn>
  logout: ReturnType<typeof vi.fn>
  destroyInstance: ReturnType<typeof vi.fn>
  setSelfInfo: ReturnType<typeof vi.fn>
  calls: ReturnType<typeof vi.fn>
  accept: ReturnType<typeof vi.fn>
  reject: ReturnType<typeof vi.fn>
  hangup: ReturnType<typeof vi.fn>
  JSCallNativeFunctionPromise: ReturnType<typeof vi.fn>
  startRemoteView: ReturnType<typeof vi.fn>
  stopRemoteView: ReturnType<typeof vi.fn>
  openMicrophone: ReturnType<typeof vi.fn>
  closeMicrophone: ReturnType<typeof vi.fn>
  openCamera: ReturnType<typeof vi.fn>
  closeCamera: ReturnType<typeof vi.fn>
  getDeviceList: ReturnType<typeof vi.fn>
  switchDevice: ReturnType<typeof vi.fn>
  getTRTCCloudInstance: ReturnType<typeof vi.fn>
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function flushMicrotasks(rounds = 48): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

function createMockEngine(): MockEngine {
  const listeners = new Map<string, Array<(payload: Record<string, unknown>) => unknown>>()
  const engine: MockEngine = {
    on: vi.fn((name: string, handler: (payload: Record<string, unknown>) => unknown) => {
      const list = listeners.get(name) ?? []
      list.push(handler)
      listeners.set(name, list)
    }),
    off: vi.fn((name: string, handler: (payload: Record<string, unknown>) => unknown) => {
      const list = listeners.get(name)
      if (!list) return
      listeners.set(name, list.filter(item => item !== handler))
    }),
    emitEvent: async (name: string, payload: Record<string, unknown> = {}) => {
      for (const handler of [...(listeners.get(name) ?? [])]) {
        await handler(payload)
      }
    },
    login: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
    destroyInstance: vi.fn(async () => undefined),
    setSelfInfo: vi.fn(async () => undefined),
    calls: vi.fn(async () => undefined),
    accept: vi.fn(async () => undefined),
    reject: vi.fn(async () => undefined),
    JSCallNativeFunctionPromise: vi.fn(async () => undefined),
    startRemoteView: vi.fn(async () => undefined),
    stopRemoteView: vi.fn(async () => undefined),
    openMicrophone: vi.fn(async () => undefined),
    closeMicrophone: vi.fn(async () => undefined),
    openCamera: vi.fn(async () => undefined),
    closeCamera: vi.fn(async () => undefined),
    getDeviceList: vi.fn(async () => []),
    switchDevice: vi.fn(async () => undefined),
    getTRTCCloudInstance: vi.fn(() => null),
    // Mirror TUICallEngine.hangup() exact sequence: closeCamera() -> closeMicrophone() -> JSCallNativeFunctionPromise("hangup")
    hangup: vi.fn(async function (this: MockEngine) {
      await this.closeCamera()
      await this.closeMicrophone()
      await this.JSCallNativeFunctionPromise('hangup')
    }),
  }
  return engine
}

type BridgeMessage = Record<string, unknown>

interface HarnessContext {
  engine: MockEngine
  events: BridgeMessage[]
  sendHost: (message: Record<string, unknown>) => void
  permissionRequests: BridgeMessage[]
  replyPermission: (requestId: string, overrides?: Record<string, unknown>) => void
}

async function mountDesktopCallHarness(options: {
  autoGrantMic?: boolean
  autoGrantCamera?: boolean
  cameraStatus?: string
  cameraMessage?: string
  engine?: MockEngine
} = {}): Promise<HarnessContext> {
  document.body.innerHTML = '<div id="app"></div>'

  const engine = options.engine ?? createMockEngine()
  const mockTencentChat = {
    EVENT: { SDK_READY: 'sdkStateReady', KICKED_OUT: 'kickedOut' },
    create: vi.fn(() => ({
      on: vi.fn(),
      off: vi.fn(),
      getLoginUser: vi.fn(() => 'caller_11'),
      logout: vi.fn(async () => undefined),
      destroy: vi.fn(async () => undefined),
    })),
  }
  const mockCallEngineModule = {
    TUICallType: { AUDIO_CALL: 1, VIDEO_CALL: 2 },
    TUICallEvent: {
      ON_CALL_RECEIVED: 'onCallReceived',
      USER_ACCEPT: 'userAccept',
      USER_ENTER: 'userEnter',
      USER_VIDEO_AVAILABLE: 'userVideoAvailable',
      USER_AUDIO_AVAILABLE: 'userAudioAvailable',
      USER_VOICE_VOLUME: 'userVoiceVolume',
      ON_CALL_BEGIN: 'onCallBegin',
      ON_CALL_END: 'onCallEnd',
      REJECT: 'reject',
      NO_RESP: 'noResp',
      LINE_BUSY: 'lineBusy',
      ON_CALL_NOT_CONNECTED: 'onCallNotConnected',
      DEVICED_UPDATED: 'deviceUpdated',
      ON_USER_NETWORK_QUALITY_CHANGED: 'onUserNetworkQualityChanged',
      KICKED_OUT: 'kickedOut',
      ERROR: 'error',
    },
    TUICallEngine: {
      isWasmReady: true,
      createInstance: vi.fn(() => engine),
    },
  }

  const events: BridgeMessage[] = []
  const permissionRequests: BridgeMessage[] = []
  const hostQueue: string[] = []
  let subscriber: (() => void) | null = null

  const sendHost = (message: Record<string, unknown>) => {
    hostQueue.push(JSON.stringify(message))
    subscriber?.()
  }

  const replyPermission = (requestId: string, overrides: Record<string, unknown> = {}) => {
    sendHost({
      type: 'media_permission_result',
      payload: {
        requestId,
        cameraRequested: true,
        microphoneRequested: true,
        cameraGranted: true,
        microphoneGranted: true,
        cameraStatus: 'granted',
        microphoneStatus: 'granted',
        granted: true,
        message: '',
        ...overrides,
      },
    })
  }

  Object.defineProperty(window, '__JOTMO_DESKTOP_CALL_HOST__', {
    configurable: true,
    writable: true,
    value: {
      onHostMessage: (raw: string) => {
        hostQueue.push(raw)
        subscriber?.()
      },
      drain: () => hostQueue.splice(0, hostQueue.length),
      subscribe: (fn: () => void) => {
        subscriber = fn
        return () => { if (subscriber === fn) subscriber = null }
      },
    },
  })

  Object.defineProperty(window, 'JotmoDesktopCallBridge', {
    configurable: true,
    writable: true,
    value: {
      postMessage: (raw: string) => {
        const parsed = JSON.parse(raw) as BridgeMessage
        events.push(parsed)
        if (parsed.type === 'media_permission_request') {
          permissionRequests.push(parsed)
          const reqId = String(parsed.requestId || '')
          const wantsCam = parsed.camera === true
          const wantsMic = parsed.microphone === true
          if (wantsMic && !wantsCam && options.autoGrantMic !== false) {
            replyPermission(reqId, {
              cameraRequested: false,
              microphoneRequested: true,
              cameraGranted: true,
              microphoneGranted: true,
              cameraStatus: 'not-requested',
              microphoneStatus: 'granted',
              granted: true,
            })
          } else if (wantsCam && !wantsMic && options.autoGrantCamera === true) {
            replyPermission(reqId, {
              cameraRequested: true,
              microphoneRequested: false,
              cameraGranted: options.cameraStatus ? options.cameraStatus === 'granted' : true,
              microphoneGranted: true,
              cameraStatus: options.cameraStatus ?? 'granted',
              microphoneStatus: 'not-requested',
              granted: true,
              message: options.cameraMessage ?? '',
            })
          }
        }
      },
    },
  })

  const executeBundle = new Function(
    'TencentChat',
    'createIMBridge',
    'imBridgePayload',
    'import_call_engine_lite_js',
    'LOCAL_VIDEO_ID',
    'REMOTE_VIDEO_ID',
    'CALL_MEDIA',
    'CALL_PHASE',
    'IOS_OFFLINE_PUSH_TYPE_VOIP',
    'state',
    'initCallState',
    'safeString',
    'safeNumber',
    'createBridgeProtocol',
    'createDomView',
    'createMediaControls',
    'createTrtcSession',
    DESKTOP_CALL_BODY,
  ) as (
    chat: typeof mockTencentChat,
    createBridge: typeof createIMBridge,
    payloadHelper: typeof imBridgePayload,
    callEngine: typeof mockCallEngineModule,
    localVideoId: typeof LOCAL_VIDEO_ID,
    remoteVideoId: typeof REMOTE_VIDEO_ID,
    callMedia: typeof CALL_MEDIA,
    callPhase: typeof CALL_PHASE,
    iosPushType: typeof IOS_OFFLINE_PUSH_TYPE_VOIP,
    callState: typeof state,
    initState: typeof initCallState,
    safeStr: typeof safeString,
    safeNum: typeof safeNumber,
    bridgeFactory: typeof createBridgeProtocol,
    domViewFactory: typeof createDomView,
    mediaFactory: typeof createMediaControls,
    sessionFactory: typeof createTrtcSession,
  ) => void
  executeBundle(
    mockTencentChat,
    createIMBridge,
    imBridgePayload,
    mockCallEngineModule,
    LOCAL_VIDEO_ID,
    REMOTE_VIDEO_ID,
    CALL_MEDIA,
    CALL_PHASE,
    IOS_OFFLINE_PUSH_TYPE_VOIP,
    state,
    initCallState,
    safeString,
    safeNumber,
    createBridgeProtocol,
    createDomView,
    createMediaControls,
    createTrtcSession,
  )
  await flushMicrotasks()

  sendHost({
    type: 'bootstrap',
    payload: {
      sdkAppId: 1400000001,
      userId: 'caller_11',
      userSig: 'sig_test',
      nickName: 'Caller',
      avatar: '',
      outgoingOnly: false,
    },
  })
  await flushMicrotasks()

  expect(events.some(event => event.type === 'ready')).toBe(true)
  return { engine, events, sendHost, permissionRequests, replyPermission }
}

describe('desktop-call runtime resilience behaviors (F2-F8)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
    delete (window as unknown as Record<string, unknown>).__JOTMO_DESKTOP_CALL_HOST__
    delete (window as unknown as Record<string, unknown>).JotmoDesktopCallBridge
  })

  it('invokes engine.calls() immediately for outgoing video calls even if camera permission never resolves (F7)', async () => {
    const harness = await mountDesktopCallHarness({ autoGrantMic: true, autoGrantCamera: false })

    harness.sendHost({
      type: 'call',
      payload: {
        roomId: 'room-f7',
        mediaType: 'video',
        calleeAccounts: ['callee_21'],
        calleeName: '英梦华',
        timeoutSec: 30,
        userData: '{}',
      },
    })
    await flushMicrotasks()

    // First permission request is microphone-only, never camera.
    expect(harness.permissionRequests[0]).toMatchObject({ camera: false, microphone: true })
    // Outgoing signaling fired immediately without waiting for camera permission!
    expect(harness.engine.calls).toHaveBeenCalledTimes(1)
    expect(harness.engine.calls).toHaveBeenCalledWith(expect.objectContaining({
      strRoomID: 'room-f7',
      type: 2,
      userIDList: ['callee_21'],
    }))
    expect(harness.events.some(e => e.type === 'calling' && e.roomId === 'room-f7')).toBe(true)
    // Camera permission is requested asynchronously AFTER engine.calls() completed.
    expect(harness.permissionRequests[1]).toMatchObject({ camera: true, microphone: false })
    expect(harness.events.some(e => e.type === 'fatal_error' || e.type === 'permission_denied')).toBe(false)

    // Even if the camera permission request eventually times out (20s), call stays alive with degraded notice.
    await vi.advanceTimersByTimeAsync(20_001)
    await flushMicrotasks()
    expect(harness.events.some(e => e.type === 'fatal_error' || e.type === 'permission_denied')).toBe(false)
    expect(document.getElementById('video-notice')?.textContent).toContain('摄像头权限确认超时')
  })

  it('emits media_tainted on openCamera 4s timeout and closes late-resolving openCamera immediately (F3)', async () => {
    const openCamDeferred = deferred<void>()
    const engine = createMockEngine()
    engine.openCamera.mockImplementation(() => openCamDeferred.promise)

    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: true })
    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-f3', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()

    expect(engine.calls).toHaveBeenCalledTimes(1)
    expect(engine.openCamera).toHaveBeenCalledTimes(1)
    expect(engine.closeCamera).not.toHaveBeenCalled()

    // Advance past CAMERA_OPEN_TIMEOUT_MS (4000ms) -> degrades local video & emits media_tainted.
    await vi.advanceTimersByTimeAsync(4_001)
    await flushMicrotasks()

    expect(harness.events.some(e => e.type === 'media_tainted' && e.reason === 'camera_open_timeout')).toBe(true)
    expect(harness.events.some(e => e.type === 'fatal_error')).toBe(false)
    expect(document.getElementById('video-notice')?.textContent).toContain('摄像头启动超时')
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('false')

    // openCamera resolves late at 5s -> must immediately call originEngine.closeCamera() so capture does not silently publish!
    openCamDeferred.resolve()
    await flushMicrotasks()
    expect(engine.closeCamera).toHaveBeenCalledTimes(1)
  })

  it('bypasses deadlocked closeCamera during hangup on tainted/in-flight engine so remote hangup signaling fires (F6)', async () => {
    const neverOpen = new Promise<void>(() => {})
    const neverClose = new Promise<void>(() => {})
    const engine = createMockEngine()
    engine.openCamera.mockImplementation(() => neverOpen)
    engine.closeCamera.mockImplementation(() => neverClose)

    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: true })
    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-f6', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    expect(engine.openCamera).toHaveBeenCalledTimes(1)

    // Hang up while openCamera is still hung (before 4s timeout).
    harness.sendHost({ type: 'hangup', payload: {} })
    await flushMicrotasks()

    // Deadlocked closeCamera was bypassed; remote hangup signaling fired!
    expect(engine.closeCamera).not.toHaveBeenCalled()
    expect(engine.JSCallNativeFunctionPromise).toHaveBeenCalledWith('hangup')
    expect(harness.events.some(e => e.type === 'media_tainted')).toBe(true)
    expect(harness.events.some(e => e.type === 'end')).toBe(true)
  })

  it('isolates stale Call #1 openCamera from Call #2 camera ownership while still closing orphaned Call #1 camera (F4)', async () => {
    const call1Open = deferred<void>()
    const engine = createMockEngine()
    engine.openCamera.mockImplementation(() => call1Open.promise)

    // Scenario A: Call #1 hangs up while openCamera is in-flight, and no Call #2 owns the camera -> late resolve closes Call #1's camera!
    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: true })
    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-f4-a', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    harness.sendHost({ type: 'hangup', payload: {} })
    await flushMicrotasks()
    expect(engine.closeCamera).toHaveBeenCalledTimes(0)

    call1Open.resolve()
    await flushMicrotasks()
    expect(engine.closeCamera).toHaveBeenCalledTimes(1)

    // Scenario B: Within a single live call, op #1 is superseded by op #2 -> stale op #1 resolving must NOT touch op #2!
    const open1 = deferred<void>()
    const open2 = deferred<void>()
    let subCount = 0
    const engineB = createMockEngine()
    engineB.openCamera.mockImplementation(() => {
      subCount += 1
      return subCount === 1 ? open1.promise : open2.promise
    })
    const harnessB = await mountDesktopCallHarness({ engine: engineB, autoGrantMic: true, autoGrantCamera: true })
    harnessB.sendHost({
      type: 'call',
      payload: { roomId: 'room-f4-b', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    expect(engineB.openCamera).toHaveBeenCalledTimes(1)

    // Toggle camera off (closeCamera resolves) then toggle camera back on to start op #2 while op #1 is still unresolved.
    harnessB.sendHost({ type: 'toggle_camera', payload: {} })
    await flushMicrotasks()
    expect(engineB.closeCamera).toHaveBeenCalledTimes(1)
    harnessB.sendHost({ type: 'toggle_camera', payload: {} })
    await flushMicrotasks()
    expect(engineB.openCamera).toHaveBeenCalledTimes(2)

    open2.resolve()
    await flushMicrotasks()
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('true')

    // Now stale op #1 resolves late — MUST NOT close op #2's camera or flip active to false!
    open1.resolve()
    await flushMicrotasks()
    expect(engineB.closeCamera).toHaveBeenCalledTimes(1)
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('true')
  })

  it('blocks camera device popover and getDeviceList("camera") on unsupported-client or before camera grant (F2)', async () => {
    const harness = await mountDesktopCallHarness({
      autoGrantMic: true,
      autoGrantCamera: true,
      cameraStatus: 'unsupported-client',
      cameraMessage: '当前桌面端版本需更新才能开启摄像头，已关闭本地画面继续通话',
    })

    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-f2', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()

    const cameraButton = document.getElementById('button-toggle-camera') as HTMLButtonElement
    expect(cameraButton).toBeTruthy()
    expect(harness.engine.openCamera).not.toHaveBeenCalled()

    // Hover and focus camera button -> must NOT open popover or invoke engine.getDeviceList('camera')!
    cameraButton.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    cameraButton.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await flushMicrotasks()

    expect(harness.engine.getDeviceList).not.toHaveBeenCalledWith('camera')
    expect((document.getElementById('device-popover') as HTMLElement).hidden).toBe(true)
    expect(document.getElementById('video-notice')?.textContent).toContain('需更新才能开启摄像头')
  })

  it('keeps videoEnabled truthful on closeCamera failure and taints engine on closeCamera timeout (F5)', async () => {
    const engine = createMockEngine()
    engine.closeCamera.mockRejectedValueOnce(new Error('transient camera error'))
    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: true })

    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-f5', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('true')

    // Non-timeout close failure: keeps videoEnabled true and prompts retry, does NOT taint engine.
    harness.sendHost({ type: 'toggle_camera', payload: {} })
    await flushMicrotasks()
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('true')
    expect(document.getElementById('video-notice')?.textContent).toContain('摄像头关闭失败')
    expect(harness.events.some(e => e.type === 'media_tainted')).toBe(false)

    // Timeout close failure: marks engine tainted and emits media_tainted after 1500ms.
    engine.closeCamera.mockImplementationOnce(() => new Promise<void>(() => {}))
    harness.sendHost({ type: 'toggle_camera', payload: {} })
    await vi.advanceTimersByTimeAsync(1_501)
    await flushMicrotasks()

    expect(harness.events.some(e => e.type === 'media_tainted' && e.reason === 'camera_close_timeout')).toBe(true)
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('false')
    expect(document.getElementById('video-notice')?.textContent).toContain('摄像头关闭超时')
  })

  it('prevents stale op1 timeout from flipping op2 active video to false while still emitting media_tainted (R2 F4)', async () => {
    const open1 = deferred<void>()
    const open2 = deferred<void>()
    let count = 0
    const engine = createMockEngine()
    engine.openCamera.mockImplementation(() => {
      count += 1
      return count === 1 ? open1.promise : open2.promise
    })

    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: true })
    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-r2-f4', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    expect(engine.openCamera).toHaveBeenCalledTimes(1)

    // Toggle camera off then on -> op2 supersedes op1 and succeeds immediately.
    harness.sendHost({ type: 'toggle_camera', payload: {} })
    await flushMicrotasks()
    harness.sendHost({ type: 'toggle_camera', payload: {} })
    await flushMicrotasks()
    open2.resolve()
    await flushMicrotasks()
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('true')

    // Advance past 4000ms so superseded op1 hits its timeout -> MUST keep op2 active while emitting media_tainted for post-call quarantine!
    await vi.advanceTimersByTimeAsync(4_001)
    await flushMicrotasks()
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('true')
    expect(harness.events.some(e => e.type === 'media_tainted' && e.reason === 'stale_camera_open_timeout')).toBe(true)

    // User can STILL toggle op2 off cleanly!
    harness.sendHost({ type: 'toggle_camera', payload: {} })
    await flushMicrotasks()
    expect(engine.closeCamera).toHaveBeenCalledTimes(2)
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('false')
  })

  it('prevents out-of-order concurrent camera permission results from re-opening a camera the user turned off (R2 F3)', async () => {
    const engine = createMockEngine()
    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: false })

    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-r2-f3', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    // Outgoing async camera requested permission #1 (pending).
    const camReq1 = harness.permissionRequests.find(req => req.camera === true)!
    expect(camReq1).toBeDefined()

    // ON_CALL_BEGIN fires while permission #1 is still pending -> issues camera permission #2.
    const beginPromise = engine.emitEvent('onCallBegin', { strRoomID: 'room-r2-f3', callId: 'call-f3', callMediaType: 2 })
    await flushMicrotasks()
    const camReqs = harness.permissionRequests.filter(req => req.camera === true)
    expect(camReqs.length).toBeGreaterThanOrEqual(2)
    const camReq2 = camReqs[1]!

    // Permission #2 resolves first -> camera opens.
    harness.replyPermission(String(camReq2.requestId), {
      cameraRequested: true,
      microphoneRequested: false,
      cameraGranted: true,
      microphoneGranted: true,
      cameraStatus: 'granted',
      microphoneStatus: 'not-requested',
      granted: true,
    })
    await beginPromise
    await flushMicrotasks()
    expect(engine.openCamera).toHaveBeenCalledTimes(1)
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('true')

    // User explicitly turns camera OFF.
    harness.sendHost({ type: 'toggle_camera', payload: {} })
    await flushMicrotasks()
    expect(engine.closeCamera).toHaveBeenCalledTimes(1)
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('false')

    // Stale permission #1 resolves late -> MUST NOT re-open camera!
    harness.replyPermission(String(camReq1.requestId), {
      cameraRequested: true,
      microphoneRequested: false,
      cameraGranted: true,
      microphoneGranted: true,
      cameraStatus: 'granted',
      microphoneStatus: 'not-requested',
      granted: true,
    })
    await flushMicrotasks()
    expect(engine.openCamera).toHaveBeenCalledTimes(1)
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('false')
  })

  it('bounds first-time closeCamera hang on normal hangup and guarantees remote hangup signaling + media_tainted before end (R2 F5)', async () => {
    const engine = createMockEngine()
    engine.closeCamera.mockImplementation(() => new Promise<void>(() => {}))
    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: true })

    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-r2-f5', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    expect(engine.openCamera).toHaveBeenCalledTimes(1)
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('true')

    // Hang up while camera was previously healthy, and closeCamera hangs for the VERY FIRST time.
    harness.sendHost({ type: 'hangup', payload: {} })
    await vi.advanceTimersByTimeAsync(501)
    await flushMicrotasks()

    const taintedIdx = harness.events.findIndex(e => e.type === 'media_tainted')
    const endIdx = harness.events.findIndex(e => e.type === 'end')
    expect(taintedIdx).toBeGreaterThanOrEqual(0)
    expect(endIdx).toBeGreaterThan(taintedIdx)
    // Remote hangup signaling STILL fired despite deadlocked closeCamera!
    expect(engine.JSCallNativeFunctionPromise).toHaveBeenCalledWith('hangup')
  })

  it('orders terminal cleanup before end and prevents stale remote cleanup from wiping Call #2 (R2 F2)', async () => {
    const slowClose = deferred<void>()
    const engine = createMockEngine()
    engine.closeCamera.mockImplementationOnce(() => slowClose.promise)
    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: true })

    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-r2-f2-1', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    expect(engine.openCamera).toHaveBeenCalledTimes(1)

    // Remote end triggers finalizeTerminalState; closeCamera is still pending (300ms).
    const endPromise = engine.emitEvent('onCallEnd', { strRoomID: 'room-r2-f2-1' })
    await flushMicrotasks()
    // End event MUST NOT have been emitted yet while closeCamera is still running!
    expect(harness.events.some(e => e.type === 'end')).toBe(false)

    // Even if a second call is forced in before slowClose settles, old cleanup must NOT wipe Call #2's state or mic!
    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-r2-f2-2', mediaType: 'audio', calleeAccounts: ['callee_22'], calleeName: '第二位' },
    })
    await flushMicrotasks()
    expect(engine.calls).toHaveBeenCalledTimes(2)
    const closeMicCountBefore = engine.closeMicrophone.mock.calls.length

    slowClose.resolve()
    await endPromise
    await flushMicrotasks()

    expect(engine.closeMicrophone.mock.calls.length).toBe(closeMicCountBefore)
    expect(harness.events.some(e => e.type === 'calling' && e.roomId === 'room-r2-f2-2')).toBe(true)
    expect(document.getElementById('call-name')?.textContent).toBe('第二位')
  })

  it('runs bounded local media cleanup before emitting ending state snapshot and taints if stopRemoteView hangs (R3 F1)', async () => {
    const engine = createMockEngine()
    engine.stopRemoteView.mockImplementation(() => new Promise<void>(() => {}))
    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: true })

    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-r3-f1', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    await engine.emitEvent('onCallBegin', { strRoomID: 'room-r3-f1', callId: 'call-r3-f1', callMediaType: 2 })
    await engine.emitEvent('userVideoAvailable', { userID: 'callee_21', isVideoAvailable: true })
    await flushMicrotasks()
    expect(engine.startRemoteView).toHaveBeenCalledTimes(1)

    const eventsBeforeEnd = harness.events.length
    const endPromise = engine.emitEvent('onCallEnd', { strRoomID: 'room-r3-f1', callId: 'call-r3-f1' })
    await flushMicrotasks()

    // Local camera & microphone MUST already be closed even while stopRemoteView is hung,
    // and NO state(phase=ending, hasActiveCall=false) may be emitted before cleanup finishes!
    expect(engine.closeCamera).toHaveBeenCalledTimes(1)
    expect(engine.closeMicrophone).toHaveBeenCalledTimes(1)
    const prematureEnding = harness.events.slice(eventsBeforeEnd).some(e => e.type === 'state' && e.phase === 'ending' && e.hasActiveCall === false)
    expect(prematureEnding).toBe(false)

    // After 400ms stopRemoteView timeout -> emits media_tainted BEFORE ending state and end event!
    await vi.advanceTimersByTimeAsync(401)
    await endPromise
    await flushMicrotasks()
    const after = harness.events.slice(eventsBeforeEnd)
    const taintedIdx = after.findIndex(e => e.type === 'media_tainted' && e.reason === 'stop_remote_view_timeout')
    const endIdx = after.findIndex(e => e.type === 'end')
    expect(taintedIdx).toBeGreaterThanOrEqual(0)
    expect(endIdx).toBeGreaterThan(taintedIdx)
  })

  it('retries closeCamera on non-timeout terminal rejection and taints engine if close remains unconfirmed (R3 F2)', async () => {
    const engine = createMockEngine()
    engine.closeCamera.mockRejectedValue(new Error('device busy'))
    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: true })

    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-r3-f2', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()

    harness.sendHost({ type: 'hangup', payload: {} })
    await flushMicrotasks()

    // Retried once (2 attempts total), then marked tainted BEFORE emitting end!
    expect(engine.closeCamera).toHaveBeenCalledTimes(2)
    const taintedIdx = harness.events.findIndex(e => e.type === 'media_tainted' && e.reason === 'camera_close_failed_on_terminal')
    const endIdx = harness.events.findIndex(e => e.type === 'end')
    expect(taintedIdx).toBeGreaterThanOrEqual(0)
    expect(endIdx).toBeGreaterThan(taintedIdx)
  })

  it('does not flip active camera off when an earlier superseded camera permission request times out (R3 F3)', async () => {
    const engine = createMockEngine()
    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: false })

    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-r3-f3', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    const camReq1 = harness.permissionRequests.find(req => req.camera === true)!

    const beginPromise = engine.emitEvent('onCallBegin', { strRoomID: 'room-r3-f3', callId: 'call-r3-f3', callMediaType: 2 })
    await flushMicrotasks()
    const camReq2 = harness.permissionRequests.filter(req => req.camera === true)[1]!
    expect(camReq2).toBeDefined()

    // Request #2 succeeds and opens camera; request #1 is left unanswered until its 20s timeout.
    harness.replyPermission(String(camReq2.requestId), {
      cameraRequested: true,
      microphoneRequested: false,
      cameraGranted: true,
      microphoneGranted: true,
      cameraStatus: 'granted',
      microphoneStatus: 'not-requested',
      granted: true,
    })
    await beginPromise
    await flushMicrotasks()
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('true')

    // Advance 20s so stale request #1 times out -> MUST NOT turn active camera state to false!
    await vi.advanceTimersByTimeAsync(20_001)
    await flushMicrotasks()
    expect(document.getElementById('button-toggle-camera')?.dataset.active).toBe('true')
    expect(engine.closeCamera).not.toHaveBeenCalled()
  })

  it('invokes real __rawCloseCamera for late-resolving openCamera even while hangup signaling is still pending (R3 F4 & F5)', async () => {
    const openCam = deferred<void>()
    const slowMicClose = deferred<void>()
    const engine = createMockEngine()
    engine.openCamera.mockImplementation(() => openCam.promise)
    engine.closeMicrophone.mockImplementation(() => slowMicClose.promise)

    const harness = await mountDesktopCallHarness({ engine, autoGrantMic: true, autoGrantCamera: true })
    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-r3-f4', mediaType: 'video', calleeAccounts: ['callee_21'], calleeName: '英梦华' },
    })
    await flushMicrotasks()
    expect(engine.openCamera).toHaveBeenCalledTimes(1)

    // Hang up while openCamera is in-flight and closeMicrophone is slow (hangup signaling stays pending > 400ms).
    harness.sendHost({ type: 'hangup', payload: {} })
    await flushMicrotasks()

    // Late openCamera resolves while engine.hangup() is still awaiting slowMicClose -> MUST invoke REAL closeCamera!
    openCam.resolve()
    await flushMicrotasks()
    expect(engine.closeCamera).toHaveBeenCalledTimes(1)

    // Advance past 400ms hangup wait + 400ms cleanup closeMicrophone timeout -> media_tainted emitted so host will NOT reuse!
    await vi.advanceTimersByTimeAsync(850)
    await flushMicrotasks()
    expect(harness.events.some(e => e.type === 'media_tainted')).toBe(true)
    expect(harness.events.some(e => e.type === 'end')).toBe(true)

    // Even if a new call starts before 2000ms fallback timeout, fallback MUST NOT fire hangup against the new call!
    harness.sendHost({
      type: 'call',
      payload: { roomId: 'room-r3-f5-new', mediaType: 'audio', calleeAccounts: ['callee_22'], calleeName: '新通话' },
    })
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(2_100)
    await flushMicrotasks()
    expect(engine.JSCallNativeFunctionPromise).not.toHaveBeenCalledWith('hangup')
  })

  it('includes outgoingOnly in bootstrap reuse signature, detaches old listeners on a shared SDK bus, and deduplicates KICKED_OUT teardown (B11/R2-001)', async () => {
    const sharedListeners = new Map<string, Array<(payload: Record<string, unknown>) => unknown>>()
    const createSharedMockEngine = () => {
      const e = createMockEngine()
      e.on.mockImplementation((name: string, handler: (payload: Record<string, unknown>) => unknown) => {
        const list = sharedListeners.get(name) ?? []
        list.push(handler)
        sharedListeners.set(name, list)
      })
      e.off.mockImplementation((name: string, handler: (payload: Record<string, unknown>) => unknown) => {
        const list = sharedListeners.get(name)
        if (list) sharedListeners.set(name, list.filter(item => item !== handler))
      })
      e.emitEvent = async (name: string, payload: Record<string, unknown> = {}) => {
        for (const handler of [...(sharedListeners.get(name) ?? [])]) {
          await handler(payload)
        }
      }
      return e
    }
    const firstEngine = createSharedMockEngine()
    const secondEngine = createSharedMockEngine()
    let instanceCount = 0
    const mockChatListeners = new Map<string, Array<() => void>>()
    const mockTencentChat = {
      EVENT: { SDK_READY: 'sdkStateReady', KICKED_OUT: 'kickedOut' },
      create: vi.fn(() => ({
        on: vi.fn((ev: string, fn: () => void) => {
          const list = mockChatListeners.get(ev) ?? []; list.push(fn); mockChatListeners.set(ev, list)
        }),
        off: vi.fn(),
        getLoginUser: vi.fn(() => 'caller_11'),
        logout: vi.fn(async () => undefined),
        destroy: vi.fn(async () => undefined),
      })),
    }
    const mockCallEngineModule = {
      TUICallType: { AUDIO_CALL: 1, VIDEO_CALL: 2 },
      TUICallEvent: {
        ON_CALL_RECEIVED: 'onCallReceived', USER_ACCEPT: 'userAccept', USER_ENTER: 'userEnter',
        USER_VIDEO_AVAILABLE: 'userVideoAvailable', USER_AUDIO_AVAILABLE: 'userAudioAvailable',
        USER_VOICE_VOLUME: 'userVoiceVolume', ON_CALL_BEGIN: 'onCallBegin', ON_CALL_END: 'onCallEnd',
        REJECT: 'reject', NO_RESP: 'noResp', LINE_BUSY: 'lineBusy', ON_CALL_NOT_CONNECTED: 'onCallNotConnected',
        DEVICED_UPDATED: 'deviceUpdated', ON_USER_NETWORK_QUALITY_CHANGED: 'onUserNetworkQualityChanged',
        KICKED_OUT: 'kickedOut', ERROR: 'error',
      },
      TUICallEngine: {
        isWasmReady: true,
        createInstance: vi.fn(() => (++instanceCount === 1 ? firstEngine : secondEngine)),
      },
    }
    const events: BridgeMessage[] = []
    const hostQueue: string[] = []
    let subscriber: (() => void) | null = null
    document.body.innerHTML = '<div id="app"></div>'
    Object.defineProperty(window, '__JOTMO_DESKTOP_CALL_HOST__', {
      configurable: true, writable: true,
      value: {
        onHostMessage: (raw: string) => { hostQueue.push(raw); subscriber?.() },
        drain: () => hostQueue.splice(0, hostQueue.length),
        subscribe: (fn: () => void) => { subscriber = fn; return () => { if (subscriber === fn) subscriber = null } },
      },
    })
    Object.defineProperty(window, 'JotmoDesktopCallBridge', {
      configurable: true, writable: true,
      value: {
        postMessage: (raw: string) => {
          const parsed = JSON.parse(raw) as BridgeMessage
          events.push(parsed)
          if (parsed.type === 'media_permission_request') {
            hostQueue.push(JSON.stringify({
              type: 'media_permission_result',
              payload: { requestId: parsed.requestId, cameraRequested: false, microphoneRequested: true, cameraGranted: true, microphoneGranted: true, cameraStatus: 'not-requested', microphoneStatus: 'granted', granted: true, message: '' },
            }))
            subscriber?.()
          }
        },
      },
    })
    new Function(
      'TencentChat',
      'createIMBridge',
      'imBridgePayload',
      'import_call_engine_lite_js',
      'LOCAL_VIDEO_ID',
      'REMOTE_VIDEO_ID',
      'CALL_MEDIA',
      'CALL_PHASE',
      'IOS_OFFLINE_PUSH_TYPE_VOIP',
      'state',
      'initCallState',
      'safeString',
      'safeNumber',
      'createBridgeProtocol',
      'createDomView',
      'createMediaControls',
      'createTrtcSession',
      DESKTOP_CALL_BODY,
    )(
      mockTencentChat,
      createIMBridge,
      imBridgePayload,
      mockCallEngineModule,
      LOCAL_VIDEO_ID,
      REMOTE_VIDEO_ID,
      CALL_MEDIA,
      CALL_PHASE,
      IOS_OFFLINE_PUSH_TYPE_VOIP,
      state,
      initCallState,
      safeString,
      safeNumber,
      createBridgeProtocol,
      createDomView,
      createMediaControls,
      createTrtcSession,
    )
    await flushMicrotasks()

    const basePayload = { sdkAppId: 1400000001, userId: 'caller_11', userSig: 'sig_test', nickName: 'Caller', avatar: '' }
    // 1) Bootstrap outgoingOnly=true -> must NOT bind ON_CALL_RECEIVED.
    hostQueue.push(JSON.stringify({ type: 'bootstrap', payload: { ...basePayload, outgoingOnly: true } }))
    subscriber?.()
    await flushMicrotasks()
    expect(firstEngine.on).not.toHaveBeenCalledWith('onCallReceived', expect.any(Function))

    // 2) Re-bootstrap with outgoingOnly=false -> MUST detach old listeners on shared bus & rebuild engine!
    const oldBeginCount = sharedListeners.get('onCallBegin')?.length ?? 0
    expect(oldBeginCount).toBe(1)
    hostQueue.push(JSON.stringify({ type: 'bootstrap', payload: { ...basePayload, outgoingOnly: false } }))
    subscriber?.()
    await flushMicrotasks()
    expect(firstEngine.off).toHaveBeenCalled()
    expect(firstEngine.destroyInstance).toHaveBeenCalledTimes(1)
    expect(secondEngine.on).toHaveBeenCalledWith('onCallReceived', expect.any(Function))
    // Shared bus must contain only the NEW engine's listener (1 total, not 2!).
    expect(sharedListeners.get('onCallBegin')).toHaveLength(1)

    // 3) acceptIncomingCall closes microphone if engine.accept() throws!
    secondEngine.accept.mockRejectedValueOnce(new Error('accept failed'))
    await secondEngine.emitEvent('onCallReceived', { strRoomID: 'room-inc', callId: 'c-inc', callMediaType: 1, sponsor: 'caller_22' })
    await flushMicrotasks()
    hostQueue.push(JSON.stringify({ type: 'accept', payload: {} }))
    subscriber?.()
    await flushMicrotasks()
    expect(secondEngine.openMicrophone).toHaveBeenCalledTimes(1)
    expect(secondEngine.closeMicrophone).toHaveBeenCalledTimes(1)

    // 4) IM KICKED_OUT + TUICallEvent KICKED_OUT + concurrent host logout deduplicates im_kicked and destroys engine/IM strictly once (R1-005).
    for (const cb of mockChatListeners.get('kickedOut') ?? []) cb()
    const kickPromise = secondEngine.emitEvent('kickedOut', {})
    hostQueue.push(JSON.stringify({ type: 'logout', payload: {} }))
    subscriber?.()
    await kickPromise
    await flushMicrotasks()
    expect(events.filter(e => e.type === 'im_kicked')).toHaveLength(1)
    expect(secondEngine.destroyInstance).toHaveBeenCalledTimes(1)
  })

  it('destroys created engine when bootstrap login rejects (B11)', async () => {
    const engine = createMockEngine()
    engine.login.mockRejectedValueOnce(new Error('login rejected'))
    const mockTencentChat = {
      EVENT: { SDK_READY: 'sdkStateReady', KICKED_OUT: 'kickedOut' },
      create: vi.fn(() => ({
        on: vi.fn(), off: vi.fn(), getLoginUser: vi.fn(() => 'caller_11'),
        logout: vi.fn(async () => undefined), destroy: vi.fn(async () => undefined),
      })),
    }
    const mockCallEngineModule = {
      TUICallType: { AUDIO_CALL: 1, VIDEO_CALL: 2 },
      TUICallEvent: {
        ON_CALL_RECEIVED: 'onCallReceived', USER_ACCEPT: 'userAccept', USER_ENTER: 'userEnter',
        USER_VIDEO_AVAILABLE: 'userVideoAvailable', USER_AUDIO_AVAILABLE: 'userAudioAvailable',
        USER_VOICE_VOLUME: 'userVoiceVolume', ON_CALL_BEGIN: 'onCallBegin', ON_CALL_END: 'onCallEnd',
        REJECT: 'reject', NO_RESP: 'noResp', LINE_BUSY: 'lineBusy', ON_CALL_NOT_CONNECTED: 'onCallNotConnected',
        DEVICED_UPDATED: 'deviceUpdated', ON_USER_NETWORK_QUALITY_CHANGED: 'onUserNetworkQualityChanged',
        KICKED_OUT: 'kickedOut', ERROR: 'error',
      },
      TUICallEngine: { isWasmReady: true, createInstance: vi.fn(() => engine) },
    }
    const hostQueue: string[] = []
    let subscriber: (() => void) | null = null
    document.body.innerHTML = '<div id="app"></div>'
    Object.defineProperty(window, '__JOTMO_DESKTOP_CALL_HOST__', {
      configurable: true, writable: true,
      value: {
        onHostMessage: (raw: string) => { hostQueue.push(raw); subscriber?.() },
        drain: () => hostQueue.splice(0, hostQueue.length),
        subscribe: (fn: () => void) => { subscriber = fn; return () => { if (subscriber === fn) subscriber = null } },
      },
    })
    Object.defineProperty(window, 'JotmoDesktopCallBridge', {
      configurable: true, writable: true,
      value: { postMessage: vi.fn() },
    })
    new Function(
      'TencentChat',
      'createIMBridge',
      'imBridgePayload',
      'import_call_engine_lite_js',
      'LOCAL_VIDEO_ID',
      'REMOTE_VIDEO_ID',
      'CALL_MEDIA',
      'CALL_PHASE',
      'IOS_OFFLINE_PUSH_TYPE_VOIP',
      'state',
      'initCallState',
      'safeString',
      'safeNumber',
      'createBridgeProtocol',
      'createDomView',
      'createMediaControls',
      'createTrtcSession',
      DESKTOP_CALL_BODY,
    )(
      mockTencentChat,
      createIMBridge,
      imBridgePayload,
      mockCallEngineModule,
      LOCAL_VIDEO_ID,
      REMOTE_VIDEO_ID,
      CALL_MEDIA,
      CALL_PHASE,
      IOS_OFFLINE_PUSH_TYPE_VOIP,
      state,
      initCallState,
      safeString,
      safeNumber,
      createBridgeProtocol,
      createDomView,
      createMediaControls,
      createTrtcSession,
    )
    await flushMicrotasks()
    hostQueue.push(JSON.stringify({
      type: 'bootstrap',
      payload: { sdkAppId: 1400000001, userId: 'caller_11', userSig: 'bad', nickName: '', avatar: '', outgoingOnly: false },
    }))
    subscriber?.()
    await flushMicrotasks()
    expect(engine.destroyInstance).toHaveBeenCalledTimes(1)
  })
})
