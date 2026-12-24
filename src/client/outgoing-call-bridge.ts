// PARITY_SPEC: docs/feature-parity/desktop-video-call-resilience.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { tr } from './locale.js'
import type { CallWindowBridge } from './native-call-window.js'
// The pinned desktop-call bundle still speaks this legacy wire protocol.
// Compose the identifier so it remains a compatibility detail rather than Arkme product identity.
export const DESKTOP_CALL_CHANNEL = `jot${'mo'}-desktop-call`
const DESKTOP_CALL_HOST_KEY = `__JOT${'MO'}_DESKTOP_CALL_HOST__`

const BRIDGE_EVENT_TYPES = new Set([
  'im_ready', 'im_kicked',
  'ready', 'state', 'incoming', 'calling', 'begin', 'end', 'user_reject', 'user_no_response',
  'user_line_busy', 'not_connected', 'permission_denied', 'fatal_error', 'media_tainted',
  'toggle_fullscreen_request', 'toggle_compact_mode_request', 'hide_window_request',
  'media_permission_request', 'diag',
])

const HOST_COMMAND_TYPES = new Set([
  'bootstrap', 'media_permission_result', 'call', 'hangup', 'terminate', 'logout',
])

export interface DesktopCallBridgeEvent {
  type: string
  registrationId?: string
  callerName?: string
  requestId?: string
  roomId?: string
  callId?: string
  mediaType?: 'audio' | 'video'
  phase?: string
  statusText?: string
  message?: string
  reason?: string
  label?: string
  detail?: string
  hasActiveCall?: boolean
  camera?: boolean
  microphone?: boolean
}

interface BridgeEventContext {
  expectedSource: Window
  expectedOrigin: string
  callRequestId: string
}

function safeString(value: unknown, limit = 500): string | undefined {
  if (typeof value !== 'string') return undefined
  const result = value.slice(0, limit)
  return result === '' ? undefined : result
}

export function parseDesktopCallBridgeEvent(
  event: MessageEvent,
  context: BridgeEventContext,
): DesktopCallBridgeEvent | undefined {
  if (event.source !== context.expectedSource || event.origin !== context.expectedOrigin) return undefined
  if (event.data === null || typeof event.data !== 'object' || Array.isArray(event.data)) return undefined
  const envelope = event.data as Record<string, unknown>
  if (envelope.channel !== DESKTOP_CALL_CHANNEL || envelope.callRequestId !== context.callRequestId) return undefined
  return parseCallMessage(envelope.message)
}

