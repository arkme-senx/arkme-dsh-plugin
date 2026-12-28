import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ARKME_UI_CSS } from '../../src/miniapps/native-ui.generated.js'
import { isMiniAppPullToRefreshEffective } from '../../src/miniapps/types.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
import { validateMiniAppManifest, verifyMiniAppDirectory } from '../../src/miniapps/validator.js'
import { ARKME_MINIAPP_ARKO_SKILL_MD } from '../../src/miniapps/arko-skill.js'
import { EXTERNAL_AGENT_MINIAPP_SKILL_MD } from '../../src/miniapps/external-skill.js'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('MiniApp custom top bar & display.scroll_policy', () => {
  it('accepts display.scroll_policy="explicit" and rejects invalid values', () => {
    const base = {
      format: 'arkme-miniapp',
      format_version: 2,
      name: '自定义顶栏日历',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '验证自定义顶栏与显式滚动策略',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      permissions: [],
    }
    const ok = validateMiniAppManifest({
      ...base,
      display: { immersive: true, scroll_policy: 'explicit', pull_to_refresh: true, ui_kit: 'arkme-v1' },
    })
    expect(ok.errors).toEqual([])

    for (const bad of ['', null, 'legacy', 'auto', true, 1]) {
      const res = validateMiniAppManifest({
        ...base,
        display: { immersive: true, scroll_policy: bad as unknown as 'explicit' },
      })
      expect(res.errors.some((e) => e.path === 'manifest.json#display.scroll_policy')).toBe(true)
    }
  })

  it('suppresses mobile_pull_refresh_ignored only when immersive declares scroll_policy="explicit"', () => {
    const dirExplicit = makeTempDir('miniapp-topbar-explicit-')
    mkdirSync(dirExplicit, { recursive: true })
    writeFileSync(path.join(dirExplicit, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '日历顶栏测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '验证沉浸态显式滚动不触发下拉刷新忽略告警',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      display: { immersive: true, scroll_policy: 'explicit', pull_to_refresh: true, ui_kit: 'arkme-v1' },
      permissions: [],
      activity_spec: { spec_version: 1, mode: 'lifecycle_only' },
    }))
    writeFileSync(path.join(dirExplicit, 'index.html'), '<!doctype html><html><head><title>T</title></head><body><div id="app"></div><script src="./app.js"></script></body></html>')
    writeFileSync(path.join(dirExplicit, 'app.js'), 'window.mp && window.mp.ui && window.mp.ui.stopPullRefresh && window.mp.ui.stopPullRefresh();')
    writeFileSync(path.join(dirExplicit, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const reportExplicit = verifyMiniAppDirectory(dirExplicit)
    expect(reportExplicit.ok).toBe(true)
    expect(reportExplicit.warnings.some((w) => w.code === 'mobile_pull_refresh_ignored')).toBe(false)

    // Legacy immersive without scroll_policy still warns that pull_to_refresh is ignored
    const dirLegacy = makeTempDir('miniapp-topbar-legacy-')
    mkdirSync(dirLegacy, { recursive: true })
    writeFileSync(path.join(dirLegacy, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '旧沉浸测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '验证缺省 scroll_policy 保持旧告警',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      display: { immersive: true, pull_to_refresh: true },
      permissions: [],
      activity_spec: { spec_version: 1, mode: 'lifecycle_only' },
    }))
    writeFileSync(path.join(dirLegacy, 'index.html'), '<!doctype html><html><head><title>T</title></head><body><div id="app"></div><script src="./app.js"></script></body></html>')
    writeFileSync(path.join(dirLegacy, 'app.js'), 'window.mp && window.mp.ui && window.mp.ui.stopPullRefresh && window.mp.ui.stopPullRefresh();')
    writeFileSync(path.join(dirLegacy, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const reportLegacy = verifyMiniAppDirectory(dirLegacy)
    expect(reportLegacy.warnings.some((w) => w.code === 'mobile_pull_refresh_ignored')).toBe(true)

    // Non-immersive with redundant scroll_policy emits informational warning
    const dirNonImm = makeTempDir('miniapp-topbar-nonimm-')
    mkdirSync(dirNonImm, { recursive: true })
    writeFileSync(path.join(dirNonImm, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '非沉浸测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '验证非沉浸单独声明 scroll_policy 告警',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      display: { immersive: false, scroll_policy: 'explicit' },
      permissions: [],
      activity_spec: { spec_version: 1, mode: 'lifecycle_only' },
    }))
    writeFileSync(path.join(dirNonImm, 'index.html'), '<!doctype html><html><head><title>T</title></head><body><div id="app"></div><script src="./app.js"></script></body></html>')
    writeFileSync(path.join(dirNonImm, 'app.js'), 'console.log("ok");')
    writeFileSync(path.join(dirNonImm, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
    const reportNonImm = verifyMiniAppDirectory(dirNonImm)
    expect(reportNonImm.warnings.some((w) => w.code === 'scroll_policy_redundant_without_immersive')).toBe(true)
  })

  it('unifies pull-to-refresh effective policy across Desktop, validator, and live audit', () => {
    expect(isMiniAppPullToRefreshEffective({ pull_to_refresh: true })).toBe(true)
    expect(isMiniAppPullToRefreshEffective({ pull_to_refresh: true, immersive: true })).toBe(false)
    expect(isMiniAppPullToRefreshEffective({ pull_to_refresh: true, immersive: true, scroll_policy: 'explicit' })).toBe(true)
    expect(isMiniAppPullToRefreshEffective({ pull_to_refresh: true, immersive: true, scroll_policy: 'explicit', disable_bounce: true })).toBe(false)
    expect(isMiniAppPullToRefreshEffective({ pull_to_refresh: true, immersive: true, scroll_policy: 'explicit', horizontal_scroll: true })).toBe(false)
    expect(isMiniAppPullToRefreshEffective({ pull_to_refresh: true, immersive: true, scroll_policy: 'explicit', orientation: 'landscape' })).toBe(false)
    expect(isMiniAppPullToRefreshEffective({ pull_to_refresh: false, immersive: true, scroll_policy: 'explicit' })).toBe(false)
  })

  it('ships .arkme-topbar primitive in synced arkme-ui.css and documents top-bar freedom in both skills', () => {
    expect(ARKME_UI_CSS).toContain('.arkme-topbar')
    expect(ARKME_UI_CSS).toContain('.arkme-page-custom-topbar')
    expect(ARKME_UI_CSS).toContain('--arkme-capsule-width')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('scroll_policy')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('.arkme-topbar')
    expect(EXTERNAL_AGENT_MINIAPP_SKILL_MD).toContain('scroll_policy')
    expect(EXTERNAL_AGENT_MINIAPP_SKILL_MD).toContain('.arkme-topbar')
  })
})
