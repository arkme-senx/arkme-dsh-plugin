// PARITY_SPEC: docs/feature-parity/team-scene-templates-and-shortcuts.md
import { MAX_USER_SHORTCUT_PINS, sanitizeShortcutPins, type UserShortcutPin, type UserShortcutPinsSnapshot } from '../../team-phase1-contract.js'
import { callArkme } from '../api.js'
import { openDocsTarget } from '../docs-open.js'
import { openTeamMessages } from '../team-messaging-events.js'
import { arkmeUi } from '../ui-controller.js'

const STORAGE_PREFIX = 'arkme_user_shortcut_pins_v1:'

function cacheKey(accountKey: string): string {
  return `${STORAGE_PREFIX}${accountKey}`
}

function readLocalCache(accountKey: string): UserShortcutPinsSnapshot | undefined {
  if (!accountKey || typeof localStorage === 'undefined') return undefined
  try {
    const raw = localStorage.getItem(cacheKey(accountKey))
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Partial<UserShortcutPinsSnapshot>
    const items = sanitizeShortcutPins(parsed.items)
    if (!items || typeof parsed.revision !== 'number') return undefined
    return {
      schemaVersion: 1,
      revision: Math.max(0, Math.trunc(parsed.revision)),
      maxItems: MAX_USER_SHORTCUT_PINS,
      items,
    }
  } catch {
    return undefined
  }
}

function writeLocalCache(accountKey: string, snap: UserShortcutPinsSnapshot): void {
  if (!accountKey || typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(cacheKey(accountKey), JSON.stringify(snap))
  } catch {}
}

function randomUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = Math.floor(Math.random() * 16)
    const v = ch === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

export interface ShortcutPinsStoreState {
  accountKey: string
  revision: number
  items: UserShortcutPin[]
  hydrated: boolean
  saving: boolean
  degraded: boolean
  error: string
}

const EMPTY_STATE: ShortcutPinsStoreState = Object.freeze({
  accountKey: '',
  revision: 0,
  items: [],
  hydrated: false,
  saving: false,
  degraded: false,
  error: '',
})

const listeners = new Set<() => void>()
const stateByAccount = new Map<string, ShortcutPinsStoreState>()
const saveChainByAccount = new Map<string, Promise<unknown>>()
const mutationEpochByAccount = new Map<string, number>()

function bumpMutationEpoch(accountKey: string): number {
  const next = (mutationEpochByAccount.get(accountKey) ?? 0) + 1
  mutationEpochByAccount.set(accountKey, next)
  return next
}

function isRouteUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; status?: unknown; httpStatus?: unknown; message?: unknown }
  const code = typeof e.code === 'string' ? e.code.toLowerCase() : ''
  const status = typeof e.status === 'number' ? e.status : (typeof e.httpStatus === 'number' ? e.httpStatus : 0)
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : ''
  return status === 404 || status === 501
    || code === 'not_found' || code === 'not-found' || code === 'unknown-operation' || code === 'route_unavailable'
    || msg.includes('404') || msg.includes('unknown operation')
}

function isAccountChangedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; status?: unknown; body?: { code?: unknown } }
  const code = typeof e.body?.code === 'string' ? e.body.code : (typeof e.code === 'string' ? e.code : '')
  return code === 'team-account-changed'
}

function isRevisionConflictError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; status?: unknown; message?: unknown }
  const code = typeof e.code === 'string' ? e.code.toLowerCase() : ''
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : ''
  return code === 'version_conflict' || code === 'revision_conflict' || e.status === 409 || msg.includes('conflict') || msg.includes('revision')
}

function emit(): void {
  for (const listener of listeners) listener()
}

function setAccountState(accountKey: string, next: ShortcutPinsStoreState): void {
  stateByAccount.set(accountKey, next)
  emit()
}

