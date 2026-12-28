// PARITY_SPEC: docs/feature-parity/group-anti-spam-governance.md
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ArkmeGroupMemberMessagesPurgeResult,
  ArkmeGroupModerationLogItem,
  ArkmeGroupModerationLogPage,
  ArkmeSourceItem,
} from '../types.js'
import { arkmeTheme } from './arkme-theme.js'
import { callArkme } from './api.js'
import { ArkmeConfirmDialog } from './ArkmeConfirmDialog.js'
import { ArkmeRightPanelHeader } from './ArkmeRightPanelHeader.js'
import { formatArkmeDateTime } from './display-time-zone.js'
import {
  errorMessage,
  groupControlStyles as styles,
} from './group-chat-controls-shared.js'
import { arkmeIntlLocale, tr, useArkmeLocale } from './locale.js'

export function formatGroupModerationLogSummary(item: ArkmeGroupModerationLogItem): string {
  const parts: string[] = []
  switch (item.actionKind) {
    case 'remove_and_purge':
      parts.push(`将「${item.targetDisplayName}」移出群聊`)
      if (item.purgeStatus === 'purging') {
        parts.push(item.recalledMessageCount > 0 ? `消息撤回清理中（已撤回 ${item.recalledMessageCount} 条）` : '消息撤回清理中')
      } else {
        parts.push(`已撤回 ${item.recalledMessageCount} 条消息`)
      }
      break
    case 'remove_only':
      parts.push(`将「${item.targetDisplayName}」移出群聊`)
      parts.push('未撤回群内消息')
      break
    case 'retroactive_purge':
      parts.push(`补撤回「${item.targetDisplayName}」本群全部消息`)
      if (item.purgeStatus === 'purging') {
        parts.push('清理中')
      } else {
        parts.push(`共 ${item.recalledMessageCount} 条`)
      }
      break
    case 'withdraw_single':
      parts.push(`撤回「${item.targetDisplayName}」的 1 条群消息`)
      break
    default:
      parts.push(`处置「${item.targetDisplayName}」`)
      break
  }
  if (item.preventRejoin) {
    parts.push('已禁止再次加入')
  }
  return parts.join(' · ')
}

