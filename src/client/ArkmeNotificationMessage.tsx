// PARITY_SPEC: docs/feature-parity/world-notification-fast-jump-and-identity.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { WorldSubscriberNoticeActions } from './WorldSubscriptions.js'
import { useEffect, useState } from 'react'
import { isPlatformCapabilityNotice } from '../miniapp-notification-contract.js'
import type { ArkmeArrangementDetail } from '../types.js'
import type { ArkmeNotificationItem, ArkmeNotificationKind } from './ArkmeNotificationCenter.js'
import officialIcon from '../../assets/notification-icons/verify-linear.svg'
import arrangementIcon from '../../assets/notification-icons/calendar-linear.svg'
import worldIcon from '../../assets/notification-icons/global-linear.svg'
import aiIcon from '../../assets/notification-icons/sms-linear.svg'
import recordingIcon from '../../assets/notification-icons/microphone-linear.svg'
import miniAppIcon from '../../assets/notification-icons/miniapp-linear.svg'
import docsIcon from '../../assets/notification-icons/docs-linear.svg'
import { ArkmeArrangementContent } from './ArkmeArrangementContent.js'
import { ArkmeRecordingNotificationDetail } from './ArkmeRecordingNotificationDetail.js'
import { ArkmeOfficialNotificationDetail } from './ArkmeOfficialNotificationDetail.js'
import { ArkmeRichText } from './ArkmeRichText.js'
import { phoneDefaultAvatarBackground } from './ArkmeAvatar.js'
import { callArkme } from './api.js'
import { withArkmeReadDeadline } from './read-deadline.js'
import { cachedWorldImageDataUrl, loadWorldImageDataUrl, subscribeWorldImageInvalidation } from './world-image-cache.js'
import { tr } from './locale.js'

// Keep the sender identities aligned with Flutter's MobileUnifiedNotificationPage.
const notificationIcons: Record<ArkmeNotificationKind, string> = {
  official: officialIcon, arrangement: arrangementIcon, miniapp: miniAppIcon, docs: docsIcon,
  world: worldIcon, subscription: worldIcon, ai: aiIcon, recording: recordingIcon, 'recording-favorite': recordingIcon,
}

function WorldNotificationActorAvatar({ item }: { item: ArkmeNotificationItem }) {
  const imageRef = item.worldAvatarRef?.trim() ?? ''
  const [source, setSource] = useState(() => (imageRef ? cachedWorldImageDataUrl(imageRef) ?? '' : ''))
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!imageRef) { setSource(''); setFailed(false); return }
    const cached = cachedWorldImageDataUrl(imageRef)
    setSource(cached ?? '')
    setFailed(false)
    let active = true
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = subscribeWorldImageInvalidation(imageRef, () => {
      if (active) { setSource(''); setFailed(true) }
    })
    const loadWithSingleRetry = (attempt: number): void => {
      void loadWorldImageDataUrl(imageRef)
        .then(dataUrl => { if (active) { setSource(dataUrl); setFailed(false) } })
        .catch(() => {
          if (!active) return
          if (attempt === 0) {
            retryTimer = setTimeout(() => {
              if (active) loadWithSingleRetry(1)
            }, 600)
            return
          }
          setFailed(true)
        })
    }
    if (cached === undefined) {
      loadWithSingleRetry(0)
    }
    return () => {
      active = false
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      unsubscribe()
    }
  }, [imageRef])

  const phoneFallback = item.worldAvatarFallback?.kind === 'phone_default' ? item.worldAvatarFallback : undefined
  const label = item.worldAuthorName?.trim() || tr('即我用户')
  const badgeMask = `url(data:image/svg+xml;base64,${worldIcon})`
  const showImage = imageRef !== '' && source !== '' && !failed
  return <span className="arkme-notification-avatar-wrap" aria-hidden="true">
    <span
      className="arkme-notification-avatar arkme-notification-avatar--actor"
      data-notification-world-avatar={showImage ? 'image' : phoneFallback ? 'phone-default' : 'initial'}
      style={showImage ? undefined : phoneFallback ? { background: phoneDefaultAvatarBackground(phoneFallback.colorIndex), color: '#fff', fontWeight: 700 } : undefined}
    >
      {showImage
        ? <img className="arkme-notification-avatar-img" src={source} alt={tr('{v0}的头像', { v0: label })} onError={() => setFailed(true)} />
        : <span>{phoneFallback?.label || label.slice(0, 1)}</span>}
    </span>
    <span className="arkme-notification-avatar-badge">
      <span className="arkme-notification-avatar-badge-icon" data-notification-icon="world" style={{ maskImage: badgeMask, WebkitMaskImage: badgeMask }} />
    </span>
  </span>
}

