// PARITY_SPEC: docs/feature-parity/quicknote-single-record-archive.md
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Archive } from '@phosphor-icons/react/dist/icons/Archive'
import { ArrowClockwise } from '@phosphor-icons/react/dist/icons/ArrowClockwise'
import { ArrowCounterClockwise } from '@phosphor-icons/react/dist/icons/ArrowCounterClockwise'
import { ArrowLeft } from '@phosphor-icons/react/dist/icons/ArrowLeft'
import { CaretDown } from '@phosphor-icons/react/dist/icons/CaretDown'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { CircleNotch } from '@phosphor-icons/react/dist/icons/CircleNotch'
import { Copy } from '@phosphor-icons/react/dist/icons/Copy'
import { Highlighter } from '@phosphor-icons/react/dist/icons/Highlighter'
import { LockSimple } from '@phosphor-icons/react/dist/icons/LockSimple'
import { Toast, IconCheckOutlineMedium, IconWarningOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  ArkmeArchivedRecordEntry,
  ArkmeArchivedRecordPage,
  ArkmeArchivedRecordTopic,
  ArkmeRecordArchiveState,
} from '../archive-contract.js'
import type { MessageUnderline, MessageUnderlineSnapshot } from '../message-annotations.js'
import type { ArkmeEnvironment, ArkmeSourceItem, ArkmeTimelineCursor, ArkmeTimelineItem } from '../types.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { ARKME_CONVERSATION_HEADER_HEIGHT } from './arkme-layout.js'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { ArkmeRightPanelHeader } from './ArkmeRightPanelHeader.js'
import { ArkmeMessageContent } from './ArkmeRichContent.js'
import { ArkmeReactionSelections } from './ArkmeReactionPreview.js'
import { copyText } from './clipboard-text.js'
import { formatArkmeDateTime } from './display-time-zone.js'
import { tr, useArkmeLocale, arkmeIntlLocale } from './locale.js'
import { arkmeMessageCopyText } from './message-copy-text.js'
import { quoteDigest, quoteHighlightRange } from './message-quote-selection.js'
import { reactionPreview as defaultReactionPreview, type ReactionPreviewTarget } from './reaction-preview-store.js'
import { recordArchiveErrorMessage, recordArchiveStore } from './record-archive-store.js'
import { selfTopicDirectory } from './self-topic-directory-cache.js'
import { arkmeUi } from './ui-controller.js'
import { useResizableNoteDetail } from './use-resizable-note-detail.js'
import { watchVisibleReactionTarget } from './reaction-visible-target.js'

const ANNOTATION_BATCH_SIZE = 40

function useArchivedRecordsSessionScope(): {
  authenticated: boolean
  userId: number | undefined
  environment: ArkmeEnvironment | undefined
  accountKey: string | undefined
  authRevision: number
  scope: string
} {
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const ui = useSyncExternalStore(arkmeUi.subscribe, arkmeUi.getSnapshot, arkmeUi.getSnapshot)
  const authenticated = auth.auth?.status === 'authenticated' && auth.auth.userId !== undefined
  const userId = authenticated ? auth.auth?.userId : undefined
  const environment = authenticated ? auth.auth?.environment : undefined
  const accountKey = authenticated && environment && userId !== undefined ? `${environment}:${userId}` : undefined
  return {
    authenticated,
    userId,
    environment,
    accountKey,
    authRevision: ui.authRevision,
    scope: `${auth.auth?.status ?? 'signed-out'}:${auth.auth?.environment ?? ''}:${auth.auth?.userId ?? ''}:${ui.authRevision}`,
  }
}

function errorCodeOf(error: unknown): string {
  const body = (error as { body?: { code?: unknown } })?.body
  if (typeof body?.code === 'string') return body.code
  const direct = (error as { code?: unknown })?.code
  return typeof direct === 'string' ? direct : ''
}

function errorStatusOf(error: unknown): number {
  const body = (error as { body?: { httpStatus?: unknown; status?: unknown } })?.body
  const raw = body?.httpStatus ?? body?.status
    ?? (error as { httpStatus?: unknown; status?: unknown })?.httpStatus
    ?? (error as { status?: unknown })?.status
  return typeof raw === 'number' ? raw : 0
}

function isTopicPrivacyLockedError(error: unknown): boolean {
  return errorCodeOf(error) === 'topic-privacy-locked'
}

function isArchivedRecordAccessRevoked(error: unknown): boolean {
  const code = errorCodeOf(error)
  if (code === 'topic-privacy-locked'
    || code === 'record-privacy-locked'
    || code === 'archive-target-invalid'
    || code === 'archive-account-changed') return true
  const status = errorStatusOf(error)
  if (status === 401 || /auth-http-401|unauthorized/iu.test(code)) return false
  if (status === 403) return true
  return /privacy-locked|forbidden|auth-http-403/iu.test(code)
}

function copyableRecordText(item: ArkmeTimelineItem): string {
  const title = item.title.trim()
  const text = item.textFormat === 'markdown' ? item.textContent : item.textContent.trim()
  if (title !== '' || text !== '' || item.forwardRecords !== undefined || item.sharedRecording !== undefined) {
    return arkmeMessageCopyText(item)
  }
  return ''
}

interface HighlightRect {
  left: number
  top: number
  width: number
  height: number
}

interface ArchivedRecordMarkProjection {
  locatedCount: number
  fallbackRects: readonly HighlightRect[]
  unlocated: readonly MessageUnderline[]
  hasChanged: boolean
}

function sameMarkProjectionMap(
  previous: ReadonlyMap<string, ArchivedRecordMarkProjection>,
  next: ReadonlyMap<string, ArchivedRecordMarkProjection>,
): boolean {
  if (previous.size !== next.size) return false
  for (const [uid, a] of previous) {
    const b = next.get(uid)
    if (!b) return false
    if (a.locatedCount !== b.locatedCount || a.hasChanged !== b.hasChanged) return false
    if (a.unlocated.length !== b.unlocated.length || a.fallbackRects.length !== b.fallbackRects.length) return false
    for (let i = 0; i < a.unlocated.length; i += 1) {
      if (a.unlocated[i]?.id !== b.unlocated[i]?.id || a.unlocated[i]?.state !== b.unlocated[i]?.state) return false
    }
    for (let i = 0; i < a.fallbackRects.length; i += 1) {
      const ra = a.fallbackRects[i]!
      const rb = b.fallbackRects[i]!
      if (
        Math.abs(ra.left - rb.left) > 0.5
        || Math.abs(ra.top - rb.top) > 0.5
        || Math.abs(ra.width - rb.width) > 0.5
        || Math.abs(ra.height - rb.height) > 0.5
      ) return false
    }
  }
  return true
}

