import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { rmSync } from 'node:fs'
import {
  isLegacyTeamCodexHookCommand,
  runLegacyTeamCodexCleanup,
  splitHookCommandTokens,
} from '../src/legacy-team-codex-cleanup.js'

const tempDirs: string[] = []

function makeTempDir(prefix = 'arkme-legacy-codex-cleanup-'): string {
  const dir = join(tmpdir(), `${prefix}${Date.now()}-${Math.random().toString(16).slice(2)}`)
  mkdirSync(dir, { recursive: true })
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('legacy team-codex cleanup migration', () => {
  it('parses POSIX shlex and Windows double-quoted commands with spaces and apostrophes', () => {
    expect(splitHookCommandTokens(`'/usr/bin/python3' '/Users/o'"'"'neil/My App/team-codex/bridge.py' record`)).toEqual([
      '/usr/bin/python3',
      "/Users/o'neil/My App/team-codex/bridge.py",
      'record',
    ])
    expect(splitHookCommandTokens(`"C:\\Python311\\python.exe" "C:\\Users\\Alice Smith\\team-codex\\bridge.py" capture 11111111-1111-4111-8111-111111111111 --home-key abc`)).toEqual([
      'C:\\Python311\\python.exe',
      'C:\\Users\\Alice Smith\\team-codex\\bridge.py',
      'capture',
      '11111111-1111-4111-8111-111111111111',
      '--home-key',
      'abc',
    ])
    expect(splitHookCommandTokens(`'/usr/bin/python3' 'unterminated`)).toEqual([])
  })

  it('matches only legacy team-codex hooks and strictly protects arkme-agent-sync & custom hooks', () => {
    const legacyDir = '/Users/alice/Application Support/Arkme/team-codex'
    expect(isLegacyTeamCodexHookCommand(`'/usr/bin/python3' '${legacyDir}/bridge.py' record`, legacyDir)).toBe(true)
    expect(isLegacyTeamCodexHookCommand(`'/usr/bin/python3' '${legacyDir}/bridge.py' capture 11111111-1111-4111-8111-111111111111 --home-key deadbeef`, legacyDir)).toBe(true)
    expect(isLegacyTeamCodexHookCommand(`python3 /other/profile/team-codex/11111111-1111-4111-8111-111111111111/bridge.py record`)).toBe(true)

    // Protected new AI Warroom collector & user custom hooks
    expect(isLegacyTeamCodexHookCommand('/Applications/Xcode.app/Contents/Developer/usr/bin/python3 /Users/alice/.arkme-agent-sync/collector.py hook codex', legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand('python3 /Users/alice/my-tools/bridge.py record', legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand(`'/usr/bin/python3' '${legacyDir}/bridge.py' enroll 123`, legacyDir)).toBe(false)
    expect(isLegacyTeamCodexHookCommand('/usr/bin/env bash -c "echo hi"', legacyDir)).toBe(false)
  })

  it('does zero disk writes on fresh install with no legacy state and only new arkme-agent-sync hooks', () => {
    const root = makeTempDir('arkme clean with spaces ')
    const stateDir = join(root, 'state')
    const codexDir = join(root, '.codex')
    mkdirSync(codexDir, { recursive: true })
    const hooksPath = join(codexDir, 'hooks.json')
    const original = JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'python3 /Users/me/.arkme-agent-sync/collector.py hook codex' }] }],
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

  it('strips v1 & v2 legacy hooks while preserving arkme-agent-sync, custom hooks, and journal.sqlite', () => {
    const root = makeTempDir('arkme spaces ')
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const instanceId = '11111111-1111-4111-8111-111111111111'
    const instanceDir = join(legacyDir, instanceId)
    mkdirSync(join(instanceDir, 'inbox'), { recursive: true })
    const codexDir = join(root, '.codex')
    mkdirSync(codexDir, { recursive: true })

    // Managed scripts & lock files (should be removed AFTER hooks.json update)
    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '#!/usr/bin/env python3\n', 'utf8')
    writeFileSync(join(legacyDir, 'active.json'), '{"ok":true}', 'utf8')
    writeFileSync(join(legacyDir, 'capture-lease.json'), '{"lease":1}', 'utf8')
    writeFileSync(join(instanceDir, 'control.json'), '{"status":"active"}', 'utf8')
    writeFileSync(join(instanceDir, 'claim.json'), '{"version":2}', 'utf8')
    writeFileSync(join(instanceDir, 'inbox', 'event-1.json'), '{}', 'utf8')

    // Historical SQLite files (MUST be preserved untouched on disk)
    writeFileSync(join(legacyDir, 'journal.sqlite'), 'sqlite-bytes', 'utf8')
    writeFileSync(join(legacyDir, 'journal.sqlite-wal'), 'wal-bytes', 'utf8')
    writeFileSync(join(legacyDir, 'journal.sqlite-shm'), 'shm-bytes', 'utf8')

    const v1Cmd = `'/usr/bin/python3' '${bridgePath}' record`
    const v2Cmd = `'/usr/bin/python3' '${bridgePath}' capture ${instanceId} --home-key 0123456789abcdef`
    const warroomCmd = '/usr/bin/python3 /Users/test/.arkme-agent-sync/collector.py hook codex'
    const customCmd = 'echo custom-user-hook'

    const hooksPath = join(codexDir, 'hooks.json')
    writeFileSync(hooksPath, JSON.stringify({
      version: 1,
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: warroomCmd, timeout: 1 }] },
          { hooks: [{ type: 'command', command: v1Cmd, timeout: 1 }] },
          { hooks: [{ type: 'command', command: v2Cmd, timeout: 1 }, { type: 'command', command: customCmd }] },
        ],
        Stop: [
          { hooks: [{ type: 'command', command: v2Cmd, timeout: 1 }] },
        ],
      },
    }, null, 2))

    const report = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 2000 })
    expect(report.status).toBe('done')
    expect(report.hooksRemoved).toBe(3)
    expect(report.scriptsRemoved).toBeGreaterThanOrEqual(6)
    expect(report.hadLegacyState).toBe(true)
    expect(report.hooksBackupPath && existsSync(report.hooksBackupPath)).toBe(true)

    const updatedHooks = JSON.parse(readFileSync(hooksPath, 'utf8')) as {
      version: number
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>
    }
    expect(updatedHooks.version).toBe(1)
    expect(updatedHooks.hooks.UserPromptSubmit).toEqual([
      { hooks: [{ type: 'command', command: warroomCmd, timeout: 1 }] },
      { hooks: [{ type: 'command', command: customCmd }] },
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

  it('preserves corrupted hooks.json and keeps managed scripts intact with retry status', () => {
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
    // Must NOT delete bridge.py until hooks.json is safely cleaned!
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

  it('refuses to follow symlinked hooks.json and marks retry without deleting scripts', () => {
    const root = makeTempDir()
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const codexDir = join(root, '.codex')
    mkdirSync(legacyDir, { recursive: true })
    mkdirSync(codexDir, { recursive: true })
    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '# legacy', 'utf8')
    const realTarget = join(root, 'real-hooks.json')
    writeFileSync(realTarget, JSON.stringify({ hooks: {} }), 'utf8')
    chmodSync(realTarget, 0o600)
    symlinkSync(realTarget, join(codexDir, 'hooks.json'))

    const report = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 6000 })
    expect(report.status).toBe('retry')
    expect(report.reason).toBe('hooks-symlink-preserved')
    expect(existsSync(bridgePath)).toBe(true)
  })

  it('catches dangling symlinked hooks.json without deleting managed scripts', () => {
    const root = makeTempDir()
    const stateDir = join(root, 'state')
    const legacyDir = join(stateDir, 'team-codex')
    const codexDir = join(root, '.codex')
    mkdirSync(legacyDir, { recursive: true })
    mkdirSync(codexDir, { recursive: true })
    const bridgePath = join(legacyDir, 'bridge.py')
    writeFileSync(bridgePath, '# legacy', 'utf8')
    symlinkSync(join(root, 'does-not-exist-hooks.json'), join(codexDir, 'hooks.json'))

    const report = runLegacyTeamCodexCleanup({ stateDirectory: stateDir, codexHome: codexDir, now: () => 7000 })
    expect(report.status).toBe('retry')
    expect(report.reason).toBe('hooks-symlink-preserved')
    expect(existsSync(bridgePath)).toBe(true)
  })
})
