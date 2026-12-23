// PARITY_SPEC: docs/feature-parity/desktop-home-modal-and-execution-modes.md
export interface HomeArkoWindowCandidateMessage {
  readonly id: string
  readonly messageId?: number | undefined
  readonly role: 'user' | 'assistant' | 'divider'
  readonly status: 'sending' | 'done' | 'error'
  readonly runUid?: string | undefined
  readonly runStatus?: string | undefined
}

/**
 * Clock-skew-immune baseline window matching iOS `HomeArkoSheetWindow` (v20).
 * Anchors the Home modal conversation view by pre-send baseline message IDs,
 * max server message ID, and accepted turn local/client identities — never local `Date.now()`.
 */
export interface HomeArkoSheetWindow {
  readonly baselineMessageIds: ReadonlySet<string>
  readonly baselineMaxServerMessageId: number
  readonly localMessageIds: ReadonlySet<string>
  readonly acceptedTurnUids: ReadonlySet<string>
}

export type HomeArkoSheetState =
  | { readonly phase: 'closed'; readonly window?: undefined }
  | { readonly phase: 'open'; readonly window: HomeArkoSheetWindow }
  | { readonly phase: 'minimized'; readonly window: HomeArkoSheetWindow }

export type HomeArkoRoundPhase =
  | 'idle'
  | 'in_flight'
  | 'awaiting_confirmation'
  | 'interrupted'
  | 'completed'

export function createHomeArkoSheetWindow(
  existingMessages: readonly HomeArkoWindowCandidateMessage[],
  turnIdentity?: {
    readonly clientTurnUid?: string | undefined
    readonly localUserMessageId?: string | undefined
    readonly localAssistantMessageId?: string | undefined
  },
): HomeArkoSheetWindow {
  const baselineMessageIds = new Set<string>()
  let baselineMaxServerMessageId = 0
  for (const msg of existingMessages) {
    baselineMessageIds.add(msg.id)
    if (msg.messageId !== undefined && Number.isSafeInteger(msg.messageId) && msg.messageId > baselineMaxServerMessageId) {
      baselineMaxServerMessageId = msg.messageId
    }
  }
  const localMessageIds = new Set<string>()
  if (turnIdentity?.localUserMessageId) localMessageIds.add(turnIdentity.localUserMessageId)
  if (turnIdentity?.localAssistantMessageId) localMessageIds.add(turnIdentity.localAssistantMessageId)
  const acceptedTurnUids = new Set<string>()
  if (turnIdentity?.clientTurnUid) acceptedTurnUids.add(turnIdentity.clientTurnUid)
  return {
    baselineMessageIds,
    baselineMaxServerMessageId,
    localMessageIds,
    acceptedTurnUids,
  }
}

export function extendHomeArkoSheetWindow(
  current: HomeArkoSheetWindow | undefined,
  existingMessages: readonly HomeArkoWindowCandidateMessage[],
  turnIdentity: {
    readonly clientTurnUid?: string | undefined
    readonly localUserMessageId?: string | undefined
    readonly localAssistantMessageId?: string | undefined
  },
): HomeArkoSheetWindow {
  if (!current) return createHomeArkoSheetWindow(existingMessages, turnIdentity)
  const localMessageIds = new Set(current.localMessageIds)
  if (turnIdentity.localUserMessageId) localMessageIds.add(turnIdentity.localUserMessageId)
  if (turnIdentity.localAssistantMessageId) localMessageIds.add(turnIdentity.localAssistantMessageId)
  const acceptedTurnUids = new Set(current.acceptedTurnUids)
  if (turnIdentity.clientTurnUid) acceptedTurnUids.add(turnIdentity.clientTurnUid)
  return {
    baselineMessageIds: current.baselineMessageIds,
    baselineMaxServerMessageId: current.baselineMaxServerMessageId,
    localMessageIds,
    acceptedTurnUids,
  }
}

/**
 * Rebuilds a baseline window when recovering an active turn (e.g. returning to Home
 * and clicking the floating live task strip), explicitly excluding the active turn's
 * assistant message and preceding user message so the live reply is never swallowed.
 */
export function startRecoveringCurrentTurnWindow(
  messages: readonly HomeArkoWindowCandidateMessage[],
  activeAssistantMsgId?: number | undefined,
  activeRunUid?: string | undefined,
  pendingLocalIds?: readonly string[],
): HomeArkoSheetWindow {
  const excludedIndices = new Set<number>()
  const pendingSet = new Set(pendingLocalIds ?? [])
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    const matchesActive = (activeAssistantMsgId !== undefined && msg.messageId === activeAssistantMsgId)
      || (activeRunUid !== undefined && activeRunUid !== '' && msg.runUid === activeRunUid)
      || pendingSet.has(msg.id)
      || (excludedIndices.size === 0 && msg.role === 'assistant' && msg.status === 'sending')
    if (matchesActive) {
      excludedIndices.add(i)
      if (msg.role === 'assistant' && i > 0 && messages[i - 1]?.role === 'user') {
        excludedIndices.add(i - 1)
      }
    }
  }
  const baselineMessageIds = new Set<string>()
  let baselineMaxServerMessageId = 0
  messages.forEach((msg, index) => {
    if (excludedIndices.has(index)) return
    baselineMessageIds.add(msg.id)
    if (msg.messageId !== undefined && Number.isSafeInteger(msg.messageId) && msg.messageId > baselineMaxServerMessageId) {
      baselineMaxServerMessageId = msg.messageId
    }
  })
  return {
    baselineMessageIds,
    baselineMaxServerMessageId,
    localMessageIds: pendingSet,
    acceptedTurnUids: new Set(),
  }
}

export function homeArkoSheetWindowContainsMessage(
  window: HomeArkoSheetWindow | undefined,
  message: HomeArkoWindowCandidateMessage,
): boolean {
  if (!window) return false
  if (window.localMessageIds.has(message.id)) return true
  if (window.baselineMessageIds.has(message.id)) return false
  if (message.messageId !== undefined && Number.isSafeInteger(message.messageId)) {
    return message.messageId > window.baselineMaxServerMessageId
  }
  return message.status === 'sending' || message.status === 'error'
}

export function evaluateHomeArkoRoundPhase(input: {
  readonly windowMessages: readonly HomeArkoWindowCandidateMessage[]
  readonly sending: boolean
  readonly activeRun: boolean
  readonly hasPendingTurn: boolean
  readonly awaitingClientConfirmation: boolean
  readonly activeDelegatedWorkroomRunning?: boolean
  readonly activeDelegatedWorkroomWaitingUser?: boolean
}): HomeArkoRoundPhase {
  if (input.awaitingClientConfirmation || input.activeDelegatedWorkroomWaitingUser) {
    return 'awaiting_confirmation'
  }
  if (input.sending || input.activeRun || input.activeDelegatedWorkroomRunning) {
    return 'in_flight'
  }
  const lastAssistant = [...input.windowMessages].reverse().find(msg => msg.role === 'assistant')
  if (lastAssistant?.status === 'error' || lastAssistant?.runStatus === 'failed') {
    return 'interrupted'
  }
  if (input.hasPendingTurn) {
    return lastAssistant === undefined ? 'in_flight' : 'interrupted'
  }
  if (lastAssistant?.status === 'sending') {
    return 'in_flight'
  }
  if (input.windowMessages.length > 0) {
    return 'completed'
  }
  return 'idle'
}
