import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apply, Config as ConfigSchema } from '../src/index.js'
import {
  isLegacyTeamCodexHookCommand,
  runLegacyTeamCodexCleanup,
  shouldRunLegacyTeamCodexCleanupOnStartup,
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

    // 5. R3 F2: Rebinding of a second audited claimless UUID instance mid-deletion loop
    const root5 = makeTempDir()
    const stateDir5 = join(root5, 'state')
    const legacyDir5 = join(stateDir5, 'team-codex')
    const codexDir5 = join(root5, '.codex')
    const inst5a = join(legacyDir5, SAMPLE_UUID)
    const inst5b = join(legacyDir5, SAMPLE_UUID_2)
    mkdirSync(join(inst5a, 'inbox'), { recursive: true })
    mkdirSync(join(inst5b, 'inbox'), { recursive: true })
    mkdirSync(codexDir5, { recursive: true })
    const bridgePath5 = join(legacyDir5, 'bridge.py')
    writeFileSync(bridgePath5, '# legacy', 'utf8')
    writeFileSync(join(inst5a, 'control.json'), '{"status":"pending"}', 'utf8')
    writeFileSync(join(inst5b, 'control.json'), '{"status":"pending"}', 'utf8')
    writeFileSync(join(inst5b, 'inbox', 'ev-1.json'), '{"k":1}', 'utf8')

    let reboundInjected = false
    const raced5 = runLegacyTeamCodexCleanup({
      stateDirectory: stateDir5,
      codexHome: codexDir5,
      now: () => 8400,
      onBeforeInstanceRemove: instanceId => {
        if (!reboundInjected && instanceId === SAMPLE_UUID_2) {
          reboundInjected = true
          writeFileSync(join(inst5b, 'claim.json'), JSON.stringify({ version: 2, homeKey: OTHER_HOME_KEY }), 'utf8')
        }
      },
    })
    expect(raced5.status).toBe('retry')
    expect(raced5.reason).toBe('legacy-bindings-concurrent-modification')
    // Second instance's new claim, inbox, and shared bridge.py MUST be preserved
    expect(existsSync(bridgePath5)).toBe(true)
    expect(existsSync(join(inst5b, 'claim.json'))).toBe(true)
    expect(existsSync(join(inst5b, 'inbox', 'ev-1.json'))).toBe(true)
  })

  it('preserves bridge.py when a retained custom/compound or non-target hook still references it, including apostrophe paths (R1 F6, R3 F1)', () => {
    const root = makeTempDir("arkme-o'neil-")
    const stateDir = join(root, "o'neil state")
    const legacyDir = join(stateDir, 'team-codex')
    const codexDir = join(root, '.codex')
    mkdirSync(legacyDir, { recursive: true })
    mkdirSync(codexDir, { recursive: true })
    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '# legacy', 'utf8')

    // POSIX shlex.quote style escaping for paths containing apostrophes (`'"'"'`)
    const shlexBridge = `'${bridgePath.replace(/'/g, `'"'"'`)}'`
    const hooksPath = join(codexDir, 'hooks.json')
    const compoundCmd = `python3 ${shlexBridge} record && echo ok`
    const enrollCmd = `'/usr/bin/python3' ${shlexBridge} enroll 123`
    const removableLegacyCmd = `'/usr/bin/python3' ${shlexBridge} record`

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

  it('persists claim-bound instance v1 retry approval across retries and revokes approvals after done (R3 F3, R3 F4)', () => {
    // Part A (R3 F3): Instance-level v1 hook removed -> blocked by retained compound hook -> unblocked on retry -> completes done
    const rootA = makeTempDir()
    const stateDirA = join(rootA, 'state')
    const legacyDirA = join(stateDirA, 'team-codex')
    const instDirA = join(legacyDirA, SAMPLE_UUID)
    const codexDirA = join(rootA, '.codex')
    mkdirSync(instDirA, { recursive: true })
    mkdirSync(codexDirA, { recursive: true })

    const instBridgeA = join(instDirA, 'bridge.py')
    writeFileSync(instBridgeA, '#!/usr/bin/env python3\n', 'utf8')
    writeFileSync(join(instDirA, 'claim.json'), JSON.stringify({
      sessionId: 'sess_instance_v1_001',
      title: 'instance v1 task',
      at: 1700000001000,
    }), 'utf8')
    const hooksPathA = join(codexDirA, 'hooks.json')
    writeFileSync(hooksPathA, JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: `'/usr/bin/python3' '${instBridgeA}' record` }] },
          { hooks: [{ type: 'command', command: `python3 '${instBridgeA}' record && echo custom` }] },
        ],
      },
    }, null, 2))

    const run1 = runLegacyTeamCodexCleanup({ stateDirectory: stateDirA, codexHome: codexDirA, now: () => 9100 })
    expect(run1.status).toBe('retry')
    expect(run1.reason).toBe('retained-hook-references-bridge')
    expect(run1.hooksRemoved).toBe(1)
    expect(existsSync(instBridgeA)).toBe(true)
    expect(existsSync(join(instDirA, 'claim.json'))).toBe(true)

    // User removes the custom compound hook; hooks.json now has NO v1 hook left, yet retry completes via claim-bound approval
    writeFileSync(hooksPathA, JSON.stringify({ hooks: {} }, null, 2))
    const run2 = runLegacyTeamCodexCleanup({ stateDirectory: stateDirA, codexHome: codexDirA, now: () => 9200 })
    expect(run2.status).toBe('done')
    expect(existsSync(instBridgeA)).toBe(false)
    expect(existsSync(instDirA)).toBe(false)

    // Part B (R3 F4): After HOME A finishes done, an old client creates a new v1 claim in HOME B;
    // HOME A restarting MUST NOT reuse historical approval to delete HOME B's new v1 claim or shared bridge.py!
    const rootB = makeTempDir()
    const stateDirB = join(rootB, 'state')
    const legacyDirB = join(stateDirB, 'team-codex')
    const instA = join(legacyDirB, SAMPLE_UUID)
    const codexHomeA = join(rootB, '.codex-a')
    const codexHomeB = join(rootB, '.codex-b')
    mkdirSync(instA, { recursive: true })
    mkdirSync(codexHomeA, { recursive: true })
    mkdirSync(codexHomeB, { recursive: true })

    const sharedBridgeB = join(legacyDirB, 'bridge.py')
    writeFileSync(sharedBridgeB, '#!/usr/bin/env python3\n', 'utf8')
    writeFileSync(join(instA, 'claim.json'), JSON.stringify({
      sessionId: 'sess_home_a_0001',
      title: 'home A v1',
      at: 1700000002000,
    }), 'utf8')
    writeFileSync(join(codexHomeA, 'hooks.json'), JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: `'/usr/bin/python3' '${sharedBridgeB}' record` }] }] },
    }, null, 2))

    const homeADone = runLegacyTeamCodexCleanup({ stateDirectory: stateDirB, codexHome: codexHomeA, now: () => 9300 })
    expect(homeADone.status).toBe('done')
    expect(existsSync(sharedBridgeB)).toBe(false)

    // Later, an older client in HOME B recreates shared bridge.py + a new v1 instance + hook in HOME B
    const instB = join(legacyDirB, SAMPLE_UUID_2)
    mkdirSync(join(instB, 'inbox'), { recursive: true })
    writeFileSync(sharedBridgeB, '#!/usr/bin/env python3\n', 'utf8')
    writeFileSync(join(instB, 'claim.json'), JSON.stringify({
      sessionId: 'sess_home_b_0002',
      title: 'home B v1',
      at: 1700000003000,
    }), 'utf8')
    writeFileSync(join(instB, 'inbox', 'ev-b.json'), '{}', 'utf8')
    writeFileSync(join(codexHomeB, 'hooks.json'), JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: `'/usr/bin/python3' '${sharedBridgeB}' record` }] }] },
    }, null, 2))

    // HOME A restarts: MUST NOT delete HOME B's v1 claim, inbox, or shared bridge.py!
    const homeARevisit = runLegacyTeamCodexCleanup({ stateDirectory: stateDirB, codexHome: codexHomeA, now: () => 9400 })
    expect(homeARevisit.status).toBe('retry')
    expect(homeARevisit.reason).toBe('uncovered-codex-home-binding')
    expect(existsSync(sharedBridgeB)).toBe(true)
    expect(existsSync(join(instB, 'claim.json'))).toBe(true)
    expect(existsSync(join(instB, 'inbox', 'ev-b.json'))).toBe(true)

    // Finally, HOME B runs cleanup and completes cleanly
    const homeBDone = runLegacyTeamCodexCleanup({ stateDirectory: stateDirB, codexHome: codexHomeB, now: () => 9500 })
    expect(homeBDone.status).toBe('done')
    expect(homeBDone.hooksRemoved).toBe(1)
    expect(existsSync(sharedBridgeB)).toBe(false)
    expect(existsSync(instB)).toBe(false)
  })

  it('preserves bridge.py for shell assignment and --script= retained hooks, keeps v1 approval across transient EACCES, and rejects post-capture v1 races (R4 F1/F2/F3)', () => {
    // 1. R4 F1: Shell variable assignment and --script= option referencing managed bridge.py
    for (const makeCmd of [
      (bp: string) => `BRIDGE=${bp}; python3 "$BRIDGE" enroll 123`,
      (bp: string) => `wrapper --script=${bp}`,
    ]) {
      const root = makeTempDir()
      const stateDir = join(root, 'state')
      const legacyDir = join(stateDir, 'team-codex')
      const codexDir = join(root, '.codex')
      mkdirSync(legacyDir, { recursive: true })
      mkdirSync(codexDir, { recursive: true })
      const bridgePath = join(legacyDir, 'bridge.py')
      writeFileSync(bridgePath, '# legacy', 'utf8')
      writeFileSync(join(codexDir, 'hooks.json'), JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: makeCmd(bridgePath) }] }] },
      }, null, 2))
      const report = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 9600 })
      expect(report.status).toBe('retry')
      expect(report.reason).toBe('retained-hook-references-bridge')
      expect(existsSync(bridgePath)).toBe(true)
    }

    // 2. R4 F2: Transient claim.json read failure (chmod 000) during retry MUST NOT revoke valid v1 approval
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      const root = makeTempDir()
      const stateDir = join(root, 'state')
      const legacyDir = join(stateDir, 'team-codex')
      const instDir = join(legacyDir, SAMPLE_UUID)
      const codexDir = join(root, '.codex')
      mkdirSync(instDir, { recursive: true })
      mkdirSync(codexDir, { recursive: true })
      const bridgePath = join(legacyDir, 'bridge.py')
      const claimPath = join(instDir, 'claim.json')
      writeFileSync(bridgePath, '#!/usr/bin/env python3\n', 'utf8')
      writeFileSync(claimPath, JSON.stringify({ sessionId: 'sess_transient_eacces_1', title: 'v1', at: 1700000004000 }), 'utf8')
      const hooksPath = join(codexDir, 'hooks.json')
      writeFileSync(hooksPath, JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: `'/usr/bin/python3' '${bridgePath}' record` }] },
            { hooks: [{ type: 'command', command: `python3 '${bridgePath}' enroll 123` }] },
          ],
        },
      }, null, 2))

      // Run 1: strips v1 hook, records claim-bound v1 approval, enters retry due to retained enroll hook
      const r1 = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 9610 })
      expect(r1.status).toBe('retry')
      expect(r1.hooksRemoved).toBe(1)

      // Run 2: user clears enroll hook, but claim.json hits transient permission error (chmod 000)
      writeFileSync(hooksPath, JSON.stringify({ hooks: {} }, null, 2))
      chmodSync(claimPath, 0o000)
      restrictedDirs.push(claimPath)
      const r2 = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 9620 })
      expect(r2.status).toBe('retry')
      expect(existsSync(bridgePath)).toBe(true)

      // Run 3: permissions restored; preserved v1 approval completes cleanup cleanly
      chmodSync(claimPath, 0o600)
      const r3 = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 9630 })
      expect(r3.status).toBe('done')
      expect(existsSync(bridgePath)).toBe(false)
      expect(existsSync(instDir)).toBe(false)
    }

    // 3. R4 F3: New or replaced v1 claim written AFTER approval capture on first run MUST NOT be deleted
    const root3 = makeTempDir()
    const stateDir3 = join(root3, 'state')
    const legacyDir3 = join(stateDir3, 'team-codex')
    const inst3a = join(legacyDir3, SAMPLE_UUID)
    const inst3b = join(legacyDir3, SAMPLE_UUID_2)
    const codexDir3 = join(root3, '.codex')
    mkdirSync(join(inst3a, 'inbox'), { recursive: true })
    mkdirSync(codexDir3, { recursive: true })
    const bridgePath3 = join(legacyDir3, 'bridge.py')
    writeFileSync(bridgePath3, '#!/usr/bin/env python3\n', 'utf8')
    writeFileSync(join(inst3a, 'claim.json'), JSON.stringify({ sessionId: 'sess_orig_v1_0001', title: 'orig', at: 1700000005000 }), 'utf8')
    writeFileSync(join(codexDir3, 'hooks.json'), JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: `'/usr/bin/python3' '${bridgePath3}' record` }] }] },
    }, null, 2))

    const racedV1 = runLegacyTeamCodexCleanup({
      stateDirectory: stateDir3,
      codexHome: codexDir3,
      now: () => 9640,
      onAfterV1ApprovalCapture: () => {
        // Mutate existing claim AND create a brand-new v1 instance from another HOME
        writeFileSync(join(inst3a, 'claim.json'), JSON.stringify({ sessionId: 'sess_replaced_v1_99', title: 'new', at: 1700000006000 }), 'utf8')
        mkdirSync(join(inst3b, 'inbox'), { recursive: true })
        writeFileSync(join(inst3b, 'claim.json'), JSON.stringify({ sessionId: 'sess_other_home_v1', title: 'other', at: 1700000006000 }), 'utf8')
        writeFileSync(join(inst3b, 'inbox', 'ev.json'), '{}', 'utf8')
      },
    })
    expect(racedV1.status).toBe('retry')
    expect(racedV1.reason).toBe('uncovered-codex-home-binding')
    expect(existsSync(bridgePath3)).toBe(true)
    expect(existsSync(join(inst3a, 'claim.json'))).toBe(true)
    expect(existsSync(join(inst3b, 'claim.json'))).toBe(true)
    expect(existsSync(join(inst3b, 'inbox', 'ev.json'))).toBe(true)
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

    // 2. Startup guard helper MUST disable cleanup under Vitest even when CODEX_HOME is inherited (all platforms)
    expect(shouldRunLegacyTeamCodexCleanupOnStartup({ VITEST: 'true', CODEX_HOME: codexDir })).toBe(false)
    expect(shouldRunLegacyTeamCodexCleanupOnStartup({ CODEX_HOME: codexDir })).toBe(true)
    expect(shouldRunLegacyTeamCodexCleanupOnStartup({ VITEST: 'true', CODEX_HOME: codexDir }, true)).toBe(true)
    expect(shouldRunLegacyTeamCodexCleanupOnStartup({}, false)).toBe(false)

    // On macOS/Windows (where OS keychain session store is available), also verify plugin apply() directly
    if (process.platform === 'darwin' || process.platform === 'win32') {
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
    }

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