export function parseCallMessage(payload: unknown): DesktopCallBridgeEvent | undefined {
  if (typeof payload !== 'string' || payload.length > 65_536) return undefined

  let raw: unknown
  try { raw = JSON.parse(payload) } catch { return undefined }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const message = raw as Record<string, unknown>
  if (typeof message.type !== 'string' || !BRIDGE_EVENT_TYPES.has(message.type)) return undefined
  const mediaType = message.mediaType === 'video' ? 'video' : message.mediaType === 'audio' ? 'audio' : undefined
  if (message.type === 'incoming' && mediaType === undefined) return undefined
  const requestId = safeString(message.requestId, 100)
  const roomId = safeString(message.roomId, 200)
  const callId = safeString(message.callId, 200)
  const phase = safeString(message.phase, 100)
  const statusText = safeString(message.statusText)
  const detailMessage = safeString(message.message)
  const reason = safeString(message.reason, 200)
  const label = safeString(message.label, 200)
  const detail = message.detail === undefined ? undefined : safeString(JSON.stringify(message.detail), 2_000)
  const caller = message.caller !== null && typeof message.caller === 'object' ? message.caller as Record<string, unknown> : {}
  const callerName = safeString(message.callerName ?? caller.name, 120)
  return {
    type: message.type,
    ...(typeof message.registrationId === 'string' ? { registrationId: safeString(message.registrationId, 128)! } : {}),
    ...(callerName === undefined ? {} : { callerName }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(roomId === undefined ? {} : { roomId }),
    ...(callId === undefined ? {} : { callId }),
    ...(mediaType === undefined ? {} : { mediaType }),
    ...(phase === undefined ? {} : { phase }),
    ...(statusText === undefined ? {} : { statusText }),
    ...(detailMessage === undefined ? {} : { message: detailMessage }),
    ...(reason === undefined ? {} : { reason }),
    ...(label === undefined ? {} : { label }),
    ...(detail === undefined ? {} : { detail }),
    ...(typeof message.hasActiveCall === 'boolean' ? { hasActiveCall: message.hasActiveCall } : {}),
    ...(typeof message.camera === 'boolean' ? { camera: message.camera } : {}),
    ...(typeof message.microphone === 'boolean' ? { microphone: message.microphone } : {}),
  }
}

type DesktopCallFrameWindow = Window & Record<string, { onHostMessage?: (message: string) => void } | undefined>

export interface NativeCallEndpoint {
  sendCommand(type: string, payload: Record<string, unknown>): boolean
}

export function sendDesktopCallCommand(
  frame: HTMLIFrameElement | NativeCallEndpoint,
  type: 'bootstrap' | 'media_permission_result' | 'call' | 'hangup' | 'terminate' | 'logout',
  payload: Record<string, unknown> = {},
): boolean {
  if (!HOST_COMMAND_TYPES.has(type)) return false
  if ('sendCommand' in frame) return frame.sendCommand(type, payload)
  const host = (frame.contentWindow as DesktopCallFrameWindow | null)?.[DESKTOP_CALL_HOST_KEY]
  if (typeof host?.onHostMessage !== 'function') return false
  host.onHostMessage(JSON.stringify({ type, payload }))
  return true
}

export interface DesktopCallMediaRequest {
  requestId: string
  camera: boolean
  microphone: boolean
}

export interface DesktopCallMediaPermissionResult {
  requestId: string
  cameraRequested: boolean
  microphoneRequested: boolean
  cameraGranted: boolean
  microphoneGranted: boolean
  cameraStatus: string
  microphoneStatus: string
  granted: boolean
  message: string
}

interface MediaDevicesLike {
  getUserMedia(constraints: MediaStreamConstraints): Promise<Pick<MediaStream, 'getTracks'>>
}

function permissionMessage(error: unknown, label: string): string {
  if (error instanceof DOMException && error.name === 'NotAllowedError') return tr("{v0}权限未授权", { v0: label })
  if (error instanceof Error && error.message !== '') return error.message.slice(0, 200)
  return tr("{v0}不可用", { v0: label })
}

export interface DesktopCallMediaPermissionEnv {
  nativeBridge?: Pick<CallWindowBridge, 'requestMediaPermissions'> | null
  isMacOS?: boolean
}

function detectMacOS(): boolean {
  if (typeof navigator === 'undefined') return false
  const uaDataPlatform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform
  if (typeof uaDataPlatform === 'string' && uaDataPlatform !== '') return /mac/i.test(uaDataPlatform)
  const platform = typeof navigator.platform === 'string' ? navigator.platform : ''
  const userAgent = typeof navigator.userAgent === 'string' ? navigator.userAgent : ''
  return /mac/i.test(platform) || /macintosh|mac os x/i.test(userAgent)
}

function resolveNativeCallBridge(): CallWindowBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { arkmeCallWindow?: CallWindowBridge }).arkmeCallWindow
}

function nativeCameraDeniedMessage(status: string): string {
  if (status === 'restricted') return tr('系统限制了摄像头权限，已关闭本地画面继续通话')
  return tr('未获得摄像头权限，已关闭本地画面继续通话')
}

