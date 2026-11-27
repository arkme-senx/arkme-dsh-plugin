import { ArrowCounterClockwise } from '@phosphor-icons/react/dist/icons/ArrowCounterClockwise'
import { Check } from '@phosphor-icons/react/dist/icons/Check'
import { Globe } from '@phosphor-icons/react/dist/icons/Globe'
import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { Moon } from '@phosphor-icons/react/dist/icons/Moon'
import { Palette } from '@phosphor-icons/react/dist/icons/Palette'
import { ShareNetwork } from '@phosphor-icons/react/dist/icons/ShareNetwork'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { Sun } from '@phosphor-icons/react/dist/icons/Sun'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import {
  APPEARANCE_FONTS,
  APPEARANCE_PRESETS,
  DEFAULT_APPEARANCE_THEME,
  DEFAULT_MESSAGE_CARD_LAYOUT,
  applyMessageCardShape,
  appearanceThemeFeatureTags,
  detectMessageCardPreset,
  detectMessageCardShape,
  messageCardLayoutFromPreset,
  validateAppearanceTheme,
  validateMessageCardLayout,
  type AppearanceBorderStyle,
  type AppearanceColorPair,
  type AppearanceGradient,
  type AppearanceListStyle,
  type AppearanceTheme,
  type AppearanceWallpaperPattern,
  type MessageCardLayout,
  type MessageCardLayoutPreset,
  type MessageCardShapePreset,
} from '../appearance-theme.js'
import type {
  ArkmeAppearanceThemeMarketItem,
  ArkmeAppearanceThemeMarketPage,
} from '../types.js'
import { callArkme } from './api.js'
import {
  arkmeAppearanceThemeStore,
  useArkmeAppearanceTheme,
  type DesktopFontScale,
  type DesktopLayoutComfort,
} from './appearance-theme-store.js'
import {
  ArkmeThemeShareDialog,
  DesktopThemeMiniPreview,
} from './ArkmeThemePreviewCard.js'
import { arkoWorkroomsStore, useArkoWorkrooms } from './arko-workrooms-store.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeUi } from './ui-controller.js'

const styles: Record<string, CSSProperties> = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 16,
    color: arkmeTheme.text,
  },
  heroCard: {
    padding: '16px 18px',
    borderRadius: 14,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.elevated,
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
  },
  heroTop: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  tabRow: {
    display: 'inline-flex',
    padding: 3,
    borderRadius: 10,
    background: arkmeTheme.input,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    gap: 3,
  },
  tabBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 30,
    padding: '0 12px',
    border: 0,
    borderRadius: 8,
    background: 'transparent',
    color: arkmeTheme.secondary,
    fontFamily: 'inherit',
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
  tabBtnActive: {
    background: arkmeTheme.elevated,
    color: arkmeTheme.text,
    fontWeight: 650,
    boxShadow: '0 1px 4px rgba(0,0,0,.08)',
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  primaryBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 32,
    padding: '0 13px',
    border: 0,
    borderRadius: 9,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    fontFamily: 'inherit',
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
  accentBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 32,
    padding: '0 13px',
    border: 0,
    borderRadius: 9,
    background: '#5686fe',
    color: '#fff',
    fontFamily: 'inherit',
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
  secondaryBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 32,
    padding: '0 11px',
    border: `1px solid ${arkmeTheme.border}`,
    borderRadius: 9,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    fontFamily: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  presetStrip: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  presetChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 30,
    padding: '0 10px',
    borderRadius: 999,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.border,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    fontFamily: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  section: {
    padding: '14px 16px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.elevated,
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
  },
  sectionTitle: {
    margin: 0,
    fontSize: 13.5,
    fontWeight: 650,
    color: arkmeTheme.text,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  gridTwo: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: 10,
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
    fontSize: 12.5,
  },
  segGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    padding: 2,
    borderRadius: 8,
    background: arkmeTheme.input,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    flexWrap: 'wrap',
  },
  segBtn: {
    height: 26,
    padding: '0 9px',
    border: 0,
    borderRadius: 6,
    background: 'transparent',
    color: arkmeTheme.secondary,
    fontFamily: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
  segBtnActive: {
    background: arkmeTheme.elevated,
    color: arkmeTheme.text,
    fontWeight: 600,
    boxShadow: '0 1px 3px rgba(0,0,0,.08)',
  },
  colorInputWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
  },
  colorPicker: {
    width: 28,
    height: 24,
    padding: 0,
    border: `1px solid ${arkmeTheme.border}`,
    borderRadius: 6,
    background: 'transparent',
    cursor: 'pointer',
  },
  textInput: {
    height: 30,
    padding: '0 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    fontFamily: 'inherit',
    fontSize: 12.5,
  },
  marketGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
    gap: 12,
  },
  marketCard: {
    padding: 12,
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.elevated,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
}

function updatePair(pair: AppearanceColorPair, mode: 'light' | 'dark', hex: string): AppearanceColorPair {
  return mode === 'light' ? { ...pair, light: hex.toUpperCase() } : { ...pair, dark: hex.toUpperCase() }
}

function defaultGradientFromPair(pair: AppearanceColorPair): AppearanceGradient {
  return {
    angle: 135,
    stops: [
      { at: 0, light: pair.light, dark: pair.dark },
      { at: 1, light: '#E6F0FF', dark: '#273552' },
    ],
  }
}

