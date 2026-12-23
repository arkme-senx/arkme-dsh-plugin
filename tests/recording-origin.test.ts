import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ArkmeStateStore } from '../src/state-store.js'
import { RecordingImportContractError, type RecordingImportJob } from '../src/recording-import-contract.js'
import {
  createRecordingOriginSealer,
  deriveDesktopDeviceUid,
  mergeRecordingOriginSummaries,
  normalizeRecordingSourceTag,
  openRecordingOriginKey,
  openRecordingOriginKeys,
  parseRawRecordingOrigin,
  projectRecordingOriginCatalog,
  projectRecordingOriginSummary,
  sealRecordingOriginKey,
  type RawAudioRecordingOrigin,
} from '../src/recording-origin.js'
import { pcImportChannelDevice } from '../src/recording-device.js'
import {
  buildOriginVisualMap,
  formatOriginTooltip,
  isOriginTransitionBoundary,
  resolveOriginDisplayMode,
  soloOriginVisibility,
  toggleOriginVisibility,
} from '../src/client/recordings/recording-origin-presentation.js'
import { AudioRecordingImportGateway } from '../src/services/recording-import-gateway.js'
import { recordingRevision } from './fixtures/recording-owner.js'
import { RecordingService, type RecordingServiceDependencies } from '../src/services/recording-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, type ServiceRuntime } from '../src/services/service.js'
import { RecordingReadOwner } from '../src/services/recording-read-owner.js'
import { prepareRecordingDirectory } from '../src/recording-directory-import.js'
import { importStagedRecordingBatch } from '../src/recording-tool-import.js'
import { recordingOwnerResponse, recordingId, childId } from './fixtures/recording-owner.js'
import { recordingZonedWindow } from '../src/recording-time.js'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import { createArkmeSdk } from '../src/sdk/index.js'
import { recordingTranscriptVersionsTool } from '../src/tools/business/recordings/transcript-versions.js'
import type { ArkmeService } from '../src/arkme-service.js'
import { createHash } from 'node:crypto'

const testKey = createHash('sha256').update('origin-test-secret').digest()

const rawPendantA: RawAudioRecordingOrigin = {
  origin_key: 'pendant:2658DB36AE42A1F8',
  origin_kind: 'pendant',
  display_name: '吊坠 A1F8',
  recorder_serial: '2658DB36AE42A1F8',
  upload_channel: 'case_wifi',
  provenance: 'verified_hardware',
  session_count: 2,
}

const rawManualPc: RawAudioRecordingOrigin = {
  origin_key: 'manual_import:pc',
  origin_kind: 'manual_import',
  display_name: 'PC 手动上传',
  upload_channel: 'pc_import',
  provenance: 'client_declared',
  file_names: ['zoom_review.m4a', 'standup.wav'],
  session_count: 2,
}

describe('recording origin crypto & contract', () => {
  it('seals origin keys deterministically per account/env and rejects cross-account or tampered tokens', () => {
    const bindingA = { viewerUserId: 42, environment: 'prod' }
    const bindingOtherUser = { viewerUserId: 43, environment: 'prod' }
    const bindingOtherEnv = { viewerUserId: 42, environment: 'test' }

    const token1 = sealRecordingOriginKey(rawPendantA.origin_key, bindingA, testKey)
    const token2 = sealRecordingOriginKey(rawPendantA.origin_key, bindingA, testKey)
    expect(token1).toBe(token2)
    expect(token1.startsWith('arkme-recording-origin-v1.')).toBe(true)
    expect(token1).not.toContain('pendant:')
    expect(token1).not.toContain('2658DB36AE42A1F8')

    // Projected summaries MUST NEVER leak raw 16-hex hardware serials into Browser/Tools/SDK!
    const projected = projectRecordingOriginCatalog([rawPendantA, rawManualPc], bindingA, testKey)!
    expect(JSON.stringify(projected)).not.toContain('2658DB36AE42A1F8')
    expect('recorderSerial' in projected[0]!).toBe(false)
    expect(projected[0]?.shortSuffix).toBe('F8')

    expect(openRecordingOriginKey(token1, bindingA, testKey)).toBe(rawPendantA.origin_key)
    expect(() => openRecordingOriginKey(token1, bindingOtherUser, testKey)).toThrowError(/无效|过期/)
    expect(() => openRecordingOriginKey(token1, bindingOtherEnv, testKey)).toThrowError(/无效|过期/)

    const tampered = `${token1.slice(0, -2)}AA`
    expect(() => openRecordingOriginKey(tampered, bindingA, testKey)).toThrowError(/无效|过期/)
    // Non-canonical base64url (padding or + / characters) must be rejected (P3-15)
    expect(() => openRecordingOriginKey(`${token1}=`, bindingA, testKey)).toThrowError(/无效|过期/)
    expect(() => openRecordingOriginKey(`${token1.slice(0, -1)}+`, bindingA, testKey)).toThrowError(/无效|过期/)

    const openedList = openRecordingOriginKeys([token1, token2], bindingA, testKey)
    expect(openedList).toEqual([rawPendantA.origin_key])
  })

  it('derives a one-way desktop device_uid without leaking uniqueCode', () => {
    const secret = 'host-unique-signing-secret-9999'
    const uid1 = deriveDesktopDeviceUid(secret)
    const uid2 = deriveDesktopDeviceUid(secret)
    expect(uid1).toBe(uid2)
    expect(uid1).toMatch(/^dsk-[0-9a-f]{28}$/)
    expect(uid1).not.toContain(secret)
  })

  it('validates and normalizes optional source_tag', () => {
    expect(normalizeRecordingSourceTag(undefined)).toBeUndefined()
    expect(normalizeRecordingSourceTag('   ')).toBeUndefined()
    expect(normalizeRecordingSourceTag('  Zoom 产品周会  ')).toBe('Zoom 产品周会')
    expect(normalizeRecordingSourceTag('a'.repeat(40))).toBe('a'.repeat(40))
    expect(() => normalizeRecordingSourceTag('a'.repeat(41))).toThrowError(/最多 40 个字符/)
    expect(() => normalizeRecordingSourceTag('bad\ntag')).toThrowError(/控制字符/)
  })

  it('merges paginated origin catalogs deterministically', () => {
    const binding = { viewerUserId: 42, environment: 'prod' }
    const left = [projectRecordingOriginSummary({ ...rawManualPc, file_names: ['b.wav'], session_count: 1 }, binding, testKey)]
    const right = [
      projectRecordingOriginSummary({ ...rawManualPc, file_names: ['a.wav', 'b.wav'], session_count: 3 }, binding, testKey),
      projectRecordingOriginSummary(rawPendantA, binding, testKey),
    ]
    const merged = mergeRecordingOriginSummaries(left, right)!
    expect(merged).toHaveLength(2)
    expect(merged[0]?.fileNames).toEqual(['a.wav', 'b.wav'])
    expect(merged[0]?.sessionCount).toBe(3)

    const mixedPendant = mergeRecordingOriginSummaries(
      [projectRecordingOriginSummary({ ...rawPendantA, upload_channel: 'case_wifi' }, binding, testKey)],
      [projectRecordingOriginSummary({ ...rawPendantA, upload_channel: 'mobile_ble' }, binding, testKey)],
    )!
    expect(mixedPendant).toHaveLength(1)
    expect(mixedPendant[0]?.uploadChannel).toBe('unknown')
  })

  it('rejects malformed raw origin payloads cleanly', () => {
    expect(parseRawRecordingOrigin(null)).toBeUndefined()
    expect(parseRawRecordingOrigin({ origin_key: '', origin_kind: 'pendant' })).toBeUndefined()
    expect(parseRawRecordingOrigin({ origin_key: 'p:1', origin_kind: 'invalid_kind', display_name: 'x', upload_channel: 'case_wifi', provenance: 'verified_hardware' })).toBeUndefined()
  })
})

