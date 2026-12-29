// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：桌面端充电盒与在仓吊坠 USB 管理、跨环境隔离、Mux 扫描收敛与升级契约)
export type CaseUsbEnvironment = 'production' | 'test'

export type CaseUsbPlanAction =
  | 'up_to_date'
  | 'upgrade_uart_runtime'
  | 'upgrade_rom_inactive_slot'
  | 'require_rom_probe'
  | 'require_mobile_ota_first'
  | 'recovery_required'
  | 'blocked_by_case'
  | 'blocked_incompatible'
  | 'unavailable'

export interface CaseUsbTargetPlan {
  device_id?: string
  pendant_key?: string
  short_id?: string
  action: CaseUsbPlanAction
  available: boolean
  version_unknown?: boolean
  recovery_required?: boolean
  current_version?: string
  current_display_version?: string
  target_version?: string
  target_display_version?: string
  release_id?: string
  image_index: number
  size?: number
  sha256?: string
  image_hash?: string
  download_token?: string
  expires_at?: number
  release_notes?: string
  min_case_version_code?: number
  reason_code?: string
}

export interface CaseUsbPlanResponse {
  environment: CaseUsbEnvironment
  case_id: string
  case_ota_proto: number
  case: CaseUsbTargetPlan
  pendants: CaseUsbTargetPlan[]
}

export interface CaseDockedPendantSnapshot {
  /** Stable opaque per-case UI correlation key (never exposes raw 16-hex hardware serial). */
  pendantRef: string
  shortId: string
  usbLive: boolean
  /** Raw observed age in seconds at snapshot sample time (null when live or unavailable). */
  observedAgeS?: number | null
  bay: number | null
  firmwareVersion: string | null
  displayVersion: string | null
  recoveryMode: boolean
  readState: string | null
  readReason: string | null
  authState?: string | null
  badBlocks?: number | null
  healthWarning?: {
    errorCode: string
    detail: string
  } | null
  plan: {
    action: CaseUsbPlanAction
    available: boolean
    targetVersion: string | null
    targetDisplayVersion: string | null
    sizeBytes?: number | null
    releaseNotes?: string | null
    reasonCode: string | null
  } | null
}

export interface CaseUpgradePendantResult {
  /** Stable opaque per-case correlation key (never exposes raw 16-hex hardware serial). */
  pendantRef: string
  shortId: string
  status: 'pending' | 'upgrading' | 'succeeded' | 'skipped' | 'blocked' | 'unconfirmed' | 'recovery_required' | 'failed'
  detail: string
  targetDisplayVersion?: string | null
  errorCode?: string | null
}

export type CaseUpgradeStage =
  | 'idle'
  | 'preparing'
  | 'probing_rom'
  | 'downloading_case'
  | 'flashing_case'
  | 'rebooting_case'
  | 'waiting_case_confirm'
  | 'planning_pendants'
  | 'downloading_pendant'
  | 'flashing_pendant'
  | 'verifying_pendant'
  | 'done'
  | 'error'

export interface CaseUpgradeConfirmConstraints {
  caseAction?: CaseUsbPlanAction | null | undefined
  caseTargetVersion?: string | null | undefined
  pendants: Array<{
    pendantRef: string
    shortId?: string | undefined
    targetVersion: string | null
  }>
}

export interface CaseUpgradeJobSnapshot {
  state: 'running' | 'completed' | 'failed' | 'blocked'
  stage: CaseUpgradeStage
  doNotUnplug: boolean
  progressPct: number
  currentStepLabel: string
  detail: string
  targetCaseDisplayVersion: string | null
  caseDone: boolean
  pendantResults: CaseUpgradePendantResult[]
  startedAtMillis: number
  updatedAtMillis: number
  errorCode: string | null
}

export interface CaseFirmwarePlanSummary {
  checkedAtMillis: number
  environment: CaseUsbEnvironment
  caseAction: CaseUsbPlanAction
  caseAvailable: boolean
  caseCurrentDisplayVersion: string | null
  caseTargetVersion: string | null
  caseTargetDisplayVersion: string | null
  caseReleaseId: string | null
  caseReleaseNotes: string | null
  caseSizeBytes?: number | null
  caseReasonCode: string | null
  hasUpgradeablePendant: boolean
  hasRecoveryPendant: boolean
  allPendantsUpToDate: boolean
  /** True when the last network plan check failed and this summary came from an older check. */
  stale?: boolean
  errorMessage: string | null
}

export interface CaseSyncTaskSnapshot {
  state: string | null
  phase: string | null
  /** Opaque per-case UI pendant ref when attributable to a docked pendant. */
  pendantRef: string | null
  shortId: string | null
  bytes: number | null
  totalBytes: number | null
  itemBytes?: number | null
  itemTotalBytes?: number | null
  percent: number | null
  rateBps?: number | null
  retryCount: number | null
  retryInS: number | null
  reason: string | null
  rechecking?: boolean
  lowSpace?: boolean
}

