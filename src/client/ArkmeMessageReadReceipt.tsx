// PARITY_SPEC: docs/feature-parity/team-group-read-receipts.md
import { ArkmeReadReceiptPanel, ArkmeReadReceiptMember, readReceiptStyles as styles } from './ArkmeReadReceiptPanel.js'
export { arkmeMessageReadReceiptPanelLayout } from './ArkmeReadReceiptPanel.js'
import { tr, useArkmeLocale } from './locale.js'
import {
  useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ReactNode,
} from 'react'
import type {
  ArkmeMessageReadReceiptDetail,
  ArkmeMessageReadReceiptSummary,
  ArkmeSourceItem,
  ArkmeTimelineItem,
} from '../types.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import { conversationMessageAuditDisposition, isConversationMessagePubliclyVisible } from './conversation-message-merge.js'
import { useConversationMembers } from './use-conversation-members.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { ArkmeGroupMemberPresenceDot } from './ArkmePresenceDot.js'
import { useGroupPresenceDemand } from './group-member-presence-store.js'
import type { MemberActionTarget } from './member-interaction.js'
import { ArkmeMentionReadProvider } from './mention-read-status.js'
import { ArkmeReadReceiptControl, readReceiptLineStyle } from './ArkmeReadReceiptControl.js'
import {
  arkmeMessageReadReceipts,
  type ArkmeMessageReadReceiptTarget,
} from './message-read-receipt-store.js'

function summaryLabel(summary: ArkmeMessageReadReceiptSummary): string {
  return tr("已读 {v0} / 未读 {v1}", { v0: summary.readCount, v1: summary.unreadCount })
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message.trim() !== '' ? error.message : tr("加载失败")
}

type MemberReceiptPanelProps = {
  anchor: HTMLButtonElement | null
  target: ArkmeMessageReadReceiptTarget
  source: ArkmeSourceItem
  onOpenMember?: ((member: MemberActionTarget) => void) | undefined
  onClose: () => void
}

function ArkmeMessageReadReceiptDetailPanel(props: MemberReceiptPanelProps) {
  useArkmeLocale()
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot).auth
  const account = auth?.status === 'authenticated' && auth.userId !== undefined ? `${auth.environment}:${auth.userId}` : undefined
  const generation = useSyncExternalStore(arkmeMessageReadReceipts.subscribe, arkmeMessageReadReceipts.getAccountGeneration)
  if (account === undefined) return null
  const identity = JSON.stringify([account, generation, props.target.sourceRef, props.target.itemUid, props.target.sequence])
  return <MemberReceiptPanelContent key={identity} {...props} account={account} />
}