describe('recording origin presentation & UX helpers', () => {
  const binding = { viewerUserId: 42, environment: 'prod' }
  const makeSummary = (raw: RawAudioRecordingOrigin) => projectRecordingOriginSummary(raw, binding, testKey)

  it('resolves display modes strictly by full day origin catalog length', () => {
    expect(resolveOriginDisplayMode(undefined)).toBe('none')
    expect(resolveOriginDisplayMode([])).toBe('none')
    expect(resolveOriginDisplayMode([makeSummary(rawPendantA)])).toBe('single')
    expect(resolveOriginDisplayMode([makeSummary(rawPendantA), makeSummary(rawManualPc)])).toBe('multi')
  })

  it('adapts pendant short labels automatically on 2/4-char suffix collisions (Go "吊坠 XXXX" format) without leaking full 16-hex SN and respects future aliases', () => {
    const projected = projectRecordingOriginCatalog([
      { ...rawPendantA, origin_key: 'pendant:111122223333A1F8', display_name: '吊坠 A1F8', recorder_serial: '111122223333A1F8' },
      { ...rawPendantA, origin_key: 'pendant:111122224444B2F8', display_name: '吊坠 B2F8', recorder_serial: '111122224444B2F8' },
      { ...rawPendantA, origin_key: 'pendant:AAAA0000111199C3', display_name: '会议专用吊坠', has_custom_alias: true, recorder_serial: 'AAAA0000111199C3' },
    ], binding, testKey)!
    expect(JSON.stringify(projected)).not.toContain('111122223333A1F8')
    expect(JSON.stringify(projected)).not.toContain('111122224444B2F8')
    const [p1, p2, p3] = projected

    const visuals = buildOriginVisualMap([p1!, p2!, p3!])
    expect(visuals.byKey.get(p1!.originKey)?.badgeLabel).toBe('A1F8')
    expect(visuals.byKey.get(p1!.originKey)?.pillLabel).toBe('吊坠 · A1F8')
    expect(visuals.byKey.get(p2!.originKey)?.badgeLabel).toBe('B2F8')
    expect(visuals.byKey.get(p2!.originKey)?.pillLabel).toBe('吊坠 · B2F8')
    expect(visuals.byKey.get(p3!.originKey)?.badgeLabel).toBe('C3')
    expect(visuals.byKey.get(p3!.originKey)?.pillLabel).toBe('会议专用吊坠')
    expect(visuals.byKey.get(p1!.originKey)?.accent).not.toBe(visuals.byKey.get(p2!.originKey)?.accent)

    // Identical last-4 serials (e.g. ...116580 vs ...226580) expand to 6 chars via Host shortSuffix!
    const deepCollide = projectRecordingOriginCatalog([
      { ...rawPendantA, origin_key: 'pendant:AABBCCDD116580', display_name: '吊坠 6580', recorder_serial: 'AABBCCDD116580' },
      { ...rawPendantA, origin_key: 'pendant:AABBCCDD226580', display_name: '吊坠 6580', recorder_serial: 'AABBCCDD226580' },
    ], binding, testKey)!
    const deepVisuals = buildOriginVisualMap(deepCollide)
    expect(deepVisuals.byKey.get(deepCollide[0]!.originKey)?.pillLabel).toBe('吊坠 · 116580')
    expect(deepVisuals.byKey.get(deepCollide[1]!.originKey)?.pillLabel).toBe('吊坠 · 226580')

    // Opaque backend Origin without recorder_serial (backend Catalog.Origins disambiguates suffix to 6/8 chars):
    const opaqueNoSerial = projectRecordingOriginCatalog([
      { origin_key: 'pendant:a1b2c3d4e5f6', origin_kind: 'pendant', display_name: '吊坠 116580', upload_channel: 'case_wifi', provenance: 'verified_hardware', platform: 'recorder', session_count: 1 },
      { origin_key: 'pendant:f6e5d4c3b2a1', origin_kind: 'pendant', display_name: '吊坠 226580', upload_channel: 'case_wifi', provenance: 'verified_hardware', platform: 'recorder', session_count: 1 },
    ], binding, testKey)!
    const opaqueVisuals = buildOriginVisualMap(opaqueNoSerial)
    expect(opaqueVisuals.byKey.get(opaqueNoSerial[0]!.originKey)?.pillLabel).toBe('吊坠 · 116580')
    expect(opaqueVisuals.byKey.get(opaqueNoSerial[1]!.originKey)?.pillLabel).toBe('吊坠 · 226580')
  })

  it('disambiguates identically-named non-pendant devices and avoids duplicate sourceTag in tooltips', () => {
    const phone1 = makeSummary({
      origin_key: 'mobile_mic:ios:uid1',
      origin_kind: 'mobile_mic',
      display_name: 'iPhone',
      device_name: 'iPhone',
      device_model: 'iPhone17,1',
      upload_channel: 'mobile_direct',
      provenance: 'client_declared',
    })
    const phone2 = makeSummary({
      origin_key: 'mobile_mic:ios:uid2',
      origin_kind: 'mobile_mic',
      display_name: 'iPhone',
      device_name: 'iPhone',
      device_model: 'iPhone17,1',
      upload_channel: 'mobile_direct',
      provenance: 'client_declared',
    })
    const phoneVisuals = buildOriginVisualMap([phone1, phone2])
    expect(phoneVisuals.byKey.get(phone1.originKey)?.pillLabel).toBe('iPhone #1')
    expect(phoneVisuals.byKey.get(phone2.originKey)?.pillLabel).toBe('iPhone #2')
    expect(phoneVisuals.byKey.get(phone1.originKey)?.badgeLabel).not.toBe(phoneVisuals.byKey.get(phone2.originKey)?.badgeLabel)

    // Distinct iOS hw.machine models (e.g. iPhone16,1 vs iPhone17,1) stay distinct without premature 8-rune truncation.
    const phone16 = makeSummary({
      origin_key: 'mobile_mic:ios:uid16',
      origin_kind: 'mobile_mic',
      display_name: 'iPhone',
      device_name: 'iPhone',
      device_model: 'iPhone16,1',
      upload_channel: 'mobile_direct',
      provenance: 'client_declared',
    })
    const phone17 = makeSummary({
      origin_key: 'mobile_mic:ios:uid17',
      origin_kind: 'mobile_mic',
      display_name: 'iPhone',
      device_name: 'iPhone',
      device_model: 'iPhone17,1',
      upload_channel: 'mobile_direct',
      provenance: 'client_declared',
    })
    const modelVisuals = buildOriginVisualMap([phone16, phone17])
    expect(modelVisuals.byKey.get(phone16.originKey)?.pillLabel).toBe('iPhone (iPhone16,1)')
    expect(modelVisuals.byKey.get(phone17.originKey)?.pillLabel).toBe('iPhone (iPhone17,1)')
    expect(modelVisuals.byKey.get(phone16.originKey)?.badgeLabel).toBe('iPhone16,1')
    expect(modelVisuals.byKey.get(phone17.originKey)?.badgeLabel).toBe('iPhone17,1')

    // Long models that collide after 12-rune truncation fall back to stable #1/#2 ordinals.
    const longModelA = makeSummary({
      origin_key: 'mobile_mic:ios:longA',
      origin_kind: 'mobile_mic',
      display_name: 'iPhone',
      device_name: 'iPhone',
      device_model: 'VeryLongDeviceModelNameA',
      upload_channel: 'mobile_direct',
      provenance: 'client_declared',
    })
    const longModelB = makeSummary({
      origin_key: 'mobile_mic:ios:longB',
      origin_kind: 'mobile_mic',
      display_name: 'iPhone',
      device_name: 'iPhone',
      device_model: 'VeryLongDeviceModelNameB',
      upload_channel: 'mobile_direct',
      provenance: 'client_declared',
    })
    const longVisuals = buildOriginVisualMap([longModelA, longModelB])
    expect(longVisuals.byKey.get(longModelA.originKey)?.pillLabel).toBe('iPhone #1')
    expect(longVisuals.byKey.get(longModelB.originKey)?.pillLabel).toBe('iPhone #2')

    const taggedImport = makeSummary({
      origin_key: 'manual_import:pc:tag:zoom',
      origin_kind: 'manual_import',
      display_name: 'Zoom 会议',
      source_tag: 'Zoom 会议',
      upload_channel: 'pc_import',
      provenance: 'client_declared',
    })
    const tooltip = formatOriginTooltip(taggedImport)
    expect(tooltip).toContain('Zoom 会议')
    expect(tooltip).not.toContain('备注：Zoom 会议')
  })

  it('prevents blank screen when toggling off last visible origin and toggles solo cleanly', () => {
    const all = ['k1', 'k2', 'k3']
    expect(toggleOriginVisibility(null, all, 'k1')).toEqual(['k2', 'k3'])
    expect(toggleOriginVisibility(['k2', 'k3'], all, 'k2')).toEqual(['k3'])
    // Toggling off the last remaining visible origin resets to all visible (null).
    expect(toggleOriginVisibility(['k3'], all, 'k3')).toBeNull()
    // Re-enabling the final hidden origin collapses back to null.
    expect(toggleOriginVisibility(['k2', 'k3'], all, 'k1')).toBeNull()

    expect(soloOriginVisibility(null, all, 'k2')).toEqual(['k2'])
    expect(soloOriginVisibility(['k2'], all, 'k2')).toBeNull()
  })

  it('suppresses transition dividers during interleaved concurrent multi-device talk', () => {
    // Non-concurrent handoff: 3 rows of A then 2 rows of B -> divider at index 3.
    const sequential = [
      { originKey: 'A', startAtMillis: 1_000 },
      { originKey: 'A', startAtMillis: 5_000 },
      { originKey: 'A', startAtMillis: 10_000 },
      { originKey: 'B', startAtMillis: 90_000 },
      { originKey: 'B', startAtMillis: 95_000 },
    ]
    expect(isOriginTransitionBoundary(sequential, 0)).toBe(false)
    expect(isOriginTransitionBoundary(sequential, 2)).toBe(false)
    expect(isOriginTransitionBoundary(sequential, 3)).toBe(true)
    expect(isOriginTransitionBoundary(sequential, 4)).toBe(false)

    // Interleaved concurrent talk within 60s: A -> B -> A -> B -> NO dividers!
    const concurrent = [
      { originKey: 'A', startAtMillis: 1_000 },
      { originKey: 'B', startAtMillis: 3_000 },
      { originKey: 'A', startAtMillis: 5_000 },
      { originKey: 'B', startAtMillis: 8_000 },
    ]
    expect(isOriginTransitionBoundary(concurrent, 1)).toBe(false)
    expect(isOriginTransitionBoundary(concurrent, 2)).toBe(false)
    expect(isOriginTransitionBoundary(concurrent, 3)).toBe(false)
  })

  it('renders Plan A tooltips with exact file name per bubble and aggregated files on legend', () => {
    const manual = makeSummary(rawManualPc)
    expect(formatOriginTooltip(manual)).toContain('包含文件：zoom_review.m4a、standup.wav')
    expect(formatOriginTooltip(manual, 'zoom_review.m4a')).toContain('文件：zoom_review.m4a')
    expect(formatOriginTooltip(manual, 'zoom_review.m4a')).not.toContain('standup.wav')
  })
})

