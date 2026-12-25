import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  acquireOwnedKeyRegistryLock,
  readLocalTextFile,
  writeLocalTextFileAtomic,
} from '../src/external-ai-local-config.js'
import { ExternalAiService } from '../src/services/external-ai-service.js'
import type { ServiceRuntime } from '../src/services/service.js'
import type { ArkmeAccountSessionOwner } from '../src/account-session-owner.js'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

describe('external-ai-local-config async FS and non-blocking lock', () => {
  it('reads and atomically writes files asynchronously without temp-file collisions', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arkme-ext-ai-async-'))
    tempDirs.push(dir)
    const target = path.join(dir, 'mcp_config.json')

    expect(await readLocalTextFile(target)).toBeNull()
    await Promise.all([
      writeLocalTextFileAtomic(target, '{"v":1}\n'),
      writeLocalTextFileAtomic(target, '{"v":2}\n'),
      writeLocalTextFileAtomic(target, '{"v":3}\n'),
    ])
    const finalText = await readLocalTextFile(target)
    expect(['{"v":1}\n', '{"v":2}\n', '{"v":3}\n']).toContain(finalText)
    if (process.platform !== 'win32') {
      const stat = await fs.stat(target)
      expect(stat.mode & 0o777).toBe(0o600)
    }
  })

  it('waits on a contended lock without blocking the event loop and honors AbortSignal', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arkme-ext-ai-async-lock-'))
    tempDirs.push(dir)
    const regPath = path.join(dir, 'external-ai-owned-keys.json')
    const release = await acquireOwnedKeyRegistryLock(regPath, { ownerPid: process.pid })

    let ticks = 0
    const ticker = setInterval(() => { ticks += 1 }, 10)
    const controller = new AbortController()
    const abortTimer = setTimeout(() => controller.abort(), 60)

    try {
      await expect(acquireOwnedKeyRegistryLock(regPath, {
        ownerPid: process.pid,
        timeoutMs: 5_000,
        signal: controller.signal,
      })).rejects.toMatchObject({ code: 'external-ai-unavailable' })
      expect(ticks).toBeGreaterThanOrEqual(2)
    } finally {
      clearTimeout(abortTimer)
      clearInterval(ticker)
      await release()
    }

    await expect(fs.access(`${regPath}.lock`)).rejects.toThrow()
  })

  it('serializes concurrent reclamation of dead and corrupt locks without overlapping critical sections or deleting new holders (R1-002)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arkme-ext-ai-reclaim-'))
    tempDirs.push(dir)
    const regPath = path.join(dir, 'external-ai-owned-keys.json')
    const lockPath = `${regPath}.lock`

    // Dead PID lock reclaimed concurrently by two cross-process-simulated waiters.
    await fs.writeFile(lockPath, JSON.stringify({ pid: 99999, token: 'dead-token', at: Date.now() - 120_000 }), 'utf8')
    let inside = 0
    let maxInside = 0
    const runWaiter = async (pid: number) => {
      const release = await acquireOwnedKeyRegistryLock(regPath, {
        ownerPid: pid,
        staleMs: 1_000,
        timeoutMs: 2_000,
        bypassInProcessQueue: true,
        isPidAlive: candidate => candidate !== 99999,
      })
      inside += 1
      maxInside = Math.max(maxInside, inside)
      await new Promise(resolve => setTimeout(resolve, 40))
      inside -= 1
      await release()
    }
    await Promise.all([runWaiter(10001), runWaiter(10002)])
    expect(maxInside).toBe(1)
    await expect(fs.access(lockPath)).rejects.toThrow()

    // Corrupt expired lock reclaimed concurrently.
    await fs.writeFile(lockPath, '{not-json', 'utf8')
    const oldTime = new Date(Date.now() - 120_000)
    await fs.utimes(lockPath, oldTime, oldTime)
    maxInside = 0
    await Promise.all([runWaiter(10003), runWaiter(10004)])
    expect(maxInside).toBe(1)
    await expect(fs.access(lockPath)).rejects.toThrow()
  })

  it('re-verifies session and cancellation right before atomic rename for Claude Code and Today AI commits (R1-003)', async () => {
    const createService = (
      env: 'prod' | 'test',
      origin: string,
      opts: {
        getUserId: () => number
        files: Map<string, string>
        deletedIds: string[]
        keyId: string
        rawKey: string
        onWriteBeforeCommit?: (filePath: string) => Promise<void>
      },
    ) => {
      const runtime = {
        config: { environment: env, openApiBaseUrl: origin, fileStateDirectory: '/state', requestTimeoutMs: 5_000 },
        requireSession: async () => ({
          userId: opts.getUserId(),
          accessToken: 'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjQxMDI0NDQ4MDB9.sig',
          refreshToken: `rt-${opts.getUserId()}`,
        }),
        refreshAccessToken: async s => s,
      } as unknown as ServiceRuntime
      const accountScope = {
        readyAccountUserId: () => opts.getUserId(),
      } as unknown as ArkmeAccountSessionOwner
      const fetchImpl = vi.fn(async (url: string | URL) => {
        const u = new URL(String(url))
        if (u.pathname === '/api/v1/platform/api-key/create') {
          return new Response(JSON.stringify({
            code: 200,
            data: { key_id: opts.keyId, key: opts.rawKey, name: 'Client', create_at: 1_700_000_000, can_configure_webhook: false },
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (u.pathname === '/api/v1/platform/api-key/delete') {
          opts.deletedIds.push(opts.keyId)
          return new Response(JSON.stringify({ code: 200, data: { key_id: opts.keyId, deleted: true } }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        throw new Error(`unexpected URL ${u.href}`)
      }) as unknown as typeof fetch
      const service = new ExternalAiService(runtime, accountScope, fetchImpl, {
        resolveConfigPath: () => '/home/.claude.json',
        readTextFile: filePath => opts.files.get(filePath) ?? null,
        writeTextFileAtomic: async (filePath, content, writeOpts) => {
          await opts.onWriteBeforeCommit?.(filePath)
          await writeOpts?.beforeCommit?.()
          opts.files.set(filePath, content)
        },
        writeClipboardText: async () => undefined,
      })
      return service
    }

    // 1) Claude Code: account switches right before config rename commit -> config untouched, key revoked!
    const ccFiles = new Map<string, string>()
    const ccDeleted: string[] = []
    let ccUser = 42
    const ccKeyId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
    const ccService = createService('prod', 'https://openapi.jotmo.cc', {
      getUserId: () => ccUser,
      files: ccFiles,
      deletedIds: ccDeleted,
      keyId: ccKeyId,
      rawKey: `arkme_${ccKeyId}_${'A'.repeat(43)}`,
      onWriteBeforeCommit: async filePath => {
        if (filePath === '/home/.claude.json') ccUser = 99
      },
    })
    await expect(ccService.connectLocalClient('prod:42', 'claude-code')).rejects.toMatchObject({ code: 'external-ai-account-changed' })
    expect(ccFiles.has('/home/.claude.json')).toBe(false)
    expect(ccDeleted).toEqual([ccKeyId])
    expect(ccFiles.get('/state/external-ai-owned-keys.json') ?? '').not.toContain('"active"')

    // 2) Today AI: request aborted right before committing 'active' registry entry -> not active, key revoked!
    const todayFiles = new Map<string, string>()
    const todayDeleted: string[] = []
    const todayController = new AbortController()
    const todayKeyId = 'bbbbbbbbbbbbbbbbbbbbbbbb'
    let todayRegistryWrites = 0
    const todayService = createService('prod', 'https://openapi.jotmo.cc', {
      getUserId: () => 42,
      files: todayFiles,
      deletedIds: todayDeleted,
      keyId: todayKeyId,
      rawKey: `arkme_${todayKeyId}_${'B'.repeat(43)}`,
      onWriteBeforeCommit: async filePath => {
        if (filePath.includes('today-owned-keys')) {
          todayRegistryWrites += 1
          if (todayRegistryWrites === 3) todayController.abort()
        }
      },
    })
    await expect(todayService.connectLocalClient('prod:42', 'today', todayController.signal)).rejects.toMatchObject({ code: 'external-ai-unavailable' })
    expect(todayDeleted).toEqual([todayKeyId])
    expect(todayFiles.get('/state/external-ai-today-owned-keys.json') ?? '').not.toContain('"active"')
  })
})
