import { tr, useArkmeLocale } from './locale.js'
import { useCallback, useEffect, useRef, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { ArkmeClientConfig } from '../types.js'
import { callArkme } from './api.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'
import { OutgoingCallRuntime } from './outgoing-call-runtime.js'
import { connectNativeCallWindow, nativeCallWindow } from './native-call-window.js'
import { arkmeAuthStore } from './auth-store.js'

export function outgoingCallModalLayout(compact: boolean, fullscreen: boolean): CSSProperties {
  if (fullscreen) return { width: '100vw', height: '100vh', borderRadius: 0 }
  if (compact) return { width: 160, height: 280, borderRadius: 16 }
  return {
    width: 'min(960px, calc(100vw - 32px))',
    height: 'min(640px, calc(100vh - 32px))',
    borderRadius: 20,
  }
}

const overlayStyle: CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 2_147_483_000, display: 'flex', alignItems: 'center', justifyContent: 'center',
  background: 'rgba(11, 14, 19, .52)', backdropFilter: 'blur(2px)',
}

const compactOverlayStyle: CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 2_147_483_000, pointerEvents: 'none',
}

const retainedOverlayStyle: CSSProperties = {
  position: 'fixed', left: -10_000, top: -10_000, zIndex: 0, width: 1, height: 1, overflow: 'hidden', pointerEvents: 'none',
}

const frameStyle: CSSProperties = { width: '100%', height: '100%', display: 'block', border: 0, background: 'transparent' }

export function ArkmeOutgoingCallHost() {
  useArkmeLocale()
  const runtimeRef = useRef<OutgoingCallRuntime>()
  if (runtimeRef.current === undefined) {
    runtimeRef.current = new OutgoingCallRuntime({
      currentAvatar: imageRef => arkmeAvatarImages.current(imageRef),
      loadAvatar: imageRef => arkmeAvatarImages.load(imageRef),
    })
  }
  const runtime = runtimeRef.current
  const authState = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const userId = authState.auth?.status === 'authenticated' ? authState.auth.userId : undefined
  const scope = userId === undefined ? undefined : `${authState.auth?.environment}:${userId}`
  const snapshot = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot)
  const attachCallFrame = useCallback((node: HTMLIFrameElement | null) => { runtime.attachFrame(node) }, [runtime])
  const callFrameUrl = `${snapshot.assetBasePath}/index.html?callRequestId=${encodeURIComponent(snapshot.frameId || snapshot.callRequestId || 'idle')}`

  useEffect(() => {
    if (!nativeCallWindow && (userId === undefined || scope === undefined)) {
      runtime.configureReceiver(undefined, undefined)
      return
    }
    const disconnect = nativeCallWindow && connectNativeCallWindow(runtime, nativeCallWindow)
    runtime.configureReceiver(userId, scope)
    runtime.mount()
    const onMessage = (event: MessageEvent) => { runtime.handleWindowMessage(event) }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape' && !nativeCallWindow && runtime.getSnapshot().visible) runtime.cancel() }
    window.addEventListener('message', onMessage)
    window.addEventListener('keydown', onKeyDown)
    void callArkme<ArkmeClientConfig>('auth.config')
      .then(config => { runtime.configure(config.callAssetBasePath) })
      .catch(() => undefined)
    return () => {
      window.removeEventListener('message', onMessage)
      window.removeEventListener('keydown', onKeyDown)
      runtime.dispose()
      disconnect?.()
    }
  }, [runtime, userId, scope])

  if (nativeCallWindow) return null
  if ((!snapshot.visible && !snapshot.retainFrame) || typeof document === 'undefined') return null
  const compact = snapshot.compact && !snapshot.fullscreen
  const retainedFrame = !snapshot.visible && snapshot.retainFrame
  const shellStyle: CSSProperties = retainedFrame ? {
    width: 1, height: 1, overflow: 'hidden', pointerEvents: 'none', background: 'transparent', boxShadow: 'none',
  } : {
    ...outgoingCallModalLayout(compact, snapshot.fullscreen),
    position: compact ? 'absolute' : 'relative',
    ...(compact ? { right: 24, bottom: 24 } : {}),
    overflow: 'hidden', pointerEvents: 'auto', background: '#101216',
    boxShadow: '0 24px 72px rgba(0,0,0,.32)',
  }
  const overlay = retainedFrame ? retainedOverlayStyle : compact ? compactOverlayStyle : overlayStyle
  const sectionProps = retainedFrame
    ? { 'aria-hidden': true }
    : { role: 'dialog', 'aria-modal': !compact, 'aria-label': tr("与{v0}通话", { v0: snapshot.displayName }) }

  return createPortal(<div
    style={overlay}
    onMouseDown={retainedFrame ? undefined : (event) => { if (event.target === event.currentTarget) runtime.cancel() }}
  >
    <section {...sectionProps} style={shellStyle}>
      {!retainedFrame && snapshot.phase === 'error' ? <div style={{
        width: '100%', height: '100%', display: 'grid', placeItems: 'center', padding: 32,
        boxSizing: 'border-box', color: '#fff', textAlign: 'center', fontFamily: 'PingFang SC, SF Pro Text, sans-serif',
      }}>
        <div><p style={{ margin: '0 0 18px', fontSize: 15 }}>{snapshot.error}</p><button
          type="button" onClick={() => { runtime.cancel() }} style={{
            height: 36, padding: '0 18px', border: 0, borderRadius: 18, background: '#fff', color: '#17191c', cursor: 'pointer',
          }}
        >{tr("关闭")}</button></div>
      </div> : <iframe
        key={snapshot.frameId ?? snapshot.callRequestId}
        ref={attachCallFrame}
        src={callFrameUrl}
        name={JSON.stringify({ callRequestId: snapshot.frameId ?? snapshot.callRequestId })}
        title={tr("与{v0}通话", { v0: snapshot.displayName })}
        allow="camera; microphone; autoplay"
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer"
        style={frameStyle}
        onLoad={(event) => { runtime.attachFrame(event.currentTarget) }}
      />}
    </section>
  </div>, document.body)
}
