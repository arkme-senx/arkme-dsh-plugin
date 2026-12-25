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

function fakeSpawnChild(onStdinFinish: (payload: string, child: EventEmitter & { stdout: PassThrough; stderr: PassThrough }) => void) {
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

it('commits a relaunching account scope only after Keychain JXA stdin write completes without leaking secrets in argv', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  let disk: string | undefined
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })

  execFileMock.mockImplementation(async (_file: string, args: string[]) => {
    if (args[0] === 'find-generic-password') {
      throw Object.assign(new Error('missing'), { code: 44, stderr: 'could not be found' })
    }
    throw new Error(`unexpected legacy execFile call: ${args.join(' ')}`)
  })
  spawnMock.mockImplementation((cmd: string, args: string[]) => {
    expect(cmd).toBe('/usr/bin/osascript')
    const script = args[3] ?? ''
    expect(args.slice(-2)).toEqual(['session-v2', 'test'])
    expect(args.join(' ')).not.toContain(session.accessToken)
    expect(args.join(' ')).not.toContain(session.refreshToken)
    return fakeSpawnChild((payload, child) => {
      if (script.includes('SecItemCopyMatching')) {
        child.stdout.write(disk === undefined
          ? JSON.stringify({ found: false })
          : JSON.stringify({ found: true, payload: Buffer.from(disk, 'utf8').toString('base64') }))
        child.stdout.end()
        child.stderr.end()
        child.emit('close', 0)
        return
      }
      void pending.then(() => {
        disk = payload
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
  await vi.waitFor(() => expect(spawnMock.mock.calls.some(call => String(call[1]?.[3] ?? '').includes('SecItemUpdate'))).toBe(true))
  expect(commit).not.toHaveBeenCalled()
  finish()
  await writing
  expect(commit).toHaveBeenCalledOnce()
  const legacyCallsBeforeColdRead = execFileMock.mock.calls.length
  await expect(new ArkmeKeychainStore('test').read()).resolves.toEqual(session)
  // Cold read of the JXA-written session must stay inside the JXA ACL domain.
  expect(execFileMock).toHaveBeenCalledTimes(legacyCallsBeforeColdRead)
})

it('keeps the previous session and aborts account switching when persistence fails without exposing credentials', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  const stored = JSON.stringify(session)
  execFileMock.mockImplementation(async (_file: string, args: string[]) => {
    if (args[0] === 'find-generic-password') {
      throw Object.assign(new Error('missing'), { code: 44, stderr: 'could not be found' })
    }
    throw new Error(`unexpected legacy execFile call: ${args.join(' ')}`)
  })
  spawnMock.mockImplementation((_cmd: string, args: string[]) => {
    const script = args[3] ?? ''
    expect(args.slice(-2)).toEqual(['session-v2', 'test'])
    return fakeSpawnChild((_payload, child) => {
      if (script.includes('SecItemCopyMatching')) {
        child.stdout.write(JSON.stringify({ found: true, payload: Buffer.from(stored, 'utf8').toString('base64') }))
        child.stdout.end()
        child.stderr.end()
        child.emit('close', 0)
        return
      }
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
  expect(execFileMock).not.toHaveBeenCalled()
})
