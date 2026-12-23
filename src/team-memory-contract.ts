// PARITY_SPEC: docs/feature-parity/team-memory-phase2a.md
export type TeamMemoryDimension =
  | 'decision'
  | 'rule_glossary'
  | 'ownership_map'
  | 'key_event_retro'
  | 'open_commitment'

export type TeamMemoryScene = 'company' | 'family' | 'class' | 'circle'
export type TeamMemoryStatus = 'active' | 'pending_confirm' | 'superseded' | 'corrected' | 'deleted'
export type TeamMemoryDecisionGrade = 'proposed' | 'ratified'
export type TeamMemorySourceKind = 'docs' | 'group_chat' | 'audio_archive' | 'manual' | 'miniapp'

export interface TeamMemoryEvidenceRef {
  sourceKind: TeamMemorySourceKind | string
  sourceId?: string
  containerRef?: string
  sourceTitle?: string
  sourceUrl?: string
  quote?: string
  speakerUserId?: number | string
  speakerName?: string
  eventAt?: number
  sourceVersion?: number
}

export interface TeamMemoryFact {
  memoryId: string
  compartmentId: string
  compartmentKind: string
  dimension: TeamMemoryDimension
  decisionGrade?: TeamMemoryDecisionGrade | string
  status: TeamMemoryStatus | string
  fact: string
  topic?: string
  value?: string
  ownerDisplayName?: string
  sensitive?: boolean
  sourceKind: TeamMemorySourceKind | string
  sourceId?: string
  containerRef?: string
  evidenceRefs: TeamMemoryEvidenceRef[]
  eventAt?: number
  createdBy?: number | string
  createdByName?: string
  confirmedBy?: number | string
  confirmedAt?: number
  version: number
  createdAt: number
  updatedAt: number
}

export interface TeamMemoryListResult {
  teamName: string
  teamScene: TeamMemoryScene
  compartmentId: string
  role: number
  canManage: boolean
  canConfirm: boolean
  membershipRevision: number
  activeCount: number
  pendingCount: number
  total: number
  items: TeamMemoryFact[]
}

export interface TeamMemorySearchHit {
  teamName: string
  teamJotmoId?: string
  score: number
  fact: TeamMemoryFact
}

export interface TeamMemorySearchResult {
  teamName: string
  compartmentId: string
  membershipRevision: number
  items: TeamMemorySearchHit[]
}

export interface TeamMemoryOptedInGroup {
  groupUid: string
  groupTitle?: string
  enabled: boolean
  historyWindowDays?: number
  updatedAt?: number
}

export interface TeamMemorySourceConfig {
  teamScene: TeamMemoryScene
  docsAutoSyncEnabled: boolean
  optedInGroups: TeamMemoryOptedInGroup[]
  lastDocsColdScanAt?: number
  docsScanJobId?: string
  updatedAt?: number
}

export interface TeamMemoryCandidateGroup {
  groupUid: string
  title: string
  isOwnerTeam: boolean
}

export interface TeamMemorySourcesSnapshot {
  config: TeamMemorySourceConfig
  candidateGroups: TeamMemoryCandidateGroup[]
  candidateGroupsError?: string
  canManage?: boolean
  canConfirm?: boolean
}

export interface TeamMemoryScanDocsResult {
  jobId: string
  status: string
}

export interface TeamMemoryAudioPreviewLine {
  index: number
  startMs: number
  endMs: number
  speakerId?: string
  speakerLabel?: string
  text: string
  autoRedacted: boolean
  redactReasons: string[]
}

export interface TeamMemoryAudioPreview {
  sessionId: string
  title: string
  previewHash?: string
  totalLines: number
  autoRedactedCount: number
  lines: TeamMemoryAudioPreviewLine[]
}

export interface TeamMemoryAudioArchiveResult {
  archiveUid: string
  compartmentId: string
  keptLines: number
  strippedLines: number
}

export type TeamMemoryRequest = { accountKey: string } & (
  | {
      action: 'list'
      teamRef: string
      status?: 'active' | 'pending_confirm'
      dimension?: TeamMemoryDimension | ''
      keyword?: string
      limit?: number
      offset?: number
    }
  | {
      action: 'create'
      teamRef: string
      dimension: TeamMemoryDimension
      fact: string
      topic?: string
      value?: string
      ownerDisplayName?: string
      ratified?: boolean
      sourceTitle?: string
      sourceUrl?: string
    }
  | {
      action: 'confirm'
      teamRef: string
      memoryId: string
      fact?: string
      dimension?: TeamMemoryDimension
      ratify?: boolean
      expectedVersion?: number
    }
  | {
      action: 'edit'
      teamRef: string
      memoryId: string
      fact?: string
      dimension?: TeamMemoryDimension
      topic?: string
      value?: string
      ownerDisplayName?: string
      expectedVersion?: number
    }
  | {
      action: 'delete'
      teamRef: string
      memoryId: string
      expectedVersion?: number
    }
  | {
      action: 'search'
      teamRef: string
      query: string
      topK?: number
      dimensions?: TeamMemoryDimension[]
    }
  | {
      action: 'sources-get'
      teamRef: string
    }
  | {
      action: 'sources-update'
      teamRef: string
      teamScene?: TeamMemoryScene
      docsAutoSyncEnabled?: boolean
      optedInGroups?: Array<{
        groupUid: string
        groupTitle?: string
        enabled: boolean
        historyWindowDays?: number
      }>
    }
  | {
      action: 'sources-scan-docs'
      teamRef: string
    }
  | {
      action: 'audio-preview'
      sessionId: string
      title?: string
    }
  | {
      action: 'audio-archive'
      teamRef: string
      sessionId: string
      title?: string
      previewHash?: string
      redactedIndices?: number[]
      editedTexts?: Record<number, string>
      anonymizeSpeakers?: boolean
    }
)
