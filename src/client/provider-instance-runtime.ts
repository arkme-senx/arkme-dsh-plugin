import { callArkme } from './api.js'
import { homeTourDiagnostic } from './home-tour-diagnostics.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'
import type { ArkmeAvatarImagePort } from './avatar-image-store.js'
import type { ArkmeClientAccountScope } from './chat-directory-store.js'
import { reconcileNavigationProviderInstance } from './navigation-cache.js'
import { resetRecordingSpeakerCaches } from './recordings/recording-speaker-options-store.js'
import { privateChatActions } from './private-chat-actions-store.js'
import { resetSelfPrivacyForProviderInstanceChange } from './self-privacy-coordinator.js'
import { teamOutboundContacts } from './team-outbound-contacts.js'
import { openedTeamConversations } from './team-opened-conversations.js'

interface ArkmeProviderInstanceGuardOptions {
  loadInstance(): Promise<string>
  onInvalidate(instanceId: string): void
  storage?: Storage
}

interface ArkmeProviderInstanceDirectoryRecoveryOptions {
  accountScope: Exclude<ArkmeClientAccountScope, undefined>
  activateAccount(scope: ArkmeClientAccountScope): void
  refreshRoot(force: boolean): Promise<void>
  onRefreshed(): void
  signal?: AbortSignal
  retryDelaysMillis?: readonly number[]
  wait?(delayMillis: number): Promise<void>
}

export interface ArkmeProviderInstanceGuard {
  (options?: { allowSeeded?: boolean }): Promise<boolean>
  seedObserved(instanceId: string): boolean
  hasObserved(): boolean
  clearBootSeed(): void
}

/** Coalesce SSE reconnect checks and invalidate projections when the local Provider process changes. */
export function createArkmeProviderInstanceGuard(options: ArkmeProviderInstanceGuardOptions): ArkmeProviderInstanceGuard {
  let observedInstanceId: string | undefined
  let bootSeededInstanceId: string | undefined
  let pending: Promise<boolean> | undefined
  const applyObserved = (rawInstanceId: string): boolean => {
    const instanceId = rawInstanceId.trim()
    if (instanceId === '') return false
    const liveInstanceChanged = observedInstanceId !== undefined && observedInstanceId !== instanceId
    const persistedInstanceChanged = reconcileNavigationProviderInstance(instanceId, options.storage)
    observedInstanceId = instanceId
    const changed = liveInstanceChanged || persistedInstanceChanged
    homeTourDiagnostic('provider-check-result', { liveInstanceChanged, persistedInstanceChanged, changed })
    if (changed) options.onInvalidate(instanceId)
    return changed
  }
  const guard = (async (callOptions?: { allowSeeded?: boolean }) => {
    if (callOptions?.allowSeeded === true && bootSeededInstanceId !== undefined && observedInstanceId === bootSeededInstanceId) {
      return false
    }
    bootSeededInstanceId = undefined
    if (pending !== undefined) return await pending
    const check = (async () => {
      homeTourDiagnostic('provider-check-start', { hadObservedInstance: observedInstanceId !== undefined })
      const instanceId = (await options.loadInstance()).trim()
      if (instanceId === '') throw new Error('Provider instance ID is empty')
      return applyObserved(instanceId)
    })()
    pending = check
    try {
      return await check
    } catch (error) {
      homeTourDiagnostic('provider-check-failed')
      throw error
    } finally {
      if (pending === check) pending = undefined
    }
  }) as ArkmeProviderInstanceGuard
  guard.seedObserved = (instanceId: string) => {
    const normalized = instanceId.trim()
    const changed = applyObserved(normalized)
    bootSeededInstanceId = normalized === '' ? undefined : normalized
    return changed
  }
  guard.hasObserved = () => observedInstanceId !== undefined
  guard.clearBootSeed = () => { bootSeededInstanceId = undefined }
  return guard
}

export function revalidateArkmeProviderAvatarImages(
  images: Pick<ArkmeAvatarImagePort, 'revalidateActive'>,
): void {
  void images.revalidateActive()
}

export const reconcileArkmeProviderInstance = createArkmeProviderInstanceGuard({
  loadInstance: async () => {
    const instance = await callArkme<{ instanceId: string }>('provider.instance')
    const normalized = typeof instance?.instanceId === 'string' ? instance.instanceId.trim() : ''
    if (normalized !== '') resetSelfPrivacyForProviderInstanceChange(normalized)
    return instance.instanceId
  },
  onInvalidate: instanceId => {
    resetSelfPrivacyForProviderInstanceChange(instanceId)
    privateChatActions.reset()
    teamOutboundContacts.reset()
    openedTeamConversations.reset()
    resetRecordingSpeakerCaches()
    revalidateArkmeProviderAvatarImages(arkmeAvatarImages)
  },
})

/** Seed Provider instance already established by desktop startup bootstrap to skip a redundant cold-start RPC. */
export function seedObservedArkmeProviderInstance(instanceId: string | undefined): void {
  const normalized = instanceId?.trim() ?? ''
  if (normalized === '') return
  resetSelfPrivacyForProviderInstanceChange(normalized)
  reconcileArkmeProviderInstance.seedObserved(normalized)
}

/** Drop stale Browser projections, preferring a fresh Host read with its current-instance snapshot as fallback. */
export async function recoverArkmeProviderInstanceDirectory(
  options: ArkmeProviderInstanceDirectoryRecoveryOptions,
): Promise<void> {
  options.signal?.throwIfAborted()
  homeTourDiagnostic('provider-directory-recovery-start', { accountKey: options.accountScope })
  options.activateAccount(undefined)
  options.activateAccount(options.accountScope)
  const wait = options.wait ?? (async (delayMillis: number) => {
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); reject(options.signal?.reason) }
      const timer = setTimeout(() => { options.signal?.removeEventListener('abort', abort); resolve() }, delayMillis)
      options.signal?.addEventListener('abort', abort, { once: true })
      if (options.signal?.aborted) abort()
    })
  })
  const retryDelaysMillis = options.retryDelaysMillis ?? [250, 750, 1_500]
  try {
    await options.refreshRoot(true)
  } catch {
    options.signal?.throwIfAborted()
    homeTourDiagnostic('provider-directory-recovery-fallback', { accountKey: options.accountScope })
    try {
      await options.refreshRoot(false)
    } catch (initialError) {
      options.signal?.throwIfAborted()
      let lastError: unknown = initialError
      for (const delayMillis of retryDelaysMillis) {
        homeTourDiagnostic('provider-directory-recovery-retry', { accountKey: options.accountScope, delayMillis })
        if (delayMillis > 0) await wait(delayMillis)
        options.signal?.throwIfAborted()
        try {
          await options.refreshRoot(true)
          lastError = undefined
          break
        } catch (error) {
          options.signal?.throwIfAborted()
          lastError = error
        }
      }
      if (lastError !== undefined) {
        homeTourDiagnostic('provider-directory-recovery-failed', { accountKey: options.accountScope })
        throw lastError
      }
    }
  }
  options.signal?.throwIfAborted()
  options.onRefreshed()
  homeTourDiagnostic('provider-directory-recovery-complete', { accountKey: options.accountScope })
}
