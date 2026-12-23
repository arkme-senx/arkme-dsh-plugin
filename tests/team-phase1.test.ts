import { describe, expect, it } from 'vitest'
import {
  BUILTIN_TEAM_TEMPLATES_CATALOG,
  extractExternalHostLabel,
  isSafeRelativePage,
  resolveSceneThemeTokens,
  sanitizeRecommendedEntries,
  sanitizeShortcutPins,
  sanitizeTemplatesCatalog,
} from '../src/team-phase1-contract.js'
import { buildMiniAppWindowKey } from '../src/client/miniapp-window.js'

describe('team-phase1-contract', () => {
  it('provides read-only system showcase samples and scene theme tokens', () => {
    expect(BUILTIN_TEAM_TEMPLATES_CATALOG.templates.map(t => t.scene)).toEqual(['family', 'company', 'class', 'circle'])
    for (const s of BUILTIN_TEAM_TEMPLATES_CATALOG.showcase_samples) {
      expect(s.system).toBe(true)
      expect(s.is_system_showcase).toBe(true)
      expect(s.read_only).toBe(true)
    }
    expect(resolveSceneThemeTokens('family').accentHex).toBe('#D97706')
    expect(resolveSceneThemeTokens('company').accentHex).toBe('#2563EB')
    expect(resolveSceneThemeTokens(undefined).scene).toBe('default')
  })

  it('validates relative pages, external URLs, recommended entries and shortcut pins', () => {
    expect(isSafeRelativePage('board?tab=open')).toBe(true)
    expect(isSafeRelativePage('https://evil.com')).toBe(false)
    expect(isSafeRelativePage('../secret')).toBe(false)
    expect(extractExternalHostLabel('https://wiki.example.com/a')).toBe('wiki.example.com')
    expect(extractExternalHostLabel('javascript:alert(1)')).toBe('')

    const id1 = '11111111-1111-4111-8111-111111111111'
    expect(sanitizeRecommendedEntries([
      { id: id1, kind: 'miniapp_page', title: '需求看板', target: 'mp-abc123', page: 'board?tab=open' },
    ])).toHaveLength(1)
    expect(sanitizeRecommendedEntries([
      { id: id1, kind: 'miniapp_page', title: 'bad', target: 'mp-abc123', page: 'https://evil.com' },
    ])).toBeUndefined()
    expect(sanitizeShortcutPins([
      { id: id1, kind: 'system_module', title: '联系人', target: 'contacts' },
    ])).toHaveLength(1)
  })

  it('isolates standalone windowKey across different teams for the same miniapp', () => {
    const ext = 'mp-11111111111111111111111111111111'
    const keyA = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: ext,
      launchTeamHint: { teamId: 101, teamJotmoId: 'home_family' },
      launchParams: { page: 'overview' },
    })
    const keyB = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: ext,
      launchTeamHint: { teamId: 202, teamJotmoId: 'senguoyun' },
      launchParams: { page: 'overview' },
    })
    expect(keyA).not.toBe(keyB)
    expect(keyA).toContain('jotmo:home_family')
    expect(keyB).toContain('jotmo:senguoyun')

    const keyIdOnlyA = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: ext,
      launchTeamHint: { teamId: 101 },
      launchParams: { page: 'overview' },
    })
    const keyIdOnlyB = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: ext,
      launchTeamHint: { teamId: 202 },
      launchParams: { page: 'overview' },
    })
    expect(keyIdOnlyA).not.toBe(keyIdOnlyB)
    expect(keyIdOnlyA).toContain('id:101')
    expect(keyIdOnlyB).toContain('id:202')

    const keyByJotmo = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: ext,
      launchTeamHint: { teamJotmoId: 'senguoyun' },
      launchTeamRef: 'opaque-ref-202',
      launchParams: { page: 'overview' },
    })
    expect(keyByJotmo).toContain('jotmo:senguoyun')
    expect(keyByJotmo).not.toContain('ref:')
  })

  it('rejects malformed templates catalog payloads and preserves valid entries', () => {
    expect(sanitizeTemplatesCatalog({ templates: [{}], showcase_samples: [] })).toBeUndefined()
    expect(sanitizeTemplatesCatalog(null)).toBeUndefined()
    const valid = sanitizeTemplatesCatalog(BUILTIN_TEAM_TEMPLATES_CATALOG)
    expect(valid?.templates).toHaveLength(4)
    const partial = sanitizeTemplatesCatalog({
      templates: [BUILTIN_TEAM_TEMPLATES_CATALOG.templates[0], { scene: 'bad' }],
      showcase_samples: [BUILTIN_TEAM_TEMPLATES_CATALOG.showcase_samples[0], { sample_id: 'x', scene: 'family' }],
    })
    expect(partial?.templates).toHaveLength(1)
    expect(partial?.showcase_samples).toHaveLength(1)

    const badNestedSample = {
      ...BUILTIN_TEAM_TEMPLATES_CATALOG.showcase_samples[0],
      recommended_entries: [null],
    }
    const filteredNested = sanitizeTemplatesCatalog({
      templates: [BUILTIN_TEAM_TEMPLATES_CATALOG.templates[0]],
      showcase_samples: [badNestedSample],
    })
    expect(filteredNested?.showcase_samples).toHaveLength(0)

    const badNestedTemplate = {
      ...BUILTIN_TEAM_TEMPLATES_CATALOG.templates[0],
      template_manifest: {
        ...BUILTIN_TEAM_TEMPLATES_CATALOG.templates[0].template_manifest,
        preinstalled_miniapps: [{ slug: 123, name: 'x', description: 'y' }],
      },
    }
    expect(sanitizeTemplatesCatalog({
      templates: [badNestedTemplate],
      showcase_samples: [],
    })).toBeUndefined()
  })
})
