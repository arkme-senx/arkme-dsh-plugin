import type { Dispatch, SetStateAction } from 'react'
import { arkmeTheme } from '../arkme-theme.js'
import { tr } from '../locale.js'
import type { ArkmeTeam } from '../../types.js'
import type { DesktopMiniAppSessionSummary } from '../../miniapps/desktop-runtime.js'
import {
  SCOPE_LABELS,
  VALID_CHAT_GRANT_RANGES,
  clampTeamIntakeDependentsToRead,
  isActivityWriteDefaultEnabled,
  isAllOnlyGrantScope,
  isChatRangeGrantScope,
  isConversationRangeGrantScope,
  isRoomRangeGrantScope,
  isTeamRangeGrantScope,
  miniAppPlayerStyles,
  teamRoleLabel,
  type PendingAskArkoState,
  type PendingConfirmState,
  type SelectedGrantEntry,
  type SelectedGrantRange,
} from './miniapp-player-helpers.js'

export interface MiniAppTeamRangeControlsProps {
  perm: DesktopMiniAppSessionSummary['permissions'][number]
  state: SelectedGrantEntry
  inSettings: boolean
  grantBusy: boolean
  availableTeams: ArkmeTeam[]
  teamsLoading: boolean
  teamsError: string
  onRetryTeams: () => void
  onTeamRangeChange: (scope: string, nextRange: 'selected_teams' | 'all', inSettings: boolean) => void
  onToggleTeamOption: (scope: string, teamRef: string, checked: boolean, inSettings: boolean) => void
}

