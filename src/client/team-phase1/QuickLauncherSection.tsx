// PARITY_SPEC: docs/feature-parity/team-scene-templates-and-shortcuts.md
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { PushPin } from '@phosphor-icons/react/dist/icons/PushPin'
import { ClockCounterClockwise } from '@phosphor-icons/react/dist/icons/ClockCounterClockwise'
import { UsersThree } from '@phosphor-icons/react/dist/icons/UsersThree'
import { Compass } from '@phosphor-icons/react/dist/icons/Compass'
import { resolveSceneThemeTokens, type RecentMiniAppItem, type UserShortcutPin } from '../../team-phase1-contract.js'
import type { ArkmeTeam } from '../../types.js'
import { callArkme } from '../api.js'
import { arkmeAuthStore } from '../auth-store.js'
import { arkmeTheme as theme } from '../arkme-theme.js'
import { openDocsTarget } from '../docs-open.js'
import { tr, useArkmeLocale } from '../locale.js'
import { arkmeUi } from '../ui-controller.js'
import { openShortcutPinTarget, readShortcutPinsState, subscribeShortcutPins } from './team-shortcut-pins-store.js'

interface LauncherItem {
  id: string
  category: 'pin' | 'recent' | 'team' | 'module'
  title: string
  subtitle: string
  accentHex?: string
  action(): void
}

const SYSTEM_MODULE_ITEMS: Array<{ id: string; title: string; subtitle: string; run(): void }> = [
  { id: 'team', title: '团队空间 / 样板橱窗', subtitle: '切换家庭、工作团队或试看官方样板', run: () => arkmeUi.showTeamHub() },
  { id: 'conversations', title: '对话', subtitle: '回到 Arko 与消息列表', run: () => arkmeUi.activateConversationsTab() },
  { id: 'recordings', title: '录音', subtitle: '查看录音与转写', run: () => arkmeUi.showRecordings() },
  { id: 'calendar', title: '日历', subtitle: '打开个人日程', run: () => arkmeUi.showCalendar() },
  { id: 'docs', title: '文档', subtitle: '打开个人与团队文档', run: () => { void openDocsTarget({}) } },
  { id: 'contacts', title: '联系人', subtitle: '查看好友、群聊与团队', run: () => arkmeUi.showContacts() },
  { id: 'world', title: '世界', subtitle: '浏览动态与团队主页', run: () => arkmeUi.showWorld() },
  { id: 'explore', title: '探索', subtitle: '个人画像与实体关系', run: () => arkmeUi.showExplore('profile') },
  { id: 'extensions', title: '市集', subtitle: '发现小程序与扩展', run: () => arkmeUi.showExtensions() },
]

