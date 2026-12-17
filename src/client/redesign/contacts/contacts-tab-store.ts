// PARITY_SPEC: docs/feature-parity/contacts-team-flatten.md
import type { ArkmeDirectorySelection } from './contact-directory-state.js'
import type { ContactDirectoryState } from './contact-directory-state.js'
import { applyContactProfileUpdates, type ContactProfileUpdates } from './contact-directory-state.js'
import type { ArkmeDirectoryContactProfile, ArkmeDirectorySectionKind } from '../../../types.js'

const DEFAULT_DIRECTORY_CACHE_MAX_AGE_MS = 30_000

export interface ContactsTabStoreOptions {
  directoryCacheMaxAgeMs?: number
  now?: () => number
}

export interface ContactsDirectoryCache {
  state: ContactDirectoryState
  fresh: boolean
}

export type ContactsTabExpandedSections = Record<ArkmeDirectorySectionKind, boolean>

const defaultExpandedSections = (): ContactsTabExpandedSections => ({
  groups: false, bots: false, 'unmarked-speakers': false, 'manual-speakers': false, teams: true, contacts: true,
})

function sameSelection(left: ArkmeDirectorySelection, right: ArkmeDirectorySelection): boolean {
  return left.kind === right.kind
    && (left.kind === 'none'
      || (left.kind === 'group' && right.kind === 'group' && left.sourceRef === right.sourceRef)
      || (left.kind === 'bot' && right.kind === 'bot' && left.bot.botRef === right.bot.botRef)
      || (left.kind === 'contact' && right.kind === 'contact' && left.contactRef === right.contactRef)
      || (left.kind === 'manual-speaker' && right.kind === 'manual-speaker'
        && left.speakerKey === right.speakerKey && left.speakerRef === right.speakerRef && left.displayName === right.displayName)
      || (left.kind === 'team' && right.kind === 'team' && left.teamRef === right.teamRef && left.view === right.view)
      || (left.kind === 'unmarked-speaker' && right.kind === 'unmarked-speaker'
        && left.candidateRef === right.candidateRef))
}

export interface ContactsTabSnapshot {
  accountKey?: string
  generation: number
  refreshRevision: number
  selection: ArkmeDirectorySelection
  contactProfiles: ContactProfileUpdates
  expandedSections: ContactsTabExpandedSections
}

