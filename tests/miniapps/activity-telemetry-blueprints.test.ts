// @vitest-environment jsdom
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ACTIVITY_LEDGER_ACTION_CHUNKS_PATH,
  ACTIVITY_LEDGER_BATCH_PATH,
  ActivityLedgerClient,
  type ActivityActionChunk,
  type ActivityLedgerEvent,
  type ActivityLedgerRuntime,
} from '../../src/services/activity-ledger-client.js'
import {
  ArkmeDesktopMiniAppRuntime,
  type DesktopMiniAppSessionSummary,
} from '../../src/miniapps/desktop-runtime.js'
import {
  MINIAPP_BLUEPRINTS,
  generateMiniAppBlueprintFiles,
  writeMiniAppBlueprint,
  type MiniAppBlueprint,
} from '../../src/miniapps/blueprints.js'
import { ARKME_UI_SCRIPT } from '../../src/miniapps/native-ui.generated.js'
import { buildServerContractManifest } from '../../src/miniapps/publisher.js'
import { applyDeterministicManifestFixes } from '../../src/miniapps/self-heal.js'
import {
  MINIAPP_PLACEHOLDER_ICON_PNG_BASE64,
  generateMiniAppTemplateFiles,
  writeMiniAppTemplateProject,
} from '../../src/miniapps/template.js'
import { validateMiniAppManifest, verifyMiniAppDirectory } from '../../src/miniapps/validator.js'
import { ARKME_MINIAPP_ARKO_SKILL_MD } from '../../src/miniapps/arko-skill.js'
import { EXTERNAL_AGENT_MINIAPP_SKILL_MD } from '../../src/miniapps/external-skill.js'
import {
  ArkmeMiniAppPlayerModal,
  buildInitialSelectedGrants,
} from '../../src/client/ArkmeMiniAppPlayerModal.js'
import { createMiniAppSDK, createNodeMockTransport } from '../../src/miniapps/sdk-runtime.js'
import { MockMiniAppBridge } from '../helpers/miniapps-mock-bridge.js'
import { dispatchArkmeHostOperation } from '../../src/host-api.js'
import type { MiniAppManifestV0 } from '../../src/miniapps/types.js'

const FORBIDDEN_SECRET_TERMS = [
  'password',
  'passwd',
  'pwd',
  'token',
  'secret',
  'authorization',
  'cookie',
  'apikey',
  'privatekey',
]

function hasForbiddenSecretKey(metrics: Record<string, unknown> | undefined): boolean {
  if (!metrics) return false
  return Object.keys(metrics).some((k) => {
    const lower = k.toLowerCase()
    const compact = lower.replace(/[_-]/g, '')
    return FORBIDDEN_SECRET_TERMS.some((term) => lower.includes(term) || compact.includes(term))
  })
}

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []
const activeClients: ActivityLedgerClient[] = []
const mountedRoots: Root[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function findButton(label: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent === label)
  if (!btn) throw new Error(`Button not found: ${label}`)
  return btn
}

interface CapturedActivityCall {
  op: 'begin' | 'emit' | 'end'
  params: Record<string, unknown>
  result: Record<string, unknown>
}

async function bootBlueprintWithActivityCapture(
  blueprint: MiniAppBlueprint,
  overrides: Record<string, unknown> = {},
) {
  document.body.innerHTML = '<main id="app"></main>'
  delete (window as unknown as { arkmeUI?: unknown }).arkmeUI
  const localData: Record<string, string> = {}
  const eventHandlers = new Map<string, Array<(payload: unknown) => void>>()
  const captured: CapturedActivityCall[] = []
  let seqByActivity = new Map<string, number>()
  let nextId = 0

  const activity = {
    capabilities: vi.fn(async () => ({ supported: true, version: 2, granted: true, paused: false })),
    begin: vi.fn(async (params: Record<string, unknown>) => {
      nextId += 1
      const activity_id = `act_bp_${blueprint}_${nextId}`
      seqByActivity.set(activity_id, 0)
      const result = { ok: true, activity_id, queued: true, granted: true }
      captured.push({ op: 'begin', params, result })
      return result
    }),
    emit: vi.fn(async (params: Record<string, unknown>) => {
      const aid = String(params.activity_id || 'implicit')
      const nextSeq = (seqByActivity.get(aid) ?? 0) + 1
      seqByActivity.set(aid, nextSeq)
      const result = { ok: true, queued: true, seq: nextSeq, granted: true }
      captured.push({ op: 'emit', params, result })
      return result
    }),
    end: vi.fn(async (params: Record<string, unknown>) => {
      const aid = String(params.activity_id || '')
      const total_actions = seqByActivity.get(aid) ?? 0
      const result = { ok: true, activity_id: aid, queued: true, total_actions, granted: true }
      captured.push({ op: 'end', params, result })
      return result
    }),
  }

  const mp = {
    ready: async () => ({}),
    onEvent: vi.fn((eventName: string, fn: (payload: unknown) => void) => {
      const list = eventHandlers.get(eventName) ?? []
      list.push(fn)
      eventHandlers.set(eventName, list)
      return () => {}
    }),
    local: {
      get: async () => ({ items: { ...localData } }),
      set: async ({ items }: { items: Record<string, string> }) => {
        Object.assign(localData, items)
        return {}
      },
    },
    activity,
    ...overrides,
  }

  ;(window as unknown as { mp: unknown }).mp = mp
  new Function('window', 'document', ARKME_UI_SCRIPT)(window, document)

  const files = generateMiniAppBlueprintFiles({
    blueprint,
    name: `测试-${blueprint}`,
    description: '用于验证六套蓝图默认行为账本语义埋点与隐私边界',
    version: '1.0.0',
  })
  const manifest = JSON.parse(String(files['manifest.json'])) as MiniAppManifestV0
  new Function('window', 'document', String(files['assets/app.js']))(window, document)
  await vi.waitFor(() => expect(document.querySelector('button')).not.toBeNull())

  return {
    manifest,
    captured,
    activity,
    emitHostEvent: (name: string, payload: unknown = {}) => {
      for (const fn of eventHandlers.get(name) ?? []) fn(payload)
    },
  }
}

beforeEach(() => {
  document.body.innerHTML = '<main id="app"></main>'
  window.scrollTo = vi.fn()
  delete (window as unknown as { arkmeUI?: unknown }).arkmeUI
})