export function QuickLauncherSection({
  query,
  onSelect,
}: {
  query: string
  onSelect(): void
}) {
  useArkmeLocale()
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot)
  const accountKey = auth.auth?.status === 'authenticated' ? `${auth.auth.environment}:${auth.auth.userId}` : ''
  const pinsState = useSyncExternalStore(
    subscribeShortcutPins,
    () => readShortcutPinsState(accountKey),
    () => readShortcutPinsState(accountKey),
  )
  const [teams, setTeams] = useState<ArkmeTeam[]>([])
  const [recents, setRecents] = useState<RecentMiniAppItem[]>([])
  const [activeIndex, setActiveIndex] = useState(0)

  useEffect(() => {
    if (!accountKey) { setTeams([]); setRecents([]); return }
    const controller = new AbortController()
    void callArkme<ArkmeTeam[]>('team.app.teams', { expectedAccountKey: accountKey }, controller.signal)
      .then(list => { if (!controller.signal.aborted && Array.isArray(list)) setTeams(list) })
      .catch(() => undefined)
    void callArkme<{ items?: RecentMiniAppItem[] }>('miniapps.recent.list', { expectedAccountKey: accountKey, limit: 12 }, controller.signal)
      .then(res => { if (!controller.signal.aborted && Array.isArray(res?.items)) setRecents(res.items) })
      .catch(() => undefined)
    return () => controller.abort()
  }, [accountKey])

  const items = useMemo<LauncherItem[]>(() => {
    const q = query.trim().toLowerCase()
    const matches = (title: string, sub: string) =>
      q === '' || title.toLowerCase().includes(q) || sub.toLowerCase().includes(q)
    const out: LauncherItem[] = []

    for (const pin of pinsState.items) {
      const sub = pin.team_name ? `${pin.team_name} · ${tr('已钉选')}` : tr('左栏钉选')
      if (!matches(pin.title, sub)) continue
      const tokens = resolveSceneThemeTokens(pin.team_scene)
      out.push({
        id: `pin:${pin.id}`,
        category: 'pin',
        title: pin.title,
        subtitle: sub,
        ...(pin.team_jotmo_id || pin.team_id ? { accentHex: tokens.accentHex } : {}),
        action: () => { openShortcutPinTarget(pin as UserShortcutPin, accountKey); onSelect() },
      })
    }
    for (const recent of recents) {
      const teamName = recent.publisher_team_name || (recent.last_team_id ? `团队 #${recent.last_team_id}` : '')
      const sub = [teamName, recent.last_page ? `/${recent.last_page}` : '', tr('最近使用')].filter(Boolean).join(' · ')
      if (!matches(recent.name, sub)) continue
      out.push({
        id: `recent:${recent.extension_id}`,
        category: 'recent',
        title: recent.name,
        subtitle: sub,
        action: () => {
          arkmeUi.openMiniApp({
            extensionId: recent.extension_id,
            accountKey,
            launchSource: 'command_palette',
            ...(teamName ? { teamLabel: teamName } : {}),
            ...(recent.last_team_id ? { launchTeamHint: { teamId: recent.last_team_id } } : {}),
            ...(recent.last_page ? { launchParams: { page: recent.last_page } } : {}),
          })
          onSelect()
        },
      })
    }
    for (const team of teams) {
      const tokens = resolveSceneThemeTokens(team.scene)
      const sub = `${tokens.label} · @${team.jotmoId}`
      if (!matches(team.name, sub)) continue
      out.push({
        id: `team:${team.teamRef}`,
        category: 'team',
        title: team.name,
        subtitle: sub,
        accentHex: tokens.accentHex,
        action: () => { arkmeUi.showTeamHub({ tab: 'space', teamJotmoId: team.jotmoId }); onSelect() },
      })
    }
    for (const mod of SYSTEM_MODULE_ITEMS) {
      if (!matches(tr(mod.title), tr(mod.subtitle))) continue
      out.push({
        id: `mod:${mod.id}`,
        category: 'module',
        title: tr(mod.title),
        subtitle: tr(mod.subtitle),
        action: () => { mod.run(); onSelect() },
      })
    }
    return out.slice(0, q === '' ? 8 : 12)
  }, [accountKey, onSelect, pinsState.items, query, recents, teams])

  useEffect(() => { setActiveIndex(0) }, [query, items.length])

  useEffect(() => {
    if (typeof document === 'undefined' || items.length === 0) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      const inputFocused = Boolean(document.activeElement?.hasAttribute('data-arkme-quick-launcher-input'))
      if (!inputFocused) return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex(i => (i + 1) % items.length)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex(i => (i - 1 + items.length) % items.length)
      } else if (event.key === 'Enter') {
        const current = items[activeIndex]
        if (current) {
          event.preventDefault()
          current.action()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [activeIndex, items])

  if (items.length === 0) return null

  return (
    <section
      data-arkme-quick-launcher="true"
      aria-label={tr('快捷直达')}
      style={{ display: 'grid', gap: 6, marginBottom: 14 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0, fontSize: 12.5, fontWeight: 600, color: theme.secondary }}>{tr('快捷直达（⌘K）')}</h3>
        <span style={{ fontSize: 11, color: theme.caption }}>{tr('↑↓ 选择 · Enter 直达')}</span>
      </div>
      <div role="listbox" aria-label={tr('快捷启动结果')} style={{ display: 'grid', gap: 3 }}>
        {items.map((item, idx) => {
          const active = idx === activeIndex
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={active}
              data-arkme-launcher-item={item.id}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={item.action}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                padding: '7px 10px',
                borderRadius: 9,
                border: 0,
                background: active ? theme.active : 'transparent',
                color: theme.text,
                font: 'inherit',
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              <span style={{ color: item.accentHex ?? theme.secondary, display: 'inline-flex', flex: 'none' }}>
                {item.category === 'pin' ? <PushPin size={15} weight="fill" aria-hidden />
                  : item.category === 'recent' ? <ClockCounterClockwise size={15} aria-hidden />
                  : item.category === 'team' ? <UsersThree size={15} weight="duotone" aria-hidden />
                  : <Compass size={15} aria-hidden />}
              </span>
              <span style={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <strong style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.title}</strong>
                <span style={{ fontSize: 11.5, color: theme.secondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.subtitle}</span>
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