export function MiniAppTeamRangeControls({
  perm,
  state,
  inSettings,
  grantBusy,
  availableTeams,
  teamsLoading,
  teamsError,
  onRetryTeams,
  onTeamRangeChange,
  onToggleTeamOption,
}: MiniAppTeamRangeControlsProps) {
  const effectiveRange: 'selected_teams' | 'all' = state.range === 'all' ? 'all' : 'selected_teams'
  const selectedRefs = state.allowedTeamRefs ?? []
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 22, marginTop: 2 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 11, color: arkmeTheme.caption }}>{tr('团队范围：')}</span>
        <select
          data-miniapp-range-scope={perm.scope}
          value={effectiveRange}
          disabled={grantBusy}
          onChange={(e) => {
            onTeamRangeChange(perm.scope, e.target.value === 'all' ? 'all' : 'selected_teams', inSettings)
          }}
          style={{
            fontSize: 11,
            padding: '2px 6px',
            borderRadius: 6,
            border: `1px solid ${arkmeTheme.borderSoft}`,
            background: arkmeTheme.base,
            color: arkmeTheme.text,
          }}
        >
          <option value="selected_teams">{tr('指定团队')}</option>
          <option value="all">{tr('全部团队')}</option>
        </select>
      </div>
      {effectiveRange === 'selected_teams' && (
        <div
          data-miniapp-team-picker-scope={perm.scope}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: '8px 10px',
            borderRadius: 8,
            border: `1px solid ${arkmeTheme.borderSoft}`,
            background: arkmeTheme.base,
          }}
        >
          {teamsLoading && availableTeams.length === 0 ? (
            <div style={{ fontSize: 11, color: arkmeTheme.caption }}>{tr('正在加载团队列表…')}</div>
          ) : teamsError !== '' ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11, color: arkmeTheme.danger }}>
              <span>{teamsError}</span>
              <button
                type="button"
                style={{ ...miniAppPlayerStyles.actionBtn, height: 22, fontSize: 11, padding: '0 8px' }}
                onClick={onRetryTeams}
              >
                {tr('重试')}
              </button>
            </div>
          ) : availableTeams.length === 0 ? (
            <div style={{ fontSize: 11, color: arkmeTheme.caption }}>
              {tr('当前账号暂无可选择的团队，可先加入团队或切换为「全部团队」。')}
            </div>
          ) : (
            availableTeams.map((team) => {
              const checked = selectedRefs.includes(team.teamRef)
              const initial = (team.name || '团').trim().slice(0, 1)
              const isCustomAvatar = team.avatar?.mode === 'custom'
              return (
                <label
                  key={team.key ?? team.teamRef}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 12,
                    color: arkmeTheme.text,
                    cursor: grantBusy ? 'default' : 'pointer',
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <input
                      type="checkbox"
                      data-miniapp-team-option={team.teamRef}
                      data-miniapp-team-checkbox={`${perm.scope}:${team.teamRef}`}
                      checked={checked}
                      disabled={grantBusy}
                      onChange={(e) => {
                        onToggleTeamOption(perm.scope, team.teamRef, e.target.checked, inSettings)
                      }}
                    />
                    <span
                      aria-hidden="true"
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 6,
                        flex: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 11,
                        fontWeight: 600,
                        background: isCustomAvatar ? arkmeTheme.accentSoft : arkmeTheme.layer2,
                        color: isCustomAvatar ? arkmeTheme.accent : arkmeTheme.secondary,
                        border: `1px solid ${arkmeTheme.borderSoft}`,
                      }}
                    >
                      {initial}
                    </span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {team.name}
                    </span>
                  </span>
                  <span style={{ fontSize: 10, color: arkmeTheme.caption, flex: 'none' }}>
                    {tr(teamRoleLabel(team.currentUserRole))}
                  </span>
                </label>
              )
            })
          )}
          {selectedRefs.length === 0 && (
            <div
              data-miniapp-team-selection-required={perm.scope}
              style={{ fontSize: 11, color: arkmeTheme.danger }}
            >
              {tr('请至少勾选 1 个团队')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ChatRangeSelect({
  scope,
  state,
  existingChatCount,
  paddingLeft,
  onChangeRange,
}: {
  scope: string
  state: SelectedGrantEntry
  existingChatCount: number
  paddingLeft: number
  onChangeRange: (nextRange: SelectedGrantRange) => void
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft, marginTop: paddingLeft > 0 ? 2 : 4 }}>
      <span style={{ fontSize: 11, color: arkmeTheme.caption }}>{tr('会话范围：')}</span>
      <select
        data-miniapp-range-scope={scope}
        value={state.range}
        onChange={(e) => {
          const val = e.target.value as SelectedGrantRange
          onChangeRange(VALID_CHAT_GRANT_RANGES.has(val) ? val : 'direct_only')
        }}
        style={{
          fontSize: 11,
          padding: '2px 6px',
          borderRadius: 6,
          border: `1px solid ${arkmeTheme.borderSoft}`,
          background: arkmeTheme.base,
          color: arkmeTheme.text,
        }}
      >
        {(state.range === 'selected_chats' || existingChatCount > 0) && (
          <option value="selected_chats">{tr('指定会话（{v0} 个）', { v0: String(existingChatCount || state.allowedChatSessionUids?.length || 0) })}</option>
        )}
        <option value="direct_only">{tr('仅单聊（不含私密）')}</option>
        <option value="group_only">{tr('仅群聊（不含私密）')}</option>
        <option value="all">{tr('全部会话（不含私密）')}</option>
      </select>
    </div>
  )
}

function DataRangeSelect({
  scope,
  state,
  topicCount,
  paddingLeft,
  onChangeRange,
}: {
  scope: string
  state: SelectedGrantEntry
  topicCount: number
  paddingLeft: number
  onChangeRange: (nextRange: SelectedGrantRange) => void
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft, marginTop: paddingLeft > 0 ? 2 : 4 }}>
      <span style={{ fontSize: 11, color: arkmeTheme.caption }}>{tr('数据范围：')}</span>
      <select
        data-miniapp-range-scope={scope}
        value={state.range}
        onChange={(e) => {
          const nextRange: SelectedGrantRange = e.target.value === 'all'
            ? 'all'
            : e.target.value === 'topics'
              ? 'topics'
              : 'created_by_app'
          onChangeRange(nextRange)
        }}
        style={{
          fontSize: 11,
          padding: '2px 6px',
          borderRadius: 6,
          border: `1px solid ${arkmeTheme.borderSoft}`,
          background: arkmeTheme.base,
          color: arkmeTheme.text,
        }}
      >
        {topicCount > 0 && (
          <option value="topics">{tr('指定主题（{v0} 个）', { v0: String(topicCount) })}</option>
        )}
        <option value="created_by_app">{tr('仅本小程序创建')}</option>
        <option value="all">{tr('全部（不含私密）')}</option>
      </select>
    </div>
  )
}

