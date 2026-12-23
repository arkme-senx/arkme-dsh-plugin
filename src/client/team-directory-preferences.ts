import { useEffect, useSyncExternalStore } from 'react'
import { hasTeamDirectEntry } from '../team-app-contract.js'
import { localDirectoryPreferences } from './local-directory-preferences.js'
import { callArkme } from './api.js'
import type { TeamAppOperation, TeamChannel, TeamConversation } from '../team-app-contract.js'
import type { TeamEntryAction, TeamEntryReference, TeamEntryPreferencePage, TeamEntryPreferenceSnapshot } from '../team-entry-preference-contract.js'
import type { ArkmeSourceItem } from '../types.js'
import type { TeamConversationGroup } from './team-conversation-directory.js'

export type TeamGroupEntryTarget={kind:'group';source:ArkmeSourceItem;entryKey:string;entryRef:string;channel?:TeamChannel|undefined;isOwner?:boolean}
export type TeamEntryTarget = TeamGroupEntryTarget | { kind: 'folder'; group: TeamConversationGroup } | { kind: 'conversation'; conversation: TeamConversation }
function canRestoreEntry(target: TeamEntryTarget): boolean {
  return target.kind === 'group' || (target.kind === 'folder'
    ? target.group.hasPublished || target.group.conversations.some(hasTeamDirectEntry)
    : hasTeamDirectEntry(target.conversation))
}
type Preference = { pinned: boolean; dismissed: boolean }
export type TeamDirectoryPreferences = Readonly<Record<string, Preference>>
const empty: TeamDirectoryPreferences = Object.freeze({})
export const teamConversationEntryKey = (c: TeamConversation) => c.entryKey ?? JSON.stringify(['conversation', c.side, c.channel.jotmoId, c.key])
export const teamFolderEntryKey = (channel: TeamChannel | string) => typeof channel === 'string' ? JSON.stringify(['folder', channel]) : channel.entryKey ?? JSON.stringify(['folder', channel.jotmoId])
export const teamEntryKey = (target: TeamEntryTarget) => target.kind==='group'?target.entryKey:target.kind === 'folder' ? teamFolderEntryKey(target.group.channel) : teamConversationEntryKey(target.conversation)
export const teamEntryConversations = (target: TeamEntryTarget) => target.kind==='group'?[]:target.kind === 'folder' ? target.group.conversations : [target.conversation]
export const teamEntryHidden = (preferences: TeamDirectoryPreferences, target: TeamEntryTarget) => preferences[teamEntryKey(target)]?.dismissed === true
export const teamEntryPinned = (preferences: TeamDirectoryPreferences, target: TeamEntryTarget) => preferences[teamEntryKey(target)]?.pinned === true
type Transport = (operation: TeamAppOperation, params: Record<string, unknown>, signal?: AbortSignal) => Promise<TeamEntryPreferencePage>
type State = { workspace: boolean; saved: Map<string, TeamEntryPreferenceSnapshot>; aliases: Map<string, string>; optimistic: Map<string, { token: number; value: Preference }>; view: TeamDirectoryPreferences; queue: Promise<unknown>; loading?: Promise<void> | undefined; loaded: boolean; error: string; notice: string }

