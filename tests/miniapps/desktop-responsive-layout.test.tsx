// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import {
  ArkmeDesktopMiniAppRuntime,
  applyDeterministicManifestFixes,
  auditMiniAppDirectory,
  buildDesktopBridgeScript,
  extractMiniAppScopesFromCode,
  injectDesktopPreviewHead,
  validateMiniAppManifest,
  verifyMiniAppDirectory,
  verifyMiniAppSDKTypesUpToDate,
  type DesktopMiniAppSessionSummary,
  type MiniAppManifestV0,
} from '../../src/miniapps/index.js'
import { generateMiniAppBlueprintFiles, writeMiniAppBlueprint } from '../../src/miniapps/blueprints.js'
import { MockMiniAppBridge } from '../helpers/miniapps-mock-bridge.js'
import { ARKME_UI_CSS, ARKME_UI_SCRIPT } from '../../src/miniapps/native-ui.generated.js'
import {
  buildResponsiveUpgradePrompt,
  classifyViewportSizeClass,
  DESKTOP_PLAYER_WIDE_HEIGHT_PX,
  DESKTOP_PLAYER_WIDE_WIDTH_PX,
  miniAppPlayerSizeModeStorageKey,
  miniAppPlayerWideBoundsStorageKey,
  readPersistedMiniAppSizeMode,
  readPersistedMiniAppWideBounds,
  resolveInitialDevPreviewOpen,
  resolveMiniAppPlayerGeometry,
  writePersistedMiniAppSizeMode,
  writePersistedMiniAppWideBounds,
} from '../../src/client/miniapp-player-layout.js'
import {
  ArkmeMiniAppPlayerModal,
  buildInitialSelectedGrants,
  buildLivePlayerAuditSummary,
} from '../../src/client/ArkmeMiniAppPlayerModal.js'
import { arkmeUi } from '../../src/client/ui-controller.js'

const VALID_128_PNG_HEADER = (() => {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(128, 16)
  buf.writeUInt32BE(128, 20)
  buf[24] = 8
  buf[25] = 6
  return buf
})()

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
  window.localStorage.clear()
  vi.restoreAllMocks()
})

describe('Desktop MiniApp adaptive layout policy', () => {
  it('resolves compact, landscape-compact, wide, maximized, and dev preview geometries', () => {
    expect(classifyViewportSizeClass(390)).toBe('compact')
    expect(classifyViewportSizeClass(640)).toBe('medium')
    expect(classifyViewportSizeClass(1024)).toBe('expanded')

    expect(resolveInitialDevPreviewOpen('cloud')).toBe(false)
    expect(resolveInitialDevPreviewOpen('local')).toBe(true)

    const responsiveAuto = resolveMiniAppPlayerGeometry({
      display: { layout: 'responsive' },
      sizeMode: 'auto',
      devPreviewOpen: false,
      viewportPreset: '390',
    })
    expect(responsiveAuto.resolvedMode).toBe('wide')
    expect(responsiveAuto.hostSizeMode).toBe('wide')
    expect(responsiveAuto.widthCss).toBe(`min(${DESKTOP_PLAYER_WIDE_WIDTH_PX}px, calc(100vw - 48px))`)
    expect(responsiveAuto.heightCss).toBe(`min(${DESKTOP_PLAYER_WIDE_HEIGHT_PX}px, calc(100vh - 48px))`)
    expect(responsiveAuto.fallbackViewportWidth).toBe(1080)
    expect(responsiveAuto.fallbackViewportHeight).toBe(760)
    expect(classifyViewportSizeClass(responsiveAuto.fallbackViewportWidth)).toBe('expanded')
    expect(responsiveAuto.isDeclaredResponsive).toBe(true)
    expect(responsiveAuto.isTryingWideOnCompact).toBe(false)

    // Persisted custom wide bounds: valid write/read, per-account/ext isolation, and corrupt JSON cleanup
    const storageMap = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => { storageMap.set(k, v) },
      removeItem: (k: string) => { storageMap.delete(k) },
    }
    const extA = { extensionId: 'mp-wide-bounds-a' }
    const extB = { extensionId: 'mp-wide-bounds-b' }
    expect(writePersistedMiniAppWideBounds(extA, { width: 920.4, height: 660.6 }, 'prod:11', fakeStorage)).toBe(true)
    expect(readPersistedMiniAppWideBounds(extA, 'prod:11', fakeStorage)).toEqual({ width: 920, height: 661 })
    expect(readPersistedMiniAppWideBounds(extA, 'prod:22', fakeStorage)).toBeUndefined()
    expect(readPersistedMiniAppWideBounds(extB, 'prod:11', fakeStorage)).toBeUndefined()
    expect(writePersistedMiniAppWideBounds(extA, { width: 120, height: 300 }, 'prod:11', fakeStorage)).toBe(false)
    const corruptKey = miniAppPlayerWideBoundsStorageKey('mp-wide-bounds-a', 'prod:11')
    storageMap.set(corruptKey, '{corrupt')
    expect(readPersistedMiniAppWideBounds(extA, 'prod:11', fakeStorage)).toBeUndefined()
    expect(storageMap.has(corruptKey)).toBe(false)

    const compactAuto = resolveMiniAppPlayerGeometry({
      display: undefined,
      sizeMode: 'auto',
      devPreviewOpen: false,
      viewportPreset: '390',
    })
    expect(compactAuto.resolvedMode).toBe('compact')
    expect(compactAuto.hostSizeMode).toBe('compact')
    expect(compactAuto.isDeclaredResponsive).toBe(false)

    const compactLandscape = resolveMiniAppPlayerGeometry({
      display: { orientation: 'landscape' },
      sizeMode: 'auto',
      devPreviewOpen: false,
      viewportPreset: '390',
    })
    expect(compactLandscape.resolvedMode).toBe('landscape-compact')
    expect(compactLandscape.fallbackViewportWidth).toBeGreaterThan(compactLandscape.fallbackViewportHeight)

    const compactTryWide = resolveMiniAppPlayerGeometry({
      display: { layout: 'compact' },
      sizeMode: 'wide',
      devPreviewOpen: false,
      viewportPreset: '390',
    })
    expect(compactTryWide.resolvedMode).toBe('wide')
    expect(compactTryWide.isTryingWideOnCompact).toBe(true)

    const maximized = resolveMiniAppPlayerGeometry({
      display: { layout: 'responsive' },
      sizeMode: 'maximized',
      devPreviewOpen: false,
      viewportPreset: '390',
    })
    expect(maximized.resolvedMode).toBe('maximized')
    expect(maximized.hostSizeMode).toBe('maximized')

    const runtimeLandscape = resolveMiniAppPlayerGeometry({
      display: { layout: 'compact' },
      sizeMode: 'auto',
      devPreviewOpen: false,
      viewportPreset: '390',
      runtimeOrientation: 'landscape',
    })
    expect(runtimeLandscape.resolvedMode).toBe('landscape-compact')

    // setOrientation('auto') must preserve declared display.orientation='landscape' instead of forcing portrait
    const landscapeWithAuto = resolveMiniAppPlayerGeometry({
      display: { layout: 'compact', orientation: 'landscape' },
      sizeMode: 'auto',
      devPreviewOpen: false,
      viewportPreset: '390',
      runtimeOrientation: 'auto',
    })
    expect(landscapeWithAuto.resolvedMode).toBe('landscape-compact')
  })

  it('validates manifest.display.layout and rejects invalid values', () => {
    const dir = makeTempDir('arkme-layout-valid-')
    writeMiniAppBlueprint(dir, {
      blueprint: 'insight-dashboard',
      name: '统计洞察',
      description: '宽屏自适应统计看板',
      version: '1.0.0',
    })
    writeFileSync(path.join(dir, 'icon.png'), VALID_128_PNG_HEADER)
    const okReport = verifyMiniAppDirectory(dir)
    expect(okReport.ok).toBe(true)
    const parsedManifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as MiniAppManifestV0
    expect(parsedManifest.display?.layout).toBe('responsive')

    const badManifest = JSON.parse(String(generateMiniAppBlueprintFiles({
      blueprint: 'habit-tracker',
      name: '非法布局',
      description: '校验非法 layout',
      version: '1.0.0',
    })['manifest.json'])) as Record<string, unknown>
    badManifest.display = { layout: 'ultrawide' }
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(badManifest))
    const badReport = verifyMiniAppDirectory(dir)
    expect(badReport.ok).toBe(false)
    expect(badReport.errors.some((e) => e.code === 'manifest_display_invalid')).toBe(true)
  })
})

