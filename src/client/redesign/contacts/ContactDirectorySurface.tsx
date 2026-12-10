// PARITY_SPEC: docs/feature-parity/contacts-team-flatten.md
import { subscribeTeamMessageChanges, invalidateTeamMessages } from '../../team-messaging-events.js'
import { TeamDirectoryActions, TeamDirectoryQuickActions, type TeamDirectoryActionMode } from './TeamDirectoryActions.js'
import { teamText } from '../../team-messaging-i18n.js'
import { tr, useArkmeLocale } from '../../locale.js'
import {
  ARKME_PRESENCE_REFRESH_INTERVAL_MS,
  ARKME_PRESENCE_TTL_MS,
  isArkmePresenceDotVisible,
  isArkmePresenceEntryFresh,
} from '../../../presence.js'
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode, type Ref } from 'react'
import type { ArkmeBotSummary, ArkmeDirectoryItem, ArkmeDirectoryPage, ArkmeDirectorySectionKind } from '../../../types.js'
import { callArkme } from '../../api.js'
import { retryArkmeRead } from '../../read-retry.js'
import { AlphabeticalContactList, DirectoryItemRow } from './AlphabeticalContactList.js'
import { CollapsibleDirectorySection } from './CollapsibleDirectorySection.js'
import { ContactDirectoryToolbar } from './ContactDirectoryToolbar.js'
import { normalizeDirectorySearch, projectDirectorySearch } from './contact-directory-search.js'
import { manualSpeakerDirectoryPage } from './manual-speaker-directory.js'
import {
  CONTACT_DIRECTORY_SECTION_ORDER,
  applyContactProfileUpdates,
  type ContactProfileUpdates,
  contactDirectoryReducer,
  createContactDirectoryState,
  sectionNeedsInitialLoad,
  type ArkmeDirectorySelection,
  type ContactDirectoryAction,
  type ContactDirectoryLoadMode,
  type ContactDirectoryState,
} from './contact-directory-state.js'

export { DirectoryItemRow } from './AlphabeticalContactList.js'

const SECTION_LABELS: Record<ArkmeDirectorySectionKind, { label: string; empty: string }> = {
  groups: { label: '群聊', empty: '暂无群聊' },
  bots: { label: 'Bot', empty: '暂无 Bot' },
  'unmarked-speakers': { label: '未标记说话人', empty: '暂无未标记说话人' },
  'manual-speakers': { get label() { return tr('手动说话人') }, get empty() { return tr('暂无手动说话人，可在录音标记时创建') } },
  teams: { label: '团队', empty: '暂无团队' },
  contacts: { get label() { return tr("联系人") }, empty: '暂无联系人' },
}

export interface ContactDirectoryLoadOptions {
  limit: number
  cursor?: string
  countOnly?: true
  refresh?: true
}

export type ContactDirectoryPageLoader = (
  section: ArkmeDirectorySectionKind,
  options: ContactDirectoryLoadOptions,
  signal: AbortSignal,
) => Promise<ArkmeDirectoryPage>

export const TEAM_INLINE_PREVIEW_LIMIT = 5

export interface ContactDirectorySurfaceProps {
  active?: boolean
  accountKey: string
  toolbarActions?: ReactNode
  contactProfiles?: ContactProfileUpdates
  initialState?: ContactDirectoryState
  cacheFresh?: boolean
  selection?: ArkmeDirectorySelection
  contactsAddedRevision?: number
  expandedSections?: Readonly<Record<ArkmeDirectorySectionKind, boolean>>
  onSelectionChange(selection: ArkmeDirectorySelection): void
  onExpandedChange?(section: ArkmeDirectorySectionKind, expanded: boolean): void
  onTeamsChanged?(): void
  onOpenGroup(sourceRef: string): void
  onOpenBot(bot: ArkmeBotSummary): void
  onStateChange?(state: ContactDirectoryState, refreshed: boolean, acknowledgedProfiles?: ContactProfileUpdates): void
  loadPage?: ContactDirectoryPageLoader
}

function sectionItems<K extends ArkmeDirectoryItem['kind']>(
  items: readonly ArkmeDirectoryItem[],
  kind: K,
): Array<Extract<ArkmeDirectoryItem, { kind: K }>> {
  return items.filter((item): item is Extract<ArkmeDirectoryItem, { kind: K }> => item.kind === kind)
}

