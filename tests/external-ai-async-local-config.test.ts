import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  acquireOwnedKeyRegistryLock,
  readLocalTextFile,
  writeLocalTextFileAtomic,
} from '../src/external-ai-local-config.js'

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
})
