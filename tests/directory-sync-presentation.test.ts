import { describe, expect, it } from 'vitest'
import {
  resolveDirectorySyncPresentation,
  type DirectorySyncPresentationInput,
} from '../src/client/directory-sync-presentation.js'
import type { ArkmeDirectoryProjection } from '../src/types.js'

const baseInput = (
  overrides: Partial<DirectorySyncPresentationInput> = {},
): DirectorySyncPresentationInput => ({
  active: true,
  authenticated: true,
  lockedDirectory: false,
  directory: 'root',
  accountScopeMatches: true,
  hasUsableDirectory: false,
  rootDirectoryState: 'idle',
  projection: undefined,
  isRefreshing: false,
  ...overrides,
})

const failedProjection = (
  overrides: Partial<ArkmeDirectoryProjection> = {},
): ArkmeDirectoryProjection => ({
  revision: 1,
  phase: 'failed',
  cachedAtMillis: 1,
  bots: [],
  visibility: [],
  error: 'service unavailable',
  ...overrides,
})

describe('resolveDirectorySyncPresentation', () => {
  it('stays hidden whenever the root directory already has usable entries', () => {
    expect(resolveDirectorySyncPresentation(baseInput({
      hasUsableDirectory: true,
      rootDirectoryState: 'error',
      projection: failedProjection({ failureScope: 'core' }),
    }))).toEqual({ kind: 'hidden' })
  })

  it('stays hidden for secondary projection failures even when the directory is empty', () => {
    expect(resolveDirectorySyncPresentation(baseInput({
      hasUsableDirectory: false,
      rootDirectoryState: 'idle',
      projection: failedProjection({
        failureScope: 'secondary',
        degradedStages: ['source-visibility'],
      }),
    }))).toEqual({ kind: 'hidden' })
  })

  it('returns empty-retry when directory is empty and core projection failed', () => {
    expect(resolveDirectorySyncPresentation(baseInput({
      hasUsableDirectory: false,
      projection: failedProjection({ failureScope: 'core' }),
      isRefreshing: false,
    }))).toEqual({ kind: 'empty-retry', retrying: false })

    expect(resolveDirectorySyncPresentation(baseInput({
      hasUsableDirectory: false,
      projection: failedProjection(),
      isRefreshing: true,
    }))).toEqual({ kind: 'empty-retry', retrying: true })
  })

  it('returns empty-retry when directory is empty and rootDirectoryState is error', () => {
    expect(resolveDirectorySyncPresentation(baseInput({
      hasUsableDirectory: false,
      rootDirectoryState: 'error',
      projection: undefined,
    }))).toEqual({ kind: 'empty-retry', retrying: false })
  })

  it('stays hidden outside active authenticated root scope or when account mismatches', () => {
    const failed = failedProjection({ failureScope: 'core' })
    expect(resolveDirectorySyncPresentation(baseInput({ active: false, projection: failed }))).toEqual({ kind: 'hidden' })
    expect(resolveDirectorySyncPresentation(baseInput({ authenticated: false, projection: failed }))).toEqual({ kind: 'hidden' })
    expect(resolveDirectorySyncPresentation(baseInput({ lockedDirectory: true, projection: failed }))).toEqual({ kind: 'hidden' })
    expect(resolveDirectorySyncPresentation(baseInput({ directory: 'send_to_self', projection: failed }))).toEqual({ kind: 'hidden' })
    expect(resolveDirectorySyncPresentation(baseInput({ accountScopeMatches: false, projection: failed }))).toEqual({ kind: 'hidden' })
  })

  it('stays hidden while loading or syncing without an error', () => {
    expect(resolveDirectorySyncPresentation(baseInput({
      rootDirectoryState: 'loading',
      projection: { revision: 1, phase: 'syncing', cachedAtMillis: 1, bots: [], visibility: [] },
      isRefreshing: true,
    }))).toEqual({ kind: 'hidden' })
  })
})
