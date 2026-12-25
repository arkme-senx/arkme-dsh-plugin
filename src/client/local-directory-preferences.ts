// PARITY_SPEC: docs/feature-parity/desktop-directory-sync-resilience.md (跨端对齐必读：桌面端目录同步恢复与负面反馈剥离边界)
import { useEffect, useSyncExternalStore } from 'react'
import { normalizeLocalDirectoryPreferences, type LocalDirectoryPreference, type LocalDirectoryPreferences } from '../local-directory-preferences.js'
import { callArkme } from './api.js'
import { registerClientAccountReset } from './client-account-reset.js'

type Transport = (operation: 'directory.preferences.read' | 'directory.preferences.set' | 'directory.preferences.migrate', input: Record<string, unknown>) => Promise<unknown>
const empty: LocalDirectoryPreferences = Object.freeze({})
const FOCUS_REFRESH_COOLDOWN_MS = 30_000
const COLD_RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000] as const
const LOW_FREQ_RETRY_DELAY_MS = 60_000

type State = {
  saved: LocalDirectoryPreferences
  view: LocalDirectoryPreferences
  pending: Map<string, { version: number; value: LocalDirectoryPreference }>
  loading?: Promise<void> | undefined
  loaded: boolean
  readFailed?: boolean
  invalidated?: boolean
  lastLoadedAtMillis: number
}

function preferenceFailureDetails(error: unknown): { name: string; code?: string; message: string } {
  const name = error instanceof Error ? error.name : typeof error
  const code = typeof (error as { body?: { code?: unknown } })?.body?.code === 'string'
    ? (error as { body: { code: string } }).body.code
    : typeof (error as { code?: unknown })?.code === 'string'
      ? (error as { code: string }).code
      : undefined
  const message = error instanceof Error ? error.message : String(error)
  return { name, ...(code === undefined ? {} : { code }), message }
}

