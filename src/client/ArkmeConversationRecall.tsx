import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowUUpLeft } from '@phosphor-icons/react/dist/icons/ArrowUUpLeft'
import { CheckCircle } from '@phosphor-icons/react/dist/icons/CheckCircle'
import { Circle } from '@phosphor-icons/react/dist/icons/Circle'
import { Info } from '@phosphor-icons/react/dist/icons/Info'
import { RECALL_MODES, type RecallCommand, type RecallMode, type RecallPolicyEvent,
  type RecallPolicyState, type RecallSnapshot, type RecallSnapshotTarget, type RecallTarget } from '../conversation-recall.js'
import { callArkme } from './api.js'
import { ArkmeActionMenu } from './ArkmeDshMenu.js'
import { ArkmeConfirmDialog } from './ArkmeConfirmDialog.js'
import { ArkmeConversationMessageBubble } from './ArkmeConversationMessageBubble.js'
import { ArkmeMessageSnapshotDialog } from './ArkmeMessageSnapshotDialog.js'
import { ArkmeMessageTimestamp } from './ArkmeMessageTimestamp.js'
import type { ArkmeMessageSnapshotDetail, ArkmeTimelineItem } from '../types.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeConversationMessageLayout as layout, arkmeConversationMessageText } from './conversation-message-presentation.js'
import { tr, useArkmeLocale } from './locale.js'

const modes: Record<RecallMode, { title: string; detail: string }> = {
  unread_or_10m: { title: '默认规则', detail: '无人已读时，可随时撤回。有人已读后，仅限发送起 10 分钟内。' },
  disabled: { title: '禁止撤回', detail: '新消息发送后不可撤回。' },
  '2m': { title: '限时 2 分钟', detail: '无论是否已读，发送后 2 分钟内可撤回。' },
}
const notes = {
  private_chat: '双方同意后，仅对新发送的消息生效。',
  group_chat: '仅群主可修改，对新发送的消息生效。',
  team: '仅团队所有者可修改，对新发送的消息生效。',
} as const
type Context = keyof typeof notes
const errorText = (error: unknown) => error instanceof Error ? tr(error.message) : tr('操作失败，请重试')
const conflict = (error: unknown) => typeof error === 'object' && error !== null
  && (error as { body?: { code?: string } }).body?.code === 'recall-policy-conflict'

export function recallPolicyMenuItem(invoke: () => void) {
  return { id: 'recall-policy', label: tr('撤回规则'), icon: <ArrowUUpLeft size={18} aria-hidden />, invoke }
}

export function ArkmeRecallPolicyPanel({ target, context, onClose, revision }: {
  target: RecallTarget; context: Context; onClose(): void; revision?: string | number | undefined
}) {
  useArkmeLocale()
  const id = useId()
  const [policy, setPolicy] = useState<RecallPolicyState>()
  const [reading, setReading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [retryCount, setRetryCount] = useState(0)
  const pending = useRef<Extract<RecallCommand, { mode: RecallMode }>>()
  const work = useRef<AbortController>()
  const readOnIdle = useRef(false)
  const close = useRef(onClose)
  close.current = onClose
  const chat = 'sourceRef' in target ? target.sourceRef : undefined
  const team = 'conversationRef' in target ? target.conversationRef : undefined

  useEffect(() => () => work.current?.abort(), [])

  useEffect(() => {
    if (work.current) { readOnIdle.current = true; return }
    const controller = new AbortController()
    setReading(true)
    setReadError('')
    void callArkme<RecallPolicyState>('conversation.recall-policy.query',
      chat ? { sourceRef: chat } : { conversationRef: team }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setPolicy(result) })
      .catch(caught => { if (!controller.signal.aborted) setReadError(errorText(caught)) })
      .finally(() => { if (!controller.signal.aborted) setReading(false) })
    return () => controller.abort()
  }, [chat, team, revision, retryCount])

  const choose = async (mode: RecallMode) => {
    if (!policy || reading || work.current || context === 'team' && policy.canManage !== true) return
    const retry = pending.current
    if (retry && retry.mode !== mode) return
    if (!retry && policy.mode === mode) { close.current(); return }
    const command = retry ?? { action: context === 'private_chat' ? 'propose' : 'set',
      mode, expectedVersion: policy.version, requestUid: crypto.randomUUID() }
    pending.current = command
    const controller = new AbortController()
    work.current = controller
    setBusy(true)
    setError('')
    try {
      await callArkme('conversation.recall-policy.change', { ...target, command }, controller.signal)
      if (!controller.signal.aborted) close.current()
    } catch (caught) {
      if (controller.signal.aborted) return
      if (conflict(caught)) { pending.current = undefined; setPolicy(undefined); readOnIdle.current = true }
      setError(errorText(caught))
    } finally {
      work.current = undefined
      if (!controller.signal.aborted) {
        setBusy(false)
        if (readOnIdle.current) { readOnIdle.current = false; setRetryCount(n => n + 1) }
      }
    }
  }
  const title = tr('撤回规则')
  return <ArkmeConfirmDialog layout="picker" titleId={id} title={title} busy={busy}
    dialogStyle={{ width: 'min(405px, 100%)' }} onClose={() => { if (!work.current) close.current() }}>
    <div className="arkme-recall-rule-content">
      <h2 aria-hidden="true">{title}</h2>
      {policy && <>
        <p>{tr('当前生效')} · {tr(modes[policy.mode].title)}</p>
        <div className="arkme-recall-options">
          {RECALL_MODES.map(mode => <button key={mode} type="button" className="arkme-recall-option"
            disabled={busy || reading || !!readError || (pending.current && pending.current.mode !== mode) || (context === 'team' && policy.canManage !== true)}
            aria-current={mode === policy.mode ? 'true' : undefined} onClick={() => { void choose(mode) }}>
            <span><strong>{tr(modes[mode].title)}</strong><small>{tr(modes[mode].detail)}</small></span>
            {pending.current?.mode === mode && (busy || error) ? <small>{tr(busy ? '处理中…' : '重试')}</small>
              : mode === policy.mode ? <CheckCircle size={20} weight="fill" aria-hidden /> : <Circle size={20} aria-hidden />}
          </button>)}
        </div>
        <p>{tr(notes[context])}</p>
      </>}
      {!policy && reading && <p role="status">{tr('正在读取设置')}</p>}
      {readError && <div className="arkme-recall-error" role="alert">{readError} <button type="button"
        onClick={() => setRetryCount(n => n + 1)}>{tr('重试')}</button></div>}
      {error && <p className="arkme-recall-error" role="alert">{error}</p>}
    </div>
  </ArkmeConfirmDialog>
}

