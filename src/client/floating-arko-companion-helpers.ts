// Lightweight pure helpers split out from ArkmeFloatingArkoCompanion so MiniApp windows
// do not eagerly pull in the ~900KB floating companion bundle on initial frame boot.
import { useSyncExternalStore } from 'react'

let mountedMiniAppOverlayCount = 0
const miniAppOverlayListeners = new Set<() => void>()

export function trackDesktopMiniAppOverlayMount(): () => void {
  mountedMiniAppOverlayCount += 1
  miniAppOverlayListeners.forEach(fn => fn())
  return () => {
    mountedMiniAppOverlayCount = Math.max(0, mountedMiniAppOverlayCount - 1)
    miniAppOverlayListeners.forEach(fn => fn())
  }
}

export function useDesktopMiniAppOverlayOpen(): boolean {
  return useSyncExternalStore(
    listener => {
      miniAppOverlayListeners.add(listener)
      return () => { miniAppOverlayListeners.delete(listener) }
    },
    () => mountedMiniAppOverlayCount > 0,
    () => false,
  )
}

export function buildDesktopCompanionScreenContext(input: {
  surface: 'main' | 'miniapp' | 'quick-window'
  webMode: boolean
  mode?: string | undefined
  title?: string | undefined
  targetId?: string | undefined
  targetName?: string | undefined
  pageId?: string | undefined
  route?: string | undefined
  renderMode?: 'dom' | 'hybrid' | 'canvas_game' | undefined
  summary?: string | undefined
  modalSummary?: string | undefined
  visibleActions?: readonly string[] | undefined
  stateSnapshot?: Record<string, string> | undefined
  semanticCardHint?: string | undefined
  recentSignals?: readonly string[] | undefined
  isPuzzle?: boolean | undefined
}): Record<string, unknown> {
  const domain = input.webMode ? 'web' : 'desktop'
  const route = (input.route || '').trim() || (
    input.surface === 'miniapp'
      ? `/miniapp/${input.targetId || 'unknown'}`
      : input.surface === 'quick-window'
        ? '/desktop/quick-arko'
        : `/desktop/${input.mode || 'workspace'}`
  )
  const pageId = (input.pageId || '').trim() || (
    input.surface === 'miniapp'
      ? `desktop:miniapp:${input.targetId || 'unknown'}`
      : `${domain}:${input.surface}:${input.mode || 'workspace'}`
  )
  const summary = (input.summary || '').trim() || (
    input.surface === 'miniapp'
      ? `正在桌面端使用即我小程序「${input.targetName || input.title || '小程序'}」`
      : input.surface === 'quick-window'
        ? '通过桌面端全局快捷键唤起的 Arko 随身快捷窗'
        : `正在使用即我客户端（当前模块：${input.mode || '工作区'}）`
  )
  const visibleActions = (input.visibleActions ?? []).filter((a) => typeof a === 'string' && a.trim() !== '').slice(0, 24)
  const recentSignals = (input.recentSignals ?? []).filter((s) => typeof s === 'string' && s.trim() !== '').slice(0, 8)
  const modalSummary = (input.modalSummary || '').trim()
  const semanticCardHint = (input.semanticCardHint || '').trim()
  return {
    domain,
    target_id: input.targetId || input.surface,
    target_name: input.targetName || input.title || '即我客户端',
    page_id: pageId,
    route,
    title: input.title || input.targetName || '即我客户端',
    render_mode: input.renderMode || (input.surface === 'miniapp' ? 'hybrid' : 'dom'),
    screen_summary: summary,
    ...(modalSummary ? { modal_summary: modalSummary } : {}),
    ...(visibleActions.length > 0 ? { visible_actions: visibleActions } : {}),
    ...(input.stateSnapshot && Object.keys(input.stateSnapshot).length > 0
      ? { state_snapshot: input.stateSnapshot }
      : {}),
    ...(semanticCardHint ? { semantic_card_hint: semanticCardHint } : {}),
    ...(recentSignals.length > 0 ? { recent_signals: recentSignals } : {}),
    ...(input.isPuzzle === true ? { is_puzzle: true } : {}),
  }
}