function NotificationAvatar({ item }: { item: ArkmeNotificationItem }) {
  if (item.kind === 'world' && Boolean(item.worldInteractionRef) && (item.worldAvatarRef || item.worldAvatarFallback || item.worldAuthorName)) {
    return <WorldNotificationActorAvatar item={item} />
  }
  const mask = `url(data:image/svg+xml;base64,${notificationIcons[item.kind]})`
  return <span className="arkme-notification-avatar" aria-hidden="true">
    <span className="arkme-notification-avatar-icon" data-notification-icon={item.kind} style={{ maskImage: mask, WebkitMaskImage: mask }} />
  </span>
}

function ArrangementNoticeContent({ arrangementRef }: { arrangementRef: string }) {
  const [detail, setDetail] = useState<ArkmeArrangementDetail>()
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError(false)
    void withArkmeReadDeadline(signal => callArkme<ArkmeArrangementDetail>('arrangements.detail', { arrangementRef }, signal), controller.signal)
      .then(value => {
        if (controller.signal.aborted) return
        if (value.arrangementRef !== arrangementRef) throw new Error('Arrangement identity mismatch')
        setDetail(value)
      }).catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [arrangementRef, attempt])
  if (error) return <div role="alert">{tr('安排暂时无法加载')} <button className="arkme-notification-link" onClick={() => setAttempt(value => value + 1)}>{tr('重试')}</button></div>
  if (!detail) return <div role="status">{tr('加载中…')}</div>
  return <div style={{ marginTop: 12 }}>
    <strong>{detail.title}</strong>
    {detail.description && <div className="arkme-notification-text"><ArkmeRichText text={detail.description} /></div>}
    <ArkmeArrangementContent item={detail} expanded />
  </div>
}

export function ArkmeNotificationMessage({ item, scope, category, timeLabel, onOpen, busy, readOnly = false }: {
  item: ArkmeNotificationItem; scope: string; category: string; timeLabel: string
  onOpen(item: ArkmeNotificationItem): void; busy: boolean; readOnly?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const long = item.preview.length > 320 || item.preview.split('\n').length > 6
  const canExpand = item.kind === 'official' || (!readOnly && item.kind === 'arrangement') || long
  return <article role="listitem" aria-label={`${category}：${item.title}`} className="arkme-notification-message">
    {timeLabel && <time className="arkme-notification-time" dateTime={new Date(item.atMillis).toISOString()}>{timeLabel}</time>}
    <div className="arkme-notification-message-row" data-notification-id={item.id}>
      <div className="arkme-notification-identity">
        <NotificationAvatar item={item} />
        <div className="arkme-notification-sender">{category}</div>
      </div>
      <div className="arkme-notification-message-content">
        <div className="arkme-notification-bubble">
          <h3><ArkmeRichText text={item.title} /></h3>
          {item.sourceLabel && <div className="arkme-notification-source">{item.sourceLabel}</div>}
          {item.recording ? <ArkmeRecordingNotificationDetail notice={item.recording} embedded readOnly={readOnly} /> : <>
            {item.preview !== item.title && !(item.kind === 'official' && expanded) && <div className={`arkme-notification-text${long && !expanded ? ' arkme-notification-text--collapsed' : ''}`}><ArkmeRichText text={item.preview} /></div>}
            {item.kind === 'official' && expanded && <ArkmeOfficialNotificationDetail id={item.id.slice('official:'.length)} scope={scope} embedded />}
            {item.arrangement && expanded && !readOnly && <ArrangementNoticeContent arrangementRef={item.arrangement.arrangementRef} />}
            {canExpand && <button type="button" className="arkme-notification-link" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? tr('收起') : item.kind === 'arrangement' && !readOnly ? tr('查看安排') : tr('展开全文')}</button>}
            {!readOnly && (item.kind === 'world' || item.kind === 'subscription' && (item.subscription?.kind === 'subscriber' || item.subscription?.publication)) && <div><button type="button" className="arkme-notification-link" disabled={busy} onClick={() => onOpen(item)}>{item.subscription ? tr(item.subscription.kind === 'subscriber' ? '查看订阅者' : '查看公开内容') : tr('查看互动')} →</button></div>}
            {!readOnly && item.favorite && <div><button type="button" className="arkme-notification-link" disabled={busy} onClick={() => onOpen(item)}>{tr('查看收藏片段')} →</button></div>}
            {!readOnly && item.miniApp && <div><button
              type="button"
              className="arkme-notification-link"
              data-miniapp-platform-upgrade-action={isPlatformCapabilityNotice(item.miniApp) ? 'true' : undefined}
              disabled={busy}
              onClick={() => onOpen(item)}
            >{isPlatformCapabilityNotice(item.miniApp) ? tr('查看可升级小程序') : tr('打开小程序')} →</button></div>}
            {!readOnly && item.docsNotification && <div><button
              type="button"
              className="arkme-notification-link"
              data-arkme-docs-notification-action="true"
              disabled={busy}
              onClick={() => onOpen(item)}
            >{tr('查看文档定位')} →</button></div>}
            {!readOnly && item.subscription?.kind === 'subscriber' && <WorldSubscriberNoticeActions account={scope} notice={item.subscription} />}
          </>}
        </div>
      </div>
    </div>
  </article>
}
