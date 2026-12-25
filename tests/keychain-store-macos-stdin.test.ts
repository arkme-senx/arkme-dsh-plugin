import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeKeychainStore } from '../src/keychain-store.js'

const { execFileMock, spawnMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  spawnMock: vi.fn(),
}))

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: Object.assign(() => undefined, { [Symbol.for('nodejs.util.promisify.custom')]: execFileMock }),
  spawn: spawnMock,
}))

afterEach(() => {
  vi.restoreAllMocks()
  execFileMock.mockReset()
  spawnMock.mockReset()
})

function mockJxaChild(onRun: (script: string, args: string[], payload: string) => { exitCode: number; stdout?: string; stderr?: string }) {
  spawnMock.mockImplementationOnce((_cmd: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      pid: 4321,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      kill: vi.fn(),
    })
    const chunks: Buffer[] = []
    child.stdin.on('data', chunk => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)) })
    child.stdin.on('finish', () => {
      const outcome = onRun(args[3] ?? '', args, Buffer.concat(chunks).toString('utf8'))
      if (outcome.stdout) child.stdout.write(outcome.stdout)
      if (outcome.stderr) child.stderr.write(outcome.stderr)
      child.stdout.end()
      child.stderr.end()
      child.emit('close', outcome.exitCode)
    })
    return child
  })
}

function attachInMemoryMacOSKeychain(initialLegacy?: string) {
  const jxaStore = new Map<string, string>()
  const legacyStore = new Map<string, string>()
  if (initialLegacy !== undefined) legacyStore.set('session', initialLegacy)

  const handleJxa = (script: string, args: string[], payload: string) => {
    const account = args.at(-2) ?? ''
    // Ensure osascript never probes the legacy 'session' ACL coordinate.
    expect(account).toBe('session-v2')
    if (script.includes('SecItemUpdate')) {
      jxaStore.set(account, payload)
      return { exitCode: 0 }
    }
    if (script.includes('SecItemCopyMatching')) {
      const value = jxaStore.get(account)
      return {
        exitCode: 0,
        stdout: value === undefined
          ? JSON.stringify({ found: false })
          : JSON.stringify({ found: true, payload: Buffer.from(value, 'utf8').toString('base64') }),
      }
    }
    if (script.includes('SecItemDelete')) {
      jxaStore.delete(account)
      return { exitCode: 0 }
    }
    throw new Error(`unexpected JXA script: ${script.slice(0, 40)}`)
  }
  spawnMock.mockImplementation((_cmd: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      pid: 4321,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      kill: vi.fn(),
    })
    const chunks: Buffer[] = []
    child.stdin.on('data', chunk => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)) })
    child.stdin.on('finish', () => {
      const outcome = handleJxa(args[3] ?? '', args, Buffer.concat(chunks).toString('utf8'))
      if (outcome.stdout) child.stdout.write(outcome.stdout)
      if (outcome.stderr) child.stderr.write(outcome.stderr)
      child.stdout.end()
      child.stderr.end()
      child.emit('close', outcome.exitCode)
    })
    return child
  })
  execFileMock.mockImplementation(async (_file: string, args: string[]) => {
    const op = args[0]
    const accountIdx = args.indexOf('-a')
    const account = accountIdx >= 0 ? args[accountIdx + 1]! : ''
    expect(account).toBe('session')
    if (op === 'find-generic-password') {
      const value = legacyStore.get(account)
      if (value === undefined) throw Object.assign(new Error('missing'), { code: 44, stderr: 'could not be found' })
      return { stdout: value }
    }
    if (op === 'delete-generic-password') {
      if (!legacyStore.delete(account)) throw Object.assign(new Error('missing'), { code: 44, stderr: 'could not be found' })
      return { stdout: '' }
    }
    throw new Error(`unexpected execFile call: ${args.join(' ')}`)
  })
  return { jxaStore, legacyStore }
}