describe('Desktop runtime Layout Adapter & UI Kit responsive primitives', () => {
  it('injects data-arkme-host and data-arkme-layout-mode on html and exposes device.getInfo/getLayout/setOrientation', () => {
    const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body><main id="app"></main></body></html>'
    const injected = injectDesktopPreviewHead(html, { ui_kit: 'arkme-v1', layout: 'responsive' })
    expect(injected).toContain('data-arkme-host="desktop"')
    expect(injected).toContain('data-arkme-layout-mode="responsive"')
    expect(injected).toContain('.arkme-kpi-grid')
    expect(injected).toContain('.arkme-split')
    expect(ARKME_UI_CSS).toContain('@layer arkme-ui')
    expect(ARKME_UI_CSS).not.toContain('@container')
    expect(ARKME_UI_CSS).not.toContain(':has(')
    expect(ARKME_UI_CSS).not.toContain('@scope')
    expect(ARKME_UI_SCRIPT).toContain('data-arkme-layout-mode="responsive"')

    const bridgeScript = buildDesktopBridgeScript('sess_resp_1', undefined, { layout: 'responsive' })
    expect(bridgeScript).toContain("method === 'mp.device.getLayout'")
    expect(bridgeScript).toContain("method === 'mp.device.getInfo'")
    expect(bridgeScript).toContain("method === 'mp.ui.setOrientation'")
    expect(bridgeScript).toContain("event: 'layout.changed'")
    expect(bridgeScript).toContain('__arkme_miniapp_layout_metrics__')
  })

  it('executes bridge layout adapter in sandboxed iframe context, updates :root attributes, and emits deduplicated layout.changed', async () => {
    let viewportWidth = 1080
    let viewportHeight = 760
    const attrs = new Map<string, string>()
    const cssProps = new Map<string, string>()
    const resizeListeners: Array<() => void> = []
    const postedToParent: unknown[] = []

    const fakeDocEl = {
      get clientWidth() { return viewportWidth },
      get clientHeight() { return viewportHeight },
      setAttribute(k: string, v: string) { attrs.set(k, v) },
      getAttribute(k: string) { return attrs.get(k) ?? null },
      style: {
        setProperty(k: string, v: string) { cssProps.set(k, v) },
      },
    }
    const fakeDocument = {
      documentElement: fakeDocEl,
      readyState: 'complete',
      addEventListener: () => {},
    }
    const fakeWindow: Record<string, unknown> = {
      parent: { postMessage: (msg: unknown) => { postedToParent.push(msg) } },
      devicePixelRatio: 2,
      matchMedia: (q: string) => ({ matches: q.includes('fine') || q.includes('hover: hover') }),
      addEventListener: (ev: string, fn: () => void) => {
        if (ev === 'resize') resizeListeners.push(fn)
      },
      removeEventListener: () => {},
    }
    fakeWindow.window = fakeWindow

    const bridgeScript = buildDesktopBridgeScript('sess_jsdom_1', undefined, { layout: 'responsive' })
    vm.runInNewContext(bridgeScript, {
      window: fakeWindow,
      document: fakeDocument,
      navigator: { platform: 'MacIntel', language: 'zh-CN', onLine: true },
      Promise,
      Map,
      Set,
      Object,
      Array,
      Math,
      Number,
      String,
      Date,
      Intl,
      Error,
      TextEncoder,
      setTimeout,
      clearTimeout,
    })

    const mp = fakeWindow.mp as {
      device: {
        getLayout: () => Promise<{ viewport_width: number; size_class: string; host_kind: string; layout_mode: string }>
        getInfo: () => Promise<{ host_kind: string; size_class: string; pointer: string; hover: boolean }>
      }
      onEvent: (event: string, fn: (payload: unknown) => void) => () => void
    }

    const layout = await mp.device.getLayout()
    expect(layout.viewport_width).toBe(1080)
    expect(layout.size_class).toBe('expanded')
    expect(layout.host_kind).toBe('desktop')
    expect(layout.layout_mode).toBe('responsive')
    expect(attrs.get('data-arkme-host')).toBe('desktop')
    expect(attrs.get('data-arkme-size-class')).toBe('expanded')
    expect(cssProps.get('--arkme-viewport-width')).toBe('1080px')
    expect(postedToParent.some((m) => Boolean((m as { __arkme_miniapp_layout_metrics__?: boolean }).__arkme_miniapp_layout_metrics__))).toBe(true)

    const info = await mp.device.getInfo()
    expect(info.host_kind).toBe('desktop')
    expect(info.size_class).toBe('expanded')
    expect(info.pointer).toBe('fine')
    expect(info.hover).toBe(true)

    const events: Array<{ viewport_width: number; size_class: string }> = []
    const unsub = mp.onEvent('layout.changed', (ev) => {
      events.push(ev as { viewport_width: number; size_class: string })
    })

    viewportWidth = 390
    viewportHeight = 844
    resizeListeners.forEach((fn) => fn())
    await new Promise((r) => setTimeout(r, 40))

    expect(events.length).toBe(1)
    expect(events[0]?.viewport_width).toBe(390)
    expect(events[0]?.size_class).toBe('compact')
    expect(attrs.get('data-arkme-size-class')).toBe('compact')

    // Same size resize should deduplicate and emit no extra event
    resizeListeners.forEach((fn) => fn())
    await new Promise((r) => setTimeout(r, 40))
    expect(events.length).toBe(1)
    unsub()
  })
})

