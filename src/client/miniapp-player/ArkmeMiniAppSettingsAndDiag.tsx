import { arkmeTheme } from '../arkme-theme.js'
import { tr } from '../locale.js'
import type {
  ArkmeMiniAppNotificationRule,
  ArkmeMiniAppNotificationRulesResult,
} from '../../miniapp-notification-contract.js'
import type { MiniAppAuditIssue } from '../../miniapps/audit.js'
import type { DesktopMiniAppSessionSummary } from '../../miniapps/desktop-runtime.js'
import {
  MiniAppTeamRangeControls,
  type MiniAppTeamRangeControlsProps,
} from './ArkmeMiniAppConsentOverlays.js'
import { ArkmeMiniAppSingleCacheCard } from '../ArkmeMiniAppCachePanel.js'
import {
  SCOPE_LABELS,
  formatNextFireLabel,
  formatRuleScheduleSummary,
  isConversationRangeGrantScope,
  isRoomRangeGrantScope,
  isTeamRangeGrantScope,
  miniAppPlayerStyles,
  type MiniAppDiagEntry,
  type SelectedGrantEntry,
} from './miniapp-player-helpers.js'

export interface ArkmeMiniAppSettingsPanelProps {
  activeSession: DesktopMiniAppSessionSummary
  isWindow: boolean
  grantError: string
  grantBusy: boolean
  selectedGrants: Record<string, SelectedGrantEntry>
  hasTeamRangeScope: boolean
  settingsTeamDirty: boolean
  hasIncompleteTeamSelection: boolean
  declaresActivityWrite: boolean
  declaresNotification: boolean
  isPublishedMiniApp: boolean
  rulesLoading: boolean
  rulesError: string
  rulesData: ArkmeMiniAppNotificationRulesResult | undefined
  ruleBusyKey: string | undefined
  teamControlsProps: Omit<MiniAppTeamRangeControlsProps, 'perm' | 'state' | 'inSettings'>
  onCloseSettings: () => void
  onTogglePermission: (scope: string, enabled: boolean) => void
  onSaveTeams: () => void
  onReloadRules: () => void
  onToggleRule: (rule: ArkmeMiniAppNotificationRule, enabled: boolean) => void
  onDeleteRule: (rule: ArkmeMiniAppNotificationRule) => void
  onCacheCleared?: () => void
}

