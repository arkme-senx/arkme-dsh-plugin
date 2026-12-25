import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { ArkmeKeychainStore } from '../src/keychain-store.js'
import { ArkmeAccountSessionOwner } from '../src/account-session-owner.js'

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

const session = { userId: 42, accessToken: 'test-access-secret', refreshToken: 'test-refresh-secret' }

function parseInteractiveWrite(line: string): { account: string; service: string; payload: string } {
  const tokens: string[] = []
  let i = 0
  const trimmed = line.trim()
  while (i < trimmed.length) {
    while (i < trimmed.length && /\s/.test(trimmed[i]!)) i += 1
    if (i >= trimmed.length) break
    if (trimmed[i] === '"') {
      i += 1
      let token = ''
      while (i < trimmed.length && trimmed[i] !== '"') {
        if (trimmed[i] === '\\' && i + 1 < trimmed.length) {
          i += 1
          token += trimmed[i]
        } else {
          token += trimmed[i]
        }
        i += 1
      }
      i += 1
      tokens.push(token)
    } else {
      let token = ''
      while (i < trimmed.length && !/\s/.test(trimmed[i]!)) {
        token += trimmed[i]
        i += 1
      }
      tokens.push(token)
    }
  }
  expect(tokens[0]).toBe('add-generic-password')
  return {
    account: tokens[tokens.indexOf('-a') + 1]!,
    service: tokens[tokens.indexOf('-s') + 1]!,
    payload: tokens[tokens.indexOf('-w') + 1]!,
  }
}

function fakeSpawnChild(onStdinFinish: (stdinText: string, child: EventEmitter & { stdout: PassThrough; stderr: PassThrough }) => void) {
  const child = Object.assign(new EventEmitter(), {
    pid: 12345,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn(),
  })
  const chunks: Buffer[] = []
  child.stdin.on('data', chunk => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)) })
  child.stdin.on('finish', () => { onStdinFinish(Buffer.concat(chunks).toString('utf8'), child) })
  return child
}

it('commits a relaunching account scope only after Keychain interactive stdin write completes without leaking secrets in argv', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  let disk: string | undefined
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })

  execFileMock.mockImplementation(async (_file: string, args: string[]) => {
    expect(args).toContain('session')
    if (args[0] === 'find-generic-password') {
      if (disk === undefined) throw Object.assign(new Error('missing'), { code: 44, stderr: 'could not be found' })
      return { stdout: disk }
    }
    throw new Error(`unexpected execFile call: ${args.join(' ')}`)
  })
  spawnMock.mockImplementation((cmd: string, args: string[]) => {
    expect(cmd).toBe('/usr/bin/security')
    expect(args).toEqual(['-i'])
    expect(args.join(' ')).not.toContain(session.accessToken)
    expect(args.join(' ')).not.toContain(session.refreshToken)
    return fakeSpawnChild((stdinText, child) => {
      const parsed = parseInteractiveWrite(stdinText)
      expect(parsed.account).toBe('session')
      expect(parsed.service).toBe('test')
      void pending.then(() => {
        disk = parsed.payload
        child.stdout.end()
        child.stderr.end()
        child.emit('close', 0)
      })
    })
  })

  const commit = vi.fn(async () => ({ status: 'relaunch' as const }))
  const owner = new ArkmeAccountSessionOwner(new ArkmeKeychainStore('test'), {
    attest: async () => ({ status: 'ready' }), prepare: async () => ({ transitionRef: 't' }),
    commit, abort: async () => ({ status: 'ready' }),
  })
  const writing = owner.write(session)
  await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledOnce())
  expect(commit).not.toHaveBeenCalled()
  finish()
  await writing
  expect(commit).toHaveBeenCalledOnce()
  await expect(new ArkmeKeychainStore('test').read()).resolves.toEqual(session)
})

it('keeps the previous session and aborts account switching when persistence fails without exposing credentials', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  const stored = JSON.stringify(session)
  execFileMock.mockImplementation(async (_file: string, args: string[]) => {
    if (args[0] === 'find-generic-password') return { stdout: stored }
    throw new Error(`unexpected execFile call: ${args.join(' ')}`)
  })
  spawnMock.mockImplementation((cmd: string, args: string[]) => {
    expect(cmd).toBe('/usr/bin/security')
    expect(args).toEqual(['-i'])
    return fakeSpawnChild((_stdinText, child) => {
      child.stderr.write('command contained secret-access-token')
      child.stderr.end()
      child.stdout.end()
      child.emit('close', 1)
    })
  })

  const store = new ArkmeKeychainStore('test')
  const commit = vi.fn()
  const abort = vi.fn(async () => ({ status: 'ready' as const }))
  const owner = new ArkmeAccountSessionOwner(store, {
    attest: async () => ({ status: 'ready' }), prepare: async () => ({ transitionRef: 't' }), commit, abort,
  })
  const error = await owner.write({ ...session, userId: 43 }).catch(error => error)
  expect(error.message).toBe('无法保存 Arkme 登录凭据，请重试登录')
  expect(error.cause).toBeUndefined()
  expect(commit).not.toHaveBeenCalled()
  expect(abort).toHaveBeenCalledOnce()
  await expect(store.read()).resolves.toEqual(session)
})
