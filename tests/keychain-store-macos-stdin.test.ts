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

function mockSpawn(onPayload: (payload: string) => { exitCode: number; stderr?: string }) {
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
    const payload = Buffer.concat(chunks).toString('utf8')
    const outcome = onPayload(payload)
    if (outcome.stderr) child.stderr.write(outcome.stderr)
    child.stderr.end()
    child.stdout.end()
    child.emit('close', outcome.exitCode)
  })
  spawnMock.mockReturnValueOnce(child)
}

describe('ArkmeKeychainStore macOS JXA stdin write', () => {
  it('writes long session JSON over osascript stdin without argv secrets and cold-reads it from a fresh instance', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const longSession = {
      userId: 9001,
      accessToken: `eyJhbGciOi.${'a'.repeat(2200)}.sig`,
      refreshToken: `ref.${'b'.repeat(500)}`,
    }
    let persistedPayload = ''
    mockSpawn(payload => {
      persistedPayload = payload
      return { exitCode: 0 }
    })
    execFileMock.mockImplementation(async (_file: string, args: string[]) => {
      if (args[0] === 'find-generic-password') {
        return { stdout: persistedPayload }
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
    expect(persistedPayload).toBe(JSON.stringify(longSession))
    expect(execFileMock).not.toHaveBeenCalled()

    // Cold read from a brand-new instance proves persistence rather than memory cache hit.
    const coldReader = new ArkmeKeychainStore('cc.jotmo.arkme.test')
    await expect(coldReader.read()).resolves.toEqual(longSession)
    expect(execFileMock).toHaveBeenCalledOnce()
  })

  it('sanitizes write failures without leaking credentials or raw cause', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    mockSpawn(() => ({ exitCode: 1, stderr: 'fatal secret-token-value' }))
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
})
