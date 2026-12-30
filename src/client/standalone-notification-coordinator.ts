import { arkmeAuthStore, type ArkmeAuthStore } from './auth-store.js'
import {
  arkmeDesktopNotifications,
  type ArkmeDesktopNotificationActivation,
  type ArkmeDesktopNotificationActivationOutcome,
  type ArkmeWorkBuddyNotificationActivation,
} from './desktop-notification-runtime.js'
import { clearNavigationSelectedSource } from './navigation-cache.js'
import {
  arkmeNotificationActivation,
  type ArkmeNotificationActivationSnapshot,
  type ArkmeNotificationActivationStore,
} from './notification-activation-store.js'
import { arkmeUi } from './ui-controller.js'
import type { ArkmeSourceItem } from '../types.js'

const WORKBUDDY_AUTHORIZATION_OPEN_EVENT = 'arkme:workbuddy-authorization-open'

export interface StandaloneNotificationWorkspaceBridge {
  resolveStandaloneNotificationSource(
    activation: ArkmeDesktopNotificationActivation,
    signal: AbortSignal,
  ): Promise<{ source?: ArkmeSourceItem; lookup: 'cache' | 'page' | 'miss' }>
  commitResolvedNotificationSource(source: ArkmeSourceItem): void
}

type NotificationRuntimePort = Pick<typeof arkmeDesktopNotifications, 'onActivated' | 'completeActivationV2'>

export interface StandaloneNotificationCoordinator {
  start(): () => void
  cancelPendingAndFail(): Promise<void>
  recoverToHome(options?: { userId?: number; storage?: Storage }): Promise<void>
}

export function createStandaloneNotificationCoordinator(options: {
  loadWorkspace: () => Promise<StandaloneNotificationWorkspaceBridge>
  notifications?: NotificationRuntimePort
  activationStore?: ArkmeNotificationActivationStore
  authStore?: Pick<ArkmeAuthStore, 'getSnapshot'>
  ui?: typeof arkmeUi
  storage?: Storage
  dispatchEvent?: (event: Event) => boolean
}): StandaloneNotificationCoordinator {
  const notifications = options.notifications ?? arkmeDesktopNotifications
  const activationStore = options.activationStore ?? arkmeNotificationActivation
  const authStore = options.authStore ?? arkmeAuthStore
  const ui = options.ui ?? arkmeUi
  const dispatchEvent = options.dispatchEvent ?? (event => document.dispatchEvent(event))

  let active = false
  let generation = 0
  let resolving: {
    activation: ArkmeDesktopNotificationActivation
    controller: AbortController
    generation: number
  } | undefined

  const currentAccountScope = (): string | undefined => {
    const auth = authStore.getSnapshot().auth
    return auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : undefined
  }

  const complete = (
    activation: ArkmeDesktopNotificationActivation,
    outcome: ArkmeDesktopNotificationActivationOutcome,
  ): Promise<void> => {
    if (activation.activationId === undefined) return Promise.resolve()
    return notifications.completeActivationV2(activation.activationId, outcome)
  }

  const completeDisplaced = (displaced: ArkmeNotificationActivationSnapshot | undefined): void => {
    if (displaced?.source === undefined) return
    void complete({
      ...(displaced.activationId === undefined ? {} : { activationId: displaced.activationId }),
      sourceRef: displaced.source.sourceRef,
      ...(displaced.source.sourceKey === undefined ? {} : { sourceKey: displaced.source.sourceKey }),
    }, 'superseded')
  }

  const cancelPendingAndFail = (): Promise<void> => {
    generation += 1
    const completions: Array<Promise<void>> = []

    if (resolving !== undefined) {
      const current = resolving
      resolving = undefined
      current.controller.abort()
      completions.push(complete(current.activation, 'failed'))
    }

    const pending = activationStore.getSnapshot()
    if (pending.source !== undefined) {
      activationStore.consume(pending.revision)
      if (pending.activationId !== undefined) {
        completions.push(notifications.completeActivationV2(pending.activationId, 'failed'))
      }
    }

    return completions.length === 0
      ? Promise.resolve()
      : Promise.all(completions).then(() => undefined)
  }

  const recoverToHome = (recoveryOptions?: { userId?: number; storage?: Storage }): Promise<void> => {
    const auth = authStore.getSnapshot().auth
    const userId = recoveryOptions?.userId ?? (auth?.status === 'authenticated' ? auth.userId : undefined)
    const storage = recoveryOptions?.storage ?? options.storage
    clearNavigationSelectedSource({
      ...(userId !== undefined ? { userId } : {}),
      ...(storage !== undefined ? { storage } : {}),
    })

    const searchRevision = ui.getSnapshot().searchTarget?.revision
    if (searchRevision !== undefined) ui.consumeSearchTarget(searchRevision)

    const completion = cancelPendingAndFail()
    ui.showArkoHome({ resetVisit: true })
    return completion
  }

  const handleActivation = (
    activation: ArkmeDesktopNotificationActivation | ArkmeWorkBuddyNotificationActivation,
  ): void => {
    if (activation.kind === 'workbuddy-grant') {
      const current = activation.accountScope === currentAccountScope()
      if (current) {
        dispatchEvent(new CustomEvent(WORKBUDDY_AUTHORIZATION_OPEN_EVENT, {
          detail: { accountScope: activation.accountScope, grantId: activation.grantId },
        }))
      }
      void notifications.completeActivationV2(activation.activationId, current ? 'resolved' : 'not-found')
      return
    }

    if (resolving !== undefined) {
      const previous = resolving
      resolving = undefined
      previous.controller.abort()
      void complete(previous.activation, 'superseded')
    }

    const request = new AbortController()
    const opGeneration = ++generation
    resolving = { activation, controller: request, generation: opGeneration }

    void options.loadWorkspace().then(async bridge => {
      if (!active || generation !== opGeneration || resolving?.controller !== request) return
      const result = await bridge.resolveStandaloneNotificationSource(activation, request.signal)
      if (!active || generation !== opGeneration || resolving?.controller !== request) return
      if (result.source === undefined) {
        resolving = undefined
        void complete(activation, 'not-found')
        return
      }
      bridge.commitResolvedNotificationSource(result.source)
      completeDisplaced(activationStore.publish(activation.activationId, result.source))
      resolving = undefined
    }).catch(() => {
      if (!active || generation !== opGeneration || resolving?.controller !== request) return
      resolving = undefined
      void complete(activation, request.signal.aborted ? 'superseded' : 'failed')
    })
  }

  const start = (): (() => void) => {
    active = true
    const stopActivation = notifications.onActivated(handleActivation)
    return () => {
      active = false
      generation += 1
      if (resolving !== undefined) {
        resolving.controller.abort()
        resolving = undefined
      }
      stopActivation()
    }
  }

  return { start, cancelPendingAndFail, recoverToHome }
}