/** The Host owns persistence. Renderer memory is an optimistic projection, independent of window origin. */
export class LocalDirectoryPreferenceStore {
  private states = new Map<string, State>()
  private queues = new Map<string, Promise<unknown>>()
  private listeners = new Set<() => void>()
  private version = 0
  private errors = new Map<string, string>()
  error = (account: string) => this.errors.get(account) ?? ''
  constructor(
    private transport: Transport,
    private legacy: (account: string) => LocalDirectoryPreferences = () => ({}),
    private now: () => number = () => Date.now(),
  ) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private isActive(account: string, state: State): boolean {
    return !state.invalidated && this.states.get(account) === state
  }
  private enqueue(account: string, task: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(account) ?? Promise.resolve()
    const run = previous.catch(() => {}).then(task)
    const settled = run.catch(() => {}).finally(() => {
      if (this.queues.get(account) === settled && !this.states.has(account)) {
        this.queues.delete(account)
      }
    })
    this.queues.set(account, settled)
    return run
  }
  clearAccount(account: string): void {
    const normalized = account.trim()
    if (!normalized) return
    const existing = this.states.get(normalized)
    if (existing) existing.invalidated = true
    const hadState = this.states.delete(normalized)
    const hadError = this.errors.delete(normalized)
    if (hadState || hadError) {
      for (const listener of this.listeners) listener()
    }
  }
  private state(account: string) {
    let value = this.states.get(account)
    if (!value) {
      value = { saved: empty, view: empty, pending: new Map(), loaded: false, lastLoadedAtMillis: 0 }
      this.states.set(account, value)
    }
    return value
  }
  read = (account: string): LocalDirectoryPreferences => account ? this.state(account).view : empty
  isLoaded = (account: string): boolean => account ? this.state(account).loaded : false
  hasReadFailed = (account: string): boolean => account ? this.state(account).readFailed === true : false
  lastLoadedAt = (account: string): number => account ? this.state(account).lastLoadedAtMillis : 0
  private publish(state: State) {
    state.view = { ...state.saved, ...Object.fromEntries([...state.pending].map(([key, item]) => [key, item.value])) }
    for (const listener of this.listeners) listener()
  }
  hydrate(account: string, force = false, options?: { silent?: boolean }): Promise<void> {
    if (!account) return Promise.resolve()
    const state = this.state(account)
    if (state.loading) return state.loading
    if (state.loaded && !force) return Promise.resolve()
    let operation: 'directory.preferences.read' | 'directory.preferences.migrate' = 'directory.preferences.read'
    const loadingPromise = this.enqueue(account, async () => {
      if (!this.isActive(account, state)) return
      const entries = normalizeLocalDirectoryPreferences(this.legacy(account))
      operation = Object.keys(entries).length ? 'directory.preferences.migrate' : 'directory.preferences.read'
      const result = await this.transport(operation, { accountKey: account, ...(Object.keys(entries).length ? { entries } : {}) })
      if (!this.isActive(account, state)) return
      state.saved = normalizeLocalDirectoryPreferences(result)
      state.loaded = true
      state.readFailed = false
      state.lastLoadedAtMillis = this.now()
      this.errors.delete(account)
      this.publish(state)
    }).catch(error => {
      if (!this.isActive(account, state)) return
      console.warn('dsh-arkme: local_directory_preferences_failed', {
        operation, loaded: state.loaded, silent: options?.silent === true, ...preferenceFailureDetails(error),
      })
      // Once trusted local preferences are loaded, a transient background/focus refresh failure
      // must keep the trusted values without flipping the account back into a failure state.
      if (!state.loaded) {
        state.readFailed = true
        this.errors.set(account, '本机置顶设置读取失败，请重试')
        this.publish(state)
      }
      throw error
    }).finally(() => {
      if (state.loading === loadingPromise) state.loading = undefined
    })
    state.loading = loadingPromise
    return loadingPromise
  }
  async recoverRead(account: string, signal: AbortSignal): Promise<void> {
    const state = this.state(account)
    await state.loading?.catch(() => {})
    if (!signal.aborted && this.isActive(account, state) && state.readFailed) await this.hydrate(account, true)
  }
  set(account: string, key: string, value: LocalDirectoryPreference): Promise<void> {
    if (!account) return Promise.reject(new Error('请先登录'))
    const entries = normalizeLocalDirectoryPreferences({ [key]: value })
    if (!entries[key]) return Promise.reject(new Error('本机设置内容无效'))
    const state = this.state(account), version = ++this.version
    state.pending.set(key, { version, value: entries[key] }); this.publish(state)
    return this.enqueue(account, async () => {
      if (!this.isActive(account, state)) return
      try {
        const result = await this.transport('directory.preferences.set', { accountKey: account, entries })
        if (!this.isActive(account, state)) return
        state.saved = normalizeLocalDirectoryPreferences(result)
        state.loaded = true
        state.readFailed = false
        state.lastLoadedAtMillis = this.now()
        this.errors.delete(account)
      } catch (error) {
        if (!this.isActive(account, state)) return
        console.warn('dsh-arkme: local_directory_preferences_failed', {
          operation: 'directory.preferences.set', loaded: state.loaded, ...preferenceFailureDetails(error),
        })
        this.errors.set(account, '本机设置保存未确认，请重试')
        throw new Error('本机设置保存未确认，请重试')
      } finally {
        if (this.isActive(account, state)) {
          if (state.pending.get(key)?.version === version) state.pending.delete(key)
          this.publish(state)
        }
      }
    })
  }
}

export function readLegacyDirectoryPreferences(account: string, storage?: Pick<Storage, 'getItem'>): LocalDirectoryPreferences {
  const entries: LocalDirectoryPreferences = {}
  const read = (prefix: string) => { try { return JSON.parse(storage?.getItem(prefix + account) ?? 'null') } catch { return undefined } }
  const builtin = read('arkme.builtin.directory.pins.v1:')
  for (const kind of ['self', 'arko', 'harness']) if (Number.isSafeInteger(builtin?.[kind]) && builtin[kind] > 0) entries[`builtin:${kind}`] = { pinned: true, pinnedAt: builtin[kind] }
  const notification = read('arkme.notification.directory.pin.v1:')
  if (typeof notification === 'boolean') entries.notification = { pinned: notification, pinnedAt: 0 }
  const team = read('arkme.team.directory.preferences.v1:')
  if (team && typeof team === 'object' && !Array.isArray(team)) for (const [key, value] of Object.entries(team)) {
    if (value && typeof value === 'object') entries[`team:${key}`] = { ...value, pinnedAt: 0 } as LocalDirectoryPreference
  }
  return normalizeLocalDirectoryPreferences(entries)
}
export const localDirectoryPreferences = new LocalDirectoryPreferenceStore(
  (operation, input) => callArkme(operation, input, AbortSignal.timeout(10_000)),
  account => { try { return readLegacyDirectoryPreferences(account, window.localStorage) } catch { return {} } },
)
registerClientAccountReset(scope => { localDirectoryPreferences.clearAccount(scope) })

