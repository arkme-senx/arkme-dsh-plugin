import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { ArkmeSourceItem, ArkmeTeam } from '../types.js'
import type { InternalGroupConvertCandidatesResult, InternalGroupConvertResult } from '../team-group-contract.js'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { TeamFeatureDialog } from './redesign/contacts/TeamFeatureDialog.js'

type Target =
  | { mode: 'create'; teamJotmoId: string }
  | { mode: 'link'; source: ArkmeSourceItem }
  | { mode: 'unbind'; source: ArkmeSourceItem; internalTeamName?: string }

type Props = {
  accountKey: string
  target: Target
  onClose(): void
  onCompleted?(source?: ArkmeSourceItem): void
}

const errorText = (error: unknown) => error instanceof Error ? error.message : tr('操作失败，请重试')

function ineligibilityCopy(reason?: string): string {
  switch (reason) {
    case 'has_external_team_participants':
      return tr('当前群聊存在外部参与团队，请先移出全部参与团队后再转为团队内部群。')
    case 'team_owned_group_not_convertible':
      return tr('团队对外群暂不支持直接转为团队内部群。')
    case 'group_too_large_for_convert_check':
      return tr('当前群成员数量超出一次性核验上限，暂不支持转换。')
    default:
      return tr('当前群聊存在非同一团队的成员，仅当 100% 活跃成员属于同一团队时才可转为团队内部群。')
  }
}

export function TeamInternalGroupDialog(props: Props) {
  const key = JSON.stringify([
    props.accountKey,
    props.target.mode,
    props.target.mode === 'create' ? props.target.teamJotmoId : props.target.source.sourceRef,
  ])
  return <ScopedDialog key={key} {...props} />
}