afterEach(async () => {
  while (mountedRoots.length > 0) {
    const r = mountedRoots.pop()!
    act(() => { r.unmount() })
  }
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (activeClients.length > 0) {
    activeClients.pop()!.dispose()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('Wave A: All 6 Blueprints Real Runtime Event Verification', () => {
  it.each(MINIAPP_BLUEPRINTS)('blueprint %s declares optional activity:write + semantic activity_spec and passes validator + server manifest preservation', (blueprint) => {
    const dir = makeTempDir(`bp-verify-${blueprint}-`)
    writeMiniAppBlueprint(dir, {
      blueprint,
      name: `蓝图-${blueprint}`,
      description: '验证六套蓝图默认接入活动足迹声明与静态体检',
      version: '1.0.0',
    })
    const report = verifyMiniAppDirectory(dir)
    expect(report.ok).toBe(true)
    expect(report.errors).toEqual([])
    expect(report.stats.detectedScopes).toContain('activity:write')

    const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as MiniAppManifestV0
    const actPerm = manifest.permissions.find((p) => p.scope === 'activity:write')
    expect(actPerm).toBeDefined()
    expect(actPerm!.required).toBe(false)
    expect(actPerm!.default_range).toBe('all')
    expect(manifest.activity_spec?.spec_version).toBe(1)
    expect(manifest.activity_spec?.mode).toBe('semantic')
    expect((manifest.activity_spec?.activities?.length ?? 0)).toBeGreaterThan(0)
    expect((manifest.activity_spec?.actions?.length ?? 0)).toBeGreaterThan(0)

    const serverManifest = buildServerContractManifest(manifest)
    expect(serverManifest.activity_spec).toEqual(manifest.activity_spec)
  })

  it('executes all 6 blueprints in a real runtime harness and verifies declared semantic events and privacy boundaries', async () => {
    const assertEventsMatchSpec = (manifest: MiniAppManifestV0, captured: CapturedActivityCall[]) => {
      const activityKinds = new Set((manifest.activity_spec?.activities ?? []).map((a) => a.kind))
      const actionKinds = new Set((manifest.activity_spec?.actions ?? []).map((a) => a.kind))
      const begins = captured.filter((c) => c.op === 'begin')
      const emits = captured.filter((c) => c.op === 'emit')
      const ends = captured.filter((c) => c.op === 'end')

      expect(begins.length).toBeGreaterThan(0)
      expect(emits.length).toBeGreaterThan(0)
      expect(ends.length).toBeGreaterThan(0)
      for (const b of begins) {
        expect(activityKinds.has(String(b.params.kind))).toBe(true)
        expect(hasForbiddenSecretKey(b.params.metrics as Record<string, unknown> | undefined)).toBe(false)
      }
      for (const e of emits) {
        expect(actionKinds.has(String(e.params.kind))).toBe(true)
        expect(hasForbiddenSecretKey(e.params.metrics as Record<string, unknown> | undefined)).toBe(false)
      }
      for (const end of ends) {
        expect(typeof end.params.activity_id).toBe('string')
        expect(hasForbiddenSecretKey(end.params.metrics as Record<string, unknown> | undefined)).toBe(false)
      }
    }

    // 1. habit-tracker: checkin commit + reminder time update
    {
      const { manifest, captured } = await bootBlueprintWithActivityCapture('habit-tracker')
      findButton('完成打卡').click()
      await vi.waitFor(() => expect(captured.some((c) => c.op === 'end')).toBe(true))
      findButton('提醒时间：09:00').click()
      await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBeNull())
      findButton('确定').click()
      await vi.waitFor(() => expect(captured.filter((c) => c.op === 'emit').length).toBe(2))
      assertEventsMatchSpec(manifest, captured)
      expect(captured.filter((c) => c.op === 'emit').map((c) => c.params.kind)).toEqual([
        'habit.checkin.committed',
        'habit.reminder.updated',
      ])
    }

    // 2. ledger-list: entry added + entry deleted
    {
      const { manifest, captured } = await bootBlueprintWithActivityCapture('ledger-list')
      const inputs = document.querySelectorAll('input')
      inputs[0]!.value = '午餐'
      inputs[1]!.value = '28.50'
      findButton('添加条目').click()
      await vi.waitFor(() => expect(captured.some((c) => c.op === 'emit' && c.params.kind === 'ledger.entry.added')).toBe(true))
      findButton('删除').click()
      await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBeNull())
      findButton('确定').click()
      await vi.waitFor(() => expect(captured.some((c) => c.op === 'emit' && c.params.kind === 'ledger.entry.deleted')).toBe(true))
      assertEventsMatchSpec(manifest, captured)
    }

    // 3. insight-dashboard: summary load + refresh
    {
      const summary = vi.fn(async () => ({ days: 5, record_count: 14, words_count: 3200, record_min: 42 }))
      const { manifest, captured } = await bootBlueprintWithActivityCapture('insight-dashboard', {
        data: { stats: { summary } },
      })
      await vi.waitFor(() => expect(captured.filter((c) => c.op === 'end').length).toBe(1))
      findButton('刷新统计').click()
      await vi.waitFor(() => expect(captured.filter((c) => c.op === 'end').length).toBe(2))
      assertEventsMatchSpec(manifest, captured)
      expect(captured.filter((c) => c.op === 'emit')[0]!.params.metrics).toEqual({
        days: 5,
        record_count: 14,
        words_count: 3200,
        record_min: 42,
      })
    }

    // 4. ai-utility: AI task completed without leaking raw prompt text into metrics
    {
      const secretPromptText = '绝密内部会议记录_不要出现在指标中'
      const complete = vi.fn(async () => ({ content: '1. 核对数据\n2. 发送总结' }))
      const { manifest, captured } = await bootBlueprintWithActivityCapture('ai-utility', {
        ai: { complete },
      })
      document.querySelector('textarea')!.value = secretPromptText
      findButton('整理为行动清单').click()
      await vi.waitFor(() => expect(captured.some((c) => c.op === 'end' && c.params.status === 'completed')).toBe(true))
      assertEventsMatchSpec(manifest, captured)
      expect(JSON.stringify(captured)).not.toContain(secretPromptText)
      expect(captured.find((c) => c.op === 'emit')!.params.metrics).toMatchObject({
        slot: 'text.fast',
        input_chars: secretPromptText.length,
      })
    }

    // 5. arcade-game: move -> restart (abandoned) -> winning move (completed)
    {
      const { manifest, captured } = await bootBlueprintWithActivityCapture('arcade-game')
      document.querySelector<HTMLButtonElement>('[aria-label="第1高亮"], [aria-label="第1格亮"]')!.click()
      await vi.waitFor(() => expect(captured.some((c) => c.op === 'emit' && c.params.kind === 'game.move.resolved')).toBe(true))
      findButton('重新开始').click()
      await vi.waitFor(() => expect(captured.some((c) => c.op === 'end' && c.params.status === 'abandoned')).toBe(true))
      document.querySelector<HTMLButtonElement>('[aria-label="第5格暗"]')!.click()
      await vi.waitFor(() => expect(captured.some((c) => c.op === 'end' && c.params.status === 'completed')).toBe(true))
      assertEventsMatchSpec(manifest, captured)
      const completedEnd = captured.find((c) => c.op === 'end' && c.params.status === 'completed')!
      expect(completedEnd.params.metrics).toMatchObject({ steps: 1, lit_count: 9, won: true })
    }

    // 6. party-room: owner-only match events & ZERO opponent private data
    {
      let roomState = {
        room_id: 'room_1',
        status: 'waiting',
        room_version: 1,
        max_seats: 2,
        my_seat_index: 0,
        seats: [
          { seat_index: 0, occupied: true, is_self: true, display_name: '我本人', member_token: 'self_tok_1', ready: false },
          {
            seat_index: 1,
            occupied: true,
            is_self: false,
            display_name: '对手隐私昵称Alice',
            member_token: 'opp_secret_tok_999',
            avatar_url: 'https://private.cdn/alice-secret.png',
            ready: true,
          },
        ],
      }
      const roomApi = {
        getContext: async () => ({ in_room: true, room_id: 'room_1', access_mode: 'open_invite' }),
        getSnapshot: async () => roomState,
        createOpenRoom: async () => ({ room_id: 'room_1', room: roomState }),
        claimSeat: async () => roomState,
        setReady: async ({ ready }: { ready: boolean }) => {
          roomState = {
            ...roomState,
            room_version: roomState.room_version + 1,
            seats: roomState.seats.map((s) => (s.is_self ? { ...s, ready } : s)),
          }
          return roomState
        },
      }
      const { manifest, captured, emitHostEvent } = await bootBlueprintWithActivityCapture('party-room', { room: roomApi })
      await vi.waitFor(() => expect(document.body.textContent).toContain('我本人 · 未准备'))
      findButton('准备 / 取消准备').click()
      await vi.waitFor(() => expect(captured.some((c) => c.op === 'emit' && c.params.kind === 'room.self.ready')).toBe(true))

      // Transition room to finished via host event -> triggers end('completed')
      roomState = { ...roomState, status: 'finished', room_version: roomState.room_version + 1 }
      emitHostEvent('room.changed', {})
      await vi.waitFor(() => expect(captured.some((c) => c.op === 'end' && c.params.status === 'completed')).toBe(true))

      assertEventsMatchSpec(manifest, captured)
      const serialized = JSON.stringify(captured)
      expect(serialized).not.toContain('对手隐私昵称Alice')
      expect(serialized).not.toContain('opp_secret_tok_999')
      expect(serialized).not.toContain('alice-secret.png')
    }
  })
})

describe('Wave A: Desktop Runtime mp.activity.*, activity:write Default-ON vs Confirmed-Declined, and Modal UI', () => {
  function createLedgerHarness(options: { policyTtlMs?: number } = {}) {
    const sentEvents: ActivityLedgerEvent[] = []
    const sentChunks: ActivityActionChunk[] = []
    let policyGetCalls = 0
    let policy = {
      policy_epoch: 1,
      paused: false,
      disabled_domains: [] as string[],
      disabled_targets: [] as string[],
      delete_fences_count: 0,
      updated_at: 1_796_100_000_000,
    }
    const runtime: ActivityLedgerRuntime = {
      accountScopedSession: async () => ({ userId: 5001, accessToken: 'tok-5001', refreshToken: 'ref-5001' }),
      requireSession: async () => ({ userId: 5001, accessToken: 'tok-5001', refreshToken: 'ref-5001' }),
      authenticatedMemoryCoreGet: async <T>() => {
        policyGetCalls += 1
        return { ...policy } as T
      },
      authenticatedMemoryCorePost: async <T>(reqPath: string, body: Record<string, unknown>) => {
        if (reqPath === ACTIVITY_LEDGER_BATCH_PATH) {
          const evs = (body.events as ActivityLedgerEvent[]) ?? []
          sentEvents.push(...evs)
          return { accepted: evs.length, policy_epoch: policy.policy_epoch } as T
        }
        if (reqPath === ACTIVITY_LEDGER_ACTION_CHUNKS_PATH) {
          const chunks = (body.chunks as ActivityActionChunk[]) ?? []
          sentChunks.push(...chunks)
          return {
            accepted_chunks: chunks.length,
            accepted_actions: chunks.reduce((s, c) => s + c.actions.length, 0),
            policy_epoch: policy.policy_epoch,
          } as T
        }
        return {} as T
      },
    }
    const ledger = new ActivityLedgerClient(
      runtime,
      options.policyTtlMs === undefined ? {} : { policyTtlMs: options.policyTtlMs },
    )
    activeClients.push(ledger)
    return {
      ledger,
      sentEvents,
      sentChunks,
      policyGetCalls: () => policyGetCalls,
      setPolicy(next: Partial<typeof policy>) {
        policy = { ...policy, ...next }
      },
    }
  }

  it('handles mp.activity.{capabilities,begin,emit,end} across unconfirmed, granted, paused, declined, and close/shutdown flush', async () => {
    const appDir = makeTempDir('runtime-activity-app-')
    const cacheDir = makeTempDir('runtime-activity-cache-')
    writeMiniAppBlueprint(appDir, {
      blueprint: 'arcade-game',
      name: '点亮方块',
      description: '验证桌面运行时 mp.activity 全链路',
      version: '1.2.3',
    })
    const extId = 'mp-abcdef0123456789abcdef0123456789'
    const harness = createLedgerHarness()
    await harness.ledger.syncPolicy({ force: true })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 5001,
      webPort: 34567,
      cacheDirectory: cacheDir,
      activityLedger: harness.ledger,
    })
    activeRuntimes.push(runtime)

    // 1. First-time open: activity:write is pre-populated in unconfirmed grants (default-ON candidate),
    //    yet grantsConfirmed is false so bridge capabilities & calls degrade gracefully with granted: false.
    const session = await runtime.openLocal({ distDir: appDir, extensionId: extId })
    expect(session.grantsConfirmed).toBe(false)
    expect(session.grantedPermissions).toEqual([{ scope: 'activity:write', range: 'all' }])

    const unconfirmedCap = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'c1', source: 'web', target: 'host', method: 'mp.activity.capabilities', params: {} },
    })
    expect((unconfirmedCap.reply?.result as { ok: boolean; data: unknown }).ok).toBe(true)
    expect((unconfirmedCap.reply?.result as { data: unknown }).data).toEqual({
      supported: true,
      version: 2,
      granted: false,
      paused: false,
    })

    const unconfirmedBegin = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'b1', source: 'web', target: 'host', method: 'mp.activity.begin', params: { kind: 'game.round' } },
    })
    expect((unconfirmedBegin.reply?.result as { ok: boolean; data: unknown }).ok).toBe(true)
    expect((unconfirmedBegin.reply?.result as { data: unknown }).data).toEqual({
      ok: false,
      queued: false,
      granted: false,
      reason: 'permission_denied',
    })

    // 2. Confirm WITH activity:write granted -> begin/emit/end records & flushes host-enforced events and action chunks
    const confirmed = await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'activity:write', range: 'all' }],
    })
    expect(confirmed.grantsConfirmed).toBe(true)

    const grantedCap = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'c2', source: 'web', target: 'host', method: 'mp.activity.capabilities', params: {} },
    })
    expect((grantedCap.reply?.result as { data: unknown }).data).toEqual({
      supported: true,
      version: 2,
      granted: true,
      paused: false,
    })

    const beginRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'b2', source: 'web', target: 'host', method: 'mp.activity.begin', params: { kind: 'game.round', summary: '第1局' } },
    })
    const beginData = (beginRes.reply?.result as { data: { ok: boolean; activity_id: string; queued: boolean; granted: boolean } }).data
    expect(beginData.ok).toBe(true)
    expect(beginData.activity_id).toMatch(/^act_[0-9a-f]{24}$/)

    const emit1 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'e1', source: 'web', target: 'host', method: 'mp.activity.emit',
        params: { activity_id: beginData.activity_id, action_key: 'r1:step:1', kind: 'game.move.resolved', summary: '第1步', metrics: { step: 1, api_key: 'blocked' } },
      },
    })
    expect((emit1.reply?.result as { data: unknown }).data).toEqual({ ok: true, queued: true, seq: 1, granted: true })

    const emit2 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'e2', source: 'web', target: 'host', method: 'mp.activity.emit',
        params: { activity_id: beginData.activity_id, action_key: 'r1:step:2', kind: 'game.move.resolved', summary: '第2步', metrics: { step: 2, won: true } },
      },
    })
    expect((emit2.reply?.result as { data: unknown }).data).toEqual({ ok: true, queued: true, seq: 2, granted: true })

    const endRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'end1', source: 'web', target: 'host', method: 'mp.activity.end',
        params: { activity_id: beginData.activity_id, status: 'completed', summary: '通关', duration_ms: 999_999_999, metrics: { steps: 2 } },
      },
    })
    expect((endRes.reply?.result as { data: unknown }).data).toEqual({
      ok: true,
      activity_id: beginData.activity_id,
      queued: true,
      total_actions: 2,
      granted: true,
    })

    await vi.waitFor(() => {
      expect(harness.sentEvents.some((e) => e.activity_id === beginData.activity_id)).toBe(true)
      expect(harness.sentChunks.some((c) => c.activity_id === beginData.activity_id)).toBe(true)
    })

    const summaryEvt = harness.sentEvents.find((e) => e.activity_id === beginData.activity_id)!
    expect(summaryEvt).toMatchObject({
      schema_version: 2,
      module: 'miniapp',
      target_id: extId,
      target_name: '点亮方块',
      kind: 'game.round',
      authority: 'miniapp_reported',
      origin: 'user',
      manifest_version: '1.2.3',
      event_spec_version: 1,
      policy_epoch: 1,
      action_stream_ref: { total_actions: 2, max_seq: 2, status: 'complete' },
      metric_agg: { steps: 'max', lit_count: 'last' },
    })
    // Host-enforced duration ceiling prevented spoofed 999_999_999ms duration
    expect(summaryEvt.duration_ms).toBeLessThan(120_000)

    const chunk = harness.sentChunks.find((c) => c.activity_id === beginData.activity_id)!
    expect(chunk.content_hash).toMatch(/^[a-f0-9]{64}$/)
    expect(chunk.actions.map((a) => a.seq)).toEqual([1, 2])
    expect(chunk.actions[0]!.metrics).toEqual({ step: 1 })

    // 3. Paused policy gracefully downgrades begin/emit/end
    harness.setPolicy({ policy_epoch: 2, paused: true })
    await harness.ledger.syncPolicy({ force: true })
    const pausedCap = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'c3', source: 'web', target: 'host', method: 'mp.activity.capabilities', params: {} },
    })
    expect((pausedCap.reply?.result as { data: unknown }).data).toEqual({
      supported: true,
      version: 2,
      granted: true,
      paused: true,
    })
    const pausedBegin = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'b3', source: 'web', target: 'host', method: 'mp.activity.begin', params: { kind: 'game.round' } },
    })
    expect((pausedBegin.reply?.result as { data: unknown }).data).toEqual({
      ok: false,
      queued: false,
      granted: true,
      reason: 'policy_paused',
    })

    // 4. Unpause, open an unfinished activity while granted, and verify closeSession() finalizes & flushes action chunks
    harness.setPolicy({ policy_epoch: 3, paused: false })
    await harness.ledger.syncPolicy({ force: true })
    runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'V-unended' })
    const openBegin = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-unended',
      envelope: { v: 1, type: 'request', id: 'b4', source: 'web', target: 'host', method: 'mp.activity.begin', params: { kind: 'game.round', summary: '未完成对局' } },
    })
    const openActId = (openBegin.reply?.result as { data: { activity_id: string } }).data.activity_id
    await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-unended',
      envelope: { v: 1, type: 'request', id: 'e4', source: 'web', target: 'host', method: 'mp.activity.emit', params: { activity_id: openActId, kind: 'game.move.resolved', metrics: { step: 1 } } },
    })
    runtime.closeSession({ sessionId: session.sessionId, visitId: 'V-unended', durationMs: 2_500 })
    await vi.waitFor(() => {
      expect(harness.sentChunks.some((c) => c.activity_id === openActId)).toBe(true)
      expect(harness.sentEvents.some((e) => e.activity_id === openActId && e.metrics?.status === 'abandoned')).toBe(true)
    })

    // 5. Explicitly decline activity:write via toggle, then restart runtime from persisted grants-v1.json
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      toggle: { scope: 'activity:write', enabled: false },
    })
    await runtime.close()

    const restarted = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 5001,
      webPort: 34567,
      cacheDirectory: cacheDir,
      activityLedger: harness.ledger,
    })
    activeRuntimes.push(restarted)
    const reopened = await restarted.openLocal({ distDir: appDir, extensionId: extId })
    expect(reopened.grantsConfirmed).toBe(true)
    expect(reopened.grantedPermissions.some((g) => g.scope === 'activity:write')).toBe(false)
  })

  it('ArkmeMiniAppPlayerModal defaults activity:write ON when unconfirmed and NEVER overrides a confirmed declined install', () => {
    const baseSession: DesktopMiniAppSessionSummary = {
      sessionId: 'sess_modal_activity_1',
      sourceKind: 'cloud',
      extensionId: 'mp-11111111111111111111111111111111',
      name: '点亮方块',
      description: '益智小游戏',
      version: '1.0.0',
      entry: 'index.html',
      previewUrl: 'http://127.0.0.1:41234/miniapp-preview/sess/index.html',
      storageSchemaVersion: 1,
      grantsConfirmed: false,
      grantedPermissions: [],
      permissions: [
        { scope: 'activity:write', required: false, default_range: 'all', reason: '记录对局成绩' },
        { scope: 'notification:send', required: false, default_range: 'all', reason: '提醒回来玩' },
      ],
      createdAt: Date.now(),
    }

    // Unconfirmed: activity:write default ON (range: 'all'), notification:send default OFF
    const initialUnconfirmed = buildInitialSelectedGrants(baseSession)
    expect(initialUnconfirmed['activity:write']).toEqual({ enabled: true, range: 'all' })
    expect(initialUnconfirmed['notification:send']).toEqual({ enabled: false, range: 'all' })

    // Confirmed with activity:write explicitly declined: strictly stays OFF!
    const confirmedDeclined = buildInitialSelectedGrants({
      ...baseSession,
      grantsConfirmed: true,
      grantedPermissions: [],
    })
    expect(confirmedDeclined['activity:write']).toEqual({ enabled: false, range: 'all' })

    // Render consent modal and verify label, disclosure, and checkbox default-checked state
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    mountedRoots.push(root)
    act(() => {
      root.render(React.createElement(ArkmeMiniAppPlayerModal, {
        session: baseSession,
        onClose: () => {},
      }))
    })
    expect(document.body.textContent).toContain('记录应用内活动足迹')
    expect(document.body.textContent).toContain('允许此小程序记录你在其中的操作过程与结果（仅本人与私密 Arko 可见，可随时关闭或删除）')
    const actCheckbox = document.querySelector<HTMLInputElement>('[data-miniapp-optional-scope="activity:write"]')!
    const notifCheckbox = document.querySelector<HTMLInputElement>('[data-miniapp-optional-scope="notification:send"]')!
    expect(actCheckbox.checked).toBe(true)
    expect(notifCheckbox.checked).toBe(false)

    // Upgrade from pre-Wave-A (previouslyDeclaredScopes lacks activity:write): newly introduced activity:write defaults ON!
    const upgradedFromPreWaveA = buildInitialSelectedGrants({
      ...baseSession,
      grantsConfirmed: false,
      grantedPermissions: [],
      previouslyDeclaredScopes: ['storage:private'],
    })
    expect(upgradedFromPreWaveA['activity:write']).toEqual({ enabled: true, range: 'all' })

    // Upgrade from Wave-A where user PREVIOUSLY saw and explicitly DECLINED activity:write: MUST stay OFF!
    const upgradedPreservingDeclineSession: DesktopMiniAppSessionSummary = {
      ...baseSession,
      version: '1.0.2',
      grantsConfirmed: false,
      grantedPermissions: [],
      previouslyDeclaredScopes: ['storage:private', 'activity:write'],
    }
    const upgradedPreservingDecline = buildInitialSelectedGrants(upgradedPreservingDeclineSession)
    expect(upgradedPreservingDecline['activity:write']).toEqual({ enabled: false, range: 'all' })

    act(() => {
      root.render(React.createElement(ArkmeMiniAppPlayerModal, {
        session: upgradedPreservingDeclineSession,
        onClose: () => {},
      }))
    })
    const declinedCheckbox = document.querySelector<HTMLInputElement>('[data-miniapp-optional-scope="activity:write"]')!
    expect(declinedCheckbox.checked).toBe(false)
  })

  it('persists declaredScopes across upgrades so newly added activity:write defaults ON while prior decline stays OFF', async () => {
    const appDir = makeTempDir('runtime-upgrade-consent-app-')
    const cacheDir = makeTempDir('runtime-upgrade-consent-cache-')
    const extId = 'mp-20261201000000000000000000000001'
    const writeManifest = (version: string, permissions: Array<Record<string, unknown>>) => {
      writeFileSync(path.join(appDir, 'index.html'), `<!doctype html><html><body>v${version}</body></html>`, 'utf8')
      writeFileSync(
        path.join(appDir, 'manifest.json'),
        JSON.stringify({
          format_version: 2,
          name: '升级授权测试',
          description: '验证升级时 activity:write 默认勾选与拒授继承',
          version,
          entry: 'index.html',
          permissions,
        }),
        'utf8',
      )
    }

    const makeRuntime = () => {
      const rt = new ArkmeDesktopMiniAppRuntime({
        extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 5001,
        webPort: 34567,
        cacheDirectory: cacheDir,
      })
      activeRuntimes.push(rt)
      return rt
    }

    // 1. User installs pre-Wave-A v1.0.0 declaring only storage:private and confirms.
    writeManifest('1.0.0', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存本地状态' },
    ])
    const rt1 = makeRuntime()
    const s1 = await rt1.openLocal({ distDir: appDir, extensionId: extId })
    await rt1.confirmGrants({
      sessionId: s1.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })

    // 2. Author upgrades to Wave-A v1.0.1 adding optional activity:write -> restart runtime from grants-v1.json
    writeManifest('1.0.1', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存本地状态' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '记录使用足迹' },
    ])
    const rt2 = makeRuntime()
    const s2 = await rt2.openLocal({ distDir: appDir, extensionId: extId })
    expect(s2.grantsConfirmed).toBe(false)
    expect(s2.previouslyDeclaredScopes).toEqual(['storage:private'])
    expect(buildInitialSelectedGrants(s2)['activity:write']).toEqual({ enabled: true, range: 'all' })

    // 3. User explicitly declines activity:write on v1.0.1 (only grants storage:private).
    await rt2.confirmGrants({
      sessionId: s2.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })

    // 4. Author ships v1.0.2 still declaring activity:write -> restarted runtime MUST keep activity:write OFF!
    writeManifest('1.0.2', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存本地状态' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '记录使用足迹' },
    ])
    const rt3 = makeRuntime()
    const s3 = await rt3.openLocal({ distDir: appDir, extensionId: extId })
    expect(s3.grantsConfirmed).toBe(false)
    expect(s3.previouslyDeclaredScopes).toEqual(['storage:private', 'activity:write'])
    expect(s3.grantedPermissions.some((g) => g.scope === 'activity:write')).toBe(false)
    expect(buildInitialSelectedGrants(s3)['activity:write']).toEqual({ enabled: false, range: 'all' })

    // 5. If user later opts IN on v1.0.2 and upgrades to v1.0.3 -> stays ON!
    await rt3.confirmGrants({
      sessionId: s3.sessionId,
      grants: [
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'activity:write', range: 'all' },
      ],
    })
    writeManifest('1.0.3', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存本地状态' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '记录使用足迹' },
    ])
    const rt4 = makeRuntime()
    const s4 = await rt4.openLocal({ distDir: appDir, extensionId: extId })
    expect(s4.grantsConfirmed).toBe(false)
    expect(buildInitialSelectedGrants(s4)['activity:write']).toEqual({ enabled: true, range: 'all' })
  })

  it('Codex R1-F1/F2: legacy grants-v1.json without declaredScopes fails closed when history is unknown, recovers from cache or exact reopen, and syncs sibling sessions on decline', async () => {
    const appDir = makeTempDir('runtime-legacy-consent-app-')
    const cacheDir = makeTempDir('runtime-legacy-consent-cache-')
    const extId = 'mp-20261201000000000000000000000002'
    const installationId = `dsh-preview-5001-${extId}`
    const writeManifest = (version: string, permissions: Array<Record<string, unknown>>) => {
      writeFileSync(path.join(appDir, 'index.html'), `<!doctype html><html><body>legacy-v${version}</body></html>`, 'utf8')
      writeFileSync(
        path.join(appDir, 'manifest.json'),
        JSON.stringify({
          format_version: 2,
          name: '旧记录迁移测试',
          description: '验证旧 grants-v1.json 无 declaredScopes 与双会话同步',
          version,
          entry: 'index.html',
          permissions,
        }),
        'utf8',
      )
    }

    const makeRuntime = () => {
      const rt = new ArkmeDesktopMiniAppRuntime({
        extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 5001,
        webPort: 34567,
        cacheDirectory: cacheDir,
      })
      activeRuntimes.push(rt)
      return rt
    }

    // A. Legacy grants-v1.json (written before declaredScopes existed) with NO cached old manifest -> fail-closed OFF!
    const oldSha = 'a'.repeat(64)
    writeFileSync(
      path.join(cacheDir, 'grants-v1.json'),
      JSON.stringify({
        schemaVersion: 1,
        entries: {
          [installationId]: {
            installationId,
            extensionId: extId,
            version: '1.0.0',
            webSha256: oldSha,
            grants: [{ scope: 'storage:private', range: 'created_by_app' }],
            updatedAt: Date.now() - 1000,
          },
        },
      }),
      'utf8',
    )
    writeManifest('1.0.1', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存本地状态' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '记录使用足迹' },
    ])
    const rtUnknown = makeRuntime()
    const sUnknown = await rtUnknown.openLocal({ distDir: appDir, extensionId: extId })
    expect(sUnknown.grantsConfirmed).toBe(false)
    expect(sUnknown.priorDeclaredScopesUnknown).toBe(true)
    expect(buildInitialSelectedGrants(sUnknown)['activity:write']).toEqual({ enabled: false, range: 'all' })

    // B. Legacy grants-v1.json WITH cached old manifest lacking activity:write -> recovers history & defaults ON!
    const oldCachePkgDir = path.join(cacheDir, `${extId}-1.0.0-${oldSha.slice(0, 12)}`)
    mkdirSync(oldCachePkgDir, { recursive: true })
    writeFileSync(
      path.join(oldCachePkgDir, 'manifest.json'),
      JSON.stringify({
        format_version: 2,
        name: '旧记录迁移测试',
        version: '1.0.0',
        entry: 'index.html',
        permissions: [{ scope: 'storage:private', required: true, default_range: 'created_by_app' }],
      }),
      'utf8',
    )
    const rtRecovered = makeRuntime()
    const sRecovered = await rtRecovered.openLocal({ distDir: appDir, extensionId: extId })
    expect(sRecovered.priorDeclaredScopesUnknown).toBeUndefined()
    expect(sRecovered.previouslyDeclaredScopes).toEqual(['storage:private'])
    expect(buildInitialSelectedGrants(sRecovered)['activity:write']).toEqual({ enabled: true, range: 'all' })

    // C. Dual unconfirmed sibling sessions (F2): declining activity:write in A immediately syncs B!
    const siblingA = await rtRecovered.openLocal({ distDir: appDir, extensionId: extId })
    const siblingB = await rtRecovered.openLocal({ distDir: appDir, extensionId: extId })
    expect(siblingA.grantsConfirmed).toBe(false)
    expect(siblingB.grantsConfirmed).toBe(false)

    await rtRecovered.confirmGrants({
      sessionId: siblingA.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })
    const latestAfterDecline = rtRecovered.getLatestSession()
    expect(latestAfterDecline?.sessionId).toBe(siblingB.sessionId)
    expect(latestAfterDecline?.grantsConfirmed).toBe(true)
    expect(latestAfterDecline?.previouslyDeclaredScopes).toEqual(['storage:private', 'activity:write'])
    expect(buildInitialSelectedGrants(latestAfterDecline!)['activity:write']).toEqual({ enabled: false, range: 'all' })
  })

  it('Codex R2-F1/F2/F3: strips stale candidate activity:write on cross-version sibling, preserves declined history across remove+readd, and refuses false confirmation when local manifest permissions diverge', async () => {
    const appDirA = makeTempDir('runtime-r2-app-a-')
    const appDirB = makeTempDir('runtime-r2-app-b-')
    const cacheDir = makeTempDir('runtime-r2-cache-')
    const extId = 'mp-20261201000000000000000000000003'
    const writeApp = (dir: string, version: string, html: string, permissions: Array<Record<string, unknown>>) => {
      writeFileSync(path.join(dir, 'index.html'), html, 'utf8')
      writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify({
          format_version: 2,
          name: 'R2 回归测试',
          description: '验证跨版本兄弟会话、移除再加权与本地 manifest 变化',
          version,
          entry: 'index.html',
          permissions,
        }),
        'utf8',
      )
    }

    const makeRuntime = () => {
      const rt = new ArkmeDesktopMiniAppRuntime({
        extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 5001,
        webPort: 34567,
        cacheDirectory: cacheDir,
      })
      activeRuntimes.push(rt)
      return rt
    }

    // F1: Fresh install opens v1.0.0 (A) and v1.0.1 (B) simultaneously -> both start with unconfirmed default activity:write
    writeApp(appDirA, '1.0.0', '<!doctype html><html><body>v1.0.0</body></html>', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '足迹' },
    ])
    writeApp(appDirB, '1.0.1', '<!doctype html><html><body>v1.0.1</body></html>', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '足迹' },
    ])
    const rt = makeRuntime()
    const sessA = await rt.openLocal({ distDir: appDirA, extensionId: extId })
    const sessB = await rt.openLocal({ distDir: appDirB, extensionId: extId })
    expect(sessA.grantedPermissions).toEqual([{ scope: 'activity:write', range: 'all' }])
    expect(sessB.grantedPermissions).toEqual([{ scope: 'activity:write', range: 'all' }])

    // User declines activity:write on A -> B must stay unconfirmed (different version) AND strip stale activity:write!
    await rt.confirmGrants({
      sessionId: sessA.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })
    const latestB = rt.getLatestSession()
    expect(latestB?.sessionId).toBe(sessB.sessionId)
    expect(latestB?.grantsConfirmed).toBe(false)
    expect(latestB?.grantedPermissions.some((g) => g.scope === 'activity:write')).toBe(false)
    expect(buildInitialSelectedGrants(latestB!)['activity:write']).toEqual({ enabled: false, range: 'all' })

    // F2: v2.0.0 removes activity:write and confirms; v3.0.0 re-adds activity:write -> MUST remain OFF!
    writeApp(appDirA, '2.0.0', '<!doctype html><html><body>v2.0.0</body></html>', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
    ])
    const sV2 = await rt.openLocal({ distDir: appDirA, extensionId: extId })
    await rt.confirmGrants({
      sessionId: sV2.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })
    writeApp(appDirA, '3.0.0', '<!doctype html><html><body>v3.0.0</body></html>', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '足迹' },
    ])
    const rtReload = makeRuntime()
    const sV3 = await rtReload.openLocal({ distDir: appDirA, extensionId: extId })
    expect(sV3.previouslyDeclaredScopes).toContain('activity:write')
    expect(buildInitialSelectedGrants(sV3)['activity:write']).toEqual({ enabled: false, range: 'all' })

    // F3: Same entry HTML & version, but local manifest adds required record:write in dir B -> confirming A MUST NOT mark B confirmed!
    const sharedHtml = '<!doctype html><html><body>same-entry</body></html>'
    writeApp(appDirA, '4.0.0', sharedHtml, [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
    ])
    writeApp(appDirB, '4.0.0', sharedHtml, [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
      { scope: 'record:write', required: true, default_range: 'created_by_app', reason: '写入快记' },
    ])
    const localA = await rtReload.openLocal({ distDir: appDirA, extensionId: extId })
    const localB = await rtReload.openLocal({ distDir: appDirB, extensionId: extId })
    await rtReload.confirmGrants({
      sessionId: localA.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })
    const refreshedB = rtReload.getLatestSession()
    expect(refreshedB?.sessionId).toBe(localB.sessionId)
    expect(refreshedB?.grantsConfirmed).toBe(false)
  })

  it('Codex R3-F1/F2: propagates activity:write revocation to confirmed sibling with different permissions, and preserves incomplete legacy history across intermediate removal', async () => {
    const appDirA = makeTempDir('runtime-r3-app-a-')
    const appDirB = makeTempDir('runtime-r3-app-b-')
    const cacheDir = makeTempDir('runtime-r3-cache-')
    const extId = 'mp-20261201000000000000000000000004'
    const installationId = `dsh-preview-5001-${extId}`
    const writeApp = (dir: string, version: string, html: string, permissions: Array<Record<string, unknown>>) => {
      writeFileSync(path.join(dir, 'index.html'), html, 'utf8')
      writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify({
          format_version: 2,
          name: 'R3 回归测试',
          description: '验证不同权限契约兄弟撤权与旧记录跨中间版本保持未知',
          version,
          entry: 'index.html',
          permissions,
        }),
        'utf8',
      )
    }

    const makeRuntime = () => {
      const rt = new ArkmeDesktopMiniAppRuntime({
        extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 5001,
        webPort: 34567,
        cacheDirectory: cacheDir,
      })
      activeRuntimes.push(rt)
      return rt
    }

    // F1: Confirmed siblings A and B with same entry/version but B declares extra optional record:read.
    // Revoking activity:write in A MUST immediately revoke activity:write on B as well!
    const sharedHtml = '<!doctype html><html><body>r3-shared</body></html>'
    writeApp(appDirA, '1.0.0', sharedHtml, [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '足迹' },
    ])
    writeApp(appDirB, '1.0.0', sharedHtml, [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '足迹' },
      { scope: 'record:read', required: false, default_range: 'created_by_app', reason: '读快记' },
    ])
    const rt = makeRuntime()
    const sA = await rt.openLocal({ distDir: appDirA, extensionId: extId })
    const sB = await rt.openLocal({ distDir: appDirB, extensionId: extId })
    await rt.confirmGrants({
      sessionId: sA.sessionId,
      grants: [
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'activity:write', range: 'all' },
      ],
    })
    await rt.confirmGrants({
      sessionId: sB.sessionId,
      grants: [
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'activity:write', range: 'all' },
      ],
    })
    // Now revoke activity:write in A -> B must immediately lose activity:write!
    await rt.confirmGrants({
      sessionId: sA.sessionId,
      toggle: { scope: 'activity:write', enabled: false },
    })
    const capsB = await rt.handleBridgeCall({
      sessionId: sB.sessionId,
      envelope: { v: 1, type: 'request', id: 'caps-b', source: 'web', target: 'host', method: 'mp.activity.capabilities', params: {} },
    })
    expect((capsB.reply?.result as { data?: { granted?: boolean } }).data?.granted).toBe(false)

    // F2: Legacy grants-v1.json (no declaredScopes, no cached manifest) -> v2 removes activity:write & confirms -> v3 re-adds activity:write -> MUST remain OFF!
    const cacheDir2 = makeTempDir('runtime-r3-cache2-')
    const extId2 = 'mp-20261201000000000000000000000005'
    const inst2 = `dsh-preview-5001-${extId2}`
    writeFileSync(
      path.join(cacheDir2, 'grants-v1.json'),
      JSON.stringify({
        schemaVersion: 1,
        entries: {
          [inst2]: {
            installationId: inst2,
            extensionId: extId2,
            version: '1.0.0',
            webSha256: 'b'.repeat(64),
            grants: [{ scope: 'storage:private', range: 'created_by_app' }],
            updatedAt: Date.now() - 1000,
          },
        },
      }),
      'utf8',
    )
    const makeRuntime2 = () => {
      const r = new ArkmeDesktopMiniAppRuntime({
        extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 5001,
        webPort: 34567,
        cacheDirectory: cacheDir2,
      })
      activeRuntimes.push(r)
      return r
    }
    writeApp(appDirA, '2.0.0', '<!doctype html><html><body>r3-v2</body></html>', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
    ])
    const rt2 = makeRuntime2()
    const sV2 = await rt2.openLocal({ distDir: appDirA, extensionId: extId2 })
    expect(sV2.priorDeclaredScopesUnknown).toBe(true)
    await rt2.confirmGrants({
      sessionId: sV2.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })
    writeApp(appDirA, '3.0.0', '<!doctype html><html><body>r3-v3</body></html>', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '足迹' },
    ])
    const rt3 = makeRuntime2()
    const sV3 = await rt3.openLocal({ distDir: appDirA, extensionId: extId2 })
    expect(sV3.priorDeclaredScopesUnknown).toBe(true)
    expect(buildInitialSelectedGrants(sV3)['activity:write']).toEqual({ enabled: false, range: 'all' })

    // R4-F1: Confirmed sibling B has required record:write; confirming A without record:write drops B's
    // required scope and MUST flip B.grantsConfirmed to false so UI re-prompts instead of failing silently!
    const extId3 = 'mp-20261201000000000000000000000006'
    writeApp(appDirA, '1.0.0', '<!doctype html><html><body>r4-a</body></html>', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
    ])
    writeApp(appDirB, '1.1.0', '<!doctype html><html><body>r4-b</body></html>', [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存储' },
      { scope: 'record:write', required: true, default_range: 'created_by_app', reason: '写入快记' },
    ])
    const rt4 = makeRuntime2()
    const r4A = await rt4.openLocal({ distDir: appDirA, extensionId: extId3 })
    const r4B = await rt4.openLocal({ distDir: appDirB, extensionId: extId3 })
    await rt4.confirmGrants({
      sessionId: r4B.sessionId,
      grants: [
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'record:write', range: 'created_by_app' },
      ],
    })
    expect(rt4.getLatestSession()?.grantsConfirmed).toBe(true)
    await rt4.confirmGrants({
      sessionId: r4A.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })
    const bAfterDrop = rt4.getLatestSession()
    expect(bAfterDrop?.sessionId).toBe(r4B.sessionId)
    expect(bAfterDrop?.grantsConfirmed).toBe(false)
  })

  it('Codex R1-F3: mp.activity.capabilities refreshes stale paused policy and resumes recording', async () => {
    const appDir = makeTempDir('runtime-f3-app-')
    writeMiniAppBlueprint(appDir, {
      blueprint: 'arcade-game',
      name: '恢复策略测试',
      description: '验证暂停恢复自动刷新策略',
      version: '1.0.0',
    })
    const extId = 'mp-f3000000000000000000000000000001'
    const harness = createLedgerHarness({ policyTtlMs: 0 })
    harness.setPolicy({ policy_epoch: 1, paused: true })
    await harness.ledger.syncPolicy({ force: true })
    expect(harness.ledger.getPolicy().paused).toBe(true)
    expect(harness.policyGetCalls()).toBe(1)

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 5001,
      webPort: 34567,
      activityLedger: harness.ledger,
    })
    activeRuntimes.push(runtime)
    const session = await runtime.openLocal({ distDir: appDir, extensionId: extId })
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'activity:write', range: 'all' }],
    })

    // Remote policy unpauses on another device -> mp.activity.capabilities refreshes via GET /policy and resumes!
    harness.setPolicy({ policy_epoch: 2, paused: false })
    const capRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'f3-cap', source: 'web', target: 'host', method: 'mp.activity.capabilities', params: {} },
    })
    expect((capRes.reply?.result as { data: unknown }).data).toEqual({
      supported: true,
      version: 2,
      granted: true,
      paused: false,
    })
    expect(harness.policyGetCalls()).toBeGreaterThanOrEqual(2)

    const beginRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'f3-begin', source: 'web', target: 'host', method: 'mp.activity.begin', params: { kind: 'game.round' } },
    })
    expect((beginRes.reply?.result as { data: { ok: boolean } }).data.ok).toBe(true)
  })

  it('Codex R1-F4: scopes activeActivities strictly to visitId so delayed closeSession(V1) never abandons V2 activities', async () => {
    const appDir = makeTempDir('runtime-f4-app-')
    writeMiniAppBlueprint(appDir, {
      blueprint: 'arcade-game',
      name: '跨挂载隔离测试',
      description: '验证 visitId 隔离活动生命周期',
      version: '1.0.0',
    })
    const extId = 'mp-f4000000000000000000000000000001'
    const harness = createLedgerHarness()
    await harness.ledger.syncPolicy({ force: true })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 5001,
      webPort: 34567,
      activityLedger: harness.ledger,
    })
    activeRuntimes.push(runtime)
    const session = await runtime.openLocal({ distDir: appDir, extensionId: extId })
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'activity:write', range: 'all' }],
    })

    // 1. V1 opens and begins A1
    expect(runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'V1' })).toEqual({ opened: true, visitId: 'V1' })
    const b1Res = await dispatchArkmeHostOperation(
      {} as never,
      'miniapps.desktop.bridge',
      {
        sessionId: session.sessionId,
        visitId: 'V1',
        envelope: { v: 1, type: 'request', id: 'b1', source: 'web', target: 'host', method: 'mp.activity.begin', params: { kind: 'game.round', summary: 'V1 对局' } },
      },
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      runtime,
    ) as { reply?: { result?: { data?: { activity_id?: string } } } }
    const act1 = b1Res.reply?.result?.data?.activity_id!
    expect(act1).toMatch(/^act_/)

    // 2. V2 opens BEFORE delayed closeSession(V1) arrives, and begins A2
    expect(runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'V2' })).toEqual({ opened: true, visitId: 'V2' })
    const b2Res = await dispatchArkmeHostOperation(
      {} as never,
      'miniapps.desktop.bridge',
      {
        sessionId: session.sessionId,
        visitId: 'V2',
        envelope: { v: 1, type: 'request', id: 'b2', source: 'web', target: 'host', method: 'mp.activity.begin', params: { kind: 'game.round', summary: 'V2 对局' } },
      },
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      runtime,
    ) as { reply?: { result?: { data?: { activity_id?: string } } } }
    const act2 = b2Res.reply?.result?.data?.activity_id!
    expect(act2).toMatch(/^act_/)
    expect(act2).not.toBe(act1)

    // 3. Delayed closeSession(V1) arrives -> ONLY A1 is finalized (abandoned); A2 MUST stay open!
    expect(runtime.closeSession({ sessionId: session.sessionId, visitId: 'V1', durationMs: 2_000 })).toEqual({
      closed: true,
      durationMs: 2_000,
      visitId: 'V1',
    })
    await vi.waitFor(() => {
      expect(harness.sentEvents.some((e) => e.activity_id === act1 && e.metrics?.status === 'abandoned')).toBe(true)
    })
    expect(harness.sentEvents.some((e) => e.activity_id === act2)).toBe(false)

    // 4. V2 continues emitting & ending A2 cleanly!
    const e2Res = await dispatchArkmeHostOperation(
      {} as never,
      'miniapps.desktop.bridge',
      {
        sessionId: session.sessionId,
        visitId: 'V2',
        envelope: { v: 1, type: 'request', id: 'e2', source: 'web', target: 'host', method: 'mp.activity.emit', params: { activity_id: act2, kind: 'game.move.resolved', metrics: { step: 1 } } },
      },
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      runtime,
    ) as { reply?: { result?: { data?: unknown } } }
    expect(e2Res.reply?.result?.data).toEqual({ ok: true, queued: true, seq: 1, granted: true })

    const end2Res = await dispatchArkmeHostOperation(
      {} as never,
      'miniapps.desktop.bridge',
      {
        sessionId: session.sessionId,
        visitId: 'V2',
        envelope: { v: 1, type: 'request', id: 'end2', source: 'web', target: 'host', method: 'mp.activity.end', params: { activity_id: act2, status: 'completed', metrics: { steps: 1 } } },
      },
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      runtime,
    ) as { reply?: { result?: { data?: unknown } } }
    expect(end2Res.reply?.result?.data).toEqual({
      ok: true,
      activity_id: act2,
      queued: true,
      total_actions: 1,
      granted: true,
    })

    await vi.waitFor(() => {
      expect(harness.sentEvents.some((e) => e.activity_id === act2)).toBe(true)
      expect(harness.sentChunks.some((c) => c.activity_id === act2)).toBe(true)
    })
    const act1Evt = harness.sentEvents.find((e) => e.activity_id === act1)!
    const act2Evt = harness.sentEvents.find((e) => e.activity_id === act2)!
    expect(act1Evt.session_id).toBe('V1')
    expect(act1Evt.metrics?.status).toBe('abandoned')
    expect(act2Evt.session_id).toBe('V2')
    expect(act2Evt.metrics).toEqual({ steps: 1 })
    expect(act2Evt.action_stream_ref).toEqual({ total_actions: 1, max_seq: 1, status: 'complete' })
  })

  it('Codex R1-F5: preserves and merges begin metadata (summary, metrics, metric_agg, tags) into explicit end and auto-finalize abandoned summaries', async () => {
    const appDir = makeTempDir('runtime-f5-app-')
    writeMiniAppBlueprint(appDir, {
      blueprint: 'arcade-game',
      name: '开始元数据保留测试',
      description: '验证 begin 元数据合并进 end 与 abandoned 摘要',
      version: '1.0.0',
    })
    const extId = 'mp-f5000000000000000000000000000001'
    const harness = createLedgerHarness()
    await harness.ledger.syncPolicy({ force: true })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 5001,
      webPort: 34567,
      activityLedger: harness.ledger,
    })
    activeRuntimes.push(runtime)
    const session = await runtime.openLocal({ distDir: appDir, extensionId: extId })
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'activity:write', range: 'all' }],
    })
    runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'V-meta' })

    // 1. Explicit end() without repeating summary / level / metric_agg / tags -> preserves & merges begin metadata!
    const b1 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-meta',
      envelope: {
        v: 1, type: 'request', id: 'f5-b1', source: 'web', target: 'host', method: 'mp.activity.begin',
        params: {
          kind: 'game.round',
          summary: '开始第5关',
          metrics: { level: 5, difficulty: 'hard' },
          metric_agg: { level: 'last' },
          tags: ['demo', 'boss'],
        },
      },
    })
    const act1 = (b1.reply?.result as { data: { activity_id: string } }).data.activity_id
    await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-meta',
      envelope: {
        v: 1, type: 'request', id: 'f5-end1', source: 'web', target: 'host', method: 'mp.activity.end',
        params: {
          activity_id: act1,
          metrics: { steps: 12 },
          tags: ['boss', 'win'],
        },
      },
    })

    // 2. Unended activity auto-finalized on closeSession -> preserves begin metadata alongside status: 'abandoned'
    const b2 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-meta',
      envelope: {
        v: 1, type: 'request', id: 'f5-b2', source: 'web', target: 'host', method: 'mp.activity.begin',
        params: {
          kind: 'game.round',
          summary: '第6关中途退出',
          metrics: { level: 6 },
          metric_agg: { level: 'last' },
          tags: ['demo'],
        },
      },
    })
    const act2 = (b2.reply?.result as { data: { activity_id: string } }).data.activity_id
    runtime.closeSession({ sessionId: session.sessionId, visitId: 'V-meta', durationMs: 3_500 })

    await vi.waitFor(() => {
      expect(harness.sentEvents.some((e) => e.activity_id === act1)).toBe(true)
      expect(harness.sentEvents.some((e) => e.activity_id === act2)).toBe(true)
    })

    const endedEvt = harness.sentEvents.find((e) => e.activity_id === act1)!
    expect(endedEvt.summary).toBe('开始第5关')
    expect(endedEvt.metrics).toEqual({ level: 5, difficulty: 'hard', steps: 12 })
    expect(endedEvt.metric_agg).toMatchObject({ level: 'last', steps: 'max', lit_count: 'last' })
    expect(endedEvt.tags).toEqual(['demo', 'boss', 'win'])

    const abandonedEvt = harness.sentEvents.find((e) => e.activity_id === act2)!
    expect(abandonedEvt.summary).toBe('第6关中途退出')
    expect(abandonedEvt.metrics).toEqual({ level: 6, status: 'abandoned' })
    expect(abandonedEvt.metric_agg).toMatchObject({ level: 'last', steps: 'max', lit_count: 'last' })
    expect(abandonedEvt.tags).toEqual(['demo'])
  })

  it('Codex R2-F1: stops recording and discards open activities + unsealed actions immediately when activity:write is revoked mid-session', async () => {
    const appDir = makeTempDir('runtime-r2f1-app-')
    writeMiniAppBlueprint(appDir, {
      blueprint: 'arcade-game',
      name: '撤销权限即停测试',
      description: '验证撤销 activity:write 后绝不补发 abandoned 摘要或未封口动作',
      version: '1.0.0',
    })
    const extId = 'mp-f1000000000000000000000000000002'
    const harness = createLedgerHarness()
    await harness.ledger.syncPolicy({ force: true })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 5001,
      webPort: 34567,
      activityLedger: harness.ledger,
    })
    activeRuntimes.push(runtime)
    const session = await runtime.openLocal({ distDir: appDir, extensionId: extId })
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'activity:write', range: 'all' }],
    })
    runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'V-revoke' })

    // 1. Begin an activity & emit an action (buffered unsealed in ActivityLedgerClient)
    const beginRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-revoke',
      envelope: {
        v: 1, type: 'request', id: 'r2f1-b1', source: 'web', target: 'host', method: 'mp.activity.begin',
        params: { kind: 'game.round', summary: '撤销前开始的对局', metrics: { level: 3 } },
      },
    })
    const revokedActId = (beginRes.reply?.result as { data: { activity_id: string } }).data.activity_id
    expect(revokedActId).toMatch(/^act_/)

    const emitRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-revoke',
      envelope: {
        v: 1, type: 'request', id: 'r2f1-e1', source: 'web', target: 'host', method: 'mp.activity.emit',
        params: { activity_id: revokedActId, kind: 'game.move.resolved', metrics: { step: 1 } },
      },
    })
    expect((emitRes.reply?.result as { data: { ok: boolean } }).data.ok).toBe(true)
    expect(harness.ledger.pendingActionCount()).toBe(1)

    // 2. User revokes activity:write mid-session via confirmGrants
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      toggle: { scope: 'activity:write', enabled: false },
    })
    // Unsealed local action buffer for the revoked activity is dropped immediately
    expect(harness.ledger.pendingActionCount()).toBe(0)

    // Subsequent emit / end are gracefully denied
    const postRevokeEnd = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-revoke',
      envelope: {
        v: 1, type: 'request', id: 'r2f1-end', source: 'web', target: 'host', method: 'mp.activity.end',
        params: { activity_id: revokedActId, status: 'completed' },
      },
    })
    expect((postRevokeEnd.reply?.result as { data: unknown }).data).toEqual({
      ok: false,
      queued: false,
      granted: false,
      reason: 'permission_denied',
      activity_id: revokedActId,
    })

    // 3. Advance time & close both visit and runtime -> MUST NOT emit any post-revocation summary or action chunk!
    await new Promise((resolve) => setTimeout(resolve, 25))
    runtime.closeSession({ sessionId: session.sessionId, visitId: 'V-revoke', durationMs: 5_000 })
    await runtime.close()
    await harness.ledger.flush()

    expect(harness.sentEvents.some((e) => e.activity_id === revokedActId)).toBe(false)
    expect(harness.sentEvents.some((e) => e.kind === 'game.round')).toBe(false)
    expect(harness.sentChunks.some((c) => c.activity_id === revokedActId)).toBe(false)
  })

  it('auto-finalizing unended activities strips stale numeric beginMetrics when totalActions > 0 while preserving explicit end() and zero-action metrics', async () => {
    const appDir = makeTempDir('autofinalize-metrics-app-')
    const cacheDir = makeTempDir('autofinalize-metrics-cache-')
    const extId = 'mp-22222222222222222222222222222222'
    writeFileSync(path.join(appDir, 'manifest.json'), JSON.stringify({
      manifest_version: 2,
      name: '统计复盘测试',
      description: '验证自动收尾清理陈旧初始数值指标',
      version: '1.0.1',
      entry: 'index.html',
      permissions: [{ scope: 'activity:write', required: false, default_range: 'all', reason: '记录复盘足迹' }],
      activity_spec: {
        spec_version: 1,
        mode: 'semantic',
        activities: [
          {
            kind: 'stats.review',
            label: '统计复盘会话',
            metrics: [
              { key: 'range_switches', label: '切换周期次数', agg: 'delta_sum' },
              { key: 'records_opened', label: '打开原文次数', agg: 'delta_sum' },
            ],
          },
        ],
        actions: [{ kind: 'stats.range.changed', label: '切换周期', activity_kind: 'stats.review' }],
      },
    }), 'utf8')
    writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><script>window.mp.activity.begin({kind:"stats.review"});</script>', 'utf8')

    const harness = createLedgerHarness()
    await harness.ledger.syncPolicy({ force: true })
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 5001,
      webPort: 34568,
      cacheDirectory: cacheDir,
      activityLedger: harness.ledger,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({ distDir: appDir, extensionId: extId })
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'activity:write', range: 'all' }],
    })

    // 1. Unended activity WITH actions: stale numeric begin placeholders must be stripped & replaced with recorded_actions.
    runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'V-stale-strip' })
    const b1 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-stale-strip',
      envelope: {
        v: 1, type: 'request', id: 'b-s1', source: 'web', target: 'host', method: 'mp.activity.begin',
        params: {
          kind: 'stats.review',
          summary: '统计复盘',
          metrics: { mode: 'overview', range_switches: 0, records_opened: 0, pinned: true },
          metric_agg: { range_switches: 'delta_sum', records_opened: 'delta_sum', mode: 'none' },
        },
      },
    })
    const act1 = (b1.reply?.result as { data: { activity_id: string } }).data.activity_id
    await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-stale-strip',
      envelope: { v: 1, type: 'request', id: 'e-s1', source: 'web', target: 'host', method: 'mp.activity.emit', params: { activity_id: act1, kind: 'stats.range.changed', summary: '切换近30天' } },
    })
    await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-stale-strip',
      envelope: { v: 1, type: 'request', id: 'e-s2', source: 'web', target: 'host', method: 'mp.activity.emit', params: { activity_id: act1, kind: 'stats.range.changed', summary: '切换本月' } },
    })

    // 2. Unended activity WITH 0 actions: initial numeric metrics are consistent and preserved.
    const b2 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-stale-strip',
      envelope: {
        v: 1, type: 'request', id: 'b-s2', source: 'web', target: 'host', method: 'mp.activity.begin',
        params: { kind: 'stats.review', summary: '零动作关闭', metrics: { range_switches: 0, mode: 'empty' } },
      },
    })
    const act2 = (b2.reply?.result as { data: { activity_id: string } }).data.activity_id

    // 3. Explicit mp.activity.end(): real numeric final counters must be preserved untouched.
    const b3 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-stale-strip',
      envelope: {
        v: 1, type: 'request', id: 'b-s3', source: 'web', target: 'host', method: 'mp.activity.begin',
        params: { kind: 'stats.review', summary: '正常结束' },
      },
    })
    const act3 = (b3.reply?.result as { data: { activity_id: string } }).data.activity_id
    await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-stale-strip',
      envelope: { v: 1, type: 'request', id: 'e-s3', source: 'web', target: 'host', method: 'mp.activity.emit', params: { activity_id: act3, kind: 'stats.range.changed' } },
    })
    await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-stale-strip',
      envelope: {
        v: 1, type: 'request', id: 'end-s3', source: 'web', target: 'host', method: 'mp.activity.end',
        params: { activity_id: act3, status: 'completed', metrics: { range_switches: 1, records_opened: 2 } },
      },
    })

    runtime.closeSession({ sessionId: session.sessionId, visitId: 'V-stale-strip', durationMs: 3_000 })
    await vi.waitFor(() => {
      expect(harness.sentEvents.some((e) => e.activity_id === act1)).toBe(true)
      expect(harness.sentEvents.some((e) => e.activity_id === act2)).toBe(true)
      expect(harness.sentEvents.some((e) => e.activity_id === act3)).toBe(true)
    })

    const ev1 = harness.sentEvents.find((e) => e.activity_id === act1)!
    expect(ev1.metrics).toEqual({ mode: 'overview', pinned: true, recorded_actions: 2, status: 'abandoned' })
    expect(ev1.metric_agg).toEqual({ mode: 'none', recorded_actions: 'none' })

    const ev2 = harness.sentEvents.find((e) => e.activity_id === act2)!
    expect(ev2.metrics).toEqual({ range_switches: 0, mode: 'empty', status: 'abandoned' })

    const ev3 = harness.sentEvents.find((e) => e.activity_id === act3)!
    expect(ev3.metrics).toEqual({ range_switches: 1, records_opened: 2 })
    expect(ev3.metrics).not.toHaveProperty('recorded_actions')
  })

  it('mp.activity.emit without activity_id records standalone v2 events with metric_agg immediately without implicit activities', async () => {
    const appDir = makeTempDir('standalone-emit-app-')
    const cacheDir = makeTempDir('standalone-emit-cache-')
    const extId = 'mp-33333333333333333333333333333333'
    writeFileSync(path.join(appDir, 'manifest.json'), JSON.stringify({
      manifest_version: 2,
      name: '即我统计独立事件',
      description: '验证桌面端独立 emit 实时入账',
      version: '1.0.2',
      entry: 'index.html',
      permissions: [{ scope: 'activity:write', required: false, default_range: 'all', reason: '记录统计操作' }],
      activity_spec: {
        spec_version: 1,
        mode: 'semantic',
        actions: [
          {
            kind: 'stats.range.changed',
            label: '查看统计区间',
            metrics: [{ key: 'range_switches', agg: 'delta_sum' }],
          },
        ],
      },
    }), 'utf8')
    writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><script>window.mp.activity.emit({kind:"stats.range.changed"});</script>', 'utf8')

    const harness = createLedgerHarness()
    await harness.ledger.syncPolicy({ force: true })
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 5001,
      webPort: 34569,
      cacheDirectory: cacheDir,
      activityLedger: harness.ledger,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({ distDir: appDir, extensionId: extId })
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'activity:write', range: 'all' }],
    })
    runtime.openUsageSession({ sessionId: session.sessionId, visitId: 'V-standalone' })

    // Two consecutive clicks WITHOUT action_key within 30s must BOTH deliver immediately without closeSession().
    // First call omits metric_agg explicitly to verify automatic inheritance from activity_spec.actions[].metrics[].agg!
    const r1 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-standalone',
      envelope: {
        v: 1, type: 'request', id: 'st-1', source: 'web', target: 'host', method: 'mp.activity.emit',
        params: {
          kind: 'stats.range.changed',
          summary: '查看近30天',
          metrics: { range_switches: 1, record_count: 10 },
          tags: ['30d'],
        },
      },
    })
    expect((r1.reply?.result as { data: unknown }).data).toEqual({ ok: true, queued: true, granted: true })

    const r2 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-standalone',
      envelope: {
        v: 1, type: 'request', id: 'st-2', source: 'web', target: 'host', method: 'mp.activity.emit',
        params: {
          kind: 'stats.range.changed',
          summary: '查看本月',
          metrics: { range_switches: 1, record_count: 4 },
          metric_agg: { range_switches: 'delta_sum', record_count: 'last' },
          tags: ['month'],
        },
      },
    })
    expect((r2.reply?.result as { data: unknown }).data).toEqual({ ok: true, queued: true, granted: true })

    // Duplicate action_key must be deduplicated cleanly.
    const r3 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-standalone',
      envelope: {
        v: 1, type: 'request', id: 'st-3', source: 'web', target: 'host', method: 'mp.activity.emit',
        params: { action_key: 'k-once', kind: 'stats.record.opened', summary: '打开快记', metrics: { records_opened: 1 } },
      },
    })
    const r3Dup = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-standalone',
      envelope: {
        v: 1, type: 'request', id: 'st-4', source: 'web', target: 'host', method: 'mp.activity.emit',
        params: { action_key: 'k-once', kind: 'stats.record.opened', summary: '打开快记', metrics: { records_opened: 1 } },
      },
    })
    expect((r3.reply?.result as { data: unknown }).data).toEqual({ ok: true, queued: true, granted: true })
    expect((r3Dup.reply?.result as { data: { ok: boolean; reason?: string } }).data.ok).toBe(false)

    // Must flush to sentEvents IMMEDIATELY while MiniApp is still open (no closeSession(), zero chunks!).
    await vi.waitFor(() => {
      const standalone = harness.sentEvents.filter((e) => e.target_id === extId && e.authority === 'miniapp_reported')
      expect(standalone.length).toBe(3)
    })
    const standalone = harness.sentEvents.filter((e) => e.target_id === extId && e.authority === 'miniapp_reported')
    expect(standalone.every((e) => e.activity_id === undefined)).toBe(true)
    expect(standalone[0]).toMatchObject({
      schema_version: 2,
      module: 'miniapp',
      kind: 'stats.range.changed',
      summary: '查看近30天',
      metrics: { range_switches: 1, record_count: 10 },
      metric_agg: { range_switches: 'delta_sum' },
    })
    expect(standalone[1]).toMatchObject({
      metric_agg: { range_switches: 'delta_sum', record_count: 'last' },
    })
    expect(standalone[2]).toMatchObject({
      kind: 'stats.record.opened',
      operation_id: 'k-once',
    })
    expect(harness.sentChunks.filter((c) => c.target_id === extId)).toHaveLength(0)

    // Paused policy & revoked permission must reject standalone emit gracefully without enqueuing.
    harness.setPolicy({ policy_epoch: 9, paused: true })
    await harness.ledger.syncPolicy({ force: true })
    const rPaused = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-standalone',
      envelope: { v: 1, type: 'request', id: 'st-paused', source: 'web', target: 'host', method: 'mp.activity.emit', params: { kind: 'stats.range.changed' } },
    })
    expect((rPaused.reply?.result as { data: unknown }).data).toEqual({ ok: false, queued: false, granted: true, reason: 'policy_paused' })

    harness.setPolicy({ policy_epoch: 10, paused: false })
    await harness.ledger.syncPolicy({ force: true })
    await runtime.confirmGrants({ sessionId: session.sessionId, toggle: { scope: 'activity:write', enabled: false } })
    const rDenied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      visitId: 'V-standalone',
      envelope: { v: 1, type: 'request', id: 'st-denied', source: 'web', target: 'host', method: 'mp.activity.emit', params: { kind: 'stats.range.changed' } },
    })
    expect((rDenied.reply?.result as { data: unknown }).data).toEqual({ ok: false, queued: false, granted: false, reason: 'permission_denied' })
    expect(harness.sentEvents.filter((e) => e.target_id === extId && e.authority === 'miniapp_reported')).toHaveLength(3)
  })
})

