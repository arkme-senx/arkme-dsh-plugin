import { formatArkmeDate } from '../display-time-zone.js'
import { ArkmeCloseButton } from '../ArkmeCloseButton.js'
import { requireDirectMessageSendAllowed } from '../direct-message-admission.js'
import { tr, useArkmeLocale, arkmeIntlLocale } from '../locale.js'
import { arkmeSourceAllowsUserWrite } from '../../topic-policy.js'
import { sanitizeSelfFeedErrorMessage } from '../../self-feed-cursor.js'
import { X } from '@phosphor-icons/react/dist/icons/X'
import { CaretLeft } from '@phosphor-icons/react/dist/icons/CaretLeft'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { Check } from '@phosphor-icons/react/dist/icons/Check'
import { ArkmeDirectorySourceAvatar } from '../ArkmeAvatar.js'
import selfLightIcon from '../../../assets/recording-icons/icon_send_to_self_sidebar.svg'
import selfDarkIcon from '../../../assets/recording-icons/icon_send_to_self_sidebar_dark.svg'
import { buildArkmeSourceTree, flattenVisibleArkmeSourceTree } from '../source-tree.js'
import { RECORDING_FORWARD_MAX_TARGETS } from '../../recording-forward-contract.js'
import { RecordingDesktopIcon } from './RecordingDesktopIcon.js'
import { RecordingTranscriptButton } from './RecordingTranscriptButton.js'
import { useEffect, useRef, useState } from 'react'
import type { ArkmeSourceItem, ArkmeSourceList } from '../../types.js'
import { recordingForwardTargetKey as targetKey, type RecordingForwardAttempt } from './recording-forward-attempt.js'
import { callArkme } from '../api.js'
import { arkmeAuthStore } from '../auth-store.js'
import { arkmeSelfPrivacyAuthority } from '../self-privacy-authority.js'
import { reconcileSelfPrivacyNetworkEpoch } from '../self-privacy-coordinator.js'
import { arkmeUi } from '../ui-controller.js'
import { arkmeTheme as colors } from '../arkme-theme.js'

function isPersonalForwardSource(source: ArkmeSourceItem): boolean {
  return source.kind === 'send_to_self' || source.kind === 'default_category' || source.kind === 'topic'
}

function stripPersonalSourcePreview(source: ArkmeSourceItem): ArkmeSourceItem {
  if (!isPersonalForwardSource(source) || source.latestPreview === undefined) return source
  const copy: ArkmeSourceItem = { ...source }
  delete copy.latestPreview
  return copy
}

function TargetAvatar({ target, size }: { target: ArkmeSourceItem; size: number }) {
  return target.kind === 'send_to_self' || target.kind === 'topic'
    ? <span aria-hidden style={{ width: size, height: size, flex: 'none' }}><img data-arkme-theme-image="light" alt="" src={`data:image/svg+xml;base64,${selfLightIcon}`} width={size} height={size} style={{ display: 'block' }} /><img data-arkme-theme-image="dark" alt="" src={`data:image/svg+xml;base64,${selfDarkIcon}`} width={size} height={size} style={{ display: 'none' }} /></span>
    : <ArkmeDirectorySourceAvatar source={target} size={size} />
}

