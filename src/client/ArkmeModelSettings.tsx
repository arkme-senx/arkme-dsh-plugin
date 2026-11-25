import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { AccountModelsPanel } from './AccountModelsPanel.js'
import { ModelHubPanel, type ModelHubPanelExternalModal, type ModelHubPanelSummary } from './ModelHubPanel.js'
import { arkmeAuthStore } from './auth-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { ARKME_HARNESS_EMBED_PATH, HARNESS_MODELS_SETTINGS_QUERY } from '../harness-embed-contract.js'

export type ModelSettingsTab = 'hub' | 'official' | 'custom' | 'preferences' | 'usage'

type PrimaryModelTab = 'hub' | 'preferences' | 'usage'

const PRIMARY_TABS: readonly (readonly [PrimaryModelTab, string])[] = [
  ['hub', '模型广场'],
  ['preferences', '场景偏好'],
  ['usage', '用量'],
]

function normalizePrimaryTab(initial: ModelSettingsTab): PrimaryModelTab {
  if (initial === 'preferences') return 'preferences'
  if (initial === 'usage') return 'usage'
  return 'hub'
}

export function ArkmeModelSettings({ initialTab = 'hub' }: { initialTab?: ModelSettingsTab }) {
  useArkmeLocale()
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot).auth
  if (auth?.status !== 'authenticated' || auth.userId === undefined) return <p>{tr('登录后查看模型设置')}</p>
  const scope = `${auth.environment}:${auth.userId}`
  return <ModelSettings key={`${scope}:${initialTab}`} scope={scope} initialTab={initialTab} />
}

function ModelSettings({ scope, initialTab }: { scope: string; initialTab: ModelSettingsTab }) {
  const id = useId()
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
                <span>{tr('云平台密钥')}</span>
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
        {accountVisited && <AccountModelsPanel scope={scope} tab="usage" />}
      </div>
    </section>
  )
}
