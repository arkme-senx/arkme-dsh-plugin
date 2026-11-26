import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { AccountModelsPanel } from './AccountModelsPanel.js'
import { ModelHubPanel, type ModelHubPanelExternalModal, type ModelHubPanelSummary } from './ModelHubPanel.js'
import { arkmeAuthStore } from './auth-store.js'
import { isArkmeWebRuntimeMode } from './desktop-engine-store.js'
import { callArkme } from './api.js'
import { formatAiPoints, type ArkmeAiPointsAccount } from '../ai-points.js'
import { tr, useArkmeLocale } from './locale.js'
import { ARKME_HARNESS_EMBED_PATH, HARNESS_MODELS_SETTINGS_QUERY } from '../harness-embed-contract.js'

export type ModelSettingsTab = 'hub' | 'official' | 'custom' | 'preferences' | 'usage'

type PrimaryModelTab = 'hub' | 'preferences' | 'usage'

const PRIMARY_TABS: readonly (readonly [PrimaryModelTab, string])[] = [
  ['hub', '模型广场'],
  ['preferences', '场景偏好'],
  ['usage', '用量与额度'],
]

function normalizePrimaryTab(initial: ModelSettingsTab): PrimaryModelTab {
  if (initial === 'preferences') return 'preferences'
  if (initial === 'usage') return 'usage'
  return 'hub'
}

export function ArkmeModelSettings({
  initialTab = 'hub',
  onOpenUsageAndPoints,
}: {
  initialTab?: ModelSettingsTab
  onOpenUsageAndPoints?: () => void
}) {
  useArkmeLocale()
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot).auth
  if (auth?.status !== 'authenticated' || auth.userId === undefined) return <p>{tr('登录后查看模型设置')}</p>
  const scope = `${auth.environment}:${auth.userId}`
  return (
    <ModelSettings
      key={`${scope}:${initialTab}`}
      scope={scope}
      initialTab={initialTab}
      {...(onOpenUsageAndPoints ? { onOpenUsageAndPoints } : {})}
    />
  )
}

function OfficialPointsQuotaCard({
  scope,
  active,
  onOpenUsageAndPoints,
}: {
  scope: string
  active: boolean
  onOpenUsageAndPoints?: () => void
}) {
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<
    | { status: 'idle' | 'loading' | 'error' }
    | { status: 'ready'; value: ArkmeAiPointsAccount }
  >({ status: 'idle' })

  useEffect(() => {
    if (!active) return
    let mounted = true
    const controller = new AbortController()
    setState({ status: 'loading' })
    void callArkme<ArkmeAiPointsAccount>('account.points.query', { expectedAccountScope: scope }, controller.signal)
      .then(value => {
        if (!mounted) return
        if (value && value.accountScope === scope) {
          setState({ status: 'ready', value })
        } else {
          setState({ status: 'error' })
        }
      })
      .catch(() => {
        if (mounted) setState({ status: 'error' })
      })
    return () => {
      mounted = false
      controller.abort()
    }
  }, [scope, active, revision])

  return (
    <section className="arkme-model-official-points-card" data-official-points-card="">
      <div className="arkme-model-official-points-head">
        <div>
          <h3>{tr('即我官方 AI 额度')}</h3>
          <p className="arkme-model-official-points-sub">
            {tr('模型广场中标注「官方积分」的模型统一消耗此处额度；下方统计你自有 API Key 的 Token 用量。')}
          </p>
        </div>
        {onOpenUsageAndPoints && (
          <button
            type="button"
            className="arkme-model-official-points-link"
            data-open-usage-and-points=""
            onClick={onOpenUsageAndPoints}
          >
            {tr('积分明细与充值 ›')}
          </button>
        )}
      </div>

      <div className="arkme-model-official-points-body">
        {state.status === 'ready' ? (
          <>
            <strong className="arkme-model-official-points-value">
              {formatAiPoints(state.value.availablePoints)} {tr('积分')}
            </strong>
            <span className="arkme-model-official-points-breakdown">
              {tr('赠送 {v0} 积分 · 充值 {v1} 积分', {
                v0: formatAiPoints(state.value.grantedPoints),
                v1: formatAiPoints(state.value.purchasedPoints),
              })}
            </span>
          </>
        ) : state.status === 'error' ? (
          <span className="arkme-model-official-points-muted">
            {tr('暂时无法读取官方额度')}{' '}
            <button type="button" onClick={() => setRevision(v => v + 1)}>
              {tr('重试')}
            </button>
          </span>
        ) : (
          <span className="arkme-model-official-points-muted">{tr('读取官方额度中…')}</span>
        )}
      </div>
    </section>
  )
}

