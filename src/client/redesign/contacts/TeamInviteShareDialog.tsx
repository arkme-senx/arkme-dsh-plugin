// PARITY_SPEC: docs/feature-parity/team-invite-and-face-enroll.md (跨端对齐必读：通用团队外链邀请与成员自助门禁人脸)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import qrcode from 'qrcode-generator'
import { callArkme } from '../../api.js'
import { tr, useArkmeLocale } from '../../locale.js'
import type { TeamExternalInviteResponse, TeamExternalInviteView } from '../../../team-app-contract.js'
import { TeamFeatureDialog } from './TeamFeatureDialog.js'

const MAX_USES_PRESETS = [50, 100, 200, 1000] as const

function qrDataUrl(text: string): string {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  return qr.createDataURL(5, 8)
}

function formatExpiry(ms: number): string {
  if (!ms || ms <= 0) return ''
  try {
    return new Date(ms).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
  } catch {
    return ''
  }
}

function computeRotateExpiresDays(selectedDays: number, currentExpiresAt: number): number {
  if (selectedDays >= 1 && selectedDays <= 30) return selectedDays
  if (currentExpiresAt > Date.now()) {
    const remainingDays = Math.ceil((currentExpiresAt - Date.now()) / 86_400_000)
    return Math.max(1, Math.min(30, remainingDays))
  }
  return 7
}

function statusBadgeText(status: string): { label: string; color: string } {
  switch (status) {
    case 'active': return { label: tr('生效中'), color: '#15803d' }
    case 'disabled': return { label: tr('已暂停'), color: '#b45309' }
    case 'expired': return { label: tr('已过期'), color: '#b91c1c' }
    case 'exhausted': return { label: tr('人数已满'), color: '#b45309' }
    default: return { label: status, color: '#475569' }
  }
}