function ScopedDialog({ accountKey, target, onClose, onCompleted }: Props) {
  useArkmeLocale()
  const [teams, setTeams] = useState<ArkmeTeam[]>()
  const [candidatesResult, setCandidatesResult] = useState<InternalGroupConvertCandidatesResult>()
  const [selectedTeamId, setSelectedTeamId] = useState('')
  const [name, setName] = useState('')
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const inFlight = useRef<AbortController>()
  const requestUid = useRef(crypto.randomUUID())

  useEffect(() => () => inFlight.current?.abort(), [])
  useEffect(() => { if (busy) bodyRef.current?.focus({ preventScroll: true }) }, [busy])

  const requestedTeam = target.mode === 'create' ? target.teamJotmoId : undefined

  // Load team list for create mode, or eligible candidates for link mode.
  useEffect(() => {
    if (target.mode === 'unbind') return
    const controller = new AbortController()
    setLoadError('')
    if (target.mode === 'create') {
      void callArkme<ArkmeTeam[]>('team.app.teams', { expectedAccountKey: accountKey }, controller.signal).then(result => {
        if (controller.signal.aborted) return
        if (!Array.isArray(result)) throw new Error(tr('团队状态返回异常，请重试'))
        const nonPersonal = result.filter(t => !t.jotmoId.toLowerCase().startsWith('agyp_'))
        const selected = requestedTeam ? nonPersonal.find(team => team.jotmoId === requestedTeam) : nonPersonal[0]
        if (requestedTeam && !selected) throw new Error(tr('当前团队已不可访问'))
        setTeams(nonPersonal)
        if (selected) {
          setSelectedTeamId(selected.teamRef)
          setName(current => current || tr('{v0}内部群', { v0: selected.name }))
        }
      }).catch(caught => { if (!controller.signal.aborted) setLoadError(errorText(caught)) })
    } else if (target.mode === 'link') {
      void callArkme<InternalGroupConvertCandidatesResult>('group.internal.candidates', {
        sourceRef: target.source.sourceRef,
        accountScope: accountKey,
      }, controller.signal).then(result => {
        if (controller.signal.aborted) return
        setCandidatesResult(result)
        if (result.eligible && result.candidates.length > 0) {
          setSelectedTeamId(result.candidates[0]!.teamId)
        }
      }).catch(caught => { if (!controller.signal.aborted) setLoadError(errorText(caught)) })
    }
    return () => controller.abort()
  }, [accountKey, target.mode, requestedTeam, revision, target.mode === 'link' ? target.source.sourceRef : ''])

  const selectedCreateTeam = target.mode === 'create'
    ? teams?.find(value => value.teamRef === selectedTeamId)
    : undefined

  const canSubmit = (() => {
    if (busy || !!loadError) return false
    if (target.mode === 'create') return !!selectedCreateTeam && name.trim().length > 0
    if (target.mode === 'link') return candidatesResult?.eligible === true && selectedTeamId !== ''
    return true
  })()

  const submit = async () => {
    if (!canSubmit || inFlight.current) return
    const controller = new AbortController()
    inFlight.current = controller
    setBusy(true)
    setError('')
    try {
      if (target.mode === 'create' && selectedCreateTeam) {
        const created = await callArkme<ArkmeSourceItem>('group.create', {
          title: name.trim(),
          clientMutationId: requestUid.current,
          isPublic: false,
          internalTeamRef: selectedCreateTeam.teamRef,
          accountScope: accountKey,
        }, controller.signal)
        if (controller.signal.aborted) return
        onCompleted?.(created)
        onClose()
      } else if (target.mode === 'link') {
        await callArkme<InternalGroupConvertResult>('group.internal.bind', {
          sourceRef: target.source.sourceRef,
          teamId: selectedTeamId,
          accountScope: accountKey,
        }, controller.signal)
        if (controller.signal.aborted) return
        onCompleted?.()
        onClose()
      } else if (target.mode === 'unbind') {
        await callArkme<InternalGroupConvertResult>('group.internal.unbind', {
          sourceRef: target.source.sourceRef,
          accountScope: accountKey,
        }, controller.signal)
        if (controller.signal.aborted) return
        onCompleted?.()
        onClose()
      }
    } catch (caught) {
      if (!controller.signal.aborted) {
        const msg = errorText(caught)
        setError(msg.includes('internal_group_convert_disabled')
          ? tr('当前团队已关闭「允许内部群转为普通群」，请联系团队创建者调整团队设置。')
          : msg)
      }
    } finally {
      if (inFlight.current === controller) inFlight.current = undefined
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const dialogTitle = target.mode === 'create'
    ? tr('创建团队内部群')
    : target.mode === 'unbind'
      ? tr('转为普通群')
      : tr('转为团队内部群')

  const confirmText = busy
    ? tr('处理中…')
    : target.mode === 'create'
      ? tr('创建内部群')
      : target.mode === 'unbind'
        ? tr('确认转为普通群')
        : tr('确认转为团队内部群')

  return <TeamFeatureDialog
    title={dialogTitle}
    teamName={target.mode === 'create' ? selectedCreateTeam?.name ?? tr('团队') : target.source.displayName}
    onClose={onClose}
    footer={<button type="button" disabled={!canSubmit} style={{ opacity: !canSubmit ? .5 : 1, cursor: !canSubmit ? 'default' : 'pointer' }} onClick={() => { void submit() }}>
      {confirmText}
    </button>}
  >
    <div ref={bodyRef} tabIndex={-1} style={styles.body}>
      {target.mode === 'create' && <>
        <p style={styles.copy}>{tr('仅该团队成员可加入；成员离开团队后将自动退出本群，且群主仍由你本人担任。')}</p>
        <p style={styles.copy}>{tr('群内按本人真实身份发言，不展示发言身份切换，也不公开对外展示。')}</p>
        {!teams && !loadError && <p role="status">{tr('正在加载我的团队…')}</p>}
        {loadError && <p role="alert">{loadError} <button type="button" onClick={() => setRevision(v => v + 1)}>{tr('重试')}</button></p>}
        {selectedCreateTeam && <label style={styles.label}>{tr('群名称')}
          <input style={styles.input} value={name} maxLength={80} disabled={busy} onChange={event => { setName(event.target.value); setError('') }} />
        </label>}
      </>}

      {target.mode === 'link' && <>
        <p style={styles.copy}>{tr('仅当群内 100% 活跃成员属于同一团队时，才可转为该团队的内部群。')}</p>
        {!candidatesResult && !loadError && <p role="status">{tr('正在校验群成员所属团队…')}</p>}
        {loadError && <p role="alert">{loadError} <button type="button" onClick={() => setRevision(v => v + 1)}>{tr('重试')}</button></p>}
        {candidatesResult && !candidatesResult.eligible && <p role="status" style={styles.copy}>{ineligibilityCopy(candidatesResult.reason)}</p>}
        {candidatesResult && candidatesResult.eligible && <>
          <label style={styles.label}>{tr('选择绑定团队')}
            <select style={styles.input} value={selectedTeamId} disabled={busy} onChange={event => { setSelectedTeamId(event.target.value); setError('') }}>
              {candidatesResult.candidates.map(c => <option key={c.teamId} value={c.teamId}>
                {c.name}{c.jotmoId ? ` (@${c.jotmoId})` : ''} · {tr('全员 {v0} 人均在该团队', { v0: String(c.groupMemberCount) })}
              </option>)}
            </select>
          </label>
          <p style={styles.copy}>{tr('转为内部群后：公开群配置将自动关闭；成员离开团队后自动退出，仅保留其离队前本人的历史发言。')}</p>
        </>}
      </>}

      {target.mode === 'unbind' && <>
        <p style={styles.copy}>{tr('将本群从「{v0}」团队内部群转为普通群。', { v0: target.internalTeamName || tr('当前团队') })}</p>
        <p style={styles.copy}>{tr('转为普通群后，不再受成员离队自动退群约束；此前因离开团队已退出本群的历史成员不会被自动恢复。')}</p>
      </>}

      {error && <p role="alert" style={{ color: arkmeTheme.danger, margin: 0 }}>{error}</p>}
    </div>
  </TeamFeatureDialog>
}

const styles: Record<string, CSSProperties> = {
  body: { display: 'grid', gap: 14, padding: 20, fontSize: 13, outline: 'none' },
  copy: { margin: 0, color: arkmeTheme.secondary, lineHeight: 1.7 },
  label: { display: 'grid', gap: 8 },
  input: { width: '100%', minWidth: 0, boxSizing: 'border-box', padding: '9px 12px', border: `1px solid ${arkmeTheme.borderSoft}`, borderRadius: 8, background: arkmeTheme.base, color: arkmeTheme.text, font: 'inherit' },
}
