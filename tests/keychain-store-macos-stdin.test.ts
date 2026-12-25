import { EventEmitter } from 'node:events'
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
  vi.unstubAllGlobals()
  execFileMock.mockReset()
  spawnMock.mockReset()
})

function mockSpawn(exitCode: number, stderrText = '') {
  let receivedStdin = ''
  const child = Object.assign(new EventEmitter(), {
    pid: 4321,
    stdout: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }),
    stderr: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }),
    stdin: Object.assign(new EventEmitter(), {
      end: vi.fn((chunk: string) => {
        receivedStdin = chunk
        if (stderrText) child.stderr.emit('data', stderrText)
        child.emit('close', exitCode)
      }),
    }),
    kill: vi.fn(),
  })
  spawnMock.mockReturnValueOnce(child)
  return () => receivedStdin
}

describe('ArkmeKeychainStore macOS JXA stdin write', () => {
  it('writes long session JSON over osascript stdin without ever placing secrets in argv or calling security -w', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' })
    const longSession = {
      userId: 9001,
      accessToken: `eyJhbGciOi.${'a'.repeat(2200)}.sig`,
      refreshToken: `ref.${'b'.repeat(500)}`,
    }
    const readStdin = mockSpawn(0)
    const store = new ArkmeKeychainStore('cc.jotmo.arkme.test')

    await store.write(longSession)

    expect(execFileMock).not.toHaveBeenCalled()
    expect(spawnMock).toHaveBeenCalledOnce()
    const [cmd, args] = spawnMock.mock.calls[0]! as [string, string[]]
    expect(cmd).toBe('/usr/bin/osascript')
    expect(args.join(' ')).not.toContain(longSession.accessToken)
    expect(args.join(' ')).not.toContain(longSession.refreshToken)
    expect(args.join(' ')).not.toContain('"accessToken"')
    expect(args.slice(-2)).toEqual(['session', 'cc.jotmo.arkme.test'])
    expect(readStdin()).toBe(JSON.stringify(longSession))
    await expect(store.read()).resolves.toEqual(longSession)
  })

  it('sanitizes write failures without leaking credentials or raw cause', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' })
    mockSpawn(1, 'fatal secret-token-value')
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