export function ArkmeRecallPolicyCard({ event, sourceRef, participant }: {
  event: RecallPolicyEvent; sourceRef: string; participant: string
}) {
  useArkmeLocale()
  const [resolved, setResolved] = useState<RecallPolicyEvent>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const work = useRef<AbortController>()
  const current = resolved ?? event
  useEffect(() => () => work.current?.abort(), [])
  const action = async (decision: 'accept' | 'reject') => {
    if (!current.proposalRef || work.current) return
    const request = new AbortController()
    work.current = request
    setBusy(true)
    setError('')
    try {
      const value = await callArkme<RecallPolicyEvent>('conversation.recall-policy.change', {
        sourceRef, command: { action: decision, proposalRef: current.proposalRef },
      }, request.signal)
      if (!request.signal.aborted) setResolved(value)
    } catch (caught) {
      if (!request.signal.aborted) {
        if (conflict(caught)) {
          const { proposalRef: _, ...stale } = current
          setResolved(stale)
        }
        setError(errorText(caught))
      }
    } finally {
      work.current = undefined
      if (!request.signal.aborted) setBusy(false)
    }
  }
  const option = modes[current.mode]
  return <div className={current.own ? 'arkme-recall-card own' : 'arkme-recall-card'}>
    <strong><ArrowUUpLeft size={15} aria-hidden />{tr('撤回规则变更')}</strong>
    <p>{tr('{v0}希望将撤回规则调整为', { v0: current.own ? tr('你') : participant })}</p>
    <div className="arkme-recall-card-mode"><strong>{tr(option.title)}</strong><p>{tr(option.detail)}</p></div>
    {current.status === 'pending' && current.proposalRef ? <>
      <p>{tr(notes.private_chat)}</p>
      <div className="arkme-recall-card-actions">
        <button type="button" disabled={busy} onClick={() => { void action('reject') }}>{tr('拒绝')}</button>
        <button type="button" disabled={busy} onClick={() => { void action('accept') }}>{tr('同意')}</button>
      </div>
    </> : !error && <p role="status">{tr(current.status === 'accepted' ? '已同意 · 对后续发送的消息生效'
      : current.status === 'rejected' ? '已拒绝 · 原撤回规则保持不变' : current.own ? '等待对方确认' : '提议已失效')}</p>}
    {error && <p role="alert">{error}</p>}
  </div>
}

export function recallPolicyUpdatedText(mode: RecallMode) {
  return tr('撤回规则已更新为“{v0}”', { v0: tr(modes[mode].title) })
}