export function subscribeShortcutPins(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function readShortcutPinsState(accountKey: string): ShortcutPinsStoreState {
  if (!accountKey) return EMPTY_STATE
  const existing = stateByAccount.get(accountKey)
  if (existing) return existing
  const cached = readLocalCache(accountKey)
  const initial: ShortcutPinsStoreState = cached
    ? { accountKey, revision: cached.revision, items: cached.items, hydrated: false, saving: false, degraded: false, error: '' }
    : { accountKey, revision: 0, items: [], hydrated: false, saving: false, degraded: false, error: '' }
  stateByAccount.set(accountKey, initial)
  return initial
}

export async function hydrateShortcutPins(accountKey: string, force = false): Promise<ShortcutPinsStoreState> {
  if (!accountKey) return EMPTY_STATE
  const cur = readShortcutPinsState(accountKey)
  if (cur.hydrated && !force) return cur
  const startEpoch = mutationEpochByAccount.get(accountKey) ?? 0
  try {
    const snap = await callArkme<UserShortcutPinsSnapshot>('team.app.shortcut-pins.get', { expectedAccountKey: accountKey })
    const latest = readShortcutPinsState(accountKey)
    if ((mutationEpochByAccount.get(accountKey) ?? 0) !== startEpoch) {
      return latest
    }
    const parsedItems = sanitizeShortcutPins(snap?.items)
    const isDegraded = snap?.degraded === true || !parsedItems || (typeof snap?.revision === 'number' && snap.revision < 0)
    if (isDegraded) {
      const degradedState: ShortcutPinsStoreState = {
        ...latest,
        revision: -1,
        hydrated: true,
        saving: false,
        degraded: true,
        error: '快捷钉选含新版数据，已暂时锁定覆盖保存',
      }
      setAccountState(accountKey, degradedState)
      return degradedState
    }
    const nextRev = typeof snap?.revision === 'number' ? Math.max(0, Math.trunc(snap.revision)) : 0
    if (latest.hydrated && nextRev < latest.revision) {
      return latest
    }
    const normalized: UserShortcutPinsSnapshot = {
      schemaVersion: 1,
      revision: nextRev,
      maxItems: MAX_USER_SHORTCUT_PINS,
      items: parsedItems,
    }
    writeLocalCache(accountKey, normalized)
    const next: ShortcutPinsStoreState = {
      accountKey,
      revision: normalized.revision,
      items: normalized.items,
      hydrated: true,
      saving: false,
      degraded: false,
      error: '',
    }
    setAccountState(accountKey, next)
    return next
  } catch (err) {
    const latest = readShortcutPinsState(accountKey)
    if ((mutationEpochByAccount.get(accountKey) ?? 0) !== startEpoch) {
      return latest
    }
    const next: ShortcutPinsStoreState = {
      ...latest,
      hydrated: true,
      error: isRouteUnavailableError(err) ? '' : (err instanceof Error ? err.message : '加载快捷钉选失败'),
    }
    setAccountState(accountKey, next)
    return next
  }
}

function enqueueAccountSave<T>(accountKey: string, work: () => Promise<T>): Promise<T> {
  const prev = saveChainByAccount.get(accountKey) ?? Promise.resolve()
  const run = prev.catch(() => undefined).then(work)
  saveChainByAccount.set(accountKey, run.finally(() => {
    if (saveChainByAccount.get(accountKey) === run) {
      saveChainByAccount.delete(accountKey)
    }
  }))
  return run
}

async function performSaveShortcutPins(accountKey: string, items: UserShortcutPin[]): Promise<boolean> {
  const cur = readShortcutPinsState(accountKey)
  if (cur.degraded || cur.revision < 0) {
    setAccountState(accountKey, {
      ...cur,
      saving: false,
      error: '快捷钉选含新版数据，已暂时锁定覆盖保存',
    })
    return false
  }
  const clean = items.slice(0, MAX_USER_SHORTCUT_PINS).map((item, index) => ({ ...item, sort_order: index }))
  bumpMutationEpoch(accountKey)
  const optimistic: ShortcutPinsStoreState = { ...cur, items: clean, saving: true, error: '' }
  setAccountState(accountKey, optimistic)
  try {
    const saved = await callArkme<UserShortcutPinsSnapshot>('team.app.shortcut-pins.save', {
      expectedAccountKey: accountKey,
      expectedRevision: cur.revision,
      requestUid: randomUuid(),
      items: clean,
    })
    if (saved?.degraded === true || (typeof saved?.revision === 'number' && saved.revision < 0)) {
      setAccountState(accountKey, {
        ...cur,
        revision: -1,
        degraded: true,
        saving: false,
        error: '快捷钉选含新版数据，已暂时锁定覆盖保存',
      })
      return false
    }
    const verified = sanitizeShortcutPins(saved?.items) ?? clean
    const revision = typeof saved?.revision === 'number' ? saved.revision : cur.revision + 1
    writeLocalCache(accountKey, { schemaVersion: 1, revision, maxItems: MAX_USER_SHORTCUT_PINS, items: verified })
    setAccountState(accountKey, {
      accountKey,
      revision,
      items: verified,
      hydrated: true,
      saving: false,
      degraded: false,
      error: '',
    })
    return true
  } catch (err) {
    if (isAccountChangedError(err)) {
      setAccountState(accountKey, { ...cur, saving: false })
      return false
    }
    if (isRouteUnavailableError(err)) {
      writeLocalCache(accountKey, {
        schemaVersion: 1,
        revision: cur.revision,
        maxItems: MAX_USER_SHORTCUT_PINS,
        items: clean,
      })
      setAccountState(accountKey, {
        accountKey,
        revision: cur.revision,
        items: clean,
        hydrated: true,
        saving: false,
        degraded: false,
        error: '',
      })
      return true
    }
    if (isRevisionConflictError(err)) {
      setAccountState(accountKey, { ...cur, saving: false, error: '钉选版本冲突，正在同步最新状态…' })
      await hydrateShortcutPins(accountKey, true)
      return false
    }
    setAccountState(accountKey, {
      ...cur,
      saving: false,
      error: err instanceof Error ? err.message : '保存快捷钉选失败',
    })
    return false
  }
}

export async function saveShortcutPins(accountKey: string, items: UserShortcutPin[]): Promise<boolean> {
  if (!accountKey) return false
  return enqueueAccountSave(accountKey, () => performSaveShortcutPins(accountKey, items))
}

export function shortcutPinSignature(pin: Pick<UserShortcutPin, 'kind' | 'target' | 'page' | 'team_id' | 'team_jotmo_id'>): string {
  return `${pin.kind}|${pin.target}|${pin.page ?? ''}|${pin.team_id ?? ''}|${pin.team_jotmo_id ?? ''}`
}

export function isShortcutPinned(
  accountKey: string,
  pin: Pick<UserShortcutPin, 'kind' | 'target' | 'page' | 'team_id' | 'team_jotmo_id'>,
): boolean {
  const sig = shortcutPinSignature(pin)
  return readShortcutPinsState(accountKey).items.some(item => shortcutPinSignature(item) === sig)
}

export async function toggleShortcutPin(
  accountKey: string,
  pin: Omit<UserShortcutPin, 'id' | 'sort_order'>,
): Promise<boolean> {
  if (!accountKey) return false
  return enqueueAccountSave(accountKey, async () => {
    const cur = readShortcutPinsState(accountKey)
    const sig = shortcutPinSignature(pin)
    const exists = cur.items.some(item => shortcutPinSignature(item) === sig)
    if (exists) {
      const next = cur.items.filter(item => shortcutPinSignature(item) !== sig)
      const ok = await performSaveShortcutPins(accountKey, next)
      return ok ? false : true
    }
    const created: UserShortcutPin = {
      ...pin,
      id: randomUuid(),
      sort_order: cur.items.length,
    }
    return performSaveShortcutPins(accountKey, [...cur.items, created])
  })
}

export async function removeShortcutPinById(accountKey: string, id: string): Promise<boolean> {
  if (!accountKey) return false
  return enqueueAccountSave(accountKey, async () => {
    const cur = readShortcutPinsState(accountKey)
    return performSaveShortcutPins(accountKey, cur.items.filter(item => item.id !== id))
  })
}

export function openShortcutPinTarget(pin: UserShortcutPin, accountKey: string): void {
  switch (pin.kind) {
    case 'miniapp':
    case 'miniapp_page':
      arkmeUi.openMiniApp({
        extensionId: pin.target,
        accountKey,
        launchSource: 'shortcut_pin',
        ...(pin.team_name ? { teamLabel: pin.team_name } : {}),
        ...(pin.team_scene ? { teamScene: pin.team_scene } : {}),
        ...(pin.team_id || pin.team_jotmo_id ? {
          launchTeamHint: {
            ...(pin.team_id ? { teamId: pin.team_id } : {}),
            ...(pin.team_jotmo_id ? { teamJotmoId: pin.team_jotmo_id } : {}),
          },
        } : {}),
        launchParams: {
          ...(pin.page ? { page: pin.page } : {}),
          ...(pin.team_jotmo_id ? { team_jotmo_id: pin.team_jotmo_id } : {}),
        },
      })
      return
    case 'team_doc':
      void openDocsTarget({
        ...(pin.team_jotmo_id ? { teamJotmoId: pin.team_jotmo_id } : {}),
        ...(pin.target ? { nodeId: pin.target } : {}),
      })
      return
    case 'team_home':
      arkmeUi.showTeamHub({ tab: 'space', ...(pin.team_jotmo_id ? { teamJotmoId: pin.team_jotmo_id } : {}) })
      return
    case 'team_group':
    case 'team_channel':
      if (pin.team_jotmo_id) {
        arkmeUi.showTeamHub({ tab: 'space', teamJotmoId: pin.team_jotmo_id })
      } else {
        arkmeUi.showTeamHub({ tab: 'space' })
      }
      return
    case 'system_module':
      switch (pin.target) {
        case 'conversations': arkmeUi.activateConversationsTab(); return
        case 'contacts': arkmeUi.showContacts(); return
        case 'calls': arkmeUi.showCalls(); return
        case 'recordings': arkmeUi.showRecordings(); return
        case 'calendar': arkmeUi.showCalendar(); return
        case 'arrangements': arkmeUi.showArrangements(); return
        case 'world': arkmeUi.showWorld(); return
        case 'explore': arkmeUi.showExplore('profile'); return
        case 'docs': void openDocsTarget({}); return
        case 'extensions': arkmeUi.showExtensions(); return
        case 'team': arkmeUi.showTeamHub(); return
        default: arkmeUi.activateConversationsTab(); return
      }
    case 'external_url':
      if (typeof window !== 'undefined' && /^https?:\/\//i.test(pin.target)) {
        window.open(pin.target, '_blank', 'noopener,noreferrer')
      }
      return
  }
}