function resolveFallbackSelectedEntry(
  perm: DesktopMiniAppSessionSummary['permissions'][number],
  session: DesktopMiniAppSessionSummary,
  existingGrant: DesktopMiniAppSessionSummary['grantedPermissions'][number] | undefined,
): SelectedGrantEntry {
  const isTeamScope = isTeamRangeGrantScope(perm.scope)
  const isChatScope = isChatRangeGrantScope(perm.scope)
  return {
    enabled: perm.required || existingGrant !== undefined || (perm.scope === 'activity:write' && isActivityWriteDefaultEnabled(session)),
    range: isAllOnlyGrantScope(perm.scope)
      ? 'all'
      : isConversationRangeGrantScope(perm.scope)
        ? 'conversation'
        : isRoomRangeGrantScope(perm.scope)
          ? 'room'
          : isChatScope
        ? ((existingGrant?.range && VALID_CHAT_GRANT_RANGES.has(existingGrant.range as SelectedGrantRange))
            ? (existingGrant.range as SelectedGrantRange)
            : ((perm.default_range && VALID_CHAT_GRANT_RANGES.has(perm.default_range as SelectedGrantRange))
                ? (perm.default_range as SelectedGrantRange)
                : 'direct_only'))
        : isTeamScope
          ? (perm.default_range === 'all' ? 'all' : 'selected_teams')
          : ((perm.scope === 'record:read' || perm.scope === 'arrangement:read' || perm.scope === 'topic:read') && perm.default_range === 'all' ? 'all' : 'created_by_app'),
    ...(isTeamScope && perm.default_range !== 'all' ? { allowedTeamRefs: [] } : {}),
  }
}

export interface ArkmeMiniAppConsentPaneProps {
  activeSession: DesktopMiniAppSessionSummary
  useOneTimeSocialUI: boolean
  useSingleCardConsentUI: boolean
  selectedGrants: Record<string, SelectedGrantEntry>
  setSelectedGrants: Dispatch<SetStateAction<Record<string, SelectedGrantEntry>>>
  grantBusy: boolean
  grantError: string
  hasIncompleteTeamSelection: boolean
  teamControlsProps: Omit<MiniAppTeamRangeControlsProps, 'perm' | 'state' | 'inSettings'>
  onExpandLegacy: () => void
  onClose: () => void
  onConfirmOneTimeSocial: () => void
  onConfirmSingleCardConsent: () => void
  onConfirmGrants: () => void
}

