import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TeamConversation } from '../src/team-app-contract.js'
import { isRetryableUnavailableTeamPreview, TeamPreviewRetryScheduler } from '../src/client/team-preview-retry.js'

const baseChannel = {
  entryKey: 'folder:team-1',
  teamRef: 'team-ref-1',
  name: '客服支持',
  jotmoId: 'support-team',
  publicRef: '',
  link: '',
  enabled: true,
  revision: 1,
  canManage: false,
}

function makeConversation(overrides: Partial<TeamConversation> = {}): TeamConversation {
  return {
    entryKey: 'conv-1',
    key: 'conv-1',
    ref: 'conv-ref-1',
    side: 'team',
    channel: baseChannel,
    lastSeq: 5,
    latestTeamReplySeq: 2,
    myReadSeq: 5,
    unread: 0,
    needsReply: false,
    blocked: false,
    revision: 10,
    updatedAt: 2000,
    preview: { status: 'unavailable', text: '', hasMedia: false, retryable: true },
    ...overrides,
  }
}

describe('isRetryableUnavailableTeamPreview', () => {
  it('returns true for unavailable preview on non-empty conversation (both retryable=true and legacy omitted)', () => {
    expect(isRetryableUnavailableTeamPreview(makeConversation())).toBe(true)
    expect(isRetryableUnavailableTeamPreview(makeConversation({
      preview: { status: 'unavailable', text: '', hasMedia: false },
    }))).toBe(true)
  })

  it('returns false for authoritative terminal/privacy/empty/non-retryable states', () => {
    expect(isRetryableUnavailableTeamPreview(makeConversation({ lastSeq: 0 }))).toBe(false)
    expect(isRetryableUnavailableTeamPreview(makeConversation({ latestPreviewState: 'confirmed_empty' }))).toBe(false)
    expect(isRetryableUnavailableTeamPreview(makeConversation({
      recalledPreview: { status: 'recalled', text: '', hasMedia: false },
    }))).toBe(false)
    expect(isRetryableUnavailableTeamPreview(makeConversation({ worldAlertPreview: '[世界动态] 新发布' }))).toBe(false)
    expect(isRetryableUnavailableTeamPreview(makeConversation({
      preview: { status: 'unavailable', text: '', hasMedia: false, retryable: false },
    }))).toBe(false)
    for (const status of ['available', 'recalled', 'protected', 'hidden', 'moderated', 'deleted', 'revalidating', '']) {
      expect(isRetryableUnavailableTeamPreview(makeConversation({
        preview: { status, text: '', hasMedia: false },
      }))).toBe(false)
    }
  })
})

describe('TeamPreviewRetryScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries with 2s -> 5s backoff and caps at 2 attempts per (key, lastSeq, revision)', () => {
    const onRetry = vi.fn()
    const scheduler = new TeamPreviewRetryScheduler({ isVisible: () => true })
    const row = makeConversation()

    scheduler.reconcile([row], onRetry)
    vi.advanceTimersByTime(1999)
    expect(onRetry).toHaveBeenCalledTimes(0)
    vi.advanceTimersByTime(1)
    expect(onRetry).toHaveBeenCalledTimes(1)

    // Still unavailable at the same tuple -> second retry at 5s.
    scheduler.reconcile([row], onRetry)
    vi.advanceTimersByTime(4999)
    expect(onRetry).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(onRetry).toHaveBeenCalledTimes(2)

    // Third reconcile at the same tuple -> exhausted, zero further retries.
    scheduler.reconcile([row], onRetry)
    vi.advanceTimersByTime(60_000)
    expect(onRetry).toHaveBeenCalledTimes(2)

    // New revision on the same conversation unlocks fresh bounded retries.
    scheduler.reconcile([makeConversation({ revision: 11 })], onRetry)
    vi.advanceTimersByTime(2000)
    expect(onRetry).toHaveBeenCalledTimes(3)
  })

  it('cancels pending retry when preview recovers and clears tracking for that conversation', () => {
    const onRetry = vi.fn()
    const scheduler = new TeamPreviewRetryScheduler({ isVisible: () => true })
    const unavailable = makeConversation()

    scheduler.reconcile([unavailable], onRetry)
    vi.advanceTimersByTime(1000)
    scheduler.reconcile([makeConversation({ preview: { status: 'available', text: '恢复正常', hasMedia: false } })], onRetry)
    vi.advanceTimersByTime(10_000)
    expect(onRetry).toHaveBeenCalledTimes(0)
  })

  it('does not burn attempts when hidden and cleans up on cancel/reset', () => {
    let visible = false
    const onRetry = vi.fn()
    const scheduler = new TeamPreviewRetryScheduler({ isVisible: () => visible })
    const row = makeConversation()

    scheduler.reconcile([row], onRetry)
    vi.advanceTimersByTime(2000)
    expect(onRetry).toHaveBeenCalledTimes(0)

    visible = true
    scheduler.reconcile([row], onRetry)
    vi.advanceTimersByTime(2000)
    expect(onRetry).toHaveBeenCalledTimes(1)

    scheduler.reconcile([row], onRetry)
    scheduler.reset()
    vi.advanceTimersByTime(10_000)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