function itemIsSelected(item: ArkmeDirectoryItem, selection: ArkmeDirectorySelection): boolean {
  return (item.kind === 'group' && selection.kind === 'group' && item.sourceRef === selection.sourceRef)
    || (item.kind === 'bot' && selection.kind === 'bot' && item.bot.botRef === selection.bot.botRef)
    || (item.kind === 'contact' && selection.kind === 'contact' && item.contactRef === selection.contactRef)
    || (item.kind === 'team' && selection.kind === 'team' && item.teamRef === selection.teamRef)
    || (item.kind === 'manual-speaker' && selection.kind === 'manual-speaker' && item.speakerKey === selection.speakerKey)
    || (item.kind === 'unmarked-speaker'
      && selection.kind === 'unmarked-speaker'
      && item.candidateRef === selection.candidateRef)
}

export function ContactDirectoryContent({
  state,
  active = true,
  directoryRef,
  countLabels = {},
  searchStatus,
  searching = false,
  teamActions,
  onTeamQuickAction,
  teamsExpandedAll = false,
  teamsCollapsedForRef,
  onToggleTeamsExpandedAll,
  onToggle,
  onRetry,
  onLoadMore,
  onSelect,
  onOpenGroup,
  onOpenBot,
}: {
  state: ContactDirectoryState
  active?: boolean
  directoryRef?: Ref<HTMLElement>
  countLabels?: Partial<Record<ArkmeDirectorySectionKind, string>>
  searchStatus?: string | undefined
  searching?: boolean
  teamActions?: ReactNode
  onTeamQuickAction?(mode: 'create' | 'join'): void
  teamsExpandedAll?: boolean
  teamsCollapsedForRef?: string | undefined
  onToggleTeamsExpandedAll?(currentlyTruncated: boolean): void
  onToggle(section: ArkmeDirectorySectionKind): void
  onRetry(section: ArkmeDirectorySectionKind): void
  onLoadMore(section: ArkmeDirectorySectionKind): void
  onSelect(selection: ArkmeDirectorySelection): void
  onOpenGroup(sourceRef: string): void
  onOpenBot(bot: ArkmeBotSummary): void
}) {
  return <nav ref={directoryRef} className="arkme-contact-directory" aria-label={tr("联系人目录")}>
    {CONTACT_DIRECTORY_SECTION_ORDER.map(sectionKind => {
      const section = state.sections[sectionKind]
      const labels = SECTION_LABELS[sectionKind]
      const isTeams = sectionKind === 'teams'
      const selectedTeamRef = state.selection.kind === 'team' ? state.selection.teamRef : undefined
      const hasSelectedTeamBeyondPreview = isTeams && selectedTeamRef !== undefined
        && teamsCollapsedForRef !== selectedTeamRef
        && section.items.findIndex(item => item.kind === 'team' && item.teamRef === selectedTeamRef) >= TEAM_INLINE_PREVIEW_LIMIT
      const showAllTeams = !isTeams || searching || teamsExpandedAll || hasSelectedTeamBeyondPreview
      const hasOverflowTeams = isTeams && !searching && (section.items.length > TEAM_INLINE_PREVIEW_LIMIT || (section.items.length >= TEAM_INLINE_PREVIEW_LIMIT && section.hasMore))
      const teamsTruncated = isTeams && !showAllTeams && hasOverflowTeams
      const visibleItems = teamsTruncated ? section.items.slice(0, TEAM_INLINE_PREVIEW_LIMIT) : section.items
      const teamTotal = Math.max(section.total, section.items.length)
      return <CollapsibleDirectorySection
        key={sectionKind}
        active={active}
        {...(isTeams && teamActions ? { actions: teamActions } : {})}
        {...(isTeams && !searching && onTeamQuickAction ? { emptyContent: <TeamDirectoryQuickActions variant="empty" onAction={onTeamQuickAction} /> } : {})}
        {...(teamsTruncated ? { suppressLoadMoreSentinel: true } : {})}
        section={section}
        label={labels.label}
        emptyLabel={searching ? '未找到匹配的项目' : labels.empty}
        {...(countLabels[sectionKind] === undefined ? {} : { countLabel: countLabels[sectionKind] })}
        onToggle={() => { onToggle(sectionKind) }}
        onRetry={() => { onRetry(sectionKind) }}
        onLoadMore={() => { onLoadMore(sectionKind) }}
      >
        {sectionKind === 'contacts'
          ? <AlphabeticalContactList
              items={sectionItems(section.items, 'contact')}
              selection={state.selection}
              onSelect={onSelect}
              onOpenGroup={onOpenGroup}
              onOpenBot={onOpenBot}
            />
          : <>
              <div className="arkme-contact-directory-list" role="list">
                {visibleItems.map(item => <DirectoryItemRow
                  key={item.kind === 'group' ? item.sourceRef
                    : item.kind === 'bot' ? item.bot.botRef
                      : item.kind === 'unmarked-speaker' ? item.candidateRef
                        : item.kind === 'manual-speaker' ? item.speakerKey
                        : item.kind === 'team' ? item.teamRef : item.contactRef}
                  item={item}
                  selected={itemIsSelected(item, state.selection)}
                  onSelect={onSelect}
                  onOpenGroup={onOpenGroup}
                  onOpenBot={onOpenBot}
                />)}
              </div>
              {isTeams && !searching && hasOverflowTeams && onToggleTeamsExpandedAll && <button
                type="button"
                className="arkme-contact-directory-more arkme-team-overflow-toggle"
                data-team-overflow-toggle={teamsTruncated ? 'expand' : 'collapse'}
                onClick={() => { onToggleTeamsExpandedAll(teamsTruncated) }}
              >{teamsTruncated ? teamText('展开全部 {v0} 个团队', { v0: teamTotal }) : teamText('收起部分团队')}</button>}
              {isTeams && !searching && onTeamQuickAction && <TeamDirectoryQuickActions variant="inline" onAction={onTeamQuickAction} />}
            </>}
      </CollapsibleDirectorySection>
    })}
    {searchStatus !== undefined && <div className="arkme-contact-directory-empty" role="status">{searchStatus}</div>}
  </nav>
}

