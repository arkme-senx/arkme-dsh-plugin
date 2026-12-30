// PARITY_SPEC: docs/feature-parity/unified-forward-target-directory.md (跨端对齐必读：统一转发目标目录、个人 Bot 规则与防漂移红线)
import { Globe } from '@phosphor-icons/react/dist/icons/Globe'
import type { WorldPublishOrigin } from '../world-publish-source.js'
import { openWorldPublish } from './world-publish-entry.js'
import { arkmeAuthStore } from './auth-store.js'
import { tr } from './locale.js'
import { ArkmeMessageContextMenu } from './ArkmeMessageContextMenu.js'
import { UnifiedForwardDialog, type UnifiedForwardAttempt } from './UnifiedForwardDialog.js'
import { forwardTargetKey } from './unified-forward-targets.js'
import { copyText } from './clipboard-text.js'
import { captureMessageContextMenu } from './message-text-selection.js'
import { messageSelectionStyles, ArkmeSelectActionIcon } from './message-selection-presentation.js'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react'
import type {
  ArkmeMessageCopyLinkResult,
  ArkmeSourceItem,
  ArkmeSourceSendResult,
} from '../types.js'
import type { TeamGroupIdentity } from '../team-group-contract.js'
import { callArkme, ArkmeClientError } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'

export interface ArkmeMessageSelectionItem {
  id: string
  copyText: string
}

export interface ArkmeMessageActionViewItem extends ArkmeMessageSelectionItem {
  worldOrigin?: WorldPublishOrigin
  actionRef: string
  conversationRef: string
  copyLinkAvailable: boolean
  forwardAvailable: boolean
}

export function arkmeMessageActionConversationRef(
  items: readonly ArkmeMessageActionViewItem[],
): string | undefined {
  if (items.length === 0 || items.some(item => item.conversationRef.trim() === '')) return undefined
  const references = new Set(items.map(item => item.conversationRef.trim()).filter(value => value !== ''))
  return references.size === 1 ? [...references][0] : undefined
}

export interface ArkmeMessageActionRequestIdentityState {
  selectionKey: string
  ids: Record<string, { requestId: string; recordUid: string; commentRecordUid: string; sendAtMillis: number }>
}

export function arkmeMessageActionSelection(
  items: readonly ArkmeMessageActionViewItem[],
  selectedIds: ReadonlySet<string>,
): ArkmeMessageActionViewItem[] {
  return items.filter(item => selectedIds.has(item.id) && item.actionRef.trim() !== '')
}

export function arkmeToggleMessageActionSelection(
  selectedIds: ReadonlySet<string>,
  itemId: string,
  limit = 100,
): Set<string> | undefined {
  const next = new Set(selectedIds)
  if (next.has(itemId)) next.delete(itemId)
  else if (next.size < limit) next.add(itemId)
  if (next.size === 0) return undefined
  return next
}

export function arkmeMessageActionCopyText(item: ArkmeMessageSelectionItem): string {
  return item.copyText.trim()
}

export function arkmeMessageActionStableRequestIds(
  current: ArkmeMessageActionRequestIdentityState | undefined,
  selectionKey: string,
  targetSourceRefs: readonly string[],
): ArkmeMessageActionRequestIdentityState {
  if (current?.selectionKey === selectionKey) {
    const ids = { ...current.ids }
    for (const target of targetSourceRefs) ids[target] ??= {
      requestId: crypto.randomUUID(),
      recordUid: crypto.randomUUID(),
      commentRecordUid: crypto.randomUUID(),
      sendAtMillis: Date.now(),
    }
    return { selectionKey, ids }
  }
  return {
    selectionKey,
    ids: Object.fromEntries(targetSourceRefs.map(target => [target, {
      requestId: crypto.randomUUID(),
      recordUid: crypto.randomUUID(),
      commentRecordUid: crypto.randomUUID(),
      sendAtMillis: Date.now(),
    }])),
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof ArkmeClientError) return error.body.message
  return error instanceof Error ? error.message : String(error)
}


