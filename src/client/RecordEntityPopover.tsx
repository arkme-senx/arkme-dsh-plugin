// PARITY_SPEC: docs/feature-parity/canonical-entity-hub.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ArrowUpRight } from '@phosphor-icons/react/dist/icons/ArrowUpRight'
import { Prohibit } from '@phosphor-icons/react/dist/icons/Prohibit'
import { SlidersHorizontal } from '@phosphor-icons/react/dist/icons/SlidersHorizontal'
import { Waveform } from '@phosphor-icons/react/dist/icons/Waveform'
import { X } from '@phosphor-icons/react/dist/icons/X'
import type { ExploreDetail, ExploreItem, ExploreMutation, RecordEntitiesPayload, RecordEntityMentionItem } from '../explore-contract.js'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { CANONICAL_ENTITY_CATEGORIES, canonicalEntityCategoryLabel } from './entity-highlight-matcher.js'
import { tr, useArkmeLocale } from './locale.js'

function splitTagInput(raw: string): string[] {
  return [...new Set(raw.split(/[,，、;；\n]+/u).map(s => s.trim()).filter(Boolean))]
}

export interface EntityGovernanceDraft {
  name: string
  entityType: number
  gloss: string
  aliases: string[]
  asrWrongAliases: string[]
  speechBoostPinned: boolean
}

function stringArrayEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

export function EntityGovernanceEditorForm({
  refToken,
  initial,
  onCancel,
  onSaved,
}: {
  refToken: string
  initial: EntityGovernanceDraft
  onCancel: () => void
  onSaved: (updated: EntityGovernanceDraft) => void
}) {
  useArkmeLocale()
  const initialAliasesDisplay = initial.aliases.join('、')
  const initialAsrWrongDisplay = initial.asrWrongAliases.join('、')
  const [name, setName] = useState(initial.name)
  // Keep original type (even legacy 5/9) so editing unrelated fields never silently reclassifies.
  const [entityType, setEntityType] = useState(initial.entityType)
  const [gloss, setGloss] = useState(initial.gloss)
  const [aliasesText, setAliasesText] = useState(initialAliasesDisplay)
  const [asrWrongText, setAsrWrongText] = useState(initialAsrWrongDisplay)
  const [speechBoostPinned, setSpeechBoostPinned] = useState(initial.speechBoostPinned)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const controllerRef = useRef<AbortController>()
  useEffect(() => () => controllerRef.current?.abort(), [])

  const submit = async () => {
    const cleanName = name.trim()
    if (!cleanName || saving) return
    const aliasesDirty = aliasesText !== initialAliasesDisplay
    const asrWrongDirty = asrWrongText !== initialAsrWrongDisplay
    const aliases = aliasesDirty ? splitTagInput(aliasesText) : initial.aliases
    const asrWrongAliases = asrWrongDirty ? splitTagInput(asrWrongText) : initial.asrWrongAliases
    const cleanGloss = gloss.trim()
    const cleanInitialName = initial.name.trim()
    const cleanInitialGloss = initial.gloss.trim()
    const typeDirty = entityType !== initial.entityType && CANONICAL_ENTITY_CATEGORIES.some(c => c.type === entityType)
    const mutation: ExploreMutation = {
      ref: refToken,
      action: 'update_entity',
      ...(cleanName !== cleanInitialName ? { name: cleanName } : {}),
      ...(typeDirty ? { entityType } : {}),
      ...(cleanGloss !== cleanInitialGloss ? { gloss: cleanGloss } : {}),
      ...(aliasesDirty && !stringArrayEqual(aliases, initial.aliases) ? { aliases } : {}),
      ...(asrWrongDirty && !stringArrayEqual(asrWrongAliases, initial.asrWrongAliases) ? { asrWrongAliases } : {}),
      ...(speechBoostPinned !== initial.speechBoostPinned ? { speechBoostPinned } : {}),
    }
    if (Object.keys(mutation).length <= 2) {
      onSaved({ name: cleanName, entityType, gloss: cleanGloss, aliases, asrWrongAliases, speechBoostPinned })
      return
    }
    const controller = new AbortController()
    controllerRef.current = controller
    setSaving(true)
    setError('')
    try {
      await callArkme('explore.mutate', { ...mutation }, controller.signal)
      if (!controller.signal.aborted) {
        onSaved({ name: cleanName, entityType, gloss: cleanGloss, aliases, asrWrongAliases, speechBoostPinned })
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : tr('保存失败，请稍后重试'))
      }
    } finally {
      if (!controller.signal.aborted) setSaving(false)
    }
  }

  return <form onSubmit={e => { e.preventDefault(); void submit() }} style={editorFormStyle} data-arkme-entity-editor="true">
    <label style={fieldLabelStyle}>
      <span>{tr('实体主名')}</span>
      <input
        value={name}
        onChange={e => setName(e.target.value)}
        maxLength={200}
        required
        style={inputStyle}
        data-arkme-entity-editor-name="true"
      />
    </label>
    <div style={fieldLabelStyle}>
      <span>{tr('规范分类')}</span>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {CANONICAL_ENTITY_CATEGORIES.map(option => {
          const active = entityType === option.type
          return <button
            key={option.type}
            type="button"
            aria-pressed={active}
            onClick={() => setEntityType(option.type)}
            style={{
              ...categoryButtonStyle,
              background: active ? arkmeTheme.accent : arkmeTheme.hover,
              color: active ? '#fff' : arkmeTheme.text,
              borderColor: active ? arkmeTheme.accent : arkmeTheme.border,
            }}
            data-arkme-entity-type-option={String(option.type)}
          >{tr(option.label)}</button>
        })}
      </div>
    </div>
    <label style={fieldLabelStyle}>
      <span>{tr('一句话说明（区分同名实体）')}</span>
      <input
        value={gloss}
        onChange={e => setGloss(e.target.value)}
        placeholder={tr('例如：森果云产品经理')}
        maxLength={500}
        style={inputStyle}
      />
    </label>
    <label style={fieldLabelStyle}>
      <span>{tr('别名（用逗号或顿号分隔）')}</span>
      <input
        value={aliasesText}
        onChange={e => setAliasesText(e.target.value)}
        placeholder={tr('例如：璐璐、Lulu')}
        maxLength={500}
        style={inputStyle}
      />
    </label>
    <label style={fieldLabelStyle}>
      <span>{tr('语音易错词（仅用于 ASR 纠偏）')}</span>
      <input
        value={asrWrongText}
        onChange={e => setAsrWrongText(e.target.value)}
        placeholder={tr('例如：唐露露、苏帕贝斯')}
        maxLength={500}
        style={inputStyle}
      />
    </label>
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: arkmeTheme.text, cursor: 'pointer' }}>
      <input
        type="checkbox"
        checked={speechBoostPinned}
        onChange={e => setSpeechBoostPinned(e.target.checked)}
        style={{ width: 'auto', margin: 0 }}
      />
      <span>{tr('置顶语音转写热词')}</span>
    </label>
    {error && <div role="alert" style={{ fontSize: 12, color: arkmeTheme.danger }}>{error}</div>}
    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
      <button type="button" onClick={onCancel} disabled={saving} style={secondaryButtonStyle}>{tr('取消')}</button>
      <button type="submit" disabled={saving || !name.trim()} style={primaryButtonStyle}>{saving ? tr('保存中…') : tr('保存')}</button>
    </div>
  </form>
}

