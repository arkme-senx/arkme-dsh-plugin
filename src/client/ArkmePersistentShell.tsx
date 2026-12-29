import { currentHarnessSession } from './harness-session-state.js'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { teamAvatarImages, warmTeamDirectoryAvatars } from './team-avatar-image-runtime.js'
import { TeamMessagingMount, TeamMessagingPanel } from './TeamMessagingPanel.js'
import { TeamOutboundMount } from './TeamOutboundDialog.js'
import { IdentityShareHost } from './IdentityShareHost.js'
import { tr, useArkmeLocale } from './locale.js'
import {
  useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type ReactNode, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent,
} from 'react'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionSearchResultItem } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from './slots-contract.js'
import type { ArkmeAuthSnapshot, ArkmeSourceItem, ArkmeSourceList, ArkmeUserProfileSnapshot } from '../types.js'
import { ArkmeOutgoingCallHost } from './ArkmeOutgoingCallHost.js'
import { ArkmeAssetLinkHost } from './ArkmeAssetLinkHost.js'
import { ArkmeMiniAppPlayerHost } from './ArkmeMiniAppPlayerHost.js'
import { TeamHubWorkspace } from './team-phase1/TeamHubWorkspace.js'
import { ArkmeFloatingArkoCompanion, useDesktopMiniAppOverlayOpen } from './ArkmeFloatingArkoCompanion.js'
import { ArkmeHomeTour } from './ArkmeHomeTour.js'
import { startArkmeDirectoryBadge } from './directory-badge-runtime.js'
import { ArkmeProductNavigation } from './ArkmeProductNavigation.js'
import { ArkmeQuickAddButton } from './ArkmeQuickAdd.js'
import { arkmePrependSourceByIdentity } from './source-identity.js'
import { ArkmeSurface } from './ArkmeSidebar.js'
import { ArkmeNavigation } from './ArkmeVirtualWorkspace.js'
import { ArkmeGlobalSearchDialog, type ArkmeDshMessageSearchResult } from './ArkmeSearchSurface.js'
import { ARKME_DEFAULT_SHARE_WEBSITE } from '../types.js'
import { selfFeedAuthorityChanged } from '../self-feed-cursor.js'
import { arkmeSelfPrivacyAuthority } from './self-privacy-authority.js'
import { reconcileSelfPrivacyNetworkEpoch } from './self-privacy-coordinator.js'
import { ContactDirectoryAddDialog } from './redesign/contacts/ContactDirectoryAddDialog.js'
import { ContactDirectorySurface } from './redesign/contacts/ContactDirectorySurface.js'
import { DirectoryDetailPane } from './redesign/contacts/DirectoryDetailPane.js'
import { UnmarkedSpeakerDetail } from './redesign/contacts/UnmarkedSpeakerDetail.js'
import { arkmeContactsTab } from './redesign/contacts/contacts-tab-store.js'
import { ArkmeContactsMiniAppWorkspace } from './ArkmeContactsMiniAppWorkspace.js'
import { ArkmeMailMiniAppWorkspace } from './ArkmeMailMiniAppWorkspace.js'
import { arkmeMailMiniApp } from './mail-miniapp-controller.js'
import { arkmeContactsMiniAppPref } from './contacts-miniapp-pref.js'
import { getArkmeDocsMiniAppBridge, openDocsTarget } from './docs-open.js'
import { callArkme } from './api.js'
import { DeepSeekHarnessSurface } from './DeepSeekHarnessSurface.js'
import { HARNESS_HOME_SESSION_STARTED } from '../harness-embed-contract.js'
import { ArkmeDshEnginePanel } from './ArkmeDshEnginePanel.js'
import { ArkmeWebRemoteSessionSurface } from './ArkmeWebRemoteSessionSurface.js'
import { HARNESS_NATIVE_OPEN, type NativeSessionRequest } from './harness-native-navigation.js'
import { arkmeAppearanceThemeStore, useArkmeAppearanceTheme } from './appearance-theme-store.js'
import { ArkmeHarnessHeaderBar } from './ArkmeHarnessHeaderBar.js'
import { subscribeDesktopDshEngineNavigate, useDesktopDshEngine } from './desktop-engine-store.js'
import { pendingScreenshotAskDshStore } from './screenshot-ask-dsh.js'
import { openAccountHarnessSessionFromArko, openLocalHarnessSessionFromArko, startNewLocalHarnessSessionFromArko } from './harness-home-handoff.js'
import { startupAuthGateEnabled } from './ArkmeStartupAuthGate.js'
import { arkmeAuthStore, startArkmeAuthRevalidation } from './auth-store.js'
import { arkmeArkoProfileStore, startArkoProfileForegroundSync } from './arko-profile-store.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { arkmePresentationMaintenance } from './presentation-maintenance-runtime.js'
import { publishProfileChange } from './profile-change-store.js'
import { useArkmeRealtimeClientEvents } from './realtime-client-events.js'
import { arkmeUi } from './ui-controller.js'
import { ARKME_LOGIN_LOCALE_NAMESPACE } from './arkme-login-locales.js'
import { ArkmeExtensionRecoveryNotice } from './ArkmeExtensionRecoveryNotice.js'
import { ARKME_NAVIGATION_WIDTH } from './arkme-layout.js'
import { arkmeTheme } from './arkme-theme.js'
import { harnessConversationName } from './conversation-header-layout.js'

const styles: Record<string, CSSProperties> = {
  sidebar: {
    position: 'relative', width: '100%', height: '100%', minWidth: 0, minHeight: 0,
    display: 'flex', overflow: 'hidden', background: arkmeTheme.sidebar,
  },
  taskDirectory: {
    minWidth: 0, flex: 1, overflow: 'hidden',
    borderLeft: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1,
  },
  sidebarResizeHandle: {
    // Share the 4px divider budget with taskDirectory's 1px border. Keeping
    // this in the flex layout leaves the native scrollbar fully hit-testable.
    position: 'relative', zIndex: 3, alignSelf: 'stretch', flex: '0 0 3px', width: 3,
    cursor: 'ew-resize', touchAction: 'none', background: arkmeTheme.layer1,
  },
  sidebarDivider: {
    position: 'relative', flex: '0 0 3px', width: 3, background: arkmeTheme.layer1,
  },
  workspace: {
    width: '100%', height: '100%', minWidth: 0, minHeight: 0,
    overflow: 'hidden', background: arkmeTheme.base, position: 'relative',
  },
  conversationLayer: {
    position: 'absolute', inset: 0, minWidth: 0, minHeight: 0,
  },
  contactsLayer: {
    position: 'absolute', inset: 0,
  },
  details: { width: 0, height: 0, overflow: 'hidden' },
}

// Keep directory width independent of the navigation rail and its 4px divider budget.
const ARKME_PERSISTENT_DIVIDER_BUDGET = 4
const ARKME_PERSISTENT_SIDEBAR_CHROME_WIDTH = ARKME_NAVIGATION_WIDTH + ARKME_PERSISTENT_DIVIDER_BUDGET
const ARKME_PERSISTENT_DIRECTORY_MIN_WIDTH = 120
const ARKME_PERSISTENT_DIRECTORY_DEFAULT_WIDTH = 300
const ARKME_PERSISTENT_DIRECTORY_MAX_SHARE = 0.4
const ARKME_PERSISTENT_DIRECTORY_COMPACT_WIDTH = 200
const ARKME_PERSISTENT_SIDEBAR_MIN_WIDTH = ARKME_PERSISTENT_SIDEBAR_CHROME_WIDTH
  + ARKME_PERSISTENT_DIRECTORY_MIN_WIDTH