function MessageActionIcon({ kind, size = 18 }: { kind: 'copy' | 'link' | 'select' | 'forward' | 'close'; size?: number }) {
  if (kind === 'copy') return <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden><rect x="6" y="6" width="11" height="11" rx="2" stroke="currentColor" strokeWidth="1.5" /><path d="M14 6V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h1" stroke="currentColor" strokeWidth="1.5" /></svg>
  if (kind === 'link') return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden><path d="M13.1 10.9a5.75 5.75 0 0 1 0 8.1 5.75 5.75 0 0 1-8.1 0 5.75 5.75 0 0 1 0-8.1M10.6 13.4a5.75 5.75 0 0 1 0-8.1 5.75 5.75 0 0 1 8.1 0 5.75 5.75 0 0 1 0 8.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
  if (kind === 'select') return <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden><path d="m2 4 1.3 1.3L6 2.7M9 4h9M2 10l1.3 1.3L6 8.7M9 10h9M2 16l1.3 1.3L6 14.7M9 16h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
  if (kind === 'forward') return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden><path d="m7.4 6.3 8.5-2.8c3.8-1.3 5.9.8 4.6 4.6l-2.8 8.5c-1.9 5.7-5 5.7-6.9 0L10 14.1l-2.6-.9c-5.7-1.9-5.7-5 0-6.9Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><path d="m10.1 13.7 3.6-3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden><path d="m2 2 12 12M14 2 2 14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
}

const styles: Record<string, CSSProperties> = {
  selectBar: messageSelectionStyles.selectBar,
  selectButton: messageSelectionStyles.selectBarButton,
  icon: messageSelectionStyles.selectBarIconTile,
  status: {
    position: 'fixed', left: '50%', bottom: 102, zIndex: 1800, transform: 'translateX(-50%)',
    padding: '8px 12px', borderRadius: 9, background: 'rgba(23,25,28,.9)', color: '#fff',
    fontSize: 12, lineHeight: '18px', pointerEvents: 'none',
  },
}

const MESSAGE_ACTION_REQUEST_TIMEOUT_MS = 30_000

interface MenuState { itemId: string; left: number; top: number; selectedText: string | undefined }
interface PickerState {
  accountKey: string
  attempt: UnifiedForwardAttempt
  previewTitle: string
  previewSubtitle: string
}

