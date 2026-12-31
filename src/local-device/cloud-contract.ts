// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：云端设备中心契约、四组正交事实与用户业务态投影)
import type { CaseUsbEnvironment, LocalCaseDevice } from '../local-case/contract.js'
import type { ParsedCaseStatus } from '../local-case/uart-client.js'
import type { LocalRecorderDevice, LocalRecorderStorage, PendantUsbSyncStatus } from '../local-recorder/contract.js'

export interface CloudBoundCaseEntry {
  deviceId: string
  status: number
  boundAt: number
  uploading: boolean
  canUnbind: boolean
  bindingRevision: string | null
}

export interface CloudHardwareEntry {
  deviceId: string
  deviceType: 'case' | 'recorder'
  status: number
  boundAt: number
  bindingRevision: string | null
  caseId: string | null
  accessGeneration: string | null
  appliedGeneration: string | null
  firmwareVersion: string | null
}

export interface CloudPendingAdoption {
  recorderId: string
  caseId: string
  expiresAt: number
}

export interface CloudInventorySnapshot {
  accountKey: string
  environment: CaseUsbEnvironment
  /** True only when fetched from atomic /hardware/inventory; false on 404/405 legacy fallback. */
  atomic: boolean
  snapshotAtMs: number
  fetchedAtMs: number
  boundCases: CloudBoundCaseEntry[]
  hardware: CloudHardwareEntry[]
  adoptions: CloudPendingAdoption[]
}

export interface CloudCaseTelemetryRecord {
  caseId: string
  bindingRevision: string | null
  reportedAtMs: number
  /** Half-RTT compensated age at receive time for display continuity (<=150s). */
  serverAgeAtReceiveS: number
  /** Full-RTT conservative age at receive time for control & placement adjudication (<=15s). */
  conservativeAgeAtReceiveS: number
  requestRttS: number
  receivedMonotonicMs: number
  fetchedAtMonotonicMs: number
  clockJumpPendingRevalidation: boolean
  parsed: ParsedCaseStatus
}

export interface DeviceSyncSettings {
  autoSummaryEnabled: boolean
  pushEnabled: boolean
  updatedAt: number
}

export interface RemoveNowExpectedState {
  binding_revision?: string
  case_id?: string
  access_generation?: string
}

export type RemoveNowExpectedStates = Record<string, RemoveNowExpectedState>

// ── Four Orthogonal Fact Groups (strictly decoupled; never collapsed into a super-enum) ──

export interface DeviceOwnershipFact {
  status: 'active' | 'disabled' | 'unowned' | 'other_owner' | 'pending_adoption'
  boundInCloud: boolean
  assignedCaseId: string | null
  boundAt: number | null
  cloudBindingRevision: string | null
  accessGeneration: string | null
  appliedGeneration: string | null
  canUnbind: boolean | null
}

export interface DeviceObservationFact {
  channel: 'usb_live' | 'usb_cached' | 'cloud_live' | 'cloud_cached' | 'none'
  lastObservedAtMs: number | null
  displayAgeS: number | null
  causalAgeS: number | null
  freshForControl: boolean
  freshForDisplay: boolean
  clockJumpPendingRevalidation: boolean
}

export interface DeviceAuthorizationFact {
  canReadTelemetry: boolean
  canControlUsb: boolean
  canUpgradeUsb: boolean
  canAdopt: boolean
  canRemove: boolean
  restrictionKind:
    | 'none'
    | 'environment_mismatch'
    | 'account_denied'
    | 'verification_pending'
    | 'mp_identity_only'
    | 'non_atomic_inventory'
  restrictionMessage: string | null
}

export interface DeviceOperationFact {
  upgrading: boolean
  doNotUnplug: boolean
  syncing: boolean
  uploading: boolean
  uploadPaused: boolean
  ownershipWiping: boolean
  pendingCaseVerification: boolean
  pendingRemovalReconcile: boolean
  usbScanPending: boolean
  otaBusyRemote: boolean
  preConnectSafetyNotice: string | null
}

// ── User-Business ViewModels (zero technical/protocol jargon) ──

export type UiTone = 'ok' | 'blue' | 'warn' | 'err' | 'muted'

export interface ProjectedBoxUploadDisplay {
  kind: 'hidden' | 'receipt' | 'activity' | 'attention'
  label: string
  detail: string | null
  tone: UiTone
  /** Only populated when queue_total_known===true and 0<=bytes<=total; capped at 99% during final save/verify. */
  percent: number | null
  volumeText: string | null
  speedText: string | null
}

export interface ProjectedCaseConnectionCard {
  tone: UiTone
  title: string
  subtitle: string | null
  lastUpdatedLabel: string | null
  canUsbConnect: boolean
  usbSafetyWarning: string | null
}

export interface ProjectedCaseWifiRow {
  label: string
  detail: string | null
  tone: UiTone
  configured: boolean | null
  connected: boolean | null
  ssid: string | null
  canConfigureUsb: boolean
  hint: string | null
}

