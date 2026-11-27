import { useEffect, useRef, useState } from 'react'
import {
  MODEL_HUB_PLATFORM_LABELS,
  type ModelHubMediaExecuteResponse,
  type ModelHubMediaJob,
  type ModelHubMediaJobCancelResponse,
  type ModelHubMediaJobsQueryResponse,
} from '../model-hub.js'
import { callArkme } from './api.js'
import { tr } from './locale.js'
import css from './model-hub.css?inline'

export interface ModelHubMediaCardProps {
  scope?: string
  response: ModelHubMediaExecuteResponse
  modelLabel?: string
  billingSource?: string
  busy?: boolean
  injectStyles?: boolean
  onUpdate?: (next: ModelHubMediaExecuteResponse) => void
  onConfirm?: () => void | Promise<void>
  onCancelConfirmation?: () => void
  onConfigurePlatform?: (platformHint?: string) => void
}

interface NormalizedMediaItem {
  kind: 'image' | 'video' | 'audio'
  url: string
  title?: string
}

function isPendingStatus(status: string): boolean {
  return status === 'running' || status === 'queued' || status === 'pending'
}

function inferKind(
  action: string | undefined,
  url: string,
  explicitType?: string,
): 'image' | 'video' | 'audio' {
  const hint = (explicitType ?? '').toLowerCase()
  if (hint.includes('video')) return 'video'
  if (hint.includes('audio') || hint.includes('music') || hint.includes('speech')) return 'audio'
  if (hint.includes('image')) return 'image'
  const cleanUrl = url.split('?')[0]?.toLowerCase() ?? ''
  if (/\.(mp4|webm|mov|m4v)$/.test(cleanUrl)) return 'video'
  if (/\.(mp3|wav|ogg|m4a|flac|aac)$/.test(cleanUrl)) return 'audio'
  if (action === 'generate_video') return 'video'
  if (action === 'generate_music' || action === 'synthesize_speech') return 'audio'
  return 'image'
}

function extractMediaOutputs(job: ModelHubMediaJob | undefined): {
  images: NormalizedMediaItem[]
  videos: NormalizedMediaItem[]
  audios: NormalizedMediaItem[]
  text: string
} {
  const images: NormalizedMediaItem[] = []
  const videos: NormalizedMediaItem[] = []
  const audios: NormalizedMediaItem[] = []
  const textParts: string[] = []
  if (!job) return { images, videos, audios, text: '' }

  const seenUrls = new Set<string>()
  const pushMedia = (url: string, explicitType?: string, title?: string) => {
    const trimmed = url.trim()
    if (!trimmed || seenUrls.has(trimmed)) return
    seenUrls.add(trimmed)
    const kind = inferKind(job.action, trimmed, explicitType)
    const item: NormalizedMediaItem = {
      kind,
      url: trimmed,
      ...(title?.trim() ? { title: title.trim() } : {}),
    }
    if (kind === 'video') videos.push(item)
    else if (kind === 'audio') audios.push(item)
    else images.push(item)
  }

  const collectObjects = (list: Array<Record<string, unknown>> | undefined) => {
    if (!Array.isArray(list)) return
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue
      const url = [entry.url, entry.asset_url, entry.src, entry.download_url]
        .find((v): v is string => typeof v === 'string' && v.trim() !== '')
      const explicitType = [entry.kind, entry.type, entry.media_type, entry.mime_type]
        .find((v): v is string => typeof v === 'string' && v.trim() !== '')
      const title = [entry.title, entry.name]
        .find((v): v is string => typeof v === 'string' && v.trim() !== '')
      if (url) {
        pushMedia(url, explicitType, title)
      }
      const textVal = [entry.text, entry.content]
        .find((v): v is string => typeof v === 'string' && v.trim() !== '')
      if (textVal && !url) {
        textParts.push(textVal.trim())
      }
    }
  }

  collectObjects(job.output_assets)
  collectObjects(job.outputs)
  collectObjects(job.assets)

  if (Array.isArray(job.output_urls)) {
    for (const url of job.output_urls) {
      if (typeof url === 'string' && url.trim() !== '') {
        pushMedia(url, undefined, typeof job.title === 'string' ? job.title : undefined)
      }
    }
  }

  const primaryText = typeof job.text_output === 'string' && job.text_output.trim() !== ''
    ? job.text_output.trim()
    : typeof job.result_text === 'string' && job.result_text.trim() !== ''
      ? job.result_text.trim()
      : ''
  if (primaryText !== '') {
    textParts.unshift(primaryText)
  }

  return {
    images,
    videos,
    audios,
    text: textParts.join('\n\n'),
  }
}

