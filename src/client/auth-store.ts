import type { ArkmeAuthSnapshot, ArkmeClientConfig } from '../types.js'
import { callArkme } from './api.js'
import { arkmeSelfPrivacyAuthority } from './self-privacy-authority.js'
import {
  reconcileSelfPrivacyHostState,
  resetSelfPrivacyForAuthLogout,
  resetSelfPrivacyForProviderInstanceChange,
} from './self-privacy-coordinator.js'

export interface ArkmeAuthStoreSnapshot {
  auth: ArkmeAuthSnapshot | undefined
  config: ArkmeClientConfig | undefined
  checked: boolean
  busy: boolean
  error: string
  revision: number
}

function nextRevision(current: ArkmeAuthStoreSnapshot): number {
  return current.revision + 1
}

function sameAuth(left: ArkmeAuthSnapshot | undefined, right: ArkmeAuthSnapshot | undefined): boolean {
  return left?.status === right?.status
    && left?.environment === right?.environment
    && left?.userId === right?.userId
    && left?.attemptId === right?.attemptId
    && left?.expiresAtMillis === right?.expiresAtMillis
    && left?.restDaysCancel === right?.restDaysCancel
    && left?.cancellationNotice === right?.cancellationNotice
}

export class ArkmeAuthStore {
  private state: ArkmeAuthStoreSnapshot = {
    auth: undefined,
    config: undefined,
    checked: false,
    busy: false,
    error: '',
    revision: 0,
  }

  private inFlight: Promise<ArkmeAuthSnapshot> | undefined
  private inFlightInstanceGeneration: number | undefined
  private authGeneration = 0
  private refreshSeq = 0
  private readonly listeners = new Set<() => void>()

  readonly getSnapshot = (): ArkmeAuthStoreSnapshot => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Single synchronous Host-instance ownership check for auth snapshots.
   * Returns true when accepted (or already identical), false when discarded as stale/mismatched instance.
   */
  setAuth(auth: ArkmeAuthSnapshot): boolean {
    const responseInstanceId = auth.providerInstanceId?.trim() || undefined
    if (responseInstanceId !== undefined) {
      if (arkmeSelfPrivacyAuthority.isRetiredProviderInstance(responseInstanceId)) return false
      const currentObserved = arkmeSelfPrivacyAuthority.currentProviderInstanceId()
      if (currentObserved !== undefined && responseInstanceId !== currentObserved) return false
      if (currentObserved === undefined) {
        const observed = arkmeSelfPrivacyAuthority.observeProviderInstance(responseInstanceId)
        if (observed.stale) return false
      }
    }
    if (auth.status === 'logged-out' || auth.status === 'expired') {
      // Process-level providerInstanceId anchors must survive logouts/synthetic transitions.
      resetSelfPrivacyForAuthLogout()
    }
    if (sameAuth(this.state.auth, auth) && this.state.checked && !this.state.busy && this.state.error === '') return true
    if (!['authenticated', 'binding-required'].includes(auth.status) && auth.cancellationNotice === undefined && this.state.auth?.cancellationNotice !== undefined) {
      auth = { ...auth, cancellationNotice: this.state.auth.cancellationNotice }
    }
    this.authGeneration += 1
    this.publish({ ...this.state, auth, checked: true, busy: false, error: '', revision: nextRevision(this.state) })
    return true
  }

  /** Accept a Host-returned auth snapshot; trigger an authoritative refresh if it came from a non-retired mismatched instance. */
  acceptHostAuthSnapshot(auth: ArkmeAuthSnapshot): boolean {
    if (this.setAuth(auth)) return true
    const responseInstanceId = auth.providerInstanceId?.trim() || undefined
    if (responseInstanceId !== undefined && !arkmeSelfPrivacyAuthority.isRetiredProviderInstance(responseInstanceId)) {
      void this.refresh().catch(() => undefined)
    }
    return false
  }

  /** Hydrate initial auth + config from desktop startup bootstrap without overwriting newer live auth state. */
  hydrateBootstrap(auth: ArkmeAuthSnapshot, config?: ArkmeClientConfig): boolean {
    if (this.state.checked || this.state.auth !== undefined || this.inFlight !== undefined) return false
    const responseInstanceId = auth.providerInstanceId?.trim() || undefined
    if (responseInstanceId !== undefined) {
      if (arkmeSelfPrivacyAuthority.isRetiredProviderInstance(responseInstanceId)) return false
      const observed = arkmeSelfPrivacyAuthority.observeProviderInstance(responseInstanceId)
      if (observed.stale) return false
    }
    if (auth.status === 'logged-out' || auth.status === 'expired') {
      resetSelfPrivacyForAuthLogout()
    } else if (auth.status === 'authenticated' && auth.selfPrivacy !== undefined && auth.userId !== undefined) {
      const expectedScope = `${auth.environment}:${String(auth.userId)}`
      if (auth.selfPrivacy.accountScope === expectedScope) {
        reconcileSelfPrivacyHostState(auth.selfPrivacy, { userId: auth.userId })
      }
    }
    this.authGeneration += 1
    this.publish({
      ...this.state,
      auth,
      ...(config === undefined ? {} : { config }),
      checked: true,
      busy: false,
      error: '',
      revision: nextRevision(this.state),
    })
    return true
  }