function MemberReceiptPanelContent(props: MemberReceiptPanelProps & { account: string | undefined }) {
  useArkmeLocale()
  const members = useConversationMembers(props.account, props.source)
  const membersByRef = useMemo(() => new Map(members.items.map(member => [member.memberRef, member])), [members.items])
  const [state, setState] = useState<{
    status: 'loading' | 'ready' | 'error'
    detail?: ArkmeMessageReadReceiptDetail
    message?: string
  }>({ status: 'loading' })
  const requestRevision = useRef(0)

  const load = useCallback((force = false) => {
    const revision = ++requestRevision.current
    setState(current => ({ ...current, status: 'loading' }))
    void arkmeMessageReadReceipts.detail(props.target, force)
      .then(detail => {
        if (revision === requestRevision.current) setState({ status: 'ready', detail })
      })
      .catch(error => {
        if (revision === requestRevision.current) setState(current => ({ ...((error as { body?: { retryable?: boolean } }).body?.retryable === false ? {} : current), status: 'error', message: errorText(error) }))
      })
  }, [props.target])

  useEffect(() => {
    const release = arkmeMessageReadReceipts.observeDetail(props.target, () => { load() })
    load()
    return () => { requestRevision.current += 1; release() }
  }, [load, props.target])

  const receiptPresenceRefs = useMemo(() => {
    if (props.source.kind !== 'group_chat' || props.source.accessKind === 'team_delegation') return []
    const refs: string[] = []
    for (const receipt of state.detail?.items ?? []) {
      const known = membersByRef.get(receipt.memberRef)
      if (known?.isSelf) continue
      if (known !== undefined && known.status !== 'active') continue
      if (receipt.memberRef) refs.push(receipt.memberRef)
    }
    return refs
  }, [membersByRef, props.source.accessKind, props.source.kind, state.detail?.items])
  useGroupPresenceDemand(
    props.account,
    props.source,
    `receipt:${props.target.itemUid}:${String(props.target.sequence)}`,
    receiptPresenceRefs,
    props.source.kind === 'group_chat' && props.source.accessKind !== 'team_delegation' && receiptPresenceRefs.length > 0,
    { priority: 1, debounceMs: 0 },
  )

  return <ArkmeReadReceiptPanel anchor={props.anchor} label={tr('群消息已读详情')} onClose={props.onClose}>
        {state.status === 'loading' && state.detail === undefined && <div role="status" style={styles.panelState}>{tr("加载中...")}</div>}
        {state.status === 'error' && <button
          type="button" role="alert" title={state.message} style={{ ...styles.panelState, ...styles.panelRetry }}
          onClick={() => { load(true) }}
        >{tr("加载失败")}</button>}
        {state.detail !== undefined && state.detail.items.length === 0 && <div style={styles.panelState}>{tr("暂无更多人员信息")}</div>}
        {state.detail?.items.map(receipt => {
          const knownMember = membersByRef.get(receipt.memberRef)
          const directoryPresentationVerified = members.complete && members.error === undefined
          const member = {
            ...receipt,
            displayName: knownMember?.displayName ?? receipt.displayName,
            avatarRef: knownMember === undefined
              ? receipt.avatarRef
              : (knownMember.avatarRef ?? (directoryPresentationVerified ? undefined : receipt.avatarRef)),
          }
          const showPresence = props.source.kind === 'group_chat'
            && props.source.accessKind !== 'team_delegation'
            && !knownMember?.isSelf
            && (knownMember === undefined || knownMember.status === 'active')
          const onOpenMember = props.onOpenMember
          const memberTarget: MemberActionTarget = knownMember ?? {
            memberRef: member.memberRef,
            displayName: member.displayName,
            isSelf: false,
            ...(member.avatarRef === undefined ? {} : { avatarRef: member.avatarRef }),
            statsKnown: false,
          }
          return <ArkmeReadReceiptMember
            key={member.memberRef}
            name={member.displayName}
            read={member.readStatus === 'read'}
            readAt={member.readAtMillis}
            avatar={<ArkmeUserAvatar lazy {...(member.avatarRef === undefined ? {} : { avatarRef: member.avatarRef })}
              {...(member.avatarFallback === undefined ? {} : { fallback: member.avatarFallback })}
              size={24} label={tr('{v0} 的头像', { v0: member.displayName })} />}
            presenceDot={showPresence
              ? <ArkmeGroupMemberPresenceDot
                  account={props.account}
                  source={props.source}
                  memberRef={member.memberRef}
                  size={8}
                  ringColor={arkmeTheme.base}
                />
              : undefined}
            {...(onOpenMember === undefined ? {} : {
              onClick: () => {
                props.onClose()
                onOpenMember(memberTarget)
              },
            })}
          />
        })}
  </ArkmeReadReceiptPanel>
}