function ArchivedRecordUnlocatedAnnotations({
  item,
  annotations,
  hasChanged,
  currentDigest,
}: {
  item: ArkmeTimelineItem
  annotations: readonly MessageUnderline[]
  hasChanged: boolean
  currentDigest?: string | undefined
}) {
  useArkmeLocale()
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    setExpanded(false)
  }, [item.itemUid])

  if (annotations.length === 0) return null

  const summaryLabel = hasChanged
    ? (annotations.length === 1
      ? tr('原文已修改 · 查看未定位标记')
      : tr('原文已修改 · {v0} 处未定位标记', { v0: String(annotations.length) }))
    : (annotations.length === 1
      ? tr('查看未定位标记')
      : tr('{v0} 处未定位标记', { v0: String(annotations.length) }))

  return (
    <div className="arkme-archived-record-annotations" data-arkme-archived-record-annotations={item.itemUid}>
      <button
        type="button"
        className="arkme-archived-record-annotations-toggle"
        aria-expanded={expanded}
        aria-label={expanded ? tr('收起未定位标记') : tr('展开未定位标记')}
        onClick={() => { setExpanded(value => !value) }}
      >
        <Highlighter size={13} aria-hidden />
        <span className="arkme-archived-record-annotations-summary">{summaryLabel}</span>
        <CaretDown
          size={12}
          className={expanded ? 'arkme-archived-record-annotations-caret is-open' : 'arkme-archived-record-annotations-caret'}
          aria-hidden
        />
      </button>
      {expanded && (
        <ul
          className="arkme-archived-record-annotations-list"
          data-arkme-archived-record-annotations-list={item.itemUid}
          aria-label={tr('未定位标记')}
        >
          {annotations.map(mark => {
            const stale = mark.state === 'stale'
              || (currentDigest !== undefined && mark.anchor?.sourceDigest !== undefined && mark.anchor.sourceDigest !== currentDigest)
            const author = mark.mine ? tr('我') : (mark.actorName.trim() || tr('成员'))
            const quoteText = mark.anchor?.text ? `“${mark.anchor.text}”` : tr('原文已修改，标记未定位')
            return (
              <li
                key={mark.id}
                className="arkme-archived-record-annotation-item"
                data-arkme-archived-record-annotation-item={mark.id}
              >
                <div className="arkme-archived-record-annotation-quote">{quoteText}</div>
                <div className="arkme-archived-record-annotation-meta">
                  <span>{author}</span>
                  <span> · {stale ? tr('原文已修改，定位已失效') : tr('当前展示未包含完整原文，标记暂未定位')}</span>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function ArchivedRecordReadOnlyReactions({
  accountKey,
  sourceRef,
  topicHierarchyKey,
  topicTitle,
  item,
  actorName,
  actorAvatarRef,
}: {
  accountKey: string
  sourceRef: string
  topicHierarchyKey?: string | undefined
  topicTitle: string
  item: ArkmeTimelineItem
  actorName?: string | undefined
  actorAvatarRef?: string | undefined
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const actionRef = item.messageActionRef?.trim() ?? ''
  const selfUserId = Number(accountKey.split(':').at(-1))
  const resolvedActorName = actorName?.trim() || tr('我')
  const target = useMemo<ReactionPreviewTarget | undefined>(() => {
    if (!actionRef) return undefined
    return {
      id: `archived-record:${topicHierarchyKey ?? sourceRef}:${item.itemUid}`,
      sourceRef,
      messageActionRef: actionRef,
      source: topicTitle,
      sourceKind: 'topic',
      itemUid: item.itemUid,
      text: item.textContent ?? '',
      resolveActor: actor => (
        actor.userId === selfUserId
          ? {
            ...actor,
            displayName: resolvedActorName,
            ...(actorAvatarRef ? { avatarRef: actorAvatarRef } : {}),
            presentationPending: false,
          }
          : undefined
      ),
    }
  }, [actionRef, actorAvatarRef, item.itemUid, item.textContent, resolvedActorName, selfUserId, sourceRef, topicHierarchyKey, topicTitle])

  const latestTarget = useRef(target)
  latestTarget.current = target

  useEffect(() => {
    if (!target) return
    if (!defaultReactionPreview.isScope(accountKey)) {
      defaultReactionPreview.setScope(accountKey)
    }
    return watchVisibleReactionTarget(containerRef.current, () => (
      latestTarget.current ? defaultReactionPreview.watch(accountKey, latestTarget.current) : () => {}
    ))
  }, [accountKey, target?.id])

  useEffect(() => {
    if (!target) return
    defaultReactionPreview.updateTarget(accountKey, target)
  }, [accountKey, target])

  if (!target) return null
  return (
    <div ref={containerRef} className="arkme-archived-record-reactions" data-arkme-archived-record-reactions>
      <ArkmeReactionSelections
        scope={accountKey}
        target={target}
        readOnly
        {...(actorName ? { actorName } : {})}
        {...(actorAvatarRef ? { actorAvatarRef } : {})}
      />
    </div>
  )
}

interface ArchivedRecordContextMenuState {
  entry: ArkmeArchivedRecordEntry
  point: { x: number; y: number }
  anchor: HTMLElement
}

interface FailedPageRequest {
  reset: boolean
  cursor?: ArkmeTimelineCursor
}

export function ArkmeArchivedTopicRecordsView({
  sourceRef,
  topicTitle: initialTopicTitle,
  topicHierarchyKey,
  mode = 'embedded',
  onBack,
  onClose,
  onAccessRevoked,
  actorName,
  actorAvatarRef,
}: {
  sourceRef: string
  topicTitle: string
  topicHierarchyKey?: string | undefined
  mode?: 'embedded' | 'drawer'
  onBack?: (() => void) | undefined
  onClose?: (() => void) | undefined
  onAccessRevoked?: (() => void) | undefined
  actorName?: string | undefined
  actorAvatarRef?: string | undefined
}) {
  useArkmeLocale()
  const { authenticated, userId, environment, accountKey, authRevision, scope } = useArchivedRecordsSessionScope()
  const [entries, setEntries] = useState<ArkmeArchivedRecordEntry[]>([])
  const [resolvedTitle, setResolvedTitle] = useState('')
  const [cursor, setCursor] = useState<ArkmeTimelineCursor>()
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [accessRevoked, setAccessRevoked] = useState(false)
  const [failedRequest, setFailedRequest] = useState<FailedPageRequest>()
  const [restoringUids, setRestoringUids] = useState<ReadonlySet<string>>(new Set())
  const [annotationsByUid, setAnnotationsByUid] = useState<ReadonlyMap<string, readonly MessageUnderline[]>>(() => new Map())
  const [digestsByUid, setDigestsByUid] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [markProjections, setMarkProjections] = useState<ReadonlyMap<string, ArchivedRecordMarkProjection>>(() => new Map())
  const [toast, setToast] = useState<{ sequence: number; kind: 'success' | 'error'; text: string }>()
  const [menu, setMenu] = useState<ArchivedRecordContextMenuState>()

  const highlightName = `arkme-archived-mark-${useId().replace(/[^a-z0-9-]/giu, '')}`
  const containerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const cardContentElsRef = useRef(new Map<string, HTMLDivElement>())
  const registerCardContent = useCallback((uid: string, element: HTMLDivElement | null) => {
    if (element) cardContentElsRef.current.set(uid, element)
    else cardContentElsRef.current.delete(uid)
  }, [])
  const listRequestRef = useRef<AbortController>()
  const annotationsRequestRef = useRef<AbortController>()
  // Read generation governs list reads only; write reconciliation is independent of list refreshes.
  const readGenerationRef = useRef(0)
  const writeSeqRef = useRef(0)
  const unarchivedWriteSeqRef = useRef(new Map<string, number>())
  const loadedAnnotationRefsRef = useRef(new Map<string, string>())
  const entriesRef = useRef<ArkmeArchivedRecordEntry[]>(entries)
  entriesRef.current = entries
  const toastSeqRef = useRef(0)
  const restoringSetRef = useRef(new Set<string>())
  const loadingRef = useRef(false)
  const mountedRef = useRef(true)
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const sourceRefRef = useRef(sourceRef)
  sourceRefRef.current = sourceRef
  const onAccessRevokedRef = useRef(onAccessRevoked)
  onAccessRevokedRef.current = onAccessRevoked

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      listRequestRef.current?.abort()
      annotationsRequestRef.current?.abort()
    }
  }, [])

  const pushToast = useCallback((text: string, kind: 'success' | 'error') => {
    toastSeqRef.current += 1
    setToast({ sequence: toastSeqRef.current, kind, text })
  }, [])

  const revokeAccessState = useCallback((caught: unknown) => {
    listRequestRef.current?.abort()
    annotationsRequestRef.current?.abort()
    loadedAnnotationRefsRef.current.clear()
    globalThis.CSS?.highlights?.delete(highlightName)
    entriesRef.current = []
    setEntries([])
    setResolvedTitle('')
    setCursor(undefined)
    setHasMore(false)
    setMenu(undefined)
    setAnnotationsByUid(new Map())
    setDigestsByUid(new Map())
    setMarkProjections(new Map())
    setFailedRequest(undefined)
    setAccessRevoked(true)
    setError(isTopicPrivacyLockedError(caught) ? '隐私锁主题不能在 Arkme 插件中查看' : '当前主题已不可查看')
    setLoaded(true)
    onAccessRevokedRef.current?.()
  }, [highlightName])

  const displayTitle = useMemo(() => {
    const candidate = (resolvedTitle || initialTopicTitle).trim()
    return candidate || tr('主题')
  }, [initialTopicTitle, resolvedTitle])

  const loadPage = useCallback(async (reset: boolean, nextCursor?: ArkmeTimelineCursor) => {
    if (!authenticated || !accountKey || !sourceRef.trim()) return
    if (!reset && loadingRef.current) return
    if (reset) {
      listRequestRef.current?.abort()
      annotationsRequestRef.current?.abort()
      loadedAnnotationRefsRef.current.clear()
      readGenerationRef.current += 1
    }
    const readToken = readGenerationRef.current
    const startWriteSeq = writeSeqRef.current
    const activeScope = scopeRef.current
    const activeSourceRef = sourceRef
    const controller = new AbortController()
    listRequestRef.current = controller
    loadingRef.current = true
    setLoading(true)
    if (reset) {
      setError('')
      setAccessRevoked(false)
      setFailedRequest(undefined)
      setMenu(undefined)
    }
    try {
      const page = await callArkme<ArkmeArchivedRecordPage>(
        'archives.records.page',
        {
          sourceRef: activeSourceRef,
          limit: 50,
          ...(!reset && nextCursor !== undefined ? { cursor: nextCursor } : {}),
        },
        controller.signal,
      )
      if (!mountedRef.current || controller.signal.aborted || readGenerationRef.current !== readToken || scopeRef.current !== activeScope || sourceRefRef.current !== activeSourceRef) return
      // Exclude any record that completed unarchiving after this read started.
      const visibleEntries = page.entries.filter(entry => {
        const unarchivedSeq = unarchivedWriteSeqRef.current.get(entry.item.itemUid)
        return unarchivedSeq === undefined || unarchivedSeq <= startWriteSeq
      })
      if (visibleEntries.length > 0) {
        recordArchiveStore.mark(accountKey, visibleEntries.map(entry => entry.item.itemUid), true)
      }
      if (page.topicTitle.trim() !== '') setResolvedTitle(page.topicTitle)
      setEntries(previous => {
        if (reset) return visibleEntries
        const known = new Set(previous.map(item => item.item.itemUid))
        return [...previous, ...visibleEntries.filter(item => !known.has(item.item.itemUid))]
      })
      if (reset) {
        globalThis.CSS?.highlights?.delete(highlightName)
        setAnnotationsByUid(new Map())
        setDigestsByUid(new Map())
        setMarkProjections(new Map())
      }
      setCursor(page.nextCursor)
      setHasMore(page.hasMore)
      setError('')
      setAccessRevoked(false)
      setFailedRequest(undefined)
      setLoaded(true)
    } catch (caught) {
      if (!mountedRef.current || controller.signal.aborted || readGenerationRef.current !== readToken || scopeRef.current !== activeScope || sourceRefRef.current !== activeSourceRef) return
      if (isArchivedRecordAccessRevoked(caught)) {
        revokeAccessState(caught)
        return
      }
      setAccessRevoked(false)
      setFailedRequest(reset ? { reset: true } : { reset: false, ...(nextCursor === undefined ? {} : { cursor: nextCursor }) })
      setError(entriesRef.current.length === 0 ? '加载失败，请重试' : '暂时无法刷新，请重试')
      setLoaded(true)
    } finally {
      if (mountedRef.current && readGenerationRef.current === readToken && scopeRef.current === activeScope && sourceRefRef.current === activeSourceRef) {
        loadingRef.current = false
        setLoading(false)
      }
    }
  }, [accountKey, authenticated, highlightName, revokeAccessState, sourceRef])

  useEffect(() => {
    readGenerationRef.current += 1
    writeSeqRef.current = 0
    unarchivedWriteSeqRef.current.clear()
    loadedAnnotationRefsRef.current.clear()
    listRequestRef.current?.abort()
    annotationsRequestRef.current?.abort()
    loadingRef.current = false
    restoringSetRef.current.clear()
    entriesRef.current = []
    setEntries([])
    setResolvedTitle('')
    setCursor(undefined)
    setHasMore(false)
    setLoading(false)
    setLoaded(false)
    setError('')
    setAccessRevoked(false)
    setFailedRequest(undefined)
    setRestoringUids(new Set())
    globalThis.CSS?.highlights?.delete(highlightName)
    setAnnotationsByUid(new Map())
    setDigestsByUid(new Map())
    setMarkProjections(new Map())
    setMenu(undefined)
  }, [highlightName, scope, sourceRef])

  useEffect(() => {
    if (!authenticated) return
    void loadPage(true)
    return () => { listRequestRef.current?.abort() }
    // Intentionally keyed by identity changes; loadPage handles reset internally.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated, scope, sourceRef])

  // Read existing message annotations (underlines) in read-only mode so archived cards
  // display prior highlights even when entered from Settings -> Archived -> Messages.
  useEffect(() => {
    if (!authenticated || accessRevoked || entries.length === 0) return
    const pendingEntries = entries.filter(entry => {
      const actionRef = entry.item.messageActionRef?.trim() ?? ''
      if (!actionRef) return false
      return loadedAnnotationRefsRef.current.get(entry.item.itemUid) !== actionRef
    })
    if (pendingEntries.length === 0) return
    const activeScope = scopeRef.current
    const activeSourceRef = sourceRef
    const readToken = readGenerationRef.current
    const controller = new AbortController()
    annotationsRequestRef.current?.abort()
    annotationsRequestRef.current = controller
    const entryByActionRef = new Map<string, ArkmeArchivedRecordEntry>()
    const actionRefs: string[] = []
    for (const entry of pendingEntries) {
      const actionRef = entry.item.messageActionRef!.trim()
      if (!entryByActionRef.has(actionRef)) {
        entryByActionRef.set(actionRef, entry)
        actionRefs.push(actionRef)
      }
    }
    void (async () => {
      try {
        for (let offset = 0; offset < actionRefs.length; offset += ANNOTATION_BATCH_SIZE) {
          const batch = actionRefs.slice(offset, offset + ANNOTATION_BATCH_SIZE)
          const rows = await callArkme<Array<{ actionRef: string; snapshot: MessageUnderlineSnapshot }>>(
            'source.message-underline.list',
            { sourceRef: activeSourceRef, actionRefs: batch },
            controller.signal,
          )
          if (!mountedRef.current || controller.signal.aborted || scopeRef.current !== activeScope || sourceRefRef.current !== activeSourceRef || readGenerationRef.current !== readToken) return
          if (!Array.isArray(rows)) continue
          const nextMarks = new Map<string, readonly MessageUnderline[]>()
          const digestTargets: ArkmeTimelineItem[] = []
          for (const row of rows) {
            const matched = entryByActionRef.get(row.actionRef)
            if (!matched) continue
            loadedAnnotationRefsRef.current.set(matched.item.itemUid, row.actionRef)
            const items = row.snapshot?.accessible && Array.isArray(row.snapshot.items) ? row.snapshot.items : []
            nextMarks.set(matched.item.itemUid, items)
            if (items.length > 0) digestTargets.push(matched.item)
          }
          const digests = digestTargets.length > 0
            ? await Promise.all(digestTargets.map(async item => [item.itemUid, await quoteDigest(item)] as const))
            : []
          if (!mountedRef.current || controller.signal.aborted || scopeRef.current !== activeScope || sourceRefRef.current !== activeSourceRef || readGenerationRef.current !== readToken) return
          if (nextMarks.size > 0) {
            setAnnotationsByUid(previous => {
              const merged = new Map(previous)
              for (const [uid, items] of nextMarks) merged.set(uid, items)
              return merged
            })
          }
          if (digests.length > 0) {
            setDigestsByUid(previous => {
              const merged = new Map(previous)
              for (const [uid, digest] of digests) merged.set(uid, digest)
              return merged
            })
          }
        }
      } catch (caught) {
        if (!mountedRef.current || controller.signal.aborted || scopeRef.current !== activeScope || sourceRefRef.current !== activeSourceRef || readGenerationRef.current !== readToken) return
        if (isArchivedRecordAccessRevoked(caught)) {
          revokeAccessState(caught)
        }
      }
    })()
    return () => { controller.abort() }
  }, [accessRevoked, authenticated, entries, revokeAccessState, scope, sourceRef])

  // Paint located read-only marks directly onto the archived note text (matching live quick notes).
  useEffect(() => {
    const highlightApi = globalThis.CSS?.highlights
    const nativeHighlight = Boolean(highlightApi && typeof Highlight !== 'undefined')
    if (accessRevoked || entries.length === 0) {
      highlightApi?.delete(highlightName)
      setMarkProjections(previous => previous.size === 0 ? previous : new Map())
      return
    }
    let disposed = false
    let frame = 0
    const scan = () => {
      if (disposed) return
      const allRanges: Range[] = []
      const nextProjections = new Map<string, ArchivedRecordMarkProjection>()
      for (const entry of entries) {
        const uid = entry.item.itemUid
        const marks = annotationsByUid.get(uid)
        if (!marks || marks.length === 0) continue
        const currentDigest = digestsByUid.get(uid)
        if (currentDigest === undefined) continue
        const contentEl = cardContentElsRef.current.get(uid)
        if (!contentEl || !contentEl.isConnected) continue
        const containerRect = !nativeHighlight ? contentEl.getBoundingClientRect() : undefined
        let locatedCount = 0
        const fallbackRects: HighlightRect[] = []
        const unlocated: MessageUnderline[] = []
        let hasChanged = false
        for (const mark of marks) {
          const digestMatches = mark.state === 'available' && mark.anchor?.sourceDigest === currentDigest
          const range = digestMatches && mark.anchor ? quoteHighlightRange(contentEl, mark.anchor) : undefined
          if (range) {
            locatedCount += 1
            allRanges.push(range)
            if (!nativeHighlight && containerRect) {
              for (const rect of Array.from(range.getClientRects())) {
                if (rect.width > 0 && rect.height > 0) {
                  fallbackRects.push({
                    left: rect.left - containerRect.left,
                    top: rect.top - containerRect.top,
                    width: rect.width,
                    height: rect.height,
                  })
                }
              }
            }
          } else {
            unlocated.push(mark)
            if (mark.state === 'stale' || (mark.anchor?.sourceDigest !== undefined && mark.anchor.sourceDigest !== currentDigest)) {
              hasChanged = true
            }
          }
        }
        nextProjections.set(uid, { locatedCount, fallbackRects, unlocated, hasChanged })
      }
      if (nativeHighlight) {
        if (allRanges.length > 0) highlightApi!.set(highlightName, new Highlight(...allRanges))
        else highlightApi!.delete(highlightName)
      }
      setMarkProjections(previous => sameMarkProjectionMap(previous, nextProjections) ? previous : nextProjections)
    }
    const schedule = () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
      if (typeof requestAnimationFrame === 'function') {
        frame = requestAnimationFrame(scan)
      } else {
        scan()
      }
    }
    scan()
    const listNode = listRef.current
    const mutationObserver = listNode && typeof MutationObserver !== 'undefined'
      ? new MutationObserver(records => {
        const relevant = records.some(record => {
          const target = record.target instanceof Element ? record.target : record.target.parentElement
          return !target?.closest('[data-arkme-archived-record-annotations],[data-arkme-archived-record-mark-paint-layer]')
        })
        if (relevant) schedule()
      })
      : undefined
    mutationObserver?.observe(listNode!, { childList: true, subtree: true, characterData: true })
    const resizeObserver = !nativeHighlight && listNode && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(schedule)
      : undefined
    resizeObserver?.observe(listNode!)
    return () => {
      disposed = true
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
      mutationObserver?.disconnect()
      resizeObserver?.disconnect()
    }
  }, [accessRevoked, annotationsByUid, digestsByUid, entries, highlightName])

  useEffect(() => () => {
    globalThis.CSS?.highlights?.delete(highlightName)
  }, [highlightName])

  useEffect(() => {
    if (!accountKey) return
    return recordArchiveStore.subscribeChanges(event => {
      if (event.scope !== accountKey) return
      if (!event.archived) {
        // Record archive markers belong to the record itself; unarchiving removes it from every topic list.
        writeSeqRef.current += 1
        unarchivedWriteSeqRef.current.set(event.recordUid, writeSeqRef.current)
        setEntries(previous => previous.some(item => item.item.itemUid === event.recordUid)
          ? previous.filter(item => item.item.itemUid !== event.recordUid)
          : previous)
        setMenu(current => current?.entry.item.itemUid === event.recordUid ? undefined : current)
        return
      }
      const sameTopic = event.sourceRef === sourceRef
        || (topicHierarchyKey !== undefined && event.topicHierarchyKey === topicHierarchyKey)
      if (sameTopic) {
        void loadPage(true)
      }
    })
  }, [accountKey, loadPage, sourceRef, topicHierarchyKey])

  const handleCopyText = useCallback(async (entry: ArkmeArchivedRecordEntry) => {
    const value = copyableRecordText(entry.item)
    if (!value) return
    try {
      await copyText(value)
      pushToast(tr('已复制'), 'success')
    } catch {
      pushToast(tr('复制失败，请稍后重试'), 'error')
    }
  }, [pushToast])

  const handleUnarchive = useCallback(async (entry: ArkmeArchivedRecordEntry) => {
    const uid = entry.item.itemUid
    const actionRef = entry.item.messageActionRef?.trim() ?? ''
    if (!authenticated || !accountKey || userId === undefined || !environment) return
    if (!actionRef || !entry.state.ownerAvailable || !entry.state.archived) {
      pushToast(tr('这条快记暂不能取消归档'), 'error')
      return
    }
    if (restoringSetRef.current.has(uid)) return
    restoringSetRef.current.add(uid)
    setRestoringUids(new Set(restoringSetRef.current))
    setMenu(current => current?.entry.item.itemUid === uid ? undefined : current)

    const activeAccountKey = accountKey
    const activeUserId = userId
    const activeEnvironment = environment
    const activeAuthRevision = authRevision
    const activeScope = scopeRef.current
    const activeSourceRef = sourceRef
    const activeTopicHierarchyKey = topicHierarchyKey
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort(new Error('timeout')) }, 30_000)

    const isSameSession = () => {
      const currentAuth = arkmeAuthStore.getSnapshot().auth
      return currentAuth?.status === 'authenticated'
        && currentAuth.userId === activeUserId
        && currentAuth.environment === activeEnvironment
        && arkmeUi.getSnapshot().authRevision === activeAuthRevision
    }

    const isSameView = () => mountedRef.current
      && scopeRef.current === activeScope
      && sourceRefRef.current === activeSourceRef

    // Immediate optimistic UX: remove card and show feedback right away; restore cleanly on failure.
    const optimisticSeq = writeSeqRef.current + 1
    writeSeqRef.current = optimisticSeq
    unarchivedWriteSeqRef.current.set(uid, optimisticSeq)
    const settleOptimistic = recordArchiveStore.beginOptimistic(activeAccountKey, uid, false)
    setEntries(previous => previous.filter(item => item.item.itemUid !== uid))
    pushToast(tr('已取消归档，快记已回到主题'), 'success')

    try {
      await callArkme<ArkmeRecordArchiveState>(
        'archives.records.unarchive',
        {
          sourceRef: activeSourceRef,
          messageActionRef: actionRef,
          expectedRevision: entry.state.revision,
        },
        controller.signal,
      )
      if (!isSameSession()) {
        settleOptimistic(false)
        return
      }
      // Reconcile global state even if a concurrent refresh ran or the panel closed before completion.
      settleOptimistic(true)
      recordArchiveStore.notifyChanged({
        scope: activeAccountKey,
        sourceRef: activeSourceRef,
        ...(activeTopicHierarchyKey === undefined ? {} : { topicHierarchyKey: activeTopicHierarchyKey }),
        recordUid: uid,
        archived: false,
      })
      selfTopicDirectory(activeUserId, activeEnvironment).invalidate()
    } catch (caught) {
      settleOptimistic(false)
      if (unarchivedWriteSeqRef.current.get(uid) === optimisticSeq) {
        unarchivedWriteSeqRef.current.delete(uid)
      }
      if (!isSameView()) return
      if (isArchivedRecordAccessRevoked(caught)) {
        if (isTopicPrivacyLockedError(caught)) {
          revokeAccessState(caught)
          return
        }
        setEntries(previous => previous.filter(item => item.item.itemUid !== uid))
        setMenu(current => current?.entry.item.itemUid === uid ? undefined : current)
        pushToast(tr(recordArchiveErrorMessage(caught, 'unarchive').message), 'error')
        return
      }
      // Roll back the optimistically removed card to its sorted timeline position.
      setEntries(previous => {
        if (previous.some(item => item.item.itemUid === uid)) return previous
        return [...previous, entry].sort((a, b) => (
          b.item.sendAtMillis !== a.item.sendAtMillis
            ? b.item.sendAtMillis - a.item.sendAtMillis
            : b.item.itemUid.localeCompare(a.item.itemUid)
        ))
      })
      const mapped = recordArchiveErrorMessage(caught, 'unarchive')
      pushToast(tr(mapped.message), 'error')
      if (mapped.conflict) {
        void loadPage(true)
      }
    } finally {
      settleOptimistic(false)
      clearTimeout(timer)
      restoringSetRef.current.delete(uid)
      if (isSameView()) {
        setRestoringUids(new Set(restoringSetRef.current))
      }
    }
  }, [accountKey, authRevision, authenticated, environment, loadPage, pushToast, revokeAccessState, sourceRef, topicHierarchyKey, userId])

  const openCardMenu = (entry: ArkmeArchivedRecordEntry, event: ReactMouseEvent<HTMLElement>) => {
    if (window.getSelection()?.toString()) return
    if (event.target instanceof Element && event.target.closest('a[href]')) return
    event.preventDefault()
    event.stopPropagation()
    setMenu({
      entry,
      point: { x: event.clientX, y: event.clientY },
      anchor: event.currentTarget,
    })
  }

  const subtitleText = tr('「{v0}」中已归档的快记', { v0: displayTitle })
  const localeCode = arkmeIntlLocale()

  const listBody = (
    <div
      ref={containerRef}
      className={mode === 'drawer' ? 'arkme-archived-records-scroll is-drawer' : 'arkme-archived-records-scroll'}
      data-arkme-archived-topic-records={sourceRef}
      onScroll={event => {
        if (!hasMore || loading || error !== '' || accessRevoked) return
        const node = event.currentTarget
        if (node.scrollHeight - node.scrollTop - node.clientHeight < 180) {
          void loadPage(false, cursor)
        }
      }}
    >
      <style>{`
        ::highlight(${highlightName}) { background-color: rgba(233, 180, 47, .28); }
        body[data-ds-dark-theme] ::highlight(${highlightName}) { background-color: rgba(244, 194, 67, .32); }
      `}</style>
      {mode === 'embedded' && (
        <div className="arkme-archived-records-subheader">
          {onBack !== undefined && (
            <button
              type="button"
              className="arkme-archived-records-back"
              onClick={onBack}
              aria-label={tr('返回已归档快记主题列表')}
            >
              <ArrowLeft size={15} aria-hidden />
              <span>{tr('返回')}</span>
            </button>
          )}
          <span className="arkme-archived-records-subtitle" title={subtitleText}>{subtitleText}</span>
          <button
            type="button"
            className="arkme-archive-icon-btn"
            disabled={loading}
            aria-label={tr('刷新已归档快记')}
            title={tr('刷新')}
            onClick={() => { void loadPage(true) }}
          >
            <ArrowClockwise size={15} className={loading ? 'arkme-icon-spin' : undefined} aria-hidden />
          </button>
        </div>
      )}

      {!authenticated && <p className="arkme-archive-feedback">{tr('请先登录')}</p>}

      {error !== '' && (
        <div className="arkme-archive-feedback arkme-archive-error-bar" role="alert">
          <span>{tr(error)}</span>
          {!accessRevoked && (
            <button
              type="button"
              className="arkme-archive-action"
              onClick={() => {
                const retry = failedRequest ?? { reset: true }
                void loadPage(retry.reset, retry.cursor)
              }}
            >
              {tr('重试')}
            </button>
          )}
        </div>
      )}

      {authenticated && entries.length === 0 && loaded && !hasMore && error === '' && !accessRevoked && (
        <div className="arkme-archive-empty arkme-archived-records-empty" data-arkme-archived-topic-records-empty>
          <Archive size={48} weight="thin" aria-hidden />
          <p className="arkme-archive-empty-title">{tr('暂无已归档快记')}</p>
          <p className="arkme-archive-empty-hint">{tr('在主题内右键快记选择「归档」后，快记会保存在这里，可随时恢复到原主题。')}</p>
        </div>
      )}

      {entries.length > 0 && (
        <ul ref={listRef} className="arkme-archived-records-list" aria-label={tr('已归档快记列表')}>
          {entries.map(entry => {
            const uid = entry.item.itemUid
            const restoring = restoringUids.has(uid)
            const copyable = copyableRecordText(entry.item) !== ''
            const projection = markProjections.get(uid)
            return (
              <li
                key={uid}
                className="arkme-archived-record-card"
                data-arkme-archived-record-id={uid}
                onContextMenu={event => openCardMenu(entry, event)}
              >
                <div className="arkme-archived-record-body">
                  <div
                    ref={element => { registerCardContent(uid, element) }}
                    className="arkme-archived-record-content"
                    data-arkme-archived-inline-marks-count={projection && projection.locatedCount > 0 ? String(projection.locatedCount) : undefined}
                  >
                    <ArkmeMessageContent
                      item={entry.item}
                      sourceRef={sourceRef}
                      sourceDisplayName={displayTitle}
                      collapseText
                      highlightMentions={false}
                      readOnly
                    />
                    {projection && projection.fallbackRects.length > 0 && (
                      <div className="arkme-archived-record-mark-paint-layer" data-arkme-archived-record-mark-paint-layer aria-hidden>
                        {projection.fallbackRects.map((rect, index) => (
                          <span
                            key={`${uid}:${index}`}
                            className="arkme-archived-record-mark-paint"
                            data-arkme-archived-mark-paint="true"
                            style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                  {projection && projection.unlocated.length > 0 && (
                    <ArchivedRecordUnlocatedAnnotations
                      item={entry.item}
                      annotations={projection.unlocated}
                      hasChanged={projection.hasChanged}
                      currentDigest={digestsByUid.get(uid)}
                    />
                  )}
                  {accountKey && (
                    <ArchivedRecordReadOnlyReactions
                      accountKey={accountKey}
                      sourceRef={sourceRef}
                      topicHierarchyKey={topicHierarchyKey}
                      topicTitle={displayTitle}
                      item={entry.item}
                      actorName={actorName}
                      actorAvatarRef={actorAvatarRef}
                    />
                  )}
                </div>
                <footer className="arkme-archived-record-footer">
                  <span
                    className="arkme-archived-record-meta"
                    title={entry.item.sendAtMillis > 0 ? tr('记录于 {v0}', { v0: formatArkmeDateTime(entry.item.sendAtMillis, localeCode) }) : undefined}
                  >
                    {entry.state.displayArchiveAt > 0
                      ? tr('归档于 {v0}', { v0: formatArkmeDateTime(entry.state.displayArchiveAt, localeCode) })
                      : entry.item.sendAtMillis > 0
                        ? formatArkmeDateTime(entry.item.sendAtMillis, localeCode)
                        : ''}
                  </span>
                  <div className="arkme-archived-record-actions">
                    {copyable && (
                      <button
                        type="button"
                        className="arkme-archived-record-copy-btn"
                        aria-label={tr('复制文本')}
                        title={tr('复制文本')}
                        onClick={() => { void handleCopyText(entry) }}
                      >
                        <Copy size={14} aria-hidden />
                      </button>
                    )}
                    <button
                      type="button"
                      className="arkme-archived-record-unarchive-btn"
                      disabled={restoring}
                      data-arkme-archived-record-unarchive={uid}
                      onClick={() => { void handleUnarchive(entry) }}
                    >
                      {restoring
                        ? <CircleNotch size={14} className="arkme-icon-spin" aria-hidden />
                        : <ArrowCounterClockwise size={14} aria-hidden />}
                      <span>{restoring ? tr('取消归档中…') : tr('取消归档')}</span>
                    </button>
                  </div>
                </footer>
              </li>
            )
          })}
        </ul>
      )}

      {loading && (
        <div className="arkme-archive-loading" role="status" aria-label={tr('加载中')}>
          <CircleNotch size={18} aria-hidden />
        </div>
      )}

      {hasMore && !loading && error === '' && !accessRevoked && (
        <button
          type="button"
          className="arkme-archive-action arkme-archive-more"
          onClick={() => { void loadPage(false, cursor) }}
        >
          {tr('加载更多')}
        </button>
      )}

      {menu !== undefined && (
        <ArkmeActionMenu
          open
          label={tr('已归档快记操作')}
          point={menu.point}
          pointAnchor={menu.anchor}
          onClose={() => { setMenu(undefined) }}
          actions={[
            copyableRecordText(menu.entry.item) !== '' && {
              id: 'copy',
              label: tr('复制文本'),
              icon: <Copy size={16} aria-hidden />,
              onSelect: () => {
                const target = menu.entry
                setMenu(undefined)
                void handleCopyText(target)
              },
            },
            {
              id: 'unarchive',
              label: tr('取消归档'),
              icon: <ArrowCounterClockwise size={16} aria-hidden />,
              disabled: restoringUids.has(menu.entry.item.itemUid),
              onSelect: () => {
                const target = menu.entry
                setMenu(undefined)
                void handleUnarchive(target)
              },
            },
          ]}
        />
      )}

      {toast !== undefined && (
        typeof document === 'undefined'
          ? <div role="status" className="arkme-archive-feedback">{toast.text}</div>
          : (
            <Toast
              key={toast.sequence}
              text={toast.text}
              anchor={containerRef.current}
              icon={toast.kind === 'success'
                ? <span style={{ color: 'var(--dsw-alias-state-success-primary, #16a34a)' }}><IconCheckOutlineMedium /></span>
                : <span style={{ color: 'var(--dsw-alias-state-error-primary, #ef4444)' }}><IconWarningOutlineMedium /></span>}
              onDone={() => {
                setToast(current => current?.sequence === toast.sequence ? undefined : current)
              }}
            />
          )
      )}
    </div>
  )

  if (mode === 'embedded') {
    return (
      <div className="arkme-archived-records-embedded" data-arkme-archived-records-view="embedded">
        {listBody}
      </div>
    )
  }

  return (
    <div className="arkme-archived-records-drawer-content" data-arkme-archived-records-view="drawer">
      <ArkmeRightPanelHeader
        title={tr('已归档快记')}
        subtitle={subtitleText}
        onClose={() => { onClose?.() }}
        closeLabel={tr('关闭已归档快记')}
        actions={
          <button
            data-arkme-feedback="neutral"
            type="button"
            className="arkme-right-panel-header-button"
            style={{
              width: 30,
              height: 30,
              marginTop: -3,
              display: 'grid',
              placeItems: 'center',
              padding: 0,
              border: 0,
              borderRadius: 8,
              background: 'transparent',
              color: arkmeTheme.tertiary,
              cursor: 'pointer',
            }}
            disabled={loading}
            aria-label={tr('刷新已归档快记')}
            title={tr('刷新')}
            onClick={() => { void loadPage(true) }}
          >
            <ArrowClockwise size={16} className={loading ? 'arkme-icon-spin' : undefined} aria-hidden />
          </button>
        }
      />
      {listBody}
    </div>
  )
}

export function ArkmeArchivedRecordTopicsList() {
  useArkmeLocale()
  const { authenticated, accountKey, scope } = useArchivedRecordsSessionScope()
  const [topics, setTopics] = useState<ArkmeArchivedRecordTopic[]>([])
  const [selectedTopic, setSelectedTopic] = useState<ArkmeArchivedRecordTopic>()
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const requestRef = useRef<AbortController>()
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const topicsCountRef = useRef(topics.length)
  topicsCountRef.current = topics.length

  const load = useCallback(async () => {
    if (!authenticated) return
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller
    const activeScope = scopeRef.current
    setLoading(true)
    setError('')
    try {
      const result = await callArkme<ArkmeArchivedRecordTopic[]>('archives.records.topics', {}, controller.signal)
      if (controller.signal.aborted || scopeRef.current !== activeScope) return
      setTopics(result)
      setSelectedTopic(current => {
        if (!current) return undefined
        const refreshed = result.find(topic => topic.topicHierarchyKey === current.topicHierarchyKey)
        if (!refreshed) return current
        if (refreshed.privacyLocked) return undefined
        return {
          ...current,
          sourceRef: refreshed.sourceRef,
          title: refreshed.title,
          privacyLocked: false,
          count: refreshed.count,
          latestArchivedAt: refreshed.latestArchivedAt,
        }
      })
      setError('')
      setLoaded(true)
    } catch (caught) {
      if (controller.signal.aborted || scopeRef.current !== activeScope) return
      if (isArchivedRecordAccessRevoked(caught)) {
        setTopics([])
        setSelectedTopic(undefined)
        setError('当前内容已不可查看')
        setLoaded(true)
        return
      }
      setError(topicsCountRef.current === 0 ? '加载失败，请重试' : '暂时无法刷新，请重试')
      setLoaded(true)
    } finally {
      if (!controller.signal.aborted && scopeRef.current === activeScope) {
        setLoading(false)
      }
    }
  }, [authenticated])

  useEffect(() => {
    requestRef.current?.abort()
    setTopics([])
    setSelectedTopic(undefined)
    setLoading(false)
    setLoaded(false)
    setError('')
  }, [scope])

  useEffect(() => {
    if (!authenticated) return
    void load()
    return () => { requestRef.current?.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated, scope])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined' || !authenticated) return
    const refreshOnVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    const refresh = () => { void load() }
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refreshOnVisible)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refreshOnVisible)
    }
  }, [authenticated, load])

  useEffect(() => {
    if (!accountKey) return
    return recordArchiveStore.subscribeChanges(event => {
      if (event.scope === accountKey) void load()
    })
  }, [accountKey, load])

  if (selectedTopic !== undefined) {
    return (
      <ArkmeArchivedTopicRecordsView
        sourceRef={selectedTopic.sourceRef}
        topicTitle={selectedTopic.title}
        topicHierarchyKey={selectedTopic.topicHierarchyKey}
        mode="embedded"
        onBack={() => {
          setSelectedTopic(undefined)
          void load()
        }}
        onAccessRevoked={() => {
          setSelectedTopic(undefined)
          void load()
        }}
      />
    )
  }

  const localeCode = arkmeIntlLocale()

  return (
    <div className="arkme-archived-record-topics" data-arkme-archived-record-topics>
      {!authenticated && <p className="arkme-archive-feedback">{tr('请先登录')}</p>}
      {error !== '' && (
        <div className="arkme-archive-feedback arkme-archive-error-bar" role="alert">
          <span>{tr(error)}</span>
          <button type="button" className="arkme-archive-action" onClick={() => { void load() }}>
            {tr('重试')}
          </button>
        </div>
      )}
      {authenticated && topics.length === 0 && loaded && error === '' && (
        <div className="arkme-archive-empty arkme-archived-records-empty" data-arkme-archived-records-empty>
          <Archive size={48} weight="thin" aria-hidden />
          <p className="arkme-archive-empty-title">{tr('暂无已归档快记')}</p>
          <p className="arkme-archive-empty-hint">{tr('在主题内右键单条快记选择「归档」后，会按所属主题整理在这里。')}</p>
        </div>
      )}
      {topics.length > 0 && (
        <ul className="arkme-archive-list arkme-archived-topic-groups">
          {topics.map(topic => {
            const title = topic.privacyLocked ? tr('隐私主题') : topic.title
            const countLabel = tr('{v0} 条快记', { v0: String(topic.count) })
            const metaText = topic.latestArchivedAt > 0
              ? `${countLabel} · ${formatArkmeDateTime(topic.latestArchivedAt, localeCode)}`
              : countLabel
            return (
              <li key={topic.topicHierarchyKey} className="arkme-archive-row arkme-archived-topic-group-row">
                <button
                  type="button"
                  className="arkme-archive-topic arkme-archived-topic-group-btn"
                  disabled={topic.privacyLocked}
                  aria-label={topic.privacyLocked
                    ? tr('隐私主题，暂不支持在此查看已归档快记')
                    : tr('查看「{v0}」的已归档快记', { v0: title })}
                  data-arkme-archived-record-topic={topic.topicHierarchyKey}
                  onClick={() => {
                    if (!topic.privacyLocked) setSelectedTopic(topic)
                  }}
                >
                  <span className={topic.privacyLocked ? 'arkme-archived-topic-icon is-locked' : 'arkme-archived-topic-icon'}>
                    {topic.privacyLocked ? <LockSimple size={16} aria-hidden /> : <Archive size={16} aria-hidden />}
                  </span>
                  <span className="arkme-archive-title-group">
                    <span className="arkme-archive-title" title={title}>{title}</span>
                    <span className="arkme-archive-inherited">{metaText}</span>
                  </span>
                  {!topic.privacyLocked && (
                    <CaretRight size={15} className="arkme-archived-topic-chevron" aria-hidden />
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {loading && (
        <div className="arkme-archive-loading" role="status" aria-label={tr('加载中')}>
          <CircleNotch size={18} aria-hidden />
        </div>
      )}
    </div>
  )
}

export function ArkmeArchivedTopicRecordsDrawer({
  source,
  host,
  open,
  onClose,
  returnFocusTo,
  actorName,
  actorAvatarRef,
}: {
  source: ArkmeSourceItem
  host: RefObject<HTMLElement>
  open: boolean
  onClose: () => void
  returnFocusTo?: RefObject<HTMLElement | null> | undefined
  actorName?: string | undefined
  actorAvatarRef?: string | undefined
}) {
  useArkmeLocale()
  const panelRef = useRef<HTMLElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const resize = useResizableNoteDetail(panelRef, 'arkme-archived-records-drawer-width', tr('调整已归档快记面板宽度'))

  useEffect(() => {
    const restoreFocus = () => {
      const target = returnFocusTo?.current ?? previousFocusRef.current
      previousFocusRef.current = null
      if (target && target.isConnected) {
        target.focus({ preventScroll: true })
      }
    }
    if (open) {
      if (!wasOpenRef.current) {
        previousFocusRef.current = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
      }
      wasOpenRef.current = true
      panelRef.current?.focus({ preventScroll: true })
      const frame = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => {
          const panel = panelRef.current
          if (panel && typeof document !== 'undefined' && !panel.contains(document.activeElement)) {
            panel.focus({ preventScroll: true })
          }
        })
        : 0
      return () => {
        if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
      }
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false
      restoreFocus()
    }
    return undefined
  }, [open, returnFocusTo])

  useEffect(() => () => {
    if (!wasOpenRef.current) return
    wasOpenRef.current = false
    const target = returnFocusTo?.current ?? previousFocusRef.current
    previousFocusRef.current = null
    if (target && target.isConnected) {
      target.focus({ preventScroll: true })
    }
  }, [returnFocusTo])

  if (!open || host.current === null) return null

  return createPortal(
    <aside
      ref={panelRef}
      tabIndex={-1}
      className="arkme-archived-records-drawer"
      aria-label={tr('已归档快记')}
      data-arkme-archived-records-drawer="true"
      style={{
        position: 'absolute',
        top: ARKME_CONVERSATION_HEADER_HEIGHT,
        right: 0,
        bottom: 0,
        zIndex: 30,
        ...resize.style,
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
        background: arkmeTheme.base,
        color: arkmeTheme.text,
        borderLeft: `1px solid ${arkmeTheme.border}`,
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      {resize.handle}
      <ArkmeArchivedTopicRecordsView
        sourceRef={source.sourceRef}
        topicTitle={source.displayName}
        topicHierarchyKey={source.topicHierarchyKey}
        mode="drawer"
        onClose={onClose}
        actorName={actorName}
        actorAvatarRef={actorAvatarRef}
      />
    </aside>,
    host.current,
  )
}