function billingLabel(billingSource: string | undefined, platform: string | undefined): string {
  if (billingSource === 'official_points') return tr('即我官方积分')
  if (billingSource === 'official') return tr('即我官方免费')
  if (billingSource === 'official_quota') return tr('即我官方时长权益')
  if (billingSource === 'official_managed_infra') return tr('系统内置免费')
  if (billingSource === 'on_device') return tr('端侧本地')
  if (billingSource === 'user_platform_key') {
    const plat = platform ? MODEL_HUB_PLATFORM_LABELS[platform] ?? platform : ''
    return plat ? `${tr('自有 API')} · ${plat}` : tr('自有平台 API')
  }
  if (platform) return MODEL_HUB_PLATFORM_LABELS[platform] ?? platform
  return ''
}

function errorText(error: unknown): string {
  const value = error as { message?: unknown }
  return typeof value?.message === 'string' && value.message.length > 0 && value.message.length < 240
    ? value.message
    : tr('状态操作失败，请稍后重试')
}

export function ModelHubMediaCard({
  scope,
  response,
  modelLabel,
  billingSource,
  busy = false,
  injectStyles = true,
  onUpdate,
  onConfirm,
  onCancelConfirmation,
  onConfigurePlatform,
}: ModelHubMediaCardProps) {
  const [actionBusy, setActionBusy] = useState<'refresh' | 'cancel' | undefined>()
  const [actionError, setActionError] = useState('')
  const mountedRef = useRef(true)
  const activeJobUidRef = useRef(response.job?.job_uid)
  const actionControllerRef = useRef<AbortController>()
  activeJobUidRef.current = response.job?.job_uid

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      actionControllerRef.current?.abort()
    }
  }, [])

  const status = response.status
  const job = response.job
  const displayModel = modelLabel
    || job?.model_name
    || job?.canonical_id
    || job?.upstream_model
    || response.confirmation?.model_name
    || tr('多模态模型')
  const billing = billingLabel(billingSource ?? job?.billing_source, job?.platform ?? response.confirmation?.platform)

  const handleRefresh = async () => {
    const jobUid = job?.job_uid
    if (!jobUid || actionBusy) return
    actionControllerRef.current?.abort()
    const controller = new AbortController()
    actionControllerRef.current = controller
    setActionBusy('refresh')
    setActionError('')
    try {
      const res = await callArkme<ModelHubMediaJobsQueryResponse>('models.hub.media.jobs', {
        ...(scope ? { expectedAccountScope: scope } : {}),
        input: { job_uid: jobUid, refresh: true },
      }, controller.signal)
      if (!mountedRef.current || controller.signal.aborted || activeJobUidRef.current !== jobUid) return
      if (res.job) {
        onUpdate?.({
          status: res.job.status,
          async: isPendingStatus(res.job.status),
          job: res.job,
        })
      }
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted || activeJobUidRef.current !== jobUid) return
      setActionError(errorText(error))
    } finally {
      if (mountedRef.current && actionControllerRef.current === controller) {
        setActionBusy(undefined)
      }
    }
  }

  const handleCancelJob = async () => {
    const jobUid = job?.job_uid
    if (!jobUid || actionBusy) return
    actionControllerRef.current?.abort()
    const controller = new AbortController()
    actionControllerRef.current = controller
    setActionBusy('cancel')
    setActionError('')
    try {
      const res = await callArkme<ModelHubMediaJobCancelResponse>('models.hub.media.cancel', {
        ...(scope ? { expectedAccountScope: scope } : {}),
        input: { job_uid: jobUid },
      }, controller.signal)
      if (!mountedRef.current || controller.signal.aborted || activeJobUidRef.current !== jobUid) return
      if (res.job) {
        onUpdate?.({
          status: res.job.status,
          async: false,
          job: res.job,
        })
      }
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted || activeJobUidRef.current !== jobUid) return
      setActionError(errorText(error))
    } finally {
      if (mountedRef.current && actionControllerRef.current === controller) {
        setActionBusy(undefined)
      }
    }
  }

  if (status === 'confirmation_required') {
    const confirmation = response.confirmation
    const summaryText = confirmation?.summary
      || confirmation?.message
      || tr('本次媒体生成将消耗自有平台 API 额度并可能产生较高费用，请确认后继续。')
    return (
      <section className="arkme-model-hub-media-card" data-media-card-status="confirmation_required">
        {injectStyles && <style>{css}</style>}
        <div className="arkme-model-hub-media-head">
          <div className="arkme-model-hub-media-title">
            <strong>{displayModel}</strong>
            {billing && <span className="arkme-model-hub-media-badge">{billing}</span>}
            {(confirmation?.estimated_points_hint || confirmation?.estimated_cost) && (
              <span className="arkme-model-hub-media-badge">
                {confirmation.estimated_points_hint ?? confirmation.estimated_cost}
              </span>
            )}
          </div>
          <span className="arkme-model-hub-media-badge warn">{tr('需要确认')}</span>
        </div>
        <p className="arkme-model-hub-media-message">{summaryText}</p>
        <div className="arkme-model-hub-media-actions">
          {onConfirm && (
            <button type="button" className="primary" disabled={busy} onClick={() => void onConfirm()}>
              {busy ? tr('提交中…') : tr('确认生成')}
            </button>
          )}
          {onCancelConfirmation && (
            <button type="button" disabled={busy} onClick={onCancelConfirmation}>
              {tr('取消')}
            </button>
          )}
        </div>
      </section>
    )
  }

  if (status === 'unconfigured') {
    const guidance = response.guidance
    const recommended = guidance?.recommended_platforms ?? []
    const guidanceMessage = guidance?.message
      || tr('当前尚未配置可用平台 API Key，请前往「即我设置 → 模型 → 模型广场」填入密钥后重试。')
    return (
      <section className="arkme-model-hub-media-card" data-media-card-status="unconfigured">
        {injectStyles && <style>{css}</style>}
        <div className="arkme-model-hub-media-head">
          <div className="arkme-model-hub-media-title">
            <strong>{displayModel}</strong>
          </div>
          <span className="arkme-model-hub-media-badge warn">{tr('未配置 Key')}</span>
        </div>
        <p className="arkme-model-hub-media-message">{guidanceMessage}</p>
        {recommended.length > 0 && (
          <div className="arkme-model-hub-media-chips" aria-label={tr('推荐平台')}>
            {recommended.map(platform => (
              <span key={platform} className="arkme-model-hub-media-chip">
                {MODEL_HUB_PLATFORM_LABELS[platform] ?? platform}
              </span>
            ))}
          </div>
        )}
        {onConfigurePlatform && (
          <div className="arkme-model-hub-media-actions">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => onConfigurePlatform(recommended[0])}
            >
              {tr('去填 API Key')}
            </button>
          </div>
        )}
      </section>
    )
  }

  if (isPendingStatus(status)) {
    const rawPct = typeof job?.progress_pct === 'number'
      ? job.progress_pct
      : typeof job?.progress === 'number'
        ? job.progress
        : 0
    const pct = Math.max(0, Math.min(100, Math.round(rawPct)))
    const statusLabel = status === 'queued' || status === 'pending' ? tr('排队中') : tr('生成中')
    return (
      <section className="arkme-model-hub-media-card" data-media-card-status={status}>
        {injectStyles && <style>{css}</style>}
        <div className="arkme-model-hub-media-head">
          <div className="arkme-model-hub-media-title">
            <strong>{displayModel}</strong>
            {billing && <span className="arkme-model-hub-media-badge">{billing}</span>}
          </div>
          <span className="arkme-model-hub-media-badge running">{statusLabel}</span>
        </div>
        <div className="arkme-model-hub-media-progress-wrap">
          <div
            className="arkme-model-hub-media-progress-bar"
            role="progressbar"
            aria-label={tr('生成进度')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <div className="arkme-model-hub-media-progress-fill" style={{ width: `${pct > 0 ? pct : 12}%` }} />
          </div>
          <div className="arkme-model-hub-media-progress-meta">
            <span>{job?.job_uid ? `Job ${job.job_uid}` : tr('异步任务进行中')}</span>
            <span>{pct}%</span>
          </div>
        </div>
        {actionError && <p className="arkme-model-hub-media-error" role="alert">{actionError}</p>}
        <div className="arkme-model-hub-media-actions">
          <button
            type="button"
            disabled={busy || Boolean(actionBusy) || !job?.job_uid}
            onClick={() => void handleRefresh()}
          >
            {actionBusy === 'refresh' ? tr('刷新中…') : tr('刷新状态')}
          </button>
          <button
            type="button"
            className="danger"
            disabled={busy || Boolean(actionBusy) || !job?.job_uid}
            onClick={() => void handleCancelJob()}
          >
            {actionBusy === 'cancel' ? tr('取消中…') : tr('取消任务')}
          </button>
        </div>
      </section>
    )
  }

  if (status === 'succeeded') {
    const media = extractMediaOutputs(job)
    return (
      <section className="arkme-model-hub-media-card" data-media-card-status="succeeded">
        {injectStyles && <style>{css}</style>}
        <div className="arkme-model-hub-media-head">
          <div className="arkme-model-hub-media-title">
            <strong>{displayModel}</strong>
            {billing && <span className="arkme-model-hub-media-badge">{billing}</span>}
          </div>
          <span className="arkme-model-hub-media-badge succeeded">{tr('已完成')}</span>
        </div>

        {media.images.length > 0 && (
          <div className="arkme-model-hub-media-gallery">
            {media.images.map((item, idx) => (
              <a key={item.url} href={item.url} target="_blank" rel="noopener noreferrer">
                <img src={item.url} alt={item.title || `${displayModel} #${idx + 1}`} />
              </a>
            ))}
          </div>
        )}

        {media.videos.map(item => (
          <video key={item.url} controls src={item.url} className="arkme-model-hub-media-video" />
        ))}

        {media.audios.map((item, idx) => (
          <div key={item.url} className="arkme-model-hub-media-audio">
            <span className="arkme-model-hub-media-audio-title">
              {item.title || job?.title || `${displayModel} ${tr('音频')} ${idx + 1}`}
            </span>
            <audio controls src={item.url} />
          </div>
        ))}

        {media.text && (
          <div className="arkme-model-hub-media-text">{media.text}</div>
        )}
      </section>
    )
  }

  return (
    <section className="arkme-model-hub-media-card" data-media-card-status={status}>
      {injectStyles && <style>{css}</style>}
      <div className="arkme-model-hub-media-head">
        <div className="arkme-model-hub-media-title">
          <strong>{displayModel}</strong>
          {billing && <span className="arkme-model-hub-media-badge">{billing}</span>}
        </div>
        <span className={`arkme-model-hub-media-badge ${status === 'canceled' ? 'warn' : 'error'}`}>
          {status === 'canceled' ? tr('已取消') : tr('生成失败')}
        </span>
      </div>
      <p className="arkme-model-hub-media-message">
        {job?.error_message || (status === 'canceled' ? tr('任务已取消。') : tr('任务未能完成，请检查模型参数或平台余额后重试。'))}
      </p>
    </section>
  )
}