export function ArkmeMiniAppConsentPane({
  activeSession,
  useOneTimeSocialUI,
  useSingleCardConsentUI,
  selectedGrants,
  setSelectedGrants,
  grantBusy,
  grantError,
  hasIncompleteTeamSelection,
  teamControlsProps,
  onExpandLegacy,
  onClose,
  onConfirmOneTimeSocial,
  onConfirmSingleCardConsent,
  onConfirmGrants,
}: ArkmeMiniAppConsentPaneProps) {
  const errorBanner = grantError !== '' ? (
    <div role="alert" style={{ padding: '8px 10px', borderRadius: 8, background: arkmeTheme.dangerSoft, color: arkmeTheme.danger, fontSize: 12 }}>
      {grantError}
    </div>
  ) : null

  if (useOneTimeSocialUI) {
    return (
      <>
        <div style={miniAppPlayerStyles.consentPane} data-miniapp-one-time-social="true">
          <div style={miniAppPlayerStyles.consentCard}>
            <div style={{ fontSize: 15, fontWeight: 650, color: arkmeTheme.text }}>{tr('公开小程序社交提示')}</div>
            <div style={{ fontSize: 12, color: arkmeTheme.secondary, marginTop: 6, lineHeight: '18px' }}>
              {tr('使用公开小程序时，你的头像和昵称会出现在该小程序的「正在使用」列表中，方便好友与同好发现彼此。此提示仅出现一次，后续符合安全红线的公开小程序将直接打开。')}
            </div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(16,185,129,0.08)', color: arkmeTheme.secondary, fontSize: 12, lineHeight: '18px' }}>
            {tr('安全红线已保护：该小程序运行在完全禁网的离线沙箱中，数据无法外发，上锁快记与私密主题始终不可访问。')}
          </div>
          {errorBanner}
          <button
            type="button"
            data-miniapp-one-time-social-customize="true"
            onClick={onExpandLegacy}
            style={{
              alignSelf: 'center', border: 0, background: 'transparent',
              color: arkmeTheme.caption, fontSize: 12, cursor: 'pointer', padding: '4px 8px',
            }}
          >
            {tr('查看或自选具体权限')}
          </button>
        </div>
        <div style={miniAppPlayerStyles.consentFooter}>
          <button
            type="button"
            onClick={onClose}
            disabled={grantBusy}
            style={{
              flex: 1, height: 36, borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`,
              background: 'transparent', color: arkmeTheme.text, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
            }}
          >
            {tr('取消')}
          </button>
          <button
            type="button"
            data-miniapp-one-time-social-confirm="true"
            onClick={onConfirmOneTimeSocial}
            disabled={grantBusy}
            style={{
              flex: 1, height: 36, borderRadius: 10, border: 0,
              background: arkmeTheme.primaryAction, color: arkmeTheme.onPrimaryAction,
              opacity: grantBusy ? 0.55 : 1,
              font: 'inherit', fontSize: 13, fontWeight: 600,
              cursor: grantBusy ? 'not-allowed' : 'pointer',
            }}
          >
            {grantBusy ? tr('正在进入…') : tr('我知道了，进入小程序')}
          </button>
        </div>
      </>
    )
  }

  if (useSingleCardConsentUI) {
    return (
      <>
        <div style={miniAppPlayerStyles.consentPane} data-miniapp-single-card-consent="true">
          <div style={miniAppPlayerStyles.consentCard}>
            <div style={{ fontSize: 14, fontWeight: 600, color: arkmeTheme.text, lineHeight: '20px' }}>
              {activeSession.singleCardSummary || tr('「{v0}」申请访问所选能力以提供核心体验。', { v0: activeSession.name })}
            </div>
            <div style={{ fontSize: 12, color: arkmeTheme.secondary, marginTop: 6, lineHeight: '18px' }}>
              {tr('你可随时在右上角「设置与权限」中关闭任意权限或缩小数据范围。')}
            </div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(16,185,129,0.08)', color: arkmeTheme.secondary, fontSize: 12, lineHeight: '18px' }}>
            {tr('离线沙箱完全禁网，上锁快记与私密主题始终不可访问。')}
          </div>
          {activeSession.singleCardHasHighSensitivity && (
            <div style={{ padding: '10px 12px', borderRadius: 10, background: arkmeTheme.warningSoft, color: arkmeTheme.text, fontSize: 12, lineHeight: '18px' }}>
              {tr('包含高敏数据访问，仅处理你明确授权的范围，删除与批量修改操作仍会每次弹出确认。')}
            </div>
          )}
          {activeSession.singleCardUsesAI && (
            <div style={{ padding: '10px 12px', borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`, color: arkmeTheme.secondary, fontSize: 11, lineHeight: '17px' }}>
              {tr('AI 数据处理说明：仅必要内容会经安全网关发送至你在「模型广场」配置的第三方 AI 服务商完成推理，上锁快记与私密主题绝不会发送。')}
            </div>
          )}
          {errorBanner}
          {(activeSession.singleCardPickerScopes ?? []).map((scope) => {
            const perm = activeSession.permissions.find((p) => p.scope === scope)
            if (!perm) return null
            const info = SCOPE_LABELS[perm.scope] ?? { title: perm.scope }
            const existingGrant = activeSession.grantedPermissions.find((g) => g.scope === perm.scope)
            const isTeamScope = isTeamRangeGrantScope(perm.scope)
            const isChatScope = isChatRangeGrantScope(perm.scope)
            const isFixedScope =
              isAllOnlyGrantScope(perm.scope) ||
              isConversationRangeGrantScope(perm.scope) ||
              isRoomRangeGrantScope(perm.scope)
            const existingChatCount = existingGrant?.range === 'selected_chats' && Array.isArray(existingGrant.allowed_chat_session_uids) ? existingGrant.allowed_chat_session_uids.length : 0
            const existingTopicCount = existingGrant?.range === 'topics' && Array.isArray(existingGrant.allowed_topic_uids) ? existingGrant.allowed_topic_uids.length : 0
            const state: SelectedGrantEntry = selectedGrants[perm.scope] ?? {
              enabled: true,
              range: isConversationRangeGrantScope(perm.scope)
                ? 'conversation'
                : isRoomRangeGrantScope(perm.scope)
                  ? 'room'
                  : isAllOnlyGrantScope(perm.scope)
                    ? 'all'
                    : isTeamScope
                      ? (perm.default_range === 'all' ? 'all' : 'selected_teams')
                      : isChatScope
                        ? 'direct_only'
                        : 'created_by_app',
              ...(isTeamScope && perm.default_range !== 'all' ? { allowedTeamRefs: [] } : {}),
            }
            return (
              <div key={perm.scope} style={miniAppPlayerStyles.consentCard}>
                <div style={{ fontSize: 13, fontWeight: 600, color: arkmeTheme.text }}>{info.title}</div>
                {isTeamScope && <MiniAppTeamRangeControls {...teamControlsProps} perm={perm} state={state} inSettings={false} />}
                {isChatScope && (
                  <ChatRangeSelect
                    scope={perm.scope}
                    state={state}
                    existingChatCount={existingChatCount}
                    paddingLeft={0}
                    onChangeRange={(nextRange) => setSelectedGrants((prev) => ({ ...prev, [perm.scope]: { ...state, range: nextRange } }))}
                  />
                )}
                {!isTeamScope && !isChatScope && !isFixedScope && (
                  <DataRangeSelect
                    scope={perm.scope}
                    state={state}
                    topicCount={existingTopicCount}
                    paddingLeft={0}
                    onChangeRange={(nextRange) => setSelectedGrants((prev) => ({ ...prev, [perm.scope]: { ...state, range: nextRange } }))}
                  />
                )}
              </div>
            )
          })}
          {(activeSession.singleCardDeferredScopes ?? []).some((sc) => sc !== 'notification:send') && (
            <div style={{ fontSize: 11, color: arkmeTheme.secondary, lineHeight: '16px' }}>
              {tr('部分进阶能力（如后台管线）默认暂缓开启，仅在你进入小程序主动使用时再征求确认。')}
            </div>
          )}
          {activeSession.isPublic && !activeSession.firstPartyOfficial && (
            <div style={{ fontSize: 11, color: arkmeTheme.caption }}>
              {tr('公开小程序会在「正在使用」列表中展示你的头像与昵称。')}
            </div>
          )}
          <button
            type="button"
            data-miniapp-single-card-customize="true"
            onClick={onExpandLegacy}
            style={{
              alignSelf: 'center', border: 0, background: 'transparent',
              color: arkmeTheme.caption, fontSize: 12, cursor: 'pointer', padding: '4px 8px',
            }}
          >
            {tr('查看或自选具体权限')}
          </button>
        </div>
        <div style={miniAppPlayerStyles.consentFooter}>
          <button
            type="button"
            onClick={onClose}
            disabled={grantBusy}
            style={{
              flex: 1, height: 36, borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`,
              background: 'transparent', color: arkmeTheme.text, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
            }}
          >
            {tr('取消')}
          </button>
          <button
            type="button"
            data-miniapp-single-card-approve="true"
            onClick={onConfirmSingleCardConsent}
            disabled={grantBusy}
            style={{
              flex: 1, height: 36, borderRadius: 10, border: 0,
              background: arkmeTheme.primaryAction, color: arkmeTheme.onPrimaryAction,
              opacity: grantBusy ? 0.55 : 1,
              font: 'inherit', fontSize: 13, fontWeight: 600,
              cursor: grantBusy ? 'not-allowed' : 'pointer',
            }}
          >
            {grantBusy ? tr('授权中…') : tr('允许并打开')}
          </button>
        </div>
      </>
    )
  }

  const renderPermissionCard = (perm: DesktopMiniAppSessionSummary['permissions'][number], required: boolean) => {
    const info = SCOPE_LABELS[perm.scope] ?? { title: perm.scope }
    const existingGrant = activeSession.grantedPermissions.find((g) => g.scope === perm.scope)
    const existingTopicCount = existingGrant?.range === 'topics' && Array.isArray(existingGrant.allowed_topic_uids) ? existingGrant.allowed_topic_uids.length : 0
    const isTeamScope = isTeamRangeGrantScope(perm.scope)
    const isChatScope = isChatRangeGrantScope(perm.scope)
    const existingChatCount = existingGrant?.range === 'selected_chats' && Array.isArray(existingGrant.allowed_chat_session_uids) ? existingGrant.allowed_chat_session_uids.length : 0
    const state: SelectedGrantEntry = selectedGrants[perm.scope] ?? resolveFallbackSelectedEntry(perm, activeSession, existingGrant)
    const supportsRangeChoice = !isTeamScope && !isChatScope && (perm.scope.startsWith('arrangement:') || perm.scope.startsWith('record:') || existingTopicCount > 0)
    const showControls = required || state.enabled
    return (
      <div key={perm.scope} style={miniAppPlayerStyles.consentCard}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: info.highRisk ? arkmeTheme.danger : arkmeTheme.text }}>
            {required ? (
              <input type="checkbox" checked disabled />
            ) : (
              <input
                type="checkbox"
                data-miniapp-optional-scope={perm.scope}
                checked={state.enabled}
                onChange={(e) => {
                  const checked = e.target.checked
                  setSelectedGrants((prev) => {
                    let nextEntry: SelectedGrantEntry = { ...state, enabled: checked }
                    if (checked && isTeamScope && nextEntry.range === 'selected_teams' && (nextEntry.allowedTeamRefs?.length ?? 0) === 0) {
                      const readEntry = (perm.scope === 'team_intake:write' || perm.scope === 'team_intake:manage')
                        ? prev['team_intake:read']
                        : undefined
                      if (readEntry && readEntry.range === 'selected_teams' && Array.isArray(readEntry.allowedTeamRefs) && readEntry.allowedTeamRefs.length > 0) {
                        nextEntry = { ...nextEntry, allowedTeamRefs: [...readEntry.allowedTeamRefs] }
                      } else {
                        for (const otherPerm of activeSession.permissions) {
                          if (!isTeamRangeGrantScope(otherPerm.scope) || otherPerm.scope === perm.scope) continue
                          const otherRefs = prev[otherPerm.scope]?.allowedTeamRefs
                          if (Array.isArray(otherRefs) && otherRefs.length > 0) {
                            nextEntry = { ...nextEntry, allowedTeamRefs: [...otherRefs] }
                            break
                          }
                        }
                      }
                    }
                    const next: Record<string, SelectedGrantEntry> = { ...prev, [perm.scope]: nextEntry }
                    if (checked && (perm.scope === 'team_intake:write' || perm.scope === 'team_intake:manage')) {
                      const readPerm = activeSession.permissions.find((p) => p.scope === 'team_intake:read')
                      if (readPerm) {
                        const readPrev = next['team_intake:read']
                        if (!readPrev || !readPrev.enabled) {
                          const readRange: SelectedGrantRange = readPrev?.range ?? (readPerm.default_range === 'all' ? 'all' : 'selected_teams')
                          next['team_intake:read'] = {
                            enabled: true,
                            range: readRange,
                            ...(readRange === 'selected_teams'
                              ? {
                                  allowedTeamRefs:
                                    (readPrev?.allowedTeamRefs?.length ?? 0) > 0
                                      ? [...(readPrev?.allowedTeamRefs ?? [])]
                                      : [...(nextEntry.allowedTeamRefs ?? [])],
                                }
                              : {}),
                          }
                        }
                      }
                    }
                    if (!checked && perm.scope === 'team_intake:read') {
                      for (const depScope of ['team_intake:write', 'team_intake:manage'] as const) {
                        const depPerm = activeSession.permissions.find((p) => p.scope === depScope)
                        const depState = next[depScope]
                        if (depPerm && !depPerm.required && depState?.enabled) {
                          next[depScope] = { ...depState, enabled: false }
                        }
                      }
                    }
                    return clampTeamIntakeDependentsToRead(next)
                  })
                }}
              />
            )}
            <span>{info.title}</span>
          </label>
          <span style={{ fontSize: 11, color: arkmeTheme.caption }}>{required ? tr('必需') : tr('可选')}</span>
        </div>
        {perm.reason && (
          <div style={{ fontSize: 12, color: arkmeTheme.secondary, paddingLeft: 22 }}>{perm.reason}</div>
        )}
        {info.disclosure && (
          <div style={{ fontSize: 11, color: info.highRisk ? arkmeTheme.danger : arkmeTheme.caption, paddingLeft: 22, lineHeight: '16px' }}>{tr(info.disclosure)}</div>
        )}
        {isTeamScope && showControls && <MiniAppTeamRangeControls {...teamControlsProps} perm={perm} state={state} inSettings={false} />}
        {isChatScope && showControls && (
          <ChatRangeSelect
            scope={perm.scope}
            state={state}
            existingChatCount={existingChatCount}
            paddingLeft={22}
            onChangeRange={(nextRange) => setSelectedGrants((prev) => ({ ...prev, [perm.scope]: { ...state, range: nextRange } }))}
          />
        )}
        {supportsRangeChoice && showControls && (
          <DataRangeSelect
            scope={perm.scope}
            state={state}
            topicCount={existingTopicCount}
            paddingLeft={22}
            onChangeRange={(nextRange) => setSelectedGrants((prev) => ({ ...prev, [perm.scope]: { ...state, range: nextRange } }))}
          />
        )}
      </div>
    )
  }

  return (
    <>
      <div style={miniAppPlayerStyles.consentPane} data-miniapp-consent="true">
        <div>
          <div style={{ fontSize: 15, fontWeight: 650, color: arkmeTheme.text }}>{tr('启动前权限确认')}</div>
          <div style={{ fontSize: 12, color: arkmeTheme.secondary, marginTop: 4, lineHeight: '18px' }}>
            {tr('「{v0}」申请以下权限。小程序在独立沙箱中运行，仅能访问你明确同意的权限范围；删除和批量修改操作每次仍会弹出确认。', { v0: activeSession.name })}
          </div>
        </div>
        {errorBanner}
        {activeSession.permissions.some((p) => p.required) && (
          <div style={{ fontSize: 11, fontWeight: 600, color: arkmeTheme.caption }}>{tr('必需权限')}</div>
        )}
        {activeSession.permissions.filter((p) => p.required).map((perm) => renderPermissionCard(perm, true))}
        {activeSession.permissions.some((p) => !p.required) && (
          <div style={{ fontSize: 11, fontWeight: 600, color: arkmeTheme.caption, marginTop: 4 }}>
            {activeSession.permissions.some((p) => !p.required && p.scope === 'activity:write')
              && (isActivityWriteDefaultEnabled(activeSession) || activeSession.grantedPermissions.some((g) => g.scope === 'activity:write'))
              ? tr('可选权限（可按需勾选，随时在设置中关闭）')
              : tr('可选权限（默认关闭，按需开启）')}
          </div>
        )}
        {activeSession.permissions.filter((p) => !p.required).map((perm) => renderPermissionCard(perm, false))}
      </div>
      <div style={miniAppPlayerStyles.consentFooter}>
        <button
          type="button"
          onClick={onClose}
          disabled={grantBusy}
          style={{
            flex: 1, height: 36, borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`,
            background: 'transparent', color: arkmeTheme.text, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
          }}
        >
          {tr('拒绝并关闭')}
        </button>
        <button
          type="button"
          data-miniapp-consent-approve="true"
          onClick={onConfirmGrants}
          disabled={grantBusy || hasIncompleteTeamSelection}
          style={{
            flex: 1, height: 36, borderRadius: 10, border: 0,
            background: arkmeTheme.primaryAction, color: arkmeTheme.onPrimaryAction,
            opacity: grantBusy || hasIncompleteTeamSelection ? 0.55 : 1,
            font: 'inherit', fontSize: 13, fontWeight: 600,
            cursor: grantBusy || hasIncompleteTeamSelection ? 'not-allowed' : 'pointer',
          }}
        >
          {grantBusy ? tr('授权中…') : tr('同意授权并启动')}
        </button>
      </div>
    </>
  )
}

