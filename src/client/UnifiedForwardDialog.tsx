// PARITY_SPEC: docs/feature-parity/unified-forward-target-directory.md (跨端对齐必读：统一转发目标目录、个人 Bot 规则与防漂移红线)
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ArkmeSourceItem, ArkmeSourceList, ArkmeSourceSendResult } from '../types.js'
import type { TeamGroupIdentity } from '../team-group-contract.js'
import { arkmeSourceAllowsUserWrite } from '../topic-policy.js'
import { sanitizeSelfFeedErrorMessage } from '../self-feed-cursor.js'
import { ArkmeForwardTargetDialog } from './ArkmeForwardTargetDialog.js'
import { forwardTargetStyles as styles } from './forward-target-styles.js'
import { ArkmeDirectorySourceAvatar, ArkmeUserAvatar } from './ArkmeAvatar.js'
import { ArkmeTeamChannelAvatar } from './ArkmeTeamAvatar.js'
import { teamAvatarImages } from './team-avatar-image-runtime.js'
import { ArkmePinnedCorner } from './ArkmePinnedCorner.js'
import { ArkmeRichText } from './ArkmeRichText.js'
import { TeamGroupIdentityPicker, type TeamGroupIdentityContextState } from './TeamGroupControls.js'
import { requireDirectMessageSendAllowed } from './direct-message-admission.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { useUnifiedForwardDirectory } from './unified-forward-directory.js'
import {
  forwardTargetKey,
  forwardTargetName,
  forwardTargetSubtitle,
  forwardTeamChildren,
  searchForwardRows,
  type ForwardTarget,
  type ForwardTargetCapabilities,
  type ForwardTargetRow,
  type ResolvedForwardTarget,
} from './unified-forward-targets.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeSelfPrivacyAuthority } from './self-privacy-authority.js'
import { reconcileSelfPrivacyNetworkEpoch } from './self-privacy-coordinator.js'
import { arkmeUi } from './ui-controller.js'
import { openTeamMessages, refreshPublishedTeamMessages } from './team-messaging-events.js'
import { tr } from './locale.js'
import { useForwardTeamWorkspace } from './use-forward-team-workspace.js'
import { mergeTeamWorkspaceRows, teamWorkspaceTarget } from './team-workspace-rows.js'
import { openedTeamConversations } from './team-opened-conversations.js'
import { teamDirectoryPreferences, teamEntryHidden, teamEntryPinned } from './team-directory-preferences.js'

export interface UnifiedForwardAttempt {
  readonly commentText: string | undefined
  hasAttempt(key: string): boolean
  hasSent?(key: string): boolean
  send(target: ResolvedForwardTarget, comment: string, signal: AbortSignal, representation?: TeamGroupIdentity, speakAsPersonal?: boolean): Promise<ArkmeSourceSendResult>
}
type ForwardIdentityIntent = { mode: 'personal' } | { mode: 'team'; jotmoId: string; fallback: TeamGroupIdentity }

function isPersonalForwardSource(source: ArkmeSourceItem): boolean {
  return source.kind === 'send_to_self' || source.kind === 'default_category' || source.kind === 'topic'
}

async function resolveForwardBotSource(
  target: Extract<ForwardTarget, { kind: 'bot' }>,
  signal: AbortSignal,
): Promise<ArkmeSourceItem> {
  const chatKey = target.bot.chatSourceKey?.trim() ?? ''
  const displayName = target.bot.name.trim()
  const normalize = (source: ArkmeSourceItem): ArkmeSourceItem => ({
    ...source,
    ...(chatKey !== '' && !source.sourceKey?.trim() ? { sourceKey: chatKey } : {}),
    ...(displayName !== '' ? { displayName } : {}),
  })
  if (target.source !== undefined && target.source.sourceRef.trim() !== '') {
    return normalize(target.source)
  }
  const cached = arkmeChatDirectory.getSnapshot().sources.find(
    source => source.kind === 'private_chat' && chatKey !== '' && source.sourceKey?.trim() === chatKey,
  )
  if (cached !== undefined && cached.sourceRef.trim() !== '') {
    return normalize(cached)
  }
  const opened = await callArkme<ArkmeSourceItem>(
    'directory.bot.open-chat',
    {
      botRef: target.bot.botRef,
      restoreVisibility: false,
      ...(chatKey !== '' ? { expectedChatSourceKey: chatKey } : {}),
    },
    signal,
  )
  if (opened.kind !== 'private_chat' || opened.sourceRef.trim() === '') {
    throw new Error(tr('当前 Bot 私聊会话暂不可用，请刷新后重试'))
  }
  return normalize(opened)
}

