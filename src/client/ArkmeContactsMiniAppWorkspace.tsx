// PARITY_SPEC: docs/feature-parity/contacts-miniapp.md (跨端对齐必读：桌面端嵌入式联系人系统小程序宿主、保活与宿主动作桥接)
import { useCallback, useEffect, useRef } from 'react'
import { callArkme } from './api.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { arkmeContactsMiniAppPref } from './contacts-miniapp-pref.js'
import { tr, useArkmeLocale } from './locale.js'
import { outgoingCallUi } from './outgoing-call-ui-controller.js'
import { arkmeContactsTab } from './redesign/contacts/contacts-tab-store.js'
import { arkmePrependSourceByIdentity } from './source-identity.js'
import { openTeamOutbound } from './team-outbound.js'
import { arkmeUi } from './ui-controller.js'
import {
  asPositiveInt,
  asTrimmedString,
  handleCommonWorkspaceHostAction,
  useScopedMiniAppWorkspace,
  type ResolvedWorkspaceTarget,
} from './use-scoped-miniapp-workspace.js'

// Only advertise actions that this Desktop host truly executes (zero unsupported promises).
export const SUPPORTED_CONTACTS_HOST_ACTIONS = [
  'open_chat',
  'start_call',
  'open_user_world',
  'open_team_world',
  'open_team_outbound',
  'open_team_hardware',
  'open_miniapp',
  'copy_link',
  'share_text',
] as const

export interface ArkmeContactsMiniAppWorkspaceProps {
  accountKey: string
  active: boolean
}

/**
 * Embedded `presentation: 'embedded'` MiniApp host for the official Contacts System MiniApp (`system_slug="contacts"`).
 * - Mounts fluidly inside the main workspace with zero modal chrome or phone bezel.
 * - Keeps the iframe alive when switching to Conversations (`visibility: hidden`, emits `lifecycle.pause` / `lifecycle.resume`).
 * - Keyed by `accountKey` at the shell level so switching accounts tears down the session immediately.
 */