const ARKME_PERSISTENT_DIRECTORY_MAX_WIDTH = 404
const ARKME_PERSISTENT_SIDEBAR_MAX_WIDTH = ARKME_PERSISTENT_DIRECTORY_MAX_WIDTH + ARKME_PERSISTENT_SIDEBAR_CHROME_WIDTH
const ARKME_PERSISTENT_DIRECTORY_WIDTH_STORAGE_KEY = 'dsh-arkme:persistent-directory-width:v2'
const ARKME_LEGACY_SIDEBAR_WIDTH_STORAGE_KEY = 'dsh-arkme:persistent-sidebar-width:v1'
const ARKME_LEGACY_SIDEBAR_CHROME_WIDTH = 76

type PersistentSidebarStorage = Pick<Storage, 'getItem' | 'setItem'>

export function clampPersistentSidebarWidth(width: number): number {
  return Math.min(ARKME_PERSISTENT_SIDEBAR_MAX_WIDTH, Math.max(ARKME_PERSISTENT_SIDEBAR_MIN_WIDTH, Math.round(width)))
}

function browserPersistentSidebarStorage(): PersistentSidebarStorage | undefined {
  try { return typeof window === 'undefined' ? undefined : window.localStorage }
  catch { return undefined }
}

export function readPersistentSidebarWidth(storage: PersistentSidebarStorage | undefined = browserPersistentSidebarStorage()): number | undefined {
  if (storage === undefined) return undefined
  try {
    const directoryRaw = storage.getItem(ARKME_PERSISTENT_DIRECTORY_WIDTH_STORAGE_KEY)
    const raw = directoryRaw ?? storage.getItem(ARKME_LEGACY_SIDEBAR_WIDTH_STORAGE_KEY)
    if (raw === null || raw.trim() === '') return undefined
    const parsed = Number(raw)
    const directoryWidth = parsed - (directoryRaw === null ? ARKME_LEGACY_SIDEBAR_CHROME_WIDTH : 0)
    return Number.isFinite(parsed) ? clampPersistentSidebarWidth(directoryWidth + ARKME_PERSISTENT_SIDEBAR_CHROME_WIDTH) : undefined
  } catch { return undefined }
}

export function writePersistentSidebarWidth(width: number, storage: PersistentSidebarStorage | undefined = browserPersistentSidebarStorage()): void {
  if (storage === undefined) return
  try { storage.setItem(ARKME_PERSISTENT_DIRECTORY_WIDTH_STORAGE_KEY, String(clampPersistentSidebarWidth(width) - ARKME_PERSISTENT_SIDEBAR_CHROME_WIDTH)) }
  catch { /* Browser privacy settings may make localStorage unavailable. */ }
}

/** Share shrinking space with the chat, retaining the existing 120px compact directory. */
export function resolvePersistentSidebarWidth(availableWidth: number, preferredWidth?: number): number {
  const preferred = clampPersistentSidebarWidth(preferredWidth
    ?? ARKME_PERSISTENT_SIDEBAR_CHROME_WIDTH + ARKME_PERSISTENT_DIRECTORY_DEFAULT_WIDTH)
  const directoryBudget = Math.floor((availableWidth - ARKME_PERSISTENT_SIDEBAR_CHROME_WIDTH)
    * ARKME_PERSISTENT_DIRECTORY_MAX_SHARE)
  return Math.min(preferred, ARKME_PERSISTENT_SIDEBAR_CHROME_WIDTH
    + Math.max(ARKME_PERSISTENT_DIRECTORY_MIN_WIDTH, directoryBudget))
}

/** Observe the actual app container, including embedded panes and desktop resizing. */
function usePersistentFrameWidth(ref: { current: HTMLElement | null }): number {
  const [width, setWidth] = useState(() => typeof window === 'undefined' ? 1280 : window.innerWidth)
  useLayoutEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return
    const slot = ref.current?.closest('[data-slot="root"]')
    // Slot wrappers use display:contents and have a zero-size bounding box.
    const frame = slot?.querySelector(':scope > div:is([data-rightbar-collapsed], [data-details-collapsed])')
      ?? slot ?? document.documentElement
    const measure = () => {
      const next = frame.getBoundingClientRect().width
      if (next > 0) setWidth(next)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(frame)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [ref])
  return width
}

