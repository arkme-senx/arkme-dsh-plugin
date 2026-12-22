// PARITY_SPEC: docs/feature-parity/desktop-directory-sync-resilience.md (跨端对齐必读：桌面端目录同步恢复与负面反馈剥离边界)
import type { ArkmeDirectoryProjection, ArkmeSourceDirectory } from '../types.js'

export type DirectorySyncPresentation =
  | { kind: 'hidden' }
  | { kind: 'empty-retry'; retrying: boolean }

export interface DirectorySyncPresentationInput {
  active: boolean
  authenticated: boolean
  lockedDirectory: boolean
  directory: ArkmeSourceDirectory
  accountScopeMatches: boolean
  hasUsableDirectory: boolean
  rootDirectoryState: 'idle' | 'loading' | 'updating' | 'error'
  projection: ArkmeDirectoryProjection | undefined
  isRefreshing: boolean
}

/**
 * Pure presentation derivation for root conversation directory sync state.
 *
 * Host `projection.phase` / `error` remain truthful for diagnostics, attention
 * staleness, and background self-healing. The sidebar UI only interrupts the
 * user when the root directory has no usable rows and core directory loading
 * failed — never for local preferences, team auxiliary sync, group interactions,
 * or secondary visibility/reconciliation retries while conversations are usable.
 */
export function resolveDirectorySyncPresentation(
  input: DirectorySyncPresentationInput,
): DirectorySyncPresentation {
  if (!input.active || !input.authenticated || input.lockedDirectory
    || input.directory !== 'root' || !input.accountScopeMatches) {
    return { kind: 'hidden' }
  }
  if (input.hasUsableDirectory) {
    return { kind: 'hidden' }
  }
  const coreProjectionFailed = input.projection?.phase === 'failed'
    && input.projection.failureScope !== 'secondary'
  if (input.rootDirectoryState === 'error' || coreProjectionFailed) {
    return { kind: 'empty-retry', retrying: input.isRefreshing }
  }
  return { kind: 'hidden' }
}
