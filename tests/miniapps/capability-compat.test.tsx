// @vitest-environment jsdom
import { createHash, generateKeyPairSync, sign as signBytes } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MINIAPP_PLATFORM_CAPABILITIES_EXTENSION_ID,
  isPlatformCapabilityNotice,
  parsePlatformCapabilityNoticeRoute,
} from '../../src/miniapp-notification-contract.js'
import {
  ExtensionPublishClient,
  mergeFreshCapabilityCompat,
  normalizePendingCapabilityUpgrades,
  resolvePendingCapabilityDetails,
} from '../../src/extensions/publish-client.js'
import { ArkmeOwnedExtensionInventory } from '../../src/extensions/owned-inventory.js'
import { ArkmeOwnedExtensionRefs } from '../../src/extensions/owned-refs.js'
import { ArkmeOwnedExtensionStore } from '../../src/extensions/owned-store.js'
import {
  ArkmeDesktopMiniAppRuntime,
  MINIAPP_PLACEHOLDER_ICON_PNG_BASE64,
  packMiniAppDirectoryToZip,
  type MiniAppPlatformCapability,
} from '../../src/miniapps/index.js'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  recordingRead: vi.fn(),
  officialRead: vi.fn(),
  world: vi.fn(),
}))

vi.mock('../../src/client/api.js', () => ({
  callArkme: mocks.call,
  ArkmeClientError: class extends Error {},
}))
vi.mock('../../src/client/recording-notification-store.js', () => ({
  useRecordingNotifications: () => ({ items: [], total: 0, unreadCount: 0, ready: true, loading: false }),
  recordingNotifications: { read: mocks.recordingRead, refresh: vi.fn() },
}))
vi.mock('../../src/client/recording-favorite-notification-store.js', () => ({
  useRecordingFavoriteNotifications: () => ({ items: [], total: 0, unreadCount: 0, ready: true, loading: false }),
  recordingFavoriteNotifications: { read: vi.fn(), refresh: vi.fn() },
}))
vi.mock('../../src/client/official-notification-store.js', () => ({
  useOfficialNotifications: () => ({
    items: [],
    summary: { total: 0, unreadCount: 0 },
    nextCursor: '',
    ready: true,
    loading: false,
    foregroundLoading: false,
  }),
  officialNotifications: { read: mocks.officialRead, refresh: vi.fn(), more: vi.fn() },
}))
vi.mock('../../src/client/world-notification-reader.js', () => ({
  readWorldNotifications: mocks.world,
}))

import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from '../../src/client/composer-draft-store.js'
import { arkmeUi } from '../../src/client/ui-controller.js'
import { ArkmeMiniAppPlayerModal } from '../../src/client/ArkmeMiniAppPlayerModal.js'
import { ArkmeNotificationCenter } from '../../src/client/ArkmeNotificationCenter.js'
import {
  ArkmeMarketplace,
  buildMiniAppCapabilityUpgradePrompt,
} from '../../src/client/ArkmeMarketplace.js'
import { miniAppNotifications } from '../../src/client/miniapp-notification-store.js'

const LEGACY_MINIAPP_ID = 'mp-11112222333344445555666677778888'
const UPGRADED_MINIAPP_ID = 'mp-aaaabbbbccccddddeeeeffff00001111'

const SAMPLE_CAPABILITIES: MiniAppPlatformCapability[] = [
  {
    capability_id: 'activity_semantic_v1',
    title: '应用内活动足迹',
    tier: 'recommended',
    status: 'not_adopted',
    introduced_at: '2026-12-01',
    summary: '记录应用内关键行为与成绩，便于 Arko 回顾',
    user_missing_hint: '当前版本未接入应用内操作明细，仅记录打开、关闭与停留时长',
    author_upgrade_hint: '接入 activity:write 后可向 Arko 汇报应用内关键操作足迹',
    arko_upgrade_prompt: '请帮我把小程序「习惯打卡」（mp-11112222333344445555666677778888）升级兼容 activity_semantic_v1 应用内活动足迹能力。',
  },
  {
    capability_id: 'native_ui_kit_v2',
    title: '原生交互组件 Kit v2',
    tier: 'optional',
    status: 'supported',
    summary: '支持原生导航栏、返回手势与主题同步',
  },
]