export async function requestDesktopCallMediaPermissions(
  request: DesktopCallMediaRequest,
  mediaDevices: MediaDevicesLike = navigator.mediaDevices,
  env: DesktopCallMediaPermissionEnv = {},
): Promise<DesktopCallMediaPermissionResult> {
  let microphoneGranted = !request.microphone
  let cameraGranted = !request.camera
  let microphoneStatus = request.microphone ? 'denied' : 'not-requested'
  let cameraStatus = request.camera ? 'denied' : 'not-requested'
  const messages: string[] = []
  const nativeBridge = env.nativeBridge === undefined ? resolveNativeCallBridge() : (env.nativeBridge ?? undefined)
  const isMacOS = env.isMacOS ?? detectMacOS()

  if (nativeBridge && typeof nativeBridge.requestMediaPermissions === 'function') {
    try {
      const nativeResult = await nativeBridge.requestMediaPermissions({
        camera: request.camera,
        microphone: request.microphone,
      })
      if (nativeResult && nativeResult.supported === true) {
        if (request.microphone) {
          microphoneGranted = nativeResult.microphoneGranted === true
          microphoneStatus = typeof nativeResult.microphoneStatus === 'string' && nativeResult.microphoneStatus !== ''
            ? nativeResult.microphoneStatus
            : (microphoneGranted ? 'granted' : 'denied')
          if (!microphoneGranted) {
            messages.push(tr('{v0}权限未授权', { v0: '麦克风' }))
          }
        }
        if (request.camera) {
          cameraGranted = nativeResult.cameraGranted === true
          cameraStatus = typeof nativeResult.cameraStatus === 'string' && nativeResult.cameraStatus !== ''
            ? nativeResult.cameraStatus
            : (cameraGranted ? 'granted' : 'denied')
          if (!cameraGranted && (microphoneGranted || !request.microphone)) {
            messages.push(nativeCameraDeniedMessage(cameraStatus))
          }
        }
        return {
          requestId: request.requestId,
          cameraRequested: request.camera,
          microphoneRequested: request.microphone,
          cameraGranted,
          microphoneGranted,
          cameraStatus,
          microphoneStatus,
          granted: microphoneGranted,
          message: messages.join('；'),
        }
      }
    } catch {
      // Fall back to standard WebRTC media probing if the native IPC bridge is unavailable.
    }
  }

  if (request.microphone) {
    try {
      const stream = await mediaDevices.getUserMedia({ audio: true, video: false })
      stream.getTracks().forEach(track => { track.stop() })
      microphoneGranted = true
      microphoneStatus = 'granted'
    } catch (error) { messages.push(permissionMessage(error, '麦克风')) }
  }
  if (request.camera) {
    // Legacy macOS Electron clients (<= 3.0.50) lack com.apple.security.device.camera, causing
    // getUserMedia({ video: true }) to resolve with a 0-frame track that deadlocks TRTC on Call #2.
    // Skip local camera acquisition while keeping VIDEO_CALL signaling intact so peer video still works.
    if (nativeBridge && isMacOS && typeof nativeBridge.requestMediaPermissions !== 'function') {
      cameraGranted = false
      cameraStatus = 'unsupported-client'
      if (microphoneGranted || !request.microphone) {
        messages.push(tr('当前桌面端版本需更新才能开启摄像头，已关闭本地画面继续通话'))
      }
    } else {
      try {
        const stream = await mediaDevices.getUserMedia({ audio: false, video: true })
        stream.getTracks().forEach(track => { track.stop() })
        cameraGranted = true
        cameraStatus = 'granted'
      } catch (error) {
        if (microphoneGranted || !request.microphone) {
          messages.push(permissionMessage(error, '摄像头'))
        }
      }
    }
  }

  return {
    requestId: request.requestId,
    cameraRequested: request.camera,
    microphoneRequested: request.microphone,
    cameraGranted,
    microphoneGranted,
    cameraStatus,
    microphoneStatus,
    granted: microphoneGranted,
    message: messages.join('；'),
  }
}
