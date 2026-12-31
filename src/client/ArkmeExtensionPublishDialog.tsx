import { tr, useArkmeLocale } from './locale.js'
import { useState, type CSSProperties, type FormEvent } from 'react'
import type { ArkmeExtensionEditableVisibility } from '../extensions/types.js'
import type { ArkmeMyExtensionItem } from '../extensions/owned-types.js'
import type { ArkmeTeam } from '../types.js'
import { ArkmeExtensionAvatarField } from './ArkmeExtensionAvatarField.js'

export type ArkmeMiniAppPublishAudience = 'public_market' | 'team_internal'

export interface ArkmeExtensionPublishFormValue {
  name: string
  description: string
  version: string
  visibility: ArkmeExtensionEditableVisibility
  publishAudience?: ArkmeMiniAppPublishAudience
  teamRef?: string
  ageRating?: '4+' | '9+' | '12+'
  changelog?: string
	githubRepositoryUrl?: string
  iconFile?: File
}

export function ArkmeExtensionPublishDialog({
  item,
  busy,
  error,
  teams,
  teamsLoadError,
  onRetryTeams,
  initialAudience,
  initialTeamRef,
  initialAgeRating,
  onCancel,
  onSubmit,
}: {
  item: ArkmeMyExtensionItem
  busy: boolean
  error: string
  teams?: readonly ArkmeTeam[]
  teamsLoadError?: string
  onRetryTeams?: () => void
  initialAudience?: ArkmeMiniAppPublishAudience
  initialTeamRef?: string
  initialAgeRating?: '4+' | '9+' | '12+'
  onCancel(): void
  onSubmit(value: ArkmeExtensionPublishFormValue): void
}) {
  useArkmeLocale()
  const isMiniApp = item.published?.artifactKind === 'arkme-miniapp'
  const isCurrentlyTeam = isMiniApp && item.published?.visibility === 'team'
  const availableTeams = isMiniApp && Array.isArray(teams) ? teams : []
  const hasTeamsLoadError = isMiniApp && typeof teamsLoadError === 'string' && teamsLoadError.trim() !== ''
  const isCloudOnlyMiniApp = isMiniApp && !item.publish.allowed && Boolean(item.published?.extensionId)
  // Team-owned MiniApps support direct 6-way transitions (offline <-> team <-> public), so allow
  // switching directly between `team_internal` and `public_market` without forcing unpublish first.
  const canPickTeamInternal = isCurrentlyTeam
    || (isCloudOnlyMiniApp && (availableTeams.length > 0 || hasTeamsLoadError))

  const [name, setName] = useState(item.name)
  const [description, setDescription] = useState(item.description)
  const [version, setVersion] = useState(nextVersion(item.published?.version))
  // Keep `visibility` aligned with default `public_market` audience for cloud-only private miniapps.
  const [visibility, setVisibility] = useState<ArkmeExtensionEditableVisibility>(
    item.published?.visibility === 'public' || (isCloudOnlyMiniApp && !isCurrentlyTeam) ? 'public' : 'private',
  )
  const [audience, setAudience] = useState<ArkmeMiniAppPublishAudience>(
    initialAudience ?? (isCurrentlyTeam ? 'team_internal' : 'public_market'),
  )
  const [teamRef, setTeamRef] = useState<string>(initialTeamRef ?? '')
  const effectiveTeamRef = teamRef !== '' && availableTeams.some(t => t.teamRef === teamRef)
    ? teamRef
    : (initialTeamRef && availableTeams.some(t => t.teamRef === initialTeamRef)
      ? initialTeamRef
      : (availableTeams[0]?.teamRef ?? ''))
  const normalizedInitialAgeRating: '4+' | '9+' | '12+' | undefined =
    initialAgeRating === '4+' || initialAgeRating === '9+' || initialAgeRating === '12+'
      ? initialAgeRating
      : undefined
  const [ageRating, setAgeRating] = useState<'4+' | '9+' | '12+'>(normalizedInitialAgeRating ?? '4+')
  const [ageRatingTouched, setAgeRatingTouched] = useState(false)
  const [changelog, setChangelog] = useState('')
	const [githubRepositoryUrl, setGitHubRepositoryUrl] = useState('')
  const [iconFile, setIconFile] = useState<File>()

  const selectedTeam = availableTeams.find(t => t.teamRef === effectiveTeamRef)
  const isTeamInternalSubmit = canPickTeamInternal && audience === 'team_internal'

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const effectiveVisibility: ArkmeExtensionEditableVisibility = isTeamInternalSubmit
      ? 'private'
      : ((canPickTeamInternal && audience === 'public_market') || isCloudOnlyMiniApp ? 'public' : visibility)
    const authoritativeTeamRef = isTeamInternalSubmit
      ? effectiveTeamRef
      : (initialTeamRef && availableTeams.some(t => t.teamRef === initialTeamRef) ? initialTeamRef : '')
    const shouldIncludeAgeRating = canPickTeamInternal
      && (isTeamInternalSubmit || ageRatingTouched || normalizedInitialAgeRating !== undefined)
    onSubmit({
      name: name.trim(),
      description: description.trim(),
      version: version.trim(),
      visibility: effectiveVisibility,
      ...(canPickTeamInternal ? { publishAudience: audience } : {}),
      ...(shouldIncludeAgeRating ? { ageRating } : {}),
      ...(authoritativeTeamRef !== '' ? { teamRef: authoritativeTeamRef } : {}),
      ...(changelog.trim() === '' ? {} : { changelog: changelog.trim() }),
		...(githubRepositoryUrl.trim() === '' ? {} : { githubRepositoryUrl: githubRepositoryUrl.trim() }),
      ...(iconFile === undefined ? {} : { iconFile }),
    })
  }
  return <div style={styles.backdrop}>
    <section style={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="arkme-extension-publish-title">
      <h3 id="arkme-extension-publish-title" style={styles.title}>
        {isTeamInternalSubmit
          ? tr('发布到团队内部')
          : (item.publish.allowed && item.publish.mode === 'version' ? tr('发布新版本') : tr('发布扩展'))}
      </h3>
      <form onSubmit={submit}>
        {canPickTeamInternal && (
          <div style={styles.audienceBox} data-publish-audience-selector="true">
            <div style={styles.audienceLabel}>{tr('发布范围')}</div>
            <div style={{ display: 'grid', gap: 6 }}>
              <label style={{ ...styles.radioRow, ...(audience === 'team_internal' ? styles.radioRowActive : {}) }}>
                <input
                  type="radio"
                  name="arkme-miniapp-publish-audience"
                  value="team_internal"
                  checked={audience === 'team_internal'}
                  disabled={busy}
                  onChange={() => setAudience('team_internal')}
                />
                <span>
                  <strong style={{ display: 'block', fontSize: 12.5 }}>{tr('仅本团队内部可见')}</strong>
                  <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-secondary, #717780)' }}>{tr('仅所选团队活跃成员在团队小程序中可见与使用，不上架公开市集')}</span>
                </span>
              </label>
              <label style={{ ...styles.radioRow, ...(audience === 'public_market' ? styles.radioRowActive : {}) }}>
                <input
                  type="radio"
                  name="arkme-miniapp-publish-audience"
                  value="public_market"
                  checked={audience === 'public_market'}
                  disabled={busy}
                  onChange={() => {
                    setAudience('public_market')
                    setVisibility('public')
                  }}
                />
                <span>
                  <strong style={{ display: 'block', fontSize: 12.5 }}>{tr('公开上架到市集')}</strong>
                  <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-secondary, #717780)' }}>{tr('审核通过后展示在小程序市集，所有即我用户均可发现与使用')}</span>
                </span>
              </label>
            </div>
            {isTeamInternalSubmit && availableTeams.length > 0 && (
              <label style={{ ...styles.label, marginTop: 8 }}>
                {tr('目标团队')}
                <select
                  data-publish-internal-team-select="true"
                  style={styles.input}
                  value={effectiveTeamRef}
                  disabled={busy}
                  onChange={event => setTeamRef(event.target.value)}
                >
                  {availableTeams.map(team => (
                    <option key={team.teamRef} value={team.teamRef}>
                      {team.name}{team.jotmoId ? ` (@${team.jotmoId})` : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {isTeamInternalSubmit && availableTeams.length === 0 && hasTeamsLoadError && (
              <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12, color: '#b42318' }} data-publish-teams-error="true">
                <span>{tr('加载我的团队失败，请重试后选择目标团队')}</span>
                {onRetryTeams && (
                  <button type="button" data-publish-teams-retry="true" style={styles.secondary} disabled={busy} onClick={onRetryTeams}>
                    {tr('重试')}
                  </button>
                )}
              </div>
            )}
            {(isTeamInternalSubmit || normalizedInitialAgeRating !== undefined || canPickTeamInternal) && (
              <label style={{ ...styles.label, marginTop: 8 }}>
                {tr('年龄分级')}
                <select
                  data-publish-age-rating-select="true"
                  style={styles.input}
                  value={ageRating}
                  disabled={busy}
                  onChange={event => {
                    setAgeRatingTouched(true)
                    setAgeRating(event.target.value as '4+' | '9+' | '12+')
                  }}
                >
                  <option value="4+">4+</option>
                  <option value="9+">9+</option>
                  <option value="12+">12+</option>
                </select>
              </label>
            )}
          </div>
        )}
        <label style={styles.label}>{tr("名称")}<input style={styles.input} value={name} maxLength={120} required disabled={busy} onChange={event => { setName(event.target.value) }} /></label>
        <label style={styles.label}>{tr("说明")}<textarea style={styles.textarea} value={description} maxLength={2000} disabled={busy} onChange={event => { setDescription(event.target.value) }} /></label>
        {!isTeamInternalSubmit && !isCloudOnlyMiniApp && (
          <>
            <label style={styles.label}>{tr("版本")}<input style={styles.input} value={version} pattern="\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?" required disabled={busy} onChange={event => { setVersion(event.target.value) }} /></label>
            <label style={styles.label}>{tr("可见范围")}<select style={styles.input} value={visibility} disabled={busy} onChange={event => { setVisibility(event.target.value as ArkmeExtensionEditableVisibility) }}>
              <option value="private">{tr("仅自己")}</option><option value="public">{tr("公开")}</option>
            </select></label>
            <label style={styles.label}>{tr("更新说明")}<textarea style={styles.textarea} value={changelog} maxLength={2000} disabled={busy} onChange={event => { setChangelog(event.target.value) }} /></label>
            <label style={styles.label}>{tr("GitHub 仓库（可选）")}<input
              style={styles.input}
              type="url"
              placeholder="https://github.com/owner/repository"
              value={githubRepositoryUrl}
              disabled={busy}
              onChange={event => { setGitHubRepositoryUrl(event.target.value) }}
            /></label>
          </>
        )}
        <ArkmeExtensionAvatarField
          {...(item.published?.extensionId === undefined ? {} : { extensionId: item.published.extensionId })}
          {...(item.published?.iconRef === undefined ? {} : { iconRef: item.published.iconRef })}
          {...(iconFile === undefined ? {} : { selectedFile: iconFile })}
          disabled={busy}
          onSelect={setIconFile}
        />
        {error !== '' && <div role="alert" style={styles.error}>{error}</div>}
        <div style={styles.actions}>
          <button data-arkme-feedback="neutral" type="button" style={styles.secondary} disabled={busy} onClick={onCancel}>{tr("取消")}</button>
          <button
            data-arkme-feedback="primary"
            type="submit"
            style={styles.primary}
            disabled={busy || (isTeamInternalSubmit && effectiveTeamRef === '')}
          >
            {busy
              ? tr('发布中…')
              : (isTeamInternalSubmit
                ? (selectedTeam?.name ? tr('确认发布到「{v0}」内部', { v0: selectedTeam.name }) : tr('确认发布到团队内部'))
                : tr('确认发布'))}
          </button>
        </div>
      </form>
    </section>
  </div>
}

function nextVersion(current: string | undefined): string {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(current ?? '')
  return match === null ? '1.0.0' : `${match[1]}.${match[2]}.${String(Number(match[3]) + 1)}`
}

const styles: Record<string, CSSProperties> = {
  backdrop: { position: 'absolute', zIndex: 4, inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(17, 24, 39, .28)' },
  dialog: { width: 'min(450px, calc(100% - 40px))', maxHeight: 'calc(100vh - 48px)', overflowY: 'auto', padding: 22, boxSizing: 'border-box', borderRadius: 14, background: 'var(--dsw-specific-sidebar-fill, #fff)', boxShadow: '0 20px 55px rgba(0,0,0,.22)' },
  title: { margin: '0 0 14px', fontSize: 17 },
  audienceBox: { padding: 11, borderRadius: 10, border: '1px solid var(--dsw-alias-border-l1, #e7e9ec)', marginBottom: 6 },
  audienceLabel: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary, #717780)', marginBottom: 7 },
  radioRow: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '7px 9px', borderRadius: 8, borderWidth: 1, borderStyle: 'solid', borderColor: 'var(--dsw-alias-border-l1, #e7e9ec)', cursor: 'pointer' },
  radioRowActive: { borderColor: 'var(--dsw-alias-brand-primary, #1f6feb)', background: 'rgba(31, 111, 235, 0.06)' },
  label: { display: 'grid', gap: 6, marginTop: 11, color: 'var(--dsw-alias-label-secondary, #717780)', fontSize: 12 },
  input: { width: '100%', height: 36, padding: '0 10px', boxSizing: 'border-box', border: '1px solid var(--dsw-alias-border-l1, #e7e9ec)', borderRadius: 8, background: 'transparent', color: 'inherit', font: 'inherit' },
  textarea: { width: '100%', minHeight: 62, padding: 10, resize: 'vertical', boxSizing: 'border-box', border: '1px solid var(--dsw-alias-border-l1, #e7e9ec)', borderRadius: 8, background: 'transparent', color: 'inherit', font: 'inherit' },
  error: { marginTop: 12, color: '#b42318', fontSize: 12 },
  actions: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 },
  secondary: { height: 34, padding: '0 14px', border: '1px solid var(--dsw-alias-border-l1, #e7e9ec)', borderRadius: 8, background: 'transparent', color: 'inherit' },
  primary: { height: 34, padding: '0 16px', border: 0, borderRadius: 8, background: 'var(--dsw-alias-label-primary, #292929)', color: '#fff', fontWeight: 600 },
}
