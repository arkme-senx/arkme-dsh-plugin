import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type {
  StickerWorkshopStarterChipId,
  StickerWorkshopStarterContext,
} from '../sticker-pack-contract.js'
import { callArkme } from './api.js'
import { stageInitialArkoThreadPrompt } from './ArkmeArkoThreadPane.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkoWorkroomsStore } from './arko-workrooms-store.js'
import { arkmeAuthStore } from './auth-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeUi } from './ui-controller.js'

export interface StickerWorkshopStarterChip {
  id: StickerWorkshopStarterChipId
  label: string
  description: string
}

export const STICKER_WORKSHOP_STARTER_CHIPS: readonly StickerWorkshopStarterChip[] = [
  {
    id: 'same_style_my_character',
    label: '套用同款画风，换成我的主角',
    description: '保留参考画风，替换成你自己的角色或宠物',
  },
  {
    id: 'same_style_new_captions',
    label: '保留画风，换一套聊天词组',
    description: '保留画风，换成打工人 / 情侣 / 朋友互怼等热词',
  },
  {
    id: 'custom_from_scratch',
    label: '从零自定义一套新表情包',
    description: '自由挑选软萌手绘 / 3D 盲盒 / 魔性简笔画 / 像素风',
  },
] as const

export function buildWorkshopStarterPrompt(
  chipId: StickerWorkshopStarterChipId,
  context: StickerWorkshopStarterContext,
): string {
  const refLabel = context.refPackName ? `《${context.refPackName}》` : '参考表情包'
  const styleSummary = context.styleTags.length > 0 ? `（风格：${context.styleTags.join('、')}）` : ''
  if (chipId === 'same_style_my_character') {
    return `帮我做一套 8 张的聊天表情包，套用${refLabel}的画风${styleSummary}，主角换成：`
  }
  if (chipId === 'same_style_new_captions') {
    return `帮我做一套 8 张的聊天表情包，保留${refLabel}的画风${styleSummary}，把配文换成打工人/朋友聊天常用词组（例如：收到、摸鱼中、马上到、裂开、棒棒哒、下班啦、已读乱回、谢谢老板）。`
  }
  return '帮我从零创作一套 8 张的聊天表情包，画风选【软萌手绘 / 3D 盲盒 / 魔性简笔画 / 像素风】，主角设定是：'
}

export function composeWorkshopSubmissionPrompt(
  userInput: string,
  context: StickerWorkshopStarterContext,
): string {
  const trimmed = userInput.trim()
  if (trimmed === '') return ''
  if (context.mode === 'scratch') return trimmed
  const lines: string[] = []
  if (context.mode === 'author_edit' && context.refPackId) {
    lines.push(`[表情包工坊·修改已有套包] pack_id=${context.refPackId}${context.refPackName ? ` 名称=${context.refPackName}` : ''}`)
  } else if (context.refPackId) {
    lines.push(`[表情包工坊·同款灵感参考] ref_pack_id=${context.refPackId}${context.refPackName ? ` 参考套包=${context.refPackName}` : ''}`)
  }
  if (context.styleTags.length > 0) {
    lines.push(`参考风格标签：${context.styleTags.join('、')}`)
  }
  if (context.suggestedModels.length > 0) {
    lines.push(`参考模型：${context.suggestedModels.join('、')}`)
  }
  if (context.publicPrompt) {
    lines.push(`公开参考提示词：${context.publicPrompt}`)
  }
  lines.push(`创作需求：${trimmed}`)
  return lines.join('\n')
}

