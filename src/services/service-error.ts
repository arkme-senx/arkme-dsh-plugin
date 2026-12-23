import { ArkmeRequestQueueOverflowError } from '../request-coordinator.js'
import type { ArkmePluginErrorBody } from '../types.js'

export class ArkmePluginError extends Error {
  readonly publishReceipt?: ArkmePluginErrorBody['publishReceipt']
  readonly reason?: string
  readonly upstreamStatus?: number
  readonly retryAfterMillis?: number
  readonly failureKind?: ArkmePluginErrorBody['failureKind']
  readonly retryScope?: ArkmePluginErrorBody['retryScope']
  readonly recovery?: ArkmePluginErrorBody['recovery']
  readonly imageFailures?: ArkmePluginErrorBody['imageFailures']
  /** The owner mutation may have completed, but the caller did not receive a usable acknowledgement. */
  readonly writeOutcomeUnknown?: true
  /** Explicit write phase outcome when the Host knows whether a mutation reached transport or was confirmed absent. */
  readonly writeOutcome?: ArkmePluginErrorBody['writeOutcome']

  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
    readonly httpStatus = 400,
    options?: ErrorOptions & {
      reason?: string
      upstreamStatus?: number
      retryAfterMillis?: number
      writeOutcomeUnknown?: boolean
      writeOutcome?: ArkmePluginErrorBody['writeOutcome']
      publishReceipt?: ArkmePluginErrorBody['publishReceipt']
      failureKind?: ArkmePluginErrorBody['failureKind']
      retryScope?: ArkmePluginErrorBody['retryScope']
      recovery?: ArkmePluginErrorBody['recovery']
      imageFailures?: ArkmePluginErrorBody['imageFailures']
    },
  ) {
    super(message, options)
    this.name = 'ArkmePluginError'
    if (options?.publishReceipt !== undefined) this.publishReceipt = options.publishReceipt
    if (options?.reason !== undefined) this.reason = options.reason
    if (options?.upstreamStatus !== undefined) this.upstreamStatus = options.upstreamStatus
    if (options?.retryAfterMillis !== undefined) this.retryAfterMillis = options.retryAfterMillis
    if (options?.failureKind !== undefined) this.failureKind = options.failureKind
    if (options?.retryScope !== undefined) this.retryScope = options.retryScope
    if (options?.recovery !== undefined) this.recovery = options.recovery
    if (options?.imageFailures !== undefined) this.imageFailures = options.imageFailures
    if (options?.writeOutcomeUnknown === true) this.writeOutcomeUnknown = true
    if (options?.writeOutcome !== undefined) this.writeOutcome = options.writeOutcome
    else if (options?.writeOutcomeUnknown === true) this.writeOutcome = 'unknown'
  }
}

/** Tag a retryable pre-write or receipt-absent Host error so callers know the mutation never landed. */
export function withNotWrittenOutcome(error: unknown, options: { clearUnknown?: boolean } = {}): unknown {
  if (error instanceof ArkmeRequestQueueOverflowError
    || (error instanceof Error && error.name === 'ArkmeRequestQueueOverflowError')) {
    return new ArkmePluginError('arkme-request-queue-full', '发送请求较多，请稍后重试', true, 503, {
      cause: error,
      writeOutcome: 'not_written',
    })
  }
  if (!(error instanceof ArkmePluginError)) return error
  if (!options.clearUnknown && (error.writeOutcomeUnknown === true || error.writeOutcome === 'unknown')) return error
  if (error.writeOutcome === 'not_written' && error.writeOutcomeUnknown !== true) return error
  if (!error.retryable && !options.clearUnknown) return error
  if (!error.retryable && error.writeOutcomeUnknown !== true) return error
  return new ArkmePluginError(error.code, error.message, error.retryable, error.httpStatus, {
    cause: error,
    writeOutcome: 'not_written',
    ...(error.reason === undefined ? {} : { reason: error.reason }),
    ...(error.upstreamStatus === undefined ? {} : { upstreamStatus: error.upstreamStatus }),
    ...(error.retryAfterMillis === undefined ? {} : { retryAfterMillis: error.retryAfterMillis }),
    ...(error.failureKind === undefined ? {} : { failureKind: error.failureKind }),
    ...(error.retryScope === undefined ? {} : { retryScope: error.retryScope }),
    ...(error.recovery === undefined ? {} : { recovery: error.recovery }),
    ...(error.imageFailures === undefined ? {} : { imageFailures: error.imageFailures }),
    ...(error.publishReceipt === undefined ? {} : { publishReceipt: error.publishReceipt }),
  })
}

/** Only a missing route establishes that an optional backend capability is absent. */
export function isBackendRouteUnavailable(error: unknown): boolean {
  return error instanceof ArkmePluginError && [404, 405].includes(error.upstreamStatus ?? 0)
}
