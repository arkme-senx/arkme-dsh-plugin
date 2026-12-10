import type { TeamConversation } from '../team-app-contract.js'

const DEFAULT_RETRY_DELAYS_MS = [2_000, 5_000] as const
const MAX_TRACKED_TUPLES = 200

export function teamPreviewRetryTuple(conversation: Pick<TeamConversation, 'key' | 'lastSeq' | 'revision'>): string {
  return `${conversation.key}:${conversation.lastSeq}:${conversation.revision}`
}

/**
 * Only transient unavailable previews on non-empty conversations are eligible for
 * bounded self-healing retries. Authoritative terminal/privacy states never retry.
 */
export function isRetryableUnavailableTeamPreview(
  conversation: Pick<
    TeamConversation,
    'lastSeq' | 'preview' | 'recalledPreview' | 'latestPreviewState' | 'worldAlertPreview'
  >,
): boolean {
  if (conversation.lastSeq <= 0) return false
  if (conversation.latestPreviewState === 'confirmed_empty') return false
  if (conversation.recalledPreview !== undefined) return false
  if (conversation.worldAlertPreview) return false
  const preview = conversation.preview
  if (!preview) return false
  if (preview.status.trim().toLowerCase() !== 'unavailable') return false
  return preview.retryable !== false
}

/**
 * Single-flight bounded backoff scheduler for transient unavailable team previews.
 * Guarantees at most one active timer and bounded per-(key, lastSeq, revision) attempts.
 */
export class TeamPreviewRetryScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly attempts = new Map<string, number>()
  private readonly delaysMs: readonly number[]
  private readonly isVisible: () => boolean

  constructor(options?: { delaysMs?: readonly number[]; isVisible?: () => boolean }) {
    this.delaysMs = options?.delaysMs?.length ? options.delaysMs : DEFAULT_RETRY_DELAYS_MS
    this.isVisible = options?.isVisible ?? (() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
  }

  reconcile(conversations: readonly TeamConversation[], onRetry: () => void): void {
    const eligibleTuples: string[] = []
    const recoveredKeys = new Set<string>()
    for (const conversation of conversations) {
      if (isRetryableUnavailableTeamPreview(conversation)) {
        const tuple = teamPreviewRetryTuple(conversation)
        const count = this.attempts.get(tuple) ?? 0
        if (count < this.delaysMs.length) eligibleTuples.push(tuple)
      } else {
        recoveredKeys.add(conversation.key)
      }
    }
    if (recoveredKeys.size > 0 && this.attempts.size > 0) {
      for (const tuple of this.attempts.keys()) {
        const key = tuple.slice(0, tuple.lastIndexOf(':', tuple.lastIndexOf(':') - 1))
        if (recoveredKeys.has(key)) this.attempts.delete(tuple)
      }
    }
    if (eligibleTuples.length === 0) {
      this.cancel()
      return
    }
    if (this.timer !== undefined) return

    let minAttempt = this.delaysMs.length
    for (const tuple of eligibleTuples) {
      const count = this.attempts.get(tuple) ?? 0
      if (count < minAttempt) minAttempt = count
    }
    const delayMs = this.delaysMs[minAttempt] ?? this.delaysMs[this.delaysMs.length - 1]!
    const scheduledTuples = [...new Set(eligibleTuples)]
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.isVisible()) return
      for (const tuple of scheduledTuples) {
        const nextCount = (this.attempts.get(tuple) ?? 0) + 1
        this.attempts.delete(tuple)
        this.attempts.set(tuple, nextCount)
        while (this.attempts.size > MAX_TRACKED_TUPLES) {
          this.attempts.delete(this.attempts.keys().next().value!)
        }
      }
      onRetry()
    }, delayMs)
  }

  cancel(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  reset(): void {
    this.cancel()
    this.attempts.clear()
  }
}
