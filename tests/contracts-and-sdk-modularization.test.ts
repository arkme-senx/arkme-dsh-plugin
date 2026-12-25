import { describe, expect, it, vi } from 'vitest'
import * as typesModule from '../src/types.js'
import * as sdkModule from '../src/sdk/index.js'
import {
  ARKME_PROVIDER_CONTRACT_VERSION,
  ARKME_SDK_PUBLIC_METHODS,
  ArkmeClientError,
  ArkmeSdk,
  callArkme,
  createArkmeSdk,
} from '../src/sdk/index.js'
import { consumerPluginContract } from '../src/tools/system/plugin-contract.js'
import type { ArkmeProviderCapabilities } from '../src/types.js'

const EXCLUDED_CONTRACT_METHODS = new Set(['constructor', 'dispose', 'close', 'call'])

function getArkmeSdkPrototypeBusinessMethods(): string[] {
  return Object.getOwnPropertyNames(ArkmeSdk.prototype).filter((name) => {
    if (EXCLUDED_CONTRACT_METHODS.has(name) || name.startsWith('_')) return false
    const descriptor = Object.getOwnPropertyDescriptor(ArkmeSdk.prototype, name)
    return typeof descriptor?.value === 'function'
  })
}

describe('contracts and SDK modularization', () => {
  it('preserves runtime constants and barrel exports from src/types.ts', () => {
    expect(typesModule.ARKME_PROVIDER_CONTRACT_VERSION).toBe(1)
    expect(typesModule.ARKME_DEFAULT_SHARE_WEBSITE).toBe('https://app.arkme.ai')
    expect(typesModule.ARKME_VOICEPRINT_ENROLLMENT_MIN_DURATION_MS).toBe(3_000)
    expect(typesModule.ARKME_VOICEPRINT_ENROLLMENT_MAX_DURATION_MS).toBe(60_000)
    expect(typesModule.ARKME_VOICEPRINT_ENROLLMENT_MAX_AUDIO_BYTES).toBe(10 * 1024 * 1024)
    expect(typesModule.ARKME_WORLD_PUBLISH_MAX_IMAGES).toBe(27)
    expect(typesModule.ARKME_WORLD_PUBLISH_MAX_IMAGE_BYTES).toBe(20 * 1024 * 1024)
    expect(typesModule.ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS).toBe(50)
  })

  it('preserves all public runtime exports on src/sdk/index.ts', () => {
    expect(sdkModule.ARKME_PROVIDER_CONTRACT_VERSION).toBe(ARKME_PROVIDER_CONTRACT_VERSION)
    expect(typeof sdkModule.ArkmeSdk).toBe('function')
    expect(typeof sdkModule.createArkmeSdk).toBe('function')
    expect(typeof sdkModule.callArkme).toBe('function')
    expect(typeof sdkModule.ArkmeClientError).toBe('function')
    expect(typeof sdkModule.formatJiwoBeans).toBe('function')
    expect(typeof sdkModule.isGroupAiPolishMembershipRequired).toBe('function')
    expect(typeof sdkModule.appendRecordingTranscriptPage).toBe('function')
    expect(typeof sdkModule.readCompleteRecordingTranscript).toBe('function')
    expect(typeof sdkModule.projectDayReviewRecordingSection).toBe('function')
    expect(typeof sdkModule.recordingImportBatchID).toBe('function')
    expect(typeof sdkModule.ARKME_EXTENSION_RUNTIME_UNAVAILABLE_MESSAGE).toBe('string')
  })

  it('supports instantiation, prototype spying, subclassing, and multi-domain calls', async () => {
    const operations: string[] = []
    const fetchImpl: typeof fetch = async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { operation?: string }
      operations.push(parsed.operation ?? '')
      if (parsed.operation === 'provider.capabilities') {
        return new Response(JSON.stringify({
          ok: true,
          value: {
            contractVersion: 1,
            provider: '@senguoyun/dsh-arkme',
            sdk: '@senguoyun/dsh-arkme/sdk',
            environment: 'test',
            features: {
              jiwoBeansV1: true,
              arkoImagesV1: true,
              calendarDayReview: true,
            },
            limits: {},
          },
        }), { headers: { 'Content-Type': 'application/json' } })
      }
      if (parsed.operation === 'calls.history.detail') {
        return new Response(JSON.stringify({
          ok: true,
          value: {
            callRef: 'call_1',
            mediaType: 'audio',
            videoRecord: { available: false, source: 'none', internalSecret: 'ignored' },
          },
        }), { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        ok: true,
        value: { ok: true },
      }), { headers: { 'Content-Type': 'application/json' } })
    }

    const sdk = createArkmeSdk({ fetchImpl })
    expect(sdk).toBeInstanceOf(ArkmeSdk)

    await sdk.capabilities()
    await sdk.profile()
    await sdk.listSources('root')
    await sdk.listTeams()
    await sdk.beansWallet('test:1')
    await sdk.arkoModels()
    await sdk.dayReviewState({ date: '2026-12-25', timeZone: 'UTC' })
    await sdk.installedExtensions()
    await sdk.snapshot()
    const callDetail = await sdk.callDetail('call_1')
    expect(callDetail.videoRecord).toEqual({ available: false, source: 'none' })
    expect(sdk.mediaUrl('media_123')).toBe('/arkme-self/api/media?ref=media_123')

    class CustomSdk extends ArkmeSdk {
      override mediaUrl(ref: string): string {
        return `${super.mediaUrl(ref)}&v=2`
      }
    }
    const sub = new CustomSdk({ fetchImpl })
    expect(sub.mediaUrl('abc')).toBe('/arkme-self/api/media?ref=abc&v=2')

    const spy = vi.spyOn(ArkmeSdk.prototype, 'profile').mockResolvedValueOnce({} as never)
    await sdk.profile()
    expect(spy).toHaveBeenCalledOnce()
    spy.mockRestore()

    expect(operations).toContain('provider.capabilities')
    expect(operations).toContain('user.profile')
    expect(operations).toContain('sources.list')
    expect(operations).toContain('team.list')
    expect(operations).toContain('beans.wallet.query')
    expect(operations).toContain('arko.models')
    expect(operations).toContain('calendar.day-review.state')
    expect(operations).toContain('extensions.installed-list')
    expect(operations).toContain('records.cache')
    expect(operations).toContain('calls.history.detail')

    sdk.dispose()
    await expect(sdk.beansWallet('test:1')).rejects.toThrow()
    expect(new ArkmeClientError({ code: 'err', message: 'boom', retryable: false }).message).toBe('boom')
    expect(typeof callArkme).toBe('function')
  })

  it('keeps plugin-contract availableMethods 1:1 in sync with ArkmeSdk public business methods', () => {
    const prototypeMethods = getArkmeSdkPrototypeBusinessMethods()
    const manifestMethods = [...ARKME_SDK_PUBLIC_METHODS]

    expect(new Set(manifestMethods).size).toBe(manifestMethods.length)
    expect(new Set(manifestMethods)).toEqual(new Set(prototypeMethods))

    for (const excluded of ['constructor', 'dispose', 'close', 'call', 'scopedAccountSignal', 'exportWithProgress', 'confirmDayReview']) {
      expect(manifestMethods).not.toContain(excluded)
    }

    const contract = JSON.parse(consumerPluginContract({
      contractVersion: 1,
      provider: '@senguoyun/dsh-arkme',
      sdk: '@senguoyun/dsh-arkme/sdk',
      environment: 'test',
      features: {},
      limits: {},
    } as unknown as ArkmeProviderCapabilities)) as { availableMethods: string[] }

    expect(contract.availableMethods).toEqual(manifestMethods)
    expect(contract.availableMethods.length).toBeGreaterThanOrEqual(400)
  })
})
