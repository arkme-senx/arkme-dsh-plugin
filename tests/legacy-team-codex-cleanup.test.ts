import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
const SAMPLE_HOME_KEY = 'a'.repeat(64)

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
  it('parses POSIX shlex and Windows double-quoted commands and rejects compound shell operators', () => {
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
  })

  it('strictly whitelists only v1/v2 installer hook commands and rejects custom/compound/nested commands (F2)', () => {
    const legacyDir = '/Users/alice/Application Support/Arkme/team-codex'

    // Valid v1 & v2 legacy commands (POSIX & Windows)
    expect(isLegacyTeamCodexHookCommand(`'/usr/bin/python3' '${legacyDir}/bridge.py' record`, legacyDir)).toBe(true)
    expect(isLegacyTeamCodexHookCommand(`'/usr/bin/python3' '${legacyDir}/bridge.py' capture ${SAMPLE_UUID} --home-key ${SAMPLE_HOME_KEY}`, legacyDir)).toBe(true)
    expect(isLegacyTeamCodexHookCommand(`"C:\\Python311\\python.exe" "C:\\Users\\Alice Smith\\team-codex\\bridge.py" capture ${SAMPLE_UUID} --home-key ${SAMPLE_HOME_KEY}`, legacyDir)).toBe(true)
    expect(isLegacyTeamCodexHookCommand(`python3 /other/profile/team-codex/${SAMPLE_UUID}/bridge.py record`)).toBe(true)

    // Protected new AI Warroom collector & user custom commands
    expect(isLegacyTeamCodexHookCommand('/Applications/Xcode.app/Contents/Developer/usr/bin/python3 /Users/alice/.arkme-agent-sync/collector.py hook codex', legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand('python3 /Users/alice/my-tools/bridge.py record', legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`'/usr/bin/python3' '${legacyDir}/bridge.py' enroll 123`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand('/usr/bin/env bash -c "echo hi"', legacyDir)).toBe(false)

    // F2 counterexamples: non-python interpreter, compound command, arbitrary nested path, malformed capture args
    expect(isLegacyTeamCodexHookCommand('echo /work/team-codex/bridge.py record', legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand('python3 /work/team-codex/bridge.py capture debug && echo ok', legacyDir)).toBe(false)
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

  it('strips v1 & v2 legacy hooks with 0600 exact backup while preserving arkme-agent-sync, custom hooks, and journal.sqlite', () => {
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
    const unrelatedBridgeCmd = 'python3 /Users/alice/my-tools/bridge.py record'

    const hooksPath = join(codexDir, 'hooks.json')
    const originalHooksPayload = JSON.stringify({
      version: 1,
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: warroomCmd, timeout: 1 }] },
          { hooks: [{ type: 'command', command: v1Cmd, timeout: 1 }] },
          { hooks: [{ type: 'command', command: v2Cmd, timeout: 1 }, { type: 'command', command: customCmd }] },
          { hooks: [{ type: 'command', command: unrelatedBridgeCmd }] },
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
    // Verify backup bytes match original exactly and permissions are owner-only (0600 on POSIX)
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
      { hooks: [{ type: 'command', command: unrelatedBridgeCmd }] },
    ])
    expect(updatedHooks.hooks.Stop).toBeUndefined()

    // Managed scripts removed, SQLite preserved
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

    // Oversized (> 4 MiB) hooks.json also preserved with retry
    writeFileSync(hooksPath, ' '.repeat(4 * 1024 * 1024 + 64), 'utf8')
    const oversized = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 4500 })
    expect(oversized.status).toBe('retry')
    expect(oversized.reason).toBe('hooks-too-large-preserved')
    expect(existsSync(bridgePath)).toBe(true)

    // Once user fixes hooks.json, retry succeeds cleanly
    writeFileSync(hooksPath, JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: `python3 '${bridgePath}' record` }] }] },
    }))
    const retried = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 5000 })
    expect(retried.status).toBe('done')
    expect(retried.hooksRemoved).toBe(1)
    expect(existsSync(bridgePath)).toBe(false)
  })

  it('refuses symlinked hooks.json, symlinked/dangling codexDir, and inaccessible codexDir without deleting scripts (F1)', () => {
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

    // 3. Dangling symlinked codexDir itself
    const danglingCodexDir = join(root, '.codex-dangling')
    symlinkSync(join(root, 'nonexistent-codex-target'), danglingCodexDir)
    const r3 = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: danglingCodexDir, now: () => 6200 })
    expect(r3.status).toBe('retry')
    expect(r3.reason).toBe('codex-dir-symlink-preserved')
    expect(existsSync(bridgePath)).toBe(true)

    // 4. Valid symlinked codexDir pointing to another directory
    const realCodexTarget = join(root, 'real-codex-dir')
    mkdirSync(realCodexTarget, { recursive: true })
    const linkedCodexDir = join(root, '.codex-linked')
    symlinkSync(realCodexTarget, linkedCodexDir)
    const r4 = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: linkedCodexDir, now: () => 6300 })
    expect(r4.status).toBe('retry')
    expect(r4.reason).toBe('codex-dir-symlink-preserved')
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

  it('preserves shared bridge.py and uncovered claim bindings when desktop launches with a different CODEX_HOME (F3)', () => {
    const root = makeTempDir()
    const fakeHome = join(root, 'home')
    const defaultCodexDir = join(fakeHome, '.codex')
    const customCodexDir = join(fakeHome, 'custom-codex')
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const customInstanceDir = join(legacyDir, SAMPLE_UUID)
    const defaultInstanceDir = join(legacyDir, SAMPLE_UUID_2)
    mkdirSync(defaultCodexDir, { recursive: true })
    mkdirSync(customCodexDir, { recursive: true })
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

    const customHookCmd = `'/usr/bin/python3' '${bridgePath}' capture ${SAMPLE_UUID} --home-key ${customHomeKey}`
    writeFileSync(join(customCodexDir, 'hooks.json'), JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: customHookCmd }] }] },
    }, null, 2))

    // Launch under default ~/.codex (which has no hooks.json, so customCodexDir is NOT covered)
    const first = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, homeDir: fakeHome, codexHome: '', now: () => 7000 })
    expect(first.status).toBe('retry')
    expect(first.reason).toBe('uncovered-codex-home-binding')
    // Shared bridge.py and custom instance binding MUST remain intact
    expect(existsSync(bridgePath)).toBe(true)
    expect(existsSync(join(customInstanceDir, 'claim.json'))).toBe(true)
    // Covered default instance CAN be cleaned
    expect(existsSync(defaultInstanceDir)).toBe(false)

    // Launch under matching custom CODEX_HOME with tilde expansion (`~/custom-codex`)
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
  })

  it('aborts commit without clobbering concurrent hooks.json updates before rename or script removal (F4)', () => {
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

    // Simulate external writer updating hooks.json AFTER temp file was written, right before renameSync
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
    // No leaked .tmp or unused backup files left behind
    const leftoverFiles = readdirSync(codexDir).filter(name => name !== 'hooks.json')
    expect(leftoverFiles).toEqual([])

    // Also test concurrent hooks.json creation when hooks.json was initially absent before script deletion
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
  })

  it('preserves bridge.py when a retained custom/compound or non-target hook still references it (F6)', () => {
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
    // Strictly matched legacy hook WAS removed, custom/compound & enroll hooks preserved
    expect(report.hooksRemoved).toBe(1)
    const updated = JSON.parse(readFileSync(hooksPath, 'utf8')) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>
    }
    expect(updated.hooks.UserPromptSubmit).toEqual([{ hooks: [{ type: 'command', command: compoundCmd }] }])
    expect(updated.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: enrollCmd }] }])
    // bridge.py MUST remain on disk because retained hooks still invoke it
    expect(existsSync(bridgePath)).toBe(true)
  })

  it('never executes startup cleanup under Vitest even when CODEX_HOME is inherited, unless explicitly opted in (F5)', async () => {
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
