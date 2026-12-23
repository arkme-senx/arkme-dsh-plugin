// PARITY_SPEC: docs/feature-parity/chat-world-update-card.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { WorldPublicationActions } from './WorldPublicationControls.js'
import {WorldSoundPublicationAction} from './WorldSoundPublicationAction.js'
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import type { ArkmeWorldAuthorLabel, ArkmeWorldFeedItem } from '../types.js'
import { ArkmeDetailShell } from './ArkmeDetailShell.js'
import { ArkmeMessageDetailAuthor } from './ArkmeMessageDetailAuthor.js'
import { ArkmeMembershipBadge } from './ArkmeMembershipBadge.js'
import { WorldPublisherAttribution } from './ArkmeWorldSurface.js'
import { WorldTeamBadge } from './WorldTeamBadge.js'
import { callArkme } from './api.js'
import { invalidateWorldImages } from './world-image-cache.js'
import { collectWorldItemMediaRefs, isWorldRecordUnavailableError } from './timeline-world-card-store.js'
import { worldReactionContexts } from './world-reactions.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeTheme as c } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'

/** A public projection only: never open the author's underlying private Record. */
export function ArkmeWorldRecordDetail({ item: seed, readRecordRef, onClose, onOpenAuthor, onUnavailable, onRevalidated, shellStyle, renderContent, renderAvatar }: {
  item: ArkmeWorldFeedItem
  /** Durable timeline token (e.g. `atw1.*`) used for `world.record.read` so detail revalidation works after the 15-minute memory ref expires. */
  readRecordRef?: string
  onClose(): void
  onOpenAuthor?(item: ArkmeWorldFeedItem): void
  onUnavailable?(): void
  onRevalidated?(item: ArkmeWorldFeedItem): void
  shellStyle?: CSSProperties
  renderContent(item: ArkmeWorldFeedItem): ReactNode
  renderAvatar(item: ArkmeWorldFeedItem): ReactNode
}) {
  useArkmeLocale()
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot).auth
  const account = auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : ''
  const owner = useRef(account)
  const readRef = readRecordRef ?? seed.recordRef
  const latestSeedRef = useRef(seed)
  latestSeedRef.current = seed
  const onUnavailableRef = useRef(onUnavailable)
  onUnavailableRef.current = onUnavailable
  const onRevalidatedRef = useRef(onRevalidated)
  onRevalidatedRef.current = onRevalidated
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ ref: string; item: ArkmeWorldFeedItem; loading: boolean; error?: string }>({ ref: readRef, item: seed, loading: true })
  useEffect(() => {
    if (account !== owner.current) return
    let labelsController: AbortController | undefined
    let active: AbortController | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let currentItem = latestSeedRef.current
    let disposed = false
    const revalidate = () => {
      // One current read per open detail, including repeated native focus events.
      if (active || disposed) return
      const controller = new AbortController()
      active = controller
      labelsController?.abort()
      const fail = (message: string, unavailable = false) => {
        invalidateWorldImages([...collectWorldItemMediaRefs(latestSeedRef.current), ...collectWorldItemMediaRefs(currentItem)])
        // Reuse the shared authority owner so mounted feed cards also discard
        // withdrawn bodies, comment previews and reaction actors. A transport
        // error alone is not treated as a confirmed revocation.
        worldReactionContexts.retry(account, currentItem.recordRef)
        if (latestSeedRef.current.recordRef !== currentItem.recordRef) {
          worldReactionContexts.retry(account, latestSeedRef.current.recordRef)
        }
        if (unavailable) onUnavailableRef.current?.()
        setState(current => ({ ...current, loading: false, error: message }))
      }
      timer = setTimeout(() => {
        controller.abort()
        active = undefined
        fail(tr('读取超时，请重试'))
      }, 15_000)
      void callArkme<ArkmeWorldFeedItem>('world.record.read', { recordRef: readRef }, controller.signal)
        .then(item => {
          if (controller.signal.aborted || disposed) return
          const latestSeed = latestSeedRef.current
          currentItem = item
          onRevalidatedRef.current?.(item)
          // Keep the selected capability and composer mounted while refreshing.
          setState(current => {
            const previousItem = current.ref === readRef ? current.item : latestSeed
            const resolvedPolicy = item.externalIndexPolicy
              ?? previousItem.externalIndexPolicy
              ?? latestSeed.externalIndexPolicy
            const resolvedAccountAllow = item.accountAllowExternalIndex
              ?? previousItem.accountAllowExternalIndex
              ?? latestSeed.accountAllowExternalIndex
            return {
              ref: readRef,
              item: {
                ...item,
                recordRef: readRecordRef === undefined ? latestSeed.recordRef : item.recordRef,
                authorName: item.teamAuthor ? item.authorName : latestSeed.authorName,
                ...(resolvedPolicy === undefined ? {} : { externalIndexPolicy: resolvedPolicy }),
                ...(resolvedAccountAllow === undefined ? {} : { accountAllowExternalIndex: resolvedAccountAllow }),
              },
              loading: false,
            }
          })
          if (!item.teamAuthor) {
            const labels = new AbortController(); labelsController = labels
            void callArkme<ArkmeWorldAuthorLabel[]>('world.author-labels', { authorRefs: [item.authorRef ?? item.recordRef] }, labels.signal)
              .then(values => {
                const label = values.find(value => value.authorRef === (item.authorRef ?? item.recordRef))
                if (labels.signal.aborted || disposed || !label) return
                setState(current => ({ ...current, item: { ...current.item, authorName: label.authorName, memberType: label.memberType } }))
              }).catch(() => {})
          }
        })
        .catch(error => {
          if (!controller.signal.aborted) {
            fail(
              error instanceof Error ? error.message : tr('暂时无法读取这条公开内容'),
              isWorldRecordUnavailableError(error),
            )
          }
        })
        .finally(() => {
          if (active === controller) { clearTimeout(timer); active = undefined }
        })
    }
    setState(current => current.ref === readRef ? { ...current, loading: true } : { ref: readRef, item: latestSeedRef.current, loading: true })
    revalidate()
    window.addEventListener('focus', revalidate)
    window.addEventListener('arkme-reaction-policy-changed', revalidate)
    return () => {
      disposed = true
      window.removeEventListener('focus', revalidate)
      window.removeEventListener('arkme-reaction-policy-changed', revalidate)
      clearTimeout(timer)
      active?.abort()
      labelsController?.abort()
    }
  }, [readRef, account, attempt])
  useEffect(() => {
    if (seed.memberType === undefined || seed.teamAuthor) return
    setState(current => current.ref === readRef ? { ...current, item: { ...current.item, memberType: seed.memberType } } : current)
  }, [readRef, seed.memberType, seed.teamAuthor])
  useEffect(() => {
    const policy = seed.externalIndexPolicy
    const accountAllow = seed.accountAllowExternalIndex
    if (policy === undefined && accountAllow === undefined) return
    setState(current => current.ref === readRef
      ? {
          ...current,
          item: {
            ...current.item,
            ...(policy === undefined ? {} : { externalIndexPolicy: policy }),
            ...(accountAllow === undefined ? {} : { accountAllowExternalIndex: accountAllow }),
          },
        }
      : current)
  }, [readRef, seed.externalIndexPolicy, seed.accountAllowExternalIndex])
  if (account !== owner.current) return null
  const view = state.ref === readRef ? state : { item: seed, loading: true, error: undefined }
  const item = { ...view.item, memberType: view.item.teamAuthor ? undefined : view.item.memberType }
  const authorAction = (item.authorRef || item.teamAuthor) && onOpenAuthor ? () => onOpenAuthor(item) : undefined
  const authorButton = { padding: 0, border: 0, background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left' as const, cursor: 'pointer' }
  const avatar = renderAvatar(item)
  return <ArkmeDetailShell title="" label={tr('世界动态详情')} closeLabel={tr('关闭动态详情')} resizeLabel={tr('调整动态详情宽度')}
    style={shellStyle ?? { top: 0 }} widthPreferenceKey="arkme:world-detail-width:v1" onClose={onClose}
    headerActions={item.soundExcerpt?<WorldSoundPublicationAction recordRef={item.recordRef} onWithdrawn={onClose}/>:<WorldPublicationActions target={{recordRef:item.recordRef}} onUnpublished={onClose}/>}
    headerContent={<ArkmeMessageDetailAuthor
      avatar={authorAction ? <button type="button" style={authorButton} aria-label={tr('查看{v0}的用户卡片', { v0: item.authorName })} onClick={authorAction}>{avatar}</button> : avatar}
      name={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>{authorAction ? <button type="button" style={authorButton} onClick={authorAction}>{item.authorName}</button> : item.authorName}{item.teamAuthor ? <WorldTeamBadge /> : <ArkmeMembershipBadge memberType={item.memberType} />}</span>}
      at={item.publishedAtMillis || item.createdAtMillis}
      timeSuffix={item.teamAuthor && item.publisher?.name.trim() ? <WorldPublisherAttribution item={item} /> : undefined} />}
    onPointerDownOutside={event => {
      if (!(event.target instanceof Element)) return
      // Card clicks switch this panel. Portaled menus, previews and author cards
      // keep owning their own interaction, just as in normal message details.
      if (event.target.closest('[data-world-record-ref],[role="dialog"],[role="menu"]')) return
      onClose()
    }}>
    <div style={{ color: c.tertiary, fontSize: 11, marginBottom: 18 }}>{tr('来源：世界')}</div>
    {view.loading && <p role="status" style={{ color: c.tertiary, fontSize: 12 }}>{tr('正在读取最新内容…')}</p>}
    {view.error ? <div role="alert" style={{ color: c.secondary, fontSize: 13, lineHeight: '22px' }}>
      <p>{view.error}</p><button type="button" onClick={() => setAttempt(value => value + 1)}>{tr('重试')}</button>
    </div> : renderContent(item)}
  </ArkmeDetailShell>
}
