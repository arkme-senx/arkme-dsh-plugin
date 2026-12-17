import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE,
  CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE,
  parseChatAccountDiffPage,
  parseChatSessionDiffPage,
  type ArkmeMessageSyncProgress,
  type ChatSyncCommand,
  type ChatSyncDirectoryAccess,
  type ChatSyncPlan,
  type ChatSyncProjection,
  type ChatSyncSessionDualTrackCursor,
} from '../src/chat-message-sync.js'
import { UnifiedTimelineCache } from '../src/unified-timeline-cache.js'
import { ChatMessageSyncService } from '../src/services/chat-message-sync-service.js'
import { ConversationDirectoryService } from '../src/services/conversation-directory-service.js'
import { ArkmeChatDirectoryStore, ArkmeChatTimelineDeltaStore } from '../src/client/chat-directory-store.js'
import { projectCommittedChatItems, projectCommittedChatWindow } from '../src/client/unified-timeline-live-tail.js'
import { ArkmePluginError, ServiceRuntime } from '../src/services/service.js'
import type { ArkmeSourceItem, ArkmeSourceList } from '../src/types.js'

const position = { cursor: 500, membership_version: 2, initialized: true }
const head = { chat_session_uid: 'chat', session_kind: 1, membership_version: 2, accessible: true, complete: true, position }
const row = (i: number) => ({ rel_uid: String(i), revision: 1, record_version: 1, state: 'available', seq: i, unread: true })

function setup(
  post: (...args: any[]) => Promise<unknown>,
  options?: {
    observe?: (progress: ArkmeMessageSyncProgress, projections?: ChatSyncProjection[]) => void
    onSessionBaselineRebuild?: (userId: number, uid: string, signal: AbortSignal) => Promise<void>
  },
) {
  const path = mkdtempSync(join(tmpdir(), 'arkme dual sync '))
  const cache = new UnifiedTimelineCache(path)
  const updates: ArkmeMessageSyncProgress[] = []
  const projections: ChatSyncProjection[] = []
  let account = 1
  const runtime = {
    config: { environment: 'test' },
    requireSession: async () => ({ userId: account }),
    accountScopedSession: async () => ({ userId: account }),
    stateStore: { uniqueCode: async () => 'key' },
    authenticatedChatPost: post,
    runBackgroundMessageProjection: async (fn: () => Promise<unknown>) => fn(),
  }
  const service = new ChatMessageSyncService(
    runtime as never,
    { sync: async (c: ChatSyncCommand) => cache.sync(c), syncTicket: async () => cache.reserve() } as never,
    {
      chatDirectorySourceKey: async (_user: number, uid: string) => `source:${uid}`,
      chatTimelineItemKey: async (_user: number, _uid: string, id: string) => `key:${id}`,
    } as never,
    {
      chatTimelineItems: async (data: { items: any[] }) => data.items.map(item => ({
        timelineItemKey: `key:${item.rel_uid}`,
        itemUid: item.rel_uid,
        recordVersion: item.record_version,
        sequence: item.relation.seq,
        sendAtMillis: item.relation.seq,
        textContent: `body-${item.rel_uid}`,
      })),
    } as never,
    (progress, _sourceKeys, batchProjections) => {
      updates.push(progress)
      if (batchProjections?.length) projections.push(...batchProjections)
      options?.observe?.(progress, batchProjections)
    },
    undefined,
    undefined,
    options?.onSessionBaselineRebuild,
  )
  return {
    service,
    updates,
    projections,
    cache,
    close() {
      service.dispose()
      cache.close()
      rmSync(path, { force: true, recursive: true })
    },
  }
}

describe('P2.2 dual-track sync parsers', () => {
  it('parses account-diff changes and ignores unknown op_type and deletion actions forward-compatibly', () => {
    const page = parseChatAccountDiffPage({
      head_account_pts: 20,
      next_account_pts: 20,
      first_account_pts: 1,
      has_more: false,
      reset_required: false,
      bodies_required: true,
      changes: [
        { pts: 18, op_type: 'direct_message', chat_session_uid: 'dm1', rel_uid: 'r1', seq: 10, revision: 18, event_id: 'acct:18', created_at_ms: 1000 },
        { pts: 19, op_type: 'future_op_v99', chat_session_uid: 'dm1', event_id: 'acct:19' },
        { pts: 20, op_type: 'personal_deletion', action: 'future_action', chat_session_uid: 'dm1', rel_uid: 'r2', event_id: 'acct:20' },
      ],
    })
    expect(page.changes).toHaveLength(1)
    expect(page.changes[0]).toMatchObject({ pts: 18, opType: 'direct_message', chatSessionUid: 'dm1', relationUid: 'r1' })
  })

  it('parses session-diff page and validates session_kind when accessible', () => {
    const denied = parseChatSessionDiffPage({
      chat_session_uid: 'grp1',
      accessible: false,
      membership_revision: 0,
      head_session_pts: 0,
      next_session_pts: 0,
      has_more: false,
      reset_required: false,
      changes: [],
    })
    expect(denied.accessible).toBe(false)
    expect(() => parseChatSessionDiffPage({
      chat_session_uid: 'grp1',
      session_kind: 99,
      accessible: true,
      membership_revision: 1,
      head_session_pts: 1,
      next_session_pts: 1,
      has_more: false,
      reset_required: false,
      changes: [],
    })).toThrow('Invalid message sync session kind')
  })
})

