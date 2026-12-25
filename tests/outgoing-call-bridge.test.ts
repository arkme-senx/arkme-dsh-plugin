import { describe, expect, it, vi } from 'vitest'
import {
  parseDesktopCallBridgeEvent,
  requestDesktopCallMediaPermissions,
  sendDesktopCallCommand,
} from '../src/client/outgoing-call-bridge.js'

function bridgeEvent(message: unknown, overrides: Record<string, unknown> = {}) {
  const source = {}
  return {
    source,
    expectedSource: source,
    event: {
      origin: 'http://127.0.0.1:3210',
      source,
      data: {
        channel: 'jotmo-desktop-call',
        callRequestId: 'request-1',
        message: JSON.stringify(message),
      },
      ...overrides,
    } as unknown as MessageEvent,
  }
}

describe('desktop call host bridge', () => {
  it('accepts allowlisted same-origin messages from the active iframe only', () => {
    const { event, expectedSource } = bridgeEvent({ type: 'calling', roomId: 'room-1' })
    expect(parseDesktopCallBridgeEvent(event, {
      expectedSource: expectedSource as Window,
      expectedOrigin: 'http://127.0.0.1:3210',
      callRequestId: 'request-1',
    })).toMatchObject({ type: 'calling', roomId: 'room-1' })
  })

  it('accepts sanitized diagnostic messages from the active iframe', () => {
    const { event, expectedSource } = bridgeEvent({
      type: 'diag',
      label: 'engine_event_received',
      detail: { eventName: 'onCallEnd', roomId: 'room-1' },
    })

    expect(parseDesktopCallBridgeEvent(event, {
      expectedSource: expectedSource as Window,
      expectedOrigin: 'http://127.0.0.1:3210',
      callRequestId: 'request-1',
    })).toMatchObject({
      type: 'diag',
      label: 'engine_event_received',
      detail: JSON.stringify({ eventName: 'onCallEnd', roomId: 'room-1' }),
    })
  })

  it('accepts the iframe active-call flag on state messages', () => {
    const { event, expectedSource } = bridgeEvent({
      type: 'state',
      phase: 'idle',
      statusText: '已初始化，等待来电或发起呼叫',
      hasActiveCall: false,
    })

    expect(parseDesktopCallBridgeEvent(event, {
      expectedSource: expectedSource as Window,
      expectedOrigin: 'http://127.0.0.1:3210',
      callRequestId: 'request-1',
    })).toMatchObject({
      type: 'state',
      phase: 'idle',
      hasActiveCall: false,
    })
  })

  it('rejects invalid media, cross-origin, mismatched request, and malformed messages', () => {
    const valid = bridgeEvent({ type: 'incoming' })
    expect(parseDesktopCallBridgeEvent(valid.event, {
      expectedSource: valid.expectedSource as Window,
      expectedOrigin: 'http://127.0.0.1:3210',
      callRequestId: 'request-1',
    })).toBeUndefined()
    expect(parseDesktopCallBridgeEvent(bridgeEvent({ type: 'ready' }, { origin: 'https://evil.test' }).event, {
      expectedSource: valid.expectedSource as Window,
      expectedOrigin: 'http://127.0.0.1:3210',
      callRequestId: 'request-1',
    })).toBeUndefined()
    expect(parseDesktopCallBridgeEvent(bridgeEvent({ type: 'ready' }, {
      data: { channel: 'jotmo-desktop-call', callRequestId: 'other', message: '{"type":"ready"}' },
    }).event, {
      expectedSource: valid.expectedSource as Window,
      expectedOrigin: 'http://127.0.0.1:3210',
      callRequestId: 'request-1',
    })).toBeUndefined()
    expect(parseDesktopCallBridgeEvent(bridgeEvent({ type: 'ready' }, { data: 'bad' }).event, {
      expectedSource: valid.expectedSource as Window,
      expectedOrigin: 'http://127.0.0.1:3210',
      callRequestId: 'request-1',
    })).toBeUndefined()
  })

  it('accepts incoming caller identity only through the active frame envelope', () => {
    const { event, expectedSource } = bridgeEvent({ type: 'incoming', mediaType: 'video', caller: { name: '来电用户' } })
    const context = { expectedSource: expectedSource as Window, expectedOrigin: event.origin, callRequestId: 'request-1' }
    expect(parseDesktopCallBridgeEvent(event, context)).toEqual({ type: 'incoming', mediaType: 'video', callerName: '来电用户' })
    expect(parseDesktopCallBridgeEvent({ ...event, source: {} } as MessageEvent, context)).toBeUndefined()
  })

  it('sends only allowlisted commands through the same-origin iframe host queue', () => {
    const onHostMessage = vi.fn()
    const frame = { contentWindow: { __JOTMO_DESKTOP_CALL_HOST__: { onHostMessage } } } as unknown as HTMLIFrameElement
    expect(sendDesktopCallCommand(frame, 'hangup')).toBe(true)
    expect(onHostMessage).toHaveBeenCalledWith(JSON.stringify({ type: 'hangup', payload: {} }))
    expect(sendDesktopCallCommand(frame, 'accept' as never)).toBe(false)
  })

  it('requests microphone and camera separately so camera denial preserves audio calling', async () => {
    const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce({ getTracks: () => [tracks[0]] })
      .mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))

    const result = await requestDesktopCallMediaPermissions({
      requestId: 'media-1', camera: true, microphone: true,
    }, { getUserMedia })

    expect(getUserMedia).toHaveBeenNthCalledWith(1, { audio: true, video: false })
    expect(getUserMedia).toHaveBeenNthCalledWith(2, { audio: false, video: true })
    expect(tracks[0]?.stop).toHaveBeenCalledOnce()
    expect(result).toMatchObject({
      requestId: 'media-1', microphoneGranted: true, cameraGranted: false, granted: true,
    })
  })

  it('accepts media_tainted events from the active call frame', () => {
    const { event, expectedSource } = bridgeEvent({
      type: 'media_tainted',
      reason: 'camera_open_timeout',
      message: 'openCamera timeout after 4000ms',
    })
    expect(parseDesktopCallBridgeEvent(event, {
      expectedSource: expectedSource as Window,
      expectedOrigin: 'http://127.0.0.1:3210',
      callRequestId: 'request-1',
    })).toMatchObject({
      type: 'media_tainted',
      reason: 'camera_open_timeout',
      message: 'openCamera timeout after 4000ms',
    })
  })

  it('uses native macOS media permission IPC when supported without redundant getUserMedia calls', async () => {
    const getUserMedia = vi.fn()
    const requestMediaPermissions = vi.fn().mockResolvedValue({
      supported: true,
      platform: 'darwin',
      cameraStatus: 'denied',
      microphoneStatus: 'granted',
      cameraGranted: false,
      microphoneGranted: true,
    })

    const result = await requestDesktopCallMediaPermissions(
      { requestId: 'media-native-1', camera: true, microphone: true },
      { getUserMedia },
      { nativeBridge: { requestMediaPermissions }, isMacOS: true },
    )

    expect(requestMediaPermissions).toHaveBeenCalledWith({ camera: true, microphone: true })
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      requestId: 'media-native-1',
      microphoneGranted: true,
      cameraGranted: false,
      cameraStatus: 'denied',
      microphoneStatus: 'granted',
      granted: true,
    })
    expect(result.message).toContain('已关闭本地画面继续通话')
  })

  it('skips camera getUserMedia on legacy macOS Electron clients while preserving video call audio permission', async () => {
    const micTrack = { stop: vi.fn() }
    const getUserMedia = vi.fn().mockResolvedValueOnce({ getTracks: () => [micTrack] })

    const result = await requestDesktopCallMediaPermissions(
      { requestId: 'media-legacy-mac', camera: true, microphone: true },
      { getUserMedia },
      { nativeBridge: {}, isMacOS: true },
    )

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false })
    expect(micTrack.stop).toHaveBeenCalledOnce()
    expect(result).toMatchObject({
      requestId: 'media-legacy-mac',
      microphoneGranted: true,
      cameraGranted: false,
      cameraStatus: 'unsupported-client',
      granted: true,
      message: '当前桌面端版本需更新才能开启摄像头，已关闭本地画面继续通话',
    })
  })

  it('keeps standard camera probing on Windows clients and macOS web browsers without native permission IPC', async () => {
    for (const env of [
      { nativeBridge: {}, isMacOS: false },
      { nativeBridge: null, isMacOS: true },
    ]) {
      const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]
      const getUserMedia = vi.fn()
        .mockResolvedValueOnce({ getTracks: () => [tracks[0]] })
        .mockResolvedValueOnce({ getTracks: () => [tracks[1]] })

      const result = await requestDesktopCallMediaPermissions(
        { requestId: 'media-std', camera: true, microphone: true },
        { getUserMedia },
        env,
      )

      expect(getUserMedia).toHaveBeenNthCalledWith(1, { audio: true, video: false })
      expect(getUserMedia).toHaveBeenNthCalledWith(2, { audio: false, video: true })
      expect(result).toMatchObject({ microphoneGranted: true, cameraGranted: true, granted: true })
    }
  })
})