export function ArkmeAppearanceSettings({
  onRequestCloseDialog,
}: {
  onRequestCloseDialog?(): void
}) {
  useArkmeLocale()
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot).auth
  const accountKey = auth?.userId !== undefined ? `${auth.environment}:${String(auth.userId)}` : undefined
  const storeSnap = useArkmeAppearanceTheme(accountKey)
  const workrooms = useArkoWorkrooms(accountKey)
  const conversationsSnap = useSyncExternalStore(
    arkmeChatDirectory.subscribe,
    arkmeChatDirectory.getConversationSnapshot,
    arkmeChatDirectory.getConversationSnapshot,
  )
  const chatTargets = useMemo(() => {
    const scopeMatches = !accountKey || conversationsSnap.accountScope === accountKey
    if (!scopeMatches) return []
    return conversationsSnap.directory.sources
      .filter(source => source.kind === 'private_chat' || source.kind === 'group_chat')
      .map(source => ({
        chatUid: source.canonicalChatSourceKey ?? source.sourceKey ?? source.sourceRef,
        sourceRef: source.sourceRef,
        displayName: source.displayName || source.sourceRef,
        kind: source.kind,
      }))
  }, [accountKey, conversationsSnap.accountScope, conversationsSnap.directory.sources])
  const [selectedOverrideChatUid, setSelectedOverrideChatUid] = useState('')
  const activeOverrideChatUid = chatTargets.some(item => item.chatUid === selectedOverrideChatUid)
    ? selectedOverrideChatUid
    : (chatTargets[0]?.chatUid ?? '')

  const [tab, setTab] = useState<'editor' | 'market'>('editor')
  const [previewMode, setPreviewMode] = useState<'light' | 'dark'>(() =>
    typeof document !== 'undefined' && document.body?.getAttribute('data-ds-dark-theme') === 'dark' ? 'dark' : 'light',
  )
  const [draftTheme, setDraftTheme] = useState<AppearanceTheme>(() => storeSnap.pendingCustomizeTheme ?? storeSnap.theme)
  const [draftLayout, setDraftLayout] = useState<MessageCardLayout>(() => storeSnap.cardLayout)
  const [shareOpen, setShareOpen] = useState(false)
  const [statusNote, setStatusNote] = useState('')

  // Local computer rename state (Phase 4 integration)
  const [desktopNameDraft, setDesktopNameDraft] = useState(() => workrooms.localDesktopName ?? '')
  const [renamingDesktop, setRenamingDesktop] = useState(false)

  // Theme Market state
  const [marketItems, setMarketItems] = useState<ArkmeAppearanceThemeMarketItem[]>([])
  const [marketLoading, setMarketLoading] = useState(false)
  const [marketInitialized, setMarketInitialized] = useState(false)
  const [marketError, setMarketError] = useState('')
  const [marketCursor, setMarketCursor] = useState<{ beforeAt?: number; afterUid?: string; hasMore: boolean }>({ hasMore: false })

  const lastAppliedRef = useRef({ theme: storeSnap.theme, cardLayout: storeSnap.cardLayout })

  useEffect(() => {
    const staged = arkmeAppearanceThemeStore.consumeCustomizeTheme()
    if (staged) {
      setDraftTheme(staged)
      setTab('editor')
    }
  }, [storeSnap.pendingCustomizeTheme])

  useEffect(() => {
    if (lastAppliedRef.current.theme === storeSnap.theme && lastAppliedRef.current.cardLayout === storeSnap.cardLayout) {
      return
    }
    lastAppliedRef.current = { theme: storeSnap.theme, cardLayout: storeSnap.cardLayout }
    setDraftTheme(storeSnap.theme)
    setDraftLayout(storeSnap.cardLayout)
  }, [storeSnap.theme, storeSnap.cardLayout])

  useEffect(() => {
    if (workrooms.localDesktopName && desktopNameDraft === '') {
      setDesktopNameDraft(workrooms.localDesktopName)
    }
  }, [workrooms.localDesktopName, desktopNameDraft])

  const validated = useMemo(() => validateAppearanceTheme(draftTheme), [draftTheme])
  const hasChanges = useMemo(
    () => JSON.stringify(validated.theme) !== JSON.stringify(storeSnap.theme)
      || JSON.stringify(draftLayout) !== JSON.stringify(storeSnap.cardLayout),
    [validated.theme, storeSnap.theme, draftLayout, storeSnap.cardLayout],
  )

  const loadMarket = useCallback(async (append = false) => {
    setMarketLoading(true)
    setMarketError('')
    try {
      const page = await callArkme<ArkmeAppearanceThemeMarketPage>('appearance.theme.market.query', {
        limit: 20,
        ...(append && marketCursor.beforeAt ? { beforeAt: marketCursor.beforeAt } : {}),
        ...(append && marketCursor.afterUid ? { afterUid: marketCursor.afterUid } : {}),
      })
      setMarketItems(current => append ? [...current, ...page.items] : page.items)
      setMarketCursor({
        hasMore: page.hasMore,
        ...(page.beforeAt ? { beforeAt: page.beforeAt } : {}),
        ...(page.afterUid ? { afterUid: page.afterUid } : {}),
      })
    } catch (caught) {
      setMarketError(caught instanceof Error ? caught.message : tr('无法加载主题市场'))
    } finally {
      setMarketLoading(false)
      setMarketInitialized(true)
    }
  }, [marketCursor.afterUid, marketCursor.beforeAt])

  useEffect(() => {
    if (tab === 'market' && !marketInitialized && !marketLoading) {
      void loadMarket(false)
    }
  }, [tab, marketInitialized, marketLoading, loadMarket])

  const askArkoToDesign = () => {
    onRequestCloseDialog?.()
    arkmeUi.showArkoHome()
    setTimeout(() => {
      document.dispatchEvent(new CustomEvent('arkme:arko-prefill', {
        detail: { text: '帮我设计一套适合桌面端的聊天主题：' },
      }))
    }, 60)
  }

  const applyDraft = () => {
    arkmeAppearanceThemeStore.applyTheme(validated.theme, { cardLayout: draftLayout })
    setStatusNote(tr('已应用主题「{v0}」', { v0: validated.theme.name }))
  }

  const saveDesktopName = async () => {
    const trimmed = desktopNameDraft.trim()
    if (!trimmed || renamingDesktop) return
    setRenamingDesktop(true)
    setStatusNote('')
    try {
      const saved = await arkoWorkroomsStore.renameLocalDesktop(trimmed)
      if (saved) setStatusNote(tr('已将本机电脑名称更新为「{v0}」', { v0: saved }))
    } catch (caught) {
      setStatusNote(caught instanceof Error ? caught.message : tr('修改本机电脑名称失败（请确认本机 DSH 引擎已就绪）'))
    } finally {
      setRenamingDesktop(false)
    }
  }

  const updateListStyle = (patch: Partial<AppearanceListStyle>) => {
    const base: AppearanceListStyle = draftTheme.list ?? {
      rows: 'flat',
      avatar: 'circle',
      density: 'standard',
      pin: 'corner',
      badge: 'trailing',
    }
    setDraftTheme(current => ({ ...current, list: { ...base, ...patch } }))
  }

  const borderLevel = !draftTheme.bubble.border || draftTheme.bubble.border.width <= 0
    ? 'none'
    : draftTheme.bubble.border.width <= 1 ? 'thin' : 'regular'
  const shadowLevel = !draftTheme.bubble.shadow || draftTheme.bubble.shadow.opacity <= 0
    ? 'none'
    : draftTheme.bubble.shadow.opacity <= 0.1 ? 'light' : 'medium'
  const activeCardPreset = detectMessageCardPreset(draftLayout)
  const activeCardShape = detectMessageCardShape(draftLayout)
  const overridesList = Object.values(storeSnap.chatOverrides)

  return <div style={styles.root} data-arkme-owned="appearance-settings">
    <section style={styles.heroCard}>
      <div style={styles.heroTop}>
        <div style={styles.tabRow} role="tablist" aria-label={tr('外观与主题')}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'editor'}
            style={{ ...styles.tabBtn, ...(tab === 'editor' ? styles.tabBtnActive : {}) }}
            onClick={() => setTab('editor')}
          >
            <Palette size={14} />
            <span>{tr('主题与样式定制')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'market'}
            data-arkme-appearance-tab="market"
            style={{ ...styles.tabBtn, ...(tab === 'market' ? styles.tabBtnActive : {}) }}
            onClick={() => setTab('market')}
          >
            <Globe size={14} />
            <span>{tr('主题市场')}</span>
          </button>
        </div>

        <div style={styles.actions}>
          <button type="button" data-arkme-ask-arko-theme="true" style={styles.accentBtn} onClick={askArkoToDesign}>
            <Sparkle size={14} weight="fill" />
            <span>{tr('让 Arko 帮我设计')}</span>
          </button>
          <button type="button" data-arkme-open-theme-share="true" style={styles.secondaryBtn} onClick={() => setShareOpen(true)}>
            <ShareNetwork size={14} />
            <span>{tr('分享 / 导入')}</span>
          </button>
        </div>
      </div>

      {statusNote && <div role="status" style={{ fontSize: 12, color: '#189c52' }}>{statusNote}</div>}

      {tab === 'editor' && <>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>{tr('实时三栏预览 · {v0}', { v0: validated.theme.name })}</strong>
            {validated.adjustments.length > 0 && <span style={{ fontSize: 11.5, color: '#d97706' }}>
              {tr('已自动校正 {v0} 处对比度', { v0: String(validated.adjustments.length) })}
            </span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={styles.segGroup} role="group" aria-label={tr('预览配色模式')}>
              <button
                type="button"
                style={{ ...styles.segBtn, ...(previewMode === 'light' ? styles.segBtnActive : {}) }}
                onClick={() => setPreviewMode('light')}
              >
                <Sun size={12} style={{ verticalAlign: '-2px', marginRight: 3 }} />
                {tr('浅色')}
              </button>
              <button
                type="button"
                style={{ ...styles.segBtn, ...(previewMode === 'dark' ? styles.segBtnActive : {}) }}
                onClick={() => setPreviewMode('dark')}
              >
                <Moon size={12} style={{ verticalAlign: '-2px', marginRight: 3 }} />
                {tr('深色')}
              </button>
            </div>
            {hasChanges && <button type="button" data-arkme-appearance-apply="true" style={styles.primaryBtn} onClick={applyDraft}>
              <Check size={14} weight="bold" />
              <span>{tr('应用修改')}</span>
            </button>}
            {storeSnap.undoSlot && <button type="button" style={styles.secondaryBtn} onClick={() => { arkmeAppearanceThemeStore.undo(); setStatusNote(tr('已撤销上一次主题更改')) }}>
              <ArrowCounterClockwise size={13} />
              <span>{tr('撤销')}</span>
            </button>}
            <button type="button" style={styles.secondaryBtn} onClick={() => { arkmeAppearanceThemeStore.resetToDefault(); setStatusNote(tr('已恢复默认外观')) }}>
              {tr('恢复默认')}
            </button>
          </div>
        </div>

        <DesktopThemeMiniPreview theme={validated.theme} cardLayout={draftLayout} mode={previewMode} />

        <div>
          <div style={{ fontSize: 12, color: arkmeTheme.secondary, marginBottom: 6 }}>{tr('精选色系预设（与 iOS 同源，一键切换）')}</div>
          <div style={styles.presetStrip}>
            {APPEARANCE_PRESETS.map(preset => {
              const active = storeSnap.presetToken === preset.token && !hasChanges
              return <button
                key={preset.token}
                type="button"
                data-arkme-theme-preset={preset.token}
                aria-pressed={active}
                style={{
                  ...styles.presetChip,
                  ...(active ? { borderColor: preset.theme.accent[previewMode], fontWeight: 650 } : {}),
                }}
                onClick={() => {
                  arkmeAppearanceThemeStore.applyPreset(preset.token)
                  setStatusNote(tr('已切换预设「{v0}」', { v0: preset.title }))
                }}
              >
                <span style={{
                  width: 11,
                  height: 11,
                  borderRadius: 999,
                  background: preset.theme.accent[previewMode],
                  display: 'inline-block',
                }} />
                <span>{tr(preset.title)}</span>
              </button>
            })}
          </div>
        </div>
      </>}
    </section>

    {tab === 'editor' ? <>
      {/* 1. 配色与气泡 */}
      <section style={styles.section}>
        <h4 style={styles.sectionTitle}>
          <span>{tr('1. 配色与气泡（当前编辑：{v0}模式）', { v0: previewMode === 'light' ? tr('浅色') : tr('深色') })}</span>
          <input
            type="text"
            aria-label={tr('主题名称')}
            value={draftTheme.name}
            maxLength={24}
            onChange={e => setDraftTheme(curr => ({ ...curr, name: e.target.value }))}
            style={{ ...styles.textInput, width: 150 }}
            placeholder={tr('主题名称')}
          />
        </h4>
        <div style={styles.gridTwo}>
          <label style={styles.row}>
            <span>{tr('主题强调色')}</span>
            <span style={styles.colorInputWrap}>
              <input
                type="color"
                value={draftTheme.accent[previewMode].slice(0, 7)}
                style={styles.colorPicker}
                onChange={e => setDraftTheme(curr => ({ ...curr, accent: updatePair(curr.accent, previewMode, e.target.value) }))}
              />
              <code style={{ fontSize: 11 }}>{draftTheme.accent[previewMode]}</code>
            </span>
          </label>
          <label style={styles.row}>
            <span>{tr('我发出的气泡色')}</span>
            <span style={styles.colorInputWrap}>
              <input
                type="color"
                value={draftTheme.bubble.outgoing.fill[previewMode].slice(0, 7)}
                style={styles.colorPicker}
                onChange={e => setDraftTheme(curr => ({
                  ...curr,
                  bubble: {
                    ...curr.bubble,
                    outgoing: {
                      ...curr.bubble.outgoing,
                      fill: updatePair(curr.bubble.outgoing.fill, previewMode, e.target.value),
                      ...(curr.bubble.outgoing.fill_gradient ? {
                        fill_gradient: {
                          ...curr.bubble.outgoing.fill_gradient,
                          stops: curr.bubble.outgoing.fill_gradient.stops.map((s, idx) =>
                            idx === 0 ? { ...s, [previewMode]: e.target.value.toUpperCase() } : s,
                          ),
                        },
                      } : {}),
                    },
                  },
                }))}
              />
              <button
                type="button"
                style={{ ...styles.segBtn, border: `1px solid ${arkmeTheme.borderSoft}` }}
                onClick={() => setDraftTheme(curr => {
                  const hasGrad = curr.bubble.outgoing.fill_gradient !== undefined
                  const nextOut = { ...curr.bubble.outgoing }
                  if (hasGrad) delete nextOut.fill_gradient
                  else nextOut.fill_gradient = defaultGradientFromPair(curr.bubble.outgoing.fill)
                  return { ...curr, bubble: { ...curr.bubble, outgoing: nextOut } }
                })}
              >
                {draftTheme.bubble.outgoing.fill_gradient ? tr('关闭渐变') : tr('启用渐变')}
              </button>
            </span>
          </label>
          {draftTheme.bubble.outgoing.fill_gradient && <label style={styles.row}>
            <span>{tr('发出气泡渐变尾色 / 角度')}</span>
            <span style={styles.colorInputWrap}>
              <input
                type="color"
                value={(draftTheme.bubble.outgoing.fill_gradient.stops.at(-1)?.[previewMode] ?? '#E6F0FF').slice(0, 7)}
                style={styles.colorPicker}
                onChange={e => setDraftTheme(curr => {
                  const grad = curr.bubble.outgoing.fill_gradient
                  if (!grad) return curr
                  return {
                    ...curr,
                    bubble: {
                      ...curr.bubble,
                      outgoing: {
                        ...curr.bubble.outgoing,
                        fill_gradient: {
                          ...grad,
                          stops: grad.stops.map((s, idx) =>
                            idx === grad.stops.length - 1 ? { ...s, [previewMode]: e.target.value.toUpperCase() } : s,
                          ),
                        },
                      },
                    },
                  }
                })}
              />
              <input
                type="range"
                min={0}
                max={345}
                step={15}
                value={draftTheme.bubble.outgoing.fill_gradient.angle}
                onChange={e => setDraftTheme(curr => {
                  const grad = curr.bubble.outgoing.fill_gradient
                  if (!grad) return curr
                  return {
                    ...curr,
                    bubble: {
                      ...curr.bubble,
                      outgoing: {
                        ...curr.bubble.outgoing,
                        fill_gradient: { ...grad, angle: Number(e.target.value) },
                      },
                    },
                  }
                })}
              />
              <span style={{ fontSize: 11 }}>{`${String(draftTheme.bubble.outgoing.fill_gradient.angle)}°`}</span>
            </span>
          </label>}
          <label style={styles.row}>
            <span>{tr('对方/Arko 气泡色')}</span>
            <span style={styles.colorInputWrap}>
              <input
                type="color"
                value={draftTheme.bubble.incoming.fill[previewMode].slice(0, 7)}
                style={styles.colorPicker}
                onChange={e => setDraftTheme(curr => ({
                  ...curr,
                  bubble: {
                    ...curr.bubble,
                    incoming: {
                      ...curr.bubble.incoming,
                      fill: updatePair(curr.bubble.incoming.fill, previewMode, e.target.value),
                    },
                  },
                }))}
              />
              <code style={{ fontSize: 11 }}>{draftTheme.bubble.incoming.fill[previewMode]}</code>
            </span>
          </label>
        </div>
      </section>

      {/* 2. 页面底色、壁纸与侧边栏 */}
      <section style={styles.section}>
        <h4 style={styles.sectionTitle}>{tr('2. 页面底色、壁纸与侧边栏')}</h4>
        <div style={styles.gridTwo}>
          <div style={styles.row}>
            <span>{tr('自定义工作区底色')}</span>
            <span style={styles.colorInputWrap}>
              <input
                type="checkbox"
                checked={draftTheme.page !== undefined}
                onChange={e => setDraftTheme(curr => {
                  if (!e.target.checked) {
                    const next = { ...curr }
                    delete next.page
                    delete next.surface
                    delete next.page_gradient
                    return next
                  }
                  return { ...curr, page: { light: '#F7F8FC', dark: '#15171C' } }
                })}
              />
              {draftTheme.page && <input
                type="color"
                value={draftTheme.page[previewMode].slice(0, 7)}
                style={styles.colorPicker}
                onChange={e => setDraftTheme(curr => ({
                  ...curr,
                  page: updatePair(curr.page ?? { light: '#F7F8FC', dark: '#15171C' }, previewMode, e.target.value),
                }))}
              />}
            </span>
          </div>
          <div style={styles.row}>
            <span>{tr('自定义侧边栏底色')}</span>
            <span style={styles.colorInputWrap}>
              <input
                type="checkbox"
                checked={draftTheme.sidebar !== undefined}
                onChange={e => setDraftTheme(curr => {
                  if (!e.target.checked) {
                    const next = { ...curr }
                    delete next.sidebar
                    delete next.sidebar_gradient
                    return next
                  }
                  return { ...curr, sidebar: { light: '#F3F5FA', dark: '#181B22' } }
                })}
              />
              {draftTheme.sidebar && <input
                type="color"
                value={draftTheme.sidebar[previewMode].slice(0, 7)}
                style={styles.colorPicker}
                onChange={e => setDraftTheme(curr => ({
                  ...curr,
                  sidebar: updatePair(curr.sidebar ?? { light: '#F3F5FA', dark: '#181B22' }, previewMode, e.target.value),
                }))}
              />}
            </span>
          </div>
        </div>

        <div style={styles.row}>
          <span>{tr('聊天壁纸纹理')}</span>
          <div style={styles.segGroup}>
            {([
              ['none', '无纹理'],
              ['water', '雾蓝水纹'],
              ['leaves', '浅绿叶影'],
              ['paper', '暖白纸纹'],
              ['stars', '暮紫星点'],
            ] as const satisfies readonly [AppearanceWallpaperPattern, string][]).map(([pattern, label]) => (
              <button
                key={pattern}
                type="button"
                style={{ ...styles.segBtn, ...((draftTheme.wallpaper?.pattern ?? 'none') === pattern ? styles.segBtnActive : {}) }}
                onClick={() => setDraftTheme(curr => {
                  if (pattern === 'none') {
                    const next = { ...curr }
                    delete next.wallpaper
                    return next
                  }
                  const defaults: Record<Exclude<AppearanceWallpaperPattern, 'none'>, AppearanceColorPair> = {
                    water: { light: '#EDF6FA', dark: '#162229' },
                    leaves: { light: '#EEF7F1', dark: '#16241C' },
                    paper: { light: '#FAF6EE', dark: '#211E19' },
                    stars: { light: '#F2EFFA', dark: '#1B1826' },
                  }
                  return {
                    ...curr,
                    wallpaper: {
                      pattern,
                      base: curr.wallpaper?.base ?? defaults[pattern],
                    },
                  }
                })}
              >
                {tr(label)}
              </button>
            ))}
          </div>
        </div>

        <div style={styles.gridTwo}>
          <div style={styles.row}>
            <span>{tr('侧边栏行样式')}</span>
            <div style={styles.segGroup}>
              {([['flat', '扁平列表'], ['cards', '卡片式']] as const).map(([val, label]) => (
                <button key={val} type="button" style={{ ...styles.segBtn, ...((draftTheme.list?.rows ?? 'flat') === val ? styles.segBtnActive : {}) }}
                  onClick={() => updateListStyle({ rows: val })}>{tr(label)}</button>
              ))}
            </div>
          </div>
          <div style={styles.row}>
            <span>{tr('列表头像形状')}</span>
            <div style={styles.segGroup}>
              {([['circle', '圆形'], ['rounded', '圆角矩形']] as const).map(([val, label]) => (
                <button key={val} type="button" style={{ ...styles.segBtn, ...((draftTheme.list?.avatar ?? 'circle') === val ? styles.segBtnActive : {}) }}
                  onClick={() => updateListStyle({ avatar: val })}>{tr(label)}</button>
              ))}
            </div>
          </div>
          <div style={styles.row}>
            <span>{tr('会话列表密度')}</span>
            <div style={styles.segGroup}>
              {([['compact', '紧凑'], ['standard', '标准'], ['comfortable', '宽松']] as const).map(([val, label]) => (
                <button key={val} type="button" style={{ ...styles.segBtn, ...((draftTheme.list?.density ?? 'standard') === val ? styles.segBtnActive : {}) }}
                  onClick={() => updateListStyle({ density: val })}>{tr(label)}</button>
              ))}
            </div>
          </div>
          <div style={styles.row}>
            <span>{tr('未读红点位置')}</span>
            <div style={styles.segGroup}>
              {([['trailing', '行尾'], ['avatar', '头像角标']] as const).map(([val, label]) => (
                <button key={val} type="button" style={{ ...styles.segBtn, ...((draftTheme.list?.badge ?? 'trailing') === val ? styles.segBtnActive : {}) }}
                  onClick={() => updateListStyle({ badge: val })}>{tr(label)}</button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 3. 消息气泡形态 & 卡片布局 */}
      <section style={styles.section}>
        <h4 style={styles.sectionTitle}>{tr('3. 气泡形态、边框、阴影与卡片布局')}</h4>
        <div style={styles.gridTwo}>
          <div style={styles.row}>
            <span>{tr('消息布局模式')}</span>
            <div style={styles.segGroup}>
              {([['wrapped', '头像包裹'], ['classic', '经典气泡'], ['stacked', '头像在上']] as const satisfies readonly [MessageCardLayoutPreset, string][]).map(([preset, label]) => (
                <button key={preset} type="button" style={{ ...styles.segBtn, ...(activeCardPreset === preset ? styles.segBtnActive : {}) }}
                  onClick={() => setDraftLayout(messageCardLayoutFromPreset(preset))}>{tr(label)}</button>
              ))}
            </div>
          </div>
          <div style={styles.row}>
            <span>{tr('卡片异形轮廓')}</span>
            <div style={styles.segGroup}>
              {([['round', '圆角'], ['cut', '切角'], ['ticket', '票根'], ['wave', '波浪']] as const satisfies readonly [MessageCardShapePreset, string][]).map(([shape, label]) => (
                <button key={shape} type="button" style={{ ...styles.segBtn, ...(activeCardShape === shape ? styles.segBtnActive : {}) }}
                  onClick={() => setDraftLayout(curr => applyMessageCardShape(curr, shape))}>{tr(label)}</button>
              ))}
            </div>
          </div>
          <label style={styles.row}>
            <span>{tr('气泡圆角：{v0}px', { v0: String(draftTheme.bubble.corner.radius) })}</span>
            <input
              type="range"
              min={0}
              max={24}
              value={draftTheme.bubble.corner.radius}
              onChange={e => {
                const r = Number(e.target.value)
                setDraftTheme(curr => ({
                  ...curr,
                  bubble: { ...curr.bubble, corner: { radius: r, tail: Math.min(curr.bubble.corner.tail, r) } },
                }))
              }}
            />
          </label>
          <label style={styles.row}>
            <span>{tr('气泡不透明度：{v0}%', { v0: String(Math.round(draftLayout.fill.opacity * 100)) })}</span>
            <input
              type="range"
              min={60}
              max={100}
              step={5}
              value={Math.round(draftLayout.fill.opacity * 100)}
              onChange={e => setDraftLayout(curr => ({ ...curr, fill: { opacity: Number(e.target.value) / 100 } }))}
            />
          </label>
          <div style={styles.row}>
            <span>{tr('气泡边框')}</span>
            <div style={styles.segGroup}>
              {([['none', '无'], ['thin', '细'], ['regular', '常规']] as const).map(([lvl, label]) => (
                <button key={lvl} type="button" style={{ ...styles.segBtn, ...(borderLevel === lvl ? styles.segBtnActive : {}) }}
                  onClick={() => setDraftTheme(curr => ({
                    ...curr,
                    bubble: {
                      ...curr.bubble,
                      border: lvl === 'none'
                        ? null
                        : {
                          width: lvl === 'thin' ? 1 : 2,
                          color: curr.bubble.border?.color ?? { light: '#D4DBE6', dark: '#3E4656' },
                          ...(curr.bubble.border?.style ? { style: curr.bubble.border.style } : {}),
                        },
                    },
                  }))}>{tr(label)}</button>
              ))}
              {borderLevel !== 'none' && (['solid', 'dashed', 'dotted'] as const satisfies readonly AppearanceBorderStyle[]).map(st => (
                <button key={st} type="button" style={{ ...styles.segBtn, ...((draftTheme.bubble.border?.style ?? 'solid') === st ? styles.segBtnActive : {}) }}
                  onClick={() => setDraftTheme(curr => curr.bubble.border ? {
                    ...curr,
                    bubble: { ...curr.bubble, border: { ...curr.bubble.border, style: st } },
                  } : curr)}>
                  {st === 'solid' ? tr('实线') : st === 'dashed' ? tr('虚线') : tr('点线')}
                </button>
              ))}
            </div>
          </div>
          <div style={styles.row}>
            <span>{tr('气泡阴影')}</span>
            <div style={styles.segGroup}>
              {([['none', '无'], ['light', '轻'], ['medium', '中']] as const).map(([lvl, label]) => (
                <button key={lvl} type="button" style={{ ...styles.segBtn, ...(shadowLevel === lvl ? styles.segBtnActive : {}) }}
                  onClick={() => setDraftTheme(curr => ({
                    ...curr,
                    bubble: {
                      ...curr.bubble,
                      shadow: lvl === 'none' ? null : lvl === 'light' ? { opacity: 0.08, radius: 4, y: 1 } : { opacity: 0.18, radius: 8, y: 3 },
                    },
                  }))}>{tr(label)}</button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 4. 输入框 & 字体与桌面排布舒适度 */}
      <section style={styles.section}>
        <h4 style={styles.sectionTitle}>{tr('4. 输入框样式、字体与桌面排布')}</h4>
        <div style={styles.gridTwo}>
          <div style={styles.row}>
            <span>{tr('自定义输入框')}</span>
            <span style={styles.colorInputWrap}>
              <input
                type="checkbox"
                checked={draftTheme.composer !== undefined}
                onChange={e => setDraftTheme(curr => {
                  if (!e.target.checked) {
                    const next = { ...curr }
                    delete next.composer
                    return next
                  }
                  return {
                    ...curr,
                    composer: {
                      fill: { light: '#FFFFFF', dark: '#20242C' },
                      send: curr.accent,
                      radius: 14,
                    },
                  }
                })}
              />
              {draftTheme.composer?.fill && <input
                type="color"
                value={draftTheme.composer.fill[previewMode].slice(0, 7)}
                style={styles.colorPicker}
                onChange={e => setDraftTheme(curr => ({
                  ...curr,
                  composer: {
                    ...curr.composer,
                    fill: updatePair(curr.composer?.fill ?? { light: '#FFFFFF', dark: '#20242C' }, previewMode, e.target.value),
                  },
                }))}
              />}
              {draftTheme.composer?.send && <input
                type="color"
                title={tr('发送按钮颜色')}
                value={draftTheme.composer.send[previewMode].slice(0, 7)}
                style={styles.colorPicker}
                onChange={e => setDraftTheme(curr => ({
                  ...curr,
                  composer: {
                    ...curr.composer,
                    send: updatePair(curr.composer?.send ?? curr.accent, previewMode, e.target.value),
                  },
                }))}
              />}
            </span>
          </div>
          <label style={styles.row}>
            <span>{tr('界面字体')}</span>
            <select
              aria-label={tr('界面字体')}
              value={draftTheme.font ?? 'system'}
              style={styles.textInput}
              onChange={e => setDraftTheme(curr => ({ ...curr, font: e.target.value }))}
            >
              {APPEARANCE_FONTS.map(font => (
                <option key={font.family} value={font.family}>{tr(font.label)}</option>
              ))}
            </select>
          </label>
          <div style={styles.row}>
            <span>{tr('桌面阅读字号')}</span>
            <div style={styles.segGroup}>
              {([['small', '小'], ['standard', '标准'], ['large', '大'], ['xlarge', '超大']] as const satisfies readonly [DesktopFontScale, string][]).map(([scale, label]) => (
                <button key={scale} type="button" style={{ ...styles.segBtn, ...(storeSnap.extras.fontScale === scale ? styles.segBtnActive : {}) }}
                  onClick={() => arkmeAppearanceThemeStore.setExtras({ fontScale: scale })}>{tr(label)}</button>
              ))}
            </div>
          </div>
          <div style={styles.row}>
            <span>{tr('桌面排布舒适度')}</span>
            <div style={styles.segGroup}>
              {([['compact', '紧凑'], ['standard', '标准'], ['spacious', '舒展']] as const satisfies readonly [DesktopLayoutComfort, string][]).map(([val, label]) => (
                <button key={val} type="button" style={{ ...styles.segBtn, ...(storeSnap.extras.layoutComfort === val ? styles.segBtnActive : {}) }}
                  onClick={() => arkmeAppearanceThemeStore.setExtras({ layoutComfort: val })}>{tr(label)}</button>
              ))}
            </div>
          </div>
          <div style={styles.row}>
            <span>{tr('自定义世界动态卡片')}</span>
            <span style={styles.colorInputWrap}>
              <input
                type="checkbox"
                aria-label={tr('自定义世界动态卡片')}
                data-arkme-world-card-toggle="true"
                checked={draftTheme.world_card !== undefined}
                onChange={e => setDraftTheme(curr => {
                  if (!e.target.checked) {
                    const next = { ...curr }
                    delete next.world_card
                    return next
                  }
                  return {
                    ...curr,
                    world_card: {
                      fill: { light: '#FFFFFF', dark: '#1F232B' },
                      radius: 16,
                      media_radius: 10,
                      border: { width: 1, color: { light: '#E3E7F0', dark: '#303645' } },
                      shadow: { opacity: 0.08, radius: 6, y: 2 },
                    },
                  }
                })}
              />
              {draftTheme.world_card && <input
                type="color"
                aria-label={tr('世界卡片背景色')}
                value={(draftTheme.world_card.fill?.[previewMode] ?? (previewMode === 'light' ? '#FFFFFF' : '#1F232B')).slice(0, 7)}
                style={styles.colorPicker}
                onChange={e => setDraftTheme(curr => ({
                  ...curr,
                  world_card: {
                    ...curr.world_card,
                    fill: updatePair(curr.world_card?.fill ?? { light: '#FFFFFF', dark: '#1F232B' }, previewMode, e.target.value),
                  },
                }))}
              />}
            </span>
          </div>
          {draftTheme.world_card && <label style={styles.row}>
            <span>{tr('世界卡片圆角：{v0}px', { v0: String(draftTheme.world_card.radius ?? 14) })}</span>
            <input
              type="range"
              aria-label={tr('世界卡片圆角')}
              min={0}
              max={24}
              value={draftTheme.world_card.radius ?? 14}
              onChange={e => {
                const r = Number(e.target.value)
                setDraftTheme(curr => ({
                  ...curr,
                  world_card: {
                    ...curr.world_card,
                    radius: r,
                    media_radius: Math.min(16, Math.max(4, Math.round(r * 0.7))),
                  },
                }))
              }}
            />
          </label>}
        </div>
      </section>

      {/* 5. 单对话主题覆盖管理 */}
      <section style={styles.section} data-arkme-owned="chat-theme-overrides">
        <h4 style={styles.sectionTitle}>{tr('5. 单对话专属主题（{v0} 个）', { v0: String(overridesList.length) })}</h4>
        <div style={{ fontSize: 12, color: arkmeTheme.secondary, lineHeight: '18px' }}>
          {tr('可将当前编辑的主题仅应用到某个特定好友或群聊，不影响其他对话的全局主题。')}
        </div>
        {chatTargets.length > 0 ? <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            aria-label={tr('选择单对话专属主题目标')}
            data-arkme-chat-override-select="true"
            value={activeOverrideChatUid}
            style={{ ...styles.textInput, flex: 1, minWidth: 180 }}
            onChange={e => setSelectedOverrideChatUid(e.target.value)}
          >
            {chatTargets.map(target => (
              <option key={target.chatUid} value={target.chatUid}>
                {`${target.kind === 'group_chat' ? '[群聊] ' : ''}${target.displayName}`}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-arkme-apply-chat-override="true"
            disabled={!activeOverrideChatUid}
            style={styles.secondaryBtn}
            onClick={() => {
              const target = chatTargets.find(item => item.chatUid === activeOverrideChatUid)
              if (!target) return
              arkmeAppearanceThemeStore.applyChatTheme(target.chatUid, validated.theme, target.displayName)
              setStatusNote(tr('已将主题「{v0}」设为「{v1}」的专属主题', { v0: validated.theme.name, v1: target.displayName }))
            }}
          >
            {tr('仅应用到该对话')}
          </button>
        </div> : <div style={{ fontSize: 12, color: arkmeTheme.tertiary }}>
          {tr('登录后加载好友/群聊列表即可为单个对话设置专属主题，也可直接在 Arko 对话中说「把和某人的聊天改成浅绿色」。')}
        </div>}
        {overridesList.length > 0 && <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
          {overridesList.map(item => (
            <div key={item.chatUid} style={styles.row}>
              <span>{`${item.chatName || item.chatUid} · 「${item.theme.name}」`}</span>
              <button type="button" style={styles.secondaryBtn} onClick={() => arkmeAppearanceThemeStore.clearChatTheme(item.chatUid)}>
                {tr('恢复跟随全局')}
              </button>
            </div>
          ))}
        </div>}
      </section>

      {/* 6. 本机电脑显示名称（多电脑 DSH 区分） */}
      <section style={styles.section}>
        <h4 style={styles.sectionTitle}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Laptop size={15} />
            <span>{tr('本机电脑显示名称（多电脑 DSH 识别）')}</span>
          </span>
        </h4>
        <div style={{ fontSize: 12, color: arkmeTheme.secondary, lineHeight: '18px' }}>
          {tr('当你在多台电脑同时登录即我桌面端时，该名称将显示在首页「在哪里进行」与手机端远程电脑列表中。')}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            type="text"
            aria-label={tr('本机电脑显示名称')}
            value={desktopNameDraft}
            onChange={e => setDesktopNameDraft(e.target.value)}
            placeholder={workrooms.localDesktopName || tr('例如：办公室 MacBook Pro')}
            maxLength={48}
            style={{ ...styles.textInput, flex: 1 }}
          />
          <button type="button" disabled={renamingDesktop || !desktopNameDraft.trim()} style={styles.secondaryBtn} onClick={() => { void saveDesktopName() }}>
            {renamingDesktop ? tr('保存中…') : tr('保存名称')}
          </button>
        </div>
      </section>
    </> : (
      /* Theme Market Tab */
      <section style={styles.section} data-arkme-owned="theme-market-panel">
        <div style={styles.heroTop}>
          <div>
            <h4 style={{ margin: 0, fontSize: 14 }}>{tr('即我主题市场（与 iOS & 世界互通）')}</h4>
            <div style={{ fontSize: 12, color: arkmeTheme.secondary, marginTop: 2 }}>
              {tr('发现其他用户或 Arko 设计的主题，一键预览并应用到你的桌面端')}
            </div>
          </div>
          <div style={styles.actions}>
            <button type="button" style={styles.secondaryBtn} onClick={() => { void loadMarket(false) }}>
              {marketLoading ? tr('刷新中…') : tr('刷新')}
            </button>
            <button type="button" style={styles.primaryBtn} onClick={() => setShareOpen(true)}>
              <Globe size={13} />
              <span>{tr('上架我的主题')}</span>
            </button>
          </div>
        </div>

        {marketError && <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '8px 10px', borderRadius: 8, background: 'color-mix(in srgb, #d93a40 8%, transparent)', fontSize: 12, color: '#d93a40' }}>
          <span>{marketError}</span>
          <button type="button" data-arkme-theme-market-retry="true" style={styles.secondaryBtn} onClick={() => { void loadMarket(false) }}>
            {tr('重试')}
          </button>
        </div>}

        {!marketLoading && marketItems.length === 0 && !marketError && (
          <div style={{ textAlign: 'center', padding: '28px 0', fontSize: 12.5, color: arkmeTheme.tertiary }}>
            {tr('主题市场暂无公开主题，点击右上角「上架我的主题」成为首位分享者')}
          </div>
        )}

        <div style={styles.marketGrid}>
          {marketItems.map(item => {
            const parsedTheme = validateAppearanceTheme(item.theme).theme
            const parsedLayout = item.cardLayout ? validateMessageCardLayout(item.cardLayout) : undefined
            const applied = arkmeAppearanceThemeStore.isThemeApplied(parsedTheme)
            const tags = appearanceThemeFeatureTags(parsedTheme, parsedLayout)
            const isOwner = auth?.userId !== undefined && item.author.userId === auth.userId
            return <article key={item.recordUid || item.shareSid} style={styles.marketCard}>
              <DesktopThemeMiniPreview
                theme={parsedTheme}
                {...(parsedLayout ? { cardLayout: parsedLayout } : {})}
                mode={previewMode}
                compact
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <strong style={{ fontSize: 13 }}>{item.name}</strong>
                <span style={{ fontSize: 11, color: arkmeTheme.tertiary }}>{item.author.name}</span>
              </div>
              {item.caption && <div style={{ fontSize: 11.5, color: arkmeTheme.secondary, lineHeight: '16px' }}>{item.caption}</div>}
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {tags.slice(0, 4).map(tag => (
                  <span key={tag} style={{ fontSize: 10.5, padding: '1px 6px', borderRadius: 5, background: arkmeTheme.input, color: arkmeTheme.secondary }}>{tr(tag)}</span>
                ))}
              </div>
              <div style={styles.actions}>
                <button
                  type="button"
                  style={applied ? styles.secondaryBtn : styles.primaryBtn}
                  onClick={() => {
                    arkmeAppearanceThemeStore.applyTheme(parsedTheme, parsedLayout ? { cardLayout: parsedLayout } : undefined)
                    setStatusNote(tr('已应用市场主题「{v0}」', { v0: parsedTheme.name }))
                  }}
                >
                  {applied ? tr('使用中') : tr('一键应用')}
                </button>
                <button
                  type="button"
                  style={styles.secondaryBtn}
                  onClick={() => {
                    setDraftTheme(parsedTheme)
                    if (parsedLayout) setDraftLayout(parsedLayout)
                    setTab('editor')
                  }}
                >
                  {tr('微调')}
                </button>
                {isOwner && item.recordUid && <button
                  type="button"
                  aria-label={tr('下架主题')}
                  style={{ ...styles.secondaryBtn, color: '#d93a40' }}
                  onClick={() => {
                    void callArkme('appearance.theme.market.unpublish', { recordUid: item.recordUid }).then(() => {
                      setMarketItems(curr => curr.filter(row => row.recordUid !== item.recordUid))
                      setStatusNote(tr('已下架主题「{v0}」', { v0: item.name }))
                    })
                  }}
                >
                  <Trash size={12} />
                </button>}
              </div>
            </article>
          })}
        </div>

        {marketCursor.hasMore && <div style={{ display: 'flex', justifyContent: 'center' }}>
          <button type="button" disabled={marketLoading} style={styles.secondaryBtn} onClick={() => { void loadMarket(true) }}>
            {marketLoading ? tr('加载中…') : tr('加载更多主题')}
          </button>
        </div>}
      </section>
    )}

    {shareOpen && <ArkmeThemeShareDialog
      theme={validated.theme}
      cardLayout={draftLayout}
      onClose={() => setShareOpen(false)}
    />}
  </div>
}
