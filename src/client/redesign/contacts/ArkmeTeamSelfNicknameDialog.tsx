import { useEffect, useRef, useState } from 'react'
import {
  TEAM_MEMBER_NICKNAME_MAX_RUNES,
  countTeamNicknameRunes,
  isBlankTeamNicknameInput,
  sanitizeTeamMemberNickname,
  type TeamMemberNicknameUpdate,
  type TeamMemberNicknameUpdateResult,
} from '../../../team-app-contract.js'
import type { ArkmeTeamMember } from '../../../types.js'
import { callArkme } from '../../api.js'
import { ArkmeConfirmDialog } from '../../ArkmeConfirmDialog.js'
import { arkmeTheme } from '../../arkme-theme.js'
import { useArkmeLocale } from '../../locale.js'
import { teamText as tr } from '../../team-messaging-i18n.js'

export { countTeamNicknameRunes, sanitizeTeamMemberNickname }

export interface TeamMemberDisplayResolution {
  title: string
  hasTeamNickname: boolean
  arkmeNicknameForSubtitle?: string
}

export function resolveTeamMemberDisplay(
  member: Pick<ArkmeTeamMember, 'displayName' | 'teamNickname' | 'arkmeNickname'>,
): TeamMemberDisplayResolution {
  const teamNick = typeof member.teamNickname === 'string' ? sanitizeTeamMemberNickname(member.teamNickname) : ''
  const arkmeNick = typeof member.arkmeNickname === 'string' ? member.arkmeNickname.trim() : ''
  const hasTeamNickname = teamNick !== ''
  const title = hasTeamNickname ? teamNick : member.displayName
  const arkmeNicknameForSubtitle = hasTeamNickname && arkmeNick !== '' && arkmeNick !== teamNick ? arkmeNick : undefined
  return {
    title,
    hasTeamNickname,
    ...(arkmeNicknameForSubtitle === undefined ? {} : { arkmeNicknameForSubtitle }),
  }
}

export function formatTeamMemberSubtitle(
  member: Pick<ArkmeTeamMember, 'displayName' | 'teamNickname' | 'arkmeNickname'>,
  identityText: string,
): string {
  const display = resolveTeamMemberDisplay(member)
  if (display.arkmeNicknameForSubtitle !== undefined) {
    return `${tr('即我昵称：')}${display.arkmeNicknameForSubtitle} · ${identityText}`
  }
  return identityText
}

export interface TeamSelfNicknameBarState {
  kind: 'loading' | 'set' | 'unset' | 'unknown'
  text: string
  teamNickname: string | undefined
  arkmeNickname?: string
}

export function normalizeTeamGlobalNickname(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed !== '' && trimmed !== '用户' && trimmed !== '团队成员' ? trimmed : undefined
}

export function resolveTeamSelfNicknameBarState(input: {
  loading: boolean
  selfMember?: Pick<ArkmeTeamMember, 'teamNickname' | 'arkmeNickname' | 'displayName'>
  savedSelf?: TeamMemberNicknameUpdate
}): TeamSelfNicknameBarState {
  if (input.savedSelf !== undefined) {
    const trimmed = sanitizeTeamMemberNickname(input.savedSelf.teamNickname)
    const arkme = normalizeTeamGlobalNickname(input.savedSelf.arkmeNickname) ?? normalizeTeamGlobalNickname(input.selfMember?.arkmeNickname)
    return {
      kind: trimmed !== '' ? 'set' : 'unset',
      text: trimmed !== '' ? trimmed : '未设置（默认显示即我昵称）',
      teamNickname: trimmed,
      ...(arkme === undefined ? {} : { arkmeNickname: arkme }),
    }
  }
  if (input.loading) {
    return { kind: 'loading', text: '加载中…', teamNickname: undefined }
  }
  if (input.selfMember === undefined || input.selfMember.teamNickname === undefined) {
    const arkme = normalizeTeamGlobalNickname(input.selfMember?.arkmeNickname)
    return {
      kind: 'unknown',
      text: '点击设置我在本团队的名称',
      teamNickname: undefined,
      ...(arkme === undefined ? {} : { arkmeNickname: arkme }),
    }
  }
  const trimmed = sanitizeTeamMemberNickname(input.selfMember.teamNickname)
  if (trimmed === '') {
    const arkme = normalizeTeamGlobalNickname(input.selfMember.arkmeNickname)
    return {
      kind: 'unset',
      text: '未设置（默认显示即我昵称）',
      teamNickname: '',
      ...(arkme === undefined ? {} : { arkmeNickname: arkme }),
    }
  }
  const arkme = normalizeTeamGlobalNickname(input.selfMember.arkmeNickname)
  return {
    kind: 'set',
    text: trimmed,
    teamNickname: trimmed,
    ...(arkme === undefined ? {} : { arkmeNickname: arkme }),
  }
}

export function canSaveTeamSelfNickname(draft: string, confirmedTeamNickname: string | undefined, busy: boolean): boolean {
  if (busy) return false
  const sanitized = sanitizeTeamMemberNickname(draft)
  if (sanitized === '') return false
  if (Array.from(sanitized).length > TEAM_MEMBER_NICKNAME_MAX_RUNES) return false
  if (confirmedTeamNickname === undefined) return true
  return sanitized !== sanitizeTeamMemberNickname(confirmedTeamNickname)
}

export function canResetTeamSelfNickname(confirmedTeamNickname: string | undefined, busy: boolean): boolean {
  if (busy) return false
  return confirmedTeamNickname === undefined || sanitizeTeamMemberNickname(confirmedTeamNickname) !== ''
}

