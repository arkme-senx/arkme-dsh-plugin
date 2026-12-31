// PARITY_SPEC: docs/feature-parity/contact-remark-unified.md (跨端对齐必读：统一联系人备注、40字素簇、留空清除与历史超长保留)
import {
  CONTACT_REMARK_LEGACY_MAX_CHARS,
  CONTACT_REMARK_MAX_GRAPHEMES,
  countContactRemarkGraphemes,
  normalizeContactRemarkInput,
} from '../../../contact-remark.js'
import { ArkmeCloseButton } from '../../ArkmeCloseButton.js'
import { tr, useArkmeLocale } from '../../locale.js'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ArkmeDirectoryContactProfile } from '../../../types.js'

export type ContactRemarkSaver = (contactRef: string, remark: string, signal: AbortSignal) => Promise<ArkmeDirectoryContactProfile>

export function ContactRemarkDialog({
  profile,
  saveRemark,
  onClose,
  onSaved,
  title,
  maxGraphemes = CONTACT_REMARK_MAX_GRAPHEMES,
}: {
  profile: ArkmeDirectoryContactProfile
  saveRemark: ContactRemarkSaver
  onClose(): void
  onSaved(profile: ArkmeDirectoryContactProfile): void
  title?: string
  maxGraphemes?: number
}) {
  useArkmeLocale()
  const id = useId()
  const [draft, setDraft] = useState(profile.remark)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const inputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLFormElement>(null)
  const pendingRef = useRef<AbortController>()
  const activeRef = useRef(true)

  useEffect(() => {
    activeRef.current = true
    const previous = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    inputRef.current?.focus({ preventScroll: true })
    inputRef.current?.select()
    return () => {
      activeRef.current = false
      pendingRef.current?.abort()
      if (previous?.isConnected === true) previous.focus({ preventScroll: true })
    }
  }, [])

  const trimmedDraft = draft.trim()
  const currentCount = maxGraphemes === CONTACT_REMARK_LEGACY_MAX_CHARS
    ? Array.from(trimmedDraft).length
    : countContactRemarkGraphemes(trimmedDraft)
  const overLimit = currentCount > maxGraphemes
  const dialogTitle = title ?? tr(profile.remark.trim() === '' ? '设置备注' : '修改备注')

  const submitValue = async (rawValue: string) => {
    if (pendingRef.current !== undefined) return
    const normalized = normalizeContactRemarkInput(rawValue, { allowClear: true, maxGraphemes })
    if (!normalized.ok) {
      setError(normalized.message)
      return
    }
    const controller = new AbortController()
    pendingRef.current = controller
    inputRef.current?.focus({ preventScroll: true })
    setBusy(true)
    setError(undefined)
    try {
      const updated = await saveRemark(profile.contactRef, normalized.remark, controller.signal)
      if (!activeRef.current || controller.signal.aborted) return
      if (updated.contactRef !== profile.contactRef) throw new Error('备注保存响应不匹配，请重试')
      onSaved(updated)
    } catch (reason) {
      if (activeRef.current && !controller.signal.aborted) setError(reason instanceof Error ? reason.message : '备注保存失败，请重试')
    } finally {
      if (pendingRef.current === controller) pendingRef.current = undefined
      if (activeRef.current) setBusy(false)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation()
      if (!busy) onClose()
    }
    if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault()
    if (event.key !== 'Tab' || typeof document === 'undefined') return
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')
    const first = focusable?.[0]
    const last = focusable?.[focusable.length - 1]
    if (first === undefined) { event.preventDefault(); return }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }

  const originalNickname = profile.nickname.trim()
  const dialog = <div className="arkme-contact-remark-backdrop" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) onClose()
  }}>
    <form ref={dialogRef} className="arkme-contact-remark-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-busy={busy}
      onKeyDown={onKeyDown} onSubmit={event => { event.preventDefault(); void submitValue(draft) }}>
      <header className="arkme-contact-remark-header">
        <h2 id={`${id}-title`}>{dialogTitle}</h2>
        <ArkmeCloseButton data-arkme-feedback="neutral" type="button" className="arkme-contact-remark-close" aria-label={tr('关闭修改备注')} disabled={busy} onClick={onClose} />
      </header>
      <label className="arkme-contact-remark-label" htmlFor={`${id}-input`}>
        {tr('备注名')} · {tr('仅自己可见')}
        {originalNickname !== '' ? ` · ${tr('原昵称：')}${originalNickname}` : ''}
      </label>
      <input
        ref={inputRef}
        className="arkme-contact-remark-input"
        id={`${id}-input`}
        value={draft}
        placeholder={tr('输入备注名')}
        readOnly={busy}
        autoComplete="off"
        aria-invalid={error !== undefined || overLimit}
        aria-describedby={`${id}-hint${error === undefined ? '' : ` ${id}-error`}`}
        onChange={event => { setDraft(event.target.value); setError(undefined) }}
      />
      <p id={`${id}-hint`} style={{ margin: '6px 0 0', fontSize: 12, color: overLimit ? 'var(--dsw-alias-state-danger-primary, #d92d20)' : 'var(--dsw-alias-label-tertiary, #667085)' }}>
        {tr('仅自己可见，留空保存可清除备注')} · {currentCount}/{maxGraphemes}
      </p>
      {error !== undefined && <p className="arkme-contact-remark-error" id={`${id}-error`} role="alert">{error}</p>}
      <footer className="arkme-contact-remark-footer">
        {profile.remark.trim() !== '' && <button
          data-arkme-feedback="neutral"
          type="button"
          className="arkme-contact-remark-cancel"
          disabled={busy}
          onClick={() => { setDraft(''); void submitValue('') }}
        >{tr('清除备注')}</button>}
        <button data-arkme-feedback="neutral" type="button" className="arkme-contact-remark-cancel" disabled={busy} onClick={onClose}>{tr('取消')}</button>
        <button data-arkme-feedback="primary" type="submit" className="arkme-contact-remark-confirm" disabled={busy}>{busy ? tr('保存中…') : tr('确认')}</button>
      </footer>
    </form>
  </div>
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body)
}