export interface ProjectedCaseStorageRow {
  label: string
  detail: string | null
  tone: UiTone
  ratio: number | null
  mounted: boolean | null
  health: string | null
  writeBlocked: boolean
  autoClean: boolean | null
  usedBytes: number | null
  totalBytes: number | null
  freeBytes: number | null
  canManageUsb: boolean
  canToggleAutoClean: boolean
  canCleanUploaded: boolean
  hint: string | null
}

export interface ProjectedCasePowerRow {
  label: string
  detail: string | null
  tone: UiTone
  ratio: number | null
  lowBatteryBanner: string | null
}

export interface ProjectedPendingAdoption {
  recorderId: string
  shortId: string
  caseId: string
  expiresAt: number
}

export interface ProjectedExtraDockedPendant {
  key: string
  shortId: string
  ownershipLabel: string
  subtitle: string
  tone: UiTone
  bay: number | null
  recoveryMode: boolean
  linkedPendantId: string | null
}

export interface ProjectedPendantInlineSync {
  active: boolean
  label: string
  detail: string | null
  percent: number | null
  tone: 'blue' | 'warn' | 'muted'
}

export interface ProjectedPendantDirectUsb {
  portPresent: boolean
  firmwareVersion: string | null
  storage: LocalRecorderStorage | null
  sync: PendantUsbSyncStatus | null
  updatedAtMs: number
}

export interface ProjectedPendantView {
  id: string
  shortId: string
  name: string
  assignedCaseId: string | null
  assignedCaseShortId: string | null
  /** Winning physical host case ID adjudicated across all cases by full serial (null if not freshly docked). */
  hostCaseId: string | null
  hostCaseShortId: string | null
  borrowedInOtherCase: boolean
  bay: number | null
  /** Populated when this bound pendant is plugged directly into the computer via USB (or holds a local USB mirror). */
  directUsb: ProjectedPendantDirectUsb | null
  ownership: DeviceOwnershipFact
  observation: DeviceObservationFact
  authorization: DeviceAuthorizationFact
  operation: DeviceOperationFact
  statusLabel: string
  statusTone: UiTone
  detailSubtitle: string | null
  firmwareVersionLabel: string
  recoveryMode: boolean
  inlineSync: ProjectedPendantInlineSync | null
  badBlocksNotice: string | null
  healthWarning: string | null
  canRemove: boolean
  removeBlockedReason: string | null
  removeExpectedStates: RemoveNowExpectedStates | null
  removeHasActiveTransfer: boolean
}

export interface ProjectedCaseAbout {
  serial: string
  firmwareVersionLabel: string
  firmwareStatusLabel: string | null
  firmwareTone: UiTone
  environmentLabel: string
  sanitizedStatusItems: Array<{ label: string; value: string }>
}

export interface ProjectedCaseView {
  /** Stable unique UI identity separating bound cloud cards (`cloud:<id>`) from unbound (`usb:<id>`) and restricted (`usb-restricted:<id>`) USB cards. */
  viewKey: string
  id: string
  shortId: string
  name: string
  boundInCloud: boolean
  ownership: DeviceOwnershipFact
  observation: DeviceObservationFact
  authorization: DeviceAuthorizationFact
  operation: DeviceOperationFact
  headerSummary: string
  headerTone: UiTone
  connectionCard: ProjectedCaseConnectionCard
  boxUpload: ProjectedBoxUploadDisplay
  wifiRow: ProjectedCaseWifiRow
  storageRow: ProjectedCaseStorageRow
  powerRow: ProjectedCasePowerRow
  boundPendants: ProjectedPendantView[]
  pendingAdoptions: ProjectedPendingAdoption[]
  extraDockedPendants: ProjectedExtraDockedPendant[]
  pendantSectionNotice: string | null
  pendantBadBlockNotice: string | null
  about: ProjectedCaseAbout
  canRemoveSet: boolean
  removeSetTargetIds: string[]
  removeSetExpectedStates: RemoveNowExpectedStates | null
  removeSetBlockedReason: string | null
  removeSetHasActiveTransfer: boolean
  /** Populated when this case has a verified (non-redacted) or isolated restricted local USB entry. */
  localCase: LocalCaseDevice | null
}

export interface DeviceCenterOverview {
  accountKey: string
  environment: CaseUsbEnvironment
  desktopUsbSupported: boolean
  cloudLoaded: boolean
  cloudAtomic: boolean
  cloudError: string | null
  fetchedAtMs: number
  serverTimeMs: number | null
  summaryBadge: {
    tone: UiTone
    label: string
  }
  cases: ProjectedCaseView[]
  unassignedPendants: ProjectedPendantView[]
  directRecorders: LocalRecorderDevice[]
  casePortsPresent: boolean
  recorderPortsPresent: boolean
  recoveryPortsPresent: boolean
  syncSettings: DeviceSyncSettings | null
}

export interface RemoveNowResult {
  outcome: 'removed' | 'pending_reconcile'
  deviceIds: string[]
  message: string
  overview?: DeviceCenterOverview
}

export interface AdoptPendantResult {
  deviceId: string
  caseId: string
  caseOnline: boolean
  message: string
  overview?: DeviceCenterOverview
}