function resolveForwardTargetIdentity(
  intent: ForwardIdentityIntent | undefined,
  ctxState: TeamGroupIdentityContextState | undefined,
  isDelegatedGroup: boolean,
  hasExistingAttempt: boolean,
): { identity: TeamGroupIdentity | undefined; speakAsPersonal: boolean } {
  const fixedIdentity = ctxState?.value?.fixedIdentity
  if (isDelegatedGroup && fixedIdentity) {
    return { identity: fixedIdentity, speakAsPersonal: false }
  }
  if (hasExistingAttempt) {
    return { identity: undefined, speakAsPersonal: false }
  }
  if (intent?.mode === 'team') {
    if (ctxState?.refreshing === true || ctxState?.value === undefined) {
      throw new Error(tr('团队发言身份核验中，请稍后重试'))
    }
    const matched = ctxState.value.teams.find(team => team.jotmoId === intent.jotmoId && team.representation !== undefined)
    if (!matched?.representation) {
      throw new Error(tr('所选团队身份已失效，请重新选择'))
    }
    return { identity: { team: matched, selection: matched.representation }, speakAsPersonal: false }
  }
  if (!isDelegatedGroup) {
    return { identity: undefined, speakAsPersonal: false }
  }
  if (ctxState?.refreshing === true || ctxState?.value === undefined || ctxState.value.canSpeakPersonal !== true) {
    throw new Error(tr('团队发言身份核验中，请稍后重试'))
  }
  return { identity: undefined, speakAsPersonal: true }
}

export function ForwardTargetAvatar({ target, size = 38 }: { target: ForwardTarget; size?: number }) {
  if (target.kind === 'bot') {
    return <ArkmeUserAvatar avatarRef={target.bot.avatarRef} size={size} label={forwardTargetName(target)} senderKind="bot" />
  }
  if (target.kind === 'source' && target.bot !== undefined) {
    return <ArkmeUserAvatar avatarRef={target.bot.avatarRef} size={size} label={target.bot.name.trim() || target.source.displayName || 'Bot'} senderKind="bot" />
  }
  return target.kind === 'source' ? <ArkmeDirectorySourceAvatar source={target.source} size={size}/>
    : target.conversation.side === 'team' && target.conversation.visitor
      ? <ArkmeUserAvatar avatarRef={target.conversation.visitor.imageRef} imageKey={target.conversation.visitor.imageKey} {...(target.conversation.visitor.avatarFallback ? { fallback: target.conversation.visitor.avatarFallback } : {})} imagePort={teamAvatarImages} size={size} label={target.conversation.visitor.nickname}/>
      : <ArkmeTeamChannelAvatar channel={target.conversation.channel} size={size}/>
}

/** Shared directory, navigation, selection and feedback for both source owners. */
export function openResolvedForwardTarget(
  target: ResolvedForwardTarget,
  openSource: (source: ArkmeSourceItem) => void = source => arkmeUi.selectSource(source),
): void {
  if (target.kind === 'team') {
    openTeamMessages({ kind: 'conversation', conversation: target.conversation })
    return
  }
  if (target.bot !== undefined) {
    arkmeUi.openBotConversation(target.bot)
    return
  }
  openSource(target.source)
}