function safeImageUrl(url: string | undefined): string | undefined {
  const value = typeof url === 'string' ? url.trim() : ''
  if (value === '') return undefined
  if (/^https?:\/\//iu.test(value) || value.startsWith('/arkme-self/')) return value
  return undefined
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 150,
    display: 'grid',
    placeItems: 'center',
    padding: 20,
    background: 'rgba(15, 18, 24, .52)',
  },
  dialog: {
    width: 'min(560px, 100%)',
    maxHeight: 'min(680px, calc(100vh - 40px))',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    borderRadius: 16,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    boxShadow: '0 20px 56px rgba(0, 0, 0, .28)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '14px 18px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
  },
  titleWrap: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
  title: { margin: 0, fontSize: 15.5, fontWeight: 600, lineHeight: '22px', color: arkmeTheme.text },
  subtitle: { fontSize: 12, color: arkmeTheme.tertiary, lineHeight: '16px' },
  body: {
    flex: 1,
    overflowY: 'auto',
    padding: '16px 18px',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
  },
  refCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '12px 14px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
  },
  refHeader: { display: 'flex', alignItems: 'center', gap: 10 },
  refCover: {
    width: 48,
    height: 48,
    borderRadius: 10,
    objectFit: 'contain',
    background: arkmeTheme.subtle,
    flex: 'none',
  },
  refTitle: { fontSize: 13.5, fontWeight: 600, color: arkmeTheme.text },
  refLabel: { fontSize: 11, color: arkmeTheme.tertiary },
  tagRow: { display: 'flex', flexWrap: 'wrap', gap: 6 },
  tag: {
    padding: '2px 8px',
    borderRadius: 999,
    fontSize: 11.5,
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
  },
  modelTag: {
    padding: '2px 8px',
    borderRadius: 999,
    fontSize: 11.5,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.text,
  },
  refPrompt: {
    fontSize: 12,
    lineHeight: '18px',
    color: arkmeTheme.secondary,
    background: arkmeTheme.subtle,
    padding: '8px 10px',
    borderRadius: 8,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  chipsSection: { display: 'flex', flexDirection: 'column', gap: 8 },
  chipsLabel: { fontSize: 12, fontWeight: 600, color: arkmeTheme.secondary },
  chipsList: { display: 'flex', flexWrap: 'wrap', gap: 8 },
  chip: {
    padding: '7px 11px',
    borderRadius: 999,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    fontSize: 12.5,
    lineHeight: '18px',
    cursor: 'pointer',
    textAlign: 'left',
  },
  chipActive: {
    borderColor: arkmeTheme.accent,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.text,
  },
  composerWrap: {
    padding: '12px 18px 16px',
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    background: arkmeTheme.layer1,
  },
  textarea: {
    width: '100%',
    minHeight: 84,
    resize: 'vertical',
    boxSizing: 'border-box',
    padding: '10px 12px',
    borderRadius: 10,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 13.5,
    lineHeight: '20px',
    outline: 'none',
  },
  footerRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  footerHint: { fontSize: 11.5, color: arkmeTheme.tertiary },
  submitBtn: {
    padding: '8px 16px',
    border: 0,
    borderRadius: 9,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  errorText: {
    fontSize: 12,
    color: arkmeTheme.danger,
  },
}

export interface ArkmeStickerWorkshopSheetProps {
  context: StickerWorkshopStarterContext
  onClose: () => void
  onLaunched?: (sessionId: number, prompt: string) => void
  onSubmitPrompt?: (prompt: string, context: StickerWorkshopStarterContext) => Promise<void> | void
}

/**
 * Independent Arko Sticker Workshop launcher (lane: "thread").
 * Opening or closing without sending creates ZERO server sessions and never
 * touches the user's current chat composer or Arko home draft.
 */
export function ArkmeStickerWorkshopSheet({
  context,
  onClose,
  onLaunched,
  onSubmitPrompt,
}: ArkmeStickerWorkshopSheetProps) {
  useArkmeLocale()
  const authSnapshot = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const [selectedChip, setSelectedChip] = useState<StickerWorkshopStarterChipId | undefined>()
  const [draft, setDraft] = useState(
    context.mode === 'author_edit' && context.refPackName
      ? `帮我修改表情包《${context.refPackName}》，我想要：`
      : '',
  )
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [onClose, submitting])

  const selectChip = (chipId: StickerWorkshopStarterChipId) => {
    setSelectedChip(chipId)
    setError('')
    setDraft(buildWorkshopStarterPrompt(chipId, context))
  }

  const submit = async () => {
    const trimmed = draft.trim()
    if (trimmed === '' || submitting) return
    setSubmitting(true)
    setError('')
    const composedPrompt = composeWorkshopSubmissionPrompt(trimmed, context)
    try {
      if (onSubmitPrompt !== undefined) {
        await onSubmitPrompt(composedPrompt, context)
        onClose()
        return
      }
      const userId = authSnapshot.auth?.status === 'authenticated' ? authSnapshot.auth.userId : undefined
      const accountKey = authSnapshot.auth?.status === 'authenticated' && userId !== undefined
        ? `${authSnapshot.auth.environment}:${String(userId)}`
        : undefined
      let nextThreadId: number
      if (accountKey !== undefined) {
        nextThreadId = await arkoWorkroomsStore.createThread(accountKey)
      } else {
        const created = await callArkme<{ sessionId: number }>('arko.new-session', {
          ...(userId === undefined ? {} : { expectedUserId: userId }),
          lane: 'thread',
        })
        nextThreadId = created.sessionId
      }
      const title = context.refPackName
        ? tr('表情包工坊 · {v0}', { v0: context.refPackName })
        : tr('表情包工坊')
      stageInitialArkoThreadPrompt(nextThreadId, composedPrompt)
      arkmeUi.showArkoThread(nextThreadId, title)
      onLaunched?.(nextThreadId, composedPrompt)
      onClose()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('启动表情包工坊失败，请重试'))
    } finally {
      setSubmitting(false)
    }
  }

  const coverSrc = safeImageUrl(context.coverUrl)
  const showRefCard = context.mode !== 'scratch' && (
    context.refPackName !== undefined
    || context.styleTags.length > 0
    || context.suggestedModels.length > 0
    || context.publicPrompt !== undefined
    || context.promptHiddenByAuthor === true
  )

  const content = <div
    style={styles.backdrop}
    data-arkme-sticker-workshop-backdrop="true"
    onMouseDown={event => {
      if (event.target === event.currentTarget && !submitting) onClose()
    }}
  >
    <section
      role="dialog"
      aria-modal="true"
      aria-label={tr('表情包工坊')}
      style={styles.dialog}
      data-arkme-sticker-workshop="true"
      data-workshop-lane="thread"
      data-workshop-mode={context.mode}
    >
      <header style={styles.header}>
        <div style={styles.titleWrap}>
          <h2 style={styles.title}>{context.mode === 'author_edit' ? tr('✨ 改一改 / 补画表情') : tr('✨ 我也要做表情包')}</h2>
          <span style={styles.subtitle}>{tr('独立工坊线程，不会打断当前聊天输入与 Arko 主对话；未发送关闭不留空会话')}</span>
        </div>
        <ArkmeCloseButton type="button" aria-label={tr('关闭工坊')} disabled={submitting} onClick={onClose} />
      </header>

      <div style={styles.body}>
        {showRefCard && <div style={styles.refCard} data-arkme-workshop-reference-card="true">
          <div style={styles.refHeader}>
            {coverSrc !== undefined && <img src={coverSrc} alt="" style={styles.refCover} />}
            <div style={{ minWidth: 0 }}>
              <div style={styles.refLabel}>{context.mode === 'author_edit' ? tr('正在编辑套包') : tr('参考灵感卡（已脱敏）')}</div>
              {context.refPackName && <div style={styles.refTitle}>{context.refPackName}</div>}
            </div>
          </div>
          {(context.styleTags.length > 0 || context.suggestedModels.length > 0) && <div style={styles.tagRow}>
            {context.suggestedModels.map(model => <span key={`model:${model}`} style={styles.modelTag}>{model}</span>)}
            {context.styleTags.map(tag => <span key={`tag:${tag}`} style={styles.tag}>#{tag}</span>)}
          </div>}
          {context.publicPrompt ? <div style={styles.refPrompt} data-arkme-workshop-public-prompt="true">
            {context.publicPrompt}
          </div> : context.promptHiddenByAuthor ? <div style={styles.refPrompt}>
            {tr('作者未公开提示词，将参考同款画风与模型继续创作')}
          </div> : null}
        </div>}

        <div style={styles.chipsSection}>
          <span style={styles.chipsLabel}>{tr('快捷起步')}</span>
          <div style={styles.chipsList}>
            {STICKER_WORKSHOP_STARTER_CHIPS.map(chip => <button
              key={chip.id}
              type="button"
              style={{ ...styles.chip, ...(selectedChip === chip.id ? styles.chipActive : {}) }}
              data-arkme-sticker-starter-chip={chip.id}
              title={tr(chip.description)}
              disabled={submitting}
              onClick={() => { selectChip(chip.id) }}
            >{tr(chip.label)}</button>)}
          </div>
        </div>
      </div>

      <footer style={styles.composerWrap}>
        {error !== '' && <div role="alert" style={styles.errorText}>{error}</div>}
        <textarea
          aria-label={tr('输入表情包创作需求')}
          placeholder={tr('描述你想要的主角、画风和 8 个常用配文，例如：戴圆眼镜的橘猫打工人，配文“收到、摸鱼中、下班啦”…')}
          value={draft}
          disabled={submitting}
          style={styles.textarea}
          data-arkme-workshop-input="true"
          onChange={event => { setDraft(event.target.value) }}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void submit()
            }
          }}
        />
        <div style={styles.footerRow}>
          <span style={styles.footerHint}>{tr('发送后将在独立工坊线程中策划并生成定妆照')}</span>
          <button
            type="button"
            style={{ ...styles.submitBtn, opacity: draft.trim() === '' || submitting ? 0.45 : 1 }}
            disabled={draft.trim() === '' || submitting}
            data-arkme-workshop-submit="true"
            onClick={() => { void submit() }}
          >{submitting ? tr('正在开启工坊…') : tr('开始制作')}</button>
        </div>
      </footer>
    </section>
  </div>

  return typeof document === 'undefined' ? content : createPortal(content, document.body)
}