interface StripChip {
  key: string
  ref: string
  label: string
  category: string
  isCandidate: boolean
  mention: RecordEntityMentionItem
}

export function RecordEntityStrip({
  payload,
  includeCandidates,
  onSelect,
}: {
  payload: RecordEntitiesPayload
  includeCandidates: boolean
  onSelect: (mention: RecordEntityMentionItem) => void
}) {
  useArkmeLocale()
  const chips = useMemo<StripChip[]>(() => {
    const seen = new Set<string>()
    const result: StripChip[] = []
    const mentions = Array.isArray(payload.mentions) ? payload.mentions : []
    const entities = Array.isArray(payload.entities) ? payload.entities : []
    for (const mention of mentions) {
      if (mention.lifecycleState !== 'active' && !(includeCandidates && mention.lifecycleState === 'candidate')) continue
      if (seen.has(mention.key)) continue
      seen.add(mention.key)
      result.push({
        key: mention.key,
        ref: mention.ref,
        label: mention.canonicalName || mention.surfaceText,
        category: mention.category,
        isCandidate: mention.lifecycleState === 'candidate',
        mention,
      })
    }
    // Only fall back to legacy entities[] when the payload has no mentions[] at all.
    // Never resurrect candidate/inactive mentions filtered out by lifecycleState above.
    if (mentions.length === 0) {
      for (const entity of entities) {
        if (seen.has(entity.key)) continue
        seen.add(entity.key)
        result.push({
          key: entity.key,
          ref: entity.ref,
          label: entity.title,
          category: entity.category,
          isCandidate: false,
          mention: {
            mentionId: `chip:${entity.key}`,
            key: entity.key,
            ref: entity.ref,
            canonicalName: entity.title,
            entityType: entity.type,
            category: entity.category,
            lifecycleState: 'active',
            runeStart: 0,
            runeEnd: Math.max(1, Array.from(entity.title).length),
            surfaceText: entity.title,
          },
        })
      }
    }
    return result
  }, [payload, includeCandidates])

  if (chips.length === 0) return null

  return <div
    data-arkme-detail-entity-strip="true"
    aria-label={tr('识别到的实体')}
    style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}
  >
    {chips.map(chip => <button
      key={chip.key}
      type="button"
      data-arkme-detail-entity-chip={chip.key}
      onClick={event => { event.stopPropagation(); onSelect(chip.mention) }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '3px 9px',
        borderRadius: 999,
        border: chip.isCandidate ? `1px dashed ${arkmeTheme.border}` : `1px solid ${arkmeTheme.border}`,
        background: arkmeTheme.hover,
        color: chip.isCandidate ? arkmeTheme.secondary : arkmeTheme.text,
        font: 'inherit',
        fontSize: 12,
        lineHeight: '18px',
        cursor: 'pointer',
      }}
    >
      <span style={{ color: arkmeTheme.tertiary, fontSize: 11 }}>{tr(chip.category)}</span>
      <span>{chip.label}</span>
      {chip.isCandidate && <span style={{ color: arkmeTheme.tertiary, fontSize: 10 }}>{tr('候选')}</span>}
    </button>)}
  </div>
}

