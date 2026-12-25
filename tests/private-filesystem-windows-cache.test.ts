import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const execFileSyncMock = vi.fn(() => 'S-1-5-21-1234-5678-9012-1001\n')
const execFileMock = vi.fn((_file: string, _args: string[], _opts: unknown, cb?: (err: Error | null, stdout: string, stderr: string) => void) => {
  cb?.(null, '', '')
})

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: (...args: Parameters<typeof execFileSyncMock>) => execFileSyncMock(...args),
    execFile: (...args: Parameters<typeof execFileMock>) => execFileMock(...args),
  }
})

const tempDirs: string[] = []
afterEach(() => {
  vi.clearAllMocks()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('private-filesystem Windows ACL caching', () => {
  it('deduplicates repeated icacls calls on writes, re-hardens after recreate, and never caches failures', async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      const { securePrivateFileSync, securePrivateFile } = await import('../src/private-filesystem.js')
      const dir = mkdtempSync(join(tmpdir(), 'arkme-win-acl-cache-'))
      tempDirs.push(dir)
      const file = join(dir, 'ledger.sqlite3')
      writeFileSync(file, 'v1')

      // First call runs whoami.exe + icacls.exe once.
      securePrivateFileSync(file)
      const icaclsCount = () => execFileSyncMock.mock.calls.filter(([cmd]) => String(cmd).endsWith('icacls.exe')).length
      expect(icaclsCount()).toBe(1)

      // Subsequent writes change size/mtime but keep the same file identity -> cached hit!
      appendFileSync(file, 'more-wal-bytes')
      securePrivateFileSync(file)
      await securePrivateFile(file)
      expect(icaclsCount()).toBe(1)
      expect(execFileMock).not.toHaveBeenCalled()

      // Deleting and recreating changes inode/birthtime -> must re-harden!
      rmSync(file)
      writeFileSync(file, 'recreated')
      execFileSyncMock.mockImplementationOnce(() => { throw Object.assign(new Error('icacls failed'), { status: 5 }) })
      expect(() => securePrivateFileSync(file)).toThrow('icacls failed')
      expect(icaclsCount()).toBe(2)

      // Failed call must NOT be cached -> next call retries and succeeds!
      securePrivateFileSync(file)
      expect(icaclsCount()).toBe(3)

      // Once succeeded, repeated call hits cache again.
      securePrivateFileSync(file)
      expect(icaclsCount()).toBe(3)
    } finally {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform)
    }
  })
})
