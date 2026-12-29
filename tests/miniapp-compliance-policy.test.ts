// PARITY_SPEC: docs/feature-parity/miniapp-compliance-killswitch.md (跨端对齐必读：桌面端小程序监管应急关停策略单测)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  evaluateDesktopMiniAppLaunchCompliance,
  parseMiniAppFeatureStateResponse,
} from '../src/miniapps/compliance-policy.js'
import { DesktopMiniAppLocalStorageManager } from '../src/miniapps/desktop-runtime/local-store.js'
import { ArkmeDesktopMiniAppRuntime } from '../src/miniapps/desktop-runtime.js'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('desktop miniapp compliance kill-switch policy', () => {
  it('blocks games including official games under games_only while allowing utilities and guarding unknown-kind official', () => {
    const nowMs = 1_750_000_000_000
    const parsed = parseMiniAppFeatureStateResponse(
      {
        enabled: true,
        policy: {
          version: 2,
          mode: 'games_only',
          effective_for_user: true,
          market_miniapp_entry_enabled: true,
          game_entry_enabled: false,
          takedown_notice: '小游戏维护下架',
          offline_grace_seconds: 86_400,
          exempt_extension_ids: ['mp-b80a53a82fde42799a73d60fadaa0fb6'],
        },
      },
      nowMs,
    )

    expect(parsed.policy.marketMiniAppEntryEnabled).toBe(true)
    expect(parsed.policy.gameEntryEnabled).toBe(false)

    // Official game MUST still be blocked (games are NEVER exempt).
    expect(
      evaluateDesktopMiniAppLaunchCompliance({
        policy: parsed.policy,
        extensionId: 'mp-b80a53a82fde42799a73d60fadaa0fb6',
        trustTier: 'official',
        declaredMiniAppKind: 'game',
        nowMs: nowMs + 1000,
      }),
    ).toEqual({ kind: 'blocked', notice: '小游戏维护下架' })

    // Unknown-kind official app under games_only must verify online instead of blind exemption.
    expect(
      evaluateDesktopMiniAppLaunchCompliance({
        policy: parsed.policy,
        extensionId: 'mp-99999999999999999999999999999999',
        trustTier: 'official',
        declaredMiniAppKind: undefined,
        nowMs: nowMs + 1000,
      }),
    ).toEqual({ kind: 'requires_online_check' })

    // Room-capable app blocked as game.
    expect(
      evaluateDesktopMiniAppLaunchCompliance({
        policy: parsed.policy,
        extensionId: 'mp-11111111111111111111111111111111',
        trustTier: 'community',
        hasRoomCapability: true,
        nowMs: nowMs + 1000,
      }),
    ).toEqual({ kind: 'blocked', notice: '小游戏维护下架' })

    // Non-game utility app allowed.
    expect(
      evaluateDesktopMiniAppLaunchCompliance({
        policy: parsed.policy,
        extensionId: 'mp-22222222222222222222222222222222',
        trustTier: 'community',
        declaredMiniAppKind: 'app',
        nowMs: nowMs + 1000,
      }),
    ).toEqual({ kind: 'allowed' })
  })

  it('unifies effective_for_user=false, null-policy preservation, explicit flags, and clock rollback', () => {
    const nowMs = 1_750_000_000_000
    // GameDay drill: mode=market_off but effective_for_user=false -> user NOT restricted!
    const drillNotTargeted = parseMiniAppFeatureStateResponse(
      {
        enabled: true,
        policy: {
          version: 3,
          mode: 'market_off',
          effective_for_user: false,
          market_miniapp_entry_enabled: true,
          game_entry_enabled: true,
          offline_grace_seconds: 3_600,
        },
      },
      nowMs,
    )
    expect(drillNotTargeted.policy.marketMiniAppEntryEnabled).toBe(true)
    expect(drillNotTargeted.policy.gameEntryEnabled).toBe(true)
    expect(
      evaluateDesktopMiniAppLaunchCompliance({
        policy: drillNotTargeted.policy,
        extensionId: 'mp-55555555555555555555555555555555',
        trustTier: 'community',
        declaredMiniAppKind: 'game',
        nowMs: nowMs + 5_000,
      }),
    ).toEqual({ kind: 'allowed' })

    // Clock rollback (>60s backward) forces online verification.
    expect(
      evaluateDesktopMiniAppLaunchCompliance({
        policy: drillNotTargeted.policy,
        extensionId: 'mp-55555555555555555555555555555555',
        trustTier: 'community',
        declaredMiniAppKind: 'app',
        nowMs: nowMs - 120_000,
      }),
    ).toEqual({ kind: 'requires_online_check' })

    // Null policy preserves existing active lockdown (fail-closed) and monotonic version guard blocks downgrades.
    const activeLock = parseMiniAppFeatureStateResponse(
      {
        enabled: true,
        policy: {
          version: 5,
          mode: 'market_off',
          effective_for_user: true,
          market_miniapp_entry_enabled: false,
          game_entry_enabled: false,
        },
      },
      nowMs,
    )
    const afterNull = parseMiniAppFeatureStateResponse({ enabled: true }, nowMs + 10_000, activeLock.policy)
    expect(afterNull.policy.version).toBe(5)
    expect(afterNull.policy.mode).toBe('market_off')
    expect(afterNull.policy.marketMiniAppEntryEnabled).toBe(false)

    const afterDowngrade = parseMiniAppFeatureStateResponse(
      { enabled: true, policy: { version: 2, mode: 'normal', effective_for_user: false } },
      nowMs + 20_000,
      activeLock.policy,
    )
    expect(afterDowngrade.policy.version).toBe(5)
    expect(afterDowngrade.policy.mode).toBe('market_off')
  })

  it('persists compliance policy cleanly and evicts active single-player game sessions on lockdown refresh', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkme-comp-rt-'))
    tempDirs.push(tmpDir)

    const storage = new DesktopMiniAppLocalStorageManager(tmpDir, path.join(tmpDir, 'bundles-default'), true)
    const nowMs = 1_750_000_000_000
    const parsed = parseMiniAppFeatureStateResponse(
      {
        enabled: true,
        policy: {
          version: 4,
          mode: 'games_only',
          effective_for_user: true,
          market_miniapp_entry_enabled: true,
          game_entry_enabled: false,
          takedown_notice: '小游戏临时下架',
          offline_grace_seconds: 3_600,
        },
      },
      nowMs,
    )
    storage.writeCompliancePolicy('test', 11, parsed.policy)
    const readBack = storage.readCompliancePolicy('test', 11)
    expect(readBack).toBeDefined()
    expect(readBack!.version).toBe(4)
    expect(readBack!.mode).toBe('games_only')
    expect(readBack!.takedownNotice).toBe('小游戏临时下架')

    // Runtime eviction test: single-player game (NO room: scope, NOT in legacy IDs) registered with miniAppKind='game'
    // must be evicted immediately when refreshCompliancePolicy receives games_only, even without resolved-meta on disk.
    let policyPayload: Record<string, unknown> = {
      enabled: true,
      policy: {
        version: 4,
        mode: 'games_only',
        effective_for_user: true,
        market_miniapp_entry_enabled: true,
        game_entry_enabled: false,
        takedown_notice: '小游戏临时下架',
      },
    }
    const runtime = new ArkmeDesktopMiniAppRuntime({
      environment: 'test',
      storageRootDir: tmpDir,
      bundleCacheDir: path.join(tmpDir, 'bundles'),
      currentUserId: async () => 11,
      extensionPost: async () => policyPayload as never,
      invokeRuntime: async () => ({ ok: true, result: {} }),
    })
    try {
      // Register a synthetic active cloud session for a single-player game (no room scopes, no disk meta).
      const rtAny = runtime as unknown as {
        registerSession: (port: number, input: Record<string, unknown>) => { sessionId: string }
        sessions: Map<string, unknown>
      }
      const gameSummary = rtAny.registerSession(12345, {
        sourceKind: 'cloud',
        extensionId: 'mp-1234567890abcdef1234567890abcdef',
        trustTier: 'community',
        miniAppKind: 'game',
        name: '单机小游戏',
        description: '',
        version: '1.0.0',
        entry: 'index.html',
        rootDir: tmpDir,
        webSha256: 'a'.repeat(64),
        installationId: 'inst-1',
        storageSchemaVersion: 1,
        grantsConfirmed: true,
        grantedPermissions: [],
        launchSource: 'desktop',
        userId: 11,
        permissions: [{ scope: 'storage:private', default_range: 'created_by_app', reason: '', required: true }],
      })
      const utilSummary = rtAny.registerSession(12345, {
        sourceKind: 'cloud',
        extensionId: 'mp-abcdef1234567890abcdef1234567890',
        trustTier: 'community',
        miniAppKind: 'app',
        name: '实用工具',
        description: '',
        version: '1.0.0',
        entry: 'index.html',
        rootDir: tmpDir,
        webSha256: 'b'.repeat(64),
        installationId: 'inst-2',
        storageSchemaVersion: 1,
        grantsConfirmed: true,
        grantedPermissions: [],
        launchSource: 'desktop',
        userId: 11,
        permissions: [{ scope: 'storage:private', default_range: 'created_by_app', reason: '', required: true }],
      })
      expect(rtAny.sessions.has(gameSummary.sessionId)).toBe(true)
      expect(rtAny.sessions.has(utilSummary.sessionId)).toBe(true)

      // Refresh with games_only -> single-player game evicted, utility app preserved!
      await runtime.refreshCompliancePolicy({ force: true })
      expect(rtAny.sessions.has(gameSummary.sessionId)).toBe(false)
      expect(rtAny.sessions.has(utilSummary.sessionId)).toBe(true)

      // Refresh with market_off -> community utility evicted too!
      policyPayload = {
        enabled: true,
        policy: {
          version: 5,
          mode: 'market_off',
          effective_for_user: true,
          market_miniapp_entry_enabled: false,
          game_entry_enabled: false,
          takedown_notice: '市集小程序已下架',
        },
      }
      await runtime.refreshCompliancePolicy({ force: true })
      expect(rtAny.sessions.has(utilSummary.sessionId)).toBe(false)
    } finally {
      await runtime.close()
    }
  })
})
