import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apply, Config as ConfigSchema } from '../src/index.js'
import {
  isLegacyTeamCodexHookCommand,
  runLegacyTeamCodexCleanup,
  splitHookCommandTokens,
} from '../src/legacy-team-codex-cleanup.js'
import { startArkmeStandaloneCore, type StandaloneCoreHandle } from '../src/standalone-core.js'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'

const tempDirs: string[] = []
const restrictedDirs: string[] = []
let activeCore: StandaloneCoreHandle | undefined
const originalCodexHome = process.env.CODEX_HOME

const SAMPLE_UUID = '11111111-1111-4111-8111-111111111111'
const SAMPLE_UUID_2 = '22222222-2222-4222-8222-222222222222'
const SAMPLE_UUID_3 = '33333333-3333-4333-8333-333333333333'
const SAMPLE_HOME_KEY = 'a'.repeat(64)
const OTHER_HOME_KEY = 'b'.repeat(64)

function makeTempDir(prefix = 'arkme-legacy-codex-cleanup-'): string {
  const dir = join(tmpdir(), `${prefix}${Date.now()}-${Math.random().toString(16).slice(2)}`)
  mkdirSync(dir, { recursive: true })
  tempDirs.push(dir)
  return dir
}

function sha256Realpath(dir: string): string {
  return createHash('sha256').update(realpathSync(dir)).digest('hex')
}

function createMemorySessionStore(initial?: ArkmeSessionCredentials): ArkmeSessionStore {
  let stored: ArkmeSessionCredentials | undefined = initial ? { ...initial } : undefined
  return {
    async read() { return stored },
    async write(creds) { stored = { ...creds } },
    async delete() { stored = undefined },
  }
}

beforeEach(() => {
  // Never inherit a developer's real CODEX_HOME during unit tests (R2 F6).
  delete process.env.CODEX_HOME
})