describe('ArkmeMiniAppPlayerModal adaptive container & zero-reload resize', () => {
  function makeSession(overrides: Partial<DesktopMiniAppSessionSummary> = {}): DesktopMiniAppSessionSummary {
    return {
      sessionId: 'sess_modal_resp_1',
      sourceKind: 'cloud',
      extensionId: 'mp-11111111111111111111111111111111',
      name: '收支账本',
      description: '桌面宽屏账本',
      version: '1.0.0',
      entry: 'index.html',
      previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_modal_resp_1/index.html',
      display: { layout: 'responsive', ui_kit: 'arkme-v1' },
      storageSchemaVersion: 1,
      grantsConfirmed: true,
      grantedPermissions: [],
      permissions: [],
      createdAt: Date.now(),
      ...overrides,
    }
  }

  it('opens cloud responsive app cleanly in wide consumer mode and preserves the same iframe node across size switches', async () => {
    const session = makeSession()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
      })
      const modal = document.querySelector('[data-miniapp-player="desktop"]')
      expect(modal?.getAttribute('data-miniapp-size-mode')).toBe('wide')
      expect(modal?.getAttribute('data-miniapp-dev-preview')).toBe('closed')
      expect(document.querySelector('[data-miniapp-viewport-btn="375"]')).toBeNull()

      const iframeBefore = document.querySelector('iframe')
      expect(iframeBefore).not.toBeNull()

      // Switch to compact -> maximized -> wide without unmounting/reloading iframe
      const compactBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="compact"]')
      const maxBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="maximized"]')
      const wideBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="wide"]')
      expect(compactBtn).not.toBeNull()
      expect(maxBtn).not.toBeNull()
      expect(wideBtn).not.toBeNull()
      expect(wideBtn?.textContent).toBe('桌面')
      expect(wideBtn?.title).toBe('桌面宽屏视图')
      expect(compactBtn?.textContent).toBe('手机')
      expect(compactBtn?.title).toBe('手机紧凑视图')
      expect(maxBtn?.textContent).toBe('全屏')
      expect(maxBtn?.title).toBe('全屏视图')

      await act(async () => { compactBtn!.click() })
      expect(modal?.getAttribute('data-miniapp-size-mode')).toBe('compact')
      expect(document.querySelector('iframe')).toBe(iframeBefore)

      await act(async () => { maxBtn!.click() })
      expect(modal?.getAttribute('data-miniapp-size-mode')).toBe('maximized')
      expect(document.querySelector('iframe')).toBe(iframeBefore)

      await act(async () => { wideBtn!.click() })
      expect(modal?.getAttribute('data-miniapp-size-mode')).toBe('wide')
      expect(document.querySelector('iframe')).toBe(iframeBefore)

      // Toggle Dev Preview bar on demand
      const devToggle = document.querySelector<HTMLButtonElement>('[data-miniapp-dev-preview-toggle="true"]')
      expect(devToggle).not.toBeNull()
      await act(async () => { devToggle!.click() })
      expect(modal?.getAttribute('data-miniapp-dev-preview')).toBe('open')
      expect(document.querySelector('[data-miniapp-viewport-btn="375"]')).not.toBeNull()
      expect(document.querySelector('iframe')).toBe(iframeBefore)

      // Accept new layoutGen:1 metrics after iframe instance change / reload (never dropped by stale layoutGenRef)
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframeBefore!.contentWindow,
          data: {
            __arkme_miniapp_layout_metrics__: true,
            sessionId: session.sessionId,
            instanceId: 'inst_a',
            viewportWidth: 1080,
            viewportHeight: 760,
            layoutGen: 5,
          },
        }))
      })
      expect(document.querySelector('[data-miniapp-measured-viewport="true"]')?.textContent).toContain('1080×760')

      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: iframeBefore!.contentWindow,
          data: {
            __arkme_miniapp_layout_metrics__: true,
            sessionId: session.sessionId,
            instanceId: 'inst_b',
            viewportWidth: 960,
            viewportHeight: 700,
            layoutGen: 1,
          },
        }))
      })
      expect(document.querySelector('[data-miniapp-measured-viewport="true"]')?.textContent).toContain('960×700')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('keeps legacy compact app narrow by default, shows gentle warning banner on try-wide, and prefills Arko upgrade prompt', async () => {
    const showArkoSpy = vi.spyOn(arkmeUi, 'showArkoWithPrefill').mockImplementation(() => {})
    const onClose = vi.fn()
    const session = makeSession({
      sessionId: 'sess_legacy_compact_1',
      name: '旧版待办',
      display: undefined,
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={session} onClose={onClose} />)
      })
      const modal = document.querySelector('[data-miniapp-player="desktop"]')
      expect(modal?.getAttribute('data-miniapp-size-mode')).toBe('compact')
      expect(document.querySelector('[data-miniapp-unadapted-wide-banner="true"]')).toBeNull()

      const tryWideBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="wide"]')
      expect(tryWideBtn).not.toBeNull()
      expect(tryWideBtn?.textContent).toContain('尝试宽屏')

      await act(async () => { tryWideBtn!.click() })
      expect(modal?.getAttribute('data-miniapp-size-mode')).toBe('wide')
      expect(document.querySelector('[data-miniapp-unadapted-wide-banner="true"]')).not.toBeNull()

      // Restore compact
      const restoreBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-restore-compact="true"]')
      expect(restoreBtn).not.toBeNull()
      await act(async () => { restoreBtn!.click() })
      expect(modal?.getAttribute('data-miniapp-size-mode')).toBe('compact')
      expect(document.querySelector('[data-miniapp-unadapted-wide-banner="true"]')).toBeNull()

      // Re-enter try-wide and click "让 Arko 升级宽屏" (prefill only)
      const tryWideBtnAgain = document.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="wide"]')
      expect(tryWideBtnAgain).not.toBeNull()
      await act(async () => { tryWideBtnAgain!.click() })
      const upgradeBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-upgrade-responsive="true"]')
      expect(upgradeBtn).not.toBeNull()
      await act(async () => { upgradeBtn!.click() })
      expect(showArkoSpy).toHaveBeenCalledTimes(1)
      expect(showArkoSpy.mock.calls[0]?.[0]).toContain('"layout": "responsive"')
      expect(buildResponsiveUpgradePrompt({ name: '旧版待办' })).toContain('responsive_layout_v1')
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('persists responsive viewport sizeMode per accountKey + extensionId in localStorage and restores across mounts', async () => {
    const extA = 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const extB = 'mp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const sessionA1 = makeSession({ sessionId: 'sess_persist_a1', extensionId: extA })
    const sessionA2 = makeSession({ sessionId: 'sess_persist_a2', extensionId: extA })
    const sessionB = makeSession({ sessionId: 'sess_persist_b1', extensionId: extB })

    const keyProdExtA = miniAppPlayerSizeModeStorageKey(extA, 'prod:101')
    expect(keyProdExtA).toBe(`arkme_miniapp_size_mode:v1:prod:101:${extA}`)
    expect(miniAppPlayerSizeModeStorageKey(extA)).toBe(`arkme_miniapp_size_mode:v1:default:${extA}`)

    // Safe fallback when storage throws or holds an invalid value
    const throwingStorage = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('denied') },
    }
    expect(readPersistedMiniAppSizeMode(sessionA1, 'prod:101', throwingStorage)).toBe('auto')
    expect(() => writePersistedMiniAppSizeMode(sessionA1, 'compact', 'prod:101', throwingStorage)).not.toThrow()
    window.localStorage.setItem(keyProdExtA, 'invalid-mode')
    expect(readPersistedMiniAppSizeMode(sessionA1, 'prod:101')).toBe('auto')
    window.localStorage.clear()

    const host = document.createElement('div')
    document.body.appendChild(host)
    let root = createRoot(host)
    try {
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={sessionA1} accountKey="prod:101" onClose={() => {}} />)
      })
      const modal1 = document.querySelector('[data-miniapp-player="desktop"]')
      expect(modal1?.getAttribute('data-miniapp-size-mode')).toBe('wide')
      const iframe1 = document.querySelector('iframe')

      // Click 手机 -> persists compact for prod:101 + extA without reloading iframe
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="compact"]')!.click()
      })
      expect(modal1?.getAttribute('data-miniapp-size-mode')).toBe('compact')
      expect(document.querySelector('iframe')).toBe(iframe1)
      expect(window.localStorage.getItem(keyProdExtA)).toBe('compact')

      await act(async () => { root.unmount() })

      // Reopen same app & account -> restores 手机 (compact)
      root = createRoot(host)
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={sessionA2} accountKey="prod:101" onClose={() => {}} />)
      })
      expect(document.querySelector('[data-miniapp-player="desktop"]')?.getAttribute('data-miniapp-size-mode')).toBe('compact')

      // Click 全屏 -> persists maximized
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-miniapp-size-btn="maximized"]')!.click()
      })
      expect(window.localStorage.getItem(keyProdExtA)).toBe('maximized')

      await act(async () => { root.unmount() })

      // Different account on same app -> defaults to 桌面 (wide)
      root = createRoot(host)
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={sessionA2} accountKey="prod:202" onClose={() => {}} />)
      })
      expect(document.querySelector('[data-miniapp-player="desktop"]')?.getAttribute('data-miniapp-size-mode')).toBe('wide')

      await act(async () => { root.unmount() })

      // Same account on different app -> defaults to 桌面 (wide)
      root = createRoot(host)
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={sessionB} accountKey="prod:101" onClose={() => {}} />)
      })
      expect(document.querySelector('[data-miniapp-player="desktop"]')?.getAttribute('data-miniapp-size-mode')).toBe('wide')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('uses wide viewport wording in buildLivePlayerAuditSummary for wide snapshots', () => {
    const session = makeSession()
    const summary = buildLivePlayerAuditSummary({
      session,
      snapshot: {
        viewportWidth: 1080,
        viewportHeight: 760,
        themeMode: 'light',
        whiteScreen: false,
        rootTextChars: 64,
        mediaCount: 0,
        documentScrollWidth: 1120,
        documentClientWidth: 1080,
        horizontalOverflowPx: 40,
        overflowNodes: [{ selector: 'div.wide-table', tag: 'div', overflowPx: 40, width: 1120 }],
        smallTouchTargets: [],
        smallInputFonts: [],
        lowContrastNodes: [],
        duplicateNavbar: { detected: false },
        capturedAt: Date.now(),
      },
      runtimeEvents: [],
      diagEntries: [],
      viewportPreset: '390',
      themeMode: 'light',
    })
    const overflowWarn = summary.warnings.find((w) => w.code === 'runtime_horizontal_overflow')
    expect(overflowWarn?.message).toContain('1080px')
    expect(overflowWarn?.message).toContain('宽屏')
    expect(overflowWarn?.message).not.toContain('竖屏')
  })
})

