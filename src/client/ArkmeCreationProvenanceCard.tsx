// PARITY_SPEC: docs/feature-parity/creation-context.md (跨端对齐必读：统一创作上下文只读时间线展示与隐私边界)
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { CreationContext, CreationContextMessage } from '../creation-context.js'
import type {
  CreationProvenance,
  CreationProvenanceDerivedFrom,
  CreationProvenanceModelUsed,
  StickerPackAuthorView,
} from '../sticker-pack-contract.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'

const TIMELINE_FOLD_LIMIT = 3

const MODEL_ROLE_LABELS: Record<string, string> = {
  text_plan: '策划',
  image_gen: '生图',
  video_gen: '动效',
  music_gen: '音乐',
  speech: '语音',
}

const BILLING_SOURCE_LABELS: Record<string, string> = {
  official_points: '官方点数',
  user_platform_key: '平台 Key',
  user_custom_key: '自定义 Key',
}

function safeHttpUrl(url: string | undefined): string | undefined {
  const value = typeof url === 'string' ? url.trim() : ''
  if (value === '') return undefined
  if (/^https?:\/\//iu.test(value) || value.startsWith('/arkme-self/')) return value
  return undefined
}

function formatCreatedAt(millis: number | undefined): string {
  if (typeof millis !== 'number' || !Number.isFinite(millis) || millis <= 0) return ''
  try {
    const date = new Date(millis)
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  } catch {
    return ''
  }
}

export function formatCreationContextTimestamp(millis: number | undefined, nowYear = new Date().getFullYear()): string {
  if (typeof millis !== 'number' || !Number.isFinite(millis) || millis <= 0) return ''
  try {
    const date = new Date(millis)
    if (Number.isNaN(date.getTime())) return ''
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    const hours = String(date.getHours()).padStart(2, '0')
    const minutes = String(date.getMinutes()).padStart(2, '0')
    return year === nowYear ? `${month}-${day} ${hours}:${minutes}` : `${year}-${month}-${day} ${hours}:${minutes}`
  } catch {
    return ''
  }
}

function modelBadgeTitle(model: CreationProvenanceModelUsed): string {
  const parts = [model.display_name || model.canonical_id]
  if (model.platform) parts.push(model.platform)
  const billingLabel = BILLING_SOURCE_LABELS[model.billing_source]
  if (billingLabel) parts.push(billingLabel)
  return parts.join(' · ')
}

const styles: Record<string, CSSProperties> = {
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    padding: '12px 14px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
  },
  authorRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  authorButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    padding: '2px 4px',
    margin: '-2px -4px',
    border: 0,
    borderRadius: 8,
    background: 'transparent',
    color: arkmeTheme.text,
    cursor: 'pointer',
    textAlign: 'left',
  },
  avatar: {
    width: 28,
    height: 28,
    borderRadius: 999,
    objectFit: 'cover',
    flex: 'none',
    background: arkmeTheme.subtle,
  },
  avatarFallback: {
    width: 28,
    height: 28,
    borderRadius: 999,
    flex: 'none',
    display: 'grid',
    placeItems: 'center',
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontSize: 12,
    fontWeight: 600,
  },
  authorName: {
    fontSize: 13,
    fontWeight: 600,
    lineHeight: '18px',
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  metaRow: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 11.5,
    color: arkmeTheme.tertiary,
    flexWrap: 'wrap',
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  sectionLabel: {
    fontSize: 11.5,
    fontWeight: 600,
    color: arkmeTheme.secondary,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  chipRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
  },
  modelBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '3px 8px',
    borderRadius: 999,
    fontSize: 11.5,
    lineHeight: '16px',
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.text,
    border: `1px solid ${arkmeTheme.borderSoft}`,
  },
  modelRole: {
    fontSize: 10.5,
    color: arkmeTheme.secondary,
    paddingRight: 4,
    borderRight: `1px solid ${arkmeTheme.borderSoft}`,
  },
  styleTag: {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '2px 8px',
    borderRadius: 999,
    fontSize: 11.5,
    lineHeight: '16px',
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
  },
  promptBox: {
    padding: '9px 10px',
    borderRadius: 9,
    background: arkmeTheme.subtle,
    color: arkmeTheme.text,
    fontSize: 12.5,
    lineHeight: '19px',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  promptCollapsed: {
    display: '-webkit-box',
    WebkitLineClamp: 3,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
  },
  promptActions: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
  },
  textButton: {
    border: 0,
    padding: '2px 6px',
    borderRadius: 6,
    background: 'transparent',
    color: arkmeTheme.accent,
    fontSize: 11.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
  softNotice: {
    padding: '8px 10px',
    borderRadius: 9,
    background: arkmeTheme.subtle,
    color: arkmeTheme.tertiary,
    fontSize: 12,
    lineHeight: '18px',
  },
  timelineList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 0,
    padding: '8px 10px',
    borderRadius: 10,
    background: arkmeTheme.subtle,
  },
  timelineRow: {
    display: 'flex',
    alignItems: 'stretch',
    gap: 10,
  },
  timelineRail: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    width: 12,
    flex: 'none',
    paddingTop: 5,
  },
  timelineDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    background: arkmeTheme.accent,
    flex: 'none',
  },
  timelineDotMuted: {
    width: 7,
    height: 7,
    borderRadius: 999,
    background: arkmeTheme.tertiary,
    opacity: 0.55,
    flex: 'none',
  },
  timelineLine: {
    width: 1.5,
    flex: 1,
    minHeight: 14,
    marginTop: 4,
    background: arkmeTheme.borderSoft,
  },
  timelineContentCol: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    paddingBottom: 10,
  },
  timelineMeta: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
    fontSize: 11,
    lineHeight: '15px',
    color: arkmeTheme.tertiary,
  },
  intentCreatePill: {
    padding: '1px 6px',
    borderRadius: 999,
    fontSize: 10.5,
    fontWeight: 500,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
  },
  intentRefinePill: {
    padding: '1px 6px',
    borderRadius: 999,
    fontSize: 10.5,
    fontWeight: 500,
    background: arkmeTheme.layer2,
    color: arkmeTheme.secondary,
    border: `1px solid ${arkmeTheme.borderSoft}`,
  },
  privatePill: {
    padding: '1px 6px',
    borderRadius: 999,
    fontSize: 10.5,
    background: arkmeTheme.layer2,
    color: arkmeTheme.tertiary,
    border: `1px solid ${arkmeTheme.borderSoft}`,
  },
  timelineText: {
    fontSize: 12.5,
    lineHeight: '19px',
    color: arkmeTheme.text,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  timelineTextMuted: {
    fontSize: 12.5,
    lineHeight: '19px',
    color: arkmeTheme.secondary,
    opacity: 0.72,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  derivedRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    paddingTop: 6,
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    fontSize: 12,
    color: arkmeTheme.secondary,
    flexWrap: 'wrap',
  },
  derivedButton: {
    border: 0,
    padding: 0,
    background: 'transparent',
    color: arkmeTheme.accent,
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
  },
}