const activeHydrationsByStore = new WeakMap<LocalDirectoryPreferenceStore, Map<string, { count: number; dispose: () => void }>>()

/** Shared per-account hydration lifecycle: single focus/online listener + bounded cold-start backoff. */
export function attachLocalDirectoryPreferenceHydration(
  account: string,
  store: LocalDirectoryPreferenceStore = localDirectoryPreferences,
  now: () => number = () => Date.now(),
): () => void {
  if (!account) return () => {}
  let activeHydrations = activeHydrationsByStore.get(store)
  if (!activeHydrations) {
    activeHydrations = new Map()
    activeHydrationsByStore.set(store, activeHydrations)
  }
  const acquire = (entry: { count: number; dispose: () => void }) => {
    let released = false
    return () => {
      if (released) return
      released = true
      entry.count -= 1
      if (entry.count <= 0) {
        if (activeHydrations.get(account) === entry) activeHydrations.delete(account)
        entry.dispose()
      }
    }
  }
  const existing = activeHydrations.get(account)
  if (existing !== undefined) {
    existing.count += 1
    return acquire(existing)
  }
  const controller = new AbortController()
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let retryAttempt = 0
  const clearRetry = () => {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
  }
  const scheduleColdRetry = () => {
    if (controller.signal.aborted || store.isLoaded(account) || retryTimer !== undefined) return
    const delayMs = COLD_RETRY_DELAYS_MS[retryAttempt] ?? LOW_FREQ_RETRY_DELAY_MS
    retryAttempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      if (controller.signal.aborted || store.isLoaded(account)) return
      runColdHydrate()
    }, delayMs)
  }
  const runColdHydrate = () => {
    void store.hydrate(account, store.hasReadFailed(account)).then(() => {
      retryAttempt = 0
      clearRetry()
    }).catch(() => {
      scheduleColdRetry()
    })
  }
  const onFocus = () => {
    if (controller.signal.aborted) return
    if (!store.isLoaded(account) || store.hasReadFailed(account)) {
      retryAttempt = 0
      clearRetry()
      runColdHydrate()
      return
    }
    if (now() - store.lastLoadedAt(account) >= FOCUS_REFRESH_COOLDOWN_MS) {
      void store.hydrate(account, true, { silent: true }).catch(() => {})
    }
  }
  const onOnline = () => {
    if (controller.signal.aborted) return
    void store.recoverRead(account, controller.signal).then(() => {
      if (store.isLoaded(account)) {
        retryAttempt = 0
        clearRetry()
      }
    }).catch(() => {
      scheduleColdRetry()
    })
  }
  const hasWindow = typeof window !== 'undefined'
  if (hasWindow) {
    window.addEventListener('focus', onFocus)
    window.addEventListener('online', onOnline)
  }
  runColdHydrate()
  const dispose = () => {
    controller.abort()
    clearRetry()
    if (hasWindow) {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('online', onOnline)
    }
  }
  const entry = { count: 1, dispose }
  activeHydrations.set(account, entry)
  return acquire(entry)
}

export function useLocalDirectoryPreferenceHydration(account: string) {
  useEffect(() => attachLocalDirectoryPreferenceHydration(account), [account])
}

export function useDirectoryPreferenceError(account: string) {
  return useSyncExternalStore(localDirectoryPreferences.subscribe, () => localDirectoryPreferences.error(account), () => '')
}