/** Permanent browser-side lifecycles that used to be owned by the optional DSH footer entry. */
export function ArkmePersistentClientRuntime() {
  useArkmeLocale()
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot, arkmeUi.getViewSnapshot)
  const authState = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const auth = authState.auth
  useEffect(() => startArkmeAuthRevalidation(), [])
  const avatarScopeKey = auth?.status === 'authenticated'
    ? `${auth.environment}:${String(auth.userId)}`
    : undefined
  const homeTourRouteActive = ui.calendarOpen !== true && (
    ui.mode === 'harness' || ui.mode === 'arko' || ui.mode === 'arko-home' || ui.mode === 'bot'
    || (ui.mode === 'source' && ui.productMode !== 'contacts')
  )

  useLayoutEffect(() => { arkmeAvatarImages.activateScope(avatarScopeKey); teamAvatarImages.activateScope(avatarScopeKey) }, [avatarScopeKey])
  useEffect(() => {
    const userId = auth?.status === 'authenticated' ? auth.userId : undefined
    const environment = auth?.status === 'authenticated' ? auth.environment : undefined
    arkmeArkoProfileStore.activateUser(userId, environment)
    if (userId === undefined) return
    const sync = startArkoProfileForegroundSync({ userId, environment })
    return () => { sync.stop() }
  }, [auth?.status, auth?.status === 'authenticated' ? auth.environment : undefined, auth?.status === 'authenticated' ? auth.userId : undefined])
  useEffect(() => {
    if (avatarScopeKey === undefined) return
    const docsBridge = getArkmeDocsMiniAppBridge()
    if (!docsBridge) return
    return docsBridge.onOpenInBrowser((payload) => {
      if (payload.accountKey && payload.accountKey !== avatarScopeKey) return
      void openDocsTarget(
        { ...(payload.path ? { path: payload.path } : {}) },
        {
          forceExternalBrowser: true,
          onError: (err) => {
            console.warn('[arkme-docs-miniapp] open-in-browser failed:', err.message)
          },
        },
      )
    })
  }, [avatarScopeKey])
  useEffect(() => {
    if (avatarScopeKey === undefined) return
    const controller = new AbortController()
    void warmTeamDirectoryAvatars(avatarScopeKey, controller.signal).catch(() => undefined)
    const stop = arkmePresentationMaintenance.start()
    return () => { controller.abort(); stop() }
  }, [avatarScopeKey])

  useEffect(() => {
    if (avatarScopeKey === undefined || typeof window === 'undefined' || typeof document === 'undefined') return
    const SELF_PROFILE_FOREGROUND_REFRESH_COOLDOWN_MS = 60_000
    const INITIAL_DEFER_MS = 1_500
    const controller = new AbortController()
    let inFlight = false
    let lastAttemptAt = 0
    let lastSignature: string | undefined
    const profileSignature = (snapshot: ArkmeUserProfileSnapshot): string | undefined => {
      const p = snapshot.profile
      if (p === null) return undefined
      return `${p.userId}|${p.avatarRef}|${p.avatarAssetRef ?? ''}|${p.nickname}|${p.displayName}`
    }
    const revalidateSelfProfile = () => {
      if (controller.signal.aborted || inFlight || document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - lastAttemptAt < SELF_PROFILE_FOREGROUND_REFRESH_COOLDOWN_MS) return
      lastAttemptAt = now
      inFlight = true
      void callArkme<ArkmeUserProfileSnapshot>('user.profile.refresh', undefined, controller.signal, { priority: 'background' })
        .then(snapshot => {
          if (controller.signal.aborted || snapshot.profile === null) return
          const signature = profileSignature(snapshot)
          if (signature !== undefined && signature !== lastSignature) {
            const hadBaseline = lastSignature !== undefined
            lastSignature = signature
            if (hadBaseline) publishProfileChange(snapshot)
          }
        })
        .catch(() => undefined)
        .finally(() => { inFlight = false })
    }
    const deferTimer = setTimeout(() => {
      if (controller.signal.aborted) return
      void callArkme<ArkmeUserProfileSnapshot>('user.profile', undefined, controller.signal, { priority: 'background' })
        .then(cached => {
          if (controller.signal.aborted || lastSignature !== undefined) return
          lastSignature = profileSignature(cached)
        })
        .catch(() => undefined)
        .finally(() => { revalidateSelfProfile() })
    }, INITIAL_DEFER_MS)
    const onFocus = () => { revalidateSelfProfile() }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') revalidateSelfProfile()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      controller.abort()
      clearTimeout(deferTimer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [avatarScopeKey])

  useArkmeRealtimeClientEvents(auth, ui.authRevision, true, { ownsMessagePreparing: true })

  useEffect(() => {
    if (typeof window === 'undefined' || window.top !== window) return
    const bridge = window.arkmeDesktopNotifications
    if (bridge?.applyDirectoryBadge === undefined) return
    return startArkmeDirectoryBadge(count => bridge.applyDirectoryBadge!(count), avatarScopeKey)
  }, [avatarScopeKey])

  useEffect(() => {
    if (!shouldRestoreWebAuthenticatedWorkspace(auth, ui.mode)) return
    arkmeUi.authChanged(true, true)
  }, [auth, ui.mode])

  const miniAppOverlayOpen = useDesktopMiniAppOverlayOpen()

  return <>
    <ArkmeOutgoingCallHost />
    <ArkmeMiniAppPlayerHost />
    <ArkmeAssetLinkHost />
    <ArkmeFloatingArkoCompanion
      surface="main"
      suppressed={
        ui.mode === 'arko'
        || ui.mode === 'arko-home'
        || ui.mode === 'login'
        || ui.webLoginDialogOpen === true
        || ui.miniAppLaunchRequest !== undefined
        || miniAppOverlayOpen
      }
      contextMeta={{
        mode: ui.mode,
        title: ui.mode,
      }}
    />
    <IdentityShareHost />
    {avatarScopeKey && <TeamMessagingMount key={avatarScopeKey} accountKey={avatarScopeKey} active={auth?.status === 'authenticated'} />}
    {avatarScopeKey && <TeamOutboundMount key={`outbound:${avatarScopeKey}`} accountKey={avatarScopeKey} active={auth?.status === 'authenticated'} />}
    <ArkmeHomeTour auth={auth}
      blocked={ui.mode === 'login' || ui.webLoginDialogOpen === true}
      routeActive={homeTourRouteActive}
      notificationRevision={ui.notificationActivationRevision ?? 0} />
  </>
}

/** The persistent shell remains mounted even when a transient Web login dialog has already unmounted. */
export function shouldRestoreWebAuthenticatedWorkspace(
  auth: ArkmeAuthSnapshot | undefined,
  mode: string,
  desktopStartupGate = startupAuthGateEnabled(),
): boolean {
  return !desktopStartupGate && auth?.status === 'authenticated' && mode === 'login'
}

export type ArkmePersistentSidebarProps = PropsRuntime<'sidebar'>
  & PropsRenderSlots<'arkme.directory.entry' | 'arkme.send-to-self.entry' | 'arkme.topic.actions'>
  & {
    collapseSidebar(): void
    closeDetails(): void
    searchDshMessages?(query: string, signal: AbortSignal): Promise<{ items: SessionSearchResultItem[]; hasMore: boolean }>
    openDshSession?(sessionId: string): void
  }

/** Only the two directory panels are retained; account keys delimit their lifetime. */
function PersistentDirectoryPanel({ active, mode, children }: { active: boolean; mode: 'contacts' | 'conversations'; children: ReactNode }) {
  useArkmeLocale()
  const [visited, setVisited] = useState(active)
  useEffect(() => { if (active) setVisited(true) }, [active])
  if (!active && !visited) return null
  return <div hidden={!active} aria-hidden={!active || undefined}
    style={{ ...styles.taskDirectory, ...(active ? {} : { display: 'none' }) }}
    data-arkme-directory-mode={active ? mode : undefined} data-arkme-retained-directory={mode}>
    {children}
  </div>
}

const SEND_TO_SELF_RETRY_DELAYS_MS = [1_500, 4_000] as const

function stripSendToSelfPreview(source: ArkmeSourceItem | undefined): ArkmeSourceItem | undefined {
  if (source === undefined || !source.latestPreview) return source
  const next: ArkmeSourceItem = { ...source }
  delete next.latestPreview
  return next
}

/** Arkme permanently owns the DSH sidebar seat. */
export function selectPersistentSendToSelfSource(
  localState: {
    userId: number
    source: ArkmeSourceItem
    baselineProjected: ArkmeSourceItem | undefined
    privacyRevision?: number
  } | undefined,
  projectedSendToSelf: ArkmeSourceItem | undefined,
  authenticatedUserId: number | undefined,
  currentPrivacyRevision?: number,
  privacyUnverified?: boolean,
): ArkmeSourceItem | undefined {
  const chosen = localState === undefined || localState.userId !== authenticatedUserId
    ? projectedSendToSelf
    : projectedSendToSelf !== undefined && projectedSendToSelf !== localState.baselineProjected
      ? projectedSendToSelf
      : currentPrivacyRevision !== undefined
        && localState.privacyRevision !== undefined
        && localState.privacyRevision !== currentPrivacyRevision
        ? stripSendToSelfPreview(localState.source)
        : localState.source
  return privacyUnverified === true ? stripSendToSelfPreview(chosen) : chosen
}

export function ArkmePersistentSidebar({
  collapsed, useSessions, renderSlot, closeDetails,
  searchDshMessages = async () => ({ items: [], hasMore: false }), openDshSession = () => undefined,
}: ArkmePersistentSidebarProps) {
  useArkmeLocale()
  const sessionState = useSessions(state => state)
  const directorySnapshot = useSyncExternalStore(arkmeChatDirectory.subscribe, arkmeChatDirectory.getSnapshot, arkmeChatDirectory.getSnapshot)
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot, arkmeUi.getViewSnapshot)
  const recordRevision = useSyncExternalStore(
    arkmeUi.subscribe, arkmeUi.getRecordRevision, arkmeUi.getRecordRevision,
  )
  const selfPrivacyRevision = useSyncExternalStore(
    arkmeUi.subscribe, arkmeUi.getSelfPrivacyRevision, arkmeUi.getSelfPrivacyRevision,
  )
  const authState = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const harnessMode = ui.mode === 'harness'
  const loginMode = ui.mode === 'login'
    || (authState.auth !== undefined && authState.auth.status !== 'authenticated')
  const webLockedMode = loginMode && !startupAuthGateEnabled()
  const authenticatedUserId = authState.auth?.status === 'authenticated' ? authState.auth.userId : undefined
  const contactsAccountKey = authState.auth?.status === 'authenticated' ? `${authState.auth.environment}:${String(authState.auth.userId)}` : undefined
  const contacts = useSyncExternalStore(arkmeContactsTab.subscribe, arkmeContactsTab.getSnapshot, arkmeContactsTab.getSnapshot)
  const scopedContacts = arkmeContactsTab.getSnapshotForAccount(contactsAccountKey)
  const contactsDirectoryCache = arkmeContactsTab.getDirectoryCache(contactsAccountKey)
  const contactsMode = ui.mode === 'source' && ui.productMode === 'contacts'
  const contactsMiniAppEnabled = useSyncExternalStore(
    arkmeContactsMiniAppPref.subscribe,
    () => arkmeContactsMiniAppPref.isEnabled(contactsAccountKey),
    () => false,
  )
  const contactsNativeMode = contactsMode && !contactsMiniAppEnabled
  const contactsContextRef = useRef({ accountKey: contactsAccountKey, contactsMode })
  contactsContextRef.current = { accountKey: contactsAccountKey, contactsMode }
  const [contactAddSession, setContactAddSession] = useState<{ accountKey: string | undefined }>()
  const [contactsAddedRevision, setContactsAddedRevision] = useState(0)
  useEffect(() => {
    if (!contactsMode || loginMode || ui.calendarOpen === true || contactAddSession?.accountKey !== contactsAccountKey) {
      setContactAddSession(undefined)
    }
  }, [contactsMode, loginMode, ui.calendarOpen, contactsAccountKey, contactAddSession])
  const [sendToSelfState, setSendToSelfState] = useState<{
    userId: number
    source: ArkmeSourceItem
    baselineProjected: ArkmeSourceItem | undefined
    privacyRevision: number
  }>()
  const [sendToSelfRetry, setSendToSelfRetry] = useState<{
    userId: number | undefined
    recordRevision: number
    attempt: number
  }>({ userId: authenticatedUserId, recordRevision, attempt: 0 })
  const directoryVisible = !loginMode && ui.calendarOpen !== true
    && !(contactsMode && contactsMiniAppEnabled)
    && (ui.mode === 'source' || ui.mode === 'bot' || ui.mode === 'arko' || ui.mode === 'notifications' || ui.mode === 'team' || harnessMode || ui.mode === 'arko-home')
  const [preferredSidebarWidth, setPreferredSidebarWidth] = useState<number | undefined>(() => readPersistentSidebarWidth())
  const sidebarRef = useRef<HTMLElement>(null)
  const frameWidth = usePersistentFrameWidth(sidebarRef)
  const sidebarResizeRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    preferredWidth: number | undefined
    lastWidth: number
  }>()
  const [sidebarResizing, setSidebarResizing] = useState(false)
  const renderedSidebarWidth = resolvePersistentSidebarWidth(frameWidth, preferredSidebarWidth)
  const maxResizableWidth = resolvePersistentSidebarWidth(frameWidth, ARKME_PERSISTENT_SIDEBAR_MAX_WIDTH)
  const renderedDirectoryWidth = renderedSidebarWidth - ARKME_PERSISTENT_SIDEBAR_CHROME_WIDTH
  const compactDirectory = !contactsMode && renderedDirectoryWidth <= ARKME_PERSISTENT_DIRECTORY_COMPACT_WIDTH
  const activeSendToSelfRetryAttempt = sendToSelfRetry.userId === authenticatedUserId
    && sendToSelfRetry.recordRevision === recordRevision
    ? sendToSelfRetry.attempt
    : 0
  useEffect(() => {
    if (authenticatedUserId === undefined) {
      setSendToSelfState(undefined)
      return
    }
    const controller = new AbortController()
    let retryTimer: number | undefined
    const readPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
    const readPrivacyToken = arkmeSelfPrivacyAuthority.currentToken()
    const readAccountKey = contactsAccountKey
    // Immediately withdraw any pre-revocation local summary before awaiting the new read.
    setSendToSelfState(previous => {
      if (previous === undefined || previous.userId !== authenticatedUserId
        || previous.privacyRevision === readPrivacyRevision || !previous.source.latestPreview) return previous
      return {
        ...previous,
        source: stripSendToSelfPreview(previous.source)!,
        privacyRevision: readPrivacyRevision,
      }
    })
    const baselineProjected = arkmeChatDirectory.getSnapshot().projection?.sendToSelf
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const onOnline = () => {
        if (controller.signal.aborted) return
        setSendToSelfRetry({
          userId: authenticatedUserId,
          recordRevision,
          attempt: activeSendToSelfRetryAttempt + 1,
        })
      }
      window.addEventListener('online', onOnline, { once: true })
      return () => {
        controller.abort()
        window.removeEventListener('online', onOnline)
      }
    }
    void callArkme<ArkmeSourceList>('sources.list', {
      directory: 'send_to_self', limit: 100,
    }, controller.signal).then(page => {
      const source = page.items.find(item => item.kind === 'send_to_self')
      if (source === undefined || controller.signal.aborted
        || arkmeUi.getSelfPrivacyRevision() !== readPrivacyRevision) return
      let effectivePrivacyRevision = readPrivacyRevision
      let effectiveBaselineProjected = baselineProjected
      if (readAccountKey !== undefined) {
        if (page.selfPrivacyEpoch !== undefined) {
          const verification = reconcileSelfPrivacyNetworkEpoch(readAccountKey, page.selfPrivacyEpoch, {
            expectedToken: readPrivacyToken,
            userId: authenticatedUserId,
            providerInstanceId: page.providerInstanceId,
          })
          if (!verification.accepted) {
            setSendToSelfState(previous => {
              if (previous === undefined || previous.userId !== authenticatedUserId || !previous.source.latestPreview) return previous
              return { ...previous, source: stripSendToSelfPreview(previous.source)!, privacyRevision: arkmeUi.getSelfPrivacyRevision() }
            })
            if (SEND_TO_SELF_RETRY_DELAYS_MS[activeSendToSelfRetryAttempt] !== undefined) {
              retryTimer = window.setTimeout(() => {
                if (controller.signal.aborted) return
                setSendToSelfRetry({
                  userId: authenticatedUserId,
                  recordRevision,
                  attempt: activeSendToSelfRetryAttempt + 1,
                })
              }, 0)
            }
            return
          }
          if (verification.epochChanged) {
            effectivePrivacyRevision = verification.privacyRevision
            effectiveBaselineProjected = arkmeChatDirectory.getSnapshot().projection?.sendToSelf
          }
        } else if (arkmeSelfPrivacyAuthority.hasEstablishedEpoch(readAccountKey)
          || arkmeSelfPrivacyAuthority.isUnverified(readAccountKey)) {
          return
        }
      }
      setSendToSelfState({
        userId: authenticatedUserId,
        source,
        baselineProjected: effectiveBaselineProjected,
        privacyRevision: effectivePrivacyRevision,
      })
    }).catch(error => {
      if (controller.signal.aborted) return
      const code = (error as { body?: { code?: string }; code?: string } | undefined)?.body?.code
        ?? (error as { code?: string } | undefined)?.code ?? ''
      if (recordRevision > 0 || selfFeedAuthorityChanged(code)) {
        setSendToSelfState(previous => {
          if (previous === undefined || previous.userId !== authenticatedUserId || !previous.source.latestPreview) return previous
          return { ...previous, source: stripSendToSelfPreview(previous.source)!, privacyRevision: readPrivacyRevision }
        })
      }
      const nextDelayMs = SEND_TO_SELF_RETRY_DELAYS_MS[activeSendToSelfRetryAttempt]
      if (nextDelayMs !== undefined) {
        retryTimer = window.setTimeout(() => {
          if (controller.signal.aborted) return
          setSendToSelfRetry({
            userId: authenticatedUserId,
            recordRevision,
            attempt: activeSendToSelfRetryAttempt + 1,
          })
        }, nextDelayMs)
      }
    })
    return () => {
      controller.abort()
      if (retryTimer !== undefined) window.clearTimeout(retryTimer)
    }
  }, [authenticatedUserId, contactsAccountKey, recordRevision, selfPrivacyRevision, activeSendToSelfRetryAttempt])
  const sendToSelfSource = selectPersistentSendToSelfSource(
    sendToSelfState,
    directorySnapshot.projection?.sendToSelf,
    authenticatedUserId,
    selfPrivacyRevision,
    arkmeSelfPrivacyAuthority.isUnverified(contactsAccountKey),
  )
  const searchDsh = useCallback(async (query: string, signal: AbortSignal): Promise<ArkmeDshMessageSearchResult> => {
    const result = await searchDshMessages(query, signal)
    return {
      hasMore: result.hasMore,
      items: result.items.map(item => {
        const summary = sessionState.byId[item.sessionId]
        return {
          sessionId: item.sessionId,
          title: summary?.displayTitle ?? tr('{name} 任务', { name: harnessConversationName() }),
          snippet: item.snippet,
          updatedAtMillis: summary?.updatedAt ?? 0,
        }
      }),
    }
  }, [searchDshMessages, sessionState.byId])
  useLayoutEffect(() => {
    closeDetails()
  }, [closeDetails])
  useLayoutEffect(() => { arkmeContactsTab.activateAccount(contactsAccountKey) }, [contactsAccountKey])
  useEffect(() => () => {
    contactsContextRef.current = { ...contactsContextRef.current, contactsMode: false }
  }, [])

  const beginSidebarResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    sidebarResizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: renderedSidebarWidth,
      preferredWidth: preferredSidebarWidth,
      lastWidth: renderedSidebarWidth,
    }
    setSidebarResizing(true)
  }, [renderedSidebarWidth, preferredSidebarWidth])
  const continueSidebarResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const resize = sidebarResizeRef.current
    if (resize === undefined || resize.pointerId !== event.pointerId) return
    const nextWidth = Math.min(maxResizableWidth, clampPersistentSidebarWidth(resize.startWidth + event.clientX - resize.startX))
    resize.lastWidth = nextWidth
    setPreferredSidebarWidth(nextWidth)
  }, [maxResizableWidth])
  const stopSidebarResize = useCallback((element?: HTMLDivElement, pointerId?: number) => {
    const resize = sidebarResizeRef.current
    if (pointerId !== undefined && element?.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId)
    if (resize !== undefined) {
      if (resize.lastWidth === resize.startWidth) setPreferredSidebarWidth(resize.preferredWidth)
      else writePersistentSidebarWidth(resize.lastWidth)
    }
    sidebarResizeRef.current = undefined
    setSidebarResizing(false)
  }, [])
  const resizeSidebarFromKeyboard = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    let nextWidth: number | undefined
    if (event.key === 'Home') nextWidth = ARKME_PERSISTENT_SIDEBAR_MIN_WIDTH
    else if (event.key === 'End') nextWidth = ARKME_PERSISTENT_SIDEBAR_MAX_WIDTH
    else if (event.key === 'ArrowLeft') nextWidth = renderedSidebarWidth - 16
    else if (event.key === 'ArrowRight') nextWidth = renderedSidebarWidth + 16
    if (nextWidth === undefined) return
    event.preventDefault()
    const clamped = Math.min(maxResizableWidth, clampPersistentSidebarWidth(nextWidth))
    if (clamped === renderedSidebarWidth) return
    setPreferredSidebarWidth(clamped)
    writePersistentSidebarWidth(clamped)
  }, [maxResizableWidth, renderedSidebarWidth])
  const sidebarSizingStyle = <style data-arkme-owned="persistent-sidebar-resize-handle-style">{`
    :root { --arkme-persistent-sidebar-width: ${String(renderedSidebarWidth)}px; }
    [data-arkme-owned="persistent-sidebar-resize-handle"]::after,
    [data-arkme-owned="persistent-sidebar-divider"]::after {
      content: "";
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      width: 2px;
      background: var(--arkme-directory-divider-color, #e6e6e6);
      transition: width 80ms ease, background-color 80ms ease;
    }
    [data-arkme-owned="persistent-sidebar-resize-handle"]:hover::after,
    [data-arkme-owned="persistent-sidebar-resize-handle"]:focus-visible::after,
    [data-arkme-owned="persistent-sidebar"][data-arkme-sidebar-resizing="true"] [data-arkme-owned="persistent-sidebar-resize-handle"]::after {
      width: 3px;
      background: #09b83e;
    }
  `}</style>
  const sidebarResizeHandle = <div
    data-arkme-owned="persistent-sidebar-resize-handle"
    role="separator"
    aria-label={tr("调整对话列表宽度")}
    aria-orientation="vertical"
    aria-valuemin={ARKME_PERSISTENT_DIRECTORY_MIN_WIDTH}
    aria-valuemax={maxResizableWidth - ARKME_PERSISTENT_SIDEBAR_CHROME_WIDTH}
    aria-valuenow={renderedDirectoryWidth}
    tabIndex={0}
    style={styles.sidebarResizeHandle}
    onPointerDown={beginSidebarResize}
    onPointerMove={continueSidebarResize}
    onPointerUp={event => { stopSidebarResize(event.currentTarget, event.pointerId) }}
    onPointerCancel={event => { stopSidebarResize(event.currentTarget, event.pointerId) }}
    onLostPointerCapture={() => { stopSidebarResize() }}
    onKeyDown={resizeSidebarFromKeyboard}
  />

  if (loginMode) return webLockedMode ? <aside
    ref={sidebarRef}
    data-arkme-owned="persistent-sidebar"
    data-arkme-workspace
    data-arkme-login-mode="true"
    data-arkme-web-locked
    data-arkme-directory-visible="true"
    data-arkme-sidebar-collapsed={collapsed ? 'true' : 'false'}
    data-arkme-sidebar-resizing={sidebarResizing ? 'true' : 'false'}
    data-arkme-sidebar-width={renderedSidebarWidth}
    data-arkme-directory-width={renderedDirectoryWidth}
    style={styles.sidebar}
    aria-label={tr("Arkme 受限工作区导航")}
  >
    {sidebarSizingStyle}
    <ArkmeProductNavigation compact={false} hosted taskExpanded locked />
    <div style={styles.taskDirectory} data-arkme-directory-mode="web-locked">
      <ArkmeNavigation wide compactDirectory={compactDirectory} embeddedProductShell showHarnessEntry lockedDirectory />
    </div>
    {sidebarResizeHandle}
  </aside> : <aside
    data-arkme-owned="persistent-sidebar"
    data-arkme-login-mode="true"
    data-arkme-directory-visible="false"
    style={{ ...styles.sidebar, width: 0 }}
    aria-hidden
  />

  return <aside
    ref={sidebarRef}
    data-arkme-owned="persistent-sidebar"
    data-arkme-workspace
    data-arkme-sidebar-collapsed={collapsed ? 'true' : 'false'}
    data-arkme-harness-mode={harnessMode ? 'true' : 'false'}
    data-arkme-directory-visible={directoryVisible ? 'true' : 'false'}
    data-arkme-sidebar-resizing={sidebarResizing ? 'true' : 'false'}
    data-arkme-sidebar-width={renderedSidebarWidth}
    data-arkme-directory-width={renderedDirectoryWidth}
    data-arkme-login-mode="false"
    {...(contactsMode ? { 'data-arkme-contacts-mobile-view': scopedContacts.selection.kind !== 'none' ? 'content' : 'directory' } : {})}
    style={styles.sidebar}
    aria-label={tr("Arkme 功能导航栏")}
  >
    {directoryVisible && (!contactsMode || !collapsed) && sidebarSizingStyle}
    <ArkmeProductNavigation
      compact={false}
      hosted
      taskExpanded
      currentSessionId={currentHarnessSession(sessionState)}
    />
    <PersistentDirectoryPanel key={`${contactsAccountKey}:contacts`} active={directoryVisible && contactsNativeMode} mode="contacts">
      <ContactDirectorySurface active={directoryVisible && contactsNativeMode}
        accountKey={contactsAccountKey ?? ''} selection={scopedContacts.selection}
        contactsAddedRevision={contactsAddedRevision}
        cacheFresh={contactsDirectoryCache?.fresh ?? false}
        expandedSections={scopedContacts.expandedSections}
        contactProfiles={scopedContacts.contactProfiles}
        toolbarActions={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {contactsAccountKey !== undefined && <button
            type="button"
            data-arkme-contacts-miniapp-try
            title={tr('切换到云端热更新版联系人小程序，可随时一键切回原版')}
            onClick={() => { arkmeContactsMiniAppPref.setEnabled(contactsAccountKey, true) }}
            style={{
              border: '1px solid var(--arkme-border, #e5e7eb)',
              borderRadius: 999,
              background: 'var(--arkme-surface, #fff)',
              color: '#5b6fe6',
              padding: '3px 8px',
              fontSize: 11,
              fontWeight: 500,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >{tr('体验新版')}</button>}
          <ArkmeQuickAddButton
          accountScope={contactsAccountKey}
          notificationActivationRevision={ui.notificationActivationRevision ?? 0}
          onContactAdd={() => { setContactAddSession({ accountKey: contactsAccountKey }) }}
          onSourceCreated={source => {
            const context = contactsContextRef.current
            if (context.accountKey !== contactsAccountKey || !context.contactsMode) return
            arkmeContactsTab.invalidateDirectoryCache()
            arkmeChatDirectory.publish(arkmePrependSourceByIdentity(source, arkmeChatDirectory.getSnapshot().sources))
            arkmeUi.selectSource(source)
          }}
          onBotCreated={bot => {
            const context = contactsContextRef.current
            if (context.accountKey !== contactsAccountKey || !context.contactsMode) return
            arkmeContactsTab.invalidateDirectoryCache()
            arkmeUi.openBotConversation(bot)
          }}
        /></span>}
        {...(contactsDirectoryCache === undefined ? {} : {
          initialState: contactsDirectoryCache.state,
        })}
        onStateChange={(state, refreshed, acknowledgedProfiles) => { arkmeContactsTab.cacheDirectoryState(state, refreshed, acknowledgedProfiles) }}
        onSelectionChange={selection => { arkmeContactsTab.activateAccount(contactsAccountKey); arkmeContactsTab.select(selection) }}
        onExpandedChange={(section, expanded) => { arkmeContactsTab.setSectionExpanded(section, expanded) }}
        onTeamsChanged={() => { arkmeContactsTab.invalidateDirectoryCache() }}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
      />
    </PersistentDirectoryPanel>
    <PersistentDirectoryPanel key={`${contactsAccountKey}:conversations`} active={directoryVisible && !contactsMode} mode="conversations">
      <ArkmeNavigation
        active={directoryVisible && !contactsMode}
        wide
        compactDirectory={compactDirectory}
        embeddedProductShell
        showHarnessEntry
        currentSessionId={currentHarnessSession(sessionState)}
        renderSlot={renderSlot}
        searchDshMessages={searchDsh}
        onOpenDshSession={sessionId => { openDshSession(sessionId); arkmeUi.showHarness() }}
        {...(sendToSelfSource === undefined ? {} : { sendToSelfSource })}
      />
    </PersistentDirectoryPanel>
    {directoryVisible && contactsMode && contactAddSession !== undefined && contactAddSession.accountKey === contactsAccountKey && <ContactDirectoryAddDialog
      shareWebsite={authState.config?.shareWebsite ?? ARKME_DEFAULT_SHARE_WEBSITE}
      onClose={() => { setContactAddSession(undefined) }}
      onAdded={source => {
        const auth = arkmeAuthStore.getSnapshot().auth
        const currentAccountKey = auth?.status === 'authenticated' ? `${auth.environment}:${String(auth.userId)}` : undefined
        if (currentAccountKey !== contactAddSession.accountKey) return
        arkmeContactsTab.invalidateDirectoryCache()
        arkmeChatDirectory.publish(arkmePrependSourceByIdentity(source, arkmeChatDirectory.getSnapshot().sources))
        const context = contactsContextRef.current
        if (context.accountKey !== currentAccountKey) return
        // Retained hidden directories consume this refresh when they become active again.
        setContactsAddedRevision(value => value + 1)
        if (!context.contactsMode) return
        // A late result from a closed dialog must not dismiss a newer dialog.
        setContactAddSession(current => current === contactAddSession ? undefined : current)
      }}
    />}
    {directoryVisible && (contactsMode
      ? <div data-arkme-owned="persistent-sidebar-divider" aria-hidden style={styles.sidebarDivider} />
      : sidebarResizeHandle)}
  </aside>
}

export type ArkmePersistentWorkspaceProps = PropsRuntime<'main'>
  & PropsLocale<typeof ARKME_LOGIN_LOCALE_NAMESPACE>
  & { closeDetails(): void }

const ESCAPE_BLOCKING_OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"], dialog[open], [data-arkme-notification-blocking-overlay="true"], [data-arkme-web-login-dialog="true"], [data-arkme-home-tour-panel]'

function isNonEmptyEditableElement(element: Element | null): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
    if (element.disabled || element.readOnly) return false
    return element.value.trim() !== ''
  }
  if (element.isContentEditable) {
    return (element.textContent ?? '').trim() !== ''
  }
  return false
}