export function ArkmeRecalledMessage({ own, avatar, header, sentAt, bottomGap, senderLabel, onDetail, pending }: {
  own: boolean; avatar: ReactNode; header?: ReactNode; sentAt: number; bottomGap?: number | undefined;
  senderLabel?: string | undefined; onDetail?: (() => void) | undefined; pending?: boolean | undefined
}) {
  useArkmeLocale()
  const [position, setPosition] = useState<{ left: number; top: number }>()
  const label = tr(pending ? '撤回中…' : '此消息已撤回')
  const interactive = own && onDetail !== undefined && !pending
  return <div style={{ ...layout.messageLine, ...(own ? layout.messageLineMe : {}), marginBottom: bottomGap ?? layout.messageLine.marginBottom }}>
    {avatar}
    <div style={{ ...layout.messageBody, ...(own ? layout.messageBodyMe : {}) }}>
      {header}
      <ArkmeConversationMessageBubble direction={own ? 'self' : 'other'} className="arkme-recalled-bubble"
        style={{ cursor: interactive ? 'pointer' : 'default' }}
        aria-label={interactive || pending ? label : senderLabel}
        {...(interactive ? { role: 'button', tabIndex: 0, 'aria-haspopup': 'menu', 'aria-expanded': position !== undefined,
          onContextMenu: event => { event.preventDefault(); event.stopPropagation(); setPosition({ left: event.clientX, top: event.clientY }) },
          onClick: event => { const rect = event.currentTarget.getBoundingClientRect(); setPosition({ left: rect.left, top: rect.bottom }) },
          onKeyDown: event => {
            if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
            event.preventDefault()
            event.stopPropagation()
            const rect = event.currentTarget.getBoundingClientRect()
            setPosition({ left: rect.left, top: rect.bottom })
          },
        } : {})}>
        <div data-arkme-message-content="message"><p data-arkme-plain-text style={{ ...arkmeConversationMessageText, color: arkmeTheme.secondary }}>{label}</p></div>
        <ArkmeMessageTimestamp at={sentAt} />
      </ArkmeConversationMessageBubble>
    </div>
    {interactive && position && <ArkmeActionMenu label={tr('消息操作')} point={{ x: position.left, y: position.top }} autoFocus
      actions={[{ id: 'recall-detail', label: tr('快记详情'), icon: <Info size={16} aria-hidden />, onSelect: () => { setPosition(undefined); onDetail() } }]}
      onClose={() => setPosition(undefined)} />}
  </div>
}

export function ArkmeRecallDetail({ target, onClose }: { target: RecallSnapshotTarget; onClose(): void }) {
  useArkmeLocale()
  const [snapshot, setSnapshot] = useState<RecallSnapshot>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const request = new AbortController()
    setSnapshot(undefined)
    setError('')
    void callArkme<RecallSnapshot>('conversation.recall-snapshot', { ...target }, request.signal)
      .then(result => { if (!request.signal.aborted) setSnapshot(result) })
      .catch(caught => { if (!request.signal.aborted) setError(errorText(caught)) })
    return () => request.abort()
  }, [target, attempt])
  const value = snapshot?.content
  const item: ArkmeTimelineItem | undefined = value && snapshot ? {
    itemUid: 'recalled-message', textContent: value.text, title: '', senderName: '', isMe: true,
    sendAtMillis: snapshot.sentAtMillis, status: 1,
  } : undefined
  const detail: ArkmeMessageSnapshotDetail | undefined = item && value ? {
    itemUid: item.itemUid,
    textContent: value.text,
    ...(value.durationSeconds === undefined ? {} : { recordDurationMillis: value.durationSeconds * 1000 }),
    ...(value.views === undefined ? {} : { viewTimes: value.views }),
    ...(value.shares === undefined ? {} : { shareTimes: value.shares }),
    ...(value.locationLabel === undefined ? {} : { locationLabel: value.locationLabel }),
    ...(value.startedAtMillis === undefined ? {} : { startAtMillis: value.startedAtMillis }),
    ...(value.completedAtMillis === undefined ? {} : { completeAtMillis: value.completedAtMillis }),
    captureContext: {
      ...(value.device === undefined ? {} : { clientName: value.device }),
      ...(value.network === undefined ? {} : { networkName: value.network }),
      ...(value.batteryPercent === undefined ? {} : { electric: value.batteryPercent }),
    },
    backgroundSound: value.backgroundRecorded === undefined ? 'unknown' : value.backgroundRecorded ? 'available' : 'not-recorded',
  } : undefined
  return <ArkmeMessageSnapshotDialog historical loading={!snapshot && !error} recalledAtMillis={snapshot?.recalledAtMillis}
    {...(item && detail ? { item, detail } : {})} {...(error ? { loadError: error } : {})}
    onRetry={() => setAttempt(n => n + 1)} onClose={onClose} />
}