export function ArkmeContactsMiniAppWorkspace({ accountKey, active }: ArkmeContactsMiniAppWorkspaceProps) {
  useArkmeLocale()
  const activeRef = useRef(active)
  activeRef.current = active
  const wasActiveRef = useRef(active)
  const workspaceRef = useRef<ReturnType<typeof useScopedMiniAppWorkspace> | null>(null)

  const handleHostAction = useCallback(async (
    sessionId: string,
    action: string,
    payload: Record<string, unknown>,
    ctx: { signal: AbortSignal | undefined; isStillCurrent: () => boolean },
  ): Promise<{ status: string; invalidated_scopes?: string[] }> => {
    if (!ctx.isStillCurrent()) return { status: 'cancelled' }
    const showToast = (msg: string) => workspaceRef.current?.showToast(msg)
    const common = await handleCommonWorkspaceHostAction(action, payload, {
      sessionId,
      accountKey,
      signal: ctx.signal,
      isStillCurrent: ctx.isStillCurrent,
      showToast,
      launchSource: 'contacts_miniapp',
    })
    if (common !== undefined) return common as { status: string; invalidated_scopes?: string[] }

    switch (action) {
      case 'start_call': {
        const mediaType = asTrimmedString(payload.media_type) === 'video' ? 'video' : 'audio'
        const resolved = await callArkme<ResolvedWorkspaceTarget>('miniapps.desktop.resolve-contacts-target', {
          sessionId,
          targetKind: 'direct',
          chatSessionUid: asTrimmedString(payload.chat_session_uid),
          userId: asPositiveInt(payload.user_id) || asPositiveInt(payload.peer_user_id),
          displayName: asTrimmedString(payload.display_name),
        }, ctx.signal)
        if (!ctx.isStillCurrent()) return { status: 'cancelled' }
        if (resolved.kind === 'source') {
          if (resolved.source.kind !== 'private_chat') return { status: 'failed' }
          arkmeContactsTab.clear()
          arkmeChatDirectory.publish(arkmePrependSourceByIdentity(resolved.source, arkmeChatDirectory.getSnapshot().sources))
          arkmeUi.selectSource(resolved.source)
          outgoingCallUi.request({
            sourceRef: resolved.source.sourceRef,
            displayName: resolved.source.displayName,
            mediaType,
          })
          return { status: 'executed' }
        }
        return { status: 'failed' }
      }
      case 'open_team_outbound':
      case 'open_team_hardware': {
        const userId = asPositiveInt(payload.user_id) || asPositiveInt(payload.peer_user_id)
        if (action === 'open_team_outbound' && userId > 0) {
          const resolved = await callArkme<ResolvedWorkspaceTarget>('miniapps.desktop.resolve-contacts-target', {
            sessionId,
            targetKind: 'contact_world',
            userId,
            displayName: asTrimmedString(payload.display_name),
          }, ctx.signal)
          if (!ctx.isStillCurrent()) return { status: 'cancelled' }
          if (resolved.kind === 'contact_world') {
            openTeamOutbound({
              accountKey,
              person: {
                recipient: { kind: 'directory-contact', contactRef: resolved.contactRef },
                displayName: resolved.displayName,
                ...(resolved.avatarRef ? { avatarRef: resolved.avatarRef } : {}),
              },
            })
            return { status: 'executed' }
          }
        }
        if (!ctx.isStillCurrent()) return { status: 'cancelled' }
        const jotmoId = asTrimmedString(payload.team_jotmo_id) || asTrimmedString(payload.jotmo_id)
        arkmeUi.showTeamHub({ tab: 'space', ...(jotmoId ? { teamJotmoId: jotmoId } : {}) })
        return { status: 'executed' }
      }
      default:
        return { status: 'unsupported' }
    }
  }, [accountKey])

  const workspace = useScopedMiniAppWorkspace({
    systemSlug: 'contacts',
    accountKey,
    supportedActions: SUPPORTED_CONTACTS_HOST_ACTIONS,
    loadFailedMessage: tr('联系人小程序加载失败，请重试'),
    allowLegacyOpenMiniAppUiMethod: true,
    onIframeReady: (sid) => {
      if (!activeRef.current) {
        workspaceRef.current?.postReply(sid, {
          v: 1, type: 'event', source: 'host', target: 'web', event: 'lifecycle.pause', payload: {},
        })
      }
    },
    onHostAction: handleHostAction,
  })
  workspaceRef.current = workspace

  const { session, loading, error, toast, retry, iframeRef, iframeReadyRef, postReply, syncThemeToIframe } = workspace

  // Emit lifecycle.pause / lifecycle.resume when switching between Contacts and Conversations while kept alive.
  useEffect(() => {
    const prev = wasActiveRef.current
    wasActiveRef.current = active
    const sid = session?.sessionId
    if (!sid || !iframeReadyRef.current || prev === active) return
    postReply(sid, {
      v: 1, type: 'event', source: 'host', target: 'web',
      event: active ? 'lifecycle.resume' : 'lifecycle.pause',
      payload: {},
    })
    if (active) syncThemeToIframe(sid)
  }, [active, session?.sessionId, iframeReadyRef, postReply, syncThemeToIframe])

  return (
    <div
      data-arkme-owned="contacts-miniapp-embedded"
      data-arkme-contacts-miniapp-active={active ? 'true' : 'false'}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        background: 'var(--arkme-surface, #ffffff)',
      }}
    >
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        height: 36,
        padding: '0 14px',
        borderBottom: '1px solid var(--arkme-border, #e5e7eb)',
        fontSize: 12,
        color: 'var(--arkme-secondary-text, #6b7280)',
        flexShrink: 0,
        gap: 10,
      }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <strong style={{ color: 'var(--arkme-primary-text, #181a1f)', fontWeight: 600 }}>{tr('联系人小程序')}</strong>
          <span style={{
            padding: '1px 6px',
            borderRadius: 999,
            background: 'rgba(91,111,230,0.12)',
            color: '#5b6fe6',
            fontSize: 11,
            fontWeight: 500,
          }}>{tr('云端热更体验版')}</span>
          {session?.version ? <span>v{session.version}</span> : null}
        </span>
        <button
          type="button"
          onClick={() => { arkmeContactsMiniAppPref.setEnabled(accountKey, false) }}
          style={{
            border: '1px solid var(--arkme-border, #e5e7eb)',
            borderRadius: 999,
            background: 'transparent',
            color: 'var(--arkme-primary-text, #181a1f)',
            padding: '3px 10px',
            fontSize: 12,
            cursor: 'pointer',
          }}
        >
          {tr('切回原版联系人')}
        </button>
      </div>

      <div style={{ position: 'relative', flex: 1, minHeight: 0, minWidth: 0 }}>
        {loading && (
          <div style={{ display: 'grid', placeItems: 'center', height: '100%', color: 'var(--arkme-secondary-text, #6b7280)', fontSize: 13 }}>
            {tr('正在加载联系人小程序…')}
          </div>
        )}
        {!loading && error && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 10, padding: 24, textAlign: 'center' }}>
            <div style={{ color: 'var(--arkme-primary-text, #181a1f)', fontSize: 14, fontWeight: 600 }}>{tr('联系人小程序暂未加载成功')}</div>
            <div style={{ color: 'var(--arkme-secondary-text, #6b7280)', fontSize: 12, maxWidth: 420 }}>{error}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={retry}
                style={{ border: 'none', borderRadius: 8, background: '#5b6fe6', color: '#fff', padding: '6px 14px', fontSize: 13, cursor: 'pointer' }}
              >{tr('重试')}</button>
              <button
                type="button"
                onClick={() => { arkmeContactsMiniAppPref.setEnabled(accountKey, false) }}
                style={{ border: '1px solid var(--arkme-border, #e5e7eb)', borderRadius: 8, background: 'transparent', color: 'var(--arkme-primary-text, #181a1f)', padding: '6px 14px', fontSize: 13, cursor: 'pointer' }}
              >{tr('切回原版联系人')}</button>
            </div>
          </div>
        )}
        {!loading && !error && session && (
          <iframe
            ref={iframeRef}
            title={tr('联系人小程序')}
            src={session.previewUrl}
            sandbox="allow-scripts allow-forms allow-modals"
            style={{ display: 'block', width: '100%', height: '100%', border: 'none', background: 'transparent' }}
          />
        )}
        {toast && (
          <div
            role="status"
            style={{
              position: 'absolute',
              left: '50%',
              bottom: 18,
              transform: 'translateX(-50%)',
              background: 'rgba(17,24,39,0.9)',
              color: '#fff',
              fontSize: 12,
              padding: '7px 14px',
              borderRadius: 999,
              pointerEvents: 'none',
              zIndex: 10,
            }}
          >{toast}</div>
        )}
      </div>
    </div>
  )
}
