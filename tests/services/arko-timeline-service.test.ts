import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, it, expect, vi } from 'vitest'
import { EncryptedReferenceCodec } from '../../src/encrypted-reference.js'
import { ArkoTimelineService } from '../../src/services/arko-timeline-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'
import type { SourceService } from '../../src/services/source-service.js'
import type { ArkmeSessionCredentials } from '../../src/keychain-store.js'
const config: ArkmeServiceConfig = { environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test', recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test', imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test', relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test', routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5000, maxTextLength: 20000, geetestCaptchaId: 'synthetic', interwovenMomentsEnabled: true }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const run of cleanups.splice(0)) await run() })
const id = 'r:000000000000000000000001'
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), 'arko-feed-'))
  let credentials: ArkmeSessionCredentials | undefined = { userId: 7, accessToken: 'synthetic', refreshToken: 'refresh' }
  const uniqueCode = vi.fn(async () => 'unique-synthetic-profile')
  const fetch = vi.fn(async () => { throw new Error('unexpected upstream HTTP request') })
  const runtime = new ServiceRuntime({ ...config, fileStateDirectory: directory }, { async read() { return credentials }, async write(value) { credentials = value }, async delete() { credentials = undefined } }, { uniqueCode } as StateStore, fetch)
  const source = { selfTarget: vi.fn(), cachedChatSource: vi.fn(() => undefined), sourceItem: vi.fn(), setChatSource: vi.fn() } as unknown as SourceService
  const service = new ArkoTimelineService(runtime, source)
  cleanups.push(async () => { runtime.dispose(); await rm(directory, { recursive: true, force: true }) })
  return { service, runtime, fetch, uniqueCode }
}

it('returns an empty page without issuing upstream HTTP 404 requests and evicts known legacy refs', async () => {
  const { service, fetch, uniqueCode } = await setup()
  const page = await service.arkoInteractions({ limit: 20 })
  expect(page).toEqual({ accountScope: 'test:7', items: [], removedKeys: [], hasMore: false })
  expect(fetch).not.toHaveBeenCalled()

  const codec = new EncryptedReferenceCodec(async () => 'unique-synthetic-profile', () => new Error('invalid'))
  const legacyRef = await codec.seal('arkme-arko-interaction-v1', { scope: 'test:7', id })
  const purged = await service.arkoInteractions({ knownRefs: [legacyRef] })
  expect(purged.accountScope).toBe('test:7')
  expect(purged.items).toEqual([])
  expect(purged.removedKeys).toHaveLength(1)
  expect(uniqueCode).toHaveBeenCalledTimes(1)
  expect(fetch).not.toHaveBeenCalled()

  await expect(service.arkoInteractionOpen(legacyRef)).rejects.toMatchObject({ code: 'arko-interaction-unavailable' })
  await expect(service.arkoInteractionOpen(legacyRef + 'x')).rejects.toMatchObject({ code: 'arko-interaction-unavailable' })
  expect(fetch).not.toHaveBeenCalled()
})

it('rejects cross-account refs, cache scopes, invalid query bounds and aborted reads without HTTP traffic', async () => {
  const { service, runtime, fetch } = await setup()
  const codec = new EncryptedReferenceCodec(async () => 'unique-synthetic-profile', () => new Error('invalid'))
  const user7Ref = await codec.seal('arkme-arko-interaction-v1', { scope: 'test:7', id })
  await runtime.writeSession({ userId: 8, accessToken: 'other', refreshToken: 'other' })
  await expect(service.arkoInteractions({ knownRefs: [user7Ref] })).rejects.toMatchObject({ code: 'arko-interaction-unavailable' })
  await expect(service.arkoInteractionOpen(user7Ref)).rejects.toMatchObject({ code: 'arko-interaction-unavailable' })
  await expect(service.arkoTimelineCache('test:7')).rejects.toMatchObject({ code: 'arko-interaction-unavailable' })
  await expect(service.arkoInteractions({ limit: 21 })).rejects.toMatchObject({ code: 'arko-interaction-unavailable' })
  await expect(service.arkoInteractions({ knownRefs: [await codec.seal('arkme-arko-interaction-v1', { scope: 'test:8', id })], cursor: 'c' })).rejects.toMatchObject({ code: 'arko-interaction-unavailable' })
  await expect(service.arkoInteractions({}, AbortSignal.abort())).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
})