/** Cross-seat state for the Contacts tab only; conversation state remains in arkmeUi. */
export class ContactsTabStore {
  private snapshot: ContactsTabSnapshot = { generation: 0, refreshRevision: 0, selection: { kind: 'none' }, contactProfiles: {}, expandedSections: defaultExpandedSections() }
  private directoryCache: { state: ContactDirectoryState; refreshedAtMillis: number } | undefined
  private readonly listeners = new Set<() => void>()
  private readonly aborters = new Set<() => void>()
  private readonly directoryCacheMaxAgeMs: number
  private readonly now: () => number
  constructor(options: ContactsTabStoreOptions = {}) {
    this.directoryCacheMaxAgeMs = Math.max(0, Math.trunc(options.directoryCacheMaxAgeMs ?? DEFAULT_DIRECTORY_CACHE_MAX_AGE_MS))
    this.now = options.now ?? Date.now
  }
  readonly getSnapshot = (): ContactsTabSnapshot => this.snapshot
  getSnapshotForAccount(accountKey: string | undefined): ContactsTabSnapshot {
    return this.snapshot.accountKey === accountKey ? this.snapshot : {
      ...(accountKey === undefined ? {} : { accountKey }), generation: this.snapshot.generation + 1,
      refreshRevision: 0, selection: { kind: 'none' }, contactProfiles: {}, expandedSections: defaultExpandedSections(),
    }
  }
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  /** Registers a network cancellation hook that must run before a new tab intent is published. */
  bindAborter(aborter: () => void): () => void {
    this.aborters.add(aborter)
    return () => { this.aborters.delete(aborter) }
  }
  getDirectoryCache(accountKey: string | undefined): ContactsDirectoryCache | undefined {
    const cached = this.directoryCache
    if (accountKey === undefined || this.snapshot.accountKey !== accountKey || cached?.state.accountKey !== accountKey) return undefined
    return {
      state: cached.state,
      fresh: cached.refreshedAtMillis > 0 && this.now() - cached.refreshedAtMillis <= this.directoryCacheMaxAgeMs,
    }
  }
  invalidateDirectoryCache(): void { this.directoryCache = undefined }
  cacheDirectoryState(state: ContactDirectoryState, refreshed: boolean, acknowledgedProfiles: ContactProfileUpdates = {}): void {
    if (this.snapshot.accountKey === undefined || state.accountKey !== this.snapshot.accountKey) return
    const contactProfiles = { ...this.snapshot.contactProfiles }
    let cleared = false
    for (const [ref, profile] of Object.entries(acknowledgedProfiles)) {
      // A response may retire only saves that already existed when its request started.
      if (contactProfiles[ref] === profile) { delete contactProfiles[ref]; cleared = true }
    }
    const previousRefresh = this.directoryCache?.state.accountKey === state.accountKey
      ? this.directoryCache.refreshedAtMillis
      : 0
    this.directoryCache = {
      state: applyContactProfileUpdates(state, contactProfiles),
      refreshedAtMillis: refreshed ? this.now() : previousRefresh,
    }
    if (cleared) this.publish({ ...this.snapshot, contactProfiles })
  }
  updateContactProfile(accountKey: string, profile: ArkmeDirectoryContactProfile): void {
    if (this.snapshot.accountKey !== accountKey) return
    const contactProfiles = { ...this.snapshot.contactProfiles, [profile.contactRef]: profile }
    if (this.directoryCache?.state.accountKey === accountKey) {
      this.directoryCache = { ...this.directoryCache, state: applyContactProfileUpdates(this.directoryCache.state, contactProfiles) }
    }
    this.publish({ ...this.snapshot, contactProfiles })
  }
  activateAccount(accountKey: string | undefined): void {
    if (this.snapshot.accountKey !== accountKey) {
      this.abortPending()
      this.directoryCache = undefined
      this.publish({
        ...(accountKey === undefined ? {} : { accountKey }), generation: this.snapshot.generation + 1,
        refreshRevision: 0, selection: { kind: 'none' }, contactProfiles: {}, expandedSections: defaultExpandedSections(),
      })
    }
  }
  select(selection: ArkmeDirectorySelection): void {
    if (this.snapshot.accountKey !== undefined) {
      this.abortPending()
      if (sameSelection(this.snapshot.selection, selection)) return
      this.publish({ ...this.snapshot, generation: this.snapshot.generation + 1, selection })
    }
  }
  clear(): void {
    this.abortPending()
    const cached = this.directoryCache
    if (cached !== undefined && cached.state.accountKey === this.snapshot.accountKey
      && cached.state.selection.kind !== 'none') {
      this.directoryCache = {
        ...cached,
        state: { ...cached.state, selection: { kind: 'none' } },
      }
    }
    if (this.snapshot.selection.kind === 'none') return
    this.publish({ ...this.snapshot, generation: this.snapshot.generation + 1, selection: { kind: 'none' } })
  }
  refresh(): void {
    this.abortPending()
    this.publish({ ...this.snapshot, generation: this.snapshot.generation + 1, refreshRevision: this.snapshot.refreshRevision + 1 })
  }
  setSectionExpanded(section: ArkmeDirectorySectionKind, expanded: boolean): void {
    if (this.snapshot.accountKey === undefined || this.snapshot.expandedSections[section] === expanded) return
    const cached = this.directoryCache
    if (cached?.state.accountKey === this.snapshot.accountKey) {
      const current = cached.state.sections[section]
      this.directoryCache = {
        ...cached,
        state: {
          ...cached.state,
          sections: {
            ...cached.state.sections,
            [section]: { ...current, expanded },
          },
        },
      }
    }
    this.publish({ ...this.snapshot, expandedSections: { ...this.snapshot.expandedSections, [section]: expanded } })
  }
  private publish(next: ContactsTabSnapshot): void { this.snapshot = next; for (const listener of this.listeners) listener() }
  private abortPending(): void { for (const abort of this.aborters) abort() }
}

export const arkmeContactsTab = new ContactsTabStore()