function ModelSettings({
  scope,
  initialTab,
  onOpenUsageAndPoints,
}: {
  scope: string
  initialTab: ModelSettingsTab
  onOpenUsageAndPoints?: () => void
}) {
  const id = useId()
  const webMode = isArkmeWebRuntimeMode()
  const [tab, setTab] = useState<PrimaryModelTab>(() => normalizePrimaryTab(initialTab))
  const [accountVisited, setAccountVisited] = useState(
    initialTab === 'preferences' || initialTab === 'usage' || initialTab === 'custom',
  )
  const [nativeExpanded, setNativeExpanded] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [summary, setSummary] = useState<ModelHubPanelSummary>({
    connectedPlatforms: 0,
    totalPlatforms: 0,
    customCount: 0,
  })
  const [externalModal, setExternalModal] = useState<ModelHubPanelExternalModal | undefined>(() => (
    initialTab === 'custom' ? { kind: 'custom', seq: 1 } : undefined
  ))
  const moreWrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!moreMenuOpen) return
    const handleOutside = (event: MouseEvent) => {
      if (moreWrapRef.current && !moreWrapRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false)
      }
    }
    const handleKey = (event: KeyboardEvent | globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setMoreMenuOpen(false)
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('keydown', handleKey)
    }
  }, [moreMenuOpen])

  const choose = (next: PrimaryModelTab) => {
    setTab(next)
    if (next !== 'hub') setAccountVisited(true)
  }

  const openMoreModal = (kind: 'platforms' | 'custom') => {
    setMoreMenuOpen(false)
    if (kind === 'custom') setAccountVisited(true)
    setExternalModal(prev => ({ kind, seq: (prev?.seq ?? 0) + 1 }))
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const tabs = PRIMARY_TABS.map(([value]) => value)
    const next = event.key === 'Home'
      ? tabs[0]!
      : event.key === 'End'
        ? tabs[tabs.length - 1]!
        : tabs[(tabs.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]!
    choose(next)
    document.getElementById(`${id}-${next}`)?.focus()
  }

  const panelIdFor = (value: PrimaryModelTab) => `${id}-${value}-panel`

  const legacyCustomContent = (
    <div className="arkme-model-settings-legacy-custom">
      {accountVisited && <AccountModelsPanel scope={scope} tab="custom" />}
      <details
        className="arkme-model-settings-native-disclosure"
        open={nativeExpanded}
        onToggle={event => {
          if (event.currentTarget.open) setNativeExpanded(true)
        }}
      >
        <summary>{tr('高级 / 本机模型配置')}</summary>
        {webMode ? (
          <div
            data-arkme-web-native-models-hint="true"
            style={{
              padding: '12px 14px',
              borderRadius: 10,
              border: '1px solid var(--dsw-alias-border-l2)',
              background: 'var(--dsw-alias-bg-layer-1)',
              fontSize: 13,
              lineHeight: '20px',
              color: 'var(--dsw-alias-label-secondary)',
            }}
          >
            <p style={{ margin: 0 }}>{tr('本机高级模型连接器需在即我桌面端（DSH 引擎）中配置；上方账号级自提供模型与使用偏好在云端网页版可直接管理。')}</p>
            <a
              href="https://jiwo.cc/download"
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: 'inline-block',
                marginTop: 8,
                color: 'var(--dsw-alias-state-business-primary)',
                fontWeight: 500,
                textDecoration: 'none',
              }}
            >
              {tr('下载即我桌面端 →')}
            </a>
          </div>
        ) : (
          <>
            <p className="arkme-model-settings-scope">
              {tr('本机高级配置 · 保留原有提供方与密钥；需要跨场景使用时，请在上方绑定本机连接器。')}
            </p>
            {nativeExpanded && (
              <iframe
                title={tr('自提供模型配置')}
                src={`${ARKME_HARNESS_EMBED_PATH}?arkme-harness-embed=1&${HARNESS_MODELS_SETTINGS_QUERY}=1`}
                data-arkme-account-scope={scope}
                className="arkme-model-settings-frame"
              />
            )}
          </>
        )}
      </details>
    </div>
  )

  return (
    <section className="arkme-model-settings" data-arkme-settings-page="models">
      <div className="arkme-model-settings-top-row">
        <div>
          <h2>{tr('AI 模型')}</h2>
          <p className="arkme-model-settings-intro">
            {tr('浏览全品类模型与官方积分支持，按需绑定自有 API Key 并管理扣减顺序')}
          </p>
        </div>

        <div className="arkme-model-hub-more-wrap" ref={moreWrapRef}>
          <button
            type="button"
            className="arkme-model-hub-more-btn"
            aria-label={tr('更多')}
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
            data-model-settings-more=""
            onClick={() => setMoreMenuOpen(open => !open)}
          >
            ···
          </button>
          {moreMenuOpen && (
            <div role="menu" className="arkme-model-hub-more-menu">
              <button
                type="button"
                role="menuitem"
                data-model-settings-menu-platforms=""
                onClick={() => openMoreModal('platforms')}
              >
                <span>{tr('平台与厂商密钥')}</span>
                <span className="arkme-model-hub-more-meta">
                  {summary.totalPlatforms > 0
                    ? tr('已连 {v0}/{v1}', { v0: summary.connectedPlatforms, v1: summary.totalPlatforms })
                    : ''}
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-model-settings-menu-custom=""
                onClick={() => openMoreModal('custom')}
              >
                <span>{tr('自定义模型')}</span>
                <span className="arkme-model-hub-more-meta">
                  {summary.customCount > 0 ? `${summary.customCount}` : ''}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      <div role="tablist" aria-label={tr('AI 模型视图')} className="arkme-model-settings-tabs">
        {PRIMARY_TABS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={`${id}-${value}`}
            aria-controls={panelIdFor(value)}
            aria-selected={tab === value}
            tabIndex={tab === value ? 0 : -1}
            onKeyDown={onKeyDown}
            onClick={() => choose(value)}
          >
            {tr(label)}
          </button>
        ))}
      </div>

      {/* Single persistent ModelHubPanel instance: keeps catalog synced and powers top-right "···" modals from any tab */}
      <div
        role="tabpanel"
        id={tab === 'preferences' ? panelIdFor('preferences') : panelIdFor('hub')}
        aria-labelledby={tab === 'preferences' ? `${id}-preferences` : `${id}-hub`}
        className="arkme-model-settings-hub"
      >
        <ModelHubPanel
          scope={scope}
          activeSection={tab === 'hub' ? 'square' : tab === 'preferences' ? 'preferences' : 'none'}
          initialFilter={initialTab === 'official' ? 'official' : 'all'}
          hideMoreMenu
          {...(externalModal ? { externalModal } : {})}
          extraCustomContent={legacyCustomContent}
          onSummaryChange={setSummary}
        />
      </div>

      <div
        role="tabpanel"
        id={`${id}-account-preferences-panel`}
        aria-labelledby={`${id}-preferences`}
        hidden={tab !== 'preferences'}
        className="arkme-model-settings-account"
        style={{ marginTop: 18 }}
      >
        {accountVisited && <AccountModelsPanel scope={scope} tab="preferences" />}
      </div>

      <div
        role="tabpanel"
        id={panelIdFor('usage')}
        aria-labelledby={`${id}-usage`}
        hidden={tab !== 'usage'}
        className="arkme-model-settings-account"
      >
        <OfficialPointsQuotaCard
          scope={scope}
          active={tab === 'usage'}
          {...(onOpenUsageAndPoints ? { onOpenUsageAndPoints } : {})}
        />
        {accountVisited && <AccountModelsPanel scope={scope} tab="usage" />}
      </div>
    </section>
  )
}