export function UnifiedForwardDialog({ accountKey, attempt, previewTitle, previewSubtitle, previewContent, headerNotice, capabilities, maxCommentLength, submitLabel, busySubmitLabel, onTargetResult, onErrorNotice, onClose, onComplete, groupIdentity = false, fixed = false, preflightSelection = true }: {
  accountKey: string; attempt: UnifiedForwardAttempt; previewTitle: string; previewSubtitle: string;
  previewContent?: ReactNode; headerNotice?: ReactNode; capabilities?: ForwardTargetCapabilities;
  maxCommentLength?: number; submitLabel?: string; busySubmitLabel?: string;
  onTargetResult?: (target: ResolvedForwardTarget, result: ArkmeSourceSendResult) => void;
  onErrorNotice?: (message: string) => void;
  onClose(): void; onComplete(targets: readonly ResolvedForwardTarget[]): void; groupIdentity?: boolean; fixed?: boolean;
  /** Ordinary forwarding chooses locally and checks the phone guard at send. */
  preflightSelection?: boolean;
}) {
  const allowSelfAndTopics = capabilities?.allowSelfAndTopics !== false
  const directory = useUnifiedForwardDirectory(accountKey, capabilities)
  const [folder, setFolder] = useState<{ kind: 'self' } | { kind: 'team'; key: string }>(), [topics, setTopics] = useState<ArkmeSourceItem[]>([])
  const [topicLoading, setTopicLoading] = useState(false), [topicCursor, setTopicCursor] = useState<string>()
  const [selected, setSelected] = useState(new Map<string, ForwardTarget>()), [keyword, setKeyword] = useState(''), [comment, setComment] = useState(attempt.commentText ?? '')
  const [error, setError] = useState(''), [sending, setSending] = useState(false), [results, setResults] = useState(new Map<string, string>())
  const [identities, setIdentities] = useState<Record<string, ForwardIdentityIntent | undefined>>({})
  const [identityContexts, setIdentityContexts] = useState<Record<string, { sourceRef: string; state: TeamGroupIdentityContextState | undefined } | undefined>>({})
  const alive = useRef(false), busy = useRef(false), controller = useRef(new AbortController()), topicRequest = useRef<AbortController>()
  const sentDeliverablesRef = useRef(new Map<string, ResolvedForwardTarget>())
  const resolvedBotSourcesRef = useRef(new Map<string, ArkmeSourceItem>())
  const personalInvalidationRef = useRef(0)
  const isKeySent = (key: string) => attempt.hasSent?.(key) === true || sentDeliverablesRef.current.has(key)
  const clearUnsentPersonalSelection = () => {
    personalInvalidationRef.current += 1
    setSelected(previous => {
      let changed = false
      const next = new Map<string, ForwardTarget>()
      for (const [key, target] of previous) {
        if (target.kind === 'source' && isPersonalForwardSource(target.source) && !isKeySent(key)) {
          changed = true
          continue
        }
        next.set(key, target)
      }
      return changed ? next : previous
    })
  }
  const folderRef = useRef(folder)
  folderRef.current = folder
  const selfVerifiedPrivacyRevisionRef = useRef<number>()
  const current = () => { const auth = arkmeAuthStore.getSnapshot().auth; return alive.current && !controller.current.signal.aborted && auth?.status === 'authenticated' && `${auth.environment}:${auth.userId}` === accountKey }
  const loadTopicsRef = useRef<(cursor?: string, restartAttempt?: number, forceRefresh?: boolean) => Promise<void>>(async () => {})
  useEffect(() => {
    alive.current = true; if (controller.current.signal.aborted) controller.current = new AbortController()
    sentDeliverablesRef.current.clear()
    resolvedBotSourcesRef.current.clear()
    const stop = arkmeAuthStore.subscribe(() => { if (!current()) { controller.current.abort(); onClose() } })
    let lastPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
    const stopPrivacy = arkmeUi.subscribe(() => {
      const nextPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
      if (nextPrivacyRevision === lastPrivacyRevision) return
      lastPrivacyRevision = nextPrivacyRevision
      const selfTriggered = selfVerifiedPrivacyRevisionRef.current === nextPrivacyRevision
      if (selfTriggered) selfVerifiedPrivacyRevisionRef.current = undefined
      if (!current()) return
      if (!selfTriggered) personalInvalidationRef.current += 1
      setSelected(previous => {
        let changed = false
        const next = new Map<string, ForwardTarget>()
        for (const [key, target] of previous) {
          if (target.kind === 'source' && isPersonalForwardSource(target.source)) {
            if (!selfTriggered && !isKeySent(key)) {
              changed = true
              continue
            }
            if (target.source.latestPreview !== undefined) {
              const stripped: ArkmeSourceItem = { ...target.source }
              delete stripped.latestPreview
              next.set(key, { ...target, source: stripped })
              changed = true
              continue
            }
          }
          next.set(key, target)
        }
        return changed ? next : previous
      })
      if (selfTriggered) return
      topicRequest.current?.abort()
      setTopics([])
      setTopicCursor(undefined)
      setTopicLoading(false)
      if (folderRef.current?.kind === 'self') {
        void loadTopicsRef.current(undefined, 0, true)
      }
    })
    void directory.refresh().catch(() => { if (current()) setError(tr('目标列表刷新失败，请重试')) })
    return () => { alive.current = false; controller.current.abort(); topicRequest.current?.abort(); stop(); stopPrivacy() }
  }, [accountKey, attempt])
  const loadTopics = async (cursor?: string, restartAttempt = 0, forceRefresh = false) => {
    topicRequest.current?.abort(); const request = new AbortController(); topicRequest.current = request
    const readPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
    const readPrivacyToken = arkmeSelfPrivacyAuthority.currentToken()
    setTopicLoading(true); setError('')
    try {
      const page = await callArkme<ArkmeSourceList>('sources.list', {
        directory: 'send_to_self',
        limit: 50,
        ...(cursor ? { cursor } : {}),
        ...(restartAttempt > 0 || forceRefresh ? { refresh: true } : {}),
      }, request.signal)
      if (!current() || request.signal.aborted) return
      if (arkmeUi.getSelfPrivacyRevision() !== readPrivacyRevision) {
        clearUnsentPersonalSelection()
        setTopics([])
        setTopicCursor(undefined)
        if (restartAttempt < 2) {
          void loadTopics(undefined, restartAttempt + 1, true)
        }
        return
      }
      if (page.selfPrivacyEpoch !== undefined) {
        const isFirstPage = cursor === undefined
        const nextExpectedRevision = arkmeUi.getSelfPrivacyRevision() + 1
        if (isFirstPage) {
          selfVerifiedPrivacyRevisionRef.current = nextExpectedRevision
        }
        const verification = reconcileSelfPrivacyNetworkEpoch(accountKey, page.selfPrivacyEpoch, {
          expectedToken: readPrivacyToken,
          providerInstanceId: page.providerInstanceId,
        })
        if (selfVerifiedPrivacyRevisionRef.current === nextExpectedRevision) {
          selfVerifiedPrivacyRevisionRef.current = undefined
        }
        if (!verification.accepted || (verification.epochChanged && !isFirstPage)) {
          clearUnsentPersonalSelection()
          setTopics([])
          setTopicCursor(undefined)
          if (restartAttempt < 2) {
            void loadTopics(undefined, restartAttempt + 1, true)
            return
          }
          setError(tr('内容正在同步，请稍后重试'))
          return
        }
        if (verification.epochChanged) {
          clearUnsentPersonalSelection()
          setTopics([])
          setTopicCursor(undefined)
        }
      } else if (arkmeSelfPrivacyAuthority.hasEstablishedEpoch(accountKey)
        || arkmeSelfPrivacyAuthority.isUnverified(accountKey)) {
        clearUnsentPersonalSelection()
        setTopics([])
        setTopicCursor(undefined)
        if (restartAttempt < 2) {
          void loadTopics(undefined, restartAttempt + 1, true)
          return
        }
        setError(tr('内容正在同步，请稍后重试'))
        return
      }
      if (page.hasMore && (!page.nextCursor || page.nextCursor === cursor)) throw new Error(tr('目标列表分页暂不可用，请刷新后重试'))
      const pageItems = cursor === undefined ? page.items : page.items.filter(item => item.kind === 'topic')
      setTopics(previous => {
        const merged = new Map<string, ArkmeSourceItem>()
        for (const source of [...(cursor ? previous : []), ...pageItems.filter(arkmeSourceAllowsUserWrite)]) {
          const itemKey = forwardTargetKey({ kind: 'source', source })
          if (!merged.has(itemKey)) merged.set(itemKey, source)
        }
        return [...merged.values()]
      })
      setTopicCursor(page.hasMore ? page.nextCursor : undefined)
    } catch (reason) {
      if (!current() || request.signal.aborted) return
      const code = (reason as { body?: { code?: string }; code?: string } | undefined)?.body?.code
        ?? (reason as { code?: string } | undefined)?.code ?? ''
      if (/privacy|self-feed-read-stale/.test(code)) {
        clearUnsentPersonalSelection()
        setTopics([])
        setTopicCursor(undefined)
        if (cursor !== undefined && restartAttempt < 2) {
          void loadTopics(undefined, restartAttempt + 1, true)
          return
        }
      }
      const rawMessage = reason instanceof Error ? reason.message : tr('加载失败')
      setError(sanitizeSelfFeedErrorMessage(code, rawMessage))
    }
    finally { if (current() && !request.signal.aborted) setTopicLoading(false) }
  }
  loadTopicsRef.current = loadTopics
  const groups = directory.rows.flatMap(row => row.kind === 'folder' ? [row.group] : [])
  const workspace = useForwardTeamWorkspace(accountKey, groups, folder?.kind === 'team' ? folder.key : undefined, directory.workspaceSupported)
  const group = groups.find(group => folder?.kind === 'team' && group.key === folder.key)
  const childrenFor = (group: typeof groups[number]): ForwardTargetRow[] => {
    const view = workspace.views[group.key]
    if (!view) return forwardTeamChildren(group, directory.preferences)
    return mergeTeamWorkspaceRows({ channel: group.channel, rows: view.rows, pinRows: view.pinRows,
      conversations: directory.conversations, opened: openedTeamConversations.read(accountKey), hasPage: !!view.page, preferences: directory.preferences,
      canPresent: target => teamDirectoryPreferences.canPresentTarget(accountKey, target) })
      .filter(row => !teamEntryHidden(directory.preferences, teamWorkspaceTarget(row, group.channel))
        && (row.kind === 'customer' || arkmeSourceAllowsUserWrite(row.source)))
      .map(row => ({ kind: 'target', target: row.kind === 'customer' ? { kind: 'team', conversation: row.conversation } : { kind: 'source', source: row.source, workspace: group.channel },
        pinned: teamEntryPinned(directory.preferences, teamWorkspaceTarget(row, group.channel)), activeAtMillis: row.activityAt }))
  }
  const activeWorkspace = group && directory.workspaceSupported ? workspace.views[group.key] : undefined
  const workspaceLoading = !!group && directory.workspaceSupported && (!activeWorkspace || activeWorkspace.loading)
  const workspaceError = activeWorkspace?.error ?? ''
  const rawRows: ForwardTargetRow[] = folder?.kind === 'self' ? topics.map(source => ({ kind: 'target', target: { kind: 'source', source }, pinned: source.isPinned === true, activeAtMillis: source.activeAtMillis }))
    : group ? childrenFor(group) : directory.rows
  const searchableHiddenRows = folder ? [] : (directory.searchableHiddenRows ?? [])
  const rows = searchForwardRows(rawRows, keyword, directory.preferences, childrenFor, searchableHiddenRows)
  const liveTargets = directory.rows.flatMap(row => row.kind === 'target' ? [row.target] : childrenFor(row.group).flatMap(child => child.kind === 'target' ? [child.target] : []))
    .concat((directory.searchableHiddenRows ?? []).flatMap(row => row.kind === 'target' ? [row.target] : []))
    .concat(topics.map(source => ({ kind: 'source' as const, source })))
  const latest = new Map(liveTargets.map(target => [forwardTargetKey(target), target]))
  const latestTargets = useRef(latest)
  latestTargets.current = latest
  const botTargetIdentity = (target: Extract<ForwardTarget, { kind: 'bot' }>): string =>
    target.bot.directoryKey?.trim() || target.bot.chatSourceKey?.trim() || target.bot.botRef
  const availableKeys = JSON.stringify([...latest.entries()].map(([key, target]) => (
    target.kind === 'bot' ? `${key}|bot|${botTargetIdentity(target)}` : `${key}|${target.kind}`
  )))
  useEffect(() => {
    if (!allowSelfAndTopics && folderRef.current?.kind === 'self') {
      topicRequest.current?.abort()
      setFolder(undefined)
      setTopics([])
      setTopicCursor(undefined)
    }
    for (const cachedKey of [...resolvedBotSourcesRef.current.keys()]) {
      const live = latestTargets.current.get(cachedKey)
      if (!live || live.kind !== 'bot') resolvedBotSourcesRef.current.delete(cachedKey)
    }
    setSelected(previous => {
      const next = new Map([...previous].filter(([key, target]) => {
        if (target.kind === 'source' && isPersonalForwardSource(target.source) && !isKeySent(key)) {
          if (!allowSelfAndTopics) return false
          // Selected personal topics survive folder navigation / page-1 refresh and are
          // evicted immediately by clearUnsentPersonalSelection() on privacy invalidation.
          if (target.source.kind === 'topic') return true
          return latestTargets.current.has(key)
        }
        if (target.kind === 'bot' && !isKeySent(key)) {
          const live = latestTargets.current.get(key)
          return live !== undefined && live.kind === 'bot' && botTargetIdentity(live) === botTargetIdentity(target)
        }
        return latestTargets.current.has(key) || attempt.hasAttempt(key)
      }))
      return next.size === previous.size ? previous : next
    })
  }, [allowSelfAndTopics, availableKeys, attempt])
  const toggle = async (target: ForwardTarget) => {
    if (!current() || busy.current) return
    const key = forwardTargetKey(target)
    if (isKeySent(key)) return
    if (selected.has(key)) { setSelected(previous => { const next = new Map(previous); next.delete(key); return next }); return }
    if (selected.size >= 5) {
      const limitMessage = tr('最多选择 5 个转发对象')
      setError(limitMessage)
      onErrorNotice?.(limitMessage)
      return
    }
    try {
      if (preflightSelection && target.kind === 'source' && target.source.directMessageAdmissionApplicable === true && !attempt.hasAttempt(key)) await requireDirectMessageSendAllowed(target.source, controller.current.signal)
      if (target.kind === 'team' && (target.conversation.blocked || !target.conversation.channel.enabled) && !attempt.hasAttempt(key)) throw new Error(tr('该团队对话暂时不能发送'))
      if (current() && !busy.current && latestTargets.current.has(key)) setSelected(previous => previous.size >= 5 ? previous : new Map(previous).set(key, latestTargets.current.get(key)!))
    } catch (reason) {
      if (current()) {
        const message = reason instanceof Error ? reason.message : tr('发送失败')
        setError(message)
        onErrorNotice?.(message)
      }
    }
  }
  const send = async () => {
    if (!current() || busy.current) return
    const pendingEntries = [...selected].filter(([key]) => !isKeySent(key))
    if (pendingEntries.length === 0) {
      if (sentDeliverablesRef.current.size > 0) {
        onComplete([...sentDeliverablesRef.current.values()])
      }
      return
    }
    const startPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
    const startPersonalInvalidation = personalInvalidationRef.current
    busy.current = true; setSending(true); setError(''); let complete = true
    const succeededKeys: string[] = []
    let failedCount = 0
    let lastFailureMessage = ''
    try {
      for (const [key, previous] of selected) {
        if (!current()) return
        try {
          if (isKeySent(key)) {
            if (!sentDeliverablesRef.current.has(key) && previous.kind !== 'bot') {
              sentDeliverablesRef.current.set(key, previous)
            }
            succeededKeys.push(key)
            continue
          }
          const target = latestTargets.current.get(key)
          const isPersonalTarget = (target ?? previous).kind === 'source'
            && isPersonalForwardSource(((target ?? previous) as Extract<ForwardTarget, { kind: 'source' }>).source)
          if (isPersonalTarget) {
            if (arkmeUi.getSelfPrivacyRevision() !== startPrivacyRevision
              || personalInvalidationRef.current !== startPersonalInvalidation
              || !allowSelfAndTopics) {
              throw new Error(tr('该转发对象已不可用，请重新选择'))
            }
            if (previous.kind === 'source' && previous.source.kind !== 'topic' && !target) {
              throw new Error(tr('该转发对象已不可用，请重新选择'))
            }
          } else if (previous.kind === 'bot' || target?.kind === 'bot') {
            if (!target || target.kind !== 'bot'
              || (previous.kind === 'bot' && botTargetIdentity(target) !== botTargetIdentity(previous))) {
              resolvedBotSourcesRef.current.delete(key)
              throw new Error(tr('该转发对象已不可用，请重新选择'))
            }
          } else if (!target && !attempt.hasAttempt(key)) {
            throw new Error(tr('该转发对象已不可用，请重新选择'))
          }
          const chosen = target ?? previous
          if (chosen.kind === 'source' && !attempt.hasAttempt(key)) await requireDirectMessageSendAllowed(chosen.source, controller.current.signal)
          if (chosen.kind === 'team' && (chosen.conversation.blocked || !chosen.conversation.channel.enabled) && !attempt.hasAttempt(key)) throw new Error(tr('该团队对话暂时不能发送'))
          let deliverable: ResolvedForwardTarget
          if (chosen.kind === 'bot') {
            const cachedBotSource = resolvedBotSourcesRef.current.get(key)
            const resolvedSource = cachedBotSource ?? await resolveForwardBotSource(chosen, controller.current.signal)
            if (!current()) return
            const liveAfterResolve = latestTargets.current.get(key)
            if (!liveAfterResolve || liveAfterResolve.kind !== 'bot'
              || botTargetIdentity(liveAfterResolve) !== botTargetIdentity(chosen)) {
              resolvedBotSourcesRef.current.delete(key)
              throw new Error(tr('该转发对象已不可用，请重新选择'))
            }
            resolvedBotSourcesRef.current.set(key, resolvedSource)
            deliverable = { kind: 'source', source: resolvedSource, bot: liveAfterResolve.bot }
          } else {
            deliverable = chosen
          }
          const targetSourceRef = deliverable.kind === 'source' ? deliverable.source.sourceRef : undefined
          const intent = identities[key]
          const ctxEntry = identityContexts[key]
          const ctxState = targetSourceRef !== undefined && ctxEntry?.sourceRef === targetSourceRef ? ctxEntry.state : undefined
          const isDelegatedGroup = deliverable.kind === 'source' && deliverable.source.kind === 'group_chat' && deliverable.source.accessKind === 'team_delegation'
          const resolved = resolveForwardTargetIdentity(intent, ctxState, isDelegatedGroup, attempt.hasAttempt(key))
          const receipt = await attempt.send(deliverable, comment, controller.current.signal, resolved.identity, resolved.speakAsPersonal)
          if (!current()) return
          if (deliverable.kind === 'team') refreshPublishedTeamMessages(accountKey, deliverable.conversation.key)
          onTargetResult?.(deliverable, receipt)
          if (!receipt.warningText) {
            sentDeliverablesRef.current.set(key, deliverable)
            succeededKeys.push(key)
          } else {
            complete = false
            failedCount += 1
            lastFailureMessage = receipt.warningText
          }
          setResults(value => new Map(value).set(key, receipt.warningText || tr('已转发')))
        } catch (reason) {
          complete = false
          failedCount += 1
          if (current()) {
            const message = reason instanceof Error ? reason.message : tr('转发结果尚未确认，请使用原请求重试')
            lastFailureMessage = message
            setError(message)
            onErrorNotice?.(message)
            setResults(value => new Map(value).set(key, message))
          }
        }
      }
      if (!current()) return
      if (complete) {
        onComplete([...sentDeliverablesRef.current.values()])
      } else {
        if (succeededKeys.length > 0) {
          const sentKeySet = new Set(succeededKeys)
          setSelected(previous => {
            const next = new Map([...previous].filter(([key]) => !sentKeySet.has(key)))
            return next.size === previous.size ? previous : next
          })
          if (failedCount > 0) {
            const summary = tr('已转发 {v0} 个目标，{v1} 个失败，可重试', {
              v0: String(sentDeliverablesRef.current.size),
              v1: String(failedCount),
            })
            const partialMessage = lastFailureMessage ? `${summary}：${lastFailureMessage}` : summary
            setError(partialMessage)
            onErrorNotice?.(partialMessage)
          }
        }
      }
    } finally { busy.current = false; if (current()) setSending(false) }
  }
  const pendingTargets = [...selected.values()].filter(target => !isKeySent(forwardTargetKey(target)))
  const confirmedTargets = [...sentDeliverablesRef.current.values()]
  const avatarTargets = pendingTargets.length > 0 ? pendingTargets : confirmedTargets
  const avatars: ReactNode = avatarTargets.length > 0 ? <>{avatarTargets.map(target => <ForwardTargetAvatar key={forwardTargetKey(target)} target={latest.get(forwardTargetKey(target)) ?? target} size={26}/>)}</> : undefined
  const renderedRows = rows.map(row => row.kind === 'folder' ? <li key={`folder:${row.group.key}`}><button type="button" style={styles.forwardTargetRow} disabled={sending} aria-label={tr('展开团队 {v0}', { v0: row.group.channel.name })} onClick={() => { setFolder({ kind: 'team', key: row.group.key }); setKeyword('') }}>
        {row.pinned && <ArkmePinnedCorner/>}<span style={styles.forwardTargetCheck} aria-hidden>›</span><ArkmeTeamChannelAvatar channel={row.group.channel} size={38}/><span style={styles.forwardTargetText}><span style={styles.forwardTargetName}>{row.group.channel.name}</span><span style={styles.forwardTargetMeta}>{tr('选择具体团队会话')}</span></span><span aria-hidden>›</span>
      </button></li> : (() => {
      const key = forwardTargetKey(row.target)
      const sent = isKeySent(key)
      const pressed = !sent && selected.has(key)
      return <li key={key}><div style={{ display: 'flex', alignItems: 'center' }}><button data-arkme-feedback="neutral" type="button" style={{ ...styles.forwardTargetRow, ...(pressed ? styles.forwardTargetRowSelected : {}) }} disabled={sending || sent} aria-pressed={pressed} onClick={() => { void toggle(row.target) }}>
        {row.pinned && <ArkmePinnedCorner/>}<span style={{ ...styles.forwardTargetCheck, ...(pressed ? styles.forwardTargetCheckSelected : {}) }} aria-hidden>✓</span><ForwardTargetAvatar target={row.target}/><span style={styles.forwardTargetText}><span style={styles.forwardTargetName}><ArkmeRichText text={forwardTargetName(row.target)} presentation="preview"/></span><span style={styles.forwardTargetMeta}><ArkmeRichText text={results.get(key) || (sent ? tr('已转发') : forwardTargetSubtitle(row.target))} presentation="preview"/></span></span>
      </button>{!folder && allowSelfAndTopics && row.target.kind === 'source' && row.target.source.kind === 'send_to_self' && <button type="button" disabled={sending} aria-label={tr('选择本人主题')} onClick={() => { setFolder({ kind: 'self' }); setKeyword(''); void loadTopics() }}>›</button>}</div></li>
    })())
  if (allowSelfAndTopics && !folder && !keyword.trim() && !rawRows.some(row => row.kind === 'target' && row.target.kind === 'source' && row.target.source.kind === 'send_to_self')) renderedRows.unshift(<li key="self"><div aria-disabled="true" aria-label={tr('发给自己暂不可用')} style={{ ...styles.forwardTargetRow, cursor: 'default' }}><span style={styles.forwardTargetCheck} aria-hidden/><ArkmeDirectorySourceAvatar source={{ kind: 'send_to_self' }} size={38}/><span style={styles.forwardTargetText}><span style={styles.forwardTargetName}>{tr('发给自己')}</span><span style={styles.forwardTargetMeta}>{tr('默认分类')}</span></span></div></li>)
  const dialog = <ArkmeForwardTargetDialog fixed={fixed} keyword={keyword} busy={sending} onClose={onClose} onKeywordChange={setKeyword}
    previewTitle={previewTitle} previewSubtitle={previewSubtitle} previewContent={previewContent} headerNotice={headerNotice} selectedAvatars={avatars} comment={attempt.commentText ?? comment} commentFrozen={attempt.commentText !== undefined} maxCommentLength={maxCommentLength} submitLabel={submitLabel} busySubmitLabel={busySubmitLabel}
    onCommentChange={setComment} error={error} onSubmit={() => { void send() }}
    navigation={folder ? <button data-arkme-feedback="neutral" type="button" style={styles.forwardTargetBack} disabled={sending} aria-label={tr('返回转发对象')} onClick={() => { topicRequest.current?.abort(); setFolder(undefined); setKeyword('') }}><span aria-hidden>←</span>{tr('返回转发对象')}</button> : undefined}
    identityControls={[...selected].flatMap(([key, staleTarget]) => {
      const target = latest.get(key) ?? staleTarget
      if (target.kind !== 'source' || target.source.kind !== 'group_chat' || !(groupIdentity || target.source.accessKind === 'team_delegation')) return []
      const liveSourceRef = target.source.sourceRef
      const intent = identities[key]
      const ctxEntry = identityContexts[key]
      const ctxState = ctxEntry?.sourceRef === liveSourceRef ? ctxEntry.state : undefined
      const matchedTeam = intent?.mode === 'team'
        ? ctxState?.value?.teams.find(team => team.jotmoId === intent.jotmoId && team.representation !== undefined)
        : undefined
      const currentIdentity = matchedTeam?.representation
        ? { team: matchedTeam, selection: matchedTeam.representation }
        : intent?.mode === 'team'
          ? intent.fallback
          : undefined
      return [<div key={key} style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span>{target.source.displayName}</span><TeamGroupIdentityPicker accountKey={accountKey} sourceRef={liveSourceRef} value={currentIdentity} disabled={sending || attempt.hasAttempt(key)} onContextChange={state => setIdentityContexts(previous => ({ ...previous, [key]: { sourceRef: liveSourceRef, state } }))} onSelect={value => setIdentities(previous => ({ ...previous, [key]: value ? { mode: 'team', jotmoId: value.team.jotmoId, fallback: value } : { mode: 'personal' } }))}/></div>]
    })}>
    <ul style={styles.forwardTargetList} aria-label={tr('转发对象列表')}>

      {renderedRows}
      {!rows.length && <li role="status" style={styles.forwardTargetStatus}>{tr(topicLoading || directory.loading || workspaceLoading ? '正在加载转发对象...' : '暂无可转发对象')}</li>}
      {folder?.kind === 'self' && topicCursor && <li><button type="button" disabled={sending || topicLoading} onClick={() => { void loadTopics(topicCursor) }}>{tr('更多')}</button></li>}
      {group && directory.workspaceSupported
        ? activeWorkspace?.page?.hasMore && activeWorkspace.page.complete && !activeWorkspace.page.resetRequired && <li><button type="button" disabled={sending || workspaceLoading} onClick={() => { void workspace.load(group.key, true) }}>{tr('更多团队会话')}</button></li>
        : folder?.kind !== 'self' && directory.hasMore && <li><button type="button" disabled={sending || directory.loading} onClick={() => { void directory.refresh(true).catch(() => setError(tr('目标列表刷新失败，请重试'))) }}>{tr('更多团队会话')}</button></li>}

    </ul>
    {[...selected].map(([key, target]) => results.has(key) ? <div role="status" key={key} style={styles.forwardTargetStatus}>{forwardTargetName(target)}：{results.get(key)}</div> : null)}
    {(workspaceError || directory.error || error && (!selected.size || folder?.kind === 'self')) && <div role="alert" style={styles.forwardTargetStatus}>{workspaceError || directory.error || error}<button type="button" disabled={sending} onClick={() => { if (folder?.kind === 'self') void loadTopics(); else if (group && directory.workspaceSupported) void workspace.load(group.key); else void directory.refresh(false, true).catch(() => setError(tr('目标列表刷新失败，请重试'))) }}>{tr('重试')}</button></div>}
  </ArkmeForwardTargetDialog>
  return fixed && typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog
}