describe('Wave A: activity_spec Validator, Self-Heal, verify-bundle.mjs, SDK Runtime & Skills', () => {
  function writeCustomBundle(dir: string, manifest: Record<string, unknown>, appJs: string) {
    mkdirSync(path.join(dir, 'assets'), { recursive: true })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
    writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
    writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body><script type="module" src="./assets/app.js"></script></body></html>',
    )
    writeFileSync(path.join(dir, 'assets', 'app.js'), appJs)
  }

  it('rejects invalid activity_spec, commented-only mp.activity calls, undeclared kinds, secret metric keys, and required=true activity:write (and self-heals required/range)', () => {
    const baseManifest = {
      format: 'arkme-miniapp',
      format_version: 1,
      name: '校验测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '验证 activity_spec 规则',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
    }

    // 1. Commented-only mp.activity call MUST FAIL semantic mode
    const dirCommented = makeTempDir('val-commented-')
    writeCustomBundle(
      dirCommented,
      {
        ...baseManifest,
        permissions: [{ scope: 'activity:write', required: false, default_range: 'all', reason: '记录语义活动' }],
        activity_spec: {
          spec_version: 1,
          mode: 'semantic',
          activities: [{ kind: 'game.round', label: '一局游戏' }],
        },
      },
      `// window.mp.activity.begin({ kind: 'game.round' })\nconsole.log('no real telemetry');`,
    )
    const commentReport = verifyMiniAppDirectory(dirCommented)
    expect(commentReport.ok).toBe(false)
    expect(commentReport.errors.some((e) => e.code === 'manifest_activity_spec_unwired')).toBe(true)

    // 2. Real call referencing ONLY undeclared kind MUST FAIL
    const dirWrongKind = makeTempDir('val-wrong-kind-')
    writeCustomBundle(
      dirWrongKind,
      {
        ...baseManifest,
        permissions: [{ scope: 'activity:write', required: false, default_range: 'all', reason: '记录语义活动' }],
        activity_spec: {
          spec_version: 1,
          mode: 'semantic',
          activities: [{ kind: 'game.round', label: '一局游戏' }],
        },
      },
      `window.mp.activity.begin({ kind: 'other.undeclared' });`,
    )
    expect(verifyMiniAppDirectory(dirWrongKind).errors.some((e) => e.code === 'manifest_activity_spec_kind_unreferenced')).toBe(true)

    // 3. Secret metric key in activity_spec OR JS metrics MUST FAIL
    const dirSecret = makeTempDir('val-secret-')
    writeCustomBundle(
      dirSecret,
      {
        ...baseManifest,
        permissions: [{ scope: 'activity:write', required: false, default_range: 'all', reason: '记录语义活动' }],
        activity_spec: {
          spec_version: 1,
          mode: 'semantic',
          activities: [{ kind: 'game.round', label: '一局游戏' }],
          metric_agg: { access_token: 'last' },
        },
      },
      `window.mp.activity.emit({ kind: 'game.round', metrics: { user_password: '123' } });`,
    )
    const secretErrors = verifyMiniAppDirectory(dirSecret).errors.filter((e) => e.code === 'activity_secret_metric_key')
    expect(secretErrors.length).toBeGreaterThanOrEqual(2)

    // 4. required: true on activity:write fails and self-heals deterministically to required: false + default_range: 'all'
    const dirRequired = makeTempDir('val-req-')
    writeCustomBundle(
      dirRequired,
      {
        ...baseManifest,
        permissions: [{ scope: 'activity:write', required: true, default_range: 'created_by_app', reason: '记录语义活动' }],
        activity_spec: {
          spec_version: 1,
          mode: 'semantic',
          activities: [{ kind: 'game.round', label: '一局游戏' }],
        },
      },
      `window.mp.activity.begin({ kind: 'game.round' });`,
    )
    const beforeFix = verifyMiniAppDirectory(dirRequired)
    expect(beforeFix.ok).toBe(false)
    expect(beforeFix.errors.some((e) => e.code === 'manifest_permission_required')).toBe(true)
    expect(beforeFix.errors.some((e) => e.code === 'manifest_permission_range')).toBe(true)
    applyDeterministicManifestFixes(path.join(dirRequired, 'manifest.json'), beforeFix)
    expect(verifyMiniAppDirectory(dirRequired).ok).toBe(true)

    // 5. lifecycle_only mode passes without activity:write
    const dirLifecycle = makeTempDir('val-lifecycle-')
    writeCustomBundle(
      dirLifecycle,
      {
        ...baseManifest,
        permissions: [],
        activity_spec: { spec_version: 1, mode: 'lifecycle_only' },
      },
      `console.log('lifecycle only');`,
    )
    expect(verifyMiniAppDirectory(dirLifecycle).ok).toBe(true)

    // 6. Generated template scripts/verify-bundle.mjs executes cleanly under node and enforces activity_spec
    const tplDir = makeTempDir('tpl-verify-mjs-')
    writeMiniAppTemplateProject(tplDir, { name: '模板验证', description: '验证 verify-bundle.mjs' })
    const verifyScript = path.join(tplDir, 'scripts', 'verify-bundle.mjs')
    const validBundleDir = makeTempDir('tpl-valid-dist-')
    writeMiniAppBlueprint(validBundleDir, {
      blueprint: 'arcade-game',
      name: '脚本验证',
      description: '验证 template verify-bundle.mjs 正常通过蓝图',
      version: '1.0.0',
    })
    const okOut = execFileSync('node', [verifyScript, validBundleDir], { encoding: 'utf8' })
    expect(okOut).toContain('[verify-bundle] OK:')
    expect(okOut).toContain('activity:write')
    expect(() => execFileSync('node', [verifyScript, dirCommented], { stdio: 'pipe' })).toThrow()
    expect(() => execFileSync('node', [verifyScript, dirSecret], { stdio: 'pipe' })).toThrow()
  })

  it('exposes mp.activity.* on sdk-runtime + MockMiniAppBridge and documents activity_spec in DSH & external skills', async () => {
    const bridge = new MockMiniAppBridge({
      grantedPermissions: [{ scope: 'activity:write', range: 'all' }],
    })
    const sdk = createMiniAppSDK(createNodeMockTransport(bridge))
    expect(await sdk.activity.capabilities()).toEqual({ supported: true, version: 2, granted: true, paused: false })
    const began = await sdk.activity.begin({ kind: 'game.round', summary: '测试对局' })
    expect(began.ok).toBe(true)
    expect(began.activity_id).toBeTruthy()
    const emitted = await sdk.activity.emit({ activity_id: began.activity_id!, kind: 'game.step', metrics: { step: 1 } })
    expect(emitted).toEqual({ ok: true, queued: true, seq: 1, granted: true })
    const ended = await sdk.activity.end({ activity_id: began.activity_id!, status: 'completed' })
    expect(ended).toEqual({ ok: true, activity_id: began.activity_id!, queued: true, total_actions: 1, granted: true })
    sdk.client.dispose()

    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('activity:write')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('activity_spec')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('mp.activity.begin')
    expect(EXTERNAL_AGENT_MINIAPP_SKILL_MD).toContain('activity:write')
    expect(EXTERNAL_AGENT_MINIAPP_SKILL_MD).toContain('activity_spec')
    expect(EXTERNAL_AGENT_MINIAPP_SKILL_MD).toContain('mp.activity.capabilities')

    const tplFiles = generateMiniAppTemplateFiles({ name: '模板', description: '模板说明' })
    expect(tplFiles['src/sdk/mp.ts']).toContain('mp.activity.begin')
    expect(tplFiles['SKILL.md']).toContain('activity_spec')
    const tplManifest = JSON.parse(tplFiles['public/manifest.json']!)
    expect(tplManifest.permissions.some((p: { scope: string; required?: boolean }) => p.scope === 'activity:write' && p.required === false)).toBe(true)
    expect(tplManifest.activity_spec?.mode).toBe('semantic')
    expect(tplManifest.activity_spec?.actions?.length).toBeGreaterThan(0)
    expect(tplFiles['src/main.tsx']).toContain('window.mp.activity')
    expect(tplFiles['scripts/verify-bundle.mjs']).toContain('Arko 操作明细复盘')

    // Negative object-form metric assertions: invalid agg, missing key, and forbidden secret key
    const baseManifest = JSON.parse(tplFiles['public/manifest.json']!)
    const badAgg = structuredClone(baseManifest)
    badAgg.activity_spec.actions[0].metrics = [{ key: 'item_count', agg: 'bogus_agg' }]
    expect(validateMiniAppManifest(badAgg).errors.some((e) => e.code === 'manifest_activity_spec_invalid')).toBe(true)

    const missingKey = structuredClone(baseManifest)
    missingKey.activity_spec.actions[0].metrics = [{ label: '缺键' }]
    const missingKeyErr = validateMiniAppManifest(missingKey).errors.find((e) => e.code === 'manifest_activity_spec_invalid')
    expect(missingKeyErr?.message).toContain('缺键')

    const secretKey = structuredClone(baseManifest)
    secretKey.activity_spec.actions[0].metrics = [{ key: 'access_token', agg: 'last' }]
    expect(validateMiniAppManifest(secretKey).errors.some((e) => e.code === 'activity_secret_metric_key')).toBe(true)
  })
})