describe('AudioRecordingImportGateway atomic recording_device attribution', () => {
  function baseJob(overrides: Partial<RecordingImportJob> = {}): RecordingImportJob {
    return {
      jobId: 'job-origin-1', userId: 42, revision: 1, phase: 'uploading',
      fileName: 'meeting.m4a', mimeType: 'audio/mp4', fileSize: 1024,
      durationMillis: 60_000, sha256: 'a'.repeat(64), startAtMillis: 1_725_000_000_000, timeZone: 'Asia/Shanghai',
      belongUserId: 42, recordingKind: 3, sourceHandle: '/tmp/origin-job.upload', uploadedBytes: 0,
      createdAtMillis: 1_725_000_000_100, updatedAtMillis: 1_725_000_000_100,
      ...overrides,
    }
  }

  it('separates pc_import channel descriptor from local/remote pc_direct hardware identity on new-session', async () => {
    const post = vi.fn(async (path: string) => {
      if (path === '/api/v1/audio/get-session-ls') return { session_ls: [] }
      if (path === '/api/v1/audio/check-exist-same-orig') return { exist_names: [] }
      return { session_id: '507f1f77bcf86cd799439011' }
    })
    const runtime = {
      requireSession: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }),
      authenticatedAudioPost: post,
      stateStore: { uniqueCode: async () => 'super-secret-unique-code' },
    } as unknown as ServiceRuntime
    const gateway = new AudioRecordingImportGateway(runtime)

    // External manual file import (recordingKind === 3) MUST NOT stamp Host machine name or device_uid.
    await gateway.ensureSession(baseJob({ recordingKind: 3, sourceTag: 'Zoom 访谈' }))
    const createCall = post.mock.calls.find(([p]) => p === '/api/v1/audio/new-session')
    expect(createCall?.[1]).toEqual(expect.objectContaining({
      recording_kind: 3,
      recording_device: {
        platform: 'desktop',
        upload_channel: 'pc_import',
        source_tag: 'Zoom 访谈',
      },
    }))

    // Local PC direct mic capture (recordingKind === 1, loopback) attaches derived device_uid without exposing uniqueCode.
    post.mockClear()
    await gateway.ensureSession(baseJob({ recordingKind: 1 }))
    const directCall = post.mock.calls.find(([p]) => p === '/api/v1/audio/new-session')
    expect(directCall?.[1]).toEqual(expect.objectContaining({
      recording_kind: 1,
      recording_device: expect.objectContaining({
        platform: 'desktop',
        upload_channel: 'pc_direct',
        device_uid: expect.stringMatching(/^dsk-[0-9a-f]{28}$/),
      }),
    }))
    const sentDirect = directCall?.[1] as { recording_device?: { device_uid?: string } }
    expect(sentDirect.recording_device?.device_uid).not.toContain('super-secret-unique-code')

    // Remote browser direct capture (remoteClient === true) MUST NOT inherit Host's ComputerName or device_uid.
    post.mockClear()
    await gateway.ensureSession(baseJob({ recordingKind: 1, remoteClient: true }))
    const remoteCall = post.mock.calls.find(([p]) => p === '/api/v1/audio/new-session')
    expect(remoteCall?.[1]).toEqual(expect.objectContaining({
      recording_kind: 1,
      recording_device: {
        platform: 'desktop',
        upload_channel: 'pc_direct',
      },
    }))

    // Legacy unspecified recordingKind === 0 omits recording_device so pre-upgrade jobs
    // are never rejected or misclassified as desktop_mic.
    post.mockClear()
    await gateway.ensureSession(baseJob({ recordingKind: 0 }))
    const legacyCall = post.mock.calls.find(([p]) => p === '/api/v1/audio/new-session')
    expect(legacyCall?.[1]).toEqual(expect.objectContaining({
      recording_kind: 0,
    }))
    expect((legacyCall?.[1] as Record<string, unknown>).recording_device).toBeUndefined()
  })
})

