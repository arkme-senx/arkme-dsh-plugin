// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：团队空间内一键将已有私有小程序发布到团队内部闭环)
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { CheckCircle } from '@phosphor-icons/react/dist/icons/CheckCircle'
import { PuzzlePiece } from '@phosphor-icons/react/dist/icons/PuzzlePiece'
import { X } from '@phosphor-icons/react/dist/icons/X'
import type { ArkmeExtensionCatalogItem, ArkmeExtensionCatalogPage, ArkmeMiniAppPublishTeamResult } from '../extensions/types.js'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'

export interface ArkmeTeamPublishMiniAppModalProps {
  accountKey: string
  teamRef: string
  teamName: string
  teamJotmoId?: string | undefined
  onPublished(): void
  onClose(): void
}

export function ArkmeTeamPublishMiniAppModal({
  accountKey,
  teamRef,
  teamName,
  teamJotmoId,
  onPublished,
  onClose,
}: ArkmeTeamPublishMiniAppModalProps) {
  useArkmeLocale()
  const [items, setItems] = useState<ArkmeExtensionCatalogItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [ageRating, setAgeRating] = useState<'4+' | '9+' | '12+'>('4+')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const selectedIdRef = useRef('')
  selectedIdRef.current = selectedId

  const loadCandidates = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    setLoadError('')
    try {
      const MAX_PAGES = 10
      const seen = new Set<string>()
      const candidates: ArkmeExtensionCatalogItem[] = []
      let cursor = ''
      for (let pageIdx = 0; pageIdx < MAX_PAGES; pageIdx += 1) {
        const page = await callArkme<ArkmeExtensionCatalogPage>(
          'extensions.my-list',
          cursor === '' ? undefined : { cursor, limit: 50 },
          signal,
        )
        if (signal?.aborted) return
        for (const item of Array.isArray(page?.items) ? page.items : []) {
          const extId = typeof item.extension_id === 'string' ? item.extension_id.trim() : ''
          if (extId === '' || seen.has(extId)) continue
          seen.add(extId)
          const effectiveVersion = (item.latest_stable_version || item.version || '').trim()
          if (
            item.artifact_kind === 'arkme-miniapp'
            && item.visibility === 'private'
            && item.status !== 'revoked'
            && item.status !== 'deleted'
            && item.status !== 'trashed'
            && effectiveVersion !== ''
          ) {
            candidates.push(item)
          }
        }
        const nextCursor = typeof page?.next_cursor === 'string' ? page.next_cursor.trim() : ''
        if (nextCursor === '' || nextCursor === cursor) break
        cursor = nextCursor
      }
      setItems(candidates)
      if (candidates.length === 0) {
        setSelectedId('')
      } else {
        const existing = candidates.find(c => c.extension_id === selectedIdRef.current)
        const target = existing ?? candidates[0]!
        setSelectedId(target.extension_id)
        setName(target.name)
        setDescription(target.description)
      }
    } catch (caught) {
      if (signal?.aborted) return
      setLoadError(caught instanceof Error ? caught.message : tr('加载我的私有小程序失败，请重试'))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void loadCandidates(controller.signal)
    return () => controller.abort()
  }, [accountKey, teamRef, loadCandidates])

  const selectedItem = items.find(it => it.extension_id === selectedId)

  const handleSelect = (item: ArkmeExtensionCatalogItem) => {
    const extId = item.extension_id.trim()
    if (!extId) return
    setSelectedId(extId)
    setName(item.name)
    setDescription(item.description)
    setSubmitError('')
  }

  const handleSubmit = async () => {
    const extensionId = selectedItem?.extension_id.trim()
    if (!selectedItem || !extensionId || submitting) return
    const cleanName = name.trim() || selectedItem.name
    setSubmitting(true)
    setSubmitError('')
    try {
      const res = await callArkme<ArkmeMiniAppPublishTeamResult>('miniapps.team.publish', {
        extensionId,
        teamRef,
        name: cleanName,
        description: description.trim(),
        ageRating,
      })
      if (!res?.published) {
        setSubmitError(tr('发布到团队内部尚未完成，请刷新确认状态后重试'))
        return
      }
      onPublished()
      onClose()
    } catch (caught) {
      setSubmitError(caught instanceof Error ? caught.message : tr('发布到团队内部失败，请稍后重试'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      style={styles.backdrop}
      data-team-publish-miniapp-modal="true"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !submitting) onClose()
      }}
    >
      <section style={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="arkme-team-publish-miniapp-title">
        <header style={styles.header}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <span style={styles.iconBox}><PuzzlePiece size={17} weight="bold" aria-hidden /></span>
            <div>
              <h3 id="arkme-team-publish-miniapp-title" style={styles.title}>
                {tr('发布私有小程序到「{v0}」内部', { v0: teamName })}
              </h3>
              <p style={styles.subtitle}>
                {teamJotmoId
                  ? tr('目标团队：@{v0} · 发布后仅本团队活跃成员可见与使用，不上架公开市集', { v0: teamJotmoId })
                  : tr('发布后仅本团队活跃成员可见与使用，不上架公开市集')}
              </p>
            </div>
          </div>
          <button type="button" aria-label={tr('关闭')} style={styles.closeBtn} disabled={submitting} onClick={onClose}>
            <X size={16} aria-hidden />
          </button>
        </header>

        <div style={styles.body}>
          {loading ? (
            <div style={styles.emptyBox}>{tr('正在加载你的私有小程序…')}</div>
          ) : loadError !== '' ? (
            <div style={styles.emptyBox}>
              <div style={{ color: arkmeTheme.danger, marginBottom: 8 }}>{loadError}</div>
              <button type="button" style={styles.secondaryBtn} onClick={() => { void loadCandidates() }}>{tr('重试')}</button>
            </div>
          ) : items.length === 0 ? (
            <div style={styles.emptyBox}>
              <strong style={{ display: 'block', marginBottom: 4, color: arkmeTheme.text }}>{tr('暂无可发布的私有小程序')}</strong>
              <span>{tr('请先用外部 AI Agent 或 Arko 开发并推送一个私有小程序，再回到此处一键发布到团队内部。')}</span>
            </div>
          ) : (
            <>
              <div style={styles.section}>
                <span style={styles.label}>{tr('选择要发布到团队内部的私有小程序')}</span>
                <div style={styles.list}>
                  {items.map(item => {
                    const extId = item.extension_id
                    const active = extId === selectedId
                    const effectiveVersion = item.latest_stable_version || item.version
                    return (
                      <button
                        key={extId}
                        type="button"
                        data-team-publish-candidate={extId}
                        style={{
                          ...styles.itemBtn,
                          ...(active ? { borderColor: arkmeTheme.accent, background: arkmeTheme.accentSoft } : {}),
                        }}
                        disabled={submitting}
                        onClick={() => handleSelect(item)}
                      >
                        <div style={{ minWidth: 0, textAlign: 'left' }}>
                          <div style={{ fontSize: 13, fontWeight: 650, color: arkmeTheme.text }}>{item.name}</div>
                          <div style={{ fontSize: 11.5, color: arkmeTheme.secondary }}>
                            {item.description || (effectiveVersion ? `v${effectiveVersion}` : extId)}
                          </div>
                        </div>
                        {active && <CheckCircle size={16} weight="fill" color={arkmeTheme.accent} aria-hidden />}
                      </button>
                    )
                  })}
                </div>
              </div>

              {selectedItem && (
                <>
                  <label style={styles.section}>
                    <span style={styles.label}>{tr('小程序名称')}</span>
                    <input
                      style={styles.input}
                      value={name}
                      maxLength={120}
                      disabled={submitting}
                      onChange={event => setName(event.target.value)}
                    />
                  </label>
                  <label style={styles.section}>
                    <span style={styles.label}>{tr('简介（选填）')}</span>
                    <textarea
                      style={styles.textarea}
                      value={description}
                      maxLength={2000}
                      disabled={submitting}
                      onChange={event => setDescription(event.target.value)}
                    />
                  </label>
                  <div style={styles.section}>
                    <span style={styles.label}>{tr('年龄分级')}</span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {(['4+', '9+', '12+'] as const).map(rating => (
                        <button
                          key={rating}
                          type="button"
                          disabled={submitting}
                          style={{
                            ...styles.ratingBtn,
                            ...(ageRating === rating ? { borderColor: arkmeTheme.accent, color: arkmeTheme.accent, background: arkmeTheme.accentSoft } : {}),
                          }}
                          onClick={() => setAgeRating(rating)}
                        >
                          {rating}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {submitError !== '' && <div role="alert" style={styles.error}>{submitError}</div>}
        </div>

        <footer style={styles.footer}>
          <button type="button" style={styles.secondaryBtn} disabled={submitting} onClick={onClose}>{tr('取消')}</button>
          <button
            type="button"
            data-arkme-feedback="primary"
            data-team-publish-confirm="true"
            style={styles.primaryBtn}
            disabled={submitting || !selectedItem || name.trim() === ''}
            onClick={() => { void handleSubmit() }}
          >
            {submitting ? tr('发布中…') : tr('确认发布到团队内部')}
          </button>
        </footer>
      </section>
    </div>
  )
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 92,
    display: 'grid',
    placeItems: 'center',
    background: 'rgba(15, 23, 42, .42)',
    padding: 20,
    boxSizing: 'border-box',
  },
  dialog: {
    width: 'min(520px, 100%)',
    maxHeight: 'calc(100vh - 48px)',
    display: 'flex',
    flexDirection: 'column',
    borderRadius: 15,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    boxShadow: '0 22px 58px rgba(15, 23, 42, .24)',
    overflow: 'hidden',
  },
  header: {
    padding: '15px 18px 13px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  iconBox: {
    width: 32,
    height: 32,
    borderRadius: 9,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
  },
  title: { margin: 0, fontSize: 15.5, fontWeight: 700 },
  subtitle: { margin: '3px 0 0', fontSize: 12, color: arkmeTheme.secondary },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 7,
    border: 0,
    background: 'transparent',
    color: arkmeTheme.secondary,
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
  },
  body: {
    padding: '14px 18px',
    overflowY: 'auto',
    display: 'grid',
    gap: 12,
  },
  emptyBox: {
    padding: '22px 16px',
    borderRadius: 11,
    border: `1px dashed ${arkmeTheme.borderSoft}`,
    textAlign: 'center',
    color: arkmeTheme.secondary,
    fontSize: 12.5,
    lineHeight: '19px',
  },
  section: { display: 'grid', gap: 6 },
  label: { fontSize: 12, fontWeight: 600, color: arkmeTheme.secondary },
  list: { display: 'grid', gap: 7, maxHeight: 170, overflowY: 'auto' },
  itemBtn: {
    width: '100%',
    padding: '9px 11px',
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: arkmeTheme.layer1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    cursor: 'pointer',
    font: 'inherit',
  },
  input: {
    width: '100%',
    height: 35,
    padding: '0 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    font: 'inherit',
    boxSizing: 'border-box',
  },
  textarea: {
    width: '100%',
    minHeight: 58,
    padding: '8px 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    font: 'inherit',
    resize: 'vertical',
    boxSizing: 'border-box',
  },
  ratingBtn: {
    flex: 1,
    height: 32,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 650,
    cursor: 'pointer',
  },
  error: { color: arkmeTheme.danger, fontSize: 12, lineHeight: '17px' },
  footer: {
    padding: '12px 18px 15px',
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 8,
  },
  secondaryBtn: {
    height: 34,
    padding: '0 14px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    cursor: 'pointer',
  },
  primaryBtn: {
    height: 34,
    padding: '0 16px',
    borderRadius: 8,
    border: 0,
    background: arkmeTheme.accent,
    color: '#FFFFFF',
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 650,
    cursor: 'pointer',
  },
}