export function RecordEntityPopover({
  mention,
  onClose,
  onOpenDetail,
  onUpdated,
  onBlocked,
}: {
  mention: RecordEntityMentionItem
  onClose: () => void
  onOpenDetail: (item: ExploreItem) => void
  onUpdated: (key: string, patch: { name?: string; entityType?: number }) => void
  onBlocked: (key: string) => void
}) {
  useArkmeLocale()
  const [detail, setDetail] = useState<ExploreDetail | undefined>(undefined)
  const [detailState, setDetailState] = useState<'loading' | 'loaded' | 'error'>('loading')
  const [reloadToken, setReloadToken] = useState(0)
  const [editing, setEditing] = useState(false)
  const [confirmBlock, setConfirmBlock] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    setDetail(undefined)
    setDetailState('loading')
    setEditing(false)
    setConfirmBlock(false)
    setError('')
    void callArkme<ExploreDetail>('explore.detail', { ref: mention.ref, part: 'overview' }, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        if (result?.entityGovernance) {
          setDetail(result)
          setDetailState('loaded')
        } else {
          setDetail(result)
          setDetailState('error')
        }
      })
      .catch(() => { if (!controller.signal.aborted) setDetailState('error') })
    return () => { controller.abort() }
  }, [mention.ref, reloadToken])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onClose() }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [busy, onClose])

  const gov = detail?.entityGovernance
  const governanceReady = detailState === 'loaded' && gov !== undefined
  const effectiveRef = detail?.item.ref || mention.ref
  const title = detail?.item.title || mention.canonicalName || mention.surfaceText
  const entityType = gov?.entityType ?? mention.entityType
  const category = canonicalEntityCategoryLabel(entityType)
  const gloss = gov?.gloss ?? ''
  const summary = detail?.item.summary ?? ''
  const aliases = gov?.aliases ?? []
  const asrWrongAliases = gov?.asrWrongAliases ?? []
  const speechBoostPinned = gov?.speechBoostPinned ?? false
  const mentionCount = gov?.mentionCount ?? detail?.item.count ?? 0
  const lifecycleState = gov?.lifecycleState ?? mention.lifecycleState

  const togglePin = async () => {
    if (busy || !governanceReady) return
    const nextPinned = !speechBoostPinned
    setBusy(true)
    setError('')
    try {
      await callArkme('explore.mutate', { ref: effectiveRef, action: 'update_entity', speechBoostPinned: nextPinned })
      setDetail(prev => prev?.entityGovernance ? {
        ...prev,
        entityGovernance: { ...prev.entityGovernance, speechBoostPinned: nextPinned },
      } : prev)
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('更新热词状态失败'))
    } finally {
      setBusy(false)
    }
  }

  const performBlock = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await callArkme('explore.mutate', { ref: effectiveRef, action: 'block' })
      onBlocked(mention.key)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('拉黑失败，请稍后重试'))
    } finally {
      setBusy(false)
    }
  }

  const openEntityArchive = () => {
    const targetItem: ExploreItem = detail?.item ?? {
      key: mention.key,
      ref: mention.ref,
      title,
      summary,
      category,
      status: lifecycleState === 'candidate' ? '候选' : '',
      date: 0,
      count: mentionCount,
    }
    onClose()
    onOpenDetail(targetItem)
  }

  return <div
    role="dialog"
    aria-modal="true"
    aria-label={tr('识别实体详情')}
    data-arkme-entity-popover="true"
    onClick={event => { if (event.target === event.currentTarget && !busy) onClose() }}
    style={backdropStyle}
  >
    <div ref={rootRef} style={cardStyle}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 600, color: arkmeTheme.text, wordBreak: 'break-word' }} data-arkme-entity-popover-title="true">
            {title}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 4, fontSize: 12, color: arkmeTheme.secondary }}>
            <span style={pillStyle}>{tr(category)}</span>
            {lifecycleState === 'candidate' && <span style={{ ...pillStyle, color: '#c26a00', background: 'rgba(245,158,11,0.14)' }}>{tr('候选实体')}</span>}
            {mentionCount > 0 && <span>{tr('提及 {v0} 次', { v0: String(mentionCount) })}</span>}
            {detailState === 'loading' && <span style={{ color: arkmeTheme.tertiary }}>{tr('加载中…')}</span>}
          </div>
        </div>
        <button type="button" aria-label={tr('关闭')} onClick={onClose} disabled={busy} style={iconButtonStyle}>
          <X size={16} />
        </button>
      </div>

      {mention.surfaceText && mention.surfaceText !== title && (
        <div style={{ fontSize: 12, color: arkmeTheme.tertiary }}>
          {tr('本条原文命中：「{v0}」', { v0: mention.surfaceText })}
        </div>
      )}

      {detailState === 'error' && (
        <div role="alert" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '8px 10px', borderRadius: 8, background: arkmeTheme.dangerSoft, fontSize: 12, color: arkmeTheme.danger }} data-arkme-entity-detail-error="true">
          <span>{tr('实体治理信息加载失败，暂不可编辑或切换热词')}</span>
          <button type="button" onClick={() => setReloadToken(v => v + 1)} style={secondaryButtonStyle}>{tr('重试')}</button>
        </div>
      )}

      {editing && governanceReady ? <EntityGovernanceEditorForm
        refToken={effectiveRef}
        initial={{ name: title, entityType, gloss, aliases, asrWrongAliases, speechBoostPinned }}
        onCancel={() => setEditing(false)}
        onSaved={updated => {
          setEditing(false)
          setDetail(prev => prev ? {
            ...prev,
            item: { ...prev.item, title: updated.name, category: canonicalEntityCategoryLabel(updated.entityType) },
            entityGovernance: {
              ...(prev.entityGovernance ?? { aliases: [], asrWrongAliases: [], speechBoostPinned: false, lifecycleState, mentionCount, entityType: updated.entityType }),
              entityType: updated.entityType,
              gloss: updated.gloss,
              aliases: updated.aliases,
              asrWrongAliases: updated.asrWrongAliases,
              speechBoostPinned: updated.speechBoostPinned,
            },
          } : prev)
          onUpdated(mention.key, { name: updated.name, entityType: updated.entityType })
        }}
      /> : <>
        {(gloss || summary) && (
          <div style={{ padding: '8px 10px', borderRadius: 8, background: arkmeTheme.hover, fontSize: 13, lineHeight: 1.5, color: arkmeTheme.secondary }}>
            {gloss || summary}
          </div>
        )}
        {aliases.length > 0 && (
          <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>
            <span style={{ color: arkmeTheme.tertiary }}>{tr('别名')}：</span>{aliases.join('、')}
          </div>
        )}
        {asrWrongAliases.length > 0 && (
          <div style={{ fontSize: 12, color: arkmeTheme.secondary }}>
            <span style={{ color: arkmeTheme.tertiary }}>{tr('语音易错词')}：</span>{asrWrongAliases.join('、')}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.border}` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: arkmeTheme.text }}>
            <Waveform size={15} />
            <span>{tr('语音转写热词优先')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={speechBoostPinned}
            disabled={busy || !governanceReady}
            onClick={() => { void togglePin() }}
            data-arkme-entity-popover-pin="true"
            style={{
              padding: '3px 10px',
              borderRadius: 999,
              border: `1px solid ${speechBoostPinned ? arkmeTheme.accent : arkmeTheme.border}`,
              background: speechBoostPinned ? arkmeTheme.accent : 'transparent',
              color: speechBoostPinned ? '#fff' : arkmeTheme.secondary,
              opacity: !governanceReady ? 0.55 : 1,
              font: 'inherit',
              fontSize: 12,
              cursor: governanceReady && !busy ? 'pointer' : 'not-allowed',
            }}
          >{detailState === 'loading' ? tr('读取中…') : speechBoostPinned ? tr('已置顶') : tr('未置顶')}</button>
        </div>

        {error && <div role="alert" style={{ fontSize: 12, color: arkmeTheme.danger }}>{error}</div>}

        {confirmBlock ? <div style={{ padding: 10, borderRadius: 8, background: 'rgba(220,38,38,0.08)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12, color: arkmeTheme.text, lineHeight: 1.5 }}>
            {tr('确认「{v0}」不是实体？拉黑后将立即移除虚线并阻止后续再次识别，原始记录保持不变。', { v0: title })}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" disabled={busy} onClick={() => setConfirmBlock(false)} style={secondaryButtonStyle}>{tr('取消')}</button>
            <button type="button" disabled={busy} onClick={() => { void performBlock() }} style={dangerButtonStyle} data-arkme-entity-confirm-block="true">
              {busy ? tr('处理中…') : tr('确认拉黑')}
            </button>
          </div>
        </div> : <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button type="button" disabled={busy} onClick={openEntityArchive} style={{ ...primaryButtonStyle, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, width: '100%' }} data-arkme-entity-open-detail="true">
            <span>{tr('查看实体档案')}</span>
            <ArrowUpRight size={15} />
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" disabled={busy || !governanceReady} onClick={() => setEditing(true)} style={{ ...secondaryButtonStyle, flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5, opacity: !governanceReady ? 0.55 : 1, cursor: governanceReady && !busy ? 'pointer' : 'not-allowed' }} data-arkme-entity-edit="true">
              <SlidersHorizontal size={14} />
              <span>{tr('改类 / 编辑')}</span>
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirmBlock(true)} style={{ ...dangerGhostButtonStyle, flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5 }} data-arkme-entity-block="true">
              <Prohibit size={14} />
              <span>{tr('不是实体（拉黑）')}</span>
            </button>
          </div>
        </div>}
      </>}
    </div>
  </div>
}

const backdropStyle: CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 90, background: 'rgba(0,0,0,0.34)',
  display: 'grid', placeItems: 'center', padding: 16,
}
const cardStyle: CSSProperties = {
  width: 'min(400px, 100%)', maxHeight: '85vh', overflowY: 'auto',
  borderRadius: 12, padding: 16, background: arkmeTheme.menu,
  border: `1px solid ${arkmeTheme.border}`, boxShadow: '0 12px 36px rgba(0,0,0,0.2)',
  display: 'flex', flexDirection: 'column', gap: 12,
}
const pillStyle: CSSProperties = {
  padding: '1px 8px', borderRadius: 999, background: arkmeTheme.hover, color: arkmeTheme.secondary, fontSize: 11, fontWeight: 500,
}
const iconButtonStyle: CSSProperties = {
  border: 0, background: 'transparent', color: arkmeTheme.secondary, cursor: 'pointer', padding: 4, borderRadius: 6, lineHeight: 0,
}
const editorFormStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10 }
const fieldLabelStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: arkmeTheme.secondary }
const inputStyle: CSSProperties = {
  padding: '7px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.border}`,
  background: arkmeTheme.input, color: arkmeTheme.text, font: 'inherit', fontSize: 13,
}
const categoryButtonStyle: CSSProperties = {
  padding: '4px 10px', borderRadius: 8, border: '1px solid transparent', font: 'inherit', fontSize: 12, cursor: 'pointer',
}
const primaryButtonStyle: CSSProperties = {
  padding: '8px 14px', borderRadius: 8, border: 0, background: arkmeTheme.accent, color: '#fff', font: 'inherit', fontSize: 13, fontWeight: 500, cursor: 'pointer',
}
const secondaryButtonStyle: CSSProperties = {
  padding: '7px 12px', borderRadius: 8, border: `1px solid ${arkmeTheme.border}`, background: arkmeTheme.base, color: arkmeTheme.text, font: 'inherit', fontSize: 13, cursor: 'pointer',
}
const dangerButtonStyle: CSSProperties = {
  padding: '7px 12px', borderRadius: 8, border: 0, background: '#dc2626', color: '#fff', font: 'inherit', fontSize: 13, fontWeight: 500, cursor: 'pointer',
}
const dangerGhostButtonStyle: CSSProperties = {
  padding: '7px 12px', borderRadius: 8, border: '1px solid rgba(220,38,38,0.28)', background: 'rgba(220,38,38,0.06)', color: '#dc2626', font: 'inherit', fontSize: 13, cursor: 'pointer',
}