describe('Host + Tools + SDK 4-surface recording origin consistency', () => {
  const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
  const date = window.dateStamp
  const startAt = window.dateStamp + 3000
  const secondSessionId = '234567890123456789012345'
  const secondChildId = '223456789012345678901237'

  function createFixture(options: { retainedSupported?: boolean } = {}) {
    const retainedSupported = options.retainedSupported ?? true
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query') {
        if (!retainedSupported) {
          throw new ArkmePluginError('arkme-http-error', 'not found', false, 404, { upstreamStatus: 404 })
        }
        const filter = Array.isArray(body.origin_keys) ? new Set(body.origin_keys as string[]) : undefined
        const allItems = [
          {
            id: 'row-pendant', session_id: recordingId, child_id: childId, asr_item_index: 0,
            transcript_source: 'primary', start_at: startAt, end_at: startAt + 1000,
            text: '吊坠录的话', speaker: { number: 1, name: '张三' }, playable: true,
            active_ranges: [{ start_at: startAt, end_at: startAt + 1000 }], active_ranges_complete: true,
          },
          {
            id: 'row-import', session_id: secondSessionId, child_id: secondChildId, asr_item_index: 0,
            transcript_source: 'primary', start_at: startAt + 5000, end_at: startAt + 6000,
            text: '电脑导入的话', speaker: { number: 2, name: '李四' }, playable: false,
            active_ranges: [{ start_at: startAt + 5000, end_at: startAt + 6000 }], active_ranges_complete: true,
          },
        ]
        const sessionOrigins: Record<string, string> = {
          [recordingId]: rawPendantA.origin_key,
          [secondSessionId]: rawManualPc.origin_key,
        }
        const items = filter
          ? allItems.filter(item => filter.has(sessionOrigins[item.session_id]!))
          : allItems
        return {
          snapshot_id: 'snap-origin-1',
          items,
          next_cursor: body.cursor ? '' : 'next-origin-cursor',
          origins: [rawPendantA, rawManualPc],
          session_origins: sessionOrigins,
          session_file_names: { [secondSessionId]: 'zoom_review.m4a' },
        }
      }
      if (path === '/api/v1/audio/coverage/query') {
        return {
          source_version: 'cov-v1',
          has_more: false,
          items: [
            {
              memory_owner_user_id: 42,
              clipped_start_at: startAt,
              clipped_end_at: startAt + 1000,
              source_label: '吊坠 A1F8',
              processing: false,
              origin: rawPendantA,
            },
          ],
        }
      }
      if (path === '/api/v1/audio/get-recording-snapshot') {
        return {
          session_id: recordingId,
          status: 'uploaded',
          recording_kind: 2,
          origin: rawPendantA,
        }
      }
      if (path === '/api/v1/audio/recordings/query') {
        return {
          items: [
            {
              recording_uid: recordingId, status: 'available', uploader_user_id: 42, memory_owner_user_id: 42,
              start_at: startAt, end_at: startAt + 30_000, duration_ms: 30_000, owner_version: 1,
              origin: rawPendantA,
            },
            {
              recording_uid: secondSessionId, status: 'available', uploader_user_id: 42, memory_owner_user_id: 42,
              name: 'zoom_review.m4a', start_at: startAt + 5000, end_at: startAt + 35_000, duration_ms: 30_000, owner_version: 1,
              origin: rawManualPc,
            },
          ],
          has_more: false,
          next_page_cursor: '',
        }
      }
      if (path === '/api/v1/audio/recordings/transcript/query') {
        const isFirst = body.recording_uid === recordingId
        const owner = recordingOwnerResponse(path, body, [{
          id: isFirst ? recordingId : secondSessionId,
          childId: isFirst ? childId : secondChildId,
          startAt: isFirst ? startAt : startAt + 5000,
          duration: 30_000,
          items: [{
            text: isFirst ? '吊坠录的话' : '电脑导入的话',
            start: 0, end: 1000, ordinal: 0,
            speaker: { label: isFirst ? '张三' : '李四' },
          }],
        }])
        if (owner) return owner
      }
      const owner = recordingOwnerResponse(path, body, [{
        startAt, duration: 30_000,
        items: [{ text: '吊坠录的话', start: 0, end: 1000, ordinal: 0, speaker: { label: '张三' } }],
      }])
      if (owner) return owner
      throw new Error(`unexpected route ${path}`)
    })
    const service = new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000 },
      requireSession: async () => ({ userId: 42, accessToken: 'secret-access', refreshToken: 'secret-refresh' }),
      authenticatedAudioPost: post,
      stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)
    return { service, post }
  }

  it('seals origins identically across transcript, coverage, snapshot, Tools, and SDK and enforces cursor filter binding', async () => {
    const { service, post } = createFixture({ retainedSupported: true })

    // 1. Unfiltered retained transcript page
    const page = await service.recordingTranscriptPage(date, { window })
    expect(page.origins).toHaveLength(2)
    const pendantOrigin = page.origins!.find(o => o.originKind === 'pendant')!
    const manualOrigin = page.origins!.find(o => o.originKind === 'manual_import')!
    expect(page.items).toHaveLength(2)
    expect(page.items[0]?.originKey).toBe(pendantOrigin.originKey)
    expect(page.items[0]?.originFileName).toBeUndefined()
    expect(page.items[1]?.originKey).toBe(manualOrigin.originKey)
    expect(page.items[1]?.originFileName).toBe('zoom_review.m4a')
    expect(JSON.stringify(page)).not.toContain('2658DB36AE42A1F8')
    expect(JSON.stringify(page)).not.toContain('manual_import:pc')

    // 2. Coverage intervals share the exact same deterministic sealed originKey
    const covPart = await service.recordingDayPart(date, 'coverage', undefined, window)
    expect(covPart.coverage?.intervals[0]?.originKey).toBe(pendantOrigin.originKey)
    expect(covPart.coverage?.intervals[0]?.originDisplayName).toBe('吊坠 A1F8')

    // 3. Filtering by sealed originKey opens raw origin_key for Audio and preserves full origins catalog
    const filtered = await service.recordingTranscriptPage(date, { window, originKeys: [pendantOrigin.originKey] })
    expect(filtered.origins).toHaveLength(2)
    expect(filtered.items).toHaveLength(1)
    expect(filtered.items[0]?.text).toBe('吊坠录的话')
    const queryCalls = post.mock.calls.filter(([p]) => p === '/api/v1/audio/transcripts/current/query')
    expect(queryCalls.at(-1)?.[1]).toMatchObject({ origin_keys: [rawPendantA.origin_key] })

    // 4. Reusing unfiltered cursor with a filtered originKeys fails closed (409)
    await expect(service.recordingTranscriptPage(date, {
      window, cursor: page.nextCursor, originKeys: [pendantOrigin.originKey],
    })).rejects.toMatchObject({ code: 'recording-cursor-invalid', httpStatus: 409 })

    // 5. DSH Tool surface exposes origins + originKey + originFileName + origin_keys filter
    const tool = recordingTranscriptVersionsTool.create(
      {} as never,
      {
        recordingTranscriptVersions: (d, o) => service.recordingTranscriptVersions(d, o),
        recordingTranscriptPage: (d, o) => service.recordingTranscriptPage(d, o),
      } as never,
    )
    const toolDate = new Date(2026, 10, 18).getTime()
    const toolOut = await tool.execute(
      { action: 'read', date_stamp: toolDate, origin_keys: [manualOrigin.originKey] },
      { signal: new AbortController().signal } as never,
    )
    expect(String(toolOut)).toContain(manualOrigin.originKey)
    expect(String(toolOut)).toContain('zoom_review.m4a')
    expect(String(toolOut)).not.toContain('manual_import:pc')

    // 6. Public SDK + Host API dispatch preserve identical sealed contract
    const fakeArkmeService = {
      providerCapabilities: () => ({
        contractVersion: 1,
        provider: '@senguoyun/dsh-arkme',
        sdk: '@senguoyun/dsh-arkme/sdk',
        environment: 'test',
        features: {
          recordingTranscriptPages: true,
          recordingTranscriptVersions: true,
          recordingOriginTraceability: true,
        },
        limits: { maxTextLength: 20_000, maxSearchResults: 50, maxSyncPages: 10, maxImageBytes: 1, maxUploadBytes: 1 },
      }),
      recordingTranscriptPage: (d: number, o: Parameters<RecordingService['recordingTranscriptPage']>[1]) =>
        service.recordingTranscriptPage(d, o),
    } as unknown as ArkmeService

    const sdk = createArkmeSdk({
      fetchImpl: async (_url, init) => {
        const { operation, params } = JSON.parse(String(init?.body))
        return Response.json({
          ok: true,
          value: await dispatchArkmeHostOperation(
            fakeArkmeService, operation, params, undefined, undefined, undefined, undefined, init?.signal ?? undefined,
          ),
        })
      },
    })
    const sdkPage = await sdk.recordingTranscriptPage(date, { window, originKeys: [pendantOrigin.originKey] })
    expect(sdkPage.origins).toHaveLength(2)
    expect(sdkPage.items).toHaveLength(1)
    expect(sdkPage.items[0]?.originKey).toBe(pendantOrigin.originKey)
  })

  it('supports fallback dayPage path with full day origins catalog preserved when filtering', async () => {
    const { service } = createFixture({ retainedSupported: false })
    const all = await service.recordingTranscriptPage(date, { window })
    expect(all.origins).toHaveLength(2)
    expect(all.items).toHaveLength(2)

    const manualOrigin = all.origins!.find(o => o.originKind === 'manual_import')!
    const filtered = await service.recordingTranscriptPage(date, { window, originKeys: [manualOrigin.originKey] })
    expect(filtered.origins).toHaveLength(2)
    expect(filtered.items).toHaveLength(1)
    expect(filtered.items[0]?.text).toBe('电脑导入的话')
    expect(filtered.items[0]?.originKey).toBe(manualOrigin.originKey)
    expect(filtered.items[0]?.originFileName).toBe('zoom_review.m4a')
  })

  it('fails closed in Public SDK when provider lacks recordingOriginTraceability feature (P2-14)', async () => {
    const legacyService = {
      providerCapabilities: () => ({
        contractVersion: 1,
        provider: '@senguoyun/dsh-arkme',
        sdk: '@senguoyun/dsh-arkme/sdk',
        environment: 'test',
        features: {
          recordingTranscriptPages: true,
          recordingFileImport: true,
          recordingOriginTraceability: false,
        },
        limits: { maxTextLength: 20_000, maxSearchResults: 50, maxSyncPages: 10, maxImageBytes: 1, maxUploadBytes: 1 },
      }),
    } as unknown as ArkmeService

    const sdk = createArkmeSdk({
      fetchImpl: async (_url, init) => {
        const { operation, params } = JSON.parse(String(init?.body))
        return Response.json({
          ok: true,
          value: await dispatchArkmeHostOperation(
            legacyService, operation, params, undefined, undefined, undefined, undefined, init?.signal ?? undefined,
          ),
        })
      },
    })
    await expect(sdk.recordingTranscriptPage(date, { window, originKeys: ['arkme-recording-origin-v1.abc'] }))
      .rejects.toThrowError(/不支持按录音设备来源筛选/)
    await expect(sdk.importRecordingFile({
      fileRef: 'arkme-file-v1.11111111-2222-3333-4444-555555555555',
      startAtMillis: date + 1000,
      ownership: 'self',
      sourceTag: 'Zoom',
    })).rejects.toThrowError(/不支持录音来源备注/)
  })

  it('registers desktop v1 source tags in Host journal and resolves them without extra upload headers (P0-1)', async () => {
    const storedTags: Record<string, string> = {}
    const jobs: RecordingImportJob[] = []
    const service = new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000 },
      requireSession: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }),
      authenticatedAudioPost: vi.fn(),
      stateStore: {
        uniqueCode: async () => 'ref-test-key',
        listRecordingImportJobs: async () => [...jobs],
        putRecordingImportJob: async (_uid: number, job: RecordingImportJob) => { jobs.push(job) },
        admitRecordingImportJob: async (_uid: number, job: RecordingImportJob) => { jobs.push(job); return { kind: 'inserted', job } },
        recordingImportSourceTags: async (_scope: string, tasks: Array<{ taskId: string; sourceTag?: string }>) => {
          for (const task of tasks) {
            if (task.sourceTag !== undefined) {
              if (storedTags[task.taskId] !== undefined && storedTags[task.taskId] !== task.sourceTag) {
                throw new ArkmePluginError('recording-import-task-conflict', '来源备注冲突', false, 409)
              }
              storedTags[task.taskId] = task.sourceTag
            }
          }
          return Object.fromEntries(tasks.flatMap(t => storedTags[t.taskId] ? [[t.taskId, storedTags[t.taskId]!]] : []))
        },
      },
    } as unknown as ServiceRuntime, {
      recordingImportSource: {
        inspect: async () => ({ kind: 'wav', durationMillis: 10_000 }),
        discard: async () => {},
      },
    } as unknown as RecordingServiceDependencies)

    const nowHex = Date.now().toString(16).padStart(12, '0')
    const taskId = `${nowHex.slice(0, 8)}-${nowHex.slice(8, 12)}-7000-8000-000000000001`
    await service.registerRecordingImportSourceTags([{ taskId, sourceTag: 'Zoom 会议' }], 42)
    expect(storedTags[taskId]).toBe('Zoom 会议')

    // Conflict when registering a different sourceTag for the same taskId
    await expect(service.registerRecordingImportSourceTags([{ taskId, sourceTag: '飞书会议' }], 42))
      .rejects.toMatchObject({ code: 'recording-import-task-conflict' })

    // acceptRecordingImport WITHOUT explicit sourceTag (simulating v1 desktop bridge) resolves frozen Host tag!
    const accepted = await service.acceptRecordingImport('/tmp/desktop-v1.wav', {
      clientTaskId: taskId,
      fileName: 'desktop-v1.wav',
      mimeType: 'audio/wav',
      fileSize: 2048,
      sha256: 'b'.repeat(64),
      startAtMillis: date + 1000,
      belongUserId: 42,
      recordingKind: 3,
    }, 42)
    expect(accepted.fileName).toBe('desktop-v1.wav')
    expect(jobs[0]?.sourceTag).toBe('Zoom 会议')
  })

  it('scopes retainedTranscriptEnrichment by rawOriginKeys so unrelated processing origins never trap empty filtered views (P1-5)', async () => {
    const queriedTranscriptIds: string[] = []
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query') {
        return {
          snapshot_id: 'snap-empty-filter',
          items: [],
          next_cursor: '',
          origins: [rawPendantA, rawManualPc],
        }
      }
      if (path === '/api/v1/audio/recordings/query') {
        return {
          items: [
            {
              recording_uid: recordingId, status: 'available', uploader_user_id: 42, memory_owner_user_id: 42,
              start_at: startAt, end_at: startAt + 30_000, duration_ms: 30_000, owner_version: 1,
              origin: rawPendantA,
            },
            {
              recording_uid: secondSessionId, status: 'available', uploader_user_id: 42, memory_owner_user_id: 42,
              name: 'zoom_review.m4a', start_at: startAt + 5000, end_at: startAt + 35_000, duration_ms: 30_000, owner_version: 1,
              origin: rawManualPc,
            },
          ],
          has_more: false,
          next_page_cursor: '',
        }
      }
      if (path === '/api/v1/audio/recordings/transcript/query') {
        const uid = String(body.recording_uid)
        queriedTranscriptIds.push(uid)
        const isPendant = uid === recordingId
        return {
          status: 'available',
          recording_uid: uid,
          revision: recordingRevision,
          start_at: isPendant ? startAt : startAt + 5000,
          speakers: [],
          utterances: [],
          has_more: false,
          next_page_cursor: '',
          coverage: {
            ready_count: 0,
            processing_count: isPendant ? 1 : 0,
            failed_count: 0,
            silent_count: isPendant ? 0 : 1,
            candidate_count: 1,
          },
          asr_input: { duration_ms: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0, estimated_count: 0, missing_history_count: 0 },
          storage: { bytes: 0, archive_bytes: 0, clip_bytes: 0, confirmed_count: 0, pending_count: 0, unknown_count: 0 },
        }
      }
      throw new Error(`unexpected route ${path}`)
    })
    const service = new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000 },
      requireSession: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }),
      authenticatedAudioPost: post,
      stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)

    const originKeySecret = createHash('sha256').update('ref-test-key').update('\0').update('arkme-recording-origin-v1').digest()
    const manualOriginKey = sealRecordingOriginKey(rawManualPc.origin_key, { viewerUserId: 42, environment: 'test' }, originKeySecret)
    const pendantOriginKey = sealRecordingOriginKey(rawPendantA.origin_key, { viewerUserId: 42, environment: 'test' }, originKeySecret)

    const page = await service.recordingTranscriptPage(date, { window, originKeys: [manualOriginKey] })
    // Verify the real wire path actually parsed canonical transcript enrichment (non-zero duration!),
    // queried ONLY the selected origin (secondSessionId), and skipped pendantA!
    expect(queriedTranscriptIds).toEqual([secondSessionId])
    expect(page.state).toBe('empty')
    expect(page.processingCount).toBe(0)
    expect(page.totalDurationMillis).toBe(30_000)
    expect(page.message).toBe('所选设备来源暂无转写')
    expect(page.origins).toHaveLength(2)

    // Positive control: querying the processing pendant origin parses coverage and reports processing state.
    queriedTranscriptIds.length = 0
    const pendantPage = await service.recordingTranscriptPage(date, { window, originKeys: [pendantOriginKey] })
    expect(queriedTranscriptIds).toEqual([recordingId])
    expect(pendantPage.state).toBe('processing')
    expect(pendantPage.processingCount).toBe(1)
    expect(pendantPage.totalDurationMillis).toBe(30_000)
  })

  it('bounds and prunes recordingImportSourceTags in ArkmeStateStore, rejects C1 control chars, and maps conflicts to 409 (Round-2 P2-6 & P2-7)', async () => {
    expect(() => normalizeRecordingSourceTag('bad\u0085tag')).toThrowError(/控制字符/)
    const dir = mkdtempSync(join(tmpdir(), 'arkme-origin-tags-'))
    try {
      const store = new ArkmeStateStore(join(dir, 'state.json'))
      const nowMs = Date.now()
      const makeUuid7 = (offsetMs: number, seq: number) => {
        const hex = (nowMs + offsetMs).toString(16).padStart(12, '0')
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-${seq.toString(16).padStart(12, '0')}`
      }
      const firstId = makeUuid7(-1000, 1)
      await store.recordingImportSourceTags('test:42', [{ taskId: firstId, sourceTag: 'Zoom' }])
      await expect(store.recordingImportSourceTags('test:42', [{ taskId: firstId, sourceTag: 'Teams' }]))
        .rejects.toBeInstanceOf(RecordingImportContractError)

      const service = new RecordingService({
        subscribeAccountScope: () => () => {},
        config: { environment: 'test', maxTextLength: 20_000 },
        requireSession: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }),
        authenticatedAudioPost: vi.fn(),
        stateStore: store,
      } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)
      await expect(service.registerRecordingImportSourceTags([{ taskId: firstId, sourceTag: 'Teams' }], 42))
        .rejects.toMatchObject({ code: 'recording-import-task-conflict', httpStatus: 409, retryable: false })

      await store.recordingImportSourceTags('test:42', [{ taskId: firstId, sourceTag: null }])
      expect(await store.recordingImportSourceTags('test:42', [{ taskId: firstId }])).toEqual({})

      const batch1 = Array.from({ length: 200 }, (_, idx) => ({
        taskId: makeUuid7(idx, idx + 10),
        sourceTag: `批次${String(idx)}`,
      }))
      const batch2 = Array.from({ length: 100 }, (_, idx) => ({
        taskId: makeUuid7(200 + idx, 210 + idx),
        sourceTag: `批次${String(200 + idx)}`,
      }))
      // Mark batch1[0] as an active non-terminal job and batch1[1] as a completed (accepted: true) outbox task:
      // batch1[0] MUST survive cap eviction AND reload; completed batch1[1] MUST be evicted by the 256 cap!
      await store.putRecordingImportJob(42, {
        jobId: 'job-active-0',
        userId: 42,
        clientTaskId: batch1[0]!.taskId,
        fileName: 'active.wav',
        mimeType: 'audio/wav',
        fileSize: 1024,
        sha256: 'a'.repeat(64),
        durationMillis: 1000,
        startAtMillis: nowMs,
        belongUserId: 42,
        recordingKind: 3,
        sourceHandle: '/tmp/active.wav',
        phase: 'uploading',
        revision: 1,
        uploadedBytes: 0,
        createdAtMillis: nowMs,
        updatedAtMillis: nowMs,
        sourceTag: '批次0',
      })
      await store.importTasks('test:42', tasks => {
        tasks[batch1[1]!.taskId] = {
          task_id: batch1[1]!.taskId,
          file_name: 'done.wav',
          file_size: 1024,
          start_at: nowMs,
          duration_ms: 1000,
          belong_user_id: 42,
          item_index: 0,
          item_count: 1,
          phase: 'finalizing',
          accepted: true,
          revision: 2,
        }
      })
      await store.recordingImportSourceTags('test:42', batch1)
      await store.recordingImportSourceTags('test:42', batch2)
      const reloaded = new ArkmeStateStore(join(dir, 'state.json'))
      const all = [...batch1, ...batch2]
      const fetched = await reloaded.recordingImportSourceTags('test:42', all.map(item => ({ taskId: item.taskId })))
      expect(Object.keys(fetched).length).toBeLessThanOrEqual(256)
      expect(fetched[batch1[0]!.taskId]).toBe('批次0')
      expect(fetched[batch2[99]!.taskId]).toBe('批次299')
      expect(fetched[batch1[1]!.taskId]).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('separates pcImportChannelDevice from Host hardware identity, memoizes sealer, and propagates hasCustomAlias', () => {
    const imp = pcImportChannelDevice('  Zoom 会议  ')
    expect(imp).toEqual({
      platform: 'desktop',
      upload_channel: 'pc_import',
      source_tag: 'Zoom 会议',
    })
    expect('name' in imp).toBe(false)
    expect('device_uid' in imp).toBe(false)

    const binding = { viewerUserId: 42, environment: 'test' }
    const sealer = createRecordingOriginSealer(binding, testKey)
    const rawAliased: RawAudioRecordingOrigin = {
      ...rawPendantA,
      display_name: '办公室吊坠',
      has_custom_alias: true,
    }
    const parsed = parseRawRecordingOrigin(rawAliased)!
    expect(parsed.has_custom_alias).toBe(true)
    const summary = sealer.projectSummary(parsed)
    expect(summary.hasCustomAlias).toBe(true)
    expect(summary.originKey).toBe(sealRecordingOriginKey(rawPendantA.origin_key, binding, testKey))
    expect(sealer.seal(rawPendantA.origin_key)).toBe(summary.originKey)
  })

  it('sends import_task_id alongside pc_direct for desktop direct mic (recordingKind=1) and omits redundant recording_device on snapshot save (P0 & P1-3)', async () => {
    const newSessionCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const taskId = '01950000-0000-7000-8000-000000000011'
    const importTasks: Record<string, Record<string, unknown>> = {
      [taskId]: { task_id: taskId, registered: true, createStarted: false },
    }
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/new-session') {
        newSessionCalls.push({ path, body })
        return { session_id: recordingId }
      }
      if (path === '/api/v1/audio/check-exist-same-orig') return { exist_names: [] }
      if (path === '/api/v1/audio/recording-snapshot') return {}
      return {}
    })
    const runtime = {
      config: { environment: 'test', maxTextLength: 20_000 },
      subscribeAccountScope: () => () => {},
      requireSession: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }),
      authenticatedAudioPost: post,
      stateStore: {
        uniqueCode: async () => 'unique-pc-direct-key',
        importTasks: async (_scope: string, mutate?: (map: Record<string, Record<string, unknown>>) => void) => {
          mutate?.(importTasks)
          return importTasks
        },
        getRecordingImportJob: async () => ({
          jobId: 'job-direct-1',
          userId: 42,
          sessionId: recordingId,
          recordingKind: 1,
        }),
      },
    } as unknown as ServiceRuntime

    const gateway = new AudioRecordingImportGateway(runtime)
    await gateway.ensureSession({
      jobId: 'job-direct-1',
      userId: 42,
      clientTaskId: taskId,
      fileName: 'direct-mic.wav',
      mimeType: 'audio/wav',
      fileSize: 2048,
      sha256: 'a'.repeat(64),
      durationMillis: 5000,
      startAtMillis: startAt,
      belongUserId: 42,
      recordingKind: 1,
      timeZone: 'Asia/Shanghai',
      sourceHandle: '/tmp/direct-mic.wav',
      phase: 'uploading',
      revision: 1,
      uploadedBytes: 0,
      createdAtMillis: startAt,
      updatedAtMillis: startAt,
    })
    expect(newSessionCalls).toHaveLength(1)
    expect(newSessionCalls[0]!.body.import_task_id).toBe(taskId)
    expect(newSessionCalls[0]!.body.recording_kind).toBe(1)
    expect(newSessionCalls[0]!.body.recording_device).toMatchObject({
      platform: 'desktop',
      upload_channel: 'pc_direct',
      device_uid: deriveDesktopDeviceUid('unique-pc-direct-key'),
    })
    expect((newSessionCalls[0]!.body.recording_device as Record<string, unknown>).source_tag).toBeUndefined()

    // Host recordingSnapshot(save=true) for recordingKind=1 with upload_location omits redundant
    // browser-cached recording_device so a later ComputerName rename never rejects upload_location.
    const service = new RecordingService(runtime, {} as RecordingServiceDependencies)
    vi.spyOn(service as any, 'openRecordingImportRef').mockResolvedValue({ userId: 42, jobId: 'job-direct-1' })
    const loc = { status: 'available' as const, coordinate_system: 'wgs84' as const, latitude: 31.2, longitude: 121.4, captured_at: startAt }
    await service.recordingSnapshot({
      accountKey: 'test:42',
      importRef: 'imp-direct-1',
      recording_device: { platform: 'desktop', name: 'Renamed-Old-Mac', upload_channel: 'pc_direct' },
      upload_location: loc,
    }, true)
    const snapCall = post.mock.calls.find(([path]) => path === '/api/v1/audio/recording-snapshot')
    expect(snapCall?.[1]).toEqual({ session_id: recordingId, upload_location: loc })

    // Permanent backend 1001 rejection and HTTP 4xx ArkmePluginError both map cleanly to non-retryable recording-snapshot-rejected.
    post.mockRejectedValueOnce(new ArkmeUpstreamResponseError('arkme-code-1001', '参数错误', true, 502))
    await expect(service.recordingSnapshot({
      accountKey: 'test:42',
      importRef: 'imp-direct-1',
      upload_location: loc,
    }, true)).rejects.toMatchObject({ code: 'recording-snapshot-rejected', retryable: false })

    post.mockRejectedValueOnce(new ArkmePluginError('arkme-http-error', 'Arkme 服务返回 HTTP 404', false, 502, { upstreamStatus: 404 }))
    await expect(service.recordingSnapshot({
      accountKey: 'test:42',
      importRef: 'imp-direct-1',
      upload_location: loc,
    }, true)).rejects.toMatchObject({ code: 'recording-snapshot-rejected', retryable: false })
  })

  it('pushes down origin_keys on includeOriginCatalog=false dayPage and supports >100 sessions within maxRecordings=200 (P1-4)', async () => {
    const queryBodies: Array<Record<string, unknown>> = []
    const owner = new RecordingReadOwner({
      requireSession: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }),
      authenticatedAudioPost: async (path: string, body: Record<string, unknown>) => {
        if (path === '/api/v1/audio/recordings/query') {
          queryBodies.push(body)
          const pageIndex = body.page_cursor === 'p2' ? 1 : body.page_cursor === 'p3' ? 2 : 0
          const count = pageIndex === 2 ? 20 : 50
          return {
            items: Array.from({ length: count }, (_, i) => {
              const seq = pageIndex * 50 + i
              return {
                recording_uid: `${(seq + 1).toString(16).padStart(24, '0')}`,
                status: 'available',
                uploader_user_id: 42,
                memory_owner_user_id: 42,
                start_at: startAt + seq * 1000,
                end_at: startAt + seq * 1000 + 500,
                duration_ms: 500,
                owner_version: 1,
                origin: rawManualPc,
              }
            }),
            has_more: pageIndex < 2,
            next_page_cursor: pageIndex === 0 ? 'p2' : pageIndex === 1 ? 'p3' : '',
            transcript_metadata_batch: true,
          }
        }
        if (path === '/api/v1/audio/recordings/transcript/metadata') {
          const uids = (body.recording_uids as string[]) ?? []
          return {
            items: uids.map(uid => ({
              status: 'available',
              recording_uid: uid,
              revision: recordingRevision,
              start_at: startAt,
              speakers: [],
              utterances: [],
              has_more: false,
              next_page_cursor: '',
              coverage: { ready_count: 1, processing_count: 0, failed_count: 0, silent_count: 0, candidate_count: 1 },
              asr_input: { duration_ms: 500, confirmed_count: 1, pending_count: 0, unknown_count: 0, estimated_count: 0, missing_history_count: 0 },
              storage: { bytes: 100, archive_bytes: 100, clip_bytes: 0, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
            })),
          }
        }
        if (path === '/api/v1/audio/recordings/transcript/query') {
          return {
            status: 'available',
            recording_uid: String(body.recording_uid),
            revision: recordingRevision,
            start_at: startAt,
            speakers: [],
            utterances: [],
            has_more: false,
            next_page_cursor: '',
            coverage: { ready_count: 0, processing_count: 0, failed_count: 0, silent_count: 1, candidate_count: 1 },
            asr_input: { duration_ms: 500, confirmed_count: 1, pending_count: 0, unknown_count: 0, estimated_count: 0, missing_history_count: 0 },
            storage: { bytes: 100, archive_bytes: 100, clip_bytes: 0, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
          }
        }
        throw new Error(`unexpected ${path}`)
      },
    })
    const page = await owner.dayPage(
      { startAt: date, endAt: date + 86_400_000 },
      'primary',
      { userId: 42, accessToken: 'a', refreshToken: 'r' },
      undefined,
      undefined,
      200,
      [rawManualPc.origin_key],
      false,
    )
    expect(queryBodies).toHaveLength(3)
    expect(queryBodies.every(body => Array.isArray(body.origin_keys) && body.origin_keys[0] === rawManualPc.origin_key)).toBe(true)
    expect(page.totalDurationMillis).toBe(120 * 500)
  })

  it('preserves fragment origin across multi-page dayPage continuations even when includeOriginCatalog is false (FLAG-3)', async () => {
    const recId = 'a'.repeat(24)
    const manyItems = Array.from({ length: 7 }, (_, idx) => ({
      text: `片段${String(idx)}_` + '测'.repeat(3500),
      start: idx * 10_000,
      end: idx * 10_000 + 5000,
      ordinal: idx,
      speaker: { label: '我' },
    }))
    const owner = new RecordingReadOwner({
      requireSession: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }),
      authenticatedAudioPost: async (path: string, body: Record<string, unknown>) => {
        if (path === '/api/v1/audio/recordings/query') {
          return {
            items: [{
              recording_uid: recId,
              status: 'available',
              uploader_user_id: 42,
              memory_owner_user_id: 42,
              start_at: startAt,
              end_at: startAt + 120_000,
              duration_ms: 120_000,
              owner_version: 1,
              name: 'multi-page.wav',
              origin: rawManualPc,
            }],
            has_more: false,
            next_page_cursor: '',
          }
        }
        const res = recordingOwnerResponse(path, body, [{
          id: recId,
          childId,
          startAt,
          duration: 120_000,
          items: manyItems,
        }])
        if (res) return res
        throw new Error(`unexpected ${path}`)
      },
    } as any)
    const page1 = await owner.dayPage(
      { startAt: date, endAt: date + 86_400_000 },
      'primary',
      { userId: 42, accessToken: 'a', refreshToken: 'r' },
      undefined,
      undefined,
      200,
      undefined,
      false,
    )
    expect(page1.origins).toBeUndefined()
    expect(page1.items[0]?.origin?.origin_key).toBe(rawManualPc.origin_key)
    expect(page1.next).toBeDefined()

    const page2 = await owner.dayPage(
      { startAt: date, endAt: date + 86_400_000 },
      'primary',
      { userId: 42, accessToken: 'a', refreshToken: 'r' },
      page1.next,
      undefined,
      200,
      undefined,
      false,
    )
    expect(page2.origins).toBeUndefined()
    expect(page2.items.length).toBeGreaterThan(0)
    expect(page2.items.every(item => item.origin?.origin_key === rawManualPc.origin_key)).toBe(true)
  })

  it('pre-validates sourceTag in prepareRecordingDirectory and importStagedRecordingBatch before scanning/staging (P2)', async () => {
    const scan = vi.fn()
    await expect(prepareRecordingDirectory(
      { recordingImportUserId: async () => 42, recordingDirectorySnapshot: vi.fn() },
      { scan, inspect: vi.fn(), openForUpload: vi.fn() },
      { directoryPath: '/tmp', recursive: false, ownership: 'self', sourceTag: '超'.repeat(41) },
    )).rejects.toMatchObject({ code: 'recording-source-tag-invalid' })
    expect(scan).not.toHaveBeenCalled()

    await expect(importStagedRecordingBatch(
      { readLocal: vi.fn(async () => ({ path: '/tmp/a.wav', file: { fileName: 'a.wav', mimeType: 'audio/wav', size: 1024 } })) } as any,
      { recordingImportUserId: async () => 42, recordingDirectorySnapshot: vi.fn(), acceptRecordingImport: vi.fn() } as any,
      '/tmp',
      [{ fileRef: 'f1', startAtMillis: startAt, ownership: 'self', timeZone: 'Asia/Shanghai', sourceTag: 'bad\u0007tag' }],
      { plan: vi.fn() } as any,
    )).rejects.toMatchObject({ code: 'recording-source-tag-invalid' })
  })
})
