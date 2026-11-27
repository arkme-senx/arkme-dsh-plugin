export const RECALL_MODES = ['unread_or_10m', 'disabled', '2m'] as const
export type RecallMode = typeof RECALL_MODES[number]

export const RECALL_UNAVAILABLE_CODE = 'recall-unavailable'
export const RECALL_UNAVAILABLE_MESSAGE = '这条消息已无法撤回'

export type RecallTarget = { sourceRef: string } | { conversationRef: string }
export type RecallSnapshotTarget = { sourceRef: string; snapshotRef: string } | { conversationRef: string; messageRef: string }
export type RecallCommand =
  | { action: 'set' | 'propose'; mode: RecallMode; expectedVersion: number; requestUid: string }
  | { action: 'accept' | 'reject'; proposalRef: string }

export interface RecallPolicyEvent {
  mode: RecallMode
  version: number
  createdAtMillis: number
  own: boolean
  status: 'pending' | 'accepted' | 'rejected' | 'applied'
  proposalRef?: string
}

export interface RecallPolicyState {
  mode: RecallMode
  version: number
  /** Team permissions are part of the query response. Chat uses its existing membership projection. */
  canManage?: boolean
  events: RecallPolicyEvent[]
}

export interface RecallSnapshot {
  sentAtMillis: number
  recalledAtMillis: number
  content?: {
    text: string
    durationSeconds?: number
    views?: number
    shares?: number
    device?: string
    batteryPercent?: number
    network?: string
    startedAtMillis?: number
    completedAtMillis?: number
    locationLabel?: string
    backgroundRecorded?: boolean
  }
}