export function ArkmeMessageReadReceipt(props: {
  source: ArkmeSourceItem
  item: ArkmeTimelineItem
  defaultUnread?: boolean
  onOpenMember?: ((member: MemberActionTarget) => void) | undefined
}) {
  useArkmeLocale()
  const [hostElement, setHostElement] = useState<HTMLSpanElement | null>(null)
  const registrationRef = useRef<{ setVisible(visible: boolean): void; dispose(): void } | undefined>(undefined)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const publiclyVisible = isConversationMessagePubliclyVisible(props.item)
  const target = useMemo<ArkmeMessageReadReceiptTarget | undefined>(() => {
    if (!props.item.isMe || !publiclyVisible
      || props.item.sequence === undefined || props.item.sequence <= 0
      || (props.source.kind !== 'private_chat' && props.source.kind !== 'group_chat')) return undefined
    return {
      sourceRef: props.source.sourceRef,
      sourceKey: props.source.sourceKey ?? props.source.sourceRef,
      ...(props.source.canonicalChatSourceKey === undefined ? {} : { canonicalSourceKey: props.source.canonicalChatSourceKey }),
      ...(props.source.accessKind === undefined ? {} : { accessKind: props.source.accessKind }),
      conversationKind: props.source.kind,
      itemUid: props.item.itemUid,
      sequence: props.item.sequence,
    }
  }, [props.item.isMe, props.item.itemUid, props.item.sequence, publiclyVisible, props.source.kind, props.source.accessKind, props.source.canonicalChatSourceKey, props.source.sourceKey, props.source.sourceRef])
  useSyncExternalStore(
    arkmeMessageReadReceipts.subscribe,
    arkmeMessageReadReceipts.getSnapshot,
    arkmeMessageReadReceipts.getSnapshot,
  )

  useEffect(() => {
    if (target === undefined) {
      registrationRef.current = undefined
      return
    }
    const registration = arkmeMessageReadReceipts.register(target)
    registrationRef.current = registration
    return () => {
      registrationRef.current = undefined
      registration.dispose()
    }
  }, [target])

  useEffect(() => {
    const registration = registrationRef.current
    if (target === undefined || registration === undefined) return
    if (typeof IntersectionObserver === 'undefined') {
      registration.setVisible(true)
      return
    }
    if (hostElement === null) {
      registration.setVisible(false)
      return
    }
    const observer = new IntersectionObserver(entries => {
      const visible = entries.some(entry => entry.target === hostElement && entry.isIntersecting)
      registration.setVisible(visible)
    }, { rootMargin: '120px 0px' })
    observer.observe(hostElement)
    return () => {
      observer.disconnect()
    }
  }, [target, hostElement])

  const defaultUnread = props.defaultUnread === true
    && props.item.isMe && publiclyVisible
    && (props.source.kind === 'private_chat' || props.source.kind === 'group_chat')
  const entry = target === undefined ? undefined : arkmeMessageReadReceipts.get(target)
  const summary = entry?.summary
  const isEmptyDelegated = props.source.accessKind === 'team_delegation'
    && entry?.status === 'ready'
    && summary !== undefined
    && summary.totalMemberCount === 0
    && summary.readCount === 0
    && summary.unreadCount === 0
  const hasTruth = summary !== undefined && summary.totalMemberCount > 0
  const canOpen = !isEmptyDelegated && hasTruth && target?.conversationKind === 'group_chat'

  useEffect(() => {
    if (!canOpen && detailOpen) setDetailOpen(false)
  }, [canOpen, detailOpen])

  if (target === undefined && !defaultUnread) return null
  if (isEmptyDelegated) {
    return <span ref={setHostElement} data-arkme-read-receipt="empty" aria-hidden="true"
      style={{ display: 'inline-block', width: 1, height: 1, overflow: 'hidden', pointerEvents: 'none', opacity: 0 }} />
  }
  const isFailure = entry?.status === 'error' && !hasTruth
  const isProvisional = !hasTruth && (defaultUnread || entry?.provisionalUnread === true || entry?.status === 'provisional')
  let indicator: 'unread' | 'all-read' | 'partial-read' | 'error' | 'placeholder'
  let label: string
  if (isProvisional) {
    indicator = 'unread'
    label = isFailure ? '已读状态同步失败，点击重试' : '未读'
  } else if (isFailure) {
    indicator = 'error'
    label = '已读状态同步失败，点击重试'
  } else if (hasTruth && summary.readCount <= 0 && summary.unreadCount > 0) {
    indicator = 'unread'
    label = '未读'
  } else if (hasTruth && summary.unreadCount <= 0 && summary.readCount > 0) {
    indicator = 'all-read'
    label = target?.conversationKind === 'group_chat' ? summaryLabel(summary) : '已读'
  } else if (hasTruth && summary.readCount > 0) {
    indicator = 'partial-read'
    label = summaryLabel(summary)
  } else {
    indicator = 'placeholder'
    label = '已读状态同步中'
  }

  return <ArkmeReadReceiptControl hostRef={setHostElement} buttonRef={buttonRef} state={indicator} status={entry?.status ?? (defaultUnread ? 'provisional' : 'unknown')}
    {...(indicator === 'partial-read' && summary ? { count: summary.readCount } : {})}
    label={canOpen ? tr("{v0}，查看成员已读详情", { v0: label }) : label}
    {...(canOpen || isFailure ? { onClick: () => {
      if (target === undefined) return
      if (isFailure) arkmeMessageReadReceipts.retry(target)
      else setDetailOpen(current => !current)
    } } : {})}
    {...(detailOpen ? { onEscape: () => setDetailOpen(false) } : {})}>
    {detailOpen && canOpen && target !== undefined && <ArkmeMessageReadReceiptDetailPanel
      anchor={buttonRef.current} target={target} source={props.source}
      {...(props.onOpenMember === undefined ? {} : { onOpenMember: props.onOpenMember })}
      onClose={() => setDetailOpen(false)} />}
  </ArkmeReadReceiptControl>
}