export const defaultLoadPage: ContactDirectoryPageLoader = async (section, options, signal) => section === 'manual-speakers'
  ? manualSpeakerDirectoryPage(await callArkme('people.list', { source: 'speakers' }, signal))
  : await callArkme<ArkmeDirectoryPage>(
  section === 'teams' ? 'team.app.directory' : 'directory.list',
  {
    section,
    limit: options.limit,
    ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    ...(options.countOnly === true ? { countOnly: true } : {}),
    ...(options.refresh === true ? { refresh: true } : {}),
  },
  signal,
)

function errorMessage(error: unknown, section: ArkmeDirectorySectionKind): string {
  const code = (error as { body?: { code?: string } } | undefined)?.body?.code ?? ''
  if (['login-required', 'login-expired', 'auth-http-401', 'auth-http-403'].includes(code) && error instanceof Error) return error.message
  return tr("{v0}暂时无法加载", { v0: SECTION_LABELS[section].label })
}

export function directoryStateForAccount(
  state: ContactDirectoryState,
  accountKey: string,
): ContactDirectoryState {
  return state.accountKey === accountKey ? state : createContactDirectoryState(accountKey)
}

function maxContactPresenceObservedAt(state: ContactDirectoryState | undefined): number {
  if (state === undefined) return 0
  let latest = 0
  for (const item of state.sections.contacts.items) {
    if (item.kind === 'contact' && item.presenceObservedAtMillis !== undefined && item.presenceObservedAtMillis > latest) {
      latest = item.presenceObservedAtMillis
    }
  }
  return latest
}

function earliestActiveContactPresenceObservedAt(state: ContactDirectoryState, nowMillis: number): number | undefined {
  let earliest: number | undefined
  for (const item of state.sections.contacts.items) {
    if (
      item.kind === 'contact'
      && item.presenceObservedAtMillis !== undefined
      && isArkmePresenceDotVisible(item.counterpartPresence)
      && isArkmePresenceEntryFresh(item.presenceObservedAtMillis, nowMillis)
    ) {
      if (earliest === undefined || item.presenceObservedAtMillis < earliest) {
        earliest = item.presenceObservedAtMillis
      }
    }
  }
  return earliest
}