export interface CaseUploadTaskSnapshot {
  state: string | null
  phase: string | null
  queueTotalKnown: boolean
  queueBytes: number | null
  queueTotalBytes: number | null
  itemBytes: number | null
  itemTotalBytes: number | null
  streamBytes: number | null
  streamMs: number | null
  rateBps?: number | null
  pendingCount: number | null
  blockedCount: number | null
  blockedReason?: string | null
  retryCount: number | null
  retryInS: number | null
  reason: string | null
  continuing?: boolean
}

export interface CasePendingCaseVerificationSummary {
  mode: 'uart_commit' | 'rom_otadata'
  expectedDisplayVersion: string | null
  recordedAtMillis: number
}

/**
 * UI-safe charging case & docked pendants snapshot.
 * Never exposes internal board names, hardware profiles, partition offsets,
 * raw NVS content, HMAC secrets, or local absolute filesystem paths.
 */
export interface LocalCaseDevice {
  id: string
  shortId: string
  name: string
  connected: boolean
  portLabel: string | null
  environment: CaseUsbEnvironment | null
  firmwareVersion: string | null
  displayVersion: string | null
  otaState: 'valid' | 'pending_verify' | 'unknown'
  fwUartFrame: boolean
  bootId: string | null
  /** Monotonic status frame sequence number within the same bootId (when reported). */
  seq?: number | null
  /** Local hardware BINDREV reported on UART STATUS (distinct from cloud binding_revision). */
  localBindRev?: number | null
  /** Wall-clock timestamp when this hardware telemetry sample was actually captured. */
  sampledAtMillis?: number
  power: {
    externalPower: boolean | null
    batteryPct: number | null
    batteryMv: number | null
    charging: boolean | null
    rail: string | null
    railReason?: string | null
  }
  wifi: {
    connected: boolean | null
    configured: boolean | null
    ssid: string | null
    inhibited?: boolean | null
  }
  sd: {
    mounted: boolean | null
    state: string | null
    sampleState?: string | null
    health: string | null
    writeBlocked?: boolean | null
    autoClean?: boolean | null
    totalBytes: number | null
    freeBytes: number | null
    usedBytes?: number | null
  }
  syncAuto?: boolean | null
  uploadAuto?: boolean | null
  pendantBadBlocks?: number | null
  syncRunning: boolean
  uploadRunning: boolean
  uploadPaused: boolean
  ownershipWiping: boolean
  syncTask?: CaseSyncTaskSnapshot | null
  uploadTask?: CaseUploadTaskSnapshot | null
  /** True when telemetry & docked pendants were intentionally withheld due to environment/auth/plan restriction. */
  telemetryRedacted?: boolean
  /** True when only DEVICE_IDENTITY (production read-only protection) was available over USB. */
  mpIdentityOnly?: boolean
  /** True when the charging case had not completed its USB docked-pendant scan when this snapshot was sampled. */
  usbScanPending?: boolean
  /** Non-null when a charging-case self firmware commit/slot-switch has not yet been verified post-reboot. */
  pendingCaseVerification?: CasePendingCaseVerificationSummary | null
  /** Non-null when a manual SD_CLEAN op was dispatched and has not yet settled/reconciled. */
  pendingSdCleanOpId?: string | null
  dockedPendants: CaseDockedPendantSnapshot[]
  firmwarePlan: CaseFirmwarePlanSummary | null
  upgradeJob: CaseUpgradeJobSnapshot | null
  updatedAtMillis: number
}

export interface LocalCaseDiagnosticUpgradeJob {
  state: CaseUpgradeJobSnapshot['state']
  stage: CaseUpgradeStage
  progressPct: number
  currentStepLabel: string
  detail: string
  targetCaseDisplayVersion: string | null
  caseDone: boolean
  pendantResults: Array<{
    shortId: string
    status: CaseUpgradePendantResult['status']
    detail: string
    targetDisplayVersion?: string | null
    errorCode?: string | null
  }>
  startedAtMillis: number
  updatedAtMillis: number
  errorCode: string | null
}

export interface LocalCaseDiagnosticExport {
  exportedAtIso: string
  caseId: string
  environment: CaseUsbEnvironment | null
  connected: boolean
  portLabel: string | null
  firmwareVersion: string | null
  otaState: 'valid' | 'pending_verify' | 'unknown'
  fwUartFrame: boolean
  bootId: string | null
  power: LocalCaseDevice['power']
  wifi: {
    connected: boolean | null
    configured: boolean | null
  }
  sd: LocalCaseDevice['sd']
  syncRunning: boolean
  uploadRunning: boolean
  uploadPaused: boolean
  ownershipWiping: boolean
  telemetryRedacted?: boolean
  usbScanPending?: boolean
  dockedPendants: Array<{
    shortId: string
    usbLive: boolean
    bay: number | null
    firmwareVersion: string | null
    recoveryMode: boolean
    readState: string | null
    readReason: string | null
    planAction: CaseUsbPlanAction | null
  }>
  firmwarePlan: Omit<CaseFirmwarePlanSummary, 'caseReleaseNotes'> | null
  upgradeJob: LocalCaseDiagnosticUpgradeJob | null
}
