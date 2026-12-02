// PARITY_SPEC: docs/feature-parity/arko-companion-thought.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
/** Existing private-record and companion chat thoughts. Reading never starts an AI generation. */
export interface ArkmeRecordThought {
  replyTargetRef?: string
  id: string
  recordUid: string
  content: string
  biz: 1 | 2
  /** Chat projections use the current protocol, normalized at the Host boundary. */
  scene?: 1 | 2 | 3 | 4 | 5
  visibility?: 'user' | 'members'
  status?: 'generating' | 'ready' | 'failed' | 'invalidated'
  generation?: number
  /** Phase 3 earbud auto-read TTS metadata. */
  speechMood?: string
  speechLead?: string
}

export interface ArkmeRecordThoughts {
  accountScope: string
  items: ArkmeRecordThought[]
}

export interface ArkmeThoughtStreamUpdate {
  recordUid: string
  streamId: string
  biz: 1 | 2
  delta: string
  contentBytes: number
  phase: 'generating' | 'ready' | 'failed'
}