export function ArkmeMiniAppSettingsPanel({
  activeSession,
  isWindow,
  grantError,
  grantBusy,
  selectedGrants,
  hasTeamRangeScope,
  settingsTeamDirty,
  hasIncompleteTeamSelection,
  declaresActivityWrite,
  declaresNotification,
  isPublishedMiniApp,
  rulesLoading,
  rulesError,
  rulesData,
  ruleBusyKey,
  teamControlsProps,
  onCloseSettings,
  onTogglePermission,
  onSaveTeams,
  onReloadRules,
  onToggleRule,
  onDeleteRule,
  onCacheCleared,
}: ArkmeMiniAppSettingsPanelProps) {
  return (
    <div
      data-miniapp-settings-panel="true"
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 8,
        display: 'flex',
        flexDirection: 'column',
        background: arkmeTheme.base,
        overflowY: 'auto',
        padding: '16px 16px 20px',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ fontSize: 14, fontWeight: 650, color: arkmeTheme.text }}>{tr('权限与通知设置')}</div>
        {isWindow && (
          <button
            type="button"
            data-miniapp-settings-done="true"
            style={miniAppPlayerStyles.actionBtn}
            onClick={onCloseSettings}
          >
            {tr('完成')}
          </button>
        )}
      </div>
      {grantError !== '' && (
        <div role="alert" style={{ padding: '8px 10px', borderRadius: 8, background: arkmeTheme.dangerSoft, color: arkmeTheme.danger, fontSize: 12 }}>
          {grantError}
        </div>
      )}
      {activeSession.permissions.map((perm) => {
        const info = SCOPE_LABELS[perm.scope] ?? { title: perm.scope }
        const isTeamScope = isTeamRangeGrantScope(perm.scope)
        const existingGrant = activeSession.grantedPermissions.find((g) => g.scope === perm.scope)
        const granted = existingGrant !== undefined
        const state: SelectedGrantEntry = selectedGrants[perm.scope] ?? {
          enabled: granted,
          range: isConversationRangeGrantScope(perm.scope)
            ? 'conversation'
            : isRoomRangeGrantScope(perm.scope)
              ? 'room'
              : isTeamScope
                ? (existingGrant?.range === 'all' ? 'all' : 'selected_teams')
                : 'all',
        }
        const checked = isTeamScope ? (perm.required || state.enabled) : granted
        return (
          <div key={perm.scope} style={miniAppPlayerStyles.consentCard}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: info.highRisk ? arkmeTheme.danger : arkmeTheme.text }}>
                <input
                  type="checkbox"
                  data-miniapp-settings-scope={perm.scope}
                  checked={checked}
                  disabled={perm.required || grantBusy}
                  onChange={(e) => onTogglePermission(perm.scope, e.target.checked)}
                />
                <span>{tr(info.title)}</span>
                {info.officialExclusive && (
                  <span
                    data-miniapp-official-scope-badge="true"
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: arkmeTheme.infoSoft,
                      color: arkmeTheme.info,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {tr('官方专属')}
                  </span>
                )}
              </label>
              <span style={{ fontSize: 11, color: checked ? arkmeTheme.success : arkmeTheme.caption }}>
                {perm.required ? tr('必需') : checked ? tr('已开启') : tr('已关闭')}
              </span>
            </div>
            {perm.reason && (
              <div style={{ fontSize: 12, color: arkmeTheme.secondary, paddingLeft: 22 }}>{perm.reason}</div>
            )}
            {info.disclosure && (
              <div style={{ fontSize: 11, color: info.highRisk ? arkmeTheme.danger : arkmeTheme.caption, paddingLeft: 22, lineHeight: '16px' }}>{tr(info.disclosure)}</div>
            )}
            {isTeamScope && checked && (
              <MiniAppTeamRangeControls {...teamControlsProps} perm={perm} state={state} inSettings />
            )}
          </div>
        )
      })}
      {hasTeamRangeScope && settingsTeamDirty && (
        <button
          type="button"
          data-miniapp-settings-save-teams="true"
          disabled={grantBusy || hasIncompleteTeamSelection}
          onClick={onSaveTeams}
          style={{
            height: 34,
            borderRadius: 8,
            border: 0,
            background: arkmeTheme.primaryAction,
            color: arkmeTheme.onPrimaryAction,
            opacity: grantBusy || hasIncompleteTeamSelection ? 0.55 : 1,
            font: 'inherit',
            fontSize: 12,
            fontWeight: 600,
            cursor: grantBusy || hasIncompleteTeamSelection ? 'not-allowed' : 'pointer',
          }}
        >
          {grantBusy ? tr('保存中…') : tr('保存团队授权范围')}
        </button>
      )}
      {!declaresActivityWrite && (
        <div
          data-miniapp-capability-unadapted="activity_semantic_v1"
          style={{
            ...miniAppPlayerStyles.consentCard,
            opacity: 0.78,
            background: arkmeTheme.subtle,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: arkmeTheme.secondary }}>
              {tr('记录应用内活动足迹')}
            </span>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '1px 7px',
                borderRadius: 999,
                background: arkmeTheme.layer2,
                border: `1px solid ${arkmeTheme.borderSoft}`,
                fontSize: 10,
                lineHeight: '16px',
                fontWeight: 500,
                color: arkmeTheme.caption,
              }}
            >
              {tr('暂未适配')}
            </span>
          </div>
          <div style={{ fontSize: 11, color: arkmeTheme.caption, lineHeight: '16px' }}>
            {tr('当前版本未接入应用内操作明细，仅记录打开、关闭与停留时长')}
          </div>
        </div>
      )}
      {activeSession.platformCapabilities && activeSession.platformCapabilities.length > 0 && (
        <div style={{ ...miniAppPlayerStyles.consentCard, gap: 8 }} data-miniapp-platform-capabilities="true">
          <div style={{ fontSize: 13, fontWeight: 650, color: arkmeTheme.text }}>
            {tr('平台能力支持')}
          </div>
          {activeSession.platformCapabilities.map((cap) => {
            const supported = cap.status === 'supported'
            return (
              <div
                key={cap.capability_id}
                data-miniapp-platform-capability={cap.capability_id}
                data-miniapp-platform-capability-status={cap.status}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                  padding: '6px 8px',
                  borderRadius: 8,
                  background: arkmeTheme.base,
                  border: `1px solid ${arkmeTheme.borderSoft}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: supported ? arkmeTheme.text : arkmeTheme.secondary }}>
                    {cap.title}
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 500, color: supported ? arkmeTheme.success : arkmeTheme.caption }}>
                    {supported ? `✓ ${tr('已支持')}` : `○ ${tr('暂未适配')}`}
                  </span>
                </div>
                {!supported && cap.user_missing_hint && (
                  <div style={{ fontSize: 11, color: arkmeTheme.caption, lineHeight: '16px' }}>
                    {cap.user_missing_hint}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
      <ArkmeMiniAppSingleCacheCard
        extensionId={activeSession.extensionId}
        isPublishedMiniApp={isPublishedMiniApp}
        strictIsolated={activeSession.privacyTier === 'strict_isolated'}
        {...(onCacheCleared ? { onCacheCleared } : {})}
      />
      {declaresNotification && (
        <div style={{ ...miniAppPlayerStyles.consentCard, gap: 8 }} data-miniapp-notification-rules="true">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 650, color: arkmeTheme.text }}>{tr('通知提醒规则')}</span>
            {rulesData && (
              <span style={{ fontSize: 11, color: arkmeTheme.secondary }}>
                {tr('今日已发 {v0}/{v1} 条', { v0: String(rulesData.dailySentToday), v1: String(rulesData.dailyQuota) })}
              </span>
            )}
          </div>
          {!isPublishedMiniApp ? (
            <div style={{ fontSize: 12, color: arkmeTheme.caption }}>
              {tr('本地未上架预览模式的提醒规则仅保存在当前会话内存；私有上架后可跨端管理云端提醒规则。')}
            </div>
          ) : rulesLoading && !rulesData ? (
            <div style={{ fontSize: 12, color: arkmeTheme.caption }}>{tr('正在加载提醒规则…')}</div>
          ) : rulesError !== '' ? (
            <div style={{ fontSize: 12, color: arkmeTheme.danger }}>
              {rulesError}{' '}
              <button type="button" style={miniAppPlayerStyles.actionBtn} onClick={onReloadRules}>{tr('重试')}</button>
            </div>
          ) : !rulesData || rulesData.rules.length === 0 ? (
            <div style={{ fontSize: 12, color: arkmeTheme.caption }}>{tr('暂无云端定时提醒规则')}</div>
          ) : (
            rulesData.rules.map((rule) => (
              <div
                key={`${rule.installationId}:${rule.ruleKey}`}
                data-miniapp-rule-key={rule.ruleKey}
                style={{
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: `1px solid ${arkmeTheme.borderSoft}`,
                  background: arkmeTheme.base,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <strong style={{ fontSize: 12, color: arkmeTheme.text }}>{rule.title}</strong>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      disabled={ruleBusyKey === rule.ruleKey}
                      style={miniAppPlayerStyles.actionBtn}
                      onClick={() => onToggleRule(rule, !rule.enabled)}
                    >
                      {rule.enabled ? tr('暂停') : tr('开启')}
                    </button>
                    <button
                      type="button"
                      disabled={ruleBusyKey === rule.ruleKey}
                      style={{ ...miniAppPlayerStyles.actionBtn, color: arkmeTheme.danger }}
                      onClick={() => onDeleteRule(rule)}
                    >
                      {tr('删除')}
                    </button>
                  </div>
                </div>
                <div style={{ fontSize: 11, color: arkmeTheme.secondary }}>
                  {formatRuleScheduleSummary(rule)}
                  {rule.enabled && rule.nextFireAtMillis > 0 ? ` · ${tr('下次提醒')}：${formatNextFireLabel(rule.nextFireAtMillis)}` : !rule.enabled ? ` · ${tr('已暂停')}` : ''}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}

export interface ArkmeMiniAppAuditAndDiagFooterProps {
  diagOpen: boolean
  drawerTab: 'audit' | 'diag'
  liveAuditSummary: {
    score: number
    errors: MiniAppAuditIssue[]
    warnings: MiniAppAuditIssue[]
    infos: MiniAppAuditIssue[]
    repairPrompt: string
  }
  diagEntries: MiniAppDiagEntry[]
  failCount: number
  highlightOverflow: boolean
  strictIsolated: boolean
  onToggleAuditTab: () => void
  onToggleDiagTab: () => void
  onToggleOpen: () => void
  onToggleHighlightOverflow: (checked: boolean) => void
  onRerunAudit: () => void
  onCopyAuditSummary: () => void
  onRepairWithArko: () => void
}

export function ArkmeMiniAppAuditAndDiagFooter({
  diagOpen,
  drawerTab,
  liveAuditSummary,
  diagEntries,
  failCount,
  highlightOverflow,
  strictIsolated,
  onToggleAuditTab,
  onToggleDiagTab,
  onToggleOpen,
  onToggleHighlightOverflow,
  onRerunAudit,
  onCopyAuditSummary,
  onRepairWithArko,
}: ArkmeMiniAppAuditAndDiagFooterProps) {
  const auditProblemCount = liveAuditSummary.errors.length + liveAuditSummary.warnings.length
  return (
    <footer style={miniAppPlayerStyles.diagFooter} data-miniapp-audit-drawer="true">
      <div style={{ ...miniAppPlayerStyles.diagHeader, cursor: 'default' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            data-miniapp-drawer-tab="audit"
            onClick={onToggleAuditTab}
            style={{
              height: 24,
              padding: '0 8px',
              borderRadius: 6,
              border: `1px solid ${diagOpen && drawerTab === 'audit' ? arkmeTheme.accent : arkmeTheme.borderSoft}`,
              background: diagOpen && drawerTab === 'audit' ? arkmeTheme.accentSoft : 'transparent',
              color: diagOpen && drawerTab === 'audit' ? arkmeTheme.accent : arkmeTheme.text,
              font: 'inherit',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {tr('体验体检')} · {liveAuditSummary.score}/100
            {auditProblemCount > 0 && (
              <span style={{ color: liveAuditSummary.errors.length > 0 ? arkmeTheme.danger : arkmeTheme.warning, marginLeft: 4 }}>
                ({auditProblemCount})
              </span>
            )}
          </button>
          <button
            type="button"
            data-miniapp-drawer-tab="diag"
            onClick={onToggleDiagTab}
            style={{
              height: 24,
              padding: '0 8px',
              borderRadius: 6,
              border: `1px solid ${diagOpen && drawerTab === 'diag' ? arkmeTheme.accent : arkmeTheme.borderSoft}`,
              background: diagOpen && drawerTab === 'diag' ? arkmeTheme.accentSoft : 'transparent',
              color: diagOpen && drawerTab === 'diag' ? arkmeTheme.accent : arkmeTheme.secondary,
              font: 'inherit',
              fontSize: 11,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {tr('接口诊断')} · {diagEntries.length}
            {failCount > 0 && (
              <span style={{ color: arkmeTheme.danger, fontWeight: 600, marginLeft: 4 }}>
                ({failCount})
              </span>
            )}
          </button>
        </div>
        <button
          type="button"
          onClick={onToggleOpen}
          style={{
            border: 0,
            background: 'transparent',
            color: arkmeTheme.secondary,
            font: 'inherit',
            fontSize: 11,
            cursor: 'pointer',
          }}
        >
          {diagOpen ? tr('收起') : tr('展开')}
        </button>
      </div>
      {diagOpen && drawerTab === 'audit' && (
        <div
          data-miniapp-audit-panel="true"
          style={{
            maxHeight: 220,
            overflowY: 'auto',
            padding: '6px 12px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            fontSize: 11,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, color: arkmeTheme.secondary, cursor: 'pointer' }}>
              <input
                type="checkbox"
                data-miniapp-highlight-overflow="true"
                checked={highlightOverflow}
                onChange={(e) => onToggleHighlightOverflow(e.target.checked)}
              />
              <span>{tr('高亮横向溢出节点')}</span>
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                data-miniapp-audit-rerun="true"
                style={{ ...miniAppPlayerStyles.actionBtn, height: 22, fontSize: 10, padding: '0 7px' }}
                onClick={onRerunAudit}
              >
                {tr('重新体检')}
              </button>
              <button
                type="button"
                data-miniapp-audit-copy="true"
                style={{ ...miniAppPlayerStyles.actionBtn, height: 22, fontSize: 10, padding: '0 7px' }}
                onClick={onCopyAuditSummary}
              >
                {tr('复制摘要')}
              </button>
              {!strictIsolated && (
                <button
                  type="button"
                  data-miniapp-audit-repair="true"
                  style={{
                    ...miniAppPlayerStyles.actionBtn,
                    height: 22,
                    fontSize: 10,
                    padding: '0 8px',
                    border: `1px solid ${arkmeTheme.accent}`,
                    color: arkmeTheme.accent,
                    fontWeight: 600,
                  }}
                  onClick={onRepairWithArko}
                >
                  {tr('一键让 Arko 修')}
                </button>
              )}
            </div>
          </div>
          {liveAuditSummary.errors.length === 0 && liveAuditSummary.warnings.length === 0 && liveAuditSummary.infos.length === 0 ? (
            <div style={{ color: arkmeTheme.success, fontWeight: 500 }}>
              ✓ {tr('当前视口与主题下实时体验体检全部通过')}
            </div>
          ) : (
            <>
              {liveAuditSummary.errors.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ fontWeight: 600, color: arkmeTheme.danger }}>
                    ● {tr('严重')} ({liveAuditSummary.errors.length})
                  </div>
                  {liveAuditSummary.errors.map((item, idx) => (
                    <div key={`err-${idx}-${item.code}`} style={{ color: arkmeTheme.text, lineHeight: '16px', paddingLeft: 10 }}>
                      [{item.code}] {item.message}
                    </div>
                  ))}
                </div>
              )}
              {liveAuditSummary.warnings.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ fontWeight: 600, color: arkmeTheme.warning }}>
                    ● {tr('体验与契约建议')} ({liveAuditSummary.warnings.length})
                  </div>
                  {liveAuditSummary.warnings.map((item, idx) => (
                    <div key={`warn-${idx}-${item.code}`} style={{ color: arkmeTheme.text, lineHeight: '16px', paddingLeft: 10 }}>
                      [{item.code}] {item.message}
                    </div>
                  ))}
                </div>
              )}
              {liveAuditSummary.infos.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ fontWeight: 600, color: arkmeTheme.accent }}>
                    ● {tr('平台能力可升级')} ({liveAuditSummary.infos.length})
                  </div>
                  {liveAuditSummary.infos.map((item, idx) => (
                    <div key={`info-${idx}-${item.code}`} style={{ color: arkmeTheme.secondary, lineHeight: '16px', paddingLeft: 10 }}>
                      {item.message}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
      {diagOpen && drawerTab === 'diag' && (
        <div style={miniAppPlayerStyles.diagList}>
          {diagEntries.length === 0 ? (
            <div style={{ color: arkmeTheme.caption }}>{tr('暂无 window.mp.* 接口调用记录')}</div>
          ) : (
            diagEntries.map((item) => (
              <div key={item.id} style={miniAppPlayerStyles.diagRow}>
                <span style={{ flex: 'none', fontWeight: 700, color: item.ok ? arkmeTheme.success : arkmeTheme.danger }}>
                  {item.ok ? 'OK' : 'ERR'}
                </span>
                <span style={{ flex: 1, minWidth: 0, wordBreak: 'break-all' }}>
                  {item.method}
                  {!item.ok && item.code ? ` [${item.code}]` : ''}
                  {!item.ok && item.message ? ` ${item.message}` : ''}
                </span>
                <span style={{ flex: 'none', color: arkmeTheme.caption }}>{item.durationMs}ms</span>
              </div>
            ))
          )}
        </div>
      )}
    </footer>
  )
}