  /** Restore only a broker-validated same-account display session; Host APIs still authorize every action. */
  restoreWindowSession(auth: ArkmeAuthSnapshot, config?: ArkmeClientConfig): void {
    if (!this.setAuth(auth)) return
    if (config) this.publish({ ...this.state, config, revision: nextRevision(this.state) })
  }

  setError(error: string): void {
    this.publish({ ...this.state, checked: true, busy: false, error, revision: nextRevision(this.state) })
  }

  async refresh(): Promise<ArkmeAuthSnapshot> {
    return await this.runRefresh(0)
  }

  private async runRefresh(attempt: number): Promise<ArkmeAuthSnapshot> {
    const currentInstanceGeneration = arkmeSelfPrivacyAuthority.currentToken().instanceGeneration
    if (this.inFlight !== undefined && this.inFlightInstanceGeneration === currentInstanceGeneration) {
      return await this.inFlight
    }
    const batchId = ++this.refreshSeq
    const isCurrentBatch = () => this.refreshSeq === batchId
    const authGeneration = this.authGeneration
    const privacyToken = arkmeSelfPrivacyAuthority.currentToken()
    this.publish({ ...this.state, busy: true, error: '', revision: nextRevision(this.state) })
    const pending: Promise<ArkmeAuthSnapshot> = Promise.all([
      callArkme<ArkmeAuthSnapshot>('auth.status'),
      callArkme<ArkmeClientConfig>('auth.config'),
    ]).then(async ([auth, config]): Promise<ArkmeAuthSnapshot> => {
      if (!isCurrentBatch()) {
        if (this.inFlight !== undefined) return await this.inFlight
        if (this.state.auth !== undefined) return this.state.auth
        throw new Error('会话状态正在同步，请重试')
      }
      // Verify Host instance ownership before committing login, logout, or client config.
      const responseInstanceId = auth.providerInstanceId?.trim() || undefined
      const currentObserved = arkmeSelfPrivacyAuthority.currentProviderInstanceId()
      let instanceStale = false
      let establishedNewInstance = false
      if (responseInstanceId !== undefined) {
        if (arkmeSelfPrivacyAuthority.isRetiredProviderInstance(responseInstanceId)) {
          instanceStale = true
        } else if (currentObserved !== undefined && responseInstanceId !== currentObserved) {
          const preProbeInstanceGeneration = arkmeSelfPrivacyAuthority.currentToken().instanceGeneration
          try {
            const live = await callArkme<{ instanceId?: string }>('provider.instance')
            if (!isCurrentBatch()) {
              if (this.inFlight !== undefined) return await this.inFlight
              if (this.state.auth !== undefined) return this.state.auth
              throw new Error('会话状态正在同步，请重试')
            }
            const liveId = live?.instanceId?.trim() || undefined
            const movedDuringProbe = arkmeSelfPrivacyAuthority.currentToken().instanceGeneration !== preProbeInstanceGeneration
            if (movedDuringProbe
              || arkmeSelfPrivacyAuthority.isRetiredProviderInstance(responseInstanceId)
              || (liveId !== undefined && arkmeSelfPrivacyAuthority.isRetiredProviderInstance(liveId))) {
              instanceStale = true
            } else if (liveId === responseInstanceId) {
              const switched = resetSelfPrivacyForProviderInstanceChange(responseInstanceId)
              if (switched.stale || arkmeSelfPrivacyAuthority.currentProviderInstanceId() !== responseInstanceId) {
                instanceStale = true
              } else {
                establishedNewInstance = true
              }
            } else {
              if (liveId !== undefined) resetSelfPrivacyForProviderInstanceChange(liveId)
              arkmeSelfPrivacyAuthority.markProviderInstanceRetired(responseInstanceId)
              instanceStale = true
            }
          } catch {
            instanceStale = true
          }
        } else {
          const observed = arkmeSelfPrivacyAuthority.observeProviderInstance(responseInstanceId)
          if (observed.stale) instanceStale = true
        }
      } else if (privacyToken.instanceGeneration !== arkmeSelfPrivacyAuthority.currentToken().instanceGeneration) {
        instanceStale = true
      }
      // Final synchronous commit-time ownership invariant: instance, batch, and retirement check together.
      if (!isCurrentBatch()) {
        if (this.inFlight !== undefined) return await this.inFlight
        if (this.state.auth !== undefined) return this.state.auth
        throw new Error('会话状态正在同步，请重试')
      }
      if (!instanceStale && responseInstanceId !== undefined
        && (arkmeSelfPrivacyAuthority.isRetiredProviderInstance(responseInstanceId)
          || arkmeSelfPrivacyAuthority.currentProviderInstanceId() !== responseInstanceId)) {
        instanceStale = true
      }
      if (instanceStale) {
        if (this.inFlight === pending) {
          this.inFlight = undefined
          this.inFlightInstanceGeneration = undefined
        }
        if (this.inFlight !== undefined) return await this.inFlight
        if (this.authGeneration === authGeneration && attempt < 2) {
          return await this.runRefresh(attempt + 1)
        }
        if (this.state.busy) {
          this.publish({ ...this.state, busy: false, revision: nextRevision(this.state) })
        }
        if (this.state.auth !== undefined) return this.state.auth
        throw new Error('会话状态正在同步，请重试')
      }
      const currentAuth = this.state.auth
      const preservePendingAttempt = !establishedNewInstance
        && (currentAuth?.status === 'pending' || currentAuth?.status === 'cancellation-pending')
        && (auth.status === 'logged-out' || auth.status === 'expired')
      let effectiveAuth = (this.authGeneration === authGeneration || establishedNewInstance) && !preservePendingAttempt
        ? auth
        : currentAuth ?? auth
      if (!['authenticated', 'binding-required'].includes(effectiveAuth.status) && effectiveAuth.cancellationNotice === undefined && currentAuth?.cancellationNotice !== undefined) {
        effectiveAuth = { ...effectiveAuth, cancellationNotice: currentAuth.cancellationNotice }
      }
      if ((effectiveAuth.status === 'logged-out' || effectiveAuth.status === 'expired')
        && (this.authGeneration === authGeneration || establishedNewInstance)) {
        resetSelfPrivacyForAuthLogout()
      } else if (effectiveAuth.status === 'authenticated' && effectiveAuth.selfPrivacy !== undefined) {
        const expectedScope = effectiveAuth.userId !== undefined ? `${effectiveAuth.environment}:${String(effectiveAuth.userId)}` : undefined
        if (expectedScope !== undefined && effectiveAuth.selfPrivacy.accountScope === expectedScope) {
          reconcileSelfPrivacyHostState(effectiveAuth.selfPrivacy, {
            ...(establishedNewInstance ? {} : { expectedToken: privacyToken }),
            userId: effectiveAuth.userId,
          })
        }
      }
      this.publish({
        ...this.state,
        auth: effectiveAuth,
        config,
        checked: true,
        busy: false,
        error: '',
        revision: nextRevision(this.state),
      })
      return effectiveAuth
    }).catch(async error => {
      if (!isCurrentBatch()) {
        if (this.inFlight !== undefined) return await this.inFlight
        if (this.state.auth !== undefined) return this.state.auth
        throw error
      }
      if (privacyToken.instanceGeneration !== arkmeSelfPrivacyAuthority.currentToken().instanceGeneration) {
        if (this.inFlight === pending) {
          this.inFlight = undefined
          this.inFlightInstanceGeneration = undefined
        }
        if (this.inFlight !== undefined) return await this.inFlight
        if (this.authGeneration === authGeneration && attempt < 2) {
          return await this.runRefresh(attempt + 1)
        }
        if (this.state.auth !== undefined) return this.state.auth
      }
      const message = error instanceof Error ? error.message : String(error)
      this.publish({ ...this.state, checked: true, busy: false, error: message, revision: nextRevision(this.state) })
      throw error
    }).finally(() => {
      if (this.inFlight === pending) {
        this.inFlight = undefined
        this.inFlightInstanceGeneration = undefined
      }
    })
    this.inFlight = pending
    this.inFlightInstanceGeneration = privacyToken.instanceGeneration
    return await pending
  }

  private publish(next: ArkmeAuthStoreSnapshot): void {
    if (next.auth === this.state.auth && next.config === this.state.config && next.checked === this.state.checked
      && next.busy === this.state.busy && next.error === this.state.error && next.revision === this.state.revision) return
    this.state = next
    for (const listener of this.listeners) listener()
  }
}

export const arkmeAuthStore = new ArkmeAuthStore()

/** The local Host login is shared by tabs and browsers; reconcile on re-entry. */
export function startArkmeAuthRevalidation(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}
  const refresh = () => { if (document.visibilityState !== 'hidden') void arkmeAuthStore.refresh().catch(() => undefined) }
  window.addEventListener('focus', refresh)
  window.addEventListener('online', refresh)
  document.addEventListener('visibilitychange', refresh)
  return () => {
    window.removeEventListener('focus', refresh)
    window.removeEventListener('online', refresh)
    document.removeEventListener('visibilitychange', refresh)
  }
}