const SUPPORTED_CAPABILITIES: MiniAppPlatformCapability[] = [
  {
    ...SAMPLE_CAPABILITIES[0]!,
    status: 'supported',
  },
  SAMPLE_CAPABILITIES[1]!,
]

describe('Platform capability notice route helpers & string[] normalization', () => {
  it('parses valid /platform/author-upgrades routes and rejects spoofed or unrelated routes', () => {
    expect(parsePlatformCapabilityNoticeRoute('/platform/author-upgrades?capability=activity_semantic_v1')).toEqual({
      capabilityId: 'activity_semantic_v1',
    })
    expect(parsePlatformCapabilityNoticeRoute('/platform/author-upgrades')).toEqual({})
    expect(parsePlatformCapabilityNoticeRoute('  /platform/author-upgrades?capability=notification_v1&src=push  ')).toEqual({
      capabilityId: 'notification_v1',
    })
    expect(parsePlatformCapabilityNoticeRoute('/platform/author-upgrades?capability=')).toEqual({})
    expect(parsePlatformCapabilityNoticeRoute('/platform/author-upgrades-evil?capability=activity_semantic_v1')).toBeUndefined()
    expect(parsePlatformCapabilityNoticeRoute('https://evil.example/platform/author-upgrades')).toBeUndefined()
    expect(parsePlatformCapabilityNoticeRoute('/checkin')).toBeUndefined()
    expect(parsePlatformCapabilityNoticeRoute('')).toBeUndefined()
    expect(parsePlatformCapabilityNoticeRoute(undefined)).toBeUndefined()
  })

  it('detects platform capability notices by extensionId or route prefix', () => {
    expect(isPlatformCapabilityNotice({
      extensionId: MINIAPP_PLATFORM_CAPABILITIES_EXTENSION_ID,
      route: '/platform/author-upgrades?capability=activity_semantic_v1',
    })).toBe(true)
    expect(isPlatformCapabilityNotice({
      extensionId: MINIAPP_PLATFORM_CAPABILITIES_EXTENSION_ID,
    })).toBe(true)
    expect(isPlatformCapabilityNotice({
      extensionId: LEGACY_MINIAPP_ID,
      route: '/platform/author-upgrades?capability=activity_semantic_v1',
    })).toBe(true)
    expect(isPlatformCapabilityNotice({
      extensionId: LEGACY_MINIAPP_ID,
      route: '/checkin',
    })).toBe(false)
  })

  it('normalizes pending_capability_upgrades string[] and resolves metadata from platform_capabilities without resurrecting stale cache', () => {
    expect(normalizePendingCapabilityUpgrades([' activity_semantic_v1 ', 'activity_semantic_v1', '', 42, 'notification_v1'])).toEqual([
      'activity_semantic_v1',
      'notification_v1',
    ])
    expect(normalizePendingCapabilityUpgrades([])).toEqual([])
    expect(normalizePendingCapabilityUpgrades(undefined)).toBeUndefined()

    expect(resolvePendingCapabilityDetails(['activity_semantic_v1'], SAMPLE_CAPABILITIES)).toEqual([SAMPLE_CAPABILITIES[0]])
    expect(resolvePendingCapabilityDetails([], SAMPLE_CAPABILITIES)).toEqual([])
    expect(resolvePendingCapabilityDetails(['notification_v1'], SAMPLE_CAPABILITIES)).toEqual([{
      capability_id: 'notification_v1',
      title: '小程序通知',
      tier: 'recommended',
      status: 'not_adopted',
    }])

    // Fresh payload evaluated capabilities with Go omitempty on pending_capability_upgrades -> MUST clear stale cached IDs!
    expect(mergeFreshCapabilityCompat(
      { platform_capabilities: SUPPORTED_CAPABILITIES },
      { platform_capabilities: SAMPLE_CAPABILITIES, pending_capability_upgrades: ['activity_semantic_v1'] },
    )).toEqual({
      platform_capabilities: SUPPORTED_CAPABILITIES,
      pending_capability_upgrades: [],
    })

    // Legacy fresh payload without capability fields may fall back to cached fields
    expect(mergeFreshCapabilityCompat(
      {},
      { platform_capabilities: SAMPLE_CAPABILITIES, pending_capability_upgrades: ['activity_semantic_v1'] },
    )).toEqual({
      platform_capabilities: SAMPLE_CAPABILITIES,
      pending_capability_upgrades: ['activity_semantic_v1'],
    })
  })
})

