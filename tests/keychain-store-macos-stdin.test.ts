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

function mockJxaChild(onRun: (script: string, payload: string) => { exitCode: number; stdout?: string; stderr?: string }) {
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
      const outcome = onRun(args[3] ?? '', Buffer.concat(chunks).toString('utf8'))
      if (outcome.stdout) child.stdout.write(outcome.stdout)
      if (outcome.stderr) child.stderr.write(outcome.stderr)
      child.stdout.end()
      child.stderr.end()
      child.emit('close', outcome.exitCode)
    })
    return child
  })
}

describe('ArkmeKeychainStore macOS JXA unified read/write/delete', () => {
  it('writes, cold-reads, and deletes long session JSON within the osascript JXA ACL domain without argv secrets', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const longSession = {
      userId: 9001,
      accessToken: `eyJhbGciOi.${'a'.repeat(2200)}.sig`,
      refreshToken: `ref.${'b'.repeat(500)}`,
    }
    let jxaPayload: string | undefined
    const dispatchJxa = (script: string, payload: string) => {
      if (script.includes('SecItemUpdate')) {
        jxaPayload = payload
        return { exitCode: 0 }
      }
      if (script.includes('SecItemCopyMatching')) {
        return {
          exitCode: 0,
          stdout: jxaPayload === undefined
            ? JSON.stringify({ found: false })
            : JSON.stringify({ found: true, payload: Buffer.from(jxaPayload, 'utf8').toString('base64') }),
        }
      }
      if (script.includes('SecItemDelete')) {
        jxaPayload = undefined
        return { exitCode: 0 }
      }
      throw new Error(`unexpected JXA script: ${script.slice(0, 40)}`)
    }
    mockJxaChild(dispatchJxa)
    mockJxaChild(dispatchJxa)
    mockJxaChild(dispatchJxa)
    execFileMock.mockImplementation(async (_file: string, args: string[]) => {
      if (args[0] === 'delete-generic-password') {
        throw Object.assign(new Error('missing'), { code: 44, stderr: 'The specified item could not be found in the keychain.' })
      }
      throw new Error(`unexpected execFile call: ${args.join(' ')}`)
    })

    const writer = new ArkmeKeychainStore('cc.jotmo.arkme.test')
    await writer.write(longSession)

    expect(spawnMock).toHaveBeenCalledOnce()
    const [cmd, args] = spawnMock.mock.calls[0]! as [string, string[]]
    expect(cmd).toBe('/usr/bin/osascript')
    expect(args.join(' ')).not.toContain(longSession.accessToken)
    expect(args.join(' ')).not.toContain(longSession.refreshToken)
    expect(args.join(' ')).not.toContain('"accessToken"')
    expect(args.slice(-2)).toEqual(['session', 'cc.jotmo.arkme.test'])
    expect(jxaPayload).toBe(JSON.stringify(longSession))
    expect(execFileMock).not.toHaveBeenCalled()

    // Cold read from a brand-new instance uses JXA without touching /usr/bin/security.
    const coldReader = new ArkmeKeychainStore('cc.jotmo.arkme.test')
    await expect(coldReader.read()).resolves.toEqual(longSession)
    expect(execFileMock).not.toHaveBeenCalled()

    // Delete cleans JXA item and tolerates missing legacy /usr/bin/security entry.
    await coldReader.delete()
    expect(jxaPayload).toBeUndefined()
    expect(execFileMock).toHaveBeenCalledOnce()
    expect(execFileMock.mock.calls[0]![1]).toEqual(['delete-generic-password', '-a', 'session', '-s', 'cc.jotmo.arkme.test'])
  })

  it('falls back once to legacy /usr/bin/security on read when JXA entry is absent and deletes both stores', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const legacySession = { userId: 77, accessToken: 'legacy-at', refreshToken: 'legacy-rt' }
    let legacyDeleted = false
    let jxaDeleted = false
    mockJxaChild(script => {
      expect(script).toContain('SecItemCopyMatching')
      return { exitCode: 0, stdout: JSON.stringify({ found: false }) }
    })
    mockJxaChild(script => {
      expect(script).toContain('SecItemDelete')
      jxaDeleted = true
      return { exitCode: 0 }
    })
    execFileMock.mockImplementation(async (_file: string, args: string[]) => {
      if (args[0] === 'find-generic-password') return { stdout: JSON.stringify(legacySession) }
      if (args[0] === 'delete-generic-password') {
        legacyDeleted = true
        return { stdout: '' }
      }
      throw new Error(`unexpected execFile call: ${args.join(' ')}`)
    })

    const store = new ArkmeKeychainStore('cc.jotmo.arkme.legacy')
    await expect(store.read()).resolves.toEqual(legacySession)
    await store.delete()
    expect(jxaDeleted).toBe(true)
    expect(legacyDeleted).toBe(true)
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
})
