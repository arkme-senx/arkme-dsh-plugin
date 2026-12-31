import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as typesModule from '../src/types.js'
import * as sdkModule from '../src/sdk/index.js'
import {
  ARKME_PROVIDER_CONTRACT_VERSION,
  ARKME_SDK_METHOD_CAPABILITY_REQUIREMENTS,
  ARKME_SDK_MIN_PUBLISHED_VERSION,
  ARKME_SDK_PUBLIC_METHODS,
  ARKME_SDK_UNPUBLISHED_METHODS,
  ArkmeClientError,
  ArkmeSdk,
  callArkme,
  createArkmeSdk,
} from '../src/sdk/index.js'
import { consumerPluginContract } from '../src/tools/system/plugin-contract.js'
import type { ArkmeProviderCapabilities } from '../src/types.js'

const ROOT_DIR = dirname(dirname(fileURLToPath(import.meta.url)))
const EXCLUDED_CONTRACT_METHODS = new Set(['constructor', 'dispose', 'close', 'call'])

function getArkmeSdkPrototypeBusinessMethods(): string[] {
  const names = new Set<string>()
  let proto: object | null = ArkmeSdk.prototype
  while (proto !== null && proto !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (EXCLUDED_CONTRACT_METHODS.has(name) || name.startsWith('_')) continue
      const descriptor = Object.getOwnPropertyDescriptor(proto, name)
      if (typeof descriptor?.value === 'function') names.add(name)
    }
    proto = Object.getPrototypeOf(proto)
  }
  return [...names]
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
            videoRecord: { available: false, source: 'none', extraLeak: 'stripped' },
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
    await sdk.dayReviewState({ accountScope: 'test:1', bucketDate: '2026-12-25', timezone: 'UTC' })
    await sdk.installedExtensions()
    await sdk.snapshot()
    const callDetail = await sdk.callDetail('call_1')
    expect(callDetail.videoRecord).toEqual({ available: false, source: 'none' })
    expect(sdk.mediaUrl('media_123')).toBe('/arkme-self/api/media?ref=media_123')

    class CustomSdk extends ArkmeSdk {
      override mediaUrl(ref: string): string {
        return `${super.mediaUrl(ref)}&v=2`
      }

      override async listSources(
        directory: typesModule.ArkmeSourceDirectory,
        options?: { limit?: number; cursor?: string; signal?: AbortSignal; localFirst?: boolean; refresh?: boolean },
      ): Promise<typesModule.ArkmeSourceList> {
        return await super.listSources(directory, options)
      }
    }
    const sub = new CustomSdk({ fetchImpl })
    expect(sub.mediaUrl('abc')).toBe('/arkme-self/api/media?ref=abc&v=2')

    const spy = vi.spyOn(ArkmeSdk.prototype, 'profile').mockResolvedValueOnce({
      profile: null,
      cachedAtMillis: 0,
      revision: 0,
    })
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

  it('allows TypeScript consumer subclassing with override and super calls without TS2425', () => {
    const tsconfigRaw = ts.readConfigFile(join(ROOT_DIR, 'tsconfig.json'), p => readFileSync(p, 'utf8'))
    const parsedConfig = ts.parseJsonConfigFileContent(tsconfigRaw.config, ts.sys, ROOT_DIR)
    const consumerPath = join(ROOT_DIR, 'src/__virtual_sdk_consumer__.ts')
    const consumerSource = `
      import { ArkmeSdk, type ArkmeSourceDirectory, type ArkmeSourceList } from './sdk/index.js'

      export class ConsumerSubclassSdk extends ArkmeSdk {
        override mediaUrl(mediaRef: string): string {
          return super.mediaUrl(mediaRef) + '&consumer=1'
        }

        override async listSources(
          directory: ArkmeSourceDirectory,
          options?: { limit?: number; cursor?: string; signal?: AbortSignal; localFirst?: boolean; refresh?: boolean },
        ): Promise<ArkmeSourceList> {
          return await super.listSources(directory, options)
        }
      }
    `

    const host = ts.createCompilerHost(parsedConfig.options)
    const origGetSourceFile = host.getSourceFile.bind(host)
    const origFileExists = host.fileExists.bind(host)
    host.fileExists = fileName => fileName === consumerPath || origFileExists(fileName)
    host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
      if (fileName === consumerPath) {
        return ts.createSourceFile(fileName, consumerSource, languageVersion, true)
      }
      return origGetSourceFile(fileName, languageVersion, onError, shouldCreate)
    }

    const program = ts.createProgram([consumerPath], { ...parsedConfig.options, noEmit: true }, host)
    const diagnostics = ts.getPreEmitDiagnostics(program, program.getSourceFile(consumerPath))
    const formatted = diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
    expect(formatted).toEqual([])
  })

  it('keeps plugin-contract availableMethods 1:1 in sync and filters optional capability methods accurately', () => {
    const prototypeMethods = getArkmeSdkPrototypeBusinessMethods()
    const manifestMethods = [...ARKME_SDK_PUBLIC_METHODS]

    expect(new Set(manifestMethods).size).toBe(manifestMethods.length)
    expect(new Set(manifestMethods)).toEqual(new Set(prototypeMethods))

    for (const excluded of ['constructor', 'dispose', 'close', 'call', 'scopedAccountSignal', 'exportWithProgress', 'confirmDayReview']) {
      expect(manifestMethods).not.toContain(excluded)
    }

    const baseCapabilities = {
      contractVersion: 1,
      provider: '@senguoyun/dsh-arkme',
      sdk: '@senguoyun/dsh-arkme/sdk',
      environment: 'test',
      features: {
        authStatus: true,
        cachedSnapshot: true,
        remoteRefresh: true,
        search: true,
        createText: true,
        retryOutbox: true,
        revisionPolling: true,
        userProfile: true,
        imageRead: true,
        sourceDirectory: true,
        sourceTimeline: true,
        sourceTextSend: true,
        richContentRead: true,
        richContentSend: false,
        fileUpload: false,
        outgoingCall: true,
        groupMembers: true,
        userCard: true,
        openPrivateChat: true,
        groupSettings: true,
      },
      limits: { maxTextLength: 20_000, maxSearchResults: 30, maxSyncPages: 20, maxImageBytes: 2_097_152, maxUploadBytes: 10_485_760 },
    } as unknown as ArkmeProviderCapabilities

    // 1. Default minimal (no DSH remote, no local recorder / file import, richContentSend/fileUpload off)
    const defaultContract = JSON.parse(consumerPluginContract(baseCapabilities)) as {
      dependency: Record<string, string>
      availableMethods: string[]
      optionalMethodsByCapability: Record<string, string[]>
    }
    expect(ARKME_SDK_MIN_PUBLISHED_VERSION).toBe('3.0.156')
    expect(ARKME_SDK_MIN_PUBLISHED_VERSION).not.toContain('-')
    expect(defaultContract.dependency['@senguoyun/dsh-arkme']).toBe(`^${ARKME_SDK_MIN_PUBLISHED_VERSION}`)
    expect(defaultContract.availableMethods).toContain('capabilities')
    expect(defaultContract.availableMethods).toContain('listSources')
    expect(defaultContract.availableMethods).toContain('sendText')
    expect(defaultContract.availableMethods).not.toContain('sendRich')
    expect(defaultContract.availableMethods).not.toContain('upload')
    expect(defaultContract.availableMethods).not.toContain('listDshAccountSessions')
    expect(defaultContract.availableMethods).not.toContain('localRecorders')
    expect(defaultContract.availableMethods).not.toContain('importRecordingFile')
    expect(defaultContract.availableMethods).not.toContain('beansWallet')
    expect(defaultContract.optionalMethodsByCapability.dshAccountSessions).toContain('listDshAccountSessions')
    expect(defaultContract.optionalMethodsByCapability.recordingFileImport).toContain('importRecordingFile')
    expect(defaultContract.optionalMethodsByCapability.recordingFileImport).not.toContain('localRecorders')
    expect(defaultContract.optionalMethodsByCapability.localRecorders).toContain('localRecorders')
    expect(defaultContract.optionalMethodsByCapability.richContentSend).toContain('sendRich')
    expect(defaultContract.optionalMethodsByCapability.fileUpload).toContain('upload')

    // 1b. Simulated prerelease / ahead runtime environment must still pin stable npm version (no -pre.N)
    const prereleaseContract = JSON.parse(consumerPluginContract({
      ...baseCapabilities,
      runtimeVersion: '3.0.157-pre.42',
    } as unknown as ArkmeProviderCapabilities)) as {
      dependency: Record<string, string>
      availableMethods: string[]
    }
    expect(prereleaseContract.dependency['@senguoyun/dsh-arkme']).toBe('^3.0.156')
    expect(prereleaseContract.dependency['@senguoyun/dsh-arkme']).not.toContain('-pre.')
    for (const method of prereleaseContract.availableMethods) {
      expect(prototypeMethods).toContain(method)
    }

    // 2. With dshAccountSessions enabled (still no recordingFileImport or localRecorders)
    const remoteCapabilities = {
      ...baseCapabilities,
      features: { ...baseCapabilities.features, dshAccountSessions: true },
    } as unknown as ArkmeProviderCapabilities
    const remoteContract = JSON.parse(consumerPluginContract(remoteCapabilities)) as {
      availableMethods: string[]
    }
    expect(remoteContract.availableMethods).toContain('listDshAccountSessions')
    expect(remoteContract.availableMethods).toContain('readDshAccountSession')
    expect(remoteContract.availableMethods).toContain('remoteStatus')
    expect(remoteContract.availableMethods).not.toContain('localRecorders')
    expect(remoteContract.availableMethods).not.toContain('importRecordingFile')

    // 3. Pure Web (recordingFileImport only, without localRecorders) vs localRecorders enabled vs richContentSend/fileUpload enabled
    const pureWebRecordingCapabilities = {
      ...baseCapabilities,
      features: { ...baseCapabilities.features, recordingFileImport: true },
    } as unknown as ArkmeProviderCapabilities
    const pureWebRecordingContract = JSON.parse(consumerPluginContract(pureWebRecordingCapabilities)) as {
      availableMethods: string[]
    }
    expect(pureWebRecordingContract.availableMethods).toContain('importRecordingFile')
    expect(pureWebRecordingContract.availableMethods).toContain('recordingImportStatus')
    expect(pureWebRecordingContract.availableMethods).toContain('retryRecordingImport')
    expect(pureWebRecordingContract.availableMethods).not.toContain('localRecorders')
    expect(pureWebRecordingContract.availableMethods).not.toContain('discoverLocalRecorders')
    expect(pureWebRecordingContract.availableMethods).not.toContain('syncLocalRecorder')
    expect(pureWebRecordingContract.availableMethods).not.toContain('stopLocalRecorder')
    expect(pureWebRecordingContract.availableMethods).not.toContain('listDshAccountSessions')

    const desktopMediaAndRecorderCapabilities = {
      ...baseCapabilities,
      features: {
        ...baseCapabilities.features,
        recordingFileImport: true,
        localRecorders: true,
        richContentSend: true,
        fileUpload: true,
      },
    } as unknown as ArkmeProviderCapabilities
    const desktopContract = JSON.parse(consumerPluginContract(desktopMediaAndRecorderCapabilities)) as {
      availableMethods: string[]
    }
    expect(desktopContract.availableMethods).toContain('localRecorders')
    expect(desktopContract.availableMethods).toContain('discoverLocalRecorders')
    expect(desktopContract.availableMethods).toContain('importRecordingFile')
    expect(desktopContract.availableMethods).toContain('sendRich')
    expect(desktopContract.availableMethods).toContain('upload')

    // Every capability-gated method must be a valid public SDK method
    for (const method of Object.keys(ARKME_SDK_METHOD_CAPABILITY_REQUIREMENTS)) {
      expect(ARKME_SDK_PUBLIC_METHODS).toContain(method)
    }

    // Unpublished source SDK methods must never be advertised under ^3.0.156
    expect(ARKME_SDK_UNPUBLISHED_METHODS.size).toBe(42)
    for (const method of ARKME_SDK_UNPUBLISHED_METHODS) {
      expect(ARKME_SDK_PUBLIC_METHODS).toContain(method)
      expect(defaultContract.availableMethods).not.toContain(method)
      expect(desktopContract.availableMethods).not.toContain(method)
    }

    const withTeamDataSpaces = JSON.parse(consumerPluginContract({
      ...baseCapabilities,
      features: { ...baseCapabilities.features, teamDataSpacesV1: true, teamMiniAppAdminV1: true },
    })) as { availableMethods: string[]; optionalMethodsByCapability: Record<string, string[]> }
    for (const method of [
      'listTeamDataSpaces',
      'getTeamDataSpace',
      'adoptTeamDataSpace',
      'listTeamDataSpaceBindings',
      'grantTeamDataSpaceBinding',
      'revokeTeamDataSpaceBinding',
      'miniAppDetail',
      'listTeamManagedMiniApps',
      'publishMiniAppTeam',
      'publishMiniAppPublic',
      'unpublishMiniApp',
      'updateMiniAppMetadata',
      'trashMiniApp',
      'listTrashedMiniApps',
      'restoreTrashedMiniApp',
      'purgeTrashedMiniApps',
      'regenerateMiniAppIcon',
    ]) {
      expect(withTeamDataSpaces.availableMethods).not.toContain(method)
    }
    expect(withTeamDataSpaces.optionalMethodsByCapability.teamDataSpacesV1).toBeUndefined()
    expect(withTeamDataSpaces.optionalMethodsByCapability.teamMiniAppAdminV1).toBeUndefined()
    const advertisedOptional = new Set(Object.values(withTeamDataSpaces.optionalMethodsByCapability).flat())
    for (const method of ARKME_SDK_UNPUBLISHED_METHODS) {
      expect(advertisedOptional.has(method)).toBe(false)
    }
  })
})