export function ArkmeMessageReadReceiptLine(props: {
  source: ArkmeSourceItem
  item: ArkmeTimelineItem
  defaultUnread?: boolean
  sendingLabel?: string
  sendingKey?: string
  sendingStartedAtMillis?: number
  hideReceipt?: boolean
  wide?: boolean
  onOpenMember?: ((member: MemberActionTarget) => void) | undefined
  children: ReactNode
}) {
  useArkmeLocale()
  const elementRef = useRef<HTMLDivElement>(null)
  const line = <div
    ref={elementRef}
    data-arkme-message-content-line={props.item.itemUid}
    style={{
      ...readReceiptLineStyle,
      // A self-message body may occupy the full available width for long content.
      // Keep its bubble/receipt pair pinned to the right edge in that case.
      justifyContent: props.item.isMe ? 'flex-end' : 'flex-start',
      ...(props.wide === true ? { width: '100%' } : {}),
    }}
  >
    {props.item.isMe && (props.sendingLabel
      ? <ArkmeReadReceiptControl state="sending" label={props.sendingLabel}
          sendingKey={props.sendingKey ?? props.item.itemUid}
          {...(props.sendingStartedAtMillis === undefined ? {} : { sendingStartedAtMillis: props.sendingStartedAtMillis })} />
      : !props.hideReceipt && <ArkmeMessageReadReceipt source={props.source} item={props.item} defaultUnread={props.defaultUnread === true} {...(props.onOpenMember === undefined ? {} : { onOpenMember: props.onOpenMember })} />)}
    {props.children}
  </div>
  return props.source.accessKind === 'team_delegation' ? line
    : <ArkmeMentionReadProvider source={props.source} item={props.item} elementRef={elementRef}>{line}</ArkmeMentionReadProvider>
}

export function ArkmeMessageAuditStatus(props: {
  source: ArkmeSourceItem
  item: ArkmeTimelineItem
  own?: boolean
}) {
  useArkmeLocale()
  if (props.source.accessKind === 'team_delegation'
    || (props.source.kind !== 'private_chat' && props.source.kind !== 'group_chat')
    || props.item.status !== 1) return null
  const disposition = conversationMessageAuditDisposition(props.item)
  if (disposition === 'public') return null
  const own = props.own ?? props.item.isMe
  const rejected = disposition === 'rejected'
  return <div
    role="status"
    aria-label={tr('消息审核状态')}
    data-arkme-message-audit-status={disposition}
    style={{
      fontSize: 12,
      lineHeight: 1.5,
      color: rejected ? arkmeTheme.danger : arkmeTheme.secondary,
      maxWidth: '100%',
      overflowWrap: 'anywhere',
      textAlign: own ? 'right' : 'left',
    }}
  >
    {rejected ? tr('审核未通过，仅自己可见') : tr('已发送，待审核')}
  </div>
}
