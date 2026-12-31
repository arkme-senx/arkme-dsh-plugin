// PARITY_SPEC: docs/feature-parity/chat-display-order-inversion.md

export interface NewerTailExhaustedState {
  readonly sourceKey: string
  readonly windowRevision: number
  readonly sequence: number
}

export interface NewerTailCatchupMark {
  readonly sourceKey: string
  readonly windowRevision: number
  readonly sequence: number
}

export interface AroundOriginProtectState {
  readonly sourceKey: string
  readonly windowRevision: number
}

export function isNewerTailExhaustedForSequence(
  state: NewerTailExhaustedState | undefined,
  sourceKey: string,
  windowRevision: number,
  knownLatestSequence: number,
): boolean {
  return state !== undefined
    && state.sourceKey === sourceKey
    && state.windowRevision === windowRevision
    && knownLatestSequence > 0
    && knownLatestSequence <= state.sequence
}

export function isAroundOriginProtected(
  state: AroundOriginProtectState | undefined,
  sourceKey: string,
  windowRevision: number,
): boolean {
  return state !== undefined
    && state.sourceKey === sourceKey
    && state.windowRevision === windowRevision
}

/**
 * Decides whether an authoritative latest-direction timeline read proves that
 * `latestAfterRead` cannot be reached via `mode="newer"` (e.g. an inverted older
 * `display_order_at` message, a historical card, or a deleted/unapproved tail).
 *
 * Safety invariants:
 * - Never latches on `mode="around"` windows or windows promoted from `around`
 *   until they genuinely catch up (`latestAfterRead <= unifiedMessageSequence`)
 *   or are explicitly replaced via fresh `initial` / `return-to-latest`.
 * - On `direction === 'newer'`, requires true zero sequence progress
 *   (`unifiedMessageSequence <= previousMessageSequence`) and allows one 250ms
 *   catchup refresh first to tolerate transient propagation lag.
 * - Automatically invalidates as soon as `knownLatestSequence > exhausted.sequence`
 *   so newly arriving messages resume normal `newer` fetching immediately.
 */
export function resolveNextNewerTailExhaustedState(params: {
  readonly sourceIsChat: boolean
  readonly sourceKey: string
  readonly windowRevision: number
  readonly previousWindowRevision: number
  readonly mode: 'latest' | 'around'
  readonly previousMode: 'latest' | 'around' | undefined
  readonly direction: 'initial' | 'older' | 'newer' | 'refresh'
  readonly intent: string
  readonly hasNewerCursor: boolean
  readonly authoritativeRead: boolean
  readonly unifiedComplete: boolean
  readonly messagesStatus: string | undefined
  readonly newerHasMore: boolean
  readonly latestAfterRead: number
  readonly unifiedMessageSequence: number
  readonly previousMessageSequence: number
  readonly priorCatchup: NewerTailCatchupMark | undefined
  readonly currentExhausted: NewerTailExhaustedState | undefined
  readonly currentAroundOriginProtect: AroundOriginProtectState | undefined
}): {
  readonly exhausted: NewerTailExhaustedState | undefined
  readonly shouldScheduleCatchup: boolean
  readonly nextAroundOriginProtect: AroundOriginProtectState | undefined
} {
  const {
    sourceIsChat,
    sourceKey,
    windowRevision,
    previousWindowRevision,
    mode,
    previousMode,
    direction,
    intent,
    hasNewerCursor,
    authoritativeRead,
    unifiedComplete,
    messagesStatus,
    newerHasMore,
    latestAfterRead,
    unifiedMessageSequence,
    previousMessageSequence,
    priorCatchup,
    currentExhausted,
    currentAroundOriginProtect,
  } = params

  if (!sourceIsChat || mode !== 'latest') {
    return { exhausted: undefined, shouldScheduleCatchup: false, nextAroundOriginProtect: undefined }
  }

  const wasAroundProtected = isAroundOriginProtected(currentAroundOriginProtect, sourceKey, previousWindowRevision)
    || isAroundOriginProtected(currentAroundOriginProtect, sourceKey, windowRevision)
  const promotedFromAround = previousMode === 'around' && direction === 'newer'
  const explicitLatestReset = direction === 'initial' || intent === 'return-to-latest'

  // Once the window catches up to `latestAfterRead`, clear both exhaustion and any around-origin protection.
  if (latestAfterRead <= unifiedMessageSequence) {
    return { exhausted: undefined, shouldScheduleCatchup: false, nextAroundOriginProtect: undefined }
  }

  const nextAroundOriginProtect: AroundOriginProtectState | undefined = explicitLatestReset
    ? undefined
    : (wasAroundProtected || promotedFromAround)
      ? { sourceKey, windowRevision }
      : undefined

  // Scrolling upward (older) does not alter the already-verified latest display tail.
  if (direction === 'older') {
    const preserved = isNewerTailExhaustedForSequence(currentExhausted, sourceKey, windowRevision, latestAfterRead)
      ? currentExhausted
      : undefined
    return { exhausted: preserved, shouldScheduleCatchup: false, nextAroundOriginProtect }
  }

  if (!authoritativeRead || !unifiedComplete || messagesStatus !== 'ready' || newerHasMore) {
    return { exhausted: undefined, shouldScheduleCatchup: false, nextAroundOriginProtect }
  }

  const catchupAlreadyCovered = priorCatchup?.sourceKey === sourceKey
    && (priorCatchup.windowRevision === previousWindowRevision || priorCatchup.windowRevision === windowRevision)
    && priorCatchup.sequence >= latestAfterRead

  if (direction === 'newer') {
    if (intent === 'newer-refresh' && hasNewerCursor) {
      return { exhausted: undefined, shouldScheduleCatchup: false, nextAroundOriginProtect }
    }
    const zeroProgress = unifiedMessageSequence <= previousMessageSequence
    if (!catchupAlreadyCovered) {
      return { exhausted: undefined, shouldScheduleCatchup: true, nextAroundOriginProtect }
    }
    if (!zeroProgress) {
      return { exhausted: undefined, shouldScheduleCatchup: true, nextAroundOriginProtect }
    }
    if (nextAroundOriginProtect !== undefined) {
      return { exhausted: undefined, shouldScheduleCatchup: false, nextAroundOriginProtect }
    }
    return {
      exhausted: { sourceKey, windowRevision, sequence: latestAfterRead },
      shouldScheduleCatchup: false,
      nextAroundOriginProtect: undefined,
    }
  }

  if (direction === 'refresh') {
    if (nextAroundOriginProtect !== undefined) {
      return { exhausted: undefined, shouldScheduleCatchup: false, nextAroundOriginProtect }
    }
    const previouslyExhausted = currentExhausted !== undefined
      && currentExhausted.sourceKey === sourceKey
      && currentExhausted.sequence >= latestAfterRead
    if (catchupAlreadyCovered || previouslyExhausted) {
      return {
        exhausted: { sourceKey, windowRevision, sequence: latestAfterRead },
        shouldScheduleCatchup: false,
        nextAroundOriginProtect: undefined,
      }
    }
  }

  return { exhausted: undefined, shouldScheduleCatchup: false, nextAroundOriginProtect }
}