export function ArkmeTeamSelfNicknameDialog(props: {
  accountKey: string
  teamRef: string
  teamName: string
  currentTeamNickname: string | undefined
  globalNickname?: string | undefined
  onClose: () => void
  onSaved: (result: TeamMemberNicknameUpdateResult) => void
}) {
  useArkmeLocale()
  const confirmedNickname = props.currentTeamNickname === undefined
    ? undefined
    : sanitizeTeamMemberNickname(props.currentTeamNickname)
  const [editedDraft, setEditedDraft] = useState<string>()
  const draft = editedDraft ?? confirmedNickname ?? ''
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pendingRef = useRef(false)
  const controllerRef = useRef<AbortController>()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    controllerRef.current = controller
    inputRef.current?.focus({ preventScroll: true })
    return () => {
      controller.abort()
      pendingRef.current = false
    }
  }, [props.accountKey, props.teamRef])

  const sanitized = sanitizeTeamMemberNickname(draft)
  const invalidControlOnly = !isBlankTeamNicknameInput(draft) && sanitized === ''
  const runeCount = Array.from(sanitized).length
  const overLimit = runeCount > TEAM_MEMBER_NICKNAME_MAX_RUNES
  const hasValidationError = overLimit || invalidControlOnly
  const saveEnabled = canSaveTeamSelfNickname(draft, confirmedNickname, busy)
  const resetEnabled = canResetTeamSelfNickname(confirmedNickname, busy)

  const submit = async (nextNickname: string) => {
    if (pendingRef.current) return
    const controller = controllerRef.current
    if (!controller || controller.signal.aborted) return
    pendingRef.current = true
    setBusy(true)
    setError('')
    try {
      const result = await callArkme<TeamMemberNicknameUpdateResult>(
        'team.app.member.self-nickname.set',
        {
          expectedAccountKey: props.accountKey,
          teamRef: props.teamRef,
          nickname: nextNickname,
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      props.onSaved(result)
      props.onClose()
    } catch (caught) {
      if (!controller.signal.aborted) {
        setError(caught instanceof Error && caught.message.trim() !== '' ? caught.message : tr('保存失败，请稍后重试'))
      }
    } finally {
      pendingRef.current = false
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const handleSave = () => {
    if (!saveEnabled) return
    void submit(sanitized)
  }

  const handleReset = () => {
    if (!resetEnabled) return
    void submit('')
  }

  return (
    <ArkmeConfirmDialog
      titleId="arkme-team-self-nickname-title"
      title={tr('我在本团队的名称')}
      description={
        <span style={{ display: 'grid', gap: 3 }}>
          <span>{tr('当前团队：')}<strong style={{ color: arkmeTheme.text, fontWeight: 600 }}>{props.teamName}</strong></span>
          {props.globalNickname ? <span>{tr('即我全局昵称：')}<span style={{ color: arkmeTheme.text }}>{props.globalNickname}</span></span> : null}
        </span>
      }
      confirmLabel={tr('保存')}
      busyLabel={tr('保存中…')}
      busy={busy}
      confirmDisabled={!saveEnabled}
      error={error}
      footerLeading={
        <button
          data-arkme-feedback="neutral"
          data-team-self-nickname-reset="true"
          type="button"
          disabled={!resetEnabled}
          onClick={handleReset}
          style={{
            border: 0,
            background: 'transparent',
            padding: '4px 0',
            color: arkmeTheme.danger,
            font: 'inherit',
            fontSize: 12,
            cursor: resetEnabled ? 'pointer' : 'not-allowed',
            opacity: resetEnabled ? 1 : 0.45,
          }}
        >
          {tr('恢复使用即我昵称')}
        </button>
      }
      onClose={props.onClose}
      onConfirm={handleSave}
    >
      <div style={{ marginTop: 14, display: 'grid', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
          <label htmlFor="arkme-team-self-nickname-input" style={{ fontWeight: 500, color: arkmeTheme.text }}>
            {tr('团队名称')}
          </label>
          <span
            id="arkme-team-self-nickname-count"
            data-team-self-nickname-count="true"
            style={{
              fontVariantNumeric: 'tabular-nums',
              color: overLimit ? arkmeTheme.danger : arkmeTheme.secondary,
              fontWeight: overLimit ? 600 : 400,
            }}
          >
            {runeCount}/{TEAM_MEMBER_NICKNAME_MAX_RUNES}
          </span>
        </div>
        <input
          ref={inputRef}
          id="arkme-team-self-nickname-input"
          type="text"
          value={draft}
          disabled={busy}
          placeholder={tr('输入在本团队展示的名称')}
          aria-label={tr('我在本团队的名称')}
          aria-describedby="arkme-team-self-nickname-count arkme-team-self-nickname-hint"
          aria-invalid={hasValidationError}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: '9px 12px',
            borderRadius: 8,
            border: `1px solid ${hasValidationError ? arkmeTheme.danger : arkmeTheme.border}`,
            background: arkmeTheme.layer1,
            color: arkmeTheme.text,
            font: 'inherit',
            fontSize: 13,
          }}
          onChange={event => {
            setEditedDraft(event.target.value)
            setError('')
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              handleSave()
            }
          }}
        />
        <p
          id="arkme-team-self-nickname-hint"
          style={{ margin: 0, fontSize: 12, lineHeight: '17px', color: invalidControlOnly ? arkmeTheme.danger : arkmeTheme.secondary }}
        >
          {overLimit
            ? tr('名称不能超过 {v0} 个字符', { v0: TEAM_MEMBER_NICKNAME_MAX_RUNES })
            : invalidControlOnly
              ? tr('名称仅包含不可见控制字符，请重新输入')
              : tr('仅在当前团队内展示，不影响即我账号全局昵称。')}
        </p>
      </div>
    </ArkmeConfirmDialog>
  )
}