export function TeamInviteShareDialog({
  accountKey,
  teamRef,
  teamName,
  onClose,
}: {
  accountKey?: string
  teamRef: string
  teamName: string
  onClose(): void
}) {
  useArkmeLocale()
  const [invite, setInvite] = useState<TeamExternalInviteView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [confirmRotate, setConfirmRotate] = useState(false)
  // 0 means "keep current expiry unchanged" when updating an existing invite.
  const [expiresDays, setExpiresDays] = useState(0)
  const [maxUses, setMaxUses] = useState(100)
  const mountedRef = useRef(true)
  const abortRef = useRef<AbortController | null>(null)
  const scopeKeyRef = useRef(`${accountKey ?? 'default'}|${teamRef}`)

  useEffect(() => {
    mountedRef.current = true
    const nextScope = `${accountKey ?? 'default'}|${teamRef}`
    if (scopeKeyRef.current !== nextScope) {
      scopeKeyRef.current = nextScope
      setInvite(null)
      setLoading(true)
      setLoadFailed(false)
      setConfirmRotate(false)
      setError(undefined)
      setNotice(undefined)
    }
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [accountKey, teamRef])

  const loadInvite = useCallback(async () => {
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setLoading(true)
    setLoadFailed(false)
    setError(undefined)
    try {
      const res = await callArkme<TeamExternalInviteResponse>('team.app.invite.get', {
        expectedAccountKey: accountKey,
        teamRef,
      }, ctrl.signal)
      if (!mountedRef.current || ctrl.signal.aborted) return
      if (res.invite) {
        setInvite(res.invite)
        setExpiresDays(0)
        if (res.invite.maxUses > 0) setMaxUses(res.invite.maxUses)
      } else {
        setInvite(null)
        setExpiresDays(30)
        setMaxUses(200)
      }
    } catch (err) {
      if (!mountedRef.current || ctrl.signal.aborted) return
      setLoadFailed(true)
      setError(err instanceof Error ? err.message : tr('加载团队邀请链接失败'))
    } finally {
      if (mountedRef.current && abortRef.current === ctrl) {
        setLoading(false)
      }
    }
  }, [accountKey, teamRef])

  useEffect(() => {
    void loadInvite()
  }, [loadInvite])

  const rotateExpiresDays = computeRotateExpiresDays(expiresDays, invite?.expiresAt ?? 0)

  const manage = async (action: 'create' | 'rotate' | 'enable' | 'disable' | 'update') => {
    if (busy) return
    const payload: Record<string, unknown> = {
      expectedAccountKey: accountKey,
      teamRef,
      action,
    }
    if (action === 'create') {
      payload.expiresDays = expiresDays > 0 ? expiresDays : 30
      payload.maxUses = maxUses
    } else if (action === 'rotate') {
      payload.expiresDays = rotateExpiresDays
      payload.maxUses = maxUses
    } else if (action === 'update') {
      const currentMaxUses = invite?.maxUses ?? 0
      if (expiresDays > 0) payload.expiresDays = expiresDays
      if (maxUses !== currentMaxUses) payload.maxUses = maxUses
      if (payload.expiresDays === undefined && payload.maxUses === undefined) {
        setNotice(tr('有效期与人数上限均未发生变化。'))
        return
      }
    }

    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    setConfirmRotate(false)
    try {
      const res = await callArkme<TeamExternalInviteResponse>('team.app.invite.manage', payload)
      if (!mountedRef.current) return
      setLoadFailed(false)
      setInvite(res.invite)
      setExpiresDays(0)
      if (res.invite && res.invite.maxUses > 0) setMaxUses(res.invite.maxUses)
      if (action === 'rotate') setNotice(tr('已重置邀请链接，旧链接与旧二维码立即失效。'))
      else if (action === 'disable') setNotice(tr('已暂停该邀请链接。'))
      else if (action === 'enable') setNotice(tr('已重新启用邀请链接。'))
      else if (action === 'update') setNotice(tr('已保存邀请链接配置。'))
      else setNotice(tr('已生成团队邀请链接。'))
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : tr('操作失败，请稍后重试'))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const copyShareUrl = async () => {
    if (!invite?.shareUrl) return
    try {
      await navigator.clipboard.writeText(invite.shareUrl)
      setNotice(tr('已复制团队邀请链接，可直接发到微信、钉钉或邮件。'))
    } catch {
      setError(tr('复制失败，请手动选中下方链接复制'))
    }
  }

  const maxUsesOptions = useMemo(() => {
    const set = new Set<number>(MAX_USES_PRESETS)
    if (invite && invite.maxUses > 0) set.add(invite.maxUses)
    if (maxUses > 0) set.add(maxUses)
    return Array.from(set).sort((a, b) => a - b)
  }, [invite, maxUses])

  const qrImg = useMemo(() => (invite?.shareUrl ? qrDataUrl(invite.shareUrl) : ''), [invite?.shareUrl])
  const badge = invite ? statusBadgeText(invite.effectiveStatus) : null
  const usable = invite?.effectiveStatus === 'active'

  return (
    <TeamFeatureDialog title={tr('分享团队邀请链接')} teamName={teamName} busy={busy} onClose={onClose}>
      {error && <p role="alert" style={{ color: 'var(--dsw-alias-label-danger, #d93025)', fontSize: 13, marginBottom: 10 }}>{error}</p>}
      {notice && <p role="status" style={{ color: '#15803d', fontSize: 13, marginBottom: 10 }}>{notice}</p>}

      {loading && !invite ? (
        <p style={{ fontSize: 13, opacity: 0.7 }}>{tr('正在加载团队邀请链接…')}</p>
      ) : invite ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: 14, borderRadius: 12, background: 'rgba(148,163,184,0.08)' }}>
            {qrImg && (
              <div style={{ background: '#ffffff', padding: 10, borderRadius: 12, boxShadow: '0 2px 8px rgba(0,0,0,0.08)' }}>
                <img src={qrImg} alt={tr('团队邀请二维码')} style={{ width: 176, height: 176, display: 'block', opacity: usable ? 1 : 0.35 }} />
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              {badge && (
                <span style={{ padding: '2px 8px', borderRadius: 999, background: `${badge.color}1a`, color: badge.color, fontWeight: 600 }}>
                  {badge.label}
                </span>
              )}
              <span>{tr('已使用 {v0} / {v1}', { v0: String(invite.usedCount), v1: invite.maxUses > 0 ? String(invite.maxUses) : tr('不限') })}</span>
              {invite.expiresAt > 0 && <span>· {tr('有效期至 {v0}', { v0: formatExpiry(invite.expiresAt) })}</span>}
            </div>
            <p style={{ fontSize: 12, opacity: 0.72, margin: 0, textAlign: 'center' }}>
              {tr('外部成员扫码或打开链接即可手机号/微信一键注册并自动加入本团队。')}
            </p>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="text"
              readOnly
              value={invite.shareUrl}
              aria-label={tr('团队邀请链接')}
              style={{ flex: 1, fontSize: 12, padding: '8px 10px', borderRadius: 8, border: '1px solid rgba(148,163,184,0.35)', background: 'transparent', color: 'inherit' }}
            />
            <button type="button" className="arkme-team-action" disabled={!usable || busy} onClick={() => { void copyShareUrl() }}>
              {tr('复制链接')}
            </button>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', paddingTop: 6, borderTop: '1px solid rgba(148,163,184,0.2)', fontSize: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>{tr('有效期')}</span>
              <select aria-label={tr('有效期')} value={expiresDays} disabled={busy} onChange={e => setExpiresDays(Number(e.target.value))}>
                <option value={0}>{tr('保持原有效期')}</option>
                <option value={7}>{tr('延长至 7 天')}</option>
                <option value={14}>{tr('延长至 14 天')}</option>
                <option value={30}>{tr('延长至 30 天')}</option>
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>{tr('人数上限')}</span>
              <select aria-label={tr('人数上限')} value={maxUses} disabled={busy} onChange={e => setMaxUses(Number(e.target.value))}>
                {maxUsesOptions.map(count => (
                  <option key={count} value={count}>{tr('{v0} 人', { v0: String(count) })}</option>
                ))}
              </select>
            </label>
            <button type="button" disabled={busy} onClick={() => { void manage('update') }}>{tr('保存配置')}</button>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" disabled={busy} onClick={() => { void manage(invite.status === 'disabled' ? 'enable' : 'disable') }}>
              {invite.status === 'disabled' ? tr('重新启用链接') : tr('暂停链接')}
            </button>
            {!confirmRotate ? (
              <button type="button" disabled={busy} onClick={() => setConfirmRotate(true)} style={{ color: 'var(--dsw-alias-label-danger, #d93025)' }}>
                {tr('重置链接')}
              </button>
            ) : (
              <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', fontSize: 12 }}>
                <span>{tr('旧链接将立即失效，新链接有效期 {v0} 天、上限 {v1} 人，确认重置？', { v0: String(rotateExpiresDays), v1: String(maxUses) })}</span>
                <button type="button" disabled={busy} onClick={() => { void manage('rotate') }} style={{ color: 'var(--dsw-alias-label-danger, #d93025)' }}>
                  {tr('确认重置')}
                </button>
                <button type="button" disabled={busy} onClick={() => setConfirmRotate(false)}>{tr('取消')}</button>
              </span>
            )}
          </div>
        </div>
      ) : loadFailed ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p style={{ fontSize: 13, margin: 0, opacity: 0.8 }}>{tr('暂时无法获取当前团队的邀请链接状态，请检查网络或权限后重试。')}</p>
          <button type="button" className="arkme-team-action" disabled={loading || busy} onClick={() => { void loadInvite() }}>
            {tr('重新加载')}
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p style={{ fontSize: 13, margin: 0 }}>{tr('当前团队尚未生成外部邀请链接。')}</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', fontSize: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>{tr('有效期')}</span>
              <select aria-label={tr('有效期')} value={expiresDays > 0 ? expiresDays : 30} disabled={busy} onChange={e => setExpiresDays(Number(e.target.value))}>
                <option value={7}>{tr('7 天')}</option>
                <option value={14}>{tr('14 天')}</option>
                <option value={30}>{tr('30 天')}</option>
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>{tr('人数上限')}</span>
              <select aria-label={tr('人数上限')} value={maxUses} disabled={busy} onChange={e => setMaxUses(Number(e.target.value))}>
                {maxUsesOptions.map(count => (
                  <option key={count} value={count}>{tr('{v0} 人', { v0: String(count) })}</option>
                ))}
              </select>
            </label>
          </div>
          <button type="button" className="arkme-team-action" disabled={busy} onClick={() => { void manage('create') }}>
            {tr('生成团队邀请链接')}
          </button>
        </div>
      )}
    </TeamFeatureDialog>
  )
}