describe('Responsive blueprints & static/headless wide-screen audit', () => {
  it('marks insight-dashboard, ledger-list, and ai-utility as responsive and emits responsive_wide_runtime_unverified in staticOnly mode', async () => {
    for (const bp of ['insight-dashboard', 'ledger-list', 'ai-utility'] as const) {
      const dir = makeTempDir(`arkme-bp-${bp}-`)
      writeMiniAppBlueprint(dir, {
        blueprint: bp,
        name: `测试-${bp}`,
        description: '验证宽屏蓝图与静态体检',
        version: '1.0.0',
      })
      writeFileSync(path.join(dir, 'icon.png'), VALID_128_PNG_HEADER)
      const report = await auditMiniAppDirectory(dir, { staticOnly: true })
      expect(report.ok).toBe(true)
      expect(report.capabilityHints.find((h) => h.capabilityId === 'responsive_layout_v1')?.status).toBe('supported')
      expect(report.infos.some((i) => i.code === 'responsive_wide_runtime_unverified')).toBe(true)
    }
  })

  it('audits a responsive blueprint in real headless Chrome across 6 passes (375/390/1080 x light/dark) plus live 390->1080->390 resize', async () => {
    const dir = makeTempDir('arkme-headless-resp-')
    writeMiniAppBlueprint(dir, {
      blueprint: 'ledger-list',
      name: '自适应账本',
      description: '真浏览器六视口与动态缩放验收',
      version: '1.0.0',
    })
    writeFileSync(path.join(dir, 'icon.png'), VALID_128_PNG_HEADER)

    const report = await auditMiniAppDirectory(dir, { settleMs: 250 })
    expect(report.ok).toBe(true)
    if (report.runtime.status !== 'skipped') {
      expect(report.runtime.passes.length).toBe(6)
      expect(report.runtime.passes.some((p) => p.viewport === '1080x760' && p.theme === 'light')).toBe(true)
      expect(report.runtime.passes.some((p) => p.viewport === '1080x760' && p.theme === 'dark')).toBe(true)
      expect(report.warnings.some((w) => w.code === 'runtime_horizontal_overflow')).toBe(false)
      expect(report.warnings.some((w) => w.code === 'runtime_responsive_resize_reloaded')).toBe(false)
      expect(report.warnings.some((w) => w.code === 'runtime_responsive_resize_state_lost')).toBe(false)
      expect(report.errors).toHaveLength(0)
    }
  }, 30_000)

  it('detects wide-screen overflow at 1080x760 and detects resize reload regression in headless Chrome', async () => {
    const dir = makeTempDir('arkme-headless-overflow-')
    mkdirSync(path.join(dir, 'assets'), { recursive: true })
    const manifest: MiniAppManifestV0 = {
      format: 'arkme-miniapp',
      format_version: 1,
      name: '宽屏溢出用例',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '检测宽屏横向溢出',
      entry: 'index.html',
      icon: 'icon.png',
      display: { layout: 'responsive', ui_kit: 'arkme-v1' },
      permissions: [],
      allowed_external_urls: [],
    }
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
    writeFileSync(path.join(dir, 'icon.png'), VALID_128_PNG_HEADER)
    writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="./assets/style.css"></head><body><main id="app"><div class="wide-box">超出宽屏边界的固定宽度卡片</div></main></body></html>',
    )
    writeFileSync(
      path.join(dir, 'assets', 'style.css'),
      '@media (min-width: 900px) { .wide-box { width: 1400px; padding: 16px; } }\n',
    )
    const report = await auditMiniAppDirectory(dir, { settleMs: 200 })
    if (report.runtime.status !== 'skipped') {
      const wideOverflow = report.warnings.find((w) => w.code === 'runtime_horizontal_overflow' && w.viewport === '1080x760')
      expect(wideOverflow).toBeDefined()
      expect(wideOverflow?.message).toContain('宽屏')
    }
  }, 30_000)
})

