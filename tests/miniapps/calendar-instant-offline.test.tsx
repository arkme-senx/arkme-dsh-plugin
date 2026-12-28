// @vitest-environment jsdom
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
}))

vi.mock('../../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
}))

import { ArkmePluginError } from '../../src/arkme-service.js'
import { ArkmeLocalDatabase } from '../../src/local-database.js'
import { ArkmeStateStore } from '../../src/state-store.js'
import { CalendarService } from '../../src/services/calendar-service.js'
import { isOfflineTransportError } from '../../src/services/http-transport.js'
import { ArkmeMiniAppSidebarPanel } from '../../src/client/ArkmeMiniAppSidebarPanel.js'
import {
  ArkmeSelfCalendarChip,
  resetSelfCalendarChipCache,
  resetSelfCalendarChipMemoryForTest,
} from '../../src/client/ArkmeSelfCalendarChip.js'
import { OFFICIAL_CONVERSATION_CALENDAR_PROD_ID, arkmeConversationCalendarMiniAppPref } from '../../src/client/conversation-calendar-miniapp-config.js'
import type { ArkmeSourceItem, ArkmeCalendarBucketPage } from '../../src/types.js'
import type { DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'

const tempDirs: string[] = []
const openDbs: ArkmeLocalDatabase[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  mocks.callArkme.mockReset()
  resetSelfCalendarChipCache()
  arkmeConversationCalendarMiniAppPref.setUninstalled('prod:11', false)
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
  while (openDbs.length > 0) {
    try { openDbs.pop()!.close() } catch { /* ignore */ }
  }
  while (tempDirs.length > 0) {
    try { fs.rmSync(tempDirs.pop()!, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('Desktop CalendarService persistent disk snapshots, privacy drift guard & offline locate', () => {
  it('persists selfStatistics & chatStatistics to SQLite, serves cacheOnly & offline fallback, handles empty calendars, evicts on privacyLocked drift, and resolves offline day anchors', async () => {
    const dir = makeTempDir('arkme-cal-db-')
    const stateStore = new ArkmeStateStore(dir)
    const db = new ArkmeLocalDatabase(dir, stateStore)
    openDbs.push(db)

    // Seed directory cache with an unlocked topic and an unlocked private chat
    await db.writeDirectoryCache(11, {
      directory: 'root',
      hasMore: false,
      items: [
        {
          kind: 'topic',
          sourceRef: 'topic-ref-1',
          sourceKey: 'topic-key-1',
          displayName: '普通工作主题',
          activeAtMillis: 1000,
          unreadCount: 0,
          privacyLocked: false,
        },
        {
          kind: 'private_chat',
          sourceRef: 'chat-ref-1',
          sourceKey: 'chat-key-1',
          displayName: '好友A',
          activeAtMillis: 1000,
          unreadCount: 0,
          privacyLocked: false,
        },
      ],
      projection: {
        phase: 'complete',
        revision: 1,
        bots: [],
        visibility: [],
      },
    })

    // Seed local record_cache for send_to_self offline locate fallback (2026-12-27 Asia/Shanghai)
    const dec27MorningUtc = Date.UTC(2026, 11, 27, 1, 30, 0) // 2026-12-27 09:30 +08:00
    const dec27LaterUtc = Date.UTC(2026, 11, 27, 4, 0, 0)    // 2026-12-27 12:00 +08:00
    await db.cachePage(11, {
      items: [
        {
          recordUid: 'rec-dec27-later',
          sendAtMillis: dec27LaterUtc,
          title: '',
          textContent: 'later note',
          templateKind: 0,
          status: 1,
          version: 1,
          syncState: 'synced',
        },
        {
          recordUid: 'rec-dec27-first',
          sendAtMillis: dec27MorningUtc,
          title: '',
          textContent: 'earliest note',
          templateKind: 0,
          status: 1,
          version: 1,
          syncState: 'synced',
        },
      ],
      hasMore: false,
    })

    let offline = false
    let topicPrivacyState: 1 | 2 = 1
    let bucketCalls = 0
    let chatStatsCalls = 0
    let recordsCalls = 0
    let emptySelfMode = false

    const runtime = {
      config: { environment: 'prod', selfCalendarViewsEnabled: true },
      stateStore: db,
      requireSession: async () => ({ userId: 11, token: 't' }),
      authenticatedPost: async (endpoint: string) => {
        if (endpoint === '/api/v1/topics/display/metadata') {
          if (offline) throw Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' })
          return {
            topic_core: {
              topic_uid: 'topic-uid-1',
              kind: 1,
              privacy_state: topicPrivacyState,
              show_in_home: true,
            },
          }
        }
        throw new Error(`unexpected endpoint ${endpoint}`)
      },
      authenticatedCalendarPost: async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/calendar/buckets/query') {
          bucketCalls += 1
          if (offline) throw Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' })
          return {
            timezone: String(body.timezone ?? 'Asia/Shanghai'),
            belong_date_policy: { kind: 1 },
            daily_data: emptySelfMode
              ? []
              : [{ bucket_date: '2026-12-27', count: 3, has_records: true, protected_count: 0 }],
          }
        }
        if (endpoint === '/api/v1/calendar/records/query') {
          recordsCalls += 1
          if (offline) throw Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' })
          return {
            timezone: String(body.timezone ?? 'Asia/Shanghai'),
            belong_date_policy: { kind: 1 },
            items: [
              {
                send_at: Date.UTC(2026, 11, 26, 2, 0, 0),
                record_core: {
                  record_uid: 'rec-online-anchor-1',
                  send_at: Date.UTC(2026, 11, 26, 2, 0, 0),
                  content_access_state: 1,
                  status: 1,
                  origin_kind: 1,
                },
                access_state: 1,
              },
            ],
            has_more: false,
          }
        }
        throw new Error(`unexpected calendar endpoint ${endpoint}`)
      },
      authenticatedChatPost: async (endpoint: string) => {
        if (endpoint === '/api/v1/chats/session/statistics') {
          chatStatsCalls += 1
          if (offline) throw Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' })
          return {
            mutual_active_days: 4,
            daily_data: [
              {
                bucket_date: '20261227',
                count: 7,
                first_record_uid: 'chat-msg-dec27',
                first_record_owner_user_id: '11',
                first_attach_at: dec27MorningUtc,
              },
            ],
          }
        }
        throw new Error(`unexpected chat endpoint ${endpoint}`)
      },
    }

    const sourceService = {
      openSourceRef: async (ref: string) => {
        if (ref === 'self-ref-1') return { kind: 'send_to_self', ownerRef: '', displayName: '发给自己', userId: 11 }
        if (ref === 'default-ref-1') return { kind: 'default_category', ownerRef: '', displayName: '默认分类', userId: 11 }
        if (ref === 'topic-ref-1') return { kind: 'topic', ownerRef: 'topic-uid-1', displayName: '普通工作主题', userId: 11 }
        if (ref === 'chat-ref-1') return { kind: 'private_chat', ownerRef: 'chat-uid-1', displayName: '好友A', userId: 11 }
        throw new Error(`unknown ref ${ref}`)
      },
      sourceScopeKey: async (s: { kind: string; ownerRef: string }) => s.kind === 'private_chat' ? 'chat-key-1' : 'topic-key-1',
    }
    const mediaService = {
      hydrateRecordMediaPage: async () => ({ displayItemsByRecordUid: new Map(), unavailableRecordUids: new Set() }),
    }
    const recordService = {
      recordTimelineItemFromRaw: (raw: Record<string, unknown>) => ({
        itemUid: String((raw.record_core as Record<string, unknown>).record_uid),
        sendAtMillis: Number((raw.record_core as Record<string, unknown>).send_at),
        textContent: 'note',
        textFormat: 'plain',
      }),
      hydrateForwardAvatars: async () => {},
    }
    const privacyService = { lockedRecordUids: async () => new Set<string>() }

    const createService = () => new CalendarService(
      runtime as never,
      privacyService as never,
      mediaService as never,
      recordService as never,
      sourceService as never,
    )

    // 1. Online warm populates SQLite snapshots (including empty default_category calendar!)
    const cal1 = createService()
    const selfOnline = await cal1.selfStatistics({ sourceRef: 'self-ref-1', timezone: 'Asia/Shanghai' })
    expect(selfOnline.days).toHaveLength(1)
    emptySelfMode = true
    const emptyOnline = await cal1.selfStatistics({ sourceRef: 'default-ref-1', timezone: 'Asia/Shanghai' })
    expect(emptyOnline.days).toHaveLength(0)
    emptySelfMode = false
    const topicOnline = await cal1.selfStatistics({ sourceRef: 'topic-ref-1', timezone: 'Asia/Shanghai' })
    expect(topicOnline.days).toHaveLength(1)
    const chatOnline = await cal1.chatStatistics({ sourceRef: 'chat-ref-1', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28_800_000 })
    expect(chatOnline.days[0]?.anchor?.recordUid).toBe('chat-msg-dec27')
    // Online locate persists quick_note anchor to calendar_day_anchor_cache
    const locatedOnline = await cal1.dayRecords({
      sourceRef: 'self-ref-1',
      bucketDate: '2026-12-26',
      timezone: 'Asia/Shanghai',
      limit: 1,
      oldestFirst: true,
    })
    expect(locatedOnline.items[0]?.recordUid).toBe('rec-online-anchor-1')

    // 2. Simulate full cold restart (fresh CalendarService with empty in-memory Map) + 100% OFFLINE!
    offline = true
    const cal2 = createService()
    const prevBucketCalls = bucketCalls
    const prevChatCalls = chatStatsCalls

    // cacheOnly reads succeed from SQLite with ZERO network calls (including empty calendar!)
    const cachedSelf = await cal2.selfStatistics({ sourceRef: 'self-ref-1', timezone: 'Asia/Shanghai', cacheOnly: true })
    expect(cachedSelf.days).toHaveLength(1)
    const cachedEmpty = await cal2.selfStatistics({ sourceRef: 'default-ref-1', timezone: 'Asia/Shanghai', cacheOnly: true })
    expect(cachedEmpty.days).toHaveLength(0)
    const cachedChat = await cal2.chatStatistics({ sourceRef: 'chat-ref-1', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28_800_000, cacheOnly: true })
    expect(cachedChat.days[0]?.anchor?.recordUid).toBe('chat-msg-dec27')
    expect(bucketCalls).toBe(prevBucketCalls)
    expect(chatStatsCalls).toBe(prevChatCalls)

    // Live calls offline fall back cleanly to SQLite snapshots
    const offlineSelf = await cal2.selfStatistics({ sourceRef: 'self-ref-1', timezone: 'Asia/Shanghai' })
    expect(offlineSelf.days).toHaveLength(1)
    const offlineChat = await cal2.chatStatistics({ sourceRef: 'chat-ref-1', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28_800_000 })
    expect(offlineChat.mutualActiveDays).toBe(4)

    // Offline topic resolveQuickNoteMiniAppSource succeeds because directory proves privacyLocked === false
    const offlineTopicSource = await cal2.resolveQuickNoteMiniAppSource('topic-ref-1', { userId: 11 } as never)
    expect(offlineTopicSource.kind).toBe('topic')

    // Offline locate for quick_note:
    // (a) Date previously located online hits calendar_day_anchor_cache
    const offlineAnchorHit = await cal2.dayRecords({
      sourceRef: 'self-ref-1',
      bucketDate: '2026-12-26',
      timezone: 'Asia/Shanghai',
      limit: 1,
      oldestFirst: true,
      offlineAnchorFallback: true,
    })
    expect(offlineAnchorHit.items[0]?.recordUid).toBe('rec-online-anchor-1')

    // (b) Date NOT in anchor cache hits local record_cache earliest record for send_to_self
    const offlineRecordCacheHit = await cal2.dayRecords({
      sourceRef: 'self-ref-1',
      bucketDate: '2026-12-27',
      timezone: 'Asia/Shanghai',
      limit: 1,
      oldestFirst: true,
      offlineAnchorFallback: true,
    })
    expect(offlineRecordCacheHit.items[0]?.recordUid).toBe('rec-dec27-first')

    // (b2) Modern Desktop send_to_self rows in self_feed_rows (skipping protected items) also resolve offline
    const rawDb = (db as unknown as { database: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).database
    const dec28LockedUtc = Date.UTC(2026, 11, 28, 0, 10, 0) // 08:10 +08:00 (protected -> must be skipped)
    const dec28AvailUtc = Date.UTC(2026, 11, 28, 1, 20, 0)  // 09:20 +08:00 (available -> must win)
    rawDb.prepare('INSERT OR REPLACE INTO self_feed_rows (environment, user_id, uid, at, body, bytes, ticket) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'prod', 11, 'rec-dec28-protected', dec28LockedUtc, JSON.stringify({ itemUid: 'rec-dec28-protected', protected: true }), 64, 1,
    )
    rawDb.prepare('INSERT OR REPLACE INTO self_feed_rows (environment, user_id, uid, at, body, bytes, ticket) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'prod', 11, 'rec-dec28-feed-first', dec28AvailUtc, JSON.stringify({ itemUid: 'rec-dec28-feed-first', accessState: 'available' }), 64, 1,
    )
    const offlineSelfFeedHit = await cal2.dayRecords({
      sourceRef: 'self-ref-1',
      bucketDate: '2026-12-28',
      timezone: 'Asia/Shanghai',
      limit: 1,
      oldestFirst: true,
      offlineAnchorFallback: true,
    })
    expect(offlineSelfFeedHit.items[0]?.recordUid).toBe('rec-dec28-feed-first')

    // (c) If a cached day anchor later enters self_feed_locks or self_feed_deletions, readCalendarDayAnchor evicts it and offline locate fails closed!
    rawDb.prepare('INSERT OR REPLACE INTO self_feed_locks (environment, user_id, uid) VALUES (?, ?, ?)').run('prod', 11, 'rec-online-anchor-1')
    await expect(cal2.dayRecords({
      sourceRef: 'self-ref-1',
      bucketDate: '2026-12-26',
      timezone: 'Asia/Shanghai',
      limit: 1,
      oldestFirst: true,
      offlineAnchorFallback: true,
    })).rejects.toMatchObject({ code: 'miniapp-locate-date-offline-unavailable', httpStatus: 404 })
    expect(await db.readCalendarDayAnchor('prod', 11, 'self:send_to_self', 'Asia/Shanghai', '2026-12-26')).toBeUndefined()

    // (d) Uncached date offline returns honest 404 instead of faking success
    await expect(cal2.dayRecords({
      sourceRef: 'self-ref-1',
      bucketDate: '2024-01-01',
      timezone: 'Asia/Shanghai',
      limit: 1,
      oldestFirst: true,
      offlineAnchorFallback: true,
    })).rejects.toMatchObject({ code: 'miniapp-locate-date-offline-unavailable', httpStatus: 404 })
    expect(recordsCalls).toBeGreaterThan(0)

    // (e) Chat whose directory privacy status is 'unknown' (not in directory) MUST fail closed on cacheOnly & disk write!
    const unknownChatSource = {
      ...sourceService,
      openSourceRef: async (ref: string) => {
        if (ref === 'unknown-chat-ref') return { kind: 'private_chat', ownerRef: 'unknown-chat-uid', displayName: '未知对话', userId: 11 }
        return await sourceService.openSourceRef(ref)
      },
      sourceScopeKey: async () => 'unknown-chat-key',
    }
    const calUnknown = new CalendarService(
      runtime as never,
      privacyService as never,
      mediaService as never,
      recordService as never,
      unknownChatSource as never,
    )
    offline = false
    await calUnknown.chatStatistics({ sourceRef: 'unknown-chat-ref', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28_800_000 })
    // Must NOT have persisted snapshot to disk because directory privacy was 'unknown'
    expect(await db.readCalendarStatsCache('prod', 11, 'chat:unknown-chat-uid', 'Asia/Shanghai', 28_800_000)).toBeUndefined()
    await expect(calUnknown.chatStatistics({
      sourceRef: 'unknown-chat-ref',
      timezone: 'Asia/Shanghai',
      timezoneOffsetMillis: 28_800_000,
      cacheOnly: true,
    })).rejects.toMatchObject({ code: 'calendar-cache-miss' })
    offline = true

    // 3. Dual-point privacy drift guard ("先缓存后上锁"): locking topic/chat immediately evicts SQLite snapshot & blocks cacheOnly!
    offline = false
    topicPrivacyState = 2
    await expect(cal2.selfStatistics({ sourceRef: 'topic-ref-1', timezone: 'Asia/Shanghai' }))
      .rejects.toMatchObject({ code: 'topic-privacy-locked', httpStatus: 403 })
    expect(await db.readCalendarStatsCache('prod', 11, 'topic:topic-uid-1', 'Asia/Shanghai', 0)).toBeUndefined()

    // Locking chat in directory immediately evicts chat snapshot on cacheOnly check
    await db.writeDirectoryCache(11, {
      directory: 'root',
      hasMore: false,
      items: [
        {
          kind: 'private_chat',
          sourceRef: 'chat-ref-1',
          sourceKey: 'chat-key-1',
          displayName: '好友A',
          activeAtMillis: 2000,
          unreadCount: 0,
          privacyLocked: true,
        },
      ],
      projection: { phase: 'complete', revision: 2, bots: [], visibility: [] },
    })
    await expect(cal2.chatStatistics({ sourceRef: 'chat-ref-1', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28_800_000, cacheOnly: true }))
      .rejects.toMatchObject({ code: 'calendar-cache-miss' })
    expect(await db.readCalendarStatsCache('prod', 11, 'chat:chat-uid-1', 'Asia/Shanghai', 28_800_000)).toBeUndefined()

    // 4. clearPersistedStatsCache removes remaining snapshots and day anchors cleanly
    await cal2.clearPersistedStatsCache()
    expect(await db.readCalendarStatsCache('prod', 11, 'self:send_to_self', 'Asia/Shanghai', 0)).toBeUndefined()
    expect(await db.readCalendarDayAnchor('prod', 11, 'self:send_to_self', 'Asia/Shanghai', '2026-12-26')).toBeUndefined()
  })
})

describe('ArkmeMiniAppSidebarPanel zero-flash loading & ArkmeSelfCalendarChip localStorage persistence', () => {
  it('suppresses 正在加载 flash during fast (<180ms) Local-First open, shows it only on slow cold open, and forwards timezone + timezoneOffsetMillis for direct/group/quick_note', async () => {
    vi.useFakeTimers()
    let resolveOpen!: (s: DesktopMiniAppSessionSummary) => void
    mocks.callArkme.mockImplementation((op: string) => {
      if (op === 'miniapps.desktop.open') {
        return new Promise<DesktopMiniAppSessionSummary>((resolve) => { resolveOpen = resolve })
      }
      return Promise.resolve({})
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          <ArkmeMiniAppSidebarPanel
            accountKey="prod:11"
            extensionId={OFFICIAL_CONVERSATION_CALENDAR_PROD_ID}
            title="对话日历"
            conversationContext={{ kind: 'direct', sourceRef: 'chat-ref-1', titleHint: '好友A' }}
            onClose={() => {}}
          />,
        )
      })

      // At t=0ms (fast Local-First window), blank loading text MUST NOT flash!
      expect(container.textContent).not.toContain('正在加载「对话日历」')
      expect(mocks.callArkme).toHaveBeenCalledWith(
        'miniapps.desktop.open',
        expect.objectContaining({
          extensionId: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
          conversationContext: expect.objectContaining({
            kind: 'direct',
            sourceRef: 'chat-ref-1',
            timezone: expect.any(String),
            timezoneOffsetMillis: expect.any(Number),
          }),
        }),
        expect.anything(),
      )

      // After 200ms (genuine slow network install), loading text appears cleanly
      await act(async () => {
        vi.advanceTimersByTime(200)
      })
      expect(container.textContent).toContain('正在加载「对话日历」')

      // Once session resolves, player renders immediately
      await act(async () => {
        resolveOpen({
          sessionId: 'sess_fast_1',
          sourceKind: 'cloud',
          extensionId: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
          name: '对话日历',
          description: '',
          version: '2.0.2',
          entry: 'index.html',
          previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_fast_1/index.html',
          display: { layout: 'responsive', presentation: 'sheet' },
          storageSchemaVersion: 1,
          grantsConfirmed: true,
          grantRevision: 1,
          grantedPermissions: [{ scope: 'conversation:mount', range: 'conversation' }, { scope: 'chat:read', range: 'all' }],
          permissions: [],
          createdAt: Date.now(),
        })
        await Promise.resolve()
      })
      expect(container.textContent).not.toContain('正在加载「对话日历」')
    } finally {
      await act(async () => { root.unmount() })
    }
  })

  it('persists ArkmeSelfCalendarChip dayCount across cold remounts via localStorage for instant Frame-0 N个日期 display', async () => {
    const selfSource: ArkmeSourceItem = {
      kind: 'send_to_self',
      sourceRef: 'self-ref-persist',
      sourceKey: 'self:persist',
      displayName: '发给自己',
      activeAtMillis: 1000,
      unreadCount: 0,
    }
    mocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'calendar.self-statistics') {
        const page: ArkmeCalendarBucketPage = {
          scope: 'send_to_self',
          startDate: '2021-12-28',
          endDate: '2026-12-28',
          timezone: 'Asia/Shanghai',
          refreshedAtMillis: Date.now(),
          days: [{ bucketDate: '2026-12-28', count: 2, hasRecords: true, protectedCount: 0 }],
          totalDayCount: 877,
        }
        return page
      }
      return {}
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root1 = createRoot(container)
    await act(async () => {
      root1.render(
        <ArkmeSelfCalendarChip accountKey="prod:11" active source={selfSource} onOpenSidebar={() => {}} />,
      )
      await Promise.resolve()
    })
    expect(container.textContent).toContain('877个日期')
    const persistedRaw = window.localStorage.getItem('arkme:self-calendar-day-count:v1')
    expect(persistedRaw).toContain('877')
    expect(persistedRaw).toContain('kind:send_to_self')
    await act(async () => { root1.unmount() })

    // Clear module in-memory cache while preserving localStorage, and rotate sourceRef (as happens across restarts)
    resetSelfCalendarChipMemoryForTest()
    mocks.callArkme.mockRejectedValue(new Error('offline'))
    const rotatedSelfSource: ArkmeSourceItem = {
      ...selfSource,
      sourceRef: 'self-ref-re-sealed-after-restart',
      sourceKey: undefined,
    }
    const root2 = createRoot(container)
    try {
      await act(async () => {
        root2.render(
          <ArkmeSelfCalendarChip accountKey="prod:11" active source={rotatedSelfSource} onOpenSidebar={() => {}} />,
        )
      })
      expect(container.textContent).toContain('877个日期')
    } finally {
      await act(async () => { root2.unmount() })
    }
  })

  it('classifies only true offline transport errors (including ArkmeService arkme-network-error/arkme-timeout wrappers) and rejects TLS/certificate, proxy, and explicit HTTP 4xx/5xx responses', () => {
    expect(isOfflineTransportError(Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' }))).toBe(true)
    expect(isOfflineTransportError(new TypeError('fetch failed', { cause: Object.assign(new Error('dns'), { code: 'ENOTFOUND' }) }))).toBe(true)
    const rawConnRefused = new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) })
    const arkmeNetworkErr = new ArkmePluginError('arkme-network-error', '无法连接Arkme 服务', true, 502, { cause: rawConnRefused })
    expect(isOfflineTransportError(arkmeNetworkErr)).toBe(true)
    // Double-wrapped by exhaustedRead
    const exhaustedNetworkErr = new ArkmePluginError(arkmeNetworkErr.code, arkmeNetworkErr.message, true, 502, { cause: arkmeNetworkErr })
    expect(isOfflineTransportError(exhaustedNetworkErr)).toBe(true)
    // Internal request timeout (top-level ArkmePluginError, NOT caller AbortError)
    const arkmeTimeoutErr = new ArkmePluginError('arkme-timeout', 'Arkme 服务请求超时', true, 504, { cause: Object.assign(new Error('aborted'), { name: 'AbortError' }) })
    expect(isOfflineTransportError(arkmeTimeoutErr)).toBe(true)
    // TLS/cert failure wrapped inside arkme-network-error MUST still fail closed
    const tlsWrapped = new ArkmePluginError('arkme-network-error', '无法连接Arkme 服务', true, 502, {
      cause: new TypeError('fetch failed', { cause: Object.assign(new Error('self signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }) }),
    })
    expect(isOfflineTransportError(tlsWrapped)).toBe(false)
    // Real upstream HTTP 502/503/504/401/403 responses MUST fail closed
    expect(isOfflineTransportError(new ArkmePluginError('arkme-http-error', 'Arkme 服务返回 HTTP 502', true, 502, { upstreamStatus: 502 }))).toBe(false)
    expect(isOfflineTransportError(new ArkmePluginError('arkme-http-error', 'Arkme 服务返回 HTTP 503', true, 502, { upstreamStatus: 503 }))).toBe(false)
    expect(isOfflineTransportError(new ArkmePluginError('arkme-http-error', 'Arkme 服务返回 HTTP 504', true, 502, { upstreamStatus: 504 }))).toBe(false)
    expect(isOfflineTransportError(new ArkmePluginError('arkme-response-invalid', '无效响应', true, 502))).toBe(false)
    expect(isOfflineTransportError(Object.assign(new Error('Abort'), { name: 'AbortError' }))).toBe(false)
    expect(isOfflineTransportError(new TypeError('fetch failed', { cause: Object.assign(new Error('self signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }) }))).toBe(false)
    expect(isOfflineTransportError(new TypeError('fetch failed', { cause: new Error('TLS handshake failed') }))).toBe(false)
    expect(isOfflineTransportError(new Error('407 Proxy Authentication Required'))).toBe(false)
    expect(isOfflineTransportError(Object.assign(new Error('Service Unavailable'), { httpStatus: 503 }))).toBe(false)
    expect(isOfflineTransportError(Object.assign(new Error('Upstream 503'), { httpStatus: 503, upstreamStatus: 503, cause: Object.assign(new Error('conn'), { code: 'ECONNREFUSED' }) }))).toBe(false)
    expect(isOfflineTransportError(Object.assign(new Error('Local offline wrapper'), { httpStatus: 503, cause: Object.assign(new Error('offline'), { code: 'ENETUNREACH' }) }))).toBe(true)
  })
})
