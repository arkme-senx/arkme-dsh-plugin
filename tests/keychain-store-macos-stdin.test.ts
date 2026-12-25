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

function parseInteractiveCommand(line: string): { account: string; service: string; payload: string } {
  expect(line.endsWith('\n')).toBe(true)
  expect(line.slice(0, -1)).not.toMatch(/[\r\n\0]/)
  const tokens: string[] = []
  let i = 0
  const body = line.slice(0, -1)
  while (i < body.length) {
    while (i < body.length && body[i] === ' ') i += 1
    if (i >= body.length) break
    if (body[i] === '"') {
      i += 1
      let value = ''
      while (i < body.length && body[i] !== '"') {
        if (body[i] === '\\' && i + 1 < body.length) {
          i += 1
          value += body[i]
        } else {
          value += body[i]
        }
        i += 1
      }
      expect(body[i]).toBe('"')
      i += 1
      tokens.push(value)
    } else {
      let value = ''
      while (i < body.length && body[i] !== ' ') {
        value += body[i]
        i += 1
      }
      tokens.push(value)
    }
  }
  expect(tokens[0]).toBe('add-generic-password')
  expect(tokens).toContain('-U')
  return {
    account: tokens[tokens.indexOf('-a') + 1]!,
    service: tokens[tokens.indexOf('-s') + 1]!,
    payload: tokens[tokens.indexOf('-w') + 1]!,
  }
}

function attachInMemorySecurityKeychain(initial?: Map<string, string>) {
  const store = initial ?? new Map<string, string>()

  spawnMock.mockImplementation((cmd: string, args: string[]) => {
    expect(cmd).toBe('/usr/bin/security')
    expect(args).toEqual(['-i'])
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
      const parsed = parseInteractiveCommand(Buffer.concat(chunks).toString('utf8'))
      expect(parsed.account).toBe('session')
      store.set(`${parsed.service}:${parsed.account}`, parsed.payload)
      child.stdout.end()
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  })

  execFileMock.mockImplementation(async (file: string, args: string[]) => {
    expect(file).toBe('/usr/bin/security')
    const op = args[0]
    const account = args[args.indexOf('-a') + 1]!
    const service = args[args.indexOf('-s') + 1]!
    expect(account).toBe('session')
    const key = `${service}:${account}`
    if (op === 'find-generic-password') {
      const value = store.get(key)
      if (value === undefined) throw Object.assign(new Error('missing'), { code: 44, stderr: 'could not be found' })
      return { stdout: `${value}\n` }
    }
    if (op === 'delete-generic-password') {
      if (!store.delete(key)) throw Object.assign(new Error('missing'), { code: 44, stderr: 'could not be found' })
      return { stdout: '' }
    }
    throw new Error(`unexpected execFile call: ${args.join(' ')}`)
  })
  return store
}