/**
 * Unconditionally validates read-boundary coverage before absorbing an exhausted
 * tail sequence on a complete latest-direction window. Does not rely on
 * `unreadFallbackGuard` presence: requires the loaded message window to span the
 * confirmed read boundary (`minLoaded <= confirmedRead + 1 && maxLoaded >= confirmedRead`,
 * or `confirmedRead === 0 && !olderHasMore`) so unviewed unread gaps can never be skipped.
 */
export function canAbsorbExhaustedTailReadSequence(params: {
  readonly readLoadedTail: boolean
  readonly timelineMode: 'latest' | 'around'
  readonly tailExhaustedForKnownLatest: boolean
  readonly exhaustedSequence: number | undefined
  readonly unreadFallbackHasGap: boolean
  readonly confirmedReadSequence: number | undefined
  readonly olderHasMore: boolean
  readonly loadedMessageSequences: readonly number[]
}): number {
  const {
    readLoadedTail,
    timelineMode,
    tailExhaustedForKnownLatest,
    exhaustedSequence,
    unreadFallbackHasGap,
    confirmedReadSequence,
    olderHasMore,
    loadedMessageSequences,
  } = params
  if (!readLoadedTail || timelineMode === 'around' || !tailExhaustedForKnownLatest
    || exhaustedSequence === undefined || exhaustedSequence <= 0
    || unreadFallbackHasGap || confirmedReadSequence === undefined) {
    return 0
  }
  let minLoaded = Number.POSITIVE_INFINITY
  let maxLoaded = 0
  for (const seq of loadedMessageSequences) {
    if (Number.isSafeInteger(seq) && seq > 0) {
      if (seq < minLoaded) minLoaded = seq
      if (seq > maxLoaded) maxLoaded = seq
    }
  }
  if (maxLoaded <= 0 || exhaustedSequence <= maxLoaded) return 0
  const coversReadBoundary = (confirmedReadSequence === 0 && !olderHasMore)
    || (confirmedReadSequence > 0 && minLoaded <= confirmedReadSequence + 1 && maxLoaded >= confirmedReadSequence)
  return coversReadBoundary ? exhaustedSequence : 0
}