export function ContactDirectorySurface({
  active = true,
  accountKey,
  initialState,
  toolbarActions,
  contactProfiles,
  cacheFresh,
  selection,
  contactsAddedRevision = 0,
  expandedSections,
  onSelectionChange,
  onExpandedChange,
  onTeamsChanged,
  onOpenGroup,
  onOpenBot,
  onStateChange,
  loadPage = defaultLoadPage,
}: ContactDirectorySurfaceProps) {
  useArkmeLocale()
  const [state, dispatch] = useReducer(
    contactDirectoryReducer,
    { accountKey, initialState },
    value => {
      if (value.initialState?.accountKey !== value.accountKey) return createContactDirectoryState(value.accountKey)
      const sections = { ...createContactDirectoryState(value.accountKey).sections, ...value.initialState.sections }
      // Requests from the previous mount were aborted; a cached loading flag cannot resume them.
      for (const kind of CONTACT_DIRECTORY_SECTION_ORDER) {
        const section = sections[kind]
        if (section.status === 'loading') sections[kind] = { ...section, status: 'idle', loadingMode: undefined }
      }
      return { ...value.initialState, sections }
    },
  )
  const [search, setSearch] = useState({ accountKey, value: '', expanded: {} as Partial<Record<ArkmeDirectorySectionKind, boolean>> })
  const [presenceExpiryTick, setPresenceExpiryTick] = useState(0)
  const [teamActionState, setTeamActionState] = useState<{ accountKey: string; mode: TeamDirectoryActionMode | undefined }>({ accountKey, mode: undefined })
  const [teamsOverflowState, setTeamsOverflowState] = useState<{ accountKey: string; expanded: boolean; collapsedForTeamRef?: string }>({ accountKey, expanded: false })
  const teamActionMode = teamActionState.accountKey === accountKey ? teamActionState.mode : undefined
  const teamsExpandedAll = teamsOverflowState.accountKey === accountKey ? teamsOverflowState.expanded : false
  const teamsCollapsedForRef = teamsOverflowState.accountKey === accountKey ? teamsOverflowState.collapsedForTeamRef : undefined
  const searchValue = search.accountKey === accountKey ? search.value : ''
  const query = normalizeDirectorySearch(searchValue)
  const directoryRef = useRef<HTMLElement>(null)
  const pendingTeamsRefreshRef = useRef(false)
  const pageCursorsRef = useRef<Partial<Record<ArkmeDirectorySectionKind, Set<string>>>>({})
  const staleRestartsRef = useRef<Partial<Record<ArkmeDirectorySectionKind, number>>>({})
  const stateRef = useRef(state)
  const controllersRef = useRef<Partial<Record<ArkmeDirectorySectionKind, AbortController>>>({})
  const generationsRef = useRef<Partial<Record<ArkmeDirectorySectionKind, number>>>({})
  const contactsAddedRevisionRef = useRef(contactsAddedRevision)
  const contactsLoadedAtRef = useRef(
    initialState?.accountKey === accountKey ? maxContactPresenceObservedAt(initialState) : 0,
  )
  const wasActiveRef = useRef(active)
  const preserveContactsSelectionRef = useRef(false)
  const contactProfilesRef = useRef(contactProfiles)
  contactProfilesRef.current = contactProfiles
  const loadPageRef = useRef(loadPage)
  const onSelectionChangeRef = useRef(onSelectionChange)
  const onStateChangeRef = useRef(onStateChange)
  const refreshCachedOnMountRef = useRef(initialState?.accountKey === accountKey && !cacheFresh)
  loadPageRef.current = loadPage
  onSelectionChangeRef.current = onSelectionChange
  onStateChangeRef.current = onStateChange

  const commit = useCallback((action: ContactDirectoryAction, acknowledgedProfiles?: ContactProfileUpdates): ContactDirectoryState => {
    const next = contactDirectoryReducer(stateRef.current, action)
    stateRef.current = next
    dispatch(action)
    const refreshed = action.type === 'load-success' && action.mode !== 'count'
      && CONTACT_DIRECTORY_SECTION_ORDER.every(kind => {
        const section = next.sections[kind]
        return (section.status === 'ready' || section.status === 'empty') && section.warning === undefined
      })
    onStateChangeRef.current?.(next, refreshed, acknowledgedProfiles)
    return next
  }, [])

  useEffect(() => {
    if (stateRef.current.accountKey === accountKey) return
    for (const controller of Object.values(controllersRef.current)) controller?.abort()
    controllersRef.current = {}
    generationsRef.current = {}
    pageCursorsRef.current = {}
    staleRestartsRef.current = {}
    contactsLoadedAtRef.current = 0
    preserveContactsSelectionRef.current = false
    pendingTeamsRefreshRef.current = false
    setSearch({ accountKey, value: '', expanded: {} })
    setTeamActionState({ accountKey, mode: undefined })
    setTeamsOverflowState({ accountKey, expanded: false })
    const hadSelection = stateRef.current.selection.kind !== 'none'
    commit({ type: 'reset-account', accountKey })
    if (hadSelection) onSelectionChangeRef.current({ kind: 'none' })
  }, [accountKey, commit])

  useEffect(() => () => {
    for (const controller of Object.values(controllersRef.current)) controller?.abort()
  }, [])

  const load = useCallback((
    section: ArkmeDirectorySectionKind,
    mode: ContactDirectoryLoadMode,
    force = false,
    silent = false,
  ) => {
    const snapshot = stateRef.current.sections[section]
    const profilesAtStart = contactProfilesRef.current
    if (!active || snapshot.accountKey !== accountKey || (!force && snapshot.status === 'loading')) return
    if (mode === 'append' && (!snapshot.hasMore || snapshot.nextCursor === undefined)) return
    controllersRef.current[section]?.abort()
    const controller = new AbortController()
    controllersRef.current[section] = controller
    if (force) delete staleRestartsRef.current[section]
    if (mode === 'replace') pageCursorsRef.current[section] = new Set()
    const cursors = pageCursorsRef.current[section] ??= new Set<string>()
    if (mode === 'append' && snapshot.nextCursor !== undefined) cursors.add(snapshot.nextCursor)
    const generation = Math.max(snapshot.generation, generationsRef.current[section] ?? 0) + 1
    generationsRef.current[section] = generation
    commit({ type: 'load-start', section, accountKey, generation, mode, ...(silent ? { silent: true } : {}) })
    const options: ContactDirectoryLoadOptions = {
      limit: mode === 'count' ? 0 : 50,
      ...(mode === 'count' ? { countOnly: true } : {}),
      ...(force && mode === 'replace' ? { refresh: true } : {}),
      ...(mode === 'append' && snapshot.nextCursor !== undefined ? { cursor: snapshot.nextCursor } : {}),
    }
    void retryArkmeRead(() => loadPageRef.current(section, options, controller.signal), { signal: controller.signal, retryDelays: [250, 750] }).then(page => {
      if (controller.signal.aborted) return
      if (mode === 'append' && page.cursorStale === true) {
        if ((staleRestartsRef.current[section] ?? 0) >= 1) throw new Error('目录持续更新，请稍后重试')
        staleRestartsRef.current[section] = 1
      } else if (mode === 'append' && !page.hasMore) {
        delete staleRestartsRef.current[section]
      }
      if (mode !== 'count' && page.cursorStale !== true && page.hasMore && (page.nextCursor === undefined
        || page.nextCursor === '' || cursors.has(page.nextCursor))) {
        throw new Error('目录分页未能继续，请重试')
      }
      const action = {
        type: 'load-success', section, accountKey, generation, mode, page,
        preserveSelection: section === 'contacts' && preserveContactsSelectionRef.current,
      } as const
      const before = stateRef.current
      const acknowledgedProfiles = section === 'contacts' && page.section === section
        && mode !== 'count' && page.cursorStale !== true && profilesAtStart !== undefined
        ? Object.fromEntries(page.items.flatMap(item => {
          const profile = item.kind === 'contact' ? profilesAtStart[item.contactRef] : undefined
          return profile === undefined ? [] : [[profile.contactRef, profile] as const]
        }))
        : undefined
      const next = commit(action, acknowledgedProfiles)
      if (section === 'contacts' && mode === 'replace' && page.section === 'contacts' && page.cursorStale !== true) {
        const observed = maxContactPresenceObservedAt(next)
        contactsLoadedAtRef.current = observed > 0 ? observed : Date.now()
      }
      if (section === 'contacts' && mode !== 'count' && page.cursorStale !== true && !page.hasMore) preserveContactsSelectionRef.current = false
      if (before.selection.kind !== 'none' && next.selection.kind === 'none') {
        onSelectionChangeRef.current({ kind: 'none' })
      } else if (next.selection.kind === 'manual-speaker' && next.selection !== before.selection) {
        onSelectionChangeRef.current(next.selection)
      }
    }).catch(error => {
      if (controller.signal.aborted) return
      if (mode === 'count' || silent) return
      commit({ type: 'load-error', section, accountKey, generation, message: errorMessage(error, section) })
    })
  }, [active, accountKey, commit])

  useEffect(() => subscribeTeamMessageChanges((account, receiptOnly) => {
    if (account !== accountKey || receiptOnly) return
    if (active) {
      pendingTeamsRefreshRef.current = false
      load('teams', 'replace', true)
    } else {
      pendingTeamsRefreshRef.current = true
    }
  }), [accountKey, active, load])

  useEffect(() => {
    if (refreshCachedOnMountRef.current) return
    for (const kind of CONTACT_DIRECTORY_SECTION_ORDER) {
      const section = state.sections[kind]
      const selected = state.selection
      const resolvingSelection = (kind === 'groups' && selected.kind === 'group'
        && !section.items.some(item => item.kind === 'group' && item.sourceRef === selected.sourceRef))
        || (kind === 'bots' && selected.kind === 'bot'
        && !section.items.some(item => item.kind === 'bot' && item.bot.botRef === selected.bot.botRef))
        || (kind === 'contacts' && selected.kind === 'contact'
        && !section.items.some(item => item.kind === 'contact' && item.contactRef === selected.contactRef))
        || (kind === 'teams' && selected.kind === 'team'
          && !section.items.some(item => item.kind === 'team' && item.teamRef === selected.teamRef))
      if ((query === '' && !resolvingSelection) || section.accountKey !== accountKey
        || (section.status !== 'ready' && section.status !== 'empty')
        || !section.hasMore || section.nextCursor === undefined) continue
      load(kind, 'append')
    }
  }, [accountKey, state, query, load])

  useEffect(() => {
    if (!active) return
    // Transport retries belong to Host. A new foreground/network event is a new
    // read intent, not an unbounded UI retry loop after Host exhausted its budget.
    const refreshContactsIfStale = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const contacts = stateRef.current.sections.contacts
      if (
        contacts.expanded
        && contacts.status === 'ready'
        && contacts.warning === undefined
        && (contactsLoadedAtRef.current === 0 || Date.now() - contactsLoadedAtRef.current >= ARKME_PRESENCE_REFRESH_INTERVAL_MS)
      ) {
        load('contacts', 'replace', true, true)
      }
    }
    const recover = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      let reloadedContacts = false
      for (const section of CONTACT_DIRECTORY_SECTION_ORDER) {
        const current = stateRef.current.sections[section]
        if (current.status === 'error' || (current.status === 'ready' && current.warning !== undefined)) {
          load(section, 'replace', true)
          if (section === 'contacts') reloadedContacts = true
        }
      }
      if (!reloadedContacts) refreshContactsIfStale()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', recover)
      window.addEventListener('focus', recover)
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', recover)
    const periodicTimer = setInterval(() => {
      if (query !== '') return
      refreshContactsIfStale()
    }, ARKME_PRESENCE_REFRESH_INTERVAL_MS)
    return () => {
      clearInterval(periodicTimer)
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', recover)
        window.removeEventListener('focus', recover)
      }
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', recover)
    }
  }, [active, load, query])

  useEffect(() => {
    if (!active || !state.sections.contacts.expanded) return
    const nowMillis = Date.now()
    const earliest = earliestActiveContactPresenceObservedAt(state, nowMillis)
    if (earliest === undefined) return
    const delayMs = Math.max(200, earliest + ARKME_PRESENCE_TTL_MS - nowMillis + 250)
    const timer = setTimeout(() => { setPresenceExpiryTick(value => value + 1) }, delayMs)
    return () => { clearTimeout(timer) }
  }, [active, state, presenceExpiryTick])

  useEffect(() => {
    const resumingDirectory = active && !wasActiveRef.current
    const resumingStaleDirectory = resumingDirectory && cacheFresh === false
    wasActiveRef.current = active
    if (!active) return
    const contactsAdded = contactsAddedRevisionRef.current !== contactsAddedRevision
    const pendingTeamsRefresh = pendingTeamsRefreshRef.current
    if (!contactsAdded && !resumingStaleDirectory) {
      // A recording mark may create an identity while Contacts stays mounted but hidden.
      if (resumingDirectory) load('manual-speakers', 'replace', true)
      if (pendingTeamsRefresh) {
        pendingTeamsRefreshRef.current = false
        load('teams', 'replace', true)
      }
      return
    }
    pendingTeamsRefreshRef.current = false
    contactsAddedRevisionRef.current = contactsAddedRevision
    // Adding a contact does not remove the current detail, even when it lives on a later page.
    if (contactsAdded) preserveContactsSelectionRef.current = true
    const sections: readonly ArkmeDirectorySectionKind[] = resumingStaleDirectory
      ? CONTACT_DIRECTORY_SECTION_ORDER
      : pendingTeamsRefresh ? ['contacts', 'teams'] : ['contacts']
    for (const section of sections) load(section, 'replace', true)
  }, [active, cacheFresh, load, contactsAddedRevision])

  const controlledSelectionKey = selection?.kind === 'group' ? `group:${selection.sourceRef}`
    : selection?.kind === 'bot' ? `bot:${selection.bot.botRef}`
    : selection?.kind === 'manual-speaker' ? `manual-speaker:${selection.speakerKey}:${selection.speakerRef}:${selection.displayName}`
    : selection?.kind === 'contact'
    ? `contact:${selection.contactRef}`
    : selection?.kind === 'team'
      ? `team:${selection.teamRef}`
      : selection?.kind === 'unmarked-speaker'
        ? `unmarked-speaker:${selection.candidateRef}`
        : selection?.kind ?? 'uncontrolled'
  useEffect(() => {
    if (selection === undefined) return
    const current = stateRef.current.selection
    const matches = current.kind === selection.kind
      && (current.kind === 'none'
        || (current.kind === 'group' && selection.kind === 'group' && current.sourceRef === selection.sourceRef)
        || (current.kind === 'bot' && selection.kind === 'bot' && current.bot.botRef === selection.bot.botRef)
        || (current.kind === 'contact' && selection.kind === 'contact' && current.contactRef === selection.contactRef)
        || (current.kind === 'manual-speaker' && selection.kind === 'manual-speaker'
          && current.speakerKey === selection.speakerKey && current.speakerRef === selection.speakerRef && current.displayName === selection.displayName)
        || (current.kind === 'team' && selection.kind === 'team' && current.teamRef === selection.teamRef)
        || (current.kind === 'unmarked-speaker' && selection.kind === 'unmarked-speaker'
          && current.candidateRef === selection.candidateRef))
    if (!matches) commit({ type: 'select', selection })
  }, [commit, controlledSelectionKey, selection])

  const expandedSectionsKey = expandedSections === undefined
    ? undefined
    : CONTACT_DIRECTORY_SECTION_ORDER.map(section => `${section}:${expandedSections[section]}`).join('|')
  useEffect(() => {
    if (expandedSections === undefined) return
    for (const section of CONTACT_DIRECTORY_SECTION_ORDER) {
      if (stateRef.current.sections[section].expanded !== expandedSections[section]) {
        commit({ type: 'set-expanded', section, expanded: expandedSections[section] })
      }
    }
  }, [commit, expandedSections, expandedSectionsKey])

  useEffect(() => {
    for (const section of CONTACT_DIRECTORY_SECTION_ORDER) {
      if (sectionNeedsInitialLoad(state.sections[section])) load(section, 'replace')
    }
  }, [load, state])

  useEffect(() => {
    if (!active || !refreshCachedOnMountRef.current) return
    refreshCachedOnMountRef.current = false
    for (const section of CONTACT_DIRECTORY_SECTION_ORDER) {
      const cached = stateRef.current.sections[section]
      if (cached.expanded || cached.status === 'ready' || cached.status === 'empty') load(section, 'replace', true)
    }
  }, [active, load])

  const handleToggle = (section: ArkmeDirectorySectionKind) => {
    if (query !== '') {
      setSearch(current => ({ ...current, expanded: { ...current.expanded, [section]: !projection.state.sections[section].expanded } }))
      return
    }
    const current = stateRef.current.sections[section]
    const expanded = !current.expanded
    commit({ type: 'set-expanded', section, expanded })
    onExpandedChange?.(section, expanded)
  }
  const ensureTeamsExpanded = () => {
    if (query !== '') {
      setSearch(current => ({ ...current, expanded: { ...current.expanded, teams: true } }))
      return
    }
    if (!stateRef.current.sections.teams.expanded) {
      commit({ type: 'set-expanded', section: 'teams', expanded: true })
      onExpandedChange?.('teams', true)
    }
  }
  const handleSelect = (selection: ArkmeDirectorySelection) => {
    commit({ type: 'select', selection })
    onSelectionChangeRef.current(selection)
  }
  const handleTeamSelect = (selection: ArkmeDirectorySelection) => {
    if (selection.kind === 'team') ensureTeamsExpanded()
    handleSelect(selection)
  }
  const handleTeamsChanged = () => {
    ensureTeamsExpanded()
    onTeamsChanged?.()
    invalidateTeamMessages(accountKey, false, { kind: 'team.directory.changed' })
  }

  const accountState = applyContactProfileUpdates(directoryStateForAccount(state, accountKey), contactProfiles)
  const visibleState = selection === undefined ? accountState : { ...accountState, selection }
  const visibleSelectedTeamRef = visibleState.selection.kind === 'team' ? visibleState.selection.teamRef : undefined
  useEffect(() => {
    setTeamsOverflowState(current => {
      if (current.accountKey !== accountKey || current.collapsedForTeamRef === undefined
        || current.collapsedForTeamRef === visibleSelectedTeamRef) return current
      return { accountKey, expanded: current.expanded }
    })
  }, [accountKey, visibleSelectedTeamRef])
  const projection = projectDirectorySearch(visibleState, query, search.accountKey === accountKey ? search.expanded : {})
  return <div className="arkme-contact-directory-surface">
    <ContactDirectoryToolbar value={searchValue} onChange={value => {
      setSearch({ accountKey, value, expanded: {} })
      if (directoryRef.current !== null) directoryRef.current.scrollTop = 0
    }}>{toolbarActions}</ContactDirectoryToolbar>
    <ContactDirectoryContent
      active={active}
      directoryRef={directoryRef}
      state={projection.state}
      countLabels={projection.countLabels}
      searchStatus={projection.status}
      searching={query !== ''}
      teamsExpandedAll={teamsExpandedAll}
      teamsCollapsedForRef={teamsCollapsedForRef}
      onToggleTeamsExpandedAll={currentlyTruncated => {
        if (currentlyTruncated) {
          setTeamsOverflowState({ accountKey, expanded: true })
          if (stateRef.current.sections.teams.hasMore) load('teams', 'append')
        } else {
          const currentSelectedTeamRef = visibleState.selection.kind === 'team' ? visibleState.selection.teamRef : undefined
          setTeamsOverflowState({
            accountKey,
            expanded: false,
            ...(currentSelectedTeamRef === undefined ? {} : { collapsedForTeamRef: currentSelectedTeamRef }),
          })
        }
      }}
      onTeamQuickAction={mode => { setTeamActionState({ accountKey, mode }) }}
      onToggle={handleToggle}
      onRetry={section => { delete staleRestartsRef.current[section]; load(section, 'replace', true) }}
      onLoadMore={section => { load(section, 'append') }}
      teamActions={<TeamDirectoryActions key={accountKey} accountKey={accountKey} mode={teamActionMode} onModeChange={mode => { setTeamActionState({ accountKey, mode }) }} onChanged={handleTeamsChanged} onSelect={handleTeamSelect} />}
      onSelect={handleSelect}
      onOpenGroup={onOpenGroup}
      onOpenBot={onOpenBot}
    />
  </div>
}