export function RecordingTranscriptForward({ attempt, onClose, onComplete, maxCommentLength = 20_000 }: {
  attempt: RecordingForwardAttempt; onClose(): void; onComplete(message: string): void; maxCommentLength?: number
}) {
  useArkmeLocale()
  const [directory, setDirectory] = useState<'root' | 'send_to_self'>('root')
  const [targets, setTargets] = useState<ArkmeSourceItem[]>([])
  const [selfTarget, setSelfTarget] = useState<ArkmeSourceItem>()
  const selfTargetController = useRef<AbortController>()
  const [nextCursor, setNextCursor] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [capability, setCapability] = useState<{ supported: boolean } | { error: string }>()
  const [filter, setFilter] = useState('')
  const [comment, setComment] = useState(attempt.commentText ?? '')
  const [selectionError, setSelectionError] = useState('')
  const [collapsedTopics, setCollapsedTopics] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<Map<string, ArkmeSourceItem>>(new Map())
  const [results, setResults] = useState<Map<string, string>>(new Map())
  const [sending, setSending] = useState(false)
  const controller = useRef<AbortController>()
  const directoryController = useRef<AbortController>()
  const capabilityController = useRef<AbortController>()
  const busy = useRef(false)
  const closed = useRef(false)
  const closeButton = useRef<HTMLButtonElement>(null)
  const recordSupported = capability !== undefined && 'supported' in capability && capability.supported
  const directoryRef = useRef(directory)
  directoryRef.current = directory
  const recordSupportedRef = useRef(recordSupported)
  recordSupportedRef.current = recordSupported
  const selfVerifiedPrivacyRef = useRef<{ revision: number; origin: 'self-target' | 'self-directory' }>()
  const loadSelfTargetRef = useRef<(restartAttempt?: number, forceRefresh?: boolean) => Promise<void>>(async () => {})
  const loadRef = useRef<(cursor?: string, restartAttempt?: number, forceRefresh?: boolean) => Promise<void>>(async () => {})
  const activeAccountScope = () => {
    const auth = arkmeAuthStore.getSnapshot().auth
    return auth?.status === 'authenticated' && auth.userId !== undefined
      ? `${auth.environment}:${String(auth.userId)}`
      : undefined
  }

  const checkCapability = async () => {
    capabilityController.current?.abort()
    const request = new AbortController(); capabilityController.current = request
    setCapability(undefined)
    try {
      const value = await callArkme<{ recordTargetsSupported: boolean }>('recordings.forward.capabilities', {}, request.signal)
      if (!request.signal.aborted) setCapability({ supported: value.recordTargetsSupported })
    } catch {
      if (!request.signal.aborted) setCapability({ error: '未能确认自己和主题的转发能力，联系人和群聊仍可使用' })
    }
  }

  useEffect(() => {
    closed.current = false
    const previous = document.activeElement
    closeButton.current?.focus()
    void checkCapability()
    let lastPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
    const stopPrivacy = arkmeUi.subscribe(() => {
      const nextPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
      if (nextPrivacyRevision === lastPrivacyRevision) return
      lastPrivacyRevision = nextPrivacyRevision
      if (closed.current) return
      const selfOrigin = selfVerifiedPrivacyRef.current?.revision === nextPrivacyRevision
        ? selfVerifiedPrivacyRef.current.origin
        : undefined
      if (selfOrigin !== undefined) selfVerifiedPrivacyRef.current = undefined
      if (selfOrigin !== 'self-target') {
        selfTargetController.current?.abort()
        setSelfTarget(undefined)
      }
      setSelected(previousSelected => {
        let changed = false
        const next = new Map<string, ArkmeSourceItem>()
        for (const [key, item] of previousSelected) {
          if (isPersonalForwardSource(item)) {
            if (!attempt.hasSent(key)) {
              changed = true
              continue
            }
            if (item.latestPreview !== undefined) {
              next.set(key, stripPersonalSourcePreview(item))
              changed = true
              continue
            }
          }
          next.set(key, item)
        }
        return changed ? next : previousSelected
      })
      if (directoryRef.current === 'send_to_self') {
        if (selfOrigin !== 'self-directory') {
          directoryController.current?.abort()
          setTargets([])
          setNextCursor(undefined)
          setLoading(false)
          void loadRef.current(undefined, 0, true)
        }
      } else {
        setTargets(previousTargets => previousTargets.map(stripPersonalSourcePreview))
        if (recordSupportedRef.current && selfOrigin !== 'self-target') {
          void loadSelfTargetRef.current(0, true)
        }
      }
    })
    return () => {
      closed.current = true; stopPrivacy(); selfTargetController.current?.abort(); capabilityController.current?.abort(); controller.current?.abort(); directoryController.current?.abort()
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])

  const loadSelfTarget = async (restartAttempt = 0, forceRefresh = false) => {
    selfTargetController.current?.abort()
    const request = new AbortController(); selfTargetController.current = request
    const readPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
    const readPrivacyToken = arkmeSelfPrivacyAuthority.currentToken()
    const accountScope = activeAccountScope()
    try {
      const page = await callArkme<ArkmeSourceList>('sources.list', {
        directory: 'send_to_self',
        limit: 50,
        ...(restartAttempt > 0 || forceRefresh ? { refresh: true } : {}),
      }, request.signal)
      if (request.signal.aborted || closed.current) return
      if (arkmeUi.getSelfPrivacyRevision() !== readPrivacyRevision) {
        setSelfTarget(undefined)
        if (restartAttempt < 2) void loadSelfTarget(restartAttempt + 1, true)
        return
      }
      if (accountScope !== undefined) {
        if (page.selfPrivacyEpoch !== undefined) {
          const nextExpectedRevision = arkmeUi.getSelfPrivacyRevision() + 1
          selfVerifiedPrivacyRef.current = { revision: nextExpectedRevision, origin: 'self-target' }
          const verification = reconcileSelfPrivacyNetworkEpoch(accountScope, page.selfPrivacyEpoch, {
            expectedToken: readPrivacyToken,
            providerInstanceId: page.providerInstanceId,
          })
          if (selfVerifiedPrivacyRef.current?.revision === nextExpectedRevision) {
            selfVerifiedPrivacyRef.current = undefined
          }
          if (!verification.accepted) {
            setSelfTarget(undefined)
            if (restartAttempt < 2) void loadSelfTarget(restartAttempt + 1, true)
            return
          }
          if (verification.epochChanged) setSelfTarget(undefined)
        } else if (arkmeSelfPrivacyAuthority.hasEstablishedEpoch(accountScope)
          || arkmeSelfPrivacyAuthority.isUnverified(accountScope)) {
          setSelfTarget(undefined)
          if (restartAttempt < 2) void loadSelfTarget(restartAttempt + 1, true)
          return
        }
      }
      const target = page.items.find(item => item.kind === 'send_to_self')
      if (target === undefined) throw new Error('未能读取发给自己入口，请重试')
      setSelfTarget(target)
      setSelected(previous => previous.has('send_to_self') ? new Map(previous).set('send_to_self', target) : previous)
    } catch {
      if (!request.signal.aborted && !closed.current) setLoadError('未能读取发给自己入口，联系人和群聊仍可使用')
    }
  }
  loadSelfTargetRef.current = loadSelfTarget

  useEffect(() => {
    if (recordSupported) void loadSelfTarget()
    return () => { selfTargetController.current?.abort() }
  }, [recordSupported])

  const load = async (cursor?: string, restartAttempt = 0, forceRefresh = false) => {
    directoryController.current?.abort()
    const request = new AbortController(); directoryController.current = request
    const requestDirectory = directory
    const readPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
    const readPrivacyToken = arkmeSelfPrivacyAuthority.currentToken()
    const accountScope = activeAccountScope()
    setLoading(true); setLoadError('')
    if (requestDirectory === 'root' && recordSupported && selfTarget === undefined) void loadSelfTarget()
    const clearPersonalDirectoryState = () => {
      setTargets([])
      setNextCursor(undefined)
      setSelfTarget(undefined)
      setSelected(previous => {
        const next = new Map([...previous].filter(([key, item]) => (
          attempt.hasSent(key) || !isPersonalForwardSource(item)
        )))
        return next.size === previous.size ? previous : next
      })
    }
    try {
      const page = await callArkme<ArkmeSourceList>('sources.list', {
        directory: requestDirectory,
        limit: 50,
        ...(cursor === undefined ? {} : { cursor }),
        ...(restartAttempt > 0 || forceRefresh ? { refresh: true } : {}),
      }, request.signal)
      if (request.signal.aborted || closed.current) return
      if (requestDirectory === 'send_to_self') {
        if (arkmeUi.getSelfPrivacyRevision() !== readPrivacyRevision) {
          clearPersonalDirectoryState()
          if (restartAttempt < 2) void load(undefined, restartAttempt + 1, true)
          return
        }
        if (accountScope !== undefined) {
          if (page.selfPrivacyEpoch !== undefined) {
            const isFirstPage = cursor === undefined
            const nextExpectedRevision = arkmeUi.getSelfPrivacyRevision() + 1
            if (isFirstPage) {
              selfVerifiedPrivacyRef.current = { revision: nextExpectedRevision, origin: 'self-directory' }
            }
            const verification = reconcileSelfPrivacyNetworkEpoch(accountScope, page.selfPrivacyEpoch, {
              expectedToken: readPrivacyToken,
              providerInstanceId: page.providerInstanceId,
            })
            if (selfVerifiedPrivacyRef.current?.revision === nextExpectedRevision) {
              selfVerifiedPrivacyRef.current = undefined
            }
            if (!verification.accepted || (verification.epochChanged && !isFirstPage)) {
              clearPersonalDirectoryState()
              if (restartAttempt < 2) {
                void load(undefined, restartAttempt + 1, true)
                return
              }
              setLoadError('内容正在同步，请稍后重试')
              return
            }
            if (verification.epochChanged) {
              setTargets([])
              setNextCursor(undefined)
            }
          } else if (arkmeSelfPrivacyAuthority.hasEstablishedEpoch(accountScope)
            || arkmeSelfPrivacyAuthority.isUnverified(accountScope)) {
            clearPersonalDirectoryState()
            if (restartAttempt < 2) {
              void load(undefined, restartAttempt + 1, true)
              return
            }
            setLoadError('内容正在同步，请稍后重试')
            return
          }
        }
      }
      const rawPageItems = requestDirectory === 'send_to_self' && cursor !== undefined
        ? page.items.filter(item => item.kind === 'topic')
        : page.items
      const pageItems = requestDirectory === 'root'
        ? rawPageItems.map(stripPersonalSourcePreview)
        : rawPageItems
      if (requestDirectory === 'send_to_self' && cursor === undefined) {
        const verifiedSelf = pageItems.find(item => item.kind === 'send_to_self')
        if (verifiedSelf !== undefined) setSelfTarget(verifiedSelf)
      }
      setSelected(previous => {
        const next = new Map(previous)
        for (const item of pageItems) if (next.has(targetKey(item))) next.set(targetKey(item), item)
        return next
      })
      setTargets(previous => {
        const values = new Map((cursor === undefined ? [] : previous).map(item => [targetKey(item), item]))
        for (const item of pageItems) if (arkmeSourceAllowsUserWrite(item) && targetKey(item) !== '') values.set(targetKey(item), item)
        return [...values.values()]
      })
      if (page.hasMore && (page.nextCursor === undefined || page.nextCursor === cursor)) {
        setLoadError('目标列表分页暂不可用，请刷新后重试'); setNextCursor(undefined)
      } else setNextCursor(page.hasMore ? page.nextCursor : undefined)
    } catch (reason) {
      if (request.signal.aborted || closed.current) return
      const code = (reason as { body?: { code?: string }; code?: string } | undefined)?.body?.code
        ?? (reason as { code?: string } | undefined)?.code ?? ''
      if (requestDirectory === 'send_to_self' && /privacy|self-feed-read-stale/.test(code)) {
        clearPersonalDirectoryState()
        if (cursor !== undefined && restartAttempt < 2) {
          void load(undefined, restartAttempt + 1, true)
          return
        }
      }
      const rawMessage = reason instanceof Error ? reason.message : '读取转发目标失败'
      setLoadError(sanitizeSelfFeedErrorMessage(code, rawMessage))
    }
    finally { if (!request.signal.aborted && !closed.current) setLoading(false) }
  }
  loadRef.current = load

  useEffect(() => { setTargets([]); setNextCursor(undefined); setFilter(''); void load(); return () => { directoryController.current?.abort() } }, [directory])

  const send = async () => {
    if (busy.current || selected.size === 0) return
    busy.current = true; setSending(true)
    const request = new AbortController(); controller.current = request
    try {
      const targets = [...selected.values()]
      for (const target of targets) if (!attempt.hasSent(targetKey(target))) await requireDirectMessageSendAllowed(target, request.signal)
      request.signal.throwIfAborted()
      const message = await attempt.send(targets, comment, request.signal, (key, result) => {
        setResults(previous => new Map(previous).set(key, result))
      })
      if (!request.signal.aborted && message !== undefined) onComplete(message)
    } catch (error) {
      if (!request.signal.aborted) setSelectionError(error instanceof Error ? error.message : tr("操作失败，请稍后重试"))
    } finally {
      busy.current = false
      if (!closed.current) setSending(false)
    }
  }

  const toggleTarget = (target: ArkmeSourceItem, checked: boolean) => {
    if (busy.current || attempt.hasSent(targetKey(target))) return
    setSelectionError('')
    if (checked && !selected.has(targetKey(target)) && selected.size >= RECORDING_FORWARD_MAX_TARGETS) { setSelectionError('最多选择 5 个发送对象'); return }
    setSelected(previous => {
      const next = new Map(previous); const key = targetKey(target)
      if (checked) { if (next.size < RECORDING_FORWARD_MAX_TARGETS || next.has(key)) next.set(key, target) } else next.delete(key)
      return next
    })
  }
  const keyword = filter.trim().toLocaleLowerCase()
  const directoryTargets = directory === 'root' && selfTarget !== undefined
    ? [selfTarget, ...targets.filter(target => target.kind !== 'send_to_self')]
    : targets
  const rows = directory === 'send_to_self' && keyword === ''
    ? flattenVisibleArkmeSourceTree(buildArkmeSourceTree(directoryTargets), collapsedTopics)
    : directoryTargets.filter(target => `${target.displayName} ${target.latestPreview ?? ''}`.toLocaleLowerCase().includes(keyword)).map(source => ({ source, depth: 0, hasChildren: false, expanded: false }))

  return <div style={{ position: 'fixed', inset: 0, zIndex: 1_100, display: 'grid', placeItems: 'center', padding: 'min(48px,5vh) min(48px,5vw)', boxSizing: 'border-box', background: 'var(--dsw-alias-bg-mask-1, rgba(19,22,26,.34))' }}><section role="dialog" aria-modal="true" aria-label={tr("转发录音片段")} onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose() }
    if (event.key === 'Tab') {
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled)'))
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus() }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus() }
    }
  }} style={{ width: 'min(520px,100%)', height: 'min(660px,100%)', minHeight: 'min(520px,100%)', overflow: 'hidden', display: 'flex', flexDirection: 'column', borderRadius: 16, background: colors.base, color: colors.text, border: `1px solid ${colors.border}`, boxShadow: colors.shadow }}>
    <header style={{ height: 54, flex: 'none', display: 'grid', gridTemplateColumns: '54px 1fr 54px', alignItems: 'center' }}>
      {directory === 'send_to_self' ? <RecordingTranscriptButton aria-label={tr("返回转发对象")} onClick={() => { setDirectory('root') }} style={{ border: 0, background: 'transparent', display: 'grid', placeItems: 'center' }}><CaretLeft size={20} /></RecordingTranscriptButton> : <span />}
      <strong style={{ fontSize: 16, textAlign: 'center', fontWeight: 600 }}>{directory === 'root' ? tr("转发给") : tr("发给自己")}</strong>
      <ArkmeCloseButton ref={closeButton} aria-label={tr("关闭录音转发")} onClick={onClose} style={{ border: 0, background: 'transparent', display: 'grid', placeItems: 'center', color: colors.tertiary }} />
    </header>
    <div style={{ margin: '4px 18px 12px', height: 38, flex: 'none', position: 'relative' }}>
      <span style={{ position: 'absolute', left: 13, top: 10, color: colors.caption }}><RecordingDesktopIcon name="search" size={17} /></span>
      <input aria-label={tr("搜索转发对象")} placeholder={tr("搜索")} value={filter} onChange={event => { setFilter(event.target.value) }} style={{ boxSizing: 'border-box', width: '100%', height: '100%', border: 0, borderRadius: 10, padding: '0 12px 0 40px', background: colors.layer2, color: colors.text, outline: 0, fontSize: 13 }} />
    </div>
    {directory === 'root' && recordSupported && selfTarget === undefined && loadError === '' && <small role="status" style={{ margin: '0 18px 8px', color: colors.secondary }}>{tr("正在读取发给自己入口…")}</small>}
    {capability === undefined && <small role="status" style={{ margin: '0 18px 8px', color: colors.secondary }}>{tr("正在检查自己和主题转发能力…")}</small>}
    {capability !== undefined && ('error' in capability
      ? <small role="alert" style={{ margin: '0 18px 8px', color: colors.danger }}>{capability.error}<RecordingTranscriptButton aria-label={tr("重新检查转发能力")} onClick={() => { void checkCapability() }}>{tr("重试")}</RecordingTranscriptButton></small>
      : !capability.supported && <small role="status" style={{ margin: '0 18px 8px', color: colors.secondary }}>{tr("服务端暂不支持向自己或主题转发录音")}</small>)}
    <div style={{ overflowY: 'auto', minHeight: 0, flex: 1, padding: '4px 18px 18px' }}>{rows.map(({ source: target, depth, hasChildren, expanded }) => {
      const key = targetKey(target); const sent = attempt.hasSent(key)
      const checked = sent || selected.has(key)
      const recordTarget = target.kind === 'send_to_self' || target.kind === 'topic'
      const disabled = sending || sent || (recordTarget && !recordSupported)
      return <div key={key} style={{ display: 'flex', alignItems: 'center', paddingLeft: depth * 18 }}>
        {hasChildren && <RecordingTranscriptButton aria-label={`${expanded ? '折叠' : tr("展开")}主题 ${target.displayName}`} onClick={() => { setCollapsedTopics(previous => { const next = new Set(previous); if (next.has(target.sourceRef)) next.delete(target.sourceRef); else next.add(target.sourceRef); return next }) }} style={{ width: 20, padding: 0, border: 0, background: 'transparent', transform: expanded ? 'rotate(90deg)' : undefined }}><CaretRight size={14} /></RecordingTranscriptButton>}
        <label style={{ minWidth: 0, flex: 1, display: 'grid', gridTemplateColumns: '20px 36px minmax(0,1fr) auto', gap: 10, padding: '9px 8px', alignItems: 'center', cursor: disabled ? 'default' : 'pointer', borderRadius: 8 }}>
          <span style={{ position: 'relative', width: 20, height: 20 }}><input type="checkbox" aria-label={tr("选择发送对象 {v0}", { v0: target.displayName })} disabled={disabled} checked={checked} onChange={event => { toggleTarget(target, event.target.checked) }} style={{ appearance: 'none', margin: 0, width: 20, height: 20, borderRadius: '50%', border: `1px solid ${checked ? colors.text : colors.caption}`, background: checked ? colors.text : 'transparent', cursor: 'inherit', opacity: disabled && !sent ? .4 : 1 }} />{checked && <Check aria-hidden size={14} weight="bold" style={{ position: 'absolute', left: 3, top: 3, color: colors.base, pointerEvents: 'none' }} />}</span>
          <TargetAvatar target={target} size={36} />
          <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 14, fontWeight: 500 }}>{target.displayName}</span>{target.latestPreview && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: colors.secondary }}>{target.latestPreview}</span>}</span>
          {sent ? <small>{tr("已转发")}</small> : target.activeAtMillis > 0 && <time style={{ fontSize: 12, color: colors.caption }}>{formatArkmeDate(target.activeAtMillis, arkmeIntlLocale(), { month: 'numeric', day: 'numeric' })}</time>}
        </label>
        {target.kind === 'send_to_self' && directory === 'root' && <RecordingTranscriptButton aria-label={tr("选择自己和主题")} disabled={!recordSupported} onClick={() => { setDirectory('send_to_self') }} style={{ width: 28, border: 0, padding: 0, background: 'transparent' }}><CaretRight size={16} /></RecordingTranscriptButton>}
      </div>
    })}{!loading && rows.length === 0 && loadError === '' && <p style={{ textAlign: 'center', fontSize: 12, color: colors.secondary }}>{keyword ? '未找到匹配的对象' : '暂无转发目标'}</p>}
    {loadError !== '' && <div role="alert">{loadError}<RecordingTranscriptButton disabled={loading} onClick={() => { void load(nextCursor) }}>{tr("重试")}</RecordingTranscriptButton></div>}
    {loading && <span role="status">{tr("正在读取目标…")}</span>}{nextCursor !== undefined && <RecordingTranscriptButton disabled={loading} onClick={() => { void load(nextCursor) }}>{tr("加载更多目标")}</RecordingTranscriptButton>}
    </div>
    {selectionError && <small role="alert" style={{ margin: '0 18px 8px', color: colors.danger }}>{selectionError}</small>}
    {selected.size > 0 && <footer aria-label={tr("已选转发目标")} style={{ flex: 'none', padding: '10px 16px 14px', borderTop: `1px solid ${colors.border}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 30 }}><span style={{ fontSize: 14, fontWeight: 600 }}>{tr("发送给：")}</span>{[...selected].map(([key, target]) => <span key={key} title={target.displayName}><TargetAvatar target={target} size={26} /></span>)}</div>
      <div style={{ height: 1, margin: '8px 2px 6px', background: colors.border }} />
      <div aria-label={tr("录音转发预览")} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 34, fontSize: 12 }}><RecordingDesktopIcon name="forward" size={18} /><div style={{ minWidth: 0, flex: 1 }}><div>{tr("录音片段（")}{attempt.items.length}）</div><div style={{ color: colors.tertiary, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{attempt.items[0]?.speakerProvisional === true ? tr('待识别') : attempt.items[0]?.speakerLabel}：{attempt.items[0]?.text}</div></div></div>
      <div style={{ position: 'relative', marginTop: 6, borderRadius: 12, background: colors.layer2 }}>
        <textarea rows={1} aria-label={tr("转发附言")} placeholder={tr("说点什么...")} value={comment} maxLength={maxCommentLength} readOnly={attempt.commentText !== undefined} onChange={event => { setComment(event.target.value) }} style={{ width: '100%', minHeight: 54, maxHeight: 102, resize: 'none', border: 0, outline: 0, padding: '17px 66px 17px 16px', boxSizing: 'border-box', background: 'transparent', color: colors.text, font: 'inherit', fontSize: 14, lineHeight: '20px', display: 'block' }} />
        <RecordingTranscriptButton aria-label={sending ? '正在转发' : '发送录音'} disabled={sending || [...selected.keys()].every(key => attempt.hasSent(key))} onClick={() => { void send() }} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', width: 40, height: 40, border: 0, borderRadius: '50%', padding: 0, display: 'grid', placeItems: 'center', background: colors.primaryAction, color: colors.onPrimaryAction }}><RecordingDesktopIcon name="forward" size={22} /></RecordingTranscriptButton>
      </div>
      {results.size > 0 && <div role="status" style={{ maxHeight: 64, overflowY: 'auto', fontSize: 12, lineHeight: '18px', marginTop: 6 }}>{[...selected].map(([key, target]) => results.has(key) && <div key={key} style={{ color: attempt.hasSent(key) ? colors.secondary : colors.danger }}>{target.displayName}：{results.get(key)}</div>)}</div>}
    </footer>}
  </section></div>
}