export interface ArkmeCreationProvenanceCardProps {
  provenance?: CreationProvenance
  creationContext?: CreationContext
  isAuthor?: boolean
  author?: StickerPackAuthorView
  subscriberCount?: number
  onAuthorClick?: (author: StickerPackAuthorView) => void
  onDerivedParentClick?: (derived: CreationProvenanceDerivedFrom) => void
}

/**
 * Cross-modal reusable AI creation provenance card shared by arkme-sticker-pack,
 * planned arkme-music, and arkme-miniapp detail sheets.
 * Never renders author-private origin_context, source_surface, conversation_id,
 * message_id, or ref_image_asset_uids.
 */
export function ArkmeCreationProvenanceCard({
  provenance,
  creationContext,
  isAuthor = false,
  author,
  subscriberCount,
  onAuthorClick,
  onDerivedParentClick,
}: ArkmeCreationProvenanceCardProps) {
  useArkmeLocale()
  const [promptExpanded, setPromptExpanded] = useState(false)
  const [timelineExpanded, setTimelineExpanded] = useState(false)
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [avatarFailed, setAvatarFailed] = useState(false)

  const modelsUsed = provenance?.models_used ?? []
  const recipe = provenance?.public_recipe
  const styleTags = (recipe?.style_tags ?? []).filter(tag => tag.trim() !== '')
  const effectiveContext = creationContext ?? provenance?.creation_context
  const contextMessages = useMemo<CreationContextMessage[]>(() => {
    if (!effectiveContext || !Array.isArray(effectiveContext.messages)) return []
    const cleaned = effectiveContext.messages.filter(m => typeof m.content === 'string' && m.content.trim() !== '')
    if (isAuthor) return cleaned
    if (!effectiveContext.show_public) return []
    return cleaned.filter(m => m.selected)
  }, [effectiveContext, isAuthor])
  const hasStructuredContext = effectiveContext !== undefined
    && (contextMessages.length > 0 || effectiveContext.show_public === false || effectiveContext.messages.length > 0)

  const promptVisible = recipe?.visible !== false
  const publicPrompt = promptVisible && typeof recipe?.prompt === 'string' ? recipe.prompt.trim() : ''
  const derivedFrom = provenance?.derived_from
  const createdLabel = formatCreatedAt(provenance?.created_at)
  const avatarSrc = !avatarFailed ? safeHttpUrl(author?.avatar_url) : undefined

  const copyPayload = hasStructuredContext
    ? contextMessages.map(m => m.content.trim()).filter(Boolean).join('\n\n')
    : publicPrompt

  useEffect(() => {
    setPromptExpanded(false)
    setTimelineExpanded(false)
    setCopyFeedback('idle')
  }, [copyPayload, promptVisible, effectiveContext?.show_public])

  useEffect(() => {
    setAvatarFailed(false)
  }, [author?.avatar_url])

  useEffect(() => {
    if (copyFeedback === 'idle') return
    const timer = setTimeout(() => { setCopyFeedback('idle') }, 2_000)
    return () => { clearTimeout(timer) }
  }, [copyFeedback])

  const copyText = async (text: string) => {
    if (text === '') return
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        setCopyFeedback('copied')
        return
      }
      setCopyFeedback('failed')
    } catch {
      setCopyFeedback('failed')
    }
  }

  const authorNickname = author?.nickname?.trim() || tr('创作者')
  const authorInitial = [...authorNickname][0] || '创'
  const shouldShowExpand = publicPrompt.length > 90 || publicPrompt.includes('\n')
  const visibleTimeline = timelineExpanded ? contextMessages : contextMessages.slice(0, TIMELINE_FOLD_LIMIT)
  const hasMoreTimeline = contextMessages.length > TIMELINE_FOLD_LIMIT

  if (
    author === undefined
    && modelsUsed.length === 0
    && styleTags.length === 0
    && !hasStructuredContext
    && recipe === undefined
    && derivedFrom === undefined
  ) {
    return null
  }

  return <section
    style={styles.card}
    aria-label={tr('AI 创作信息')}
    data-arkme-creation-provenance-card="true"
  >
    {author !== undefined && <div style={styles.authorRow}>
      <button
        type="button"
        style={{ ...styles.authorButton, ...(onAuthorClick ? {} : { cursor: 'default' }) }}
        data-arkme-provenance-author="true"
        aria-label={tr('查看创作者 {v0} 资料', { v0: authorNickname })}
        onClick={() => { onAuthorClick?.(author) }}
      >
        {avatarSrc !== undefined ? <img
          src={avatarSrc}
          alt={authorNickname}
          style={styles.avatar}
          onError={() => { setAvatarFailed(true) }}
        /> : <span aria-hidden style={styles.avatarFallback}>{authorInitial}</span>}
        <span style={styles.authorName}>{authorNickname}</span>
      </button>
      <div style={styles.metaRow}>
        {createdLabel !== '' && <span>{createdLabel}</span>}
        {typeof subscriberCount === 'number' && Number.isFinite(subscriberCount) && subscriberCount >= 0 && (
          <span>{tr('已有 {v0} 人添加', { v0: String(Math.trunc(subscriberCount)) })}</span>
        )}
      </div>
    </div>}

    {modelsUsed.length > 0 && <div style={styles.section}>
      <div style={styles.sectionLabel}><span>{tr('使用模型')}</span></div>
      <div style={styles.chipRow}>
        {modelsUsed.map((model, index) => {
          const roleLabel = MODEL_ROLE_LABELS[model.role] ?? model.role
          const label = model.display_name?.trim() || model.canonical_id
          return <span
            key={`${model.role}:${model.canonical_id}:${String(index)}`}
            style={styles.modelBadge}
            title={modelBadgeTitle(model)}
            data-arkme-provenance-model-badge={model.canonical_id}
          >
            {roleLabel !== '' && <span style={styles.modelRole}>{tr(roleLabel)}</span>}
            <span>{label}</span>
          </span>
        })}
      </div>
    </div>}

    {styleTags.length > 0 && <div style={styles.section}>
      <div style={styles.sectionLabel}><span>{tr('风格标签')}</span></div>
      <div style={styles.chipRow}>
        {styleTags.map(tag => <span
          key={tag}
          style={styles.styleTag}
          data-arkme-provenance-style-tag={tag}
        >#{tag}</span>)}
      </div>
    </div>}

    {hasStructuredContext ? <div style={styles.section} data-arkme-creation-context-section="true">
      <div style={styles.sectionLabel}>
        <span>{tr('创作上下文')}</span>
        {contextMessages.length > 0 && <div style={styles.promptActions}>
          {hasMoreTimeline && <button
            type="button"
            style={styles.textButton}
            data-arkme-creation-context-expand="true"
            onClick={() => { setTimelineExpanded(value => !value) }}
          >{timelineExpanded ? tr('收起') : tr('展开全部 {v0} 条', { v0: String(contextMessages.length) })}</button>}
          <button
            type="button"
            style={styles.textButton}
            data-arkme-provenance-copy-prompt="true"
            onClick={() => { void copyText(copyPayload) }}
          >{copyFeedback === 'copied' ? tr('已复制') : copyFeedback === 'failed' ? tr('复制失败') : tr('复制全部')}</button>
        </div>}
      </div>
      {contextMessages.length === 0 ? <div style={styles.softNotice} data-arkme-provenance-prompt-hidden="true">
        {tr('作者未公开创作上下文')}
      </div> : <div style={styles.timelineList} data-arkme-creation-context-timeline="true">
        {visibleTimeline.map((msg, index) => {
          const isLast = index === visibleTimeline.length - 1
          const isUnpublishedForAuthor = isAuthor && (!effectiveContext.show_public || !msg.selected)
          const timeLabel = formatCreationContextTimestamp(msg.sent_at_ms)
          const isCreate = msg.intent_kind === 'create' || (msg.intent_kind !== 'refine' && index === 0)
          return <div
            key={`${msg.message_id ?? String(msg.sent_at_ms)}:${String(index)}`}
            style={styles.timelineRow}
            data-arkme-creation-context-item={String(index)}
            data-arkme-creation-context-unpublished={isUnpublishedForAuthor ? 'true' : 'false'}
          >
            <div style={styles.timelineRail} aria-hidden>
              <span style={isUnpublishedForAuthor ? styles.timelineDotMuted : styles.timelineDot} />
              {!isLast && <span style={styles.timelineLine} />}
            </div>
            <div style={{ ...styles.timelineContentCol, ...(isLast ? { paddingBottom: 0 } : {}) }}>
              <div style={styles.timelineMeta}>
                {timeLabel !== '' && <span>{timeLabel}</span>}
                <span style={isCreate ? styles.intentCreatePill : styles.intentRefinePill}>
                  {isCreate ? tr('发起创作') : tr('调整改进')}
                </span>
                {isUnpublishedForAuthor && <span style={styles.privatePill} data-arkme-creation-context-private-badge="true">
                  {tr('未公开')}
                </span>}
              </div>
              <div style={isUnpublishedForAuthor ? styles.timelineTextMuted : styles.timelineText}>
                {msg.content}
              </div>
            </div>
          </div>
        })}
      </div>}
    </div> : recipe !== undefined && <div style={styles.section}>
      <div style={styles.sectionLabel}>
        <span>{tr('历史创作记录')}</span>
        {promptVisible && publicPrompt !== '' && <div style={styles.promptActions}>
          {shouldShowExpand && <button
            type="button"
            style={styles.textButton}
            data-arkme-provenance-prompt-toggle="true"
            onClick={() => { setPromptExpanded(value => !value) }}
          >{promptExpanded ? tr('收起') : tr('展开')}</button>}
          <button
            type="button"
            style={styles.textButton}
            data-arkme-provenance-copy-prompt="true"
            onClick={() => { void copyText(publicPrompt) }}
          >{copyFeedback === 'copied' ? tr('已复制') : copyFeedback === 'failed' ? tr('复制失败') : tr('复制全部')}</button>
        </div>}
      </div>
      {!promptVisible ? <div style={styles.softNotice} data-arkme-provenance-prompt-hidden="true">
        {tr('作者未公开提示词，但仍可参考此风格创作')}
      </div> : publicPrompt !== '' ? <div
        style={{ ...styles.promptBox, ...(promptExpanded ? {} : styles.promptCollapsed) }}
        data-arkme-provenance-prompt-text="true"
        data-expanded={promptExpanded ? 'true' : 'false'}
      >{publicPrompt}</div> : <div style={styles.softNotice}>
        {tr('暂无公开提示词描述')}
      </div>}
    </div>}

    {derivedFrom !== undefined && derivedFrom.parent_id.trim() !== '' && <div
      style={styles.derivedRow}
      data-arkme-provenance-derived-from={derivedFrom.parent_id}
    >
      <span>{tr('灵感来源于')}</span>
      {onDerivedParentClick ? <button
        type="button"
        style={styles.derivedButton}
        onClick={() => { onDerivedParentClick(derivedFrom) }}
      >《{derivedFrom.parent_name_snapshot || derivedFrom.parent_id}》</button>
        : <span>《{derivedFrom.parent_name_snapshot || derivedFrom.parent_id}》</span>}
    </div>}
  </section>
}