export function handleWorkspaceEscapeToArkoHome(event: KeyboardEvent, doc: Document = document): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing
    || event.metaKey || event.ctrlKey || event.altKey) return false
  if (!arkmeUi.isEscapableToArkoHome()) return false
  if (doc.querySelector(ESCAPE_BLOCKING_OVERLAY_SELECTOR) !== null) return false
  const active = doc.activeElement
  if (isNonEmptyEditableElement(active)) {
    active.blur()
    event.preventDefault()
    return false
  }
  event.preventDefault()
  arkmeUi.showArkoHome({ resetVisit: true })
  return true
}

/** Arkme keeps the conversation seat and embeds the complete native DSH client inside it. */
export function ArkmePersistentWorkspace({
  useSessions, closeDetails, t,
}: ArkmePersistentWorkspaceProps) {
  const sessionId = useSessions(currentHarnessSession)
  useArkmeLocale()
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getViewSnapshot, arkmeUi.getViewSnapshot)
  const authState = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const contacts = useSyncExternalStore(arkmeContactsTab.subscribe, arkmeContactsTab.getSnapshot, arkmeContactsTab.getSnapshot)
  const authenticatedUserId = authState.auth?.status === 'authenticated' ? authState.auth.userId : undefined
  const contactsAccountKey = authState.auth?.status === 'authenticated' ? `${authState.auth.environment}:${String(authState.auth.userId)}` : undefined
  const scopedContacts = arkmeContactsTab.getSnapshotForAccount(contactsAccountKey)
  const contactsMode = ui.mode === 'source' && ui.productMode === 'contacts'
  const contactsMiniAppEnabled = useSyncExternalStore(
    arkmeContactsMiniAppPref.subscribe,
    () => arkmeContactsMiniAppPref.isEnabled(contactsAccountKey),
    () => false,
  )
  const mailMiniAppState = useSyncExternalStore(
    arkmeMailMiniApp.subscribe,
    arkmeMailMiniApp.getSnapshot,
    arkmeMailMiniApp.getSnapshot,
  )
  const [contactsMiniAppMountedKey, setContactsMiniAppMountedKey] = useState<string>()
  const prevMailAccountKeyRef = useRef<string | undefined>(contactsAccountKey)
  useEffect(() => {
    if (prevMailAccountKeyRef.current !== contactsAccountKey) {
      prevMailAccountKeyRef.current = contactsAccountKey
      arkmeMailMiniApp.close()
    }
  }, [contactsAccountKey])
  useEffect(() => {
    if (!contactsAccountKey || !contactsMiniAppEnabled) {
      setContactsMiniAppMountedKey(undefined)
    } else if (contactsMode) {
      setContactsMiniAppMountedKey(contactsAccountKey)
    }
  }, [contactsAccountKey, contactsMiniAppEnabled, contactsMode])
  const webLockedHarness = !startupAuthGateEnabled() && authState.auth?.status !== 'authenticated'
  const harnessVisible = ui.mode === 'harness' || webLockedHarness
  const nativeHome = false
  useEffect(() => {
    if (typeof document === 'undefined') return
    const started = (event: Event) => {
      const detail = (event as CustomEvent<{ accountId: string; accountScope: string }>).detail
      const view = arkmeUi.getViewSnapshot()
      if (detail?.accountId === String(authenticatedUserId) && detail.accountScope === contactsAccountKey
        && view.mode === 'arko-home' && view.arkoHomeExecutionMode === 'local') arkmeUi.showHarness()
    }
    document.addEventListener(HARNESS_HOME_SESSION_STARTED, started)
    return () => document.removeEventListener(HARNESS_HOME_SESSION_STARTED, started)
  }, [authenticatedUserId, contactsAccountKey])
  const desktopEngine = useDesktopDshEngine()
  useArkmeAppearanceTheme(contactsAccountKey)
  const activeChatUid = ui.mode === 'source' && !contactsMode
    ? (ui.selectedSource?.canonicalChatSourceKey
      ?? ui.selectedSource?.sourceKey
      ?? ui.selectedSource?.sourceRef)
    : undefined
  useEffect(() => {
    arkmeAppearanceThemeStore.setActiveChatUid(activeChatUid)
  }, [activeChatUid])
  const [activeRemoteSession, setActiveRemoteSession] = useState<{ runtimeRef: string; sessionRef: string } | undefined>(undefined)
  const [pendingMenuAction, setPendingMenuAction] = useState<'choose-workspace' | undefined>(undefined)
  const [globalLauncherOpen, setGlobalLauncherOpen] = useState(false)
  const pendingScreenshot = useSyncExternalStore(
    pendingScreenshotAskDshStore.subscribe,
    pendingScreenshotAskDshStore.getSnapshot,
    pendingScreenshotAskDshStore.getSnapshot,
  )
  useEffect(() => {
    setActiveRemoteSession(undefined)
    setPendingMenuAction(undefined)
  }, [contactsAccountKey])
  useEffect(() => {
    if (desktopEngine.status === 'ready') setPendingMenuAction(undefined)
  }, [desktopEngine.status])
  useEffect(() => subscribeDesktopDshEngineNavigate(intent => {
    setActiveRemoteSession(undefined)
    setPendingMenuAction(intent.pendingAction)
    arkmeUi.showHarness()
  }), [])
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onNativeOpen = (event: Event) => {
      const request = (event as CustomEvent<NativeSessionRequest>).detail
      if (!request) return
      const runtimeRef = request.runtimeRef?.trim() ?? ''
      const sessionRef = request.sessionRef?.trim() ?? ''
      if (runtimeRef === '') {
        const hasAccountFilter = (request.accountId ?? '') !== '' || (request.accountScope ?? '') !== ''
        if (!hasAccountFilter
          || (request.accountId === String(authenticatedUserId ?? '') && request.accountScope === (contactsAccountKey ?? ''))) {
          setActiveRemoteSession(undefined)
        }
        return
      }
      if (request.accountId !== String(authenticatedUserId ?? '') || request.accountScope !== (contactsAccountKey ?? '')) {
        return
      }
      if (sessionRef !== '') {
        setActiveRemoteSession({ runtimeRef, sessionRef })
      }
    }
    document.addEventListener(HARNESS_NATIVE_OPEN, onNativeOpen)
    return () => { document.removeEventListener(HARNESS_NATIVE_OPEN, onNativeOpen) }
  }, [authenticatedUserId, contactsAccountKey])
  const harnessRuntimeReady = desktopEngine.runtimeMode !== 'web' && (!desktopEngine.upright || desktopEngine.status === 'ready')
  const needsLocalDshEngine = (harnessVisible || nativeHome) && !activeRemoteSession
  useEffect(() => {
    if (needsLocalDshEngine && desktopEngine.upright && desktopEngine.status === 'idle' && desktopEngine.runtimeMode !== 'web') {
      void desktopEngine.start()
    }
  }, [needsLocalDshEngine, desktopEngine.upright, desktopEngine.status, desktopEngine.runtimeMode, desktopEngine])
  const teamVisible = ui.mode === 'team' && contactsAccountKey !== undefined && ui.teamIntent !== undefined
  const teamHubVisible = ui.mode === 'team-hub' && contactsAccountKey !== undefined && !webLockedHarness
  const conversationHidden = harnessVisible || contactsMode || teamVisible || teamHubVisible
  const conversationActive = !conversationHidden && ui.calendarOpen !== true
  const contactsContextRef = useRef({ accountKey: contactsAccountKey, contactsMode })
  contactsContextRef.current = { accountKey: contactsAccountKey, contactsMode }
  useLayoutEffect(() => { closeDetails() }, [closeDetails])
  useLayoutEffect(() => {
    arkmeContactsTab.activateAccount(contactsAccountKey)
  }, [contactsAccountKey])
  useEffect(() => {
    if (conversationActive) setGlobalLauncherOpen(false)
  }, [conversationActive])
  useEffect(() => {
    if (typeof window === 'undefined' || webLockedHarness || ui.mode === 'login' || ui.calendarOpen === true) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (conversationActive) arkmeUi.openQuickLauncher('')
        else setGlobalLauncherOpen(v => !v)
        return
      }
      handleWorkspaceEscapeToArkoHome(event, document)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [webLockedHarness, ui.mode, ui.calendarOpen, conversationActive])
  return <main
    data-arkme-owned="persistent-workspace"
    data-arkme-workspace
    data-arkme-notification-activation-revision={ui.notificationActivationRevision ?? 0}
    {...(contactsMode ? { 'data-arkme-contacts-mobile-view': scopedContacts.selection.kind !== 'none' ? 'content' : 'directory' } : {})}
    style={styles.workspace}
    aria-label={tr("Arkme 主界面")}
  >
    <ArkmePersistentClientRuntime />
    <ArkmeExtensionRecoveryNotice />
    <div style={{
      position: 'absolute',
      inset: 0,
      display: 'flex',
      flexDirection: 'column',
      minWidth: 0,
      minHeight: 0,
      // The authenticated native iframe is portalled above the workspace body.
      // Its transparent layout seat must never intercept physical pointer hits.
      pointerEvents: 'none',
      zIndex: harnessVisible ? 2 : 0,
    }}>
      {harnessVisible && !webLockedHarness && <ArkmeHarnessHeaderBar
        accountScope={contactsAccountKey}
        onReturnHome={() => { arkmeUi.showArkoHome({ resetVisit: true }) }}
        onOpenFullArko={() => { arkmeUi.resumeCloudArko() }}
        onOpenCloudThread={(sessionId, title) => { arkmeUi.showArkoThread(sessionId, title) }}
        onOpenDshSession={targetId => {
          openLocalHarnessSessionFromArko(
            targetId,
            () => { arkmeUi.showHarness() },
            typeof document === 'undefined' ? undefined : document,
            authenticatedUserId,
            contactsAccountKey,
          )
        }}
        onOpenDesktopWorkroom={desk => {
          openAccountHarnessSessionFromArko(
            { runtimeRef: desk.runtimeRef, sessionRef: desk.sessionRef, local: desk.local },
            authenticatedUserId,
            contactsAccountKey,
            () => { arkmeUi.showHarness() },
          )
        }}
        onNewDshSession={() => { startNewLocalHarnessSessionFromArko(() => { arkmeUi.showHarness() }) }}
      />}
      <div data-arkme-harness-content-seat style={{ position: 'relative', flex: 1, minWidth: 0, minHeight: 0,
        pointerEvents: harnessVisible && (!harnessRuntimeReady || authenticatedUserId === undefined) ? 'auto' : 'none',
      }}>
        {harnessRuntimeReady ? <DeepSeekHarnessSurface
          key={contactsAccountKey ?? 'guest'}
          visible={harnessVisible || nativeHome}
          presentation={nativeHome ? 'home-composer' : 'conversation'}
          nativeSettings={webLockedHarness}
          accountId={authenticatedUserId}
          accountScope={contactsAccountKey}
          followSession={ui.mode === 'harness'}
          initialSource={activeRemoteSession ? {
            runtimeRef: activeRemoteSession.runtimeRef,
            sessionRef: activeRemoteSession.sessionRef,
            accountId: authenticatedUserId === undefined ? '' : String(authenticatedUserId),
            accountScope: contactsAccountKey ?? '',
          } : undefined}
        /> : harnessVisible && activeRemoteSession ? <ArkmeWebRemoteSessionSurface
          key={`${activeRemoteSession.runtimeRef}:${activeRemoteSession.sessionRef}`}
          runtimeRef={activeRemoteSession.runtimeRef}
          sessionRef={activeRemoteSession.sessionRef}
          accountScope={contactsAccountKey}
          visible={harnessVisible}
          onReturnHome={() => { arkmeUi.showArkoHome({ resetVisit: true }) }}
        /> : harnessVisible ? <ArkmeDshEnginePanel
          context="harness"
          engine={desktopEngine}
          onStart={desktopEngine.start}
          onInstallAndStart={desktopEngine.installAndStart}
          onCancelInstall={async () => {
            setPendingMenuAction(undefined)
            await desktopEngine.cancelInstall()
          }}
          onRestart={desktopEngine.restart}
          onRepairSafeMode={desktopEngine.repairSafeMode}
          onReturnHome={() => { setPendingMenuAction(undefined); arkmeUi.showArkoHome({ resetVisit: true }) }}
          {...(pendingScreenshot !== undefined && pendingScreenshot.userId === authenticatedUserId ? {
            pendingHint: {
              message: tr('已保留你的截图（{v0}），完成本机引擎准备后将自动填入 DSH 输入框。', { v0: pendingScreenshot.fileName }),
              dismissLabel: tr('取消保留'),
              onDismiss: () => { pendingScreenshotAskDshStore.clear() },
            },
          } : pendingMenuAction === 'choose-workspace' ? {
            pendingHint: {
              message: tr('下载并启动本机引擎后，将自动打开项目目录选择器。'),
              onDismiss: () => { setPendingMenuAction(undefined) },
            },
          } : {})}
        /> : null}
      </div>
    </div>
    {!webLockedHarness && <div
        data-arkme-owned="arkme-conversation-layer"
        style={{
          ...styles.conversationLayer,
          visibility: conversationHidden ? 'hidden' : 'visible',
          pointerEvents: conversationHidden ? 'none' : 'auto',
          // Active pages must not trap fixed dialogs below sidebar chrome.
          // Retained inactive pages keep their lower, isolated paint layer.
          zIndex: conversationHidden ? 0 : undefined,
        }}
        aria-hidden={conversationHidden ? true : undefined}
      >
        <ArkmeSurface
          t={t}
          productChrome={false}
          productNavigation={false}
          ownsQrLogin={!startupAuthGateEnabled()}
          currentSessionId={sessionId}
          onActivateSurface={() => undefined}
          active={conversationActive}
        />
      </div>}
    {teamVisible && <div data-arkme-owned="team-conversation-layer" style={styles.conversationLayer}>
      <TeamMessagingPanel key={contactsAccountKey} accountKey={contactsAccountKey!} intent={ui.teamIntent!} />
    </div>}
    {teamHubVisible && <div data-arkme-owned="team-hub-layer" style={styles.contactsLayer}>
      <TeamHubWorkspace
        key={contactsAccountKey}
        accountKey={contactsAccountKey!}
        initialTab={ui.teamHub?.tab}
        initialTeamJotmoId={ui.teamHub?.teamJotmoId}
      />
    </div>}
    {globalLauncherOpen && !conversationActive && (
      <ArkmeGlobalSearchDialog onClose={() => setGlobalLauncherOpen(false)} />
    )}
    {contactsAccountKey && contactsMiniAppEnabled && contactsMiniAppMountedKey === contactsAccountKey && <div
      data-arkme-contacts-miniapp-layer
      style={{
        ...styles.contactsLayer,
        display: 'flex',
        visibility: contactsMode ? 'visible' : 'hidden',
        pointerEvents: contactsMode ? 'auto' : 'none',
        zIndex: contactsMode ? undefined : 0,
      }}
      aria-hidden={contactsMode ? undefined : true}
    >
      <ArkmeContactsMiniAppWorkspace
        key={contactsAccountKey}
        accountKey={contactsAccountKey}
        active={contactsMode}
      />
    </div>}
    {contactsAccountKey && mailMiniAppState.open && <ArkmeMailMiniAppWorkspace
      key={`${contactsAccountKey}:mail`}
      accountKey={contactsAccountKey}
      launchParams={mailMiniAppState.launchParams}
      openSeq={mailMiniAppState.openSeq}
      onClose={() => { arkmeMailMiniApp.close() }}
    />}
    {contactsMode && !contactsMiniAppEnabled && <div className="arkme-directory-detail-pane" data-arkme-contacts-workspace style={styles.contactsLayer}>
      {scopedContacts.selection.kind !== 'none' && <button type="button" className="arkme-directory-mobile-back" onClick={() => { arkmeContactsTab.clear() }}>{tr("返回联系人目录")}</button>}
      <DirectoryDetailPane
        onBotActivated={bot => {
          const current = arkmeContactsTab.getSnapshot()
          const context = contactsContextRef.current
          const currentUi = arkmeUi.getSnapshot()
          if (current.accountKey !== contactsAccountKey || context.accountKey !== contactsAccountKey || !context.contactsMode
            || currentUi.mode !== 'source' || currentUi.productMode !== 'contacts'
            || current.selection.kind !== 'bot' || current.selection.bot.botRef !== bot.botRef) return
          arkmeContactsTab.clear()
          arkmeUi.openBotConversation(bot)
        }}
        accountKey={contactsAccountKey ?? ''} selection={scopedContacts.selection}
        onProfileUpdated={profile => { if (contactsAccountKey !== undefined) arkmeContactsTab.updateContactProfile(contactsAccountKey, profile) }}
        onSelectionChange={selection => { arkmeContactsTab.activateAccount(contactsAccountKey); arkmeContactsTab.select(selection) }}
        onSourceActivated={source => {
          const current = arkmeContactsTab.getSnapshot()
          const currentUi = arkmeUi.getSnapshot()
          const context = contactsContextRef.current
          if (current.accountKey !== contactsAccountKey || context.accountKey !== contactsAccountKey || !context.contactsMode
            || currentUi.mode !== 'source' || currentUi.productMode !== 'contacts') return
          arkmeContactsTab.clear(); arkmeUi.selectSource(source)
        }}
        renderUnmarkedSpeakerDetail={candidateRef => <UnmarkedSpeakerDetail
          accountKey={contactsAccountKey ?? ''} candidateRef={candidateRef}
          onCandidateCleared={() => { arkmeContactsTab.clear() }} onDirectoryRefresh={() => { arkmeContactsTab.activateAccount(contactsAccountKey); arkmeContactsTab.refresh() }}
        />}
      />
    </div>}
  </main>
}

export type ArkmePersistentDetailsProps = PropsRuntime<'rightbar'> & { closeDetails(): void }

/** Claim the details seat as an empty Arkme surface so the official DSH panel is never visible. */
export function ArkmePersistentDetails({ closeDetails }: ArkmePersistentDetailsProps) {
  useArkmeLocale()
  useLayoutEffect(() => { closeDetails() }, [closeDetails])
  return <aside data-arkme-owned="persistent-details" style={styles.details} aria-hidden />
}
