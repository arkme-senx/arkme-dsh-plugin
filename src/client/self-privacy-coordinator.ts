import type { ArkmeSelfPrivacyState } from '../types.js'
import { arkmeCalendarInvalidations } from './calendar-invalidation-store.js'
import { arkmeSelfPrivacyAuthority, type ArkmeSelfPrivacyReadToken } from './self-privacy-authority.js'
import { invalidateSelfTopicDirectories } from './self-topic-directory-cache.js'
import { arkmeUi } from './ui-controller.js'

function parseAccountScopeUserId(accountScope: string | undefined): number | undefined {
  if (!accountScope) return undefined
  const separator = accountScope.lastIndexOf(':')
  if (separator < 0) return undefined
  const parsed = Number(accountScope.slice(separator + 1))
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

function currentUiSelfPrivacyRevision(): number {
  return typeof arkmeUi.getSelfPrivacyRevision === 'function' ? arkmeUi.getSelfPrivacyRevision() : 0
}

/** Single client-wide hard withdrawal publisher shared by all privacy authority entry points. */
export function publishSelfPrivacyWithdrawal(userId?: number): number {
  arkmeSelfPrivacyAuthority.notifyWithdrawalListeners(userId)
  invalidateSelfTopicDirectories(true, userId)
  arkmeCalendarInvalidations.publishAll({ hard: true })
  arkmeUi.topicDirectoryChanged?.()
  arkmeUi.selfPrivacyChanged?.()
  return currentUiSelfPrivacyRevision()
}

export function reconcileSelfPrivacyHostState(
  state: ArkmeSelfPrivacyState | undefined,
  options: {
    expectedToken?: number | ArkmeSelfPrivacyReadToken | undefined
    expectedGeneration?: number | undefined
    userId?: number | undefined
    providerInstanceId?: string | undefined
  } = {},
): { accepted: boolean; hardInvalidated: boolean; privacyRevision: number } {
  const userId = options.userId ?? parseAccountScopeUserId(state?.accountScope)
  let expected = options.expectedToken ?? options.expectedGeneration
  if (options.providerInstanceId !== undefined) {
    const instance = arkmeSelfPrivacyAuthority.observeProviderInstance(options.providerInstanceId)
    if (instance.stale) {
      return { accepted: false, hardInvalidated: false, privacyRevision: currentUiSelfPrivacyRevision() }
    }
    if (instance.changed) {
      publishSelfPrivacyWithdrawal(userId)
      expected = undefined
    }
  }
  const result = arkmeSelfPrivacyAuthority.applyHostState(state, expected)
  if (result.hardInvalidated) {
    publishSelfPrivacyWithdrawal(userId)
  }
  return { ...result, privacyRevision: currentUiSelfPrivacyRevision() }
}

export function reconcileSelfPrivacyHardInvalidation(
  accountScope: string | undefined,
  state?: ArkmeSelfPrivacyState,
  options: { userId?: number | undefined } = {},
): { accepted: boolean; hardInvalidated: boolean; privacyRevision: number } {
  const result = arkmeSelfPrivacyAuthority.markHardInvalidated(accountScope, state)
  if (result.hardInvalidated) {
    publishSelfPrivacyWithdrawal(options.userId ?? parseAccountScopeUserId(accountScope))
  }
  return { ...result, privacyRevision: currentUiSelfPrivacyRevision() }
}

export function reconcileSelfPrivacyNetworkEpoch(
  accountScope: string | undefined,
  epoch: string | undefined,
  options: {
    expectedToken?: number | ArkmeSelfPrivacyReadToken | undefined
    expectedGeneration?: number | undefined
    userId?: number | undefined
    providerInstanceId?: string | undefined
  } = {},
): { accepted: boolean; epochChanged: boolean; privacyRevision: number } {
  const userId = options.userId ?? parseAccountScopeUserId(accountScope)
  let expected = options.expectedToken ?? options.expectedGeneration
  if (options.providerInstanceId !== undefined) {
    const instance = arkmeSelfPrivacyAuthority.observeProviderInstance(options.providerInstanceId)
    if (instance.stale) {
      return { accepted: false, epochChanged: false, privacyRevision: currentUiSelfPrivacyRevision() }
    }
    if (instance.changed) {
      publishSelfPrivacyWithdrawal(userId)
      expected = undefined
    }
  }
  const result = arkmeSelfPrivacyAuthority.markNetworkTimelineVerified(
    accountScope,
    epoch,
    expected,
  )
  if (result.accepted && result.epochChanged) {
    publishSelfPrivacyWithdrawal(userId)
  }
  return { ...result, privacyRevision: currentUiSelfPrivacyRevision() }
}

/** Clear account-scoped privacy state on logout/expiry while preserving process-level Host instance anchors. */
export function resetSelfPrivacyForAuthLogout(): void {
  arkmeSelfPrivacyAuthority.reset(undefined, { preserveProviderInstance: true })
  arkmeSelfPrivacyAuthority.notifyWithdrawalListeners()
}

/** Reset process-local privacy epochs across a Host restart, deduplicated by providerInstanceId. */
export function resetSelfPrivacyForProviderInstanceChange(providerInstanceId?: string): { changed: boolean; stale: boolean } {
  if (providerInstanceId !== undefined) {
    const instance = arkmeSelfPrivacyAuthority.observeProviderInstance(providerInstanceId)
    if (!instance.changed) return instance
    publishSelfPrivacyWithdrawal()
    return instance
  }
  arkmeSelfPrivacyAuthority.reset(undefined, { preserveProviderInstance: true })
  publishSelfPrivacyWithdrawal()
  return { changed: true, stale: false }
}