afterEach(async () => {
  if (originalCodexHome === undefined) {
    delete process.env.CODEX_HOME
  } else {
    process.env.CODEX_HOME = originalCodexHome
  }
  if (activeCore) {
    await activeCore.close()
    activeCore = undefined
  }
  while (restrictedDirs.length > 0) {
    const dir = restrictedDirs.pop()!
    try {
      chmodSync(dir, 0o700)
    } catch {
      // Ignore cleanup errors on already-removed dirs.
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('legacy team-codex cleanup migration', () => {
  it('parses POSIX shlex and Windows double-quoted commands and rejects compound/expanded shell syntax (R2 F1)', () => {
    expect(splitHookCommandTokens(`'/usr/bin/python3' '/Users/o'"'"'neil/My App/team-codex/bridge.py' record`)).toEqual([
      '/usr/bin/python3',
      "/Users/o'neil/My App/team-codex/bridge.py",
      'record',
    ])
    expect(splitHookCommandTokens(`"C:\\Python311\\python.exe" "C:\\Users\\Alice Smith\\team-codex\\bridge.py" capture ${SAMPLE_UUID} --home-key ${SAMPLE_HOME_KEY}`)).toEqual([
      'C:\\Python311\\python.exe',
      'C:\\Users\\Alice Smith\\team-codex\\bridge.py',
      'capture',
      SAMPLE_UUID,
      '--home-key',
      SAMPLE_HOME_KEY,
    ])
    expect(splitHookCommandTokens(`'/usr/bin/python3' 'unterminated`)).toEqual([])
    expect(splitHookCommandTokens(`python3 /work/team-codex/bridge.py capture ${SAMPLE_UUID} --home-key ${SAMPLE_HOME_KEY} && echo ok`)).toEqual([])
    expect(splitHookCommandTokens(`python3 /work/team-codex/bridge.py record; echo ok`)).toEqual([])
    expect(splitHookCommandTokens(`python3 /work/team-codex/bridge.py record | cat`)).toEqual([])
    // R2 F1: reject POSIX double-quoted command substitution and variable expansion
    expect(splitHookCommandTokens(`"$(choose)/python3" /state/team-codex/bridge.py record`)).toEqual([])
    expect(splitHookCommandTokens(`"/usr/bin/python3" "$HOME/team-codex/bridge.py" record`)).toEqual([])
    expect(splitHookCommandTokens(`"/usr/bin/python3" "\`pwd\`/team-codex/bridge.py" record`)).toEqual([])
  })

  it('strictly scopes managed path to legacyDir and rejects dynamic/external/nested commands (R1 F2, R2 F1/F2)', () => {
    const legacyDir = '/Users/alice/Application Support/Arkme/team-codex'

    // Valid v1 & v2 legacy commands inside legacyDir (POSIX & Windows)
    expect(isLegacyTeamCodexHookCommand(`'/usr/bin/python3' '${legacyDir}/bridge.py' record`, legacyDir)).toBe(true)
    expect(isLegacyTeamCodexHookCommand(`'/usr/bin/python3' '${legacyDir}/${SAMPLE_UUID}/bridge.py' record`, legacyDir)).toBe(true)
    expect(isLegacyTeamCodexHookCommand(`'/usr/bin/python3' '${legacyDir}/bridge.py' capture ${SAMPLE_UUID} --home-key ${SAMPLE_HOME_KEY}`, legacyDir)).toBe(true)
    expect(isLegacyTeamCodexHookCommand(
      `"C:\\Python311\\python.exe" "C:\\Users\\Alice Smith\\team-codex\\bridge.py" capture ${SAMPLE_UUID} --home-key ${SAMPLE_HOME_KEY}`,
      'C:\\Users\\Alice Smith\\team-codex',
    )).toBe(true)

    // R2 F2: external same-named repo script MUST be rejected when legacyDir is scoped
    expect(isLegacyTeamCodexHookCommand('python3 /work/team-codex/bridge.py record', legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`python3 /other/profile/team-codex/${SAMPLE_UUID}/bridge.py record`, legacyDir)).toBe(false)

    // R2 F1: double-quoted shell expansion in interpreter or script path MUST be rejected
    expect(isLegacyTeamCodexHookCommand(`"$(choose)/python3" '${legacyDir}/bridge.py' record`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`"/usr/bin/python3" "$HOME/team-codex/bridge.py" record`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`"/usr/bin/python3" "\`pwd\`/team-codex/bridge.py" record`, legacyDir)).toBe(false)

    // Protected new AI Warroom collector & user custom commands
    expect(isLegacyTeamCodexHookCommand('/Applications/Xcode.app/Contents/Developer/usr/bin/python3 /Users/alice/.arkme-agent-sync/collector.py hook codex', legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand('python3 /Users/alice/my-tools/bridge.py record', legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`'/usr/bin/python3' '${legacyDir}/bridge.py' enroll 123`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand('/usr/bin/env bash -c "echo hi"', legacyDir)).toBe(false)

    // Non-python interpreter, compound command, arbitrary nested path, malformed capture args
    expect(isLegacyTeamCodexHookCommand(`echo '${legacyDir}/bridge.py' record`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`python3 '${legacyDir}/bridge.py' capture debug && echo ok`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`python3 '${legacyDir}/bridge.py' capture ${SAMPLE_UUID} --home-key ${SAMPLE_HOME_KEY} && echo ok`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`python3 '${legacyDir}/custom/bridge.py' record`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`python3 '${legacyDir}/bridge.py' capture ${SAMPLE_UUID} --home-key deadbeef`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`python3 '${legacyDir}/bridge.py' capture not-a-uuid --home-key ${SAMPLE_HOME_KEY}`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`python3 '${legacyDir}/bridge.py' record extra`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`python3 '${legacyDir}/../team-codex/bridge.py' record`, legacyDir)).toBe(false)
  })

  it('does zero disk writes on fresh install with no legacy state and only new arkme-agent-sync hooks', () => {
    const root = makeTempDir('arkme clean with spaces ')
    const stateDir = join(root, 'state')
    const codexDir = join(root, '.codex')
    mkdirSync(codexDir, { recursive: true })
    const hooksPath = join(codexDir, 'hooks.json')
    const original = JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'python3 /Users/alice/.arkme-agent-sync/collector.py hook codex' }] }],
      },
    }, null, 2)
    writeFileSync(hooksPath, original, 'utf8')

    const report = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 1000 })
    expect(report).toEqual({
      status: 'not_needed',
      hooksRemoved: 0,
      scriptsRemoved: 0,
      hadLegacyState: false,
    })
    expect(existsSync(join(stateDir, 'legacy-team-codex-cleanup.json'))).toBe(false)
    expect(readFileSync(hooksPath, 'utf8')).toBe(original)
  })

  it('strips v1 & v2 legacy hooks with 0600 backup while preserving arkme-agent-sync, external team-codex scripts, and journal.sqlite', () => {
    const root = makeTempDir('arkme spaces ')
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const instanceDir = join(legacyDir, SAMPLE_UUID)
    mkdirSync(join(instanceDir, 'inbox'), { recursive: true })
    const codexDir = join(root, '.codex')
    mkdirSync(codexDir, { recursive: true })
    const homeKey = sha256Realpath(codexDir)

    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '#!/usr/bin/env python3\n', 'utf8')
    writeFileSync(join(legacyDir, 'active.json'), '{"ok":true}', 'utf8')
    writeFileSync(join(legacyDir, 'capture-lease.json'), '{"lease":1}', 'utf8')
    writeFileSync(join(instanceDir, 'control.json'), '{"status":"active"}', 'utf8')
    writeFileSync(join(instanceDir, 'claim.json'), JSON.stringify({ version: 2, homeKey, name: 'mac', at: 1000 }), 'utf8')
    writeFileSync(join(instanceDir, 'inbox', 'event-1.json'), '{}', 'utf8')

    // Historical SQLite files (MUST be preserved untouched on disk)
    writeFileSync(join(legacyDir, 'journal.sqlite'), 'sqlite-bytes', 'utf8')
    writeFileSync(join(legacyDir, 'journal.sqlite-wal'), 'wal-bytes', 'utf8')
    writeFileSync(join(legacyDir, 'journal.sqlite-shm'), 'shm-bytes', 'utf8')

    const v1Cmd = `'/usr/bin/python3' '${bridgePath}' record`
    const v2Cmd = `'/usr/bin/python3' '${bridgePath}' capture ${SAMPLE_UUID} --home-key ${homeKey}`
    const warroomCmd = '/usr/bin/python3 /Users/alice/.arkme-agent-sync/collector.py hook codex'
    const customCmd = 'echo custom-user-hook'
    const externalSameNameCmd = 'python3 /work/team-codex/bridge.py record'

    const hooksPath = join(codexDir, 'hooks.json')
    const originalHooksPayload = JSON.stringify({
      version: 1,
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: warroomCmd, timeout: 1 }] },
          { hooks: [{ type: 'command', command: v1Cmd, timeout: 1 }] },
          { hooks: [{ type: 'command', command: v2Cmd, timeout: 1 }, { type: 'command', command: customCmd }] },
          { hooks: [{ type: 'command', command: externalSameNameCmd }] },
        ],
        Stop: [
          { hooks: [{ type: 'command', command: v2Cmd, timeout: 1 }] },
        ],
      },
    }, null, 2)
    writeFileSync(hooksPath, originalHooksPayload, 'utf8')

    const report = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 2000 })
    expect(report.status).toBe('done')
    expect(report.hooksRemoved).toBe(3)
    expect(report.scriptsRemoved).toBeGreaterThanOrEqual(6)
    expect(report.hadLegacyState).toBe(true)
    expect(report.hooksBackupPath && existsSync(report.hooksBackupPath)).toBe(true)
    expect(readFileSync(report.hooksBackupPath!, 'utf8')).toBe(originalHooksPayload)
    if (process.platform !== 'win32') {
      expect(lstatSync(report.hooksBackupPath!).mode & 0o777).toBe(0o600)
    }

    const updatedHooks = JSON.parse(readFileSync(hooksPath, 'utf8')) as {
      version: number
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>
    }
    expect(updatedHooks.version).toBe(1)
    expect(updatedHooks.hooks.UserPromptSubmit).toEqual([
      { hooks: [{ type: 'command', command: warroomCmd, timeout: 1 }] },
      { hooks: [{ type: 'command', command: customCmd }] },
      { hooks: [{ type: 'command', command: externalSameNameCmd }] },
    ])
    expect(updatedHooks.hooks.Stop).toBeUndefined()

    expect(existsSync(bridgePath)).toBe(false)
    expect(existsSync(join(legacyDir, 'active.json'))).toBe(false)
    expect(existsSync(join(legacyDir, 'capture-lease.json'))).toBe(false)
    expect(existsSync(instanceDir)).toBe(false)
    expect(readFileSync(join(legacyDir, 'journal.sqlite'), 'utf8')).toBe('sqlite-bytes')
    expect(readFileSync(join(legacyDir, 'journal.sqlite-wal'), 'utf8')).toBe('wal-bytes')
    expect(readFileSync(join(legacyDir, 'journal.sqlite-shm'), 'utf8')).toBe('shm-bytes')

    // Second run is strictly idempotent
    const second = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 3000 })
    expect(second).toEqual({
      status: 'done',
      hooksRemoved: 0,
      scriptsRemoved: 0,
      hadLegacyState: true,
    })
  })

  it('completes migration for real versionless v1 claim.json when v1 hook is present and holds retry when uncovered (R2 F3)', () => {
    const root = makeTempDir()
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const instanceDir = join(legacyDir, SAMPLE_UUID)
    const defaultCodexDir = join(root, '.codex-default')
    const v1CodexDir = join(root, '.codex-v1')
    mkdirSync(instanceDir, { recursive: true })
    mkdirSync(defaultCodexDir, { recursive: true })
    mkdirSync(v1CodexDir, { recursive: true })

    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '#!/usr/bin/env python3\n', 'utf8')
    // Exact format written by original team-codex-bridge-script.ts connect(): no `version` or `homeKey`!
    writeFileSync(join(instanceDir, 'claim.json'), JSON.stringify({
      sessionId: 'sess_abcdef123456',
      title: 'legacy v1 task',
      at: 1700000000000,
    }), 'utf8')
    writeFileSync(join(instanceDir, 'control.json'), '{"status":"active"}', 'utf8')
    writeFileSync(join(v1CodexDir, 'hooks.json'), JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: `'/usr/bin/python3' '${bridgePath}' record`, timeout: 1 }] }],
      },
    }, null, 2))

    // Running against a different CODEX_HOME without the v1 hook keeps bridge.py & v1 claim intact
    const uncovered = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: defaultCodexDir, now: () => 3100 })
    expect(uncovered.status).toBe('retry')
    expect(uncovered.reason).toBe('uncovered-codex-home-binding')
    expect(existsSync(bridgePath)).toBe(true)
    expect(existsSync(join(instanceDir, 'claim.json'))).toBe(true)

    // Running against the CODEX_HOME that holds the v1 hook cleans both hooks.json and managed scripts
    const cleaned = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: v1CodexDir, now: () => 3200 })
    expect(cleaned.status).toBe('done')
    expect(cleaned.hooksRemoved).toBe(1)
    expect(existsSync(bridgePath)).toBe(false)
    expect(existsSync(instanceDir)).toBe(false)
    expect(JSON.parse(readFileSync(join(v1CodexDir, 'hooks.json'), 'utf8'))).toEqual({ hooks: {} })

    // Repeat run is idempotent done
    const repeated = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: v1CodexDir, now: () => 3300 })
    expect(repeated).toEqual({
      status: 'done',
      hooksRemoved: 0,
      scriptsRemoved: 0,
      hadLegacyState: true,
    })
  })

  it('preserves corrupted or oversized hooks.json and keeps managed scripts intact with retry status', () => {
    const root = makeTempDir()
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const codexDir = join(root, '.codex')
    mkdirSync(legacyDir, { recursive: true })
    mkdirSync(codexDir, { recursive: true })
    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '# legacy', 'utf8')
    const hooksPath = join(codexDir, 'hooks.json')
    writeFileSync(hooksPath, '{not valid json', 'utf8')

    const report = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 4000 })
    expect(report.status).toBe('retry')
    expect(report.reason).toBe('hooks-invalid-json-preserved')
    expect(readFileSync(hooksPath, 'utf8')).toBe('{not valid json')
    expect(existsSync(bridgePath)).toBe(true)

    writeFileSync(hooksPath, ' '.repeat(4 * 1024 * 1024 + 64), 'utf8')
    const oversized = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 4500 })
    expect(oversized.status).toBe('retry')
    expect(oversized.reason).toBe('hooks-too-large-preserved')
    expect(existsSync(bridgePath)).toBe(true)

    writeFileSync(hooksPath, JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: `python3 '${bridgePath}' record` }] }] },
    }))
    const retried = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 5000 })
    expect(retried.status).toBe('done')
    expect(retried.hooksRemoved).toBe(1)
    expect(existsSync(bridgePath)).toBe(false)
  })

  it('refuses symlinked hooks.json, symlinked/dangling codexDir (including trailing slash), and inaccessible codexDir (R1 F1, R2 F4)', () => {
    const root = makeTempDir()
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    mkdirSync(legacyDir, { recursive: true })
    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '# legacy', 'utf8')

    // 1. Valid symlinked hooks.json
    const codexDir1 = join(root, '.codex-1')
    mkdirSync(codexDir1, { recursive: true })
    const realTarget = join(root, 'real-hooks.json')
    writeFileSync(realTarget, JSON.stringify({ hooks: {} }), 'utf8')
    chmodSync(realTarget, 0o600)
    symlinkSync(realTarget, join(codexDir1, 'hooks.json'))
    const r1 = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir1, now: () => 6000 })
    expect(r1.status).toBe('retry')
    expect(r1.reason).toBe('hooks-symlink-preserved')
    expect(existsSync(bridgePath)).toBe(true)

    // 2. Dangling symlinked hooks.json
    const codexDir2 = join(root, '.codex-2')
    mkdirSync(codexDir2, { recursive: true })
    symlinkSync(join(root, 'does-not-exist-hooks.json'), join(codexDir2, 'hooks.json'))
    const r2 = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir2, now: () => 6100 })
    expect(r2.status).toBe('retry')
    expect(r2.reason).toBe('hooks-symlink-preserved')
    expect(existsSync(bridgePath)).toBe(true)

    // 3. Dangling symlinked codexDir (both bare and with trailing slash - R2 F4)
    const danglingCodexDir = join(root, '.codex-dangling')
    symlinkSync(join(root, 'nonexistent-codex-target'), danglingCodexDir)
    const r3 = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: `${danglingCodexDir}/`, now: () => 6200 })
    expect(r3.status).toBe('retry')
    expect(r3.reason).toBe('codex-dir-symlink-preserved')
    expect(existsSync(bridgePath)).toBe(true)

    // 4. Valid symlinked codexDir WITH trailing slash (R2 F4: must NOT follow symlink or modify target hooks.json!)
    const realCodexTarget = join(root, 'real-codex-dir')
    mkdirSync(realCodexTarget, { recursive: true })
    const targetHooksPath = join(realCodexTarget, 'hooks.json')
    const targetHooksInitial = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: `python3 '${bridgePath}' record` }] }] },
    }, null, 2)
    writeFileSync(targetHooksPath, targetHooksInitial, 'utf8')
    const linkedCodexDir = join(root, '.codex-linked')
    symlinkSync(realCodexTarget, linkedCodexDir)
    const r4 = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: `${linkedCodexDir}/`, now: () => 6300 })
    expect(r4.status).toBe('retry')
    expect(r4.reason).toBe('codex-dir-symlink-preserved')
    expect(readFileSync(targetHooksPath, 'utf8')).toBe(targetHooksInitial)
    expect(existsSync(bridgePath)).toBe(true)

    // 5. Permission error inspecting hooks.json inside chmod 000 codexDir (POSIX non-root)
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      const lockedCodexDir = join(root, '.codex-locked')
      mkdirSync(lockedCodexDir, { recursive: true })
      writeFileSync(join(lockedCodexDir, 'hooks.json'), JSON.stringify({ hooks: {} }), 'utf8')
      chmodSync(lockedCodexDir, 0o000)
      restrictedDirs.push(lockedCodexDir)
      const r5 = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: lockedCodexDir, now: () => 6400 })
      expect(r5.status).toBe('retry')
      expect(r5.reason).toBe('hooks-access-error')
      expect(existsSync(bridgePath)).toBe(true)
    }
  })

  it('preserves shared bridge.py and uncovered claim bindings across CODEX_HOME without touching inherited env (R1 F3, R2 F6)', () => {
    const root = makeTempDir()
    const fakeHome = join(root, 'home')
    const defaultCodexDir = join(fakeHome, '.codex')
    const customCodexDir = join(fakeHome, 'custom-codex')
    const sentinelEnvCodexDir = join(root, 'sentinel-env-codex')
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const customInstanceDir = join(legacyDir, SAMPLE_UUID)
    const defaultInstanceDir = join(legacyDir, SAMPLE_UUID_2)
    mkdirSync(defaultCodexDir, { recursive: true })
    mkdirSync(customCodexDir, { recursive: true })
    mkdirSync(sentinelEnvCodexDir, { recursive: true })
    mkdirSync(customInstanceDir, { recursive: true })
    mkdirSync(defaultInstanceDir, { recursive: true })

    const customHomeKey = sha256Realpath(customCodexDir)
    const defaultHomeKey = sha256Realpath(defaultCodexDir)
    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '#!/usr/bin/env python3\n', 'utf8')
    writeFileSync(join(customInstanceDir, 'claim.json'), JSON.stringify({ version: 2, homeKey: customHomeKey }), 'utf8')
    writeFileSync(join(customInstanceDir, 'control.json'), '{"status":"active"}', 'utf8')
    writeFileSync(join(defaultInstanceDir, 'claim.json'), JSON.stringify({ version: 2, homeKey: defaultHomeKey }), 'utf8')
    writeFileSync(join(defaultInstanceDir, 'control.json'), '{"status":"active"}', 'utf8')

    // Populate an isolated sentinel directory in process.env.CODEX_HOME to verify explicit codexHome ignores it
    const sentinelHooksPath = join(sentinelEnvCodexDir, 'hooks.json')
    const sentinelBytes = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: `python3 '${bridgePath}' record` }] }] },
    }, null, 2)
    writeFileSync(sentinelHooksPath, sentinelBytes, 'utf8')
    process.env.CODEX_HOME = sentinelEnvCodexDir

    const customHookCmd = `'/usr/bin/python3' '${bridgePath}' capture ${SAMPLE_UUID} --home-key ${customHomeKey}`
    writeFileSync(join(customCodexDir, 'hooks.json'), JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: customHookCmd }] }] },
    }, null, 2))

    // Explicit defaultCodexDir ignores process.env.CODEX_HOME and detects uncovered custom binding
    const first = runLegacyTeamCodexCleanup({
      stateDirectory: stateDir,
      homeDir: fakeHome,
      codexHome: defaultCodexDir,
      now: () => 7000,
    })
    expect(first.status).toBe('retry')
    expect(first.reason).toBe('uncovered-codex-home-binding')
    expect(existsSync(bridgePath)).toBe(true)
    expect(existsSync(join(customInstanceDir, 'claim.json'))).toBe(true)
    expect(existsSync(defaultInstanceDir)).toBe(false)
    // Sentinel env CODEX_HOME directory must remain completely untouched
    expect(readFileSync(sentinelHooksPath, 'utf8')).toBe(sentinelBytes)
    expect(readdirSync(sentinelEnvCodexDir)).toEqual(['hooks.json'])

    // Matching custom CODEX_HOME with tilde expansion (`~/custom-codex`) completes cleanup cleanly
    const second = runLegacyTeamCodexCleanup({
      stateDirectory: stateDir,
      homeDir: fakeHome,
      codexHome: '~/custom-codex',
      now: () => 7100,
    })
    expect(second.status).toBe('done')
    expect(second.hooksRemoved).toBe(1)
    expect(existsSync(bridgePath)).toBe(false)
    expect(existsSync(customInstanceDir)).toBe(false)
    expect(JSON.parse(readFileSync(join(customCodexDir, 'hooks.json'), 'utf8'))).toEqual({ hooks: {} })
    expect(readFileSync(sentinelHooksPath, 'utf8')).toBe(sentinelBytes)
  })

  it('aborts commit/deletion on concurrent hooks.json or binding changes (R1 F4, R2 F5)', () => {
    // 1. Concurrent hooks.json update right before renameSync
    const root = makeTempDir()
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const codexDir = join(root, '.codex')
    mkdirSync(legacyDir, { recursive: true })
    mkdirSync(codexDir, { recursive: true })
    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '# legacy', 'utf8')

    const hooksPath = join(codexDir, 'hooks.json')
    const legacyCmd = `'/usr/bin/python3' '${bridgePath}' record`
    const concurrentWarroomCmd = '/usr/bin/python3 /Users/alice/.arkme-agent-sync/collector.py hook codex'
    const concurrentCustomCmd = 'echo added-during-cleanup'

    writeFileSync(hooksPath, JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: legacyCmd }] }] },
    }, null, 2))

    const concurrentContent = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: legacyCmd }] },
          { hooks: [{ type: 'command', command: concurrentWarroomCmd }] },
          { hooks: [{ type: 'command', command: concurrentCustomCmd }] },
        ],
      },
    }, null, 2)

    const raced = runLegacyTeamCodexCleanup({
      stateDirectory: stateDir,
      codexHome: codexDir,
      now: () => 8000,
      onBeforeHooksCommit: () => {
        writeFileSync(hooksPath, concurrentContent, 'utf8')
      },
    })
    expect(raced.status).toBe('retry')
    expect(raced.reason).toBe('hooks-concurrent-modification')
    expect(readFileSync(hooksPath, 'utf8')).toBe(concurrentContent)
    expect(existsSync(bridgePath)).toBe(true)
    expect(readdirSync(codexDir).filter(name => name !== 'hooks.json')).toEqual([])

    // 2. Concurrent hooks.json creation before script deletion
    const root2 = makeTempDir()
    const stateDir2 = join(root2, 'state')
    const legacyDir2 = join(stateDir2, 'team-codex')
    const codexDir2 = join(root2, '.codex')
    mkdirSync(legacyDir2, { recursive: true })
    mkdirSync(codexDir2, { recursive: true })
    const bridgePath2 = join(legacyDir2, 'bridge.py')
    writeFileSync(bridgePath2, '# legacy', 'utf8')

    const raced2 = runLegacyTeamCodexCleanup({
      stateDirectory: stateDir2,
      codexHome: codexDir2,
      now: () => 8100,
      onBeforeScriptsRemove: () => {
        writeFileSync(join(codexDir2, 'hooks.json'), JSON.stringify({
          hooks: { Stop: [{ hooks: [{ type: 'command', command: `python3 '${bridgePath2}' record` }] }] },
        }), 'utf8')
      },
    })
    expect(raced2.status).toBe('retry')
    expect(raced2.reason).toBe('hooks-concurrent-modification')
    expect(existsSync(bridgePath2)).toBe(true)

    // 3. R2 F5: Concurrent new other-HOME instance created after auditInstanceBindings
    const root3 = makeTempDir()
    const stateDir3 = join(root3, 'state')
    const legacyDir3 = join(stateDir3, 'team-codex')
    const codexDir3 = join(root3, '.codex')
    const existingInst = join(legacyDir3, SAMPLE_UUID)
    mkdirSync(existingInst, { recursive: true })
    mkdirSync(codexDir3, { recursive: true })
    const homeKey3 = sha256Realpath(codexDir3)
    const bridgePath3 = join(legacyDir3, 'bridge.py')
    writeFileSync(bridgePath3, '# legacy', 'utf8')
    writeFileSync(join(existingInst, 'claim.json'), JSON.stringify({ version: 2, homeKey: homeKey3 }), 'utf8')

    const newOtherInst = join(legacyDir3, SAMPLE_UUID_3)
    const raced3 = runLegacyTeamCodexCleanup({
      stateDirectory: stateDir3,
      codexHome: codexDir3,
      now: () => 8200,
      onBeforeScriptsRemove: () => {
        mkdirSync(newOtherInst, { recursive: true })
        writeFileSync(join(newOtherInst, 'claim.json'), JSON.stringify({ version: 2, homeKey: OTHER_HOME_KEY }), 'utf8')
        writeFileSync(join(newOtherInst, 'control.json'), '{"status":"active"}', 'utf8')
      },
    })
    expect(raced3.status).toBe('retry')
    expect(raced3.reason).toBe('legacy-bindings-concurrent-modification')
    expect(existsSync(bridgePath3)).toBe(true)
    expect(existsSync(join(newOtherInst, 'claim.json'))).toBe(true)
    expect(existsSync(join(existingInst, 'claim.json'))).toBe(true)

    // 4. R2 F5: Concurrent claim.json mutation on an already-audited instance
    const root4 = makeTempDir()
    const stateDir4 = join(root4, 'state')
    const legacyDir4 = join(stateDir4, 'team-codex')
    const codexDir4 = join(root4, '.codex')
    const inst4 = join(legacyDir4, SAMPLE_UUID)
    mkdirSync(inst4, { recursive: true })
    mkdirSync(codexDir4, { recursive: true })
    const homeKey4 = sha256Realpath(codexDir4)
    const bridgePath4 = join(legacyDir4, 'bridge.py')
    writeFileSync(bridgePath4, '# legacy', 'utf8')
    writeFileSync(join(inst4, 'claim.json'), JSON.stringify({ version: 2, homeKey: homeKey4 }), 'utf8')

    const raced4 = runLegacyTeamCodexCleanup({
      stateDirectory: stateDir4,
      codexHome: codexDir4,
      now: () => 8300,
      onBeforeScriptsRemove: () => {
        writeFileSync(join(inst4, 'claim.json'), JSON.stringify({ version: 2, homeKey: OTHER_HOME_KEY }), 'utf8')
      },
    })
    expect(raced4.status).toBe('retry')
    expect(raced4.reason).toBe('legacy-bindings-concurrent-modification')
    expect(existsSync(bridgePath4)).toBe(true)
    expect(existsSync(join(inst4, 'claim.json'))).toBe(true)
  })

  it('preserves bridge.py when a retained custom/compound or non-target hook still references it (R1 F6)', () => {
    const root = makeTempDir()
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const codexDir = join(root, '.codex')
    mkdirSync(legacyDir, { recursive: true })
    mkdirSync(codexDir, { recursive: true })
    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '# legacy', 'utf8')

    const hooksPath = join(codexDir, 'hooks.json')
    const compoundCmd = `python3 '${bridgePath}' record && echo ok`
    const enrollCmd = `'/usr/bin/python3' '${bridgePath}' enroll 123`
    const removableLegacyCmd = `'/usr/bin/python3' '${bridgePath}' record`

    writeFileSync(hooksPath, JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: removableLegacyCmd }] },
          { hooks: [{ type: 'command', command: compoundCmd }] },
        ],
        Stop: [
          { hooks: [{ type: 'command', command: enrollCmd }] },
        ],
      },
    }, null, 2))

    const report = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 9000 })
    expect(report.status).toBe('retry')
    expect(report.reason).toBe('retained-hook-references-bridge')
    expect(report.hooksRemoved).toBe(1)
    const updated = JSON.parse(readFileSync(hooksPath, 'utf8')) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>
    }
    expect(updated.hooks.UserPromptSubmit).toEqual([{ hooks: [{ type: 'command', command: compoundCmd }] }])
    expect(updated.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: enrollCmd }] }])
    expect(existsSync(bridgePath)).toBe(true)
  })

  it('never executes startup cleanup under Vitest even when CODEX_HOME is inherited, unless explicitly opted in (R1 F5)', async () => {
    const root = makeTempDir()
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const codexDir = join(root, '.codex')
    const assetDirectory = join(root, 'assets')
    mkdirSync(legacyDir, { recursive: true })
    mkdirSync(codexDir, { recursive: true })
    mkdirSync(assetDirectory, { recursive: true })
    writeFileSync(join(assetDirectory, 'standalone-shell.js'), 'console.log("fixture");\n', 'utf8')
    writeFileSync(join(assetDirectory, 'standalone-shell.css'), 'body{}\n', 'utf8')

    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '# legacy', 'utf8')
    const hooksPath = join(codexDir, 'hooks.json')
    const initialHooks = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: `'/usr/bin/python3' '${bridgePath}' record` }] }] },
    }, null, 2)
    writeFileSync(hooksPath, initialHooks, 'utf8')

    // Simulate developer shell having CODEX_HOME set while running vitest
    process.env.CODEX_HOME = codexDir

    // 1. Standalone core startup MUST NOT touch inherited CODEX_HOME under Vitest
    activeCore = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: root,
      stateDirectory: stateDir,
      controlToken: 'test-token-f5',
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      assetDirectory,
    })
    await activeCore.close()
    activeCore = undefined
    expect(readFileSync(hooksPath, 'utf8')).toBe(initialHooks)
    expect(existsSync(bridgePath)).toBe(true)

    // 2. Plugin apply() entrypoint MUST NOT touch inherited CODEX_HOME under Vitest
    const sentinel = new Error('stop-after-startup-guard')
    const mockCtx = {
      webServer: { host: '127.0.0.1', port: 3000 },
      baseDir: root,
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      get: () => undefined,
      provide: () => { throw sentinel },
    }
    const pluginConfig = ConfigSchema({ environment: 'test', stateDirectory: stateDir })
    expect(() => apply(mockCtx as never, pluginConfig)).toThrow(sentinel)
    expect(readFileSync(hooksPath, 'utf8')).toBe(initialHooks)
    expect(existsSync(bridgePath)).toBe(true)

    // 3. Explicit test opt-in on standalone core executes cleanup deterministically
    activeCore = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: root,
      stateDirectory: stateDir,
      controlToken: 'test-token-f5-explicit',
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      assetDirectory,
      legacyTeamCodexCleanup: { enabled: true, codexHome: codexDir },
    })
    await activeCore.close()
    activeCore = undefined
    expect(JSON.parse(readFileSync(hooksPath, 'utf8'))).toEqual({ hooks: {} })
    expect(existsSync(bridgePath)).toBe(false)
  })
})