describe('ArkmeKeychainStore macOS security -i single-slot stdin persistence', () => {
  it('writes via /usr/bin/security -i stdin using the shared session slot without argv secrets and preserves rollback/re-upgrade continuity', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const service = 'cc.jotmo.arkme.test'
    const sessionA = {
      userId: 1001,
      accessToken: `eyJhbGciOi.${'a'.repeat(1200)}.sig`,
      refreshToken: `ref."quoted"\\slash\n中文.${'b'.repeat(400)}`,
    }
    const sessionB = { userId: 2002, accessToken: 'legacy-b-at', refreshToken: 'legacy-b-rt' }
    const keychain = attachInMemorySecurityKeychain()

    // 1. Candidate writes Account A over `/usr/bin/security -i` stdin (zero secrets in argv).
    const candidateA = new ArkmeKeychainStore(service)
    await candidateA.write(sessionA)

    expect(spawnMock).toHaveBeenCalledOnce()
    const [cmd, args] = spawnMock.mock.calls[0]! as [string, string[]]
    expect(cmd).toBe('/usr/bin/security')
    expect(args).toEqual(['-i'])
    expect(args.join(' ')).not.toContain(sessionA.accessToken)
    expect(args.join(' ')).not.toContain(sessionA.refreshToken)
    // Stored payload is pure printable ASCII JSON in the single shared `session` slot.
    const storedRaw = keychain.get(`${service}:session`)!
    expect(storedRaw).toMatch(/^[\x20-\x7e]+$/)
    expect(JSON.parse(storedRaw)).toEqual(sessionA)
    await expect(new ArkmeKeychainStore(service).read()).resolves.toEqual(sessionA)

    // 2. Rollback to baseline `462e1f03`: baseline switches account to B on the same `session` slot.
    keychain.set(`${service}:session`, JSON.stringify(sessionB))
    // Re-upgrade to candidate: immediately reads B and NEVER resurrects A.
    await expect(new ArkmeKeychainStore(service).read()).resolves.toEqual(sessionB)

    // 3. Rollback to baseline `462e1f03`: baseline logs out by deleting the same `session` slot.
    keychain.delete(`${service}:session`)
    // Re-upgrade to candidate: stays logged out and NEVER resurrects A or B.
    await expect(new ArkmeKeychainStore(service).read()).resolves.toBeUndefined()
  })

  it('rejects oversized payloads (>4000B interactive line) and control-character service names without invoking /usr/bin/security -w', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    attachInMemorySecurityKeychain()

    const oversized = new ArkmeKeychainStore('cc.jotmo.arkme.oversized')
    await expect(oversized.write({
      userId: 1,
      accessToken: 'x'.repeat(2500),
      refreshToken: 'y'.repeat(2500),
    })).rejects.toThrow('无法保存 Arkme 登录凭据，请重试登录')
    expect(spawnMock).not.toHaveBeenCalled()
    expect(execFileMock).not.toHaveBeenCalled()

    const badService = new ArkmeKeychainStore('cc.jotmo.arkme\nadd-generic-password')
    await expect(badService.write({
      userId: 1,
      accessToken: 'at',
      refreshToken: 'rt',
    })).rejects.toThrow('无法保存 Arkme 登录凭据，请重试登录')
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('sanitizes interactive write failures (non-zero exit or stderr) without leaking credentials or raw cause', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    spawnMock.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), {
        pid: 4321,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: new PassThrough(),
        kill: vi.fn(),
      })
      child.stdin.on('finish', () => {
        child.stderr.write('security: failed with secret-token-value\n')
        child.stderr.end()
        child.stdout.end()
        child.emit('close', 36)
      })
      return child
    })
    const store = new ArkmeKeychainStore('cc.jotmo.arkme.fail')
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

  it('preserves cached login on failed delete so logout retry actually invokes Keychain delete again', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const service = 'cc.jotmo.arkme.logout-retry'
    const session = { userId: 606, accessToken: 'logout-at', refreshToken: 'logout-rt' }
    const keychain = attachInMemorySecurityKeychain(new Map([[`${service}:session`, JSON.stringify(session)]]))

    let deleteAttempts = 0
    const baseExecFile = execFileMock.getMockImplementation()!
    execFileMock.mockImplementation(async (file: string, args: string[]) => {
      if (args[0] === 'delete-generic-password') {
        deleteAttempts += 1
        if (deleteAttempts === 1) throw Object.assign(new Error('keychain locked'), { code: 36, stderr: 'locked' })
      }
      return await baseExecFile(file, args)
    })

    const store = new ArkmeKeychainStore(service)
    await expect(store.read()).resolves.toEqual(session)
    await expect(store.delete()).rejects.toThrow('无法删除 Arkme 登录凭据')
    expect(keychain.has(`${service}:session`)).toBe(true)
    await expect(store.read()).resolves.toEqual(session)

    await expect(store.delete()).resolves.toBeUndefined()
    expect(keychain.has(`${service}:session`)).toBe(false)
    await expect(store.read()).resolves.toBeUndefined()
    await expect(new ArkmeKeychainStore(service).read()).resolves.toBeUndefined()
  })
})