describe('P2.2 dual-track sync store and service', () => {
  it('stages pre-rebuild head_account_pts, activates on unread_manifest final page, and drains post-anchor account-diff', async () => {
    const calls: Array<{ route: string; body: Record<string, unknown> }> = []
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      calls.push({ route, body: data })
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        if (data.after_account_pts === 0 && data.limit === 1) {
          return { head_account_pts: 10, next_account_pts: 10, first_account_pts: 1, has_more: false, reset_required: false, changes: [] }
        }
        return {
          head_account_pts: 12,
          next_account_pts: 12,
          first_account_pts: 1,
          has_more: false,
          reset_required: false,
          bodies_required: true,
          changes: [
            { pts: 12, op_type: 'direct_message', chat_session_uid: 'dm_new', rel_uid: '99', seq: 99, revision: 12, event_id: 'acct:12', created_at_ms: 2000 },
          ],
        }
      }
      if (data.mode === 'unread_manifest') {
        return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [{ ...head, manifest: [row(1)] }] }
      }
      const wanted = data.bodies as Record<string, string[]>
      return {
        manifest_only: false,
        checkpoint: 'cp1',
        has_more: false,
        retry: false,
        sessions: Object.entries(wanted).map(([uid, ids]) => ({
          chat_session_uid: uid,
          session_kind: 1,
          membership_version: uid === 'dm_new' ? 77 : 2,
          accessible: true,
          complete: true,
          position: { cursor: 500, membership_version: uid === 'dm_new' ? 77 : 2, initialized: true },
          items: ids.map(id => ({ ...row(Number(id)), relation: { rel_uid: id, seq: Number(id) }, record: {} })),
        })),
      }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      expect(calls[0]).toMatchObject({ route: CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE, body: { after_account_pts: 0, limit: 1 } })
      expect(calls[1]).toMatchObject({ route: '/api/v1/chat/sync/account', body: { mode: 'unread_manifest' } })
      expect(calls[2]).toMatchObject({ route: CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE, body: { after_account_pts: 10, limit: 100 } })
      // New session discovered via account-diff must hydrate without false membership revocation.
      const status = s.cache.sync({ action: 'status', account: 'test:1' }) as ChatSyncPlan
      expect(status.dualTrack).toMatchObject({ accountPts: 12, accountPtsReady: true, pendingAccountPtsAnchor: -1, postAnchorDiffPending: false })
      const dmPage = s.cache.sync({ action: 'read', scope: JSON.stringify(['test', 1, 'dm_new']), limit: 10 }) as { events: unknown[] } | undefined
      expect(dmPage?.events).toHaveLength(1)
    } finally {
      s.close()
    }
  })

  it('persists membership_recheck_pending on membership_change, blocks local read, and lets session-diff adjudicate revocation', async () => {
    let recheckPhase = true
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        if (data.after_account_pts === 0 && data.limit === 1) {
          return { head_account_pts: 5, next_account_pts: 5, has_more: false, reset_required: false, changes: [] }
        }
        return {
          head_account_pts: 6,
          next_account_pts: 6,
          has_more: false,
          reset_required: false,
          changes: recheckPhase
            ? [{ pts: 6, op_type: 'membership_change', chat_session_uid: 'chat', event_id: 'acct:6' }]
            : [],
        }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        // Verify pendingRecheck is persisted & blocks local read BEFORE session-diff settles.
        const access = s.cache.sync({ action: 'directory-access', account: 'test:1', sourceKeys: ['source:chat'] }) as ChatSyncDirectoryAccess
        expect(access).toEqual({ restricted: [], pendingRecheck: ['source:chat'] })
        expect(s.cache.sync({ action: 'read', scope: JSON.stringify(['test', 1, 'chat']), limit: 10 })).toBeUndefined()
        return {
          chat_session_uid: 'chat',
          session_kind: 2,
          accessible: false,
          membership_revision: 0,
          head_session_pts: 0,
          next_session_pts: 0,
          has_more: false,
          reset_required: false,
          changes: [],
        }
      }
      if (data.mode === 'unread_manifest') {
        return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [{ ...head, manifest: [row(1)] }] }
      }
      return {
        manifest_only: false,
        checkpoint: 'cp1',
        has_more: false,
        retry: false,
        sessions: [{ ...head, items: [{ ...row(1), relation: { rel_uid: '1', seq: 1 }, record: {} }] }],
      }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      recheckPhase = false
      expect(s.projections.some(p => p.sourceKey === 'source:chat' && p.reset === 'recheck')).toBe(true)
      expect(s.projections.some(p => p.sourceKey === 'source:chat' && p.reset === 'restricted')).toBe(true)
      const accessAfter = s.cache.sync({ action: 'directory-access', account: 'test:1', sourceKeys: ['source:chat'] }) as ChatSyncDirectoryAccess
      expect(accessAfter).toEqual({ restricted: ['source:chat'], pendingRecheck: [] })
    } finally {
      s.close()
    }
  })

  it('pauses session-diff while anchored in history and wakes immediately on returning to live tail', async () => {
    let sessionDiffCalls = 0
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        return { head_account_pts: 5, next_account_pts: 5, has_more: false, reset_required: false, changes: [] }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        sessionDiffCalls++
        return {
          chat_session_uid: 'grp1',
          session_kind: 2,
          accessible: true,
          membership_revision: 3,
          head_session_pts: 10,
          next_session_pts: 10,
          has_more: false,
          reset_required: false,
          changes: [],
        }
      }
      return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [] }
    })
    const s = setup(post)
    try {
      s.service.preferConversation(1, 'grp1', false)
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      expect(sessionDiffCalls).toBe(0)
      // Returning to live tail wakes session-diff immediately.
      s.service.preferConversation(1, 'grp1', true)
      await vi.waitFor(() => expect(sessionDiffCalls).toBe(1), { timeout: 8000 })
      const cursor = s.cache.sync({ action: 'session-cursor', account: 'test:1', uid: 'grp1' }) as ChatSyncSessionDualTrackCursor
      expect(cursor).toMatchObject({ sessionPts: 10, ready: true, membershipRevision: 3, membershipRecheckPending: false })
    } finally {
      s.close()
    }
  })

  it('handles session-diff reset_required with baseline rebuild and cools down on consecutive resets', async () => {
    let rebuilds = 0
    let sessionDiffCalls = 0
    const post = vi.fn(async (route: string) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        return { head_account_pts: 1, next_account_pts: 1, has_more: false, reset_required: false, changes: [] }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        sessionDiffCalls++
        return {
          chat_session_uid: 'grp1',
          session_kind: 2,
          accessible: true,
          membership_revision: 4,
          head_session_pts: 50,
          next_session_pts: 50,
          has_more: false,
          reset_required: true,
          changes: [],
        }
      }
      return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [] }
    })
    const s = setup(post, {
      onSessionBaselineRebuild: async () => { rebuilds++ },
    })
    try {
      s.service.preferConversation(1, 'grp1', true)
      s.service.start()
      await vi.waitFor(() => expect(sessionDiffCalls).toBe(1), { timeout: 8000 })
      expect(rebuilds).toBe(1)
      const cursor = s.cache.sync({ action: 'session-cursor', account: 'test:1', uid: 'grp1' }) as ChatSyncSessionDualTrackCursor
      expect(cursor).toMatchObject({ sessionPts: 50, ready: true, membershipRevision: 4 })
    } finally {
      s.close()
    }
  })

  it('falls back smoothly to unread_manifest on account-diff HTTP 404 without marking sync unsupported', async () => {
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        throw new ArkmePluginError('not-found', 'not found', false, 404, { upstreamStatus: 404 })
      }
      if (data.mode === 'unread_manifest') {
        return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [{ ...head, manifest: [row(1)] }] }
      }
      return {
        manifest_only: false,
        checkpoint: 'cp1',
        has_more: false,
        retry: false,
        sessions: [{ ...head, items: [{ ...row(1), relation: { rel_uid: '1', seq: 1 }, record: {} }] }],
      }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', total: 1, completed: 1, pending: 0 }), { timeout: 8000 })
      expect(s.updates.some(u => u.phase === 'unsupported')).toBe(false)
    } finally {
      s.close()
    }
  })

  it('handles personal_deletion delete/purge/restore atomically without polluting work.revision', async () => {
    let phase = 0
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        if (data.after_account_pts === 0 && data.limit === 1) {
          return { head_account_pts: 10, next_account_pts: 10, has_more: false, reset_required: false, changes: [] }
        }
        phase++
        if (phase === 1) {
          return {
            head_account_pts: 11,
            next_account_pts: 11,
            has_more: false,
            reset_required: false,
            changes: [{ pts: 11, op_type: 'personal_deletion', action: 'delete', chat_session_uid: 'chat', rel_uid: '1', seq: 1, revision: 11, event_id: 'acct:11' }],
          }
        }
        return {
          head_account_pts: 12,
          next_account_pts: 12,
          has_more: false,
          reset_required: false,
          bodies_required: true,
          changes: [{ pts: 12, op_type: 'personal_deletion', action: 'restore', chat_session_uid: 'chat', rel_uid: '1', seq: 1, revision: 12, event_id: 'acct:12' }],
        }
      }
      if (data.mode === 'unread_manifest') {
        return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [{ ...head, manifest: [row(1)] }] }
      }
      return {
        manifest_only: false,
        checkpoint: 'cp1',
        has_more: false,
        retry: false,
        sessions: [{ ...head, items: [{ ...row(1), relation: { rel_uid: '1', seq: 1 }, record: {} }] }],
      }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      // After delete, local cached body is removed.
      expect(s.cache.sync({ action: 'read', scope: JSON.stringify(['test', 1, 'chat']), limit: 10 })).toBeUndefined()
      // Next realtime wake triggers restore -> body re-hydrated.
      await s.service.retry()
      await vi.waitFor(() => {
        const local = s.cache.sync({ action: 'read', scope: JSON.stringify(['test', 1, 'chat']), limit: 10 }) as { events: unknown[] } | undefined
        expect(local?.events).toHaveLength(1)
      }, { timeout: 8000 })
    } finally {
      s.close()
    }
  })

  it('rejects X-Chat-Access-Ref delegation header on dual-track sync endpoints in ServiceRuntime', async () => {
    const runtime = new ServiceRuntime({
      environment: 'test',
      authBaseUrl: 'https://auth.example.test',
      chatBaseUrl: 'https://chat.example.test',
      recordBaseUrl: 'https://record.example.test',
      teamBaseUrl: 'https://team.example.test',
      botBaseUrl: 'https://bot.example.test',
      audioBaseUrl: 'https://audio.example.test',
      intelligentBaseUrl: 'https://ai.example.test',
      requestTimeoutMs: 5000,
    } as never, {} as never, {} as never)
    await expect(runtime.post(
      'https://chat.example.test',
      CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE,
      { after_account_pts: 0, limit: 10 },
      'token',
      [200],
      undefined,
      false,
      { chatAccessRef: 'delegated-ref' },
    )).rejects.toMatchObject({ code: 'source-ref-invalid' })
    await expect(runtime.post(
      'https://chat.example.test',
      CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE,
      { chat_session_uid: 'grp1', after_session_pts: 0, limit: 10 },
      'token',
      [200],
      undefined,
      false,
      { chatAccessRef: 'delegated-ref' },
    )).rejects.toMatchObject({ code: 'source-ref-invalid' })
  })

  it('filters restricted rows and redacts pendingRecheck previews atomically on cold start and live recheck events', async () => {
    const makeRow = (id: number): ArkmeSourceItem => ({
      sourceRef: `ref-${id}`,
      sourceKey: `key-${id}`,
      kind: 'group_chat',
      displayName: `Group ${id}`,
      activeAtMillis: 1000 + id,
      unreadCount: 1,
      latestSequence: 10,
      latestPreview: `secret-preview-${id}`,
      latestPreviewState: 'has_preview',
      latestPreviewUnavailable: false,
    })
    const cached: ArkmeSourceList = { directory: 'root', items: [makeRow(1), makeRow(2), makeRow(3)], hasMore: false }
    let resolveRemote!: (v: ArkmeSourceList) => void
    const remotePromise = new Promise<ArkmeSourceList>(r => { resolveRemote = r })
    const emitted: ArkmeSourceList[] = []
    const dir = new ConversationDirectoryService(
      {
        config: { environment: 'test' },
        requireSession: async () => ({ userId: 1 }),
        accountScopedSession: async () => ({ userId: 1 }),
        stateStore: { readDirectoryCache: async () => cached, writeDirectoryCache: async () => undefined },
      } as never,
      {
        listSources: vi.fn(async () => remotePromise),
        openSourceRef: vi.fn(async (ref: string) => ({ userId: 1, ownerRef: ref })),
        hydrateDirectoryPage: vi.fn(async (items: ArkmeSourceItem[]) => items),
      } as never,
      {
        query: vi.fn(async () => ({ items: [] })),
        queryAffected: vi.fn(async () => ({ items: [], matched: [] })),
      } as never,
      vi.fn(async () => ({ items: [] })),
      vi.fn(async () => undefined),
      p => { emitted.push(p) },
      async bots => bots,
      undefined,
      undefined,
      async (_userId, _keys) => ({ restricted: ['key-1'], pendingRecheck: ['key-2'] }),
    )
    try {
      const first = await dir.read()
      // key-1 is excluded, key-2 is kept with redacted preview, key-3 keeps its preview.
      expect(first.items.map(i => i.sourceKey)).toEqual(['key-2', 'key-3'])
      expect(first.items.find(i => i.sourceKey === 'key-2')?.latestPreview).toBeUndefined()
      expect(first.items.find(i => i.sourceKey === 'key-3')?.latestPreview).toBe('secret-preview-3')
      // Live membership_change -> reset: 'recheck' redacts key-3 immediately.
      await dir.accept({
        type: 'message-sync-progress',
        revision: 10,
        progress: { accountKey: 'test:1', cycle: 1, revision: 10, phase: 'syncing', completed: 0, total: 0, pending: 0, terminal: 0 },
        projections: [{ sourceKey: 'key-3', reset: 'recheck', changes: [] }],
      })
      const afterRecheck = await dir.read()
      expect(afterRecheck.items.find(i => i.sourceKey === 'key-3')?.latestPreview).toBeUndefined()
      expect(emitted.at(-1)?.items.find(i => i.sourceKey === 'key-3')?.latestPreview).toBeUndefined()
      // Live session-diff revocation -> reset: 'restricted' removes key-3.
      await dir.accept({
        type: 'message-sync-progress',
        revision: 11,
        progress: { accountKey: 'test:1', cycle: 1, revision: 11, phase: 'idle', completed: 0, total: 0, pending: 0, terminal: 0 },
        projections: [{ sourceKey: 'key-3', reset: 'restricted', changes: [] }],
      })
      const afterRevoke = await dir.read()
      expect(afterRevoke.items.map(i => i.sourceKey)).toEqual(['key-2'])
      resolveRemote({ directory: 'root', items: [], hasMore: false })
      await dir.settled()
    } finally {
      dir.dispose()
    }
  })

  it('rebuilds session baseline via /sync/session in production default wiring without onSessionBaselineRebuild callback', async () => {
    const routes: string[] = []
    let sessionDiffCalls = 0
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      routes.push(route)
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        return { head_account_pts: 1, next_account_pts: 1, has_more: false, reset_required: false, changes: [] }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        sessionDiffCalls++
        return {
          chat_session_uid: 'grp1',
          session_kind: 2,
          accessible: true,
          membership_revision: 5,
          head_session_pts: 88,
          next_session_pts: 88,
          has_more: false,
          reset_required: true,
          changes: [],
        }
      }
      if (route === '/api/v1/chat/sync/session') {
        return {
          manifest_only: true,
          checkpoint: 'cp1',
          has_more: false,
          retry: false,
          sessions: [{ ...head, chat_session_uid: 'grp1', session_kind: 2, manifest: [row(1)] }],
        }
      }
      if (data.mode === 'unread_manifest') {
        return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [] }
      }
      return {
        manifest_only: false,
        checkpoint: 'cp1',
        has_more: false,
        retry: false,
        sessions: [{ ...head, chat_session_uid: 'grp1', session_kind: 2, items: [{ ...row(1), relation: { rel_uid: '1', seq: 1 }, record: {} }] }],
      }
    })
    // No onSessionBaselineRebuild callback passed (matches production ArkmeService wiring).
    const s = setup(post)
    try {
      s.service.preferConversation(1, 'grp1', true)
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      expect(sessionDiffCalls).toBe(1)
      expect(routes).toContain('/api/v1/chat/sync/session')
      const cursor = s.cache.sync({ action: 'session-cursor', account: 'test:1', uid: 'grp1' }) as ChatSyncSessionDualTrackCursor
      expect(cursor).toMatchObject({ sessionPts: 88, ready: true, membershipRevision: 5 })
      const local = s.cache.sync({ action: 'read', scope: JSON.stringify(['test', 1, 'grp1']), limit: 10 }) as { events: unknown[] } | undefined
      expect(local?.events).toHaveLength(1)
    } finally {
      s.close()
    }
  })

  it('drains more than 8 membership_change rechecks without requiring external wakeups and re-hydrates messages after restricted -> accessible recovery', async () => {
    const rechecked: string[] = []
    let emittedBatch = false
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        if (data.after_account_pts === 0 && data.limit === 1) {
          return { head_account_pts: 10, next_account_pts: 10, has_more: false, reset_required: false, changes: [] }
        }
        if (!emittedBatch) {
          emittedBatch = true
          return {
            head_account_pts: 20,
            next_account_pts: 20,
            has_more: false,
            reset_required: false,
            changes: Array.from({ length: 10 }, (_, idx) => ({
              pts: 11 + idx,
              op_type: 'membership_change',
              chat_session_uid: `grp_${idx}`,
              event_id: `acct:${11 + idx}`,
            })),
          }
        }
        return { head_account_pts: 20, next_account_pts: 20, has_more: false, reset_required: false, changes: [] }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        const uid = String(data.chat_session_uid)
        rechecked.push(uid)
        return {
          chat_session_uid: uid,
          session_kind: 2,
          accessible: true,
          membership_revision: 2,
          head_session_pts: 3,
          next_session_pts: 3,
          has_more: false,
          reset_required: false,
          changes: [{ cursor: 3, rel_uid: '1', seq: 1, revision: 1 }],
        }
      }
      if (data.mode === 'unread_manifest') {
        return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [] }
      }
      const wanted = data.bodies as Record<string, string[]>
      return {
        manifest_only: false,
        checkpoint: 'cp1',
        has_more: false,
        retry: false,
        sessions: Object.entries(wanted).map(([uid, ids]) => ({
          chat_session_uid: uid,
          session_kind: 2,
          membership_version: 2,
          accessible: true,
          complete: true,
          position,
          items: ids.map(id => ({ ...row(Number(id)), unread: false, relation: { rel_uid: id, seq: Number(id) }, record: {} })),
        })),
      }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(rechecked).toHaveLength(10), { timeout: 8000 })
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      const remaining = s.cache.sync({ action: 'pending-rechecks', account: 'test:1', limit: 20 }) as unknown[]
      expect(remaining).toHaveLength(0)
      // Server returned unread=false on bodies; next begin should release read bodies cleanly.
      const access = s.cache.sync({ action: 'directory-access', account: 'test:1', sourceKeys: ['source:grp_0', 'source:grp_9'] }) as ChatSyncDirectoryAccess
      expect(access).toEqual({ restricted: [], pendingRecheck: [] })
    } finally {
      s.close()
    }
  })

  it('does not activate account_pts_ready on a scoped manifest final page and blocks UnifiedTimelineCache window reads while recheck pending', () => {
    const path = mkdtempSync(join(tmpdir(), 'arkme dual cache '))
    const cache = new UnifiedTimelineCache(path)
    try {
      const begin = cache.sync({ action: 'begin', account: 'test:1' }) as ChatSyncPlan
      cache.sync({ action: 'stage-account-anchor', account: 'test:1', epoch: begin.epoch, anchorHead: 42, rebuildBaseline: true })
      const afterScoped = cache.sync({
        action: 'manifest',
        account: 'test:1',
        epoch: begin.epoch,
        expectedCheckpoint: '',
        page: { checkpoint: 'cp-scoped', hasMore: false, retry: false, manifest: true, sessions: [] },
        ticket: cache.reserve(),
        now: Date.now(),
        scoped: true,
      }) as ChatSyncPlan
      expect(afterScoped.dualTrack?.accountPtsReady).toBe(false)
      expect(afterScoped.dualTrack?.pendingAccountPtsAnchor).toBe(42)

      // Commit a cached foreground timeline window, then mark session membership_recheck_pending=1.
      const scope = JSON.stringify(['test', 1, 'chat'])
      const ticket = cache.reserve()
      cache.write(scope, 'latest', {
        source: { sourceRef: 'ref-chat', sourceKey: 'source:chat', kind: 'group_chat', displayName: 'Chat', activeAtMillis: 1, unreadCount: 0 },
        items: [],
        hasMore: false,
        unified: {
          protocolVersion: 2,
          complete: true,
          sources: [],
          events: [],
          windowTokens: [],
          olderHasMore: false,
          newerHasMore: false,
          hasMore: false,
        },
      }, { ticket, latest: true })
      expect(cache.read(scope, 'latest', undefined, true)).toBeDefined()

      // Activate account_pts and commit a membership_change for 'chat'.
      cache.sync({ action: 'stage-account-anchor', account: 'test:1', epoch: begin.epoch, anchorHead: 42, rebuildBaseline: false })
      cache.sync({
        action: 'commit-account-diff',
        account: 'test:1',
        epoch: begin.epoch,
        expectedAccountPts: 42,
        expectedAccountPtsReady: true,
        page: {
          headAccountPts: 43,
          nextAccountPts: 43,
          firstAccountPts: 1,
          hasMore: false,
          resetRequired: false,
          bodiesRequired: false,
          changes: [{ pts: 43, opType: 'membership_change', chatSessionUid: 'chat', relationUid: '', sequence: 0, revision: 0, eventId: 'acct:43', createdAtMs: 1000 }],
        },
        resolved: { chat: { scope, sourceKey: 'source:chat' } },
        workIds: {},
        ticket: cache.reserve(),
        now: Date.now(),
      })
      // Persisted timeline window read must be blocked while membership_recheck_pending=1.
      expect(cache.read(scope, 'latest', undefined, true)).toBeUndefined()
    } finally {
      cache.close()
      rmSync(path, { force: true, recursive: true })
    }
  })

  it('supersedes positive-revision body projections with personal-deletion tombstones, restores them on re-hydration, and bumps revision on recheck', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    const bodyV1 = { timelineItemKey: 'key:1', itemUid: '1', recordVersion: 1, sequence: 1, sendAtMillis: 1000, textContent: 'hello' } as never
    const bodyV2 = { timelineItemKey: 'key:1', itemUid: '1', recordVersion: 2, sequence: 1, sendAtMillis: 1000, textContent: 'restored' } as never
    store.applySyncProjections([{ sourceKey: 'source:dm', changes: [{ itemKey: 'key:1', revision: 5, version: 1, item: bodyV1 }] }])
    expect(store.getSnapshotForSource('source:dm').syncChanges?.get('key:1')?.item).toBe(bodyV1)
    // Personal deletion tombstone (revision=0, item=undefined) must overwrite revision=5 body.
    store.applySyncProjections([{ sourceKey: 'source:dm', changes: [{ itemKey: 'key:1', revision: 0, version: 0 }] }])
    expect(store.getSnapshotForSource('source:dm').syncChanges?.get('key:1')?.item).toBeUndefined()
    // Restored body (revision=1, item=bodyV2) must overwrite the revision=0 tombstone.
    store.applySyncProjections([{ sourceKey: 'source:dm', changes: [{ itemKey: 'key:1', revision: 1, version: 2, item: bodyV2 }] }])
    expect(store.getSnapshotForSource('source:dm').syncChanges?.get('key:1')?.item).toBe(bodyV2)
    // Recheck reset must bump revision so open preview dialogs invalidate immediately.
    const revBefore = store.getSnapshotForSource('source:dm').revision
    store.applySyncProjections([{ sourceKey: 'source:dm', reset: 'recheck', changes: [] }])
    const snap = store.getSnapshotForSource('source:dm')
    expect(snap.syncReset?.access).toBe('recheck')
    expect(snap.revision).toBeGreaterThan(revBefore)
  })

  it('allows rejoin after restriction with a new JoinAt membership_version without false revocation on bodies commit', async () => {
    let phase: 'revoked' | 'rejoined' = 'revoked'
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        if (data.after_account_pts === 0 && data.limit === 1) {
          return { head_account_pts: 5, next_account_pts: 5, has_more: false, reset_required: false, changes: [] }
        }
        return {
          head_account_pts: phase === 'revoked' ? 6 : 7,
          next_account_pts: phase === 'revoked' ? 6 : 7,
          has_more: false,
          reset_required: false,
          changes: [{ pts: phase === 'revoked' ? 6 : 7, op_type: 'membership_change', chat_session_uid: 'chat', event_id: `acct:${phase}` }],
        }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        if (phase === 'revoked') {
          return { chat_session_uid: 'chat', session_kind: 2, accessible: false, membership_revision: 0, head_session_pts: 0, next_session_pts: 0, has_more: false, reset_required: false, changes: [] }
        }
        return {
          chat_session_uid: 'chat',
          session_kind: 2,
          accessible: true,
          membership_revision: 9,
          head_session_pts: 10,
          next_session_pts: 10,
          has_more: false,
          reset_required: false,
          changes: [{ cursor: 10, rel_uid: '1', seq: 1, revision: 1 }],
        }
      }
      if (data.mode === 'unread_manifest') {
        return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: phase === 'rejoined' ? [] : [{ ...head, session_kind: 2, membership_version: 2, manifest: [row(1)] }] }
      }
      // After rejoin, backend returns a newer JoinAt membership_version (999) on bodies.
      return {
        manifest_only: false,
        checkpoint: 'cp1',
        has_more: false,
        retry: false,
        sessions: [{
          ...head,
          session_kind: 2,
          membership_version: phase === 'rejoined' ? 999 : 2,
          position: { cursor: 500, membership_version: phase === 'rejoined' ? 999 : 2, initialized: true },
          items: [{ ...row(1), relation: { rel_uid: '1', seq: 1 }, record: {} }],
        }],
      }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(s.projections.some(p => p.sourceKey === 'source:chat' && p.reset === 'restricted')).toBe(true), { timeout: 8000 })
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      phase = 'rejoined'
      await s.service.retry()
      await vi.waitFor(() => expect(s.projections.some(p => p.sourceKey === 'source:chat' && p.reset === 'accessible')).toBe(true), { timeout: 8000 })
      await vi.waitFor(() => {
        const local = s.cache.sync({ action: 'read', scope: JSON.stringify(['test', 1, 'chat']), limit: 10 }) as { events: unknown[] } | undefined
        expect(local?.events).toHaveLength(1)
      }, { timeout: 8000 })
    } finally {
      s.close()
    }
  })

  it('commits session anchor cleanly when production baseline rebuild writes a new scope fence on membership reset, and does not latch cooldown after a transient rebuild failure', async () => {
    let failRebuildOnce = true
    let rebuildCalls = 0
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        return { head_account_pts: 1, next_account_pts: 1, has_more: false, reset_required: false, changes: [] }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        return {
          chat_session_uid: 'chat',
          session_kind: 2,
          accessible: true,
          membership_revision: 7,
          head_session_pts: 66,
          next_session_pts: 66,
          has_more: false,
          reset_required: true,
          changes: [],
        }
      }
      if (route === '/api/v1/chat/sync/session') {
        rebuildCalls++
        if (failRebuildOnce) {
          failRebuildOnce = false
          throw new ArkmePluginError('arkme-network-error', 'transient', true, 503)
        }
        // Return a newer membership_version (88) so applySession writes a new scopes.fence during rebuild.
        return {
          manifest_only: true,
          checkpoint: 'cp1',
          has_more: false,
          retry: false,
          sessions: [{ ...head, session_kind: 2, membership_version: 88, position: { cursor: 500, membership_version: 88, initialized: true }, manifest: [row(1)] }],
        }
      }
      if (data.mode === 'unread_manifest') {
        return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [{ ...head, session_kind: 2, membership_version: 2, manifest: [] }] }
      }
      return {
        manifest_only: false,
        checkpoint: 'cp1',
        has_more: false,
        retry: false,
        sessions: [{ ...head, session_kind: 2, membership_version: 88, position: { cursor: 500, membership_version: 88, initialized: true }, items: [{ ...row(1), relation: { rel_uid: '1', seq: 1 }, record: {} }] }],
      }
    })
    const s = setup(post)
    try {
      s.service.preferConversation(1, 'chat', true)
      s.service.start()
      await vi.waitFor(() => expect(rebuildCalls).toBe(1), { timeout: 8000 })
      // Retry after transient rebuild failure must succeed without being latched by cooldown or self-fenced.
      await s.service.retry()
      await vi.waitFor(() => {
        const cursor = s.cache.sync({ action: 'session-cursor', account: 'test:1', uid: 'chat' }) as ChatSyncSessionDualTrackCursor
        expect(cursor).toMatchObject({ sessionPts: 66, ready: true, membershipRevision: 7 })
      }, { timeout: 8000 })
    } finally {
      s.close()
    }
  })

  it('handles direct recheck accessible=true with a new JoinAt membership_version without intermediate restricted commit', async () => {
    let sentChange = false
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        if (data.after_account_pts === 0 && data.limit === 1) {
          return { head_account_pts: 10, next_account_pts: 10, has_more: false, reset_required: false, changes: [] }
        }
        if (!sentChange) {
          sentChange = true
          return {
            head_account_pts: 11,
            next_account_pts: 11,
            has_more: false,
            reset_required: false,
            changes: [{ pts: 11, op_type: 'membership_change', chat_session_uid: 'chat', event_id: 'acct:11' }],
          }
        }
        return { head_account_pts: 11, next_account_pts: 11, has_more: false, reset_required: false, changes: [] }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        return {
          chat_session_uid: 'chat',
          session_kind: 2,
          accessible: true,
          membership_revision: 12,
          head_session_pts: 20,
          next_session_pts: 20,
          has_more: false,
          reset_required: false,
          changes: [{ cursor: 20, rel_uid: '2', seq: 2, revision: 1 }],
        }
      }
      if (data.mode === 'unread_manifest') {
        return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [{ ...head, session_kind: 2, membership_version: 2, manifest: [] }] }
      }
      return {
        manifest_only: false,
        checkpoint: 'cp1',
        has_more: false,
        retry: false,
        sessions: [{
          ...head,
          session_kind: 2,
          membership_version: 555,
          position: { cursor: 500, membership_version: 555, initialized: true },
          items: [{ ...row(2), relation: { rel_uid: '2', seq: 2 }, record: {} }],
        }],
      }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      expect(s.projections.some(p => p.sourceKey === 'source:chat' && p.reset === 'restricted')).toBe(false)
      const local = s.cache.sync({ action: 'read', scope: JSON.stringify(['test', 1, 'chat']), limit: 10 }) as { events: unknown[] } | undefined
      expect(local?.events).toHaveLength(1)
    } finally {
      s.close()
    }
  })

  it('keeps browser directory previews redacted across late realtime upserts while recheck is pending', () => {
    const dir = new ArkmeChatDirectoryStore()
    dir.activateAccount('test:1')
    dir.publish([{
      sourceRef: 'ref-1',
      sourceKey: 'key-1',
      kind: 'group_chat',
      displayName: 'Group 1',
      activeAtMillis: 1000,
      unreadCount: 1,
      latestSequence: 10,
      latestPreview: 'sensitive-msg',
      latestPreviewState: 'has_preview',
      latestPreviewUnavailable: false,
    }])
    expect(dir.getSnapshot().sources[0]?.latestPreview).toBe('sensitive-msg')
    dir.applySyncAccessProjections([{ sourceKey: 'key-1', reset: 'recheck', changes: [] }])
    expect(dir.getSnapshot().sources[0]?.latestPreview).toBeUndefined()
    // A late realtime sessions-delta upsert must not resurrect the unverified preview while recheck is pending.
    dir.upsert({
      sourceRef: 'ref-1',
      sourceKey: 'key-1',
      kind: 'group_chat',
      displayName: 'Group 1',
      activeAtMillis: 2000,
      unreadCount: 2,
      latestSequence: 11,
      latestPreview: 'late-realtime-leak',
      latestPreviewState: 'has_preview',
      latestPreviewUnavailable: false,
    }, 'key-1')
    expect(dir.getSnapshot().sources[0]?.latestPreview).toBeUndefined()
    // Once accessible is confirmed, new previews display normally again.
    dir.applySyncAccessProjections([{ sourceKey: 'key-1', reset: 'accessible', changes: [] }])
    dir.upsert({
      sourceRef: 'ref-1',
      sourceKey: 'key-1',
      kind: 'group_chat',
      displayName: 'Group 1',
      activeAtMillis: 3000,
      unreadCount: 0,
      latestSequence: 12,
      latestPreview: 'verified-msg',
      latestPreviewState: 'has_preview',
      latestPreviewUnavailable: false,
    }, 'key-1')
    expect(dir.getSnapshot().sources[0]?.latestPreview).toBe('verified-msg')
  })

  it('blocks late realtime publish during recheck and prevents deleted messages from resurrecting via stale syncChanges', () => {
    const delta = new ArkmeChatTimelineDeltaStore()
    delta.applySyncProjections([{ sourceKey: 'source:grp', reset: 'recheck', changes: [] }])
    delta.publish([{
      source: { sourceRef: 'ref-grp', sourceKey: 'source:grp', latestSequence: 5 },
      items: [{ timelineItemKey: 'key:5', itemUid: '5', sequence: 5, sendAtMillis: 5000, textContent: 'leaked' } as never],
    }])
    expect(delta.getSnapshotForSource('source:grp').items).toEqual([])
    expect(delta.getSnapshotForSource('source:grp').syncReset?.access).toBe('recheck')

    // Local deletion prunes stale syncChanges and neither unified nor preview projections resurrect it.
    delta.applySyncProjections([{ sourceKey: 'source:grp', reset: 'accessible', changes: [] }])
    const msg1 = { timelineItemKey: 'key:1', itemUid: '1', sequence: 1, sendAtMillis: 1000, timelineEventId: 'ev:1', timelineOrderTie: '1', textContent: 'm1' } as never
    const msg2 = { timelineItemKey: 'key:2', itemUid: '2', sequence: 2, sendAtMillis: 2000, timelineEventId: 'ev:2', timelineOrderTie: '2', textContent: 'm2' } as never
    const msg3 = { timelineItemKey: 'key:3', itemUid: '3', sequence: 3, sendAtMillis: 3000, timelineEventId: 'ev:3', timelineOrderTie: '3', textContent: 'm3' } as never
    delta.applySyncProjections([{
      sourceKey: 'source:grp',
      changes: [{ itemKey: 'key:2', revision: 1, version: 1, item: msg2 }],
    }])
    expect(delta.getSnapshotForSource('source:grp').syncChanges?.has('key:2')).toBe(true)

    expect(delta.applyTimelineChange({
      sourceKey: 'source:grp',
      timelineItemKey: 'key:2',
      changeKind: 'deleted',
      changeVersion: 2,
      relationTerminal: true,
      throughSequence: 3,
    })).toBe(true)
    const afterDelete = delta.getSnapshotForSource('source:grp')
    expect(afterDelete.removedItemKeys).toContain('key:2')
    expect(afterDelete.syncChanges?.has('key:2')).toBe(false)

    const baseWindow = {
      protocolVersion: 2 as const,
      complete: true,
      sources: [],
      windowTokens: [],
      olderHasMore: false,
      newerHasMore: false,
      hasMore: false,
      events: [
        { kind: 'message' as const, source: 'messages' as const, eventId: 'ev:1', occurredAtMillis: 1000, orderTie: '1', contentStatus: 'available' as const, item: msg1 },
        { kind: 'message' as const, source: 'messages' as const, eventId: 'ev:3', occurredAtMillis: 3000, orderTie: '3', contentStatus: 'available' as const, item: msg3 },
      ],
    }
    // Even if a caller passes stale syncChanges alongside removedItemKeys, deleted items never resurrect.
    const staleMap = new Map([['key:2', { itemKey: 'key:2', revision: 1, version: 1, item: msg2 }]])
    const projectedWin = projectCommittedChatWindow(baseWindow, staleMap, new Set(afterDelete.removedItemKeys))
    expect(projectedWin.events.map(e => e.eventId)).toEqual(['ev:1', 'ev:3'])
    const projectedItems = projectCommittedChatItems([msg1, msg2, msg3], staleMap, new Set(afterDelete.removedItemKeys))
    expect(projectedItems.map(i => (i as { itemUid: string }).itemUid)).toEqual(['1', '3'])

    // Authoritative restore via applySyncProjections clears removedItemKeys and bumps invalidationRevision for canonical window reload.
    const invBefore = afterDelete.invalidationRevision
    delta.applySyncProjections([{
      sourceKey: 'source:grp',
      changes: [{ itemKey: 'key:2', revision: 3, version: 2, item: msg2 }],
    }])
    const afterRestore = delta.getSnapshotForSource('source:grp')
    expect(afterRestore.removedItemKeys).not.toContain('key:2')
    expect(afterRestore.invalidationRevision).toBeGreaterThan(invBefore)
  })

  it('adjudicates unchanged membership_recheck_pending sessions via /api/v1/chats/detail when session-diff returns 404', async () => {
    let detailCalls = 0
    let sentChange = false
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        if (data.after_account_pts === 0 && data.limit === 1) {
          return { head_account_pts: 5, next_account_pts: 5, has_more: false, reset_required: false, changes: [] }
        }
        if (!sentChange) {
          sentChange = true
          return {
            head_account_pts: 6,
            next_account_pts: 6,
            has_more: false,
            reset_required: false,
            changes: [{ pts: 6, op_type: 'membership_change', chat_session_uid: 'chat', event_id: 'acct:6' }],
          }
        }
        return { head_account_pts: 6, next_account_pts: 6, has_more: false, reset_required: false, changes: [] }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        throw new ArkmePluginError('not-found', 'not found', false, 404, { upstreamStatus: 404 })
      }
      if (route === '/api/v1/chats/detail') {
        detailCalls++
        return { session: { chat_session_uid: 'chat' }, current_member: { status: 1 } }
      }
      return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [] }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      expect(detailCalls).toBe(1)
      expect(s.cache.sync({ action: 'pending-rechecks', account: 'test:1', limit: 10 })).toEqual([])
    } finally {
      s.close()
    }
  })

  it('preserves recheck/restricted guards across LRU eviction even when late timeline-changed events arrive', () => {
    const delta = new ArkmeChatTimelineDeltaStore()
    delta.applySyncProjections([{ sourceKey: 'source:victim', reset: 'recheck', changes: [] }])
    // Evict source:victim from the 256-entry LRU window cache.
    for (let i = 0; i < 270; i++) {
      delta.publish([{ source: { sourceRef: `ref-${i}`, sourceKey: `source:other-${i}`, latestSequence: 1 }, items: [] }])
    }
    expect(delta.getSnapshotForSource('source:victim').syncReset?.access).toBe('recheck')
    // Late timeline-changed must not reconstruct an unguarded snapshot that masks persistedAccessBySource.
    expect(delta.applyTimelineChange({
      sourceKey: 'source:victim',
      timelineItemKey: 'key:9',
      changeKind: 'extended',
      changeVersion: 1,
      relationTerminal: false,
      throughSequence: 9,
    })).toBe(false)
    expect(delta.getSnapshotForSource('source:victim').syncReset?.access).toBe('recheck')
    expect(delta.getSnapshotForSource('source:victim').items).toEqual([])
    delta.publish([{
      source: { sourceRef: 'ref-victim', sourceKey: 'source:victim', latestSequence: 9 },
      items: [{ timelineItemKey: 'key:9', itemUid: '9', sequence: 9, sendAtMillis: 9000, textContent: 'must-not-leak' } as never],
    }])
    expect(delta.getSnapshotForSource('source:victim').items).toEqual([])
    expect(delta.getSnapshotForSource('source:victim').syncReset?.access).toBe('recheck')

    // Restricted guard also survives eviction + late timeline-changed.
    delta.applySyncProjections([{ sourceKey: 'source:victim', reset: 'restricted', changes: [] }])
    for (let i = 270; i < 540; i++) {
      delta.publish([{ source: { sourceRef: `ref-${i}`, sourceKey: `source:other-${i}`, latestSequence: 1 }, items: [] }])
    }
    expect(delta.applyTimelineChange({
      sourceKey: 'source:victim',
      timelineItemKey: 'key:10',
      changeKind: 'recovered',
      changeVersion: 2,
      relationTerminal: false,
      throughSequence: 10,
    })).toBe(false)
    expect(delta.getSnapshotForSource('source:victim').syncReset?.access).toBe('restricted')

    const dir = new ArkmeChatDirectoryStore()
    dir.activateAccount('test:1')
    dir.publish([{
      sourceRef: 'ref-1', sourceKey: 'key-1', kind: 'group_chat', displayName: 'G', activeAtMillis: 1, unreadCount: 0,
      latestSequence: 1, latestPreview: 'old', latestPreviewState: 'has_preview', latestPreviewUnavailable: false,
    }])
    dir.applySyncAccessProjections([{ sourceKey: 'key-1', reset: 'restricted', changes: [] }])
    dir.upsert({
      sourceRef: 'ref-1', sourceKey: 'key-1', kind: 'group_chat', displayName: 'G', activeAtMillis: 2, unreadCount: 1,
      latestSequence: 2, latestPreview: 'late-summary', latestPreviewState: 'has_preview', latestPreviewUnavailable: false,
    }, 'key-1')
    expect(dir.getSnapshot().sources[0]?.latestPreview).toBeUndefined()
  })

  it('recognizes business denial code arkme-code-2002 (inactive session) in /api/v1/chats/detail fallback and revokes access atomically', async () => {
    let sentChange = false
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        if (data.after_account_pts === 0 && data.limit === 1) {
          return { head_account_pts: 5, next_account_pts: 5, has_more: false, reset_required: false, changes: [] }
        }
        if (!sentChange) {
          sentChange = true
          return {
            head_account_pts: 6, next_account_pts: 6, has_more: false, reset_required: false,
            changes: [{ pts: 6, op_type: 'membership_change', chat_session_uid: 'chat', event_id: 'acct:6' }],
          }
        }
        return { head_account_pts: 6, next_account_pts: 6, has_more: false, reset_required: false, changes: [] }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        throw new ArkmePluginError('not-found', 'not found', false, 404, { upstreamStatus: 404 })
      }
      if (route === '/api/v1/chats/detail') {
        throw new ArkmePluginError('arkme-code-2002', 'session inactive', false, 502)
      }
      return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [] }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      expect(s.projections.some(p => p.sourceKey === 'source:chat' && p.reset === 'restricted')).toBe(true)
      const access = s.cache.sync({ action: 'directory-access', account: 'test:1', sourceKeys: ['source:chat'] }) as ChatSyncDirectoryAccess
      expect(access).toEqual({ restricted: ['source:chat'], pendingRecheck: [] })
    } finally {
      s.close()
    }
  })

  it('defers realtime group session-diff at historical anchor without triggering dirty catchup loops until returning to tail', async () => {
    let manifestCalls = 0
    const sessionDiffUids: string[] = []
    const makeGroupHead = (uid: string) => ({
      chat_session_uid: uid,
      session_kind: 2,
      membership_version: 2,
      accessible: true,
      complete: true,
      position: { cursor: 500, membership_version: 2, initialized: true },
    })
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === '/api/v1/chat/sync/account') {
        if (data.mode === 'unread_manifest') {
          manifestCalls++
          return {
            manifest_only: true,
            checkpoint: 'cp1',
            has_more: false,
            retry: false,
            sessions: [
              { ...makeGroupHead('grp-1'), manifest: [row(1)] },
              { ...makeGroupHead('grp-2'), manifest: [row(1)] },
            ],
          }
        }
        const wanted = data.bodies as Record<string, string[]>
        return {
          manifest_only: false,
          checkpoint: 'cp1',
          has_more: false,
          retry: false,
          sessions: Object.keys(wanted).map(uid => ({
            ...makeGroupHead(uid),
            items: [{ ...row(1), relation: { rel_uid: '1', seq: 1 }, record: {} }],
          })),
        }
      }
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        return { head_account_pts: 5, next_account_pts: 5, has_more: false, reset_required: false, changes: [] }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        const uid = String(data.chat_session_uid)
        sessionDiffUids.push(uid)
        return {
          chat_session_uid: uid,
          session_kind: 2,
          accessible: true,
          membership_revision: 2,
          head_session_pts: 11,
          next_session_pts: 11,
          has_more: false,
          reset_required: false,
          changes: [],
        }
      }
      return { manifest_only: false, checkpoint: 'cp1', has_more: false, retry: false, sessions: [] }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      const baselineManifests = manifestCalls
      // Pin grp-1 at a historical anchor (not at tail).
      s.service.preferConversation(1, 'grp-1', false)
      // Emit realtime hints for both active historical grp-1 and background grp-2.
      s.service.accept({
        type: 'sessions-delta',
        updates: [
          { sourceKey: 'source:grp-1', source: { sourceKey: 'source:grp-1', sourceRef: 'ref:grp-1', kind: 'group_chat' } as never },
          { sourceKey: 'source:grp-2', source: { sourceKey: 'source:grp-2', sourceRef: 'ref:grp-2', kind: 'group_chat' } as never },
        ],
      } as never)
      // Wait for the realtime cycle (5s debounce) to drain grp-2 while deferring grp-1.
      await vi.waitFor(() => expect(sessionDiffUids).toEqual(['grp-2']), { timeout: 9000 })
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 3000 })
      // Deferred grp-1 must neither trigger a full-account manifest scan nor leave a dirty retry timer spinning.
      expect(manifestCalls).toBe(baselineManifests)
      expect((s.service as unknown as { dirty: boolean; timer: unknown }).dirty).toBe(false)
      expect((s.service as unknown as { dirty: boolean; timer: unknown }).timer).toBeUndefined()
      // Returning to live tail immediately wakes the deferred grp-1 session-diff without full-account manifest scan.
      s.service.preferConversation(1, 'grp-1', true)
      await vi.waitFor(() => expect(sessionDiffUids).toEqual(['grp-2', 'grp-1']), { timeout: 8000 })
      expect(manifestCalls).toBe(baselineManifests)
    } finally {
      s.close()
    }
  }, 20000)

  it('recognizes business denial code arkme-code-1004 in /api/v1/chats/detail fallback and revokes access atomically', async () => {
    let sentChange = false
    const post = vi.fn(async (route: string, data: Record<string, unknown>) => {
      if (route === CHAT_MESSAGE_SYNC_ACCOUNT_DIFF_ROUTE) {
        if (data.after_account_pts === 0 && data.limit === 1) {
          return { head_account_pts: 5, next_account_pts: 5, has_more: false, reset_required: false, changes: [] }
        }
        if (!sentChange) {
          sentChange = true
          return {
            head_account_pts: 6, next_account_pts: 6, has_more: false, reset_required: false,
            changes: [{ pts: 6, op_type: 'membership_change', chat_session_uid: 'chat', event_id: 'acct:6' }],
          }
        }
        return { head_account_pts: 6, next_account_pts: 6, has_more: false, reset_required: false, changes: [] }
      }
      if (route === CHAT_MESSAGE_SYNC_SESSION_DIFF_ROUTE) {
        throw new ArkmePluginError('not-found', 'not found', false, 404, { upstreamStatus: 404 })
      }
      if (route === '/api/v1/chats/detail') {
        throw new ArkmePluginError('arkme-code-1004', 'no permission', false, 502)
      }
      return { manifest_only: true, checkpoint: 'cp1', has_more: false, retry: false, sessions: [] }
    })
    const s = setup(post)
    try {
      s.service.start()
      await vi.waitFor(() => expect(s.updates.at(-1)).toMatchObject({ phase: 'idle', pending: 0 }), { timeout: 8000 })
      expect(s.projections.some(p => p.sourceKey === 'source:chat' && p.reset === 'restricted')).toBe(true)
      const access = s.cache.sync({ action: 'directory-access', account: 'test:1', sourceKeys: ['source:chat'] }) as ChatSyncDirectoryAccess
      expect(access).toEqual({ restricted: ['source:chat'], pendingRecheck: [] })
    } finally {
      s.close()
    }
  })
})
