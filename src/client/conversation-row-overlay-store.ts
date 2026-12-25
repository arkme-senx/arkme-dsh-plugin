export interface ConversationRowReactionMenuRequest {
  scope: string
  occurrenceKey: string
  toggle?: boolean
}

export interface ConversationRowOverlaySnapshot {
  highlightedTargetUid: string
  recordReeditHighlightUid: string
  highlightBackdropKey: number
  transientReactionHighlight: boolean
  reactionMenuRequest: ConversationRowReactionMenuRequest | undefined
  worldDetailTimelineRecordRef: string | undefined
  retryingFileTasks: ReadonlySet<string>
  uncertainSendSnapshotUids: ReadonlySet<string>
  reconcilingUncertainUids: ReadonlySet<string>
}

const EMPTY_SET: ReadonlySet<string> = new Set()

const INITIAL_OVERLAY_SNAPSHOT: ConversationRowOverlaySnapshot = {
  highlightedTargetUid: '',
  recordReeditHighlightUid: '',
  highlightBackdropKey: 0,
  transientReactionHighlight: false,
  reactionMenuRequest: undefined,
  worldDetailTimelineRecordRef: undefined,
  retryingFileTasks: EMPTY_SET,
  uncertainSendSnapshotUids: EMPTY_SET,
  reconcilingUncertainUids: EMPTY_SET,
}

function sameReactionMenuRequest(
  left: ConversationRowReactionMenuRequest | undefined,
  right: ConversationRowReactionMenuRequest | undefined,
): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  return left.scope === right.scope
    && left.occurrenceKey === right.occurrenceKey
    && left.toggle === right.toggle
}

/**
 * Lightweight projection bridge for row-scoped transient UI state (highlights,
 * open reaction menu, selected world detail, per-row retry/reconcile status).
 * Each rendered row subscribes with a primitive/narrow selector so toggling an
 * overlay on one row never invalidates `renderRow` or re-renders sibling rows
 * inside `WindowedTimelineRows`.
 */
export class ConversationRowOverlayStore {
  private snapshot: ConversationRowOverlaySnapshot = INITIAL_OVERLAY_SNAPSHOT
  private readonly listeners = new Set<() => void>()

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getSnapshot = (): ConversationRowOverlaySnapshot => this.snapshot

  update(next: ConversationRowOverlaySnapshot): void {
    const prev = this.snapshot
    if (
      prev.highlightedTargetUid === next.highlightedTargetUid
      && prev.recordReeditHighlightUid === next.recordReeditHighlightUid
      && prev.highlightBackdropKey === next.highlightBackdropKey
      && prev.transientReactionHighlight === next.transientReactionHighlight
      && sameReactionMenuRequest(prev.reactionMenuRequest, next.reactionMenuRequest)
      && prev.worldDetailTimelineRecordRef === next.worldDetailTimelineRecordRef
      && prev.retryingFileTasks === next.retryingFileTasks
      && prev.uncertainSendSnapshotUids === next.uncertainSendSnapshotUids
      && prev.reconcilingUncertainUids === next.reconcilingUncertainUids
    ) {
      return
    }
    this.snapshot = next
    for (const listener of [...this.listeners]) {
      listener()
    }
  }
}