export function ArkmeMiniAppConfirmOverlay({
  pendingConfirm,
  confirmBusy,
  onReject,
  onApprove,
}: {
  pendingConfirm: PendingConfirmState
  confirmBusy: boolean
  onReject: () => void
  onApprove: () => void
}) {
  return (
    <div style={miniAppPlayerStyles.confirmOverlay} data-miniapp-confirm="true">
      <div style={miniAppPlayerStyles.confirmDialog} role="alertdialog" aria-modal="true">
        <div style={{ fontSize: 15, fontWeight: 650, color: pendingConfirm.prompt.isDestructive ? arkmeTheme.danger : arkmeTheme.text }}>
          {pendingConfirm.prompt.title}
        </div>
        <div style={{ fontSize: 13, lineHeight: '19px', color: arkmeTheme.secondary }}>
          {pendingConfirm.prompt.summary}
        </div>
        <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
          <button
            type="button"
            onClick={onReject}
            disabled={confirmBusy}
            style={{
              flex: 1, height: 34, borderRadius: 9, border: `1px solid ${arkmeTheme.borderSoft}`,
              background: 'transparent', color: arkmeTheme.text, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
            }}
          >
            {pendingConfirm.prompt.kind === 'notification_permission' ? tr('暂不开启') : tr('取消')}
          </button>
          <button
            type="button"
            onClick={onApprove}
            disabled={confirmBusy}
            style={{
              flex: 1, height: 34, borderRadius: 9, border: 0,
              background: pendingConfirm.prompt.isDestructive ? arkmeTheme.danger : arkmeTheme.primaryAction,
              color: arkmeTheme.onPrimaryAction, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
            }}
          >
            {confirmBusy
              ? tr('执行中…')
              : pendingConfirm.prompt.kind === 'notification_permission'
                ? tr('允许通知')
                : tr('确认执行')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ArkmeMiniAppAskArkoOverlay({
  pendingAskArko,
  onCancel,
  onCopyAndPreserve,
  onPrefill,
}: {
  pendingAskArko: PendingAskArkoState
  onCancel: () => void
  onCopyAndPreserve: () => void
  onPrefill: () => void
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tr('向 Arko 提问')}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 190,
        background: 'rgba(15, 23, 42, 0.44)',
        display: 'grid',
        placeItems: 'center',
        padding: 20,
      }}
    >
      <div style={miniAppPlayerStyles.confirmCard}>
        <div style={{ fontSize: 14, fontWeight: 700, color: arkmeTheme.text }}>{tr('确认向 Arko 预填提问')}</div>
        <div style={{ fontSize: 12, color: arkmeTheme.secondary, maxHeight: 120, overflowY: 'auto', whiteSpace: 'pre-wrap', padding: '8px 10px', borderRadius: 8, background: arkmeTheme.base, border: `1px solid ${arkmeTheme.borderSoft}` }}>
          {pendingAskArko.prompt}
        </div>
        {pendingAskArko.hasExistingDraft && (
          <div style={{ fontSize: 12, color: arkmeTheme.danger }}>
            {tr('当前 Arko 输入框中已有未发送草稿或附件。为避免误合并，可选择保留原草稿并复制提问，或清空原草稿与附件后填入。')}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" style={miniAppPlayerStyles.secondaryButton} onClick={onCancel}>
            {tr('取消')}
          </button>
          {pendingAskArko.hasExistingDraft && (
            <button type="button" style={miniAppPlayerStyles.secondaryButton} onClick={onCopyAndPreserve}>
              {tr('保留原草稿并复制')}
            </button>
          )}
          <button type="button" style={miniAppPlayerStyles.primaryButton} onClick={onPrefill}>
            {pendingAskArko.hasExistingDraft ? tr('清空草稿并填入') : tr('填入 Arko 输入框')}
          </button>
        </div>
      </div>
    </div>
  )
}
