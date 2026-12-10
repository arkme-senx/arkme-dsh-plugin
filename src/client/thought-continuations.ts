// PARITY_SPEC: docs/feature-parity/arko-companion-thought.md
import { arkoInteractionJump } from './arko-interaction-jump.js'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ArkmeThoughtContinuation } from '../thought-continuation.js'
import { createArkmeSdk } from '../sdk/index.js'
import { arkmeAuthStore } from './auth-store.js'
import type { DetailExtensionSend } from './detail-extension-send.js'
import { isArkmeTransientReadFailure } from './read-retry.js'
import { appendThoughtContinuationPage, readThoughtContinuationWindow, type ThoughtContinuationWindow } from './thought-continuation-window.js'
import { subscribeThoughtInvalidation } from './thought-invalidations.js'

/** One mounted detail owns one cancellable poll, suspended while hidden.
 * The backend job continues independently of the browser lifetime. */
export function useThoughtContinuations(sourceRef: string | undefined, actionRef: string | undefined, tasks: readonly DetailExtensionSend[], rootUid?: string, sourceKey?: string) {
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot).auth
  const scope = auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : ''
  const [state, setState] = useState<{ scope: string; key: string; items: ArkmeThoughtContinuation[]; supported: boolean; cursor?: string; error?: string; window?: ThoughtContinuationWindow }>({ scope: '', key: '', items: [], supported: false })
  const [revision, setRevision] = useState(0)
  const retry = useRef<(id: string) => Promise<void>>(async () => {})
  const more = useRef<() => void>(() => {})
  const [retryingId, setRetryingId] = useState<string>()
  const key = JSON.stringify([sourceRef, actionRef])
  const sendKey = tasks.filter(t => t.thoughtReplyRef).map(t => `${t.recordUid}:${t.state}`).join('|')
  const pending = useRef<{ scope: string; key: string; ids: Map<string, { addedAt: number; expired: boolean }> }>({ scope: '', key: '', ids: new Map() })
  if (pending.current.scope !== scope || pending.current.key !== key) pending.current = { scope, key, ids: new Map() }
  const now = Date.now()
  for (const [, entry] of pending.current.ids) if (!entry.expired && now - entry.addedAt > 90_000) entry.expired = true
  for (const task of tasks) if (task.thoughtReplyRef) {
    const completed = state.scope === scope && state.key === key && state.items.some(item => item.replyRecordUid === task.recordUid && item.status !== 'generating')
    const existing = pending.current.ids.get(task.recordUid)
    if (task.state === 'failed') {
      pending.current.ids.delete(task.recordUid)
    } else if (completed) {
      pending.current.ids.set(task.recordUid, { addedAt: existing?.addedAt ?? now, expired: true })
    } else if (!existing || (existing.expired && task.state === 'sending')) {
      pending.current.ids.set(task.recordUid, { addedAt: now, expired: false })
    }
  }
  while (pending.current.ids.size > 20) pending.current.ids.delete(pending.current.ids.keys().next().value!)
  useEffect(() => {
    if (!scope || !sourceRef || !actionRef) return
    // Sending another comment revalidates this detail without removing already
    // visible replies or its optimistic Arko status. Account/source changes
    // still clear immediately through the scoped return value below.
    const previous = state.scope === scope && state.key === key ? state : undefined
    setState(current => current.scope === scope && current.key === key ? current : { scope, key, items: [], supported: false })
    const sdk = createArkmeSdk(), controller = new AbortController(), signal = controller.signal
    if (typeof sdk.sourceMessageThoughtContinuations !== 'function') return
    let timer: ReturnType<typeof setTimeout> | undefined, inFlight = false, recheck = false, active = true, polls = 0
    let supported = previous?.supported ?? true
    let items: ArkmeThoughtContinuation[] = previous?.items ?? [], cursor: string | undefined = previous?.cursor
    let loadedWindow = previous?.window
    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
    const publish = (page: ThoughtContinuationWindow) => {
      if (!active || signal.aborted || page.accountScope !== scope) return
      supported = page.supported
      loadedWindow = page; items = page.items; cursor = page.nextCursor
      for (const item of items) if (item.status !== 'generating') {
        const entry = pending.current.ids.get(item.replyRecordUid)
        if (entry) entry.expired = true
      }
      setState({ scope, key, items, supported, window: loadedWindow, ...(cursor ? { cursor } : {}) })
    }
    const fail = (error: unknown, fallback: string) => {
      if (!active || signal.aborted) return
      const code = error && typeof error === 'object'
        ? (error as { body?: { code?: unknown }; code?: unknown }).body?.code ?? (error as { code?: unknown }).code : undefined
      if (code === 'CAPABILITY_UNSUPPORTED') {
        supported = false; items = []; cursor = undefined; loadedWindow = undefined
        setState({ scope, key, items, supported: false })
        return
      }
      if (!isArkmeTransientReadFailure(error)) { items = []; cursor = undefined; loadedWindow = undefined; for (const entry of pending.current.ids.values()) entry.expired = true; supported = false }
      setState({ scope, key, items, supported, ...(loadedWindow ? { window: loadedWindow } : {}), ...(cursor ? { cursor } : {}),
        error: error instanceof Error ? error.message : fallback })
    }
    const schedule = (force = false) => {
      if (timer) clearTimeout(timer)
      const currentNow = Date.now()
      let newlyExpired = false
      for (const entry of pending.current.ids.values()) {
        if (!entry.expired && (polls >= 120 || currentNow - entry.addedAt > 90_000)) {
          entry.expired = true
          newlyExpired = true
        }
      }
      if (newlyExpired && active && !signal.aborted) setState(current => ({ ...current }))
      const unmatched = [...pending.current.ids].some(([uid, entry]) => !entry.expired && !items.some(item => item.replyRecordUid === uid))
      if (active && supported && visible() && polls < 120 && (force || unmatched || items.some(item => item.status === 'generating')))
        timer = setTimeout(() => { void read() }, 3000)
    }
    const read = async (after?: string) => {
      if (inFlight || !visible() || !active) return
      inFlight = true; polls++
      try {
        const load = (cursor?: string) => {
          if (!visible()) throw new DOMException('View hidden', 'AbortError')
          return sdk.sourceMessageThoughtContinuations(sourceRef, actionRef, { ...(cursor ? { cursor } : {}), signal })
        }
        publish(after ? appendThoughtContinuationPage(loadedWindow, await load(after), after, scope)
          : await readThoughtContinuationWindow({ scope, previous: loadedWindow, read: load, signal }))
      } catch (error) {
        if (visible()) fail(error, 'Arko 回复暂时无法读取')
      } finally {
        inFlight = false
        if (recheck && active && visible()) { recheck = false; void read(); return }
        schedule()
      }
    }
    retry.current = async id => {
      if (inFlight || !active || !visible()) return
      inFlight = true; setRetryingId(id)
      try {
        const firstPage = await sdk.retrySourceMessageThoughtContinuation(sourceRef, actionRef, id, signal)
        publish(await readThoughtContinuationWindow({ scope, previous: loadedWindow, firstPage, signal,
          read: cursor => sdk.sourceMessageThoughtContinuations(sourceRef, actionRef, { ...(cursor ? { cursor } : {}), signal }) }))
      }
      catch (error) { fail(error, 'Arko 回复重试失败') }
      finally {
        inFlight = false
        if (active) setRetryingId(undefined)
        if (recheck && active && visible()) { recheck = false; void read(); return }
        schedule(true)
      }
    }
    more.current = () => { if (cursor) void read(cursor) }
    const focus = () => { if (visible()) { polls = 0; void read() } else if (timer) clearTimeout(timer) }
    const unsubscribeRealtime = subscribeThoughtInvalidation(change => {
      if (!active || !supported || signal.aborted || change.accountScope !== scope || !change.thoughtReplyRootUid) return
      if (!rootUid || change.thoughtReplyRootUid !== rootUid) return
      if (sourceKey && change.sourceKey && change.sourceKey !== sourceKey) return
      if (!visible()) return
      if (timer) clearTimeout(timer)
      if (inFlight) { recheck = true; return }
      void read()
    })
    document.addEventListener('visibilitychange', focus); window.addEventListener('focus', focus)
    void read()
    return () => {
      active = false; controller.abort(); if (timer) clearTimeout(timer)
      unsubscribeRealtime()
      document.removeEventListener('visibilitychange', focus); window.removeEventListener('focus', focus)
      retry.current = async () => {}; more.current = () => {}
    }
  }, [scope, key, sendKey, revision, rootUid, sourceKey])
  const current: typeof state = state.scope === scope && state.key === key ? state : { scope, key, items: [], supported: false }
  const target = useSyncExternalStore(arkoInteractionJump.subscribe, arkoInteractionJump.snapshot, arkoInteractionJump.snapshot)
  const locationPages = useRef({ revision: 0, count: 0, cursor: '' })
  useEffect(() => {
    if (!target?.replyId || target.scope !== scope || target.rootUid !== rootUid || target.sourceKey !== sourceKey || !current.cursor
      || current.items.some(item => item.id === target.replyId)) return
    if (locationPages.current.revision !== target.revision) locationPages.current = { revision: target.revision, count: 0, cursor: '' }
    if (locationPages.current.count >= 50 || locationPages.current.cursor === current.cursor) return
    locationPages.current.count++; locationPages.current.cursor=current.cursor
    more.current()
  }, [target, scope, rootUid, sourceKey, current.cursor, current.items])
  return { ...current, pendingReplyRecordUids: [...pending.current.ids].filter(([, entry]) => !entry.expired).map(([uid]) => uid), nextCursor: current.cursor, retryingId,
    retry: (id: string) => { void retry.current(id) }, loadMore: () => more.current(), refresh: () => setRevision(n => n + 1) }
}