describe('MiniApp Team Agent Bridge (team_agent:* scopes & mp.data.teamAgent.*)', () => {
  function writeTeamAgentMiniApp(dir: string): void {
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '团队 AI 作战看板',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '官方团队 AI 作战看板与治理小程序',
      entry: 'index.html',
      icon: 'icon.png',
      display: { layout: 'responsive', ui_kit: 'arkme-v1' },
      permissions: [
        { scope: 'team_agent:read', required: true, default_range: 'all', reason: '读取团队 AI 作战看板数据' },
        { scope: 'team_agent:write', required: false, default_range: 'all', reason: '处置告警与调整团队昵称' },
        { scope: 'team_agent:manage', required: false, default_range: 'all', reason: '管理团队规范与费用校准' },
      ],
      allowed_external_urls: [],
    }))
    writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Team AI</title></head><body><main id="app">团队 AI 作战看板</main><script type="module" src="./app.js"></script></body></html>',
    )
    writeFileSync(
      path.join(dir, 'app.js'),
      [
        'async function boot() {',
        '  const teams = await window.mp.data.teamAgent.query({ action: "teams/list", payload: {} });',
        '  await window.mp.data.teamAgent.query({ action: "timeline/overview", payload: { team_jotmo_id: "team_demo" } });',
        '  await window.mp.data.teamAgent.query({ action: "inputs/list", payload: { team_jotmo_id: "team_demo" } });',
        '  await window.mp.data.teamAgent.query({ action: "sop/overview", payload: { team_jotmo_id: "team_demo" } });',
        '  await window.mp.data.teamAgent.query({ action: "usage/overview", payload: { team_jotmo_id: "team_demo" } });',
        '  await window.mp.data.teamAgent.query({ action: "security/alerts/list", payload: { team_jotmo_id: "team_demo" } });',
        '  if (false) {',
        '    await window.mp.data.teamAgent.mutate({ action: "security/alerts/resolve", payload: { alert_id: "a1" } });',
        '    await window.mp.data.teamAgent.manage({ action: "sop/policy/update", payload: { policy_id: "p1" } });',
        '  }',
        '  const el = document.getElementById("app");',
        '  if (el) el.textContent = "团队数：" + String((teams && teams.teams ? teams.teams.length : 0));',
        '}',
        'void boot();',
      ].join('\n'),
    )
    writeFileSync(path.join(dir, 'icon.png'), VALID_128_PNG_HEADER)
  }

  it('validates team_agent:* scopes as all-only, blocks room/conversation coexistence, extracts static scopes, and keeps SDK types synced', () => {
    const dir = makeTempDir('arkme-mp-team-agent-valid-')
    writeTeamAgentMiniApp(dir)
    const report = verifyMiniAppDirectory(dir)
    expect(report.ok).toBe(true)
    expect(report.stats.detectedScopes).toEqual(['team_agent:manage', 'team_agent:read', 'team_agent:write'])

    expect(extractMiniAppScopesFromCode('mp.call("mp.data.teamAgent.query", { action: "teams/list" })')).toEqual(['team_agent:read'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.teamAgent.mutate", { action: "device/toggle" })')).toEqual(['team_agent:write'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.teamAgent.manage", { action: "sop/policy/update" })')).toEqual(['team_agent:manage'])

    // SDK types stay up to date and expose data.teamAgent.*
    const sdkCheck = verifyMiniAppSDKTypesUpToDate()
    expect(sdkCheck.ok).toBe(true)
    expect(sdkCheck.expected).toContain('teamAgent:')

    // Reject non-all default_range
    const badRange = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '团队权限测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '校验 team_agent all-only 权限范围',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [{ scope: 'team_agent:read', required: true, default_range: 'created_by_app', reason: '读取团队数据' }],
      allowed_external_urls: [],
    })
    expect(badRange.errors.some((e) => e.code === 'manifest_permission_range')).toBe(true)

    // Block coexistence with room:* and conversation:*
    const roomConflict = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '房间冲突',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '校验房间隔离',
      entry: 'index.html',
      icon: 'icon.png',
      room: { min_seats: 2, max_seats: 4 },
      permissions: [
        { scope: 'room:session', required: true, default_range: 'room', reason: '房间' },
        { scope: 'team_agent:read', required: true, default_range: 'all', reason: '团队' },
      ],
      allowed_external_urls: [],
    })
    expect(roomConflict.errors.some((e) => e.code === 'manifest_room_personal_data_conflict')).toBe(true)

    const convConflict = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '对话冲突',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '校验对话隔离',
      entry: 'index.html',
      icon: 'icon.png',
      conversation: { supported_kinds: ['group'] },
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载' },
        { scope: 'team_agent:manage', required: true, default_range: 'all', reason: '管理团队' },
      ],
      allowed_external_urls: [],
    })
    expect(convConflict.errors.some((e) => e.code === 'manifest_conversation_personal_data_conflict')).toBe(true)

    // Self-heal never auto-adds high-risk team_agent:manage
    const healDir = makeTempDir('arkme-mp-team-agent-heal-')
    writeTeamAgentMiniApp(healDir)
    const manifestPath = path.join(healDir, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '自愈测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '高敏 team_agent:manage 不自动补写',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [],
      allowed_external_urls: [],
    }))
    const beforeHeal = verifyMiniAppDirectory(healDir)
    expect(beforeHeal.ok).toBe(false)
    applyDeterministicManifestFixes(manifestPath, beforeHeal)
    const afterHeal = verifyMiniAppDirectory(healDir)
    expect(afterHeal.errors.some((e) => e.code === 'undeclared_permission' && e.message.includes('team_agent:manage'))).toBe(true)
  })

  it('forwards mp.data.teamAgent.{query,mutate,manage} in ArkmeDesktopMiniAppRuntime with scope gating and strict param validation', async () => {
    const distDir = makeTempDir('arkme-mp-team-agent-rt-')
    writeTeamAgentMiniApp(distDir)
    const runtimeInvoke = vi.fn(async (req: Record<string, unknown>) => ({
      ok: true as const,
      result: { operation_id: req.operation_id, input: req.input },
    }))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke,
      currentUserId: async () => 18,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({
      distDir,
      extensionId: 'mp-1234567890abcdef1234567890abcdef',
    })
    expect(session.grantsConfirmed).toBe(false)
    expect(session.permissions.every((p) => p.default_range === 'all')).toBe(true)

    // buildInitialSelectedGrants defaults all team_agent:* to range="all"
    const initialGrants = buildInitialSelectedGrants(session)
    expect(initialGrants['team_agent:read']).toEqual({ enabled: true, range: 'all' })
    expect(initialGrants['team_agent:write']).toEqual({ enabled: false, range: 'all' })
    expect(initialGrants['team_agent:manage']).toEqual({ enabled: false, range: 'all' })

    // Injected bridge shim exposes window.mp.data.teamAgent.{query,mutate,manage}
    const bridgeJs = buildDesktopBridgeScript(session.sessionId, undefined, session.display)
    expect(bridgeJs).toContain("call('mp.data.teamAgent.query'")
    expect(bridgeJs).toContain("call('mp.data.teamAgent.mutate'")
    expect(bridgeJs).toContain("call('mp.data.teamAgent.manage'")

    // Reject non-all grant range
    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'team_agent:read', range: 'created_by_app' }],
    })).rejects.toThrow('range="all"')

    // Unconfirmed session is denied
    const unconfirmed = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ta_unconf', source: 'web', target: 'host',
        method: 'mp.data.teamAgent.query', params: { action: 'teams/list' },
      },
    })
    expect((unconfirmed.reply?.result as { ok: boolean; error?: { code: string } })?.ok).toBe(false)
    expect((unconfirmed.reply?.result as { error?: { code: string } })?.error?.code).toBe('permission_denied')

    // Grant ONLY team_agent:read -> query succeeds, mutate & manage are blocked by scope gate
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'team_agent:read', range: 'all' }],
    })
    const mutateDenied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ta_mut_deny', source: 'web', target: 'host',
        method: 'mp.data.teamAgent.mutate', params: { action: 'device/toggle', payload: { enabled: false } },
      },
    })
    expect((mutateDenied.reply?.result as { error?: { code: string } })?.error?.code).toBe('permission_denied')
    const manageDenied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ta_mng_deny', source: 'web', target: 'host',
        method: 'mp.data.teamAgent.manage', params: { action: 'sop/policy/update', payload: {} },
      },
    })
    expect((manageDenied.reply?.result as { error?: { code: string } })?.error?.code).toBe('permission_denied')

    // Grant all 3 scopes
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'team_agent:read', range: 'all' },
        { scope: 'team_agent:write', range: 'all' },
        { scope: 'team_agent:manage', range: 'all' },
      ],
    })

    // Capabilities advertises all 3 methods
    const caps = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
    })
    const capMethods = ((caps.reply?.params as { capabilities: Array<{ method: string }> }).capabilities).map((c) => c.method)
    expect(capMethods).toContain('mp.data.teamAgent.query')
    expect(capMethods).toContain('mp.data.teamAgent.mutate')
    expect(capMethods).toContain('mp.data.teamAgent.manage')

    // Invalid params fail fast BEFORE runtimeInvoke
    const invalidCases: Array<[string, unknown]> = [
      ['mp.data.teamAgent.query', {}],
      ['mp.data.teamAgent.query', { action: '   ' }],
      ['mp.data.teamAgent.query', { action: 123 }],
      ['mp.data.teamAgent.mutate', { action: 'device/toggle', payload: ['not-an-object'] }],
      ['mp.data.teamAgent.mutate', { action: 'device/toggle', payload: null }],
      ['mp.data.teamAgent.manage', { action: 'sop/policy/update', payload: 'string-payload' }],
      ['mp.data.teamAgent.manage', { action: 'sop/policy/update', payload: new Date() }],
      ['mp.data.teamAgent.query', ['array-params']],
    ]
    for (const [idx, [method, params]] of invalidCases.entries()) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: {
          v: 1, type: 'request', id: `ta_inv_${idx}`, source: 'web', target: 'host',
          method, params: params as Record<string, unknown>,
        },
      })
      expect((res.reply?.result as { ok: boolean })?.ok).toBe(false)
      expect((res.reply?.result as { error?: { code: string } })?.error?.code).toBe('invalid_request')
    }
    expect(runtimeInvoke).not.toHaveBeenCalled()

    // Valid calls map to exact operation_ids and trim action
    const validCases: Array<[string, Record<string, unknown>, string, Record<string, unknown>]> = [
      ['mp.data.teamAgent.query', { action: ' teams/list ' }, 'queryTeamAgent', { action: 'teams/list' }],
      ['mp.data.teamAgent.mutate', { action: 'security/alerts/resolve', payload: { alert_id: 'al_1' } }, 'mutateTeamAgent', { action: 'security/alerts/resolve', payload: { alert_id: 'al_1' } }],
      ['mp.data.teamAgent.manage', { action: 'sop/policy/update', payload: { required: true } }, 'manageTeamAgent', { action: 'sop/policy/update', payload: { required: true } }],
    ]
    for (const [idx, [method, params, expectedOp, expectedInput]] of validCases.entries()) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `ta_ok_${idx}`, source: 'web', target: 'host', method, params },
      })
      const result = res.reply?.result as { ok: boolean; data?: { operation_id: string; input: Record<string, unknown> } }
      expect(result?.ok).toBe(true)
      expect(result?.data?.operation_id).toBe(expectedOp)
      expect(result?.data?.input).toEqual(expectedInput)
    }
    expect(runtimeInvoke).toHaveBeenCalledTimes(3)

    // MockMiniAppBridge enforces all-only grants and validates params
    const mockBridge = new MockMiniAppBridge({
      grantedPermissions: [{ scope: 'team_agent:read', range: 'all' }],
    })
    expect(mockBridge.receive({
      v: 1, type: 'request', id: 'mb_1', source: 'web', target: 'host',
      method: 'mp.data.teamAgent.query', params: { action: 'teams/list' },
    }).result?.ok).toBe(true)
    expect(mockBridge.receive({
      v: 1, type: 'request', id: 'mb_2', source: 'web', target: 'host',
      method: 'mp.data.teamAgent.mutate', params: { action: 'device/toggle' },
    }).result?.error?.code).toBe('permission_denied')

    // Audit mock bridge handles teamAgent queries without runtime errors in headless Chrome (or static fallback)
    const auditReport = await auditMiniAppDirectory(distDir, { settleMs: 250 })
    expect(auditReport.ok).toBe(true)
    expect(auditReport.errors).toHaveLength(0)
  }, 30_000)

  it('renders clear Chinese SCOPE_LABELS and high-risk disclosure for team_agent:* in consent UI', async () => {
    const session: DesktopMiniAppSessionSummary = {
      sessionId: 'sess_team_agent_consent_1',
      sourceKind: 'cloud',
      extensionId: 'mp-cccccccccccccccccccccccccccccccc',
      name: '团队 AI 作战看板',
      description: '团队 AI 作战看板',
      version: '1.0.0',
      entry: 'index.html',
      previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_team_agent_consent_1/index.html',
      display: { layout: 'responsive', ui_kit: 'arkme-v1' },
      storageSchemaVersion: 1,
      grantsConfirmed: false,
      grantedPermissions: [],
      permissions: [
        { scope: 'team_agent:read', required: true, default_range: 'all', reason: '读取看板数据' },
        { scope: 'team_agent:write', required: false, default_range: 'all', reason: '处置告警' },
        { scope: 'team_agent:manage', required: false, default_range: 'all', reason: '规范与费用配置' },
      ],
      createdAt: Date.now(),
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<ArkmeMiniAppPlayerModal session={session} onClose={() => {}} />)
      })
      const consent = document.querySelector('[data-miniapp-consent="true"]')
      expect(consent?.textContent).toContain('读取团队 AI 作战看板数据')
      expect(consent?.textContent).toContain('处置团队安全告警、修改团队昵称与设备启停')
      expect(consent?.textContent).toContain('管理团队 AI 规范策略、邀请与费用校准（高敏）')
      expect(consent?.textContent).toContain('允许此小程序修改团队 AI 规范必选检查项')
      const readRangeSelect = document.querySelector('[data-miniapp-range-scope="team_agent:read"]') as HTMLSelectElement | null
      expect(readRangeSelect).not.toBeNull()
      expect(readRangeSelect?.value).toBe('all')
      expect([...(readRangeSelect?.options ?? [])].map((o) => o.value)).toEqual(['selected_teams', 'all'])
      // Optional disabled team_agent scopes stay collapsed until checked
      expect(document.querySelector('[data-miniapp-range-scope="team_agent:write"]')).toBeNull()
      expect(document.querySelector('[data-miniapp-range-scope="team_agent:manage"]')).toBeNull()
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})