export function useArkmeMessageActions(input: {
  scopeKey: string
  /** Personal/chat records use the established source operations, distinct from Agent/Bot refs. */
  sourceActions?: boolean
  items: readonly ArkmeMessageActionViewItem[]
  /** Visible selection facts, independent of the signed action capabilities. */
  selectionItems?: readonly ArkmeMessageSelectionItem[]
  /** Only owners with an explicit deletion flow expose this action. */
  deleteSelection?: {
    disabledReason(items: readonly ArkmeMessageSelectionItem[]): string | undefined
    onRequest(items: readonly ArkmeMessageSelectionItem[]): void
  }
  onForwarded?: (target: ArkmeSourceItem, result: ArkmeSourceSendResult) => void
}) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>()
  const [menu, setMenu] = useState<MenuState>()
  const [picker, setPicker] = useState<PickerState>()
  const [busy, setBusy] = useState<'copy-link' | 'forward'>()
  const [status, setStatus] = useState('')
  const revisionRef = useRef(0)
  const requestIdsRef = useRef<ArkmeMessageActionRequestIdentityState>()
  const itemsRef = useRef(input.items)
  itemsRef.current = input.items
  const selected = useMemo(() => selectedIds === undefined ? [] : arkmeMessageActionSelection(input.items, selectedIds), [input.items, selectedIds])
  const selectable = useMemo(() => input.selectionItems ?? input.items.filter(item => item.actionRef.trim() !== ''), [input.selectionItems, input.items])
  const selectedContent = useMemo(() => selectable.filter(item => selectedIds?.has(item.id)), [selectable, selectedIds])
  const completeBatch = selected.length > 0 && selected.length === selectedContent.length && selected.length <= 100
    && arkmeMessageActionConversationRef(selected) !== undefined
  const deleteDisabledReason = input.deleteSelection?.disabledReason(selectedContent)
  const deleteDisabled = selectedContent.length === 0 || busy !== undefined || !!deleteDisabledReason

  const showStatus = useCallback((value: string, revision = revisionRef.current) => {
    if (revision !== revisionRef.current) return
    setStatus(value)
    window.setTimeout(() => {
      if (revision === revisionRef.current) setStatus(current => current === value ? '' : current)
    }, 2_800)
  }, [])

  useEffect(() => {
    revisionRef.current += 1
    setSelectedIds(undefined)
    setMenu(undefined)
    setPicker(undefined)
    setBusy(undefined)
    setStatus('')
    requestIdsRef.current = undefined
    return () => { revisionRef.current += 1 }
  }, [input.scopeKey])

  useEffect(() => {
    if (selectedIds === undefined) return
    const visible = new Set(selectable.filter(item => selectedIds.has(item.id)).map(item => item.id))
    if (visible.size === 0) setSelectedIds(undefined)
    else if (visible.size !== selectedIds.size) setSelectedIds(visible)
  }, [selectable, selectedIds])


  const openMenu = useCallback((item: ArkmeMessageActionViewItem, event: ReactMouseEvent<HTMLElement>) => {
    const point = captureMessageContextMenu(event, event.currentTarget)
    if (busy !== undefined) return
    setMenu({
      itemId: item.id,
      ...point,
    })
  }, [busy])

  const enter = useCallback((item: ArkmeMessageActionViewItem) => {
    if ((input.selectionItems === undefined && item.actionRef.trim() === '') || busy !== undefined) return
    setMenu(undefined)
    setSelectedIds(new Set([item.id]))
  }, [busy, input.selectionItems])

  const toggle = useCallback((item: ArkmeMessageSelectionItem) => {
    if (busy !== undefined || !selectable.some(value => value.id === item.id)) return
    if (input.selectionItems !== undefined) {
      setSelectedIds(current => arkmeToggleMessageActionSelection(current ?? new Set(), item.id, Infinity))
      return
    }
    const actionItem = input.items.find(value => value.id === item.id)!
    setSelectedIds(current => {
      const selectedItems = arkmeMessageActionSelection(input.items, current ?? new Set())
      if (!current?.has(item.id) && arkmeMessageActionConversationRef([...selectedItems, actionItem]) === undefined) {
        showStatus('不能跨会话多选')
        return current
      }
      return arkmeToggleMessageActionSelection(current ?? new Set(), item.id)
    })
  }, [busy, input.items, input.selectionItems, selectable, showStatus])

  const selectMany = useCallback((keys: ReadonlySet<string>) => {
    if (busy !== undefined || picker !== undefined || input.selectionItems === undefined) return
    const valid = selectable.filter(item => keys.has(item.id)).map(item => item.id)
    if (valid.length === 0) return
    setMenu(undefined)
    setSelectedIds(current => new Set([...(current ?? []), ...valid]))
  }, [busy, picker, input.selectionItems, selectable])

  const copyValue = useCallback(async (value: string) => {
    const revision = revisionRef.current
    setMenu(undefined)
    if (value === '') { showStatus('当前消息没有可复制文本', revision); return }
    try { await copyText(value); showStatus('已复制', revision) }
    catch (error) { showStatus(errorMessage(error) || '复制失败，请稍后重试', revision) }
  }, [showStatus])
  const copyOne = useCallback((item: ArkmeMessageSelectionItem) => copyValue(arkmeMessageActionCopyText(item)), [copyValue])

  const copyLink = useCallback(async (items: readonly ArkmeMessageActionViewItem[]) => {
    if (busy !== undefined || items.length === 0 || items.length > 100 || items.some(item => !item.copyLinkAvailable)) return
    const revision = revisionRef.current
    const conversationRef = arkmeMessageActionConversationRef(items)
    if (conversationRef === undefined) { showStatus('不能跨会话复制链接', revision); return }
    setMenu(undefined)
    setBusy('copy-link')
    const controller = new AbortController()
    const timeout = window.setTimeout(() => { controller.abort() }, MESSAGE_ACTION_REQUEST_TIMEOUT_MS)
    try {
      const result = await callArkme<ArkmeMessageCopyLinkResult>(input.sourceActions ? 'source.message-copy-link' : 'message-actions.copy-link', {
        ...(input.sourceActions ? { sourceRef: conversationRef } : { conversationRef }),
        actionRefs: items.map(item => item.actionRef),
      }, controller.signal)
      if (revision !== revisionRef.current) return
      await copyText(result.url)
      if (revision !== revisionRef.current) return
      setSelectedIds(undefined)
      showStatus('已复制链接')
    } catch (error) {
      if (revision === revisionRef.current) showStatus(controller.signal.aborted ? '复制链接超时，请重试' : errorMessage(error) || '分享失败，请重试')
    } finally {
      window.clearTimeout(timeout)
      if (revision === revisionRef.current) setBusy(undefined)
    }
  }, [busy, showStatus, input.sourceActions])

  const openForward = useCallback((items: readonly ArkmeMessageActionViewItem[]) => {
    setMenu(undefined)
    if (busy !== undefined || items.length === 0 || items.length > 100 || items.some(item => !item.forwardAvailable)) { showStatus('所选消息暂不支持转发'); return }
    const conversationRef = arkmeMessageActionConversationRef(items)
    if (conversationRef === undefined) { showStatus('不能跨会话转发'); return }
    const auth = arkmeAuthStore.getSnapshot().auth
    if (auth?.status !== 'authenticated' || auth.userId === undefined) { showStatus('请先登录'); return }
    const accountKey = `${auth.environment}:${String(auth.userId)}`
    const itemIds = items.map(item => item.id)
    const forwardSelectionKey = `${conversationRef}\u0000${itemIds.join(',')}`
    const attempted = new Set<string>()
    const sent = new Set<string>()
    const frozenIdentities = new Map<string, { representation?: TeamGroupIdentity['selection']; speakAsPersonal?: boolean }>()
    let frozenComment: string | undefined
    const attempt: UnifiedForwardAttempt = {
      get commentText() { return frozenComment },
      hasAttempt: key => attempted.has(key),
      hasSent: key => sent.has(key),
      async send(target, comment, signal, representation, speakAsPersonal) {
        signal.throwIfAborted()
        const forwardedItems = itemsRef.current.filter(item => itemIds.includes(item.id) && item.actionRef.trim() !== '')
        if (forwardedItems.length !== itemIds.length || forwardedItems.some(item => !item.forwardAvailable)) {
          throw new Error('所选消息已变化，请退出后重新选择')
        }
        const liveConversationRef = arkmeMessageActionConversationRef(forwardedItems)
        if (liveConversationRef === undefined) throw new Error('不能跨会话转发')
        if (target.kind === 'team' && input.sourceActions !== true) throw new Error('当前消息暂不支持转发到团队会话')
        frozenComment ??= comment.trim()
        const key = forwardTargetKey(target)
        let frozenIdentity = frozenIdentities.get(key)
        if (frozenIdentity === undefined) {
          frozenIdentity = {
            ...(representation && target.kind === 'source' ? { representation: structuredClone(representation.selection) } : {}),
            ...(speakAsPersonal && !representation && target.kind === 'source' ? { speakAsPersonal: true } : {}),
          }
          frozenIdentities.set(key, frozenIdentity)
        }
        attempted.add(key)
        requestIdsRef.current = arkmeMessageActionStableRequestIds(requestIdsRef.current, forwardSelectionKey, [key])
        const identity = requestIdsRef.current.ids[key] ?? {
          requestId: crypto.randomUUID(),
          recordUid: crypto.randomUUID(),
          commentRecordUid: crypto.randomUUID(),
          sendAtMillis: Date.now(),
        }
        const controller = new AbortController()
        const abort = () => { controller.abort() }
        signal.addEventListener('abort', abort, { once: true })
        const timeout = window.setTimeout(() => { controller.abort() }, MESSAGE_ACTION_REQUEST_TIMEOUT_MS)
        try {
          const result = await callArkme<ArkmeSourceSendResult>(input.sourceActions ? 'source.forward-messages' : 'message-actions.forward', {
            ...(input.sourceActions
              ? {
                  sourceRef: liveConversationRef,
                  relationUid: identity.commentRecordUid,
                  expectedUserId: arkmeAuthStore.getSnapshot().auth?.userId,
                  ...(target.kind === 'team' ? { targetConversationRef: target.conversation.ref } : { targetSourceRef: target.source.sourceRef }),
                  ...(frozenIdentity.representation !== undefined ? { representation: structuredClone(frozenIdentity.representation) } : {}),
                  ...(frozenIdentity.speakAsPersonal === true ? { speakAsPersonal: true } : {}),
                }
              : {
                  conversationRef: liveConversationRef,
                  targetSourceRef: target.kind === 'source' ? target.source.sourceRef : '',
                }),
            actionRefs: forwardedItems.map(item => item.actionRef),
            requestId: `arkme-forward-${identity.requestId}`,
            recordUid: identity.recordUid,
            commentRecordUid: identity.commentRecordUid,
            sendAtMillis: identity.sendAtMillis,
            ...(frozenComment === '' ? {} : { commentText: frozenComment }),
          }, controller.signal)
          if ((result.warningText ?? '').trim() === '') {
            sent.add(key)
          } else {
            showStatus(result.warningText!.trim())
          }
          return result
        } catch (error) {
          throw new Error(controller.signal.aborted && !signal.aborted ? '转发超时，请重试' : errorMessage(error) || '发送失败，请重试')
        } finally {
          window.clearTimeout(timeout)
          signal.removeEventListener('abort', abort)
        }
      },
    }
    const firstPreview = items[0]?.copyText.trim().replace(/\s+/g, ' ') ?? ''
    setPicker({
      accountKey,
      attempt,
      previewTitle: items.length > 1 ? tr('转发 {v0} 条消息', { v0: String(items.length) }) : tr('转发消息'),
      previewSubtitle: firstPreview,
    })
  }, [busy, input.sourceActions, showStatus])

  const menuItem = menu === undefined ? undefined : input.items.find(item => item.id === menu.itemId)

  const overlay = <>
    {menu !== undefined && menuItem !== undefined && <ArkmeMessageContextMenu selectedText={menu.selectedText}
      copyIcon={<MessageActionIcon kind="copy" size={16} />} onCopySelection={text => { void copyValue(text) }} onCopyMessage={() => { void copyOne(menuItem) }}
      point={{ x: menu.left, y: menu.top }} onClose={() => setMenu(undefined)} actions={[
        { id: 'copy', label: '复制', icon: <MessageActionIcon kind="copy" size={16} />, onSelect: () => { void copyOne(menuItem) } },
        { id: 'link', label: '复制链接', icon: <MessageActionIcon kind="link" size={16} />, disabled: !menuItem.copyLinkAvailable, onSelect: () => { void copyLink([menuItem]) } },
        { id: 'select', label: '多选', icon: <MessageActionIcon kind="select" size={16} />, onSelect: () => enter(menuItem) },
        { id: 'forward', label: '转发', icon: <MessageActionIcon kind="forward" size={16} />, disabled: !menuItem.forwardAvailable, onSelect: () => { openForward([menuItem]) } },
        ...(menuItem.worldOrigin ? [{ id: 'world', label: '发到世界', icon: <Globe size={16}/>, onSelect: () => {
          const auth = arkmeAuthStore.getSnapshot().auth
          if (auth?.status !== 'authenticated' || !auth.userId) { showStatus('请先登录'); return }
          try { openWorldPublish({ accountKey: `${auth.environment}:${auth.userId}`, origin: menuItem.worldOrigin! }); setMenu(undefined) }
          catch (error) { showStatus(errorMessage(error)) }
        } }] : []),
      ]} />}
    {status !== '' && <div style={styles.status} role="status">{status}</div>}
    {picker !== undefined && <UnifiedForwardDialog
      fixed
      accountKey={picker.accountKey}
      attempt={picker.attempt}
      capabilities={{ allowTeamConversations: input.sourceActions === true }}
      groupIdentity={input.sourceActions === true}
      preflightSelection={false}
      previewTitle={picker.previewTitle}
      previewSubtitle={picker.previewSubtitle}
      onTargetResult={(target, result) => {
        if (target.kind === 'source') input.onForwarded?.(target.source, result)
      }}
      onErrorNotice={message => { showStatus(message) }}
      onClose={() => { setPicker(undefined) }}
      onComplete={targets => {
        setPicker(undefined)
        setSelectedIds(undefined)
        requestIdsRef.current = undefined
        showStatus(tr('已转发到 {v0} 个目标', { v0: String(targets.length) }))
      }}
    />}
  </>

  const selectionBar = selectedIds === undefined ? undefined : <>{input.selectionItems !== undefined && !completeBatch && selectedContent.length > 0 && <div role="status" style={{ color: arkmeTheme.secondary, padding: '6px 16px', fontSize: 12 }}>{selectedContent.length > 100 ? '批量操作最多支持 100 条消息，请减少选择后操作' : '选中消息暂不支持整批复制链接或转发，可调整选择后操作'}</div>}<div style={styles.selectBar} role="toolbar" aria-label={tr("已选择 {v0} 条消息", { v0: String(selectedContent.length) })}>
    <button data-arkme-feedback="neutral" type="button" aria-label={tr("复制文本")} style={{ ...styles.selectButton, ...(selectedContent.length === 1 && busy === undefined ? {} : messageSelectionStyles.selectBarButtonDisabled) }} disabled={selectedContent.length !== 1 || busy !== undefined} onClick={() => { const first = selectedContent[0]; if (first !== undefined) void copyOne(first) }}><span style={styles.icon}><ArkmeSelectActionIcon kind="copy" size={22} /></span><span style={messageSelectionStyles.selectBarLabel}>{tr("复制文本")}</span></button>
    <button data-arkme-feedback="neutral" type="button" aria-label={tr("复制链接")} style={{ ...styles.selectButton, ...(completeBatch && selected.every(item => item.copyLinkAvailable) && busy === undefined ? {} : messageSelectionStyles.selectBarButtonDisabled) }} disabled={!completeBatch || selected.some(item => !item.copyLinkAvailable) || busy !== undefined} onClick={() => { if (completeBatch) void copyLink(selected) }}><span style={styles.icon}><ArkmeSelectActionIcon kind="link" size={22} /></span><span style={messageSelectionStyles.selectBarLabel}>{tr("复制链接")}</span></button>
    <button data-arkme-feedback="neutral" type="button" aria-label={tr("转发")} style={{ ...styles.selectButton, ...(completeBatch && selected.every(item => item.forwardAvailable) && busy === undefined ? {} : messageSelectionStyles.selectBarButtonDisabled) }} disabled={!completeBatch || selected.some(item => !item.forwardAvailable) || busy !== undefined} onClick={() => { if (completeBatch) void openForward(selected) }}><span style={styles.icon}><ArkmeSelectActionIcon kind="forward" size={22} /></span><span style={messageSelectionStyles.selectBarLabel}>{busy === 'forward' ? '转发中' : tr("转发")}</span></button>
    {input.deleteSelection && <button data-arkme-feedback="danger" type="button" aria-label={tr('删除')} title={deleteDisabledReason} aria-description={deleteDisabledReason}
      style={{ ...styles.selectButton, ...(deleteDisabled ? messageSelectionStyles.selectBarButtonDisabled : {}) }} disabled={deleteDisabled}
      onClick={() => { if (!deleteDisabled) input.deleteSelection?.onRequest(selectedContent) }}><span style={styles.icon}><Trash size={22} aria-hidden /></span><span style={messageSelectionStyles.selectBarLabel}>{tr('删除')}</span></button>}
    <button data-arkme-feedback="neutral" type="button" style={{ ...styles.selectButton, ...(busy === undefined ? {} : messageSelectionStyles.selectBarButtonDisabled) }} disabled={busy !== undefined} onClick={() => { setSelectedIds(undefined); requestIdsRef.current = undefined }} aria-label={tr("退出多选")}><span style={styles.icon}><ArkmeSelectActionIcon kind="close" size={18} /></span><span style={messageSelectionStyles.selectBarLabel}>{tr("退出多选")}</span></button>
  </div></>

  return { copyLink, openForward, busy, dialogOpen: picker !== undefined, dismissOverlay: () => {
    if (!picker && !menu) return false
    if (!busy) { setPicker(undefined); setMenu(undefined) }
    return true
  }, selectMany, canSelectMany: input.selectionItems !== undefined && busy === undefined && picker === undefined, selecting: selectedIds !== undefined, selectedIds: selectedIds ?? new Set<string>(), openMenu, toggle, overlay, selectionBar }
}