/** Server snapshots decide visibility. Browser memory only projects pending explicit user commands. */
export class TeamDirectoryPreferenceStore {
  private states = new Map<string, State>()
  private listeners = new Set<() => void>()
  private token = 0
  private workspaceAccounts = new Set<string>()
  setWorkspaceAvailable(account: string, available: boolean) {
    if (this.workspaceAccounts.has(account) === available) return
    const previous = this.state(account)
    if (available) this.workspaceAccounts.add(account); else this.workspaceAccounts.delete(account)
    const next = this.state(account)
    // Availability changes presentation scope, never the order of user commands.
    next.queue = Promise.allSettled([next.queue, previous.queue]).then(() => {})
    this.publish(next)
  }
  private send(state: State, operation: TeamAppOperation, params: Record<string, unknown>, signal?: AbortSignal) {
    return this.transport(operation, { ...params, ...(state.workspace ? { scope: 'workspace' } : {}) }, signal)
  }
  constructor(private transport: Transport, private operationId = () => crypto.randomUUID()) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private state(account: string) {
    const workspace = this.workspaceAccounts.has(account), scope = JSON.stringify([account, workspace])
    let state = this.states.get(scope)
    if (!state) { state = { workspace, saved: new Map(), aliases: new Map(), optimistic: new Map(), view: empty, queue: Promise.resolve(), loaded: false, error: '', notice: '' }; this.states.set(scope, state) }
    return state
  }
  read = (account: string): TeamDirectoryPreferences => account ? this.state(account).view : empty
  removalActivity(account: string, target: TeamEntryTarget) {
    const state = this.state(account), key = teamEntryKey(target)
    const saved = state.saved.get(state.aliases.get(key) ?? key)
    if (saved?.accessible === false || teamEntryConversations(target).some(c => !this.canPresent(account, c))) return undefined
    return { sequence: saved?.activitySeq ?? 0, activityAtMillis: 0 }
  }
  removingOrHidden(account: string, target: TeamEntryTarget) {
    const state = this.state(account), key = teamEntryKey(target)
    return state.optimistic.has(key) || state.view[key]?.dismissed === true
  }
  canPresent(account: string, conversation: TeamConversation): boolean {
    const state = this.state(account)
    const allowed = (key: string) => state.saved.get(state.aliases.get(key) ?? key)?.accessible !== false
    return allowed(teamConversationEntryKey(conversation)) &&
      (conversation.side === 'external' || allowed(teamFolderEntryKey(conversation.channel)))
  }
  error = (account: string) => account ? (this.state(account).error || this.state(account).notice) : ''
  acknowledgeNotice(account: string) { const state = this.state(account); state.notice = ''; this.publish(state) }
  private publish(state: State) {
    const view: Record<string, Preference> = {}
    for (const [key, item] of state.saved) view[key] = { pinned: item.accessible && item.pinned, dismissed: item.accessible && item.dismissed }
    for (const [alias, key] of state.aliases) if (view[key]) view[alias] = view[key]!
    for (const [key, item] of state.optimistic) view[key] = item.value
    state.view = view; for (const listener of this.listeners) listener()
  }
  private accept(state: State, page: TeamEntryPreferencePage, aliases: string[] = []) {
    if (page.schemaVersion !== 1 && page.schemaVersion!==2) throw new Error('服务端尚不支持团队入口同步')
    page.items.forEach((item, index) => {
      const old = state.saved.get(item.key)
      // Compare complete snapshots; never combine a newer preference with an older activity watermark.
      if (!item.accessible || !old || item.version >= old.version && (page.schemaVersion===2 || item.activitySeq >= old.activitySeq)) state.saved.set(item.key, item)
      if (aliases[index]) { state.aliases.set(aliases[index]!, item.key) }
    })
    state.error = page.syncError ?? ''; if (page.migrationNotice) state.notice = page.migrationNotice; this.publish(state)
  }
  hydrate(account: string, force = false, background = false): Promise<void> {
    if (!account) return Promise.resolve()
    const state = this.state(account)
    if (state.loading) return state.loading
    if (state.loaded && !force) return Promise.resolve()
    const run = state.queue.catch(() => {}).then(async () => {
      if (!state.loaded) this.accept(state, await this.send(state, 'team.app.entries.cached', { expectedAccountKey: account }))
      let cursor: string | undefined
      const seen = new Set<string>()
      do {
        const page = await this.send(state, 'team.app.entries.list', { expectedAccountKey: account, ...(background ? { background } : {}), ...(cursor ? { cursor } : {}) })
        this.accept(state, page)
        if (page.hasMore && (!page.nextCursor || seen.has(page.nextCursor))) throw new Error('入口偏好分页异常')
        cursor = page.hasMore ? page.nextCursor : undefined
        if (cursor) seen.add(cursor)
      } while (cursor)
      state.loaded = true
    })
    state.loading = run.catch(error => { state.error = '入口设置同步未确认，可重试；仍可正常打开和发送消息。'; this.publish(state); throw error }).finally(() => { state.loading = undefined })
    state.queue = state.loading; return state.loading
  }
  private remember(target: TeamEntryTarget) {
    const key = teamEntryKey(target), ref: TeamEntryReference = target.kind==='group'?{kind:'group',ref:target.entryRef}:target.kind === 'folder' ? { kind: 'folder', ref: target.group.channel.teamRef } : { kind: 'conversation', ref: target.conversation.ref }
    return { key, ref }
  }
  pin(account: string, target: TeamEntryTarget, pinned: boolean) { return this.change(account, [target], pinned ? 'pin' : 'unpin') }
  remove(account: string, target: TeamEntryTarget) { return this.change(account, [target], 'dismiss') }
  restoreTarget(account: string, target: TeamEntryTarget, requireDirectEntry = false): Promise<void> {
    // Contact eligibility comes from Team; preference activity remains message-only.
    if (requireDirectEntry && !canRestoreEntry(target)) return Promise.resolve()
    return this.command(account, this.restoreEntries(target), 'restore')
  }
  private restoreEntries(target: TeamEntryTarget) {
    const entries = [this.remember(target)]
    if (target.kind === 'conversation' && target.conversation.side === 'team') {
      const channel = target.conversation.channel, key = teamFolderEntryKey(channel), ref: TeamEntryReference = { kind: 'folder', ref: channel.teamRef }
      entries.push({ key, ref })
    }
    return entries
  }
  /** Reserve the user intent before optional opening/activation IO, so a later
   * dismissal stays later even when navigation resolves slowly. */
  restoreNavigation(account: string, resolve: () => Promise<TeamEntryTarget | undefined>, signal?: AbortSignal): Promise<void> {
    return this.command(account, [], 'restore', async () => {
      const target = await resolve()
      if (!target || !canRestoreEntry(target)) return []
      return this.restoreEntries(target)
    }, signal)
  }
  private change(account: string, targets: TeamEntryTarget[], action: TeamEntryAction) {
    return this.command(account, targets.map(t => this.remember(t)), action)
  }
  private command(account: string, entries: { key: string; ref: TeamEntryReference }[], action: TeamEntryAction, prepare?: () => Promise<{ key: string; ref: TeamEntryReference }[]>, signal?: AbortSignal): Promise<void> {
    if (!account) return Promise.reject(new Error('请先登录'))
    const state = this.state(account), token = ++this.token
    for (const { key } of entries) {
      const old = state.view[key] ?? { pinned: false, dismissed: false }
      state.optimistic.set(key, { token, value: action === 'pin' ? { pinned: true, dismissed: false } : action === 'unpin' ? { ...old, pinned: false } : action === 'dismiss' ? { pinned: false, dismissed: true } : { ...old, dismissed: false } })
    }
    this.publish(state)
    const run = state.queue.catch(() => {}).then(async () => {
      let params: Record<string, unknown> | undefined
      try {
        signal?.throwIfAborted()
        if (prepare) entries = await prepare()
        signal?.throwIfAborted()
        if (!entries.length) return
        params = { entries: entries.map(e => e.ref), expectedAccountKey: account }
        // Recheck before a new explicit command. The Host replays any persisted response-loss command first.
        this.accept(state, await this.send(state, 'team.app.entries.query', params, signal), entries.map(e => e.key))
        signal?.throwIfAborted()
        const chosen = action === 'restore' ? entries.filter(e => state.saved.get(state.aliases.get(e.key) ?? e.key)?.dismissed) : entries
        if (!chosen.length) return
        const changes = chosen.map(e => ({ target: e.ref, action, expectedVersion: state.saved.get(state.aliases.get(e.key) ?? e.key)?.version ?? 0 }))
        this.accept(state, await this.send(state, 'team.app.entries.change', { operationId: this.operationId(), changes, expectedAccountKey: account }, signal))
      } catch (error) {
        if (signal?.aborted) return
        if (params) try { this.accept(state, await this.send(state, 'team.app.entries.query', params, signal), entries.map(e => e.key)) } catch { /* Durable Host command remains frozen for reconnect. */ }
        state.error = '入口设置同步未确认，请重试'
        throw error
      } finally {
        for (const { key } of entries) if (state.optimistic.get(key)?.token === token) state.optimistic.delete(key)
        this.publish(state)
      }
    })
    state.queue = run; return run
  }
  async reconcile(account: string, conversations: TeamConversation[], signal: AbortSignal, background = false): Promise<void> {
    const state = this.state(account), entries = new Map<string, TeamEntryReference>()
    for (const c of conversations) {
      entries.set(teamConversationEntryKey(c), { kind: 'conversation', ref: c.ref })
      if (c.side === 'team') entries.set(teamFolderEntryKey(c.channel), { kind: 'folder', ref: c.channel.teamRef })
    }
    await this.reconcileReferences(account,[...entries],signal,background)
  }
  async reconcileTargets(account:string,targets:TeamEntryTarget[],signal:AbortSignal) {
    await this.reconcileReferences(account,targets.map(t=>{const e=this.remember(t);return [e.key,e.ref]}),signal)
  }
  private async reconcileReferences(account:string, rows:[string,TeamEntryReference][],signal:AbortSignal,background=false) {
    const state=this.state(account)
    for (let i = 0; i < rows.length; i += 100) {
      const batch = rows.slice(i, i + 100)
      // Authority denials have no preference version. Apply all reads and writes
      // in request order so an older response cannot resurrect denied targets.
      // Queue one batch at a time, allowing user commands between large pages.
      const run = state.queue.catch(() => {}).then(async () => {
        signal.throwIfAborted()
        const page = await this.send(state, 'team.app.entries.query', { entries: batch.map(e => e[1]), expectedAccountKey: account, ...(background ? { background } : {}) }, signal)
        signal.throwIfAborted(); this.accept(state, page, batch.map(e => e[0]))
      })
      state.queue = run
      await run
    }
  }
  missingPins(account: string, conversations: TeamConversation[]): TeamEntryReference[] {
    const present = new Set(conversations.flatMap(c => [teamConversationEntryKey(c), ...(c.side === 'team' ? [teamFolderEntryKey(c.channel)] : [])]))
    return [...this.state(account).saved.values()].filter(s => s.target.kind!=='group' && s.accessible && s.pinned && !s.dismissed && !present.has(s.key)).map(s => s.target)
  }
  workspacePinEntries(account:string,folderKey:string,present:Set<string>):Array<{key:string;target:TeamEntryReference}> {
    return [...this.state(account).saved.values()]
      .filter(s=>s.folderKey===folderKey&&s.accessible&&s.pinned&&!s.dismissed&&!present.has(s.key)&&s.target.kind!=='folder')
      .map(s=>({key:s.key,target:s.target}))
  }
  workspacePins(account:string,folderKey:string,present:Set<string>):TeamEntryReference[] {
    return this.workspacePinEntries(account,folderKey,present).map(item=>item.target)
  }
  canPresentTarget(account:string,target:TeamEntryTarget) {
    const state=this.state(account),key=teamEntryKey(target)
    return state.saved.get(state.aliases.get(key)??key)?.accessible!==false && teamEntryConversations(target).every(c=>this.canPresent(account,c))
  }
}
export const teamDirectoryPreferences = new TeamDirectoryPreferenceStore((operation, params, signal) =>
  callArkme(operation, params, signal, params.background === true ? { priority: 'background' } : undefined))
export function useTeamDirectoryPreferences(account: string) {
  useEffect(() => { if (account) void localDirectoryPreferences.hydrate(account).catch(() => {}).then(() => teamDirectoryPreferences.hydrate(account)).catch(() => {}) }, [account])
  return useSyncExternalStore(teamDirectoryPreferences.subscribe, () => teamDirectoryPreferences.read(account), () => empty)
}
export function useTeamDirectoryPreferenceError(account: string) {
  return useSyncExternalStore(teamDirectoryPreferences.subscribe, () => teamDirectoryPreferences.error(account), () => '')
}
