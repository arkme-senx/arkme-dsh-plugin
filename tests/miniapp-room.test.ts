import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { verifyMiniAppSDKTypesUpToDate } from '../src/miniapps/openapi-sync.js'
import { buildServerContractManifest, packMiniAppDirectoryToZip } from '../src/miniapps/publisher.js'
import { applyDeterministicManifestFixes } from '../src/miniapps/self-heal.js'
import { extractMiniAppScopesFromCode, validateMiniAppManifest, verifyMiniAppDirectory } from '../src/miniapps/validator.js'

function extractZipFileText(zip: Uint8Array, targetName: string): string | null {
  const buf = Buffer.from(zip)
  let offset = 0
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const method = buf.readUInt16LE(offset + 8)
    const compSize = buf.readUInt32LE(offset + 18)
    const nameLen = buf.readUInt16LE(offset + 26)
    const extraLen = buf.readUInt16LE(offset + 28)
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8')
    const dataStart = offset + 30 + nameLen + extraLen
    const dataEnd = dataStart + compSize
    if (name === targetName) {
      const slice = buf.subarray(dataStart, dataEnd)
      const raw = method === 8 ? inflateRawSync(slice) : slice
      return raw.toString('utf8')
    }
    offset = dataEnd
  }
  return null
}

describe('miniapp session rooms validator & publisher (Phase 1)', () => {
  const baseManifest = {
    format: 'arkme-miniapp',
    format_version: 1,
    name: '即我五子棋',
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '私聊与群聊回合制五子棋联机示例',
    entry: 'index.html',
    icon: 'icon.png',
    permissions: [
      { scope: 'room:session', required: true, default_range: 'room', reason: '加入房间并展示席位信息' },
      { scope: 'room:state', required: true, default_range: 'room', reason: '同步本局棋盘与落子状态' },
      { scope: 'storage:private', required: false, default_range: 'created_by_app', reason: '保存个人历史战绩' },
    ],
    room: {
      min_seats: 2,
      max_seats: 2,
      allow_spectators: true,
      allow_open_invite: false,
      default_seat_labels: ['黑棋', '白棋'],
      milestone_templates: {
        match_win: '{winner} 在第 {stat:moves} 步获胜',
        match_draw: '双方激战 {stat:moves} 步握手言和',
      },
    },
    allowed_external_urls: [],
  }

  it('accepts valid room manifest with allowlisted scopes and templates', () => {
    const res = validateMiniAppManifest(baseManifest)
    expect(res.errors).toEqual([])
    expect(res.manifest?.room?.max_seats).toBe(2)
    expect(res.manifest?.room?.allow_open_invite).toBe(false)
  })

  it('rejects room permissions combined with personal data or media scopes', () => {
    for (const forbidden of ['record:read', 'arrangement:read', 'person:read', 'media:pick']) {
      const res = validateMiniAppManifest({
        ...baseManifest,
        permissions: [
          { scope: 'room:session', required: true, default_range: 'room', reason: '加入房间并占座' },
          { scope: forbidden, required: true, default_range: 'all', reason: '试图越权读取数据' },
        ],
      })
      expect(res.errors.some((e) => e.code === 'manifest_room_personal_data_conflict')).toBe(true)
    }
  })

  it('rejects invalid room boolean flags, invalid seat labels, unsupported placeholders and HTML', () => {
    const res = validateMiniAppManifest({
      ...baseManifest,
      room: {
        ...baseManifest.room,
        allow_spectators: 'yes',
        allow_open_invite: 1,
        default_seat_labels: ['https://evil.example', '<b>黑</b>'],
        milestone_templates: {
          bad_ph: '{winner} 与 {unknown_var} 对局结束',
          bad_html: '<b>{winner}</b> 获胜了',
        },
      },
    })
    expect(res.errors.filter((e) => e.code === 'manifest_room_config_invalid').length).toBeGreaterThanOrEqual(6)
  })

  it('preserves room config in buildServerContractManifest and packMiniAppDirectoryToZip, defaulting room:* range to room', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'miniapp-room-pack-'))
    try {
      const manifestWithoutRoomRange = {
        ...baseManifest,
        permissions: [
          { scope: 'room:session', required: true, reason: '加入房间并展示席位信息' },
          { scope: 'room:state', required: true, reason: '同步本局棋盘与落子状态' },
        ],
      }
      const validated = validateMiniAppManifest(manifestWithoutRoomRange)
      expect(validated.errors).toEqual([])
      const contract = buildServerContractManifest(validated.manifest!)
      expect(contract.room).toEqual(baseManifest.room)
      expect((contract.permissions as Array<{ scope: string; default_range: string }>).map((p) => p.default_range)).toEqual(['room', 'room'])

      mkdirSync(path.join(tmpDir, 'assets'), { recursive: true })
      writeFileSync(path.join(tmpDir, 'manifest.json'), JSON.stringify(manifestWithoutRoomRange, null, 2))
      writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><html><body><script src="./assets/app.js"></script></body></html>')
      writeFileSync(path.join(tmpDir, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      writeFileSync(path.join(tmpDir, 'assets', 'app.js'), 'window.mp.room.getInfo(); window.mp.room.state.list({ collection: "board" });')

      const packed = packMiniAppDirectoryToZip(tmpDir)
      const packedManifestText = extractZipFileText(packed.zipBytes, 'manifest.json')
      expect(packedManifestText).toBeTruthy()
      const packedManifest = JSON.parse(packedManifestText!)
      expect(packedManifest.room).toEqual(baseManifest.room)
      expect(packedManifest.permissions.map((p: { default_range: string }) => p.default_range)).toEqual(['room', 'room'])
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('self-heals missing room:* permissions with default_range="room"', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'miniapp-room-heal-'))
    try {
      const manifestPath = path.join(tmpDir, 'manifest.json')
      writeFileSync(manifestPath, JSON.stringify({ ...baseManifest, permissions: [] }, null, 2))
      writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><html><body><script src="./app.js"></script></body></html>')
      writeFileSync(path.join(tmpDir, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      writeFileSync(path.join(tmpDir, 'app.js'), 'window.mp.room.claimSeat(); window.mp.room.state.upsert({ collection: "g", items: [] });')
      const report = verifyMiniAppDirectory(tmpDir)
      const fixed = applyDeterministicManifestFixes(manifestPath, report)
      expect(fixed).toContain('undeclared_permission')
      const postReport = verifyMiniAppDirectory(tmpDir)
      expect(postReport.ok).toBe(true)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('extracts room:session and room:state scopes from JS calls', () => {
    const code = `
      const ctx = await window.mp.room.getInfo();
      await window.mp.room.claimSeat({ seat_index: 0 });
      await window.mp.room.state.upsert({ collection: 'board', items: [] });
      await window.mp.room.host.setLock({ locked: true });
    `
    expect(extractMiniAppScopesFromCode(code)).toEqual(['room:session', 'room:state'])
  })

  it('keeps sdk-types.generated.d.ts strictly in sync with openapi-sync generator', () => {
    expect(verifyMiniAppSDKTypesUpToDate().ok).toBe(true)
  })

  it('rejects room block without room:session permission and counts milestone template length by Unicode code points', () => {
    const noRoomPerm = validateMiniAppManifest({
      ...baseManifest,
      permissions: [],
    })
    expect(noRoomPerm.errors.some((e) => e.code === 'manifest_room_permission_missing')).toBe(true)

    const tooShortEmoji = validateMiniAppManifest({
      ...baseManifest,
      room: { ...baseManifest.room, milestone_templates: { short: '🎉🎉' } },
    })
    expect(tooShortEmoji.errors.some((e) => e.code === 'manifest_room_config_invalid')).toBe(true)

    const validLongEmoji = validateMiniAppManifest({
      ...baseManifest,
      room: { ...baseManifest.room, milestone_templates: { ok: '🎉'.repeat(70) } },
    })
    expect(validLongEmoji.errors).toEqual([])
  })

  it('aligns sdk-types.generated.d.ts room methods with sdk-runtime.ts', () => {
    const check = verifyMiniAppSDKTypesUpToDate()
    expect(check.ok).toBe(true)
    for (const sig of [
      'getContext():',
      'shareCurrentRoom(',
      'getSnapshot(',
      'updateStatus(',
      'expected_room_version: number',
      'idempotency_key: string',
      'lock(params:',
      'query(params:',
      'delete(params:',
      'realtime?: {',
      "'room.realtime'",
    ]) {
      expect(check.expected).toContain(sig)
    }
    expect(check.expected).not.toContain('getInfo(')
    expect(check.expected).not.toContain('setStatus(')
    expect(check.expected).not.toContain('setLock(')
  })

  it('allows TypeScript consumers to subscribe to room.realtime events via generated SDK types', () => {
    // Compile-time contract check against sdk-types.generated.d.ts
    type CheckOnEvent = (sdk: import('../src/miniapps/sdk-types.generated').ArkmeMiniAppSDK) => void
    const verifyConsumer: CheckOnEvent = (sdk) => {
      const off = sdk.onEvent('room.realtime', (_payload) => {})
      void off()
      void sdk.room?.shareCurrentRoom?.()
      void sdk.room?.realtime?.connect({ transport: 'ws' })
      void sdk.room?.realtime?.send({ kind: 'input', target: 'authority', payload: { steer: 1 } })
    }
    expect(typeof verifyConsumer).toBe('function')
  })

  it('validates room.realtime boolean flag and detects shareCurrentRoom/realtime.* scopes', () => {
    const ok = validateMiniAppManifest({
      ...baseManifest,
      room: { ...baseManifest.room, realtime: true },
    })
    expect(ok.errors).toEqual([])
    expect(ok.manifest?.room?.realtime).toBe(true)

    const bad = validateMiniAppManifest({
      ...baseManifest,
      room: { ...baseManifest.room, realtime: 'ws' },
    })
    expect(bad.errors.some((e) => e.code === 'manifest_room_config_invalid' && e.path === 'manifest.json#room.realtime')).toBe(true)

    const scopesShare = extractMiniAppScopesFromCode('await window.mp.room.shareCurrentRoom()')
    expect(scopesShare).toContain('room:session')
    const scopesRT = extractMiniAppScopesFromCode('await window.mp.room.realtime.connect({}); await mp.room.realtime.send({ kind: "input", payload: {} })')
    expect(scopesRT).toContain('room:session')
  })

  it('validates the official gomoku-duel reference sample bundle cleanly when present', () => {
    const sampleDir = '/Users/tison/arkme/.agy-worktrees/miniapp-room-meta/openspec/changes/c20261127-miniapp-session-rooms/official-samples/gomoku-duel'
    if (!existsSync(sampleDir)) return
    const report = verifyMiniAppDirectory(sampleDir)
    expect(report.errors).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.stats.detectedScopes).toEqual(['room:session', 'room:state', 'storage:private'])
  })
})