export function GroupModerationLogsPanel(props: {
  source: ArkmeSourceItem
  open: boolean
  onClose: () => void
  onStatus: (message: string) => void
  onPurged?: () => void
}) {
  useArkmeLocale()
  const [items, setItems] = useState<ArkmeGroupModerationLogItem[]>([])
  const [cursor, setCursor] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [busyOpUid, setBusyOpUid] = useState('')
  const [loadError, setLoadError] = useState('')
  const [mutationError, setMutationError] = useState('')
  const [confirmationTarget, setConfirmationTarget] = useState<ArkmeGroupModerationLogItem>()
  const requestRef = useRef<AbortController>()
  const mutationRef = useRef<AbortController>()
  const busyOpUidRef = useRef('')
  const mountedRef = useRef(true)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestRef.current?.abort()
      mutationRef.current?.abort()
    }
  }, [])

  const load = useCallback((nextCursor?: string) => {
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller
    setLoading(true)
    setLoadError('')
    void callArkme<ArkmeGroupModerationLogPage>('group.moderation.logs', {
      sourceRef: props.source.sourceRef,
      limit: 30,
      ...(nextCursor === undefined ? {} : { cursor: nextCursor }),
    }, controller.signal).then(page => {
      if (requestRef.current !== controller) return
      setItems(current => nextCursor === undefined
        ? page.items
        : [...current, ...page.items.filter(item => !current.some(existing => existing.operationUid === item.operationUid))])
      setCursor(page.hasMore ? page.nextCursor : undefined)
    }).catch(caught => {
      if (!controller.signal.aborted) setLoadError(errorMessage(caught) || '管理操作记录读取失败，请稍后重试')
    }).finally(() => {
      if (requestRef.current !== controller) return
      requestRef.current = undefined
      setLoading(false)
    })
  }, [props.source.sourceRef])

  useEffect(() => {
    if (!props.open) {
      setLoading(false)
      setBusyOpUid('')
      setConfirmationTarget(undefined)
      return
    }
    setItems([])
    setCursor(undefined)
    setBusyOpUid('')
    setLoadError('')
    setMutationError('')
    setConfirmationTarget(undefined)
    load()
    return () => {
      requestRef.current?.abort()
      mutationRef.current?.abort()
      busyOpUidRef.current = ''
    }
  }, [load, props.open])

  useEffect(() => {
    if (!props.open || typeof document === 'undefined') return
    closeButtonRef.current?.focus({ preventScroll: true })
  }, [props.open])

  useEffect(() => {
    if (!props.open || typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || confirmationTarget !== undefined || busyOpUidRef.current !== '') return
      event.preventDefault()
      props.onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [confirmationTarget, props.onClose, props.open])

  const executeRetroactivePurge = useCallback((item: ArkmeGroupModerationLogItem) => {
    if (busyOpUidRef.current !== '' || !item.retroactivePurgeRef) return
    const controller = new AbortController()
    mutationRef.current = controller
    busyOpUidRef.current = item.operationUid
    setBusyOpUid(item.operationUid)
    setMutationError('')
    void callArkme<ArkmeGroupMemberMessagesPurgeResult>('group.moderation.purge-member-messages', {
      sourceRef: props.source.sourceRef,
      retroactivePurgeRef: item.retroactivePurgeRef,
    }, controller.signal).then(result => {
      if (!mountedRef.current || mutationRef.current !== controller) return
      setItems(current => current.map(entry => entry.operationUid === item.operationUid
        ? { ...entry, canRetroactivePurge: false, purgeMessages: true, purgeStatus: result.purgeStatus, recalledMessageCount: result.recalledMessageCount }
        : entry))
      setConfirmationTarget(undefined)
      props.onPurged?.()
      props.onStatus(result.alreadyPurged
        ? `「${item.targetDisplayName}」在本群的消息此前已撤回`
        : result.purgeStatus === 'purging'
          ? `已启动撤回「${item.targetDisplayName}」在本群的全部消息`
          : `已补撤回「${item.targetDisplayName}」在本群的 ${result.recalledMessageCount} 条消息`)
      load()
      globalThis.queueMicrotask(() => { closeButtonRef.current?.focus({ preventScroll: true }) })
    }).catch(caught => {
      if (mountedRef.current && mutationRef.current === controller && !controller.signal.aborted) {
        setMutationError(errorMessage(caught) || '补撤回失败，请稍后重试')
      }
    }).finally(() => {
      if (mutationRef.current !== controller) return
      mutationRef.current = undefined
      busyOpUidRef.current = ''
      if (mountedRef.current) setBusyOpUid('')
    })
  }, [load, props.onPurged, props.onStatus, props.source.sourceRef])

  if (!props.open) return null
  return <>
    <div style={styles.drawerScrim} aria-hidden onPointerDown={event => {
      event.preventDefault()
      if (busyOpUidRef.current === '') props.onClose()
    }} />
    <aside
      style={styles.restrictionDrawer}
      role="dialog"
      aria-modal="true"
      aria-labelledby="arkme-group-moderation-logs-title"
      data-arkme-group-moderation-logs-panel="true"
      aria-busy={busyOpUid !== '' || undefined}
    >
      <ArkmeRightPanelHeader
        title={tr('管理操作记录')}
        titleId="arkme-group-moderation-logs-title"
        onClose={props.onClose}
        closeLabel={tr('关闭管理操作记录')}
        closeRef={closeButtonRef}
        closeDisabled={busyOpUid !== ''}
      />
      <p style={styles.restrictionDescription}>{tr('展示本群成员移除与群主消息撤回流水；当时未勾选撤回的移除记录可事后补撤回。')}</p>
      <div style={styles.restrictionBody}>
        {loading && items.length === 0 ? <div style={styles.loading}>{tr('正在读取管理操作记录…')}</div> : null}
        {!loading && loadError === '' && items.length === 0 ? <div style={styles.empty}>{tr('暂无管理操作记录')}</div> : null}
        {items.map(item => <div key={item.operationUid} style={{ ...styles.restrictionRow, alignItems: 'flex-start' }} data-arkme-moderation-log-id={item.operationUid}>
          <span style={styles.memberMain}>
            <span style={{ ...styles.memberName, whiteSpace: 'normal', lineHeight: '19px' }}>{formatGroupModerationLogSummary(item)}</span>
            <span style={styles.restrictionStatus}>
              {`${item.actorDisplayName} · ${formatArkmeDateTime(item.occurredAtMillis, arkmeIntlLocale(), {
                month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
              })}`}
            </span>
          </span>
          {item.canRetroactivePurge && item.retroactivePurgeRef ? <button
            data-arkme-feedback="neutral"
            data-arkme-retroactive-purge-button="true"
            type="button"
            disabled={busyOpUid !== ''}
            style={{ ...styles.restrictionAction, color: arkmeTheme.danger, opacity: busyOpUid === '' ? 1 : .45, flexShrink: 0 }}
            onClick={() => { setMutationError(''); setConfirmationTarget(item) }}
          >{tr('补撤回全部消息')}</button> : null}
        </div>)}
        {loadError === '' ? null : <div role="alert" style={styles.restrictionError}>
          <span style={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>{loadError}</span>
          <button data-arkme-feedback="neutral" type="button" disabled={loading} style={styles.restrictionRetry} onClick={() => { load(cursor) }}>{tr('重试')}</button>
        </div>}
        {cursor !== undefined && loadError === '' ? <button data-arkme-feedback="neutral" type="button" disabled={loading} style={{ ...styles.restrictionLoadMore, opacity: loading ? .45 : 1 }} onClick={() => { load(cursor) }}>
          {loading ? tr('加载中…') : tr('加载更多')}
        </button> : null}
      </div>
    </aside>
    {confirmationTarget === undefined ? null : <ArkmeConfirmDialog
      titleId="arkme-group-retroactive-purge-title"
      title={tr('补撤回该成员全部群消息？')}
      description={tr('撤回后，所有群成员将不再看到「{v0}」在本群发送的历史消息内容与头像，原位置仅显示「消息已被群主撤回」。', { v0: confirmationTarget.targetDisplayName })}
      error={mutationError}
      busy={busyOpUid === confirmationTarget.operationUid}
      confirmLabel={tr('确认撤回')}
      busyLabel={tr('撤回中…')}
      confirmTone="danger"
      onClose={() => { setMutationError(''); setConfirmationTarget(undefined) }}
      onConfirm={() => { executeRetroactivePurge(confirmationTarget) }}
    />}
  </>
}