describe('ArkmeKeychainStore macOS JXA session-v2 migration and ACL isolation', () => {
  it('writes, cold-reads, and deletes long session JSON solely via session-v2 without argv secrets', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const longSession = {
      userId: 9001,
      accessToken: `eyJhbGciOi.${'a'.repeat(2200)}.sig`,
      refreshToken: `ref.${'b'.repeat(500)}`,
    }
    const { jxaStore, legacyStore } = attachInMemoryMacOSKeychain()

    const writer = new ArkmeKeychainStore('cc.jotmo.arkme.test')
    await writer.write(longSession)

    expect(spawnMock).toHaveBeenCalledOnce()
    const [cmd, args] = spawnMock.mock.calls[0]! as [string, string[]]
    expect(cmd).toBe('/usr/bin/osascript')
    expect(args.join(' ')).not.toContain(longSession.accessToken)
    expect(args.join(' ')).not.toContain(longSession.refreshToken)
    expect(args.join(' ')).not.toContain('"accessToken"')
    expect(args.slice(-2)).toEqual(['session-v2', 'cc.jotmo.arkme.test'])
    expect(jxaStore.get('session-v2')).toBe(JSON.stringify(longSession))
    expect(legacyStore.size).toBe(0)

    // Cold read from a brand-new instance hits session-v2 without touching /usr/bin/security at all.
    execFileMock.mockClear()
    const coldReader = new ArkmeKeychainStore('cc.jotmo.arkme.test')
    await expect(coldReader.read()).resolves.toEqual(longSession)
    expect(execFileMock).not.toHaveBeenCalled()

    // Delete clears both session-v2 and any stale legacy session item; follow-up cold read stays logged out.
    legacyStore.set('session', JSON.stringify(longSession))
    await coldReader.delete()
    expect(jxaStore.size).toBe(0)
    expect(legacyStore.size).toBe(0)
    await expect(new ArkmeKeychainStore('cc.jotmo.arkme.test').read()).resolves.toBeUndefined()
  })

  it('migrates legacy /usr/bin/security session entries into session-v2 without probing legacy ACL via JXA', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const legacySession = { userId: 77, accessToken: 'legacy-at', refreshToken: 'legacy-rt' }
    const { jxaStore, legacyStore } = attachInMemoryMacOSKeychain(JSON.stringify(legacySession))

    const firstReader = new ArkmeKeychainStore('cc.jotmo.arkme.legacy')
    await expect(firstReader.read()).resolves.toEqual(legacySession)
    expect(JSON.parse(jxaStore.get('session-v2')!)).toEqual(legacySession)
    expect(legacyStore.has('session')).toBe(false)

    // Next cold start reads directly from session-v2 with zero /usr/bin/security calls.
    execFileMock.mockClear()
    const secondReader = new ArkmeKeychainStore('cc.jotmo.arkme.legacy')
    await expect(secondReader.read()).resolves.toEqual(legacySession)
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('keeps the legacy entry and still returns credentials if migration write to session-v2 fails', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const legacySession = { userId: 88, accessToken: 'legacy-at-2', refreshToken: 'legacy-rt-2' }
    mockJxaChild(() => ({ exitCode: 0, stdout: JSON.stringify({ found: false }) }))
    mockJxaChild(() => ({ exitCode: 1, stderr: 'Keychain write failed with status -25308' }))
    execFileMock.mockImplementation(async (_file: string, args: string[]) => {
      if (args[0] === 'find-generic-password') return { stdout: JSON.stringify(legacySession) }
      throw new Error(`unexpected delete of legacy item on failed migration: ${args.join(' ')}`)
    })

    const store = new ArkmeKeychainStore('cc.jotmo.arkme.migrate-fail')
    await expect(store.read()).resolves.toEqual(legacySession)
  })

  it('sanitizes write failures without leaking credentials or raw cause', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    mockJxaChild(() => ({ exitCode: 1, stderr: 'fatal secret-token-value' }))
    const store = new ArkmeKeychainStore('cc.jotmo.arkme.test')

    const err = await store.write({
      userId: 1,
      accessToken: 'secret-token-value',
      refreshToken: 'secret-refresh-value',
    }).catch(error => error)

    expect(err).toBeInstanceOf(Error)
    expect(err.message).toBe('无法保存 Arkme 登录凭据，请重试登录')
    expect(err.message).not.toContain('secret-token-value')
    expect(err.cause).toBeUndefined()
  })

  it('does not fall back to legacy /usr/bin/security when JXA read fails with an unexpected Keychain error', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    mockJxaChild(() => ({ exitCode: 1, stderr: 'Keychain read failed with status -25308' }))
    const store = new ArkmeKeychainStore('cc.jotmo.arkme.locked')

    await expect(store.read()).rejects.toThrow('无法读取 Arkme 登录凭据')
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('serializes concurrent cold reads during legacy migration without caching logged-out state (R4-002)', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const legacySession = { userId: 505, accessToken: 'mig-at', refreshToken: 'mig-rt' }
    attachInMemoryMacOSKeychain(JSON.stringify(legacySession))

    const store = new ArkmeKeychainStore('cc.jotmo.arkme.concurrent')
    const siblingStore = new ArkmeKeychainStore('cc.jotmo.arkme.concurrent')
    const [first, second, sibling] = await Promise.all([store.read(), store.read(), siblingStore.read()])

    expect(first).toEqual(legacySession)
    expect(second).toEqual(legacySession)
    expect(sibling).toEqual(legacySession)
    // Subsequent cached read stays logged in.
    await expect(store.read()).resolves.toEqual(legacySession)
  })

  it('deletes legacy item before session-v2 and preserves retryability when legacy cleanup fails (R4-003)', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const legacySession = { userId: 606, accessToken: 'logout-at', refreshToken: 'logout-rt' }
    const { jxaStore, legacyStore } = attachInMemoryMacOSKeychain(JSON.stringify(legacySession))

    let legacyDeleteAttempts = 0
    const baseExecFile = execFileMock.getMockImplementation()!
    execFileMock.mockImplementation(async (file: string, args: string[]) => {
      if (args[0] === 'delete-generic-password') {
        legacyDeleteAttempts += 1
        if (legacyDeleteAttempts <= 2) {
          throw Object.assign(new Error('keychain busy'), { code: 1, stderr: 'keychain busy' })
        }
      }
      return await baseExecFile(file, args)
    })

    const store = new ArkmeKeychainStore('cc.jotmo.arkme.logout-retry')
    // Attempt 1: migration writes session-v2, legacy delete fails -> cold start still succeeds.
    await expect(store.read()).resolves.toEqual(legacySession)
    expect(jxaStore.has('session-v2')).toBe(true)
    expect(legacyStore.has('session')).toBe(true)

    // Attempt 2: first logout fails removing legacy -> must NOT delete session-v2 or empty cache.
    await expect(store.delete()).rejects.toThrow('无法删除 Arkme 登录凭据')
    expect(jxaStore.has('session-v2')).toBe(true)
    expect(legacyStore.has('session')).toBe(true)
    await expect(store.read()).resolves.toEqual(legacySession)

    // Attempt 3: retry logout succeeds removing legacy first, then session-v2, then empties cache.
    await expect(store.delete()).resolves.toBeUndefined()
    expect(jxaStore.size).toBe(0)
    expect(legacyStore.size).toBe(0)
    await expect(store.read()).resolves.toBeUndefined()
    await expect(new ArkmeKeychainStore('cc.jotmo.arkme.logout-retry').read()).resolves.toBeUndefined()
  })
})