describe('Backend contract plumbing for platform capabilities', () => {
  const tempDirs: string[] = []
  let runtime: ArkmeDesktopMiniAppRuntime | undefined

  afterEach(async () => {
    await runtime?.close()
    runtime = undefined
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('preserves platform_capabilities and string[] pending_capability_upgrades in ExtensionPublishClient.detail and clears stale pending IDs when latest_version is upgraded', async () => {
    const client = new ExtensionPublishClient(async () => ({
      extension: {
        extension_id: LEGACY_MINIAPP_ID,
        name: '习惯打卡',
        description: '每日打卡',
        visibility: 'public',
        artifact_kind: 'arkme-miniapp',
        platform_capabilities: SAMPLE_CAPABILITIES,
        pending_capability_upgrades: ['activity_semantic_v1'],
      },
      latest_version: {
        version: '1.0.0',
        artifact_kind: 'arkme-miniapp',
      },
    }) as never)

    const detail = await client.detail(LEGACY_MINIAPP_ID)
    expect(detail.platform_capabilities).toEqual(SAMPLE_CAPABILITIES)
    expect(detail.pending_capability_upgrades).toEqual(['activity_semantic_v1'])

    // Regression: latest_version has fresh supported platform_capabilities and omits pending_capability_upgrades (Go omitempty)
    // while extension still carries stale pending_capability_upgrades -> detail MUST clear pending_capability_upgrades to []!
    const upgradedClient = new ExtensionPublishClient(async () => ({
      extension: {
        extension_id: LEGACY_MINIAPP_ID,
        name: '习惯打卡',
        description: '每日打卡',
        visibility: 'public',
        artifact_kind: 'arkme-miniapp',
        platform_capabilities: SAMPLE_CAPABILITIES,
        pending_capability_upgrades: ['activity_semantic_v1'],
      },
      latest_version: {
        version: '2.0.0',
        artifact_kind: 'arkme-miniapp',
        platform_capabilities: SUPPORTED_CAPABILITIES,
      },
    }) as never)
    const upgradedDetail = await upgradedClient.detail(LEGACY_MINIAPP_ID)
    expect(upgradedDetail.platform_capabilities).toEqual(SUPPORTED_CAPABILITIES)
    expect(upgradedDetail.pending_capability_upgrades).toEqual([])

    const root = mkdtempSync(path.join(os.tmpdir(), 'cap-compat-inv-'))
    tempDirs.push(root)
    const profileDir = path.join(root, 'profiles', 'web')
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({ dependencies: {}, dsh: { profile: { bundles: [] } } }))
    const store = new ArkmeOwnedExtensionStore(path.join(root, 'state'))
    try {
      const inventory = new ArkmeOwnedExtensionInventory({
        hostInstanceId: 'inst-1',
        profileDirectory: profileDir,
        profileName: 'web',
        store,
        refs: new ArkmeOwnedExtensionRefs(),
        providerState: async () => ({ authStatus: 'authenticated', userId: 7 }),
        cloudList: async () => ({
          items: [
            {
              extension_id: LEGACY_MINIAPP_ID,
              name: '习惯打卡',
              description: '每日打卡',
              visibility: 'private',
              version: '1.0.0',
              artifact_kind: 'arkme-miniapp',
              platform_capabilities: SAMPLE_CAPABILITIES,
              pending_capability_upgrades: ['activity_semantic_v1'],
            },
            {
              extension_id: UPGRADED_MINIAPP_ID,
              name: '专注番茄钟',
              description: '已适配能力',
              visibility: 'public',
              version: '2.0.0',
              artifact_kind: 'arkme-miniapp',
              platform_capabilities: SUPPORTED_CAPABILITIES,
              // omitted pending_capability_upgrades via Go omitempty
            },
          ],
          total: 2,
          pending_capability_upgrade_summary: {
            pending_app_count: 1,
            capabilities: [{
              capability_id: 'activity_semantic_v1',
              title: '应用内活动足迹',
              tier: 'recommended',
              affected_app_count: 1,
              author_upgrade_hint: '接入 activity:write 即可支持活动回顾',
            }],
          },
        }),
        runner: {
          inventory: () => [],
          inspectPackage: () => { throw new Error('unused') },
        },
        agents: { get: () => undefined },
        publish: async () => { throw new Error('unused') },
      })

      const page = await inventory.list()
      expect(page.pendingCapabilityUpgradeSummary).toEqual({
        pending_app_count: 1,
        capabilities: [{
          capability_id: 'activity_semantic_v1',
          title: '应用内活动足迹',
          tier: 'recommended',
          affected_app_count: 1,
          author_upgrade_hint: '接入 activity:write 即可支持活动回顾',
        }],
      })
      expect(page.items[0]?.published?.platformCapabilities).toEqual(SAMPLE_CAPABILITIES)
      expect(page.items[0]?.published?.pendingCapabilityUpgrades).toEqual(['activity_semantic_v1'])
      expect(page.items[1]?.published?.platformCapabilities).toEqual(SUPPORTED_CAPABILITIES)
      expect(page.items[1]?.published?.pendingCapabilityUpgrades).toEqual([])
    } finally {
      store.close()
    }
  })

  it('plumbs platformCapabilities and string[] pendingCapabilityUpgrades from resolve-install onto DesktopMiniAppSessionSummary', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cap-compat-dist-'))
    const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'cap-compat-cache-'))
    tempDirs.push(dir, cacheDir)

    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head></head><body>ok</body></html>')
    writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '习惯打卡',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '每日习惯打卡',
      entry: 'index.html',
      icon: 'icon.png',
      storage: { schema_version: 1 },
      permissions: [{ scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存打卡记录' }],
      allowed_external_urls: [],
    }))

    const packed = packMiniAppDirectoryToZip(dir)
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const publishedAt = 1796000000
    const signingKeyId = 'test-key-1'
    const canonical = JSON.stringify({
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: LEGACY_MINIAPP_ID,
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: packed.artifactSha256,
      manifest_sha256: createHash('sha256').update(packed.serverManifestJSON).digest('hex'),
      published_at: publishedAt,
      signing_key_id: signingKeyId,
    })
    const signature = signBytes(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64')

    runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: async <T,>() => ({
        extension_id: LEGACY_MINIAPP_ID,
        version: '1.0.0',
        artifact_kind: 'arkme-miniapp',
        artifact_url: 'https://assets.example.invalid/miniapp.zip',
        artifact_sha256: packed.artifactSha256,
        manifest_sha256: packed.manifestSha256,
        published_at: publishedAt,
        signing_key_id: signingKeyId,
        signature,
        revoked: false,
        platform_capabilities: SAMPLE_CAPABILITIES,
        pending_capability_upgrades: ['activity_semantic_v1'],
      }) as T,
      runtimeInvoke: async () => ({ ok: true as const, result: {} }),
      currentUserId: async () => 742,
      webPort: 4173,
      cacheDirectory: cacheDir,
      trustedSigningKeys: { [signingKeyId]: publicKeyPem },
      fetchImpl: (async () => new Response(Buffer.from(packed.zipBytes), { status: 200 })) as typeof fetch,
    })

    const session = await runtime.openCloud({ extensionId: LEGACY_MINIAPP_ID })
    expect(session.platformCapabilities).toEqual(SAMPLE_CAPABILITIES)
    expect(session.pendingCapabilityUpgrades).toEqual(['activity_semantic_v1'])
  })
})

describe('Milestone C UI: PlayerModal, NotificationCenter, and Marketplace upgrade flows', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.clearAllMocks()
    mocks.world.mockResolvedValue([])
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 742 })
    arkmeUi.showNotifications()
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
      arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
    })
    container.remove()
    document.body.innerHTML = ''
    const draftKey = arkmeArkoComposerDraftKey(742)
    if (draftKey) arkmeComposerDraftStore.clear(draftKey)
  })

  it('ArkmeMiniAppPlayerModal renders muted read-only unadapted activity row + platform capabilities when activity:write is absent, and interactive toggle when declared', async () => {
    mocks.call.mockResolvedValue({})

    // 1. Legacy MiniApp WITHOUT activity:write (even with zero permissions!)
    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={{
            sessionId: 'sess_legacy_cap',
            sourceKind: 'cloud',
            extensionId: LEGACY_MINIAPP_ID,
            name: '旧版打卡',
            description: '旧版小程序',
            version: '1.0.0',
            entry: 'index.html',
            previewUrl: 'http://127.0.0.1:49999/miniapp-preview/sess_legacy_cap/index.html',
            storageSchemaVersion: 1,
            grantsConfirmed: true,
            grantedPermissions: [],
            permissions: [],
            platformCapabilities: SAMPLE_CAPABILITIES,
            pendingCapabilityUpgrades: ['activity_semantic_v1'],
            createdAt: 1000,
          }}
          onClose={vi.fn()}
        />,
      )
    })

    const settingsBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-settings-toggle="true"]')!
    expect(settingsBtn).not.toBeNull()
    await act(async () => { settingsBtn.click() })

    const unadaptedRow = document.querySelector<HTMLElement>('[data-miniapp-capability-unadapted="activity_semantic_v1"]')!
    expect(unadaptedRow).not.toBeNull()
    expect(unadaptedRow.textContent).toContain('记录应用内活动足迹')
    expect(unadaptedRow.textContent).toContain('暂未适配')
    expect(unadaptedRow.textContent).toContain('当前版本未接入应用内操作明细，仅记录打开、关闭与停留时长')
    expect(unadaptedRow.querySelector('input')).toBeNull()
    expect(document.querySelector('[data-miniapp-settings-scope="activity:write"]')).toBeNull()

    const capSection = document.querySelector<HTMLElement>('[data-miniapp-platform-capabilities="true"]')!
    expect(capSection).not.toBeNull()
    expect(capSection.textContent).toContain('平台能力支持')
    expect(capSection.querySelector('[data-miniapp-platform-capability="native_ui_kit_v2"]')?.textContent).toContain('✓')
    const notAdoptedCap = capSection.querySelector('[data-miniapp-platform-capability="activity_semantic_v1"]')!
    expect(notAdoptedCap.textContent).toContain('○ 暂未适配')
    expect(notAdoptedCap.textContent).toContain('当前版本未接入应用内操作明细，仅记录打开、关闭与停留时长')

    // 2. Modern MiniApp WITH activity:write declared -> renders interactive checkbox and hides unadapted row
    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={{
            sessionId: 'sess_modern_cap',
            sourceKind: 'cloud',
            extensionId: UPGRADED_MINIAPP_ID,
            name: '新版打卡',
            description: '新版小程序',
            version: '2.0.0',
            entry: 'index.html',
            previewUrl: 'http://127.0.0.1:49999/miniapp-preview/sess_modern_cap/index.html',
            storageSchemaVersion: 1,
            grantsConfirmed: true,
            grantedPermissions: [{ scope: 'activity:write', range: 'all' }],
            permissions: [
              { scope: 'activity:write', default_range: 'all', reason: '记录每日打卡成果', required: false },
            ],
            createdAt: 2000,
          }}
          onClose={vi.fn()}
        />,
      )
    })

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-miniapp-settings-toggle="true"]')!.click()
    })
    const toggle = document.querySelector<HTMLInputElement>('[data-miniapp-settings-scope="activity:write"]')!
    expect(toggle).not.toBeNull()
    expect(toggle.checked).toBe(true)
    expect(toggle.disabled).toBe(false)
    expect(document.querySelector('[data-miniapp-capability-unadapted="activity_semantic_v1"]')).toBeNull()
  })

  it('ArkmeNotificationCenter routes platform capability upgrade notices to Marketplace without calling miniapps.desktop.open', async () => {
    const showMarketplaceSpy = vi.spyOn(arkmeUi, 'showMarketplace')
    mocks.call.mockImplementation(async (operation: string) => {
      if (operation === 'miniapps.notifications.summary') {
        return { unreadCount: 1 }
      }
      if (operation === 'miniapps.notifications.list') {
        return {
          items: [{
            notificationUid: 'mpn_platform_upgrade_1',
            extensionId: MINIAPP_PLATFORM_CAPABILITIES_EXTENSION_ID,
            appName: '即我小程序平台',
            sourceKind: 'platform',
            title: '平台新增「应用内活动足迹」能力',
            body: '你有 1 个小程序可一键升级兼容新能力',
            route: '/platform/author-upgrades?capability=activity_semantic_v1',
            createdAtMillis: 5000,
            readAtMillis: 0,
            unread: true,
          }],
          nextCursor: '',
          unreadCount: 1,
        }
      }
      if (operation === 'miniapps.notifications.mark-read') {
        return { marked: 1, unreadCount: 0 }
      }
      return { items: [], unreadCount: 0, total: 0, seenThroughSequence: 0 }
    })

    await act(async () => { root.render(<ArkmeNotificationCenter />) })
    await act(async () => { await Promise.resolve() })

    expect(container.textContent).toContain('即我小程序平台')
    expect(container.textContent).toContain('平台新增「应用内活动足迹」能力')

    const actionBtn = container.querySelector<HTMLButtonElement>('[data-miniapp-platform-upgrade-action="true"]')!
    expect(actionBtn).not.toBeNull()
    expect(actionBtn.textContent).toContain('查看可升级小程序')

    await act(async () => { actionBtn.click() })

    expect(mocks.call.mock.calls.some(([op]) => op === 'miniapps.desktop.open')).toBe(false)
    expect(mocks.call.mock.calls.some(([op]) => op === 'miniapps.notifications.mark-read')).toBe(true)
    expect(showMarketplaceSpy).toHaveBeenCalledWith({
      tab: 'mine',
      scope: 'miniapp',
      upgradeOnly: true,
      capabilityId: 'activity_semantic_v1',
    })
    expect(arkmeUi.getSnapshot().mode).toBe('extensions')
    expect(arkmeUi.getSnapshot().extensionMarketplaceIntent).toMatchObject({
      tab: 'mine',
      scope: 'miniapp',
      upgradeOnly: true,
      capabilityId: 'activity_semantic_v1',
    })
    expect(container.textContent).not.toContain('该小程序已下架或暂不可用')

    showMarketplaceSpy.mockRestore()
    await act(async () => { miniAppNotifications.invalidate('test:742') })
  })

  it('ArkmeMarketplace renders upgrade summary banner, badge, filter toggle, detail capability list, and Arko upgrade prefill', async () => {
    mocks.call.mockImplementation(async (operation: string) => {
      if (operation === 'extensions.mine.list') {
        return {
          items: [
            {
              ownedRef: 'owned_legacy_mp',
              name: '习惯打卡',
              description: '每日打卡小助手',
              states: ['published'],
              halves: { host: false, client: false },
              published: {
                extensionId: LEGACY_MINIAPP_ID,
                version: '1.0.0',
                visibility: 'private',
                status: 'active',
                artifactKind: 'arkme-miniapp',
                platformCapabilities: SAMPLE_CAPABILITIES,
                pendingCapabilityUpgrades: ['activity_semantic_v1'],
              },
              publish: { allowed: false, reason: '该扩展已发布' },
            },
            {
              ownedRef: 'owned_modern_mp',
              name: '专注番茄钟',
              description: '已适配全部能力',
              states: ['published'],
              halves: { host: false, client: false },
              published: {
                extensionId: UPGRADED_MINIAPP_ID,
                version: '2.0.0',
                visibility: 'public',
                status: 'active',
                artifactKind: 'arkme-miniapp',
                platformCapabilities: SUPPORTED_CAPABILITIES,
                pendingCapabilityUpgrades: [],
              },
              publish: { allowed: false, reason: '该扩展已发布' },
            },
          ],
          warnings: [],
          pendingCapabilityUpgradeSummary: {
            pending_app_count: 1,
            capabilities: [{
              capability_id: 'activity_semantic_v1',
              title: '应用内活动足迹',
              tier: 'recommended',
              affected_app_count: 1,
              author_upgrade_hint: '升级兼容后可在 Arko 行为回顾中看到应用内足迹',
            }],
          },
        }
      }
      if (operation === 'extensions.installed-list') return []
      if (operation === 'extensions.quarantine.status') return { active: false, entries: [] }
      if (operation === 'extensions.classification.tree') {
        return { status: 'ready', categories: [], total_extensions: 0, total_categories: 0 }
      }
      if (operation === 'miniapps.desktop.latest') return null
      return { items: [], total: 0 }
    })

    await act(async () => {
      root.render(
        <ArkmeMarketplace
          displayMode="page"
          currentUserId={742}
          initialMarketplaceIntent={{
            revision: 1,
            tab: 'mine',
            scope: 'miniapp',
            upgradeOnly: true,
            capabilityId: 'activity_semantic_v1',
          }}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })

    // Never fires eager discover catalog fetch when opening directly into mine tab
    expect(mocks.call.mock.calls.some(([op]) => op === 'extensions.catalog.list')).toBe(false)

    // Summary banner & filter toggle visible
    const summaryBanner = container.querySelector<HTMLElement>('[data-miniapp-upgrade-summary="true"]')!
    expect(summaryBanner).not.toBeNull()
    expect(summaryBanner.textContent).toContain('平台新增能力：1 个小程序可一键升级兼容')

    const filterToggle = container.querySelector<HTMLButtonElement>('[data-miniapp-upgrade-filter-toggle="true"]')!
    expect(filterToggle.textContent).toContain('查看全部')

    // Only the upgradeable MiniApp is visible while upgradeOnly=true
    expect(container.textContent).toContain('习惯打卡')
    expect(container.textContent).not.toContain('专注番茄钟')
    expect(container.querySelector(`[data-miniapp-upgrade-badge="${LEGACY_MINIAPP_ID}"]`)?.textContent).toBe('可升级兼容')
    expect(container.querySelector(`[data-miniapp-upgrade-badge="${UPGRADED_MINIAPP_ID}"]`)).toBeNull()

    // Toggle filter -> 查看全部 shows both apps
    await act(async () => { filterToggle.click() })
    expect(filterToggle.textContent).toContain('仅看可升级')
    expect(container.textContent).toContain('习惯打卡')
    expect(container.textContent).toContain('专注番茄钟')

    // Toggle back -> 仅看可升级 filters again
    await act(async () => { filterToggle.click() })
    expect(filterToggle.textContent).toContain('查看全部')
    expect(container.textContent).toContain('习惯打卡')
    expect(container.textContent).not.toContain('专注番茄钟')

    // Open MiniApp detail modal -> shows 平台能力支持 rows & detail upgrade CTA
    const detailBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '详情')!
    await act(async () => { detailBtn.click() })
    const detailCaps = container.querySelector<HTMLElement>('[data-miniapp-detail-capabilities="true"]')!
    expect(detailCaps).not.toBeNull()
    expect(detailCaps.textContent).toContain('平台能力支持')
    expect(detailCaps.querySelector('[data-miniapp-detail-capability="native_ui_kit_v2"]')?.textContent).toContain('✓')
    expect(detailCaps.querySelector('[data-miniapp-detail-capability="activity_semantic_v1"]')?.textContent).toContain('○ 暂未适配')
    expect(detailCaps.querySelector(`[data-miniapp-detail-upgrade-button="${LEGACY_MINIAPP_ID}"]`)).not.toBeNull()

    // Close detail modal, then click 一键让 Arko 升级兼容 on the card
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="关闭扩展详情"]')!.click() })
    const upgradeBtn = container.querySelector<HTMLButtonElement>(`[data-miniapp-upgrade-button="${LEGACY_MINIAPP_ID}"]`)!
    expect(upgradeBtn).not.toBeNull()
    expect(upgradeBtn.textContent).toBe('一键让 Arko 升级兼容')

    await act(async () => { upgradeBtn.click() })

    expect(arkmeUi.getSnapshot().mode).toBe('arko')
    expect(arkmeUi.getSnapshot().arkoPrefillDraft?.text).toBe(SAMPLE_CAPABILITIES[0]!.arko_upgrade_prompt)
    const draftKey = arkmeArkoComposerDraftKey(742)!
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe(SAMPLE_CAPABILITIES[0]!.arko_upgrade_prompt)

    // Fallback prompt helper works when backend omits arko_upgrade_prompt
    const fallbackPrompt = buildMiniAppCapabilityUpgradePrompt(
      { extensionId: LEGACY_MINIAPP_ID, name: '习惯打卡', version: '1.0.0' },
      [{
        capability_id: 'activity_semantic_v1',
        title: '应用内活动足迹',
        tier: 'recommended',
        status: 'not_adopted',
      }],
    )
    expect(fallbackPrompt).toContain('习惯打卡')
    expect(fallbackPrompt).toContain(LEGACY_MINIAPP_ID)
    expect(fallbackPrompt).toContain('activity_semantic_v1')
  })

  it('stale-cache regression: fresh detail/preview with supported platform_capabilities and omitted pending_capability_upgrades clears cached pending IDs and hides stale upgrade CTA', async () => {
    mocks.call.mockImplementation(async (operation: string) => {
      if (operation === 'extensions.catalog.list') {
        return {
          items: [{
            extension_id: LEGACY_MINIAPP_ID,
            name: '习惯打卡',
            description: '每日打卡小助手',
            owner_user_id: 742,
            visibility: 'public',
            version: '1.0.0',
            artifact_kind: 'arkme-miniapp',
            platform_capabilities: SAMPLE_CAPABILITIES,
            pending_capability_upgrades: ['activity_semantic_v1'],
          }],
          total: 1,
        }
      }
      if (operation === 'extensions.my-list') {
        // Stale cache from earlier discover companion load still reports pending_capability_upgrades
        return {
          items: [{
            extension_id: LEGACY_MINIAPP_ID,
            name: '习惯打卡',
            description: '每日打卡小助手',
            owner_user_id: 742,
            visibility: 'public',
            version: '1.0.0',
            artifact_kind: 'arkme-miniapp',
            platform_capabilities: SAMPLE_CAPABILITIES,
            pending_capability_upgrades: ['activity_semantic_v1'],
          }],
          total: 1,
        }
      }
      if (operation === 'extensions.catalog.detail') {
        // Fresh detail after upgrade: platform_capabilities is now supported, pending_capability_upgrades omitted via Go omitempty!
        return {
          extension_id: LEGACY_MINIAPP_ID,
          name: '习惯打卡',
          description: '每日打卡小助手',
          owner_user_id: 742,
          visibility: 'public',
          version: '2.0.0',
          artifact_kind: 'arkme-miniapp',
          platform_capabilities: SUPPORTED_CAPABILITIES,
        }
      }
      if (operation === 'extensions.mine.list') {
        // Fresh mine list after upgrade: platformCapabilities is supported, pendingCapabilityUpgrades omitted!
        return {
          items: [{
            ownedRef: 'owned_upgraded_mp',
            name: '习惯打卡',
            description: '每日打卡小助手',
            states: ['published'],
            halves: { host: false, client: false },
            published: {
              extensionId: LEGACY_MINIAPP_ID,
              version: '2.0.0',
              visibility: 'public',
              status: 'active',
              artifactKind: 'arkme-miniapp',
              platformCapabilities: SUPPORTED_CAPABILITIES,
            },
            publish: { allowed: false, reason: '该扩展已发布' },
          }],
          warnings: [],
        }
      }
      if (operation === 'extensions.installed-list') return []
      if (operation === 'extensions.quarantine.status') return { active: false, entries: [] }
      if (operation === 'extensions.classification.tree') {
        return { status: 'ready', categories: [], total_extensions: 0, total_categories: 0 }
      }
      if (operation === 'miniapps.desktop.latest') return null
      return { items: [], total: 0 }
    })

    await act(async () => {
      root.render(<ArkmeMarketplace displayMode="page" currentUserId={742} />)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    // Click card button on discover tab -> triggers extensions.catalog.detail (fresh supported, omitted pending_capability_upgrades)
    const cardBtn = container.querySelector<HTMLButtonElement>('[data-extension-scope="miniapp"] button')!
    expect(cardBtn).not.toBeNull()
    await act(async () => { cardBtn.click() })
    await act(async () => { await Promise.resolve() })

    const detailCaps = container.querySelector<HTMLElement>('[data-miniapp-detail-capabilities="true"]')!
    expect(detailCaps).not.toBeNull()
    expect(detailCaps.querySelector('[data-miniapp-detail-capability="activity_semantic_v1"]')?.textContent).toContain('✓')
    // MUST NOT resurrect stale pending_capability_upgrades from listed/publishedItems cache!
    expect(container.querySelector(`[data-miniapp-detail-upgrade-button="${LEGACY_MINIAPP_ID}"]`)).toBeNull()

    // Close detail and switch to 我的扩展 -> fresh mine list with supported platformCapabilities MUST NOT fall back to stale publishedItems cache!
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="关闭扩展详情"]')!.click() })
    const mineTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent?.includes('我的扩展'))!
    await act(async () => { mineTab.click() })
    await act(async () => { await Promise.resolve() })

    expect(container.querySelector('[data-miniapp-upgrade-summary="true"]')).toBeNull()
    expect(container.querySelector(`[data-miniapp-upgrade-badge="${LEGACY_MINIAPP_ID}"]`)).toBeNull()
    expect(container.querySelector(`[data-miniapp-upgrade-button="${LEGACY_MINIAPP_ID}"]`)).toBeNull()
  })
})
