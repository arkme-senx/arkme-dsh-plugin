import { officialNotifications } from '../src/client/official-notification-store.js'
import { miniAppNotifications } from '../src/client/miniapp-notification-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import * as topicDirectories from '../src/client/self-topic-directory-cache.js'
import { arkmeCalendarInvalidations } from '../src/client/calendar-invalidation-store.js'
import { arkmeAttentionSummary } from '../src/client/attention-summary-store.js'
import { createElement, useSyncExternalStore } from 'react'
import * as clientApi from '../src/client/api.js'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as providerInstance from '../src/client/provider-instance-runtime.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { selfTopicDirectory, resetSelfTopicDirectories } from '../src/client/self-topic-directory-cache.js'
import { arkmeChatDirectory, arkmeChatTimelineDelta, arkmeInterwovenInvalidation } from '../src/client/chat-directory-store.js'
import { arkmeSelfPrivacyAuthority } from '../src/client/self-privacy-authority.js'
import { arkmeMessageReadReceipts } from '../src/client/message-read-receipt-store.js'
import { arkmeConversationMembers } from '../src/client/conversation-members-store.js'
import { arkmeMemberEvents } from '../src/client/member-event-cache.js'
import {
  arkmeChatDeltaCalendarDateStamps,
  arkmeChatDeltaSourceKeys,
  arkmeSelectedBotAffectedByChatDelta,
  useArkmeRealtimeClientEvents,
} from '../src/client/realtime-client-events.js'
import type { ArkmeAuthSnapshot, ArkmeBotSummary, ArkmeChatClientEvent } from '../src/types.js'
import {subscribeTeamMessageChanges,subscribeTeamWorkspaceChanges} from '../src/client/team-messaging-events.js'
import { subscribeLoginDeviceChanges } from '../src/client/login-device-events.js'
import { subscribeMiniAppHostEvents } from '../src/client/miniapp-window.js'
import { recordingRealtimeSignals } from '../src/client/recordings/recording-realtime-signal.js'
import { useProfileRevision } from '../src/client/profile-change-store.js'

it('routes device updates within the active account and accepts a same-revision reconnect snapshot', async () => {
  let socket!: FakeWebSocket
  class FakeWebSocket {
    onopen: (() => void) | null = null
    onclose: (() => void) | null = null
    onmessage: ((event: MessageEvent<string>) => void) | null = null
    constructor() { socket = this }
    close() {}
  }
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false })
  function Harness() { useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false); return null }
  const changed = vi.fn()
  const stop = subscribeLoginDeviceChanges('test:42', changed)
  let renderer!: ReactTestRenderer
  const deliver = (event: object) => socket.onmessage?.({ data: JSON.stringify({ providerInstanceId: 'profile-host', ...event }) } as MessageEvent<string>)
  const baseline = { type: 'reconcile', revision: 4, connected: true, loginDevicesConnection: { accountScope: 'test:42', connected: true } }
  try {
    await act(async () => { renderer = create(createElement(Harness)); })
    await act(async () => { socket.onopen?.(); deliver(baseline) })
    expect(changed.mock.calls).toEqual([[true]])
    await act(async () => {
      deliver({ type: 'login-devices-changed', revision: 5, accountScope: 'prod:42', connected: true })
      deliver({ type: 'login-devices-changed', revision: 6, accountScope: 'test:42', connected: true })
      socket.onclose?.()
    })
    expect(changed.mock.calls).toEqual([[true], [true], [false]])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
      socket.onopen?.()
      deliver({ ...baseline, revision: 6 })
    })
    expect(changed.mock.calls).toEqual([[true], [true], [false], [true]])
  } finally {
    stop()
    await act(async () => renderer?.unmount())
    vi.useRealTimers()
  }
})

it('restores recordingRealtimeSignals connected state across same-revision WebSocket reconnects without stale downgrades', async () => {
  let socket!: FakeWebSocket
  class FakeWebSocket {
    onopen: (() => void) | null = null
    onclose: (() => void) | null = null
    onmessage: ((event: MessageEvent<string>) => void) | null = null
    constructor() { socket = this }
    close() {}
  }
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false })
  recordingRealtimeSignals.reset()
  function Harness() { useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false); return null }
  const wakes: string[] = []
  const unsubscribe = recordingRealtimeSignals.subscribe('test:42', event => {
    if (event.kind === 'wake') wakes.push(event.reason)
  })
  let renderer!: ReactTestRenderer
  const deliver = (event: object) => socket.onmessage?.({ data: JSON.stringify({ providerInstanceId: 'profile-host', ...event }) } as MessageEvent<string>)
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    await act(async () => {
      socket.onopen?.()
      deliver({ type: 'reconcile', revision: 4, connected: true })
    })
    expect(recordingRealtimeSignals.isConnected('test:42')).toBe(true)

    // Local WS drops -> connected becomes false.
    await act(async () => { socket.onclose?.() })
    expect(recordingRealtimeSignals.isConnected('test:42')).toBe(false)

    // Reconnect to the same Host with the same revision (4) and connected=true:
    // connected MUST recover to true without emitting a duplicate reconcile wake.
    wakes.length = 0
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
      socket.onopen?.()
      deliver({ type: 'reconcile', revision: 4, connected: true })
    })
    expect(recordingRealtimeSignals.isConnected('test:42')).toBe(true)
    expect(wakes).toEqual([])

    // Reconnect to the same Host with the same revision (4) and connected=false -> stays false.
    await act(async () => { socket.onclose?.() })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
      socket.onopen?.()
      deliver({ type: 'reconcile', revision: 4, connected: false })
    })
    expect(recordingRealtimeSignals.isConnected('test:42')).toBe(false)

    // Stale lower-revision reconcile (revision 2 < observed 4) MUST NOT falsely flip connected to true.
    await act(async () => { socket.onclose?.() })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
      socket.onopen?.()
      deliver({ type: 'reconcile', revision: 2, connected: true })
    })
    expect(recordingRealtimeSignals.isConnected('test:42')).toBe(false)

    // Unstamped host (providerInstanceId omitted) same-revision reconnect also recovers connected=true.
    await act(async () => renderer?.unmount())
    recordingRealtimeSignals.reset()
    await act(async () => { renderer = create(createElement(Harness)) })
    const deliverUnstamped = (event: object) => socket.onmessage?.({ data: JSON.stringify(event) } as MessageEvent<string>)
    await act(async () => {
      socket.onopen?.()
      deliverUnstamped({ type: 'reconcile', revision: 7, connected: true })
    })
    expect(recordingRealtimeSignals.isConnected('test:42')).toBe(true)
    await act(async () => { socket.onclose?.() })
    expect(recordingRealtimeSignals.isConnected('test:42')).toBe(false)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
      socket.onopen?.()
      deliverUnstamped({ type: 'reconcile', revision: 7, connected: true })
    })
    expect(recordingRealtimeSignals.isConnected('test:42')).toBe(true)
  } finally {
    unsubscribe()
    await act(async () => renderer?.unmount())
    recordingRealtimeSignals.reset()
    vi.useRealTimers()
  }
})

it('routes self-profile-updated events to publishProfileChange only for the active accountScope', async () => {
  let socket!: FakeWebSocket
  class FakeWebSocket {
    onopen: (() => void) | null = null
    onclose: (() => void) | null = null
    onmessage: ((event: MessageEvent<string>) => void) | null = null
    constructor() { socket = this }
    close() {}
  }
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false })
  const revisions: number[] = []
  function Harness() {
    useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 11, environment: 'prod' }, 1, false)
    revisions.push(useProfileRevision())
    return null
  }
  let renderer!: ReactTestRenderer
  const deliver = (event: object) => socket.onmessage?.({ data: JSON.stringify({ providerInstanceId: 'profile-host', ...event }) } as MessageEvent<string>)
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    const initialRevision = revisions.at(-1)!
    await act(async () => {
      socket.onopen?.()
      deliver({ type: 'reconcile', revision: 1, connected: true })
      deliver({
        type: 'self-profile-updated',
        revision: 2,
        accountScope: 'test:11',
        snapshot: { profile: { userId: 11, displayName: 'Wrong Env', nickname: 'Wrong Env', avatarRef: 'arkme-profile-image-v1.other.sig', arkmeId: 'x', accountType: 1, createdAt: 1, bindings: {}, contact: {} }, cachedAtMillis: 100, revision: 2 },
      })
    })
    expect(revisions.at(-1)).toBe(initialRevision)
    await act(async () => {
      deliver({
        type: 'self-profile-updated',
        revision: 3,
        accountScope: 'prod:11',
        snapshot: { profile: { userId: 11, displayName: 'Tison', nickname: 'Tison', avatarRef: 'arkme-profile-image-v1.fresh.sig', arkmeId: 'arkmets', accountType: 2, createdAt: 1, bindings: {}, contact: {} }, cachedAtMillis: 200, revision: 3 },
      })
    })
    expect(revisions.at(-1)).toBe(initialRevision + 1)
  } finally {
    await act(async () => renderer?.unmount())
  }
})

it('delivers opaque Team change scope and retains conservative reconnect invalidation',async()=>{
  let socket!:FakeWebSocket
  class FakeWebSocket {onopen=null;onmessage:((event:MessageEvent<string>)=>void)|null=null;constructor(){socket=this}close(){}}
  vi.stubGlobal('WebSocket',FakeWebSocket)
  vi.spyOn(arkmeAuthStore,'refresh').mockResolvedValue()
  vi.spyOn(clientApi,'callArkme').mockResolvedValue({items:[],hasMore:false})
  function Harness(){useArkmeRealtimeClientEvents({status:'authenticated',userId:42,environment:'test'},1,false);return null}
  const changed=vi.fn(),workspace=vi.fn(),stop=subscribeTeamMessageChanges(changed),stopWorkspace=subscribeTeamWorkspaceChanges(workspace)
  let renderer!:ReactTestRenderer
  try{
    await act(async()=>{renderer=create(createElement(Harness))})
    const change={kind:'team.message.changed',messageKey:'message-key',conversationKeys:['conversation-key']}
    await act(async()=>socket.onmessage?.({data:JSON.stringify({type:'reconcile',revision:0,refresh:'if-stale',connected:true})} as MessageEvent<string>))
    expect(changed).not.toHaveBeenCalled()
    expect(workspace).not.toHaveBeenCalled()
    await act(async()=>socket.onmessage?.({data:JSON.stringify({type:'team-invalidated',revision:1,change})} as MessageEvent<string>))
    expect(changed).toHaveBeenLastCalledWith('test:42',false,change)
    await act(async()=>socket.onmessage?.({data:JSON.stringify({type:'team-invalidated',revision:2,receiptOnly:true})} as MessageEvent<string>))
    expect(changed).toHaveBeenLastCalledWith('test:42',true,undefined)
    await act(async()=>socket.onmessage?.({data:JSON.stringify({type:'reconcile',revision:3})} as MessageEvent<string>))
    expect(changed).toHaveBeenLastCalledWith('test:42',false,undefined)
    const privateCalls=changed.mock.calls.length
    await act(async()=>socket.onmessage?.({data:JSON.stringify({type:'team-invalidated',revision:4,change:{kind:'team.group.source.changed',canonicalChatSourceKey:'arkme-chat-v1.group-src'}})} as MessageEvent<string>))
    expect(workspace).toHaveBeenLastCalledWith('test:42','arkme-chat-v1.group-src','source')
    await act(async()=>socket.onmessage?.({data:JSON.stringify({type:'team-invalidated',revision:5,change:{kind:'team.group.timeline.changed',canonicalChatSourceKey:'arkme-chat-v1.group-tl'}})} as MessageEvent<string>))
    expect(workspace).toHaveBeenLastCalledWith('test:42','arkme-chat-v1.group-tl','timeline')
    await act(async()=>socket.onmessage?.({data:JSON.stringify({type:'team-invalidated',revision:6,change:{kind:'team.group.changed'}})} as MessageEvent<string>))
    expect(workspace).toHaveBeenLastCalledWith('test:42',undefined,'membership')
    expect(changed).toHaveBeenCalledTimes(privateCalls)
  }finally{stop();stopWorkspace();await act(async()=>renderer?.unmount())}
})

const selectedBot: ArkmeBotSummary = {
  botRef: 'bot-ref', name: 'Chat Bot', provider: 'webhook', description: '', status: 'online',
  directChatAvailable: true, privateChatOutboundEnabled: true, conversationProjection: 'chat',
  chatSourceKey: 'selected-chat-key',
}
const delta: Extract<ArkmeChatClientEvent, { type: 'sessions-delta' }> = {
  type: 'sessions-delta', revision: 1,
  updates: [{
    sourceKey: 'selected-chat-key',
    source: { sourceRef: 'source-ref', sourceKey: 'selected-chat-key', kind: 'private_chat', displayName: 'Chat', activeAtMillis: 1, unreadCount: 1 },
    timelineItems: [],
  }],
}

beforeEach(() => {
  arkmeSelfPrivacyAuthority.reset()
  arkmeChatDirectory.activateAccount(undefined)
  // These routing tests supply only sources.list responses; instance transport is independent.
  vi.spyOn(providerInstance, 'reconcileArkmeProviderInstance').mockResolvedValue(false)
})

afterEach(() => {
  arkmeSelfPrivacyAuthority.reset()
  arkmeMemberEvents.activateAccount(undefined)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('routes committed-body hints only to bounded source caches in the active account without changing unread facts', async () => {
  let socket!: FakeWebSocket
  class FakeWebSocket {
    onopen = null
    onmessage: ((event: MessageEvent<string>) => void) | null = null
    constructor() { socket = this }
    close() {}
  }
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false })
  function Harness() { useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false); return null }
  let renderer!: ReactTestRenderer
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    const before = arkmeChatDirectory.getSnapshot()
    const progress = { accountKey: 'test:42', cycle: 1, revision: 1, phase: 'syncing', total: 100, completed: 50, pending: 50, terminal: 0 }
    const emit = async (revision: number, accountKey: string) => {
      await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'message-sync-progress', revision,
        progress: { ...progress, accountKey }, sourceKeys: Array.from({ length: 60 }, (_, i) => `source-${i}`) }) } as MessageEvent<string>) })
    }
    await emit(1, 'prod:42')
    expect(arkmeChatTimelineDelta.getSnapshotForSource('source-0').localCacheRevision).toBeUndefined()
    await emit(2, 'test:42')
    expect(arkmeChatTimelineDelta.getSnapshotForSource('source-0').localCacheRevision).toBe(1)
    expect(arkmeChatTimelineDelta.getSnapshotForSource('source-49').localCacheRevision).toBe(1)
    expect(arkmeChatTimelineDelta.getSnapshotForSource('source-50').localCacheRevision).toBeUndefined()
    expect(arkmeChatDirectory.getSnapshot()).toBe(before)
    arkmeChatTimelineDelta.activateAccount('test:43')
    expect(arkmeChatTimelineDelta.getSnapshotForSource('source-0').localCacheRevision).toBeUndefined()
  } finally { await act(async () => renderer?.unmount()) }
})

it.each([
  { visibilityState: 'hidden', focused: true },
  { visibilityState: 'visible', focused: false },
] as const)('retains private/group message bodies while $visibilityState and focused=$focused', async state => {
  let socket!: FakeWebSocket
  class FakeWebSocket {
    onopen = null
    onmessage: ((event: MessageEvent<string>) => void) | null = null
    constructor() { socket = this }
    close() {}
  }
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    visibilityState: state.visibilityState, hasFocus: () => state.focused,
  }))
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  const reads = vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false })
  function Harness() { useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false); return null }
  let renderer!: ReactTestRenderer
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    await act(async () => { arkmeChatDirectory.publish([]) })
    const updates = (['private_chat', 'group_chat'] as const).map(kind => ({
      sourceKey: kind,
      source: { ...delta.updates[0]!.source, sourceRef: `${kind}-ref`, sourceKey: kind, kind, latestSequence: 9 },
      timelineItems: [{ itemUid: `${kind}-9`, sequence: 9, senderName: '同事', isMe: false,
        sendAtMillis: 9, textContent: '后台收到的正文', status: 1 }],
    }))
    const upsert = vi.spyOn(arkmeChatDirectory, 'upsertMany')
    const directoryRefresh = vi.fn()
    const unsubscribeDirectory = arkmeInterwovenInvalidation.subscribeDirectory(directoryRefresh)
    try {
      await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'timeline-items', revision: 1,
        source: updates[0]!.source, items: updates[0]!.timelineItems }) } as MessageEvent<string>) })
      expect(arkmeChatTimelineDelta.getSnapshotForSource('private_chat').items).toEqual(updates[0]!.timelineItems)
      expect(upsert).not.toHaveBeenCalled()
      await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'sessions-delta', revision: 2, updates }) } as MessageEvent<string>) })
      for (const update of updates) {
        expect(arkmeChatTimelineDelta.getSnapshotForSource(update.sourceKey).items).toEqual(update.timelineItems)
        expect(arkmeChatDirectory.getSnapshot().sources.find(source => source.sourceKey === update.sourceKey)?.unreadCount).toBe(1)
      }
      expect(directoryRefresh).toHaveBeenCalledWith(undefined, false, 'group-session-delta-unscoped')
      directoryRefresh.mockClear()
      await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'sessions-delta', revision: 3,
        updates: [{ ...updates[0], timelineItems: [] }],
      }) } as MessageEvent<string>) })
      await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'read-ack', revision: 4,
        sourceKind: 'private_chat', sourceRef: 'private_chat-ref', sourceKey: 'private_chat',
        effectiveReadSequence: 9, unreadCount: 2, latestSequence: 11,
      }) } as MessageEvent<string>) })
      expect(directoryRefresh).not.toHaveBeenCalled()
      await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'read-ack', revision: 5,
        sourceKind: 'group_chat', sourceRef: 'group_chat-ref', sourceKey: 'group_chat',
        effectiveReadSequence: 9, unreadCount: 0, latestSequence: 9,
      }) } as MessageEvent<string>) })
      expect(directoryRefresh).toHaveBeenCalledWith(undefined, false, 'read-ack')
      directoryRefresh.mockClear()
      await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'sessions-delta', revision: 6,
        updates: [{ ...updates[1], interactionSourceKeys: ['private_chat'], reconcileInteractionRead: true }],
      }) } as MessageEvent<string>) })
      expect(directoryRefresh.mock.calls).toEqual([
        [['private_chat'], false, 'session-delta-unscoped'],
        [undefined, false, 'group-read-cursor'],
      ])
      expect(arkmeChatDirectory.getSnapshot().sources.find(source => source.sourceKey === 'private_chat'))
        .toMatchObject({ latestSequence: 11, unreadCount: 2 })
      expect(reads.mock.calls.some(([operation]) => operation === 'source.mark-read')).toBe(false)
      await act(async () => { arkmeChatTimelineDelta.activateAccount('test:43') })
      for (const update of updates) expect(arkmeChatTimelineDelta.getSnapshotForSource(update.sourceKey).items).toEqual([])
    } finally { unsubscribeDirectory() }
  } finally { await act(async () => { renderer.unmount() }) }
})

it('revalidates archive membership without clearing directory rows or refreshing content', async () => {
  let socket!: FakeWebSocket
  class FakeWebSocket {
    onopen: (() => void) | null = null
    onmessage: ((event: MessageEvent<string>) => void) | null = null
    constructor() { socket = this }
    close() {}
  }
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  const directory = vi.spyOn(topicDirectories, 'invalidateSelfTopicDirectories').mockImplementation(() => {})
  const interwoven = vi.spyOn(arkmeInterwovenInvalidation, 'invalidate')
  const calendar = vi.spyOn(arkmeCalendarInvalidations, 'publishAll')
  function Harness() { useArkmeRealtimeClientEvents({status: 'authenticated', userId: 42, environment: 'test'}, 1, false); return null }
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(createElement(Harness)) })
  const contentRevision = arkmeUi.getRecordRevision()
  const directoryRevision = arkmeUi.getTopicDirectoryRevision()
  const selfPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
  await act(async () => { socket.onmessage?.({data: JSON.stringify({type: 'projection-invalidated', projection: 'topic-directory', revision: 1})} as MessageEvent<string>) })
  expect(directory).toHaveBeenCalledExactlyOnceWith()
  expect(arkmeUi.getTopicDirectoryRevision()).toBe(directoryRevision + 1)
  expect(arkmeUi.getRecordRevision()).toBe(contentRevision)
  expect(arkmeUi.getSelfPrivacyRevision()).toBe(selfPrivacyRevision)
  expect(interwoven).not.toHaveBeenCalled()
  expect(calendar).not.toHaveBeenCalled()
  await act(async () => {
    socket.onmessage?.({data: JSON.stringify({type: 'projection-invalidated', projection: 'topic-directory', revision: 2, hard: true, accountScope: 'test:99'})} as MessageEvent<string>)
  })
  expect(directory).toHaveBeenCalledTimes(1)
  expect(arkmeUi.getSelfPrivacyRevision()).toBe(selfPrivacyRevision)
  await act(async () => {
    socket.onmessage?.({data: JSON.stringify({type: 'projection-invalidated', projection: 'topic-directory', revision: 3, hard: true, accountScope: 'test:42'})} as MessageEvent<string>)
  })
  expect(directory).toHaveBeenNthCalledWith(2, true, 42)
  expect(arkmeUi.getTopicDirectoryRevision()).toBe(directoryRevision + 2)
  expect(arkmeUi.getRecordRevision()).toBe(contentRevision)
  expect(arkmeUi.getSelfPrivacyRevision()).toBe(selfPrivacyRevision + 1)
  expect(calendar).toHaveBeenCalledWith({ hard: true })
  await act(async () => { renderer.unmount() })
})

describe('Chat-owned Bot realtime invalidation', () => {
  it('matches only an exact opaque source key for the currently selected Chat Bot', () => {
    expect(arkmeSelectedBotAffectedByChatDelta(selectedBot, delta)).toBe(true)
    expect(arkmeSelectedBotAffectedByChatDelta(
      { ...selectedBot, chatSourceKey: 'other-key' }, delta,
    )).toBe(false)
    expect(arkmeSelectedBotAffectedByChatDelta(
      { ...selectedBot, conversationProjection: 'record', chatSourceKey: undefined }, delta,
    )).toBe(false)
    expect(arkmeSelectedBotAffectedByChatDelta(undefined, delta)).toBe(false)
  })

  it('does not infer identity from source refs or missing keys', () => {
    expect(arkmeSelectedBotAffectedByChatDelta(selectedBot, {
      ...delta,
      updates: [{ ...delta.updates[0]!, sourceKey: undefined, source: { ...delta.updates[0]!.source, sourceRef: 'selected-chat-key', sourceKey: undefined } }],
    })).toBe(false)
    expect(arkmeSelectedBotAffectedByChatDelta(selectedBot, {
      ...delta,
      updates: [{ ...delta.updates[0]!, source: { ...delta.updates[0]!.source, kind: 'group_chat' } }],
    })).toBe(false)
  })

  it('derives the exact scoped invalidation keys carried by a sessions delta', () => {
    expect(arkmeChatDeltaSourceKeys({
      ...delta,
      updates: [
        delta.updates[0]!,
        { ...delta.updates[0]!, sourceKey: 'other-key', source: { ...delta.updates[0]!.source, sourceKey: 'stale-key' } },
        delta.updates[0]!,
      ],
    })).toEqual(['selected-chat-key', 'other-key'])
  })

  it('derives Calendar dates from authoritative source and timeline timestamps', () => {
    expect(arkmeChatDeltaCalendarDateStamps({
      ...delta,
      updates: [{
        ...delta.updates[0]!,
        source: { ...delta.updates[0]!.source, activeAtMillis: 100 },
        timelineItems: [{
          itemUid: 'message-1', senderName: '联系人', isMe: false, sendAtMillis: 200,
          title: '', textContent: '消息', status: 1, sequence: 1,
        }, {
          itemUid: 'message-2', senderName: '联系人', isMe: false, sendAtMillis: 200,
          title: '', textContent: '重复日期提示', status: 1, sequence: 2,
        }],
      }],
    })).toEqual([100, 200])
  })
})

describe('realtime reconcile routing', () => {
  it('keeps topic rows mounted through a burst of record hints and atomically applies one refresh', async () => {
    vi.useFakeTimers()
    let channel!: FakeWebSocket
    class FakeWebSocket {
      onopen = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor() { channel = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const auth: ArkmeAuthSnapshot = { status: 'authenticated', userId: 42, environment: 'test' }
    const rows = [
      { sourceRef: 'self', kind: 'send_to_self', displayName: '全部' },
      { sourceRef: 'default', kind: 'default_category', displayName: '未分类' },
      { sourceRef: 'old', topicHierarchyKey: 'old', kind: 'topic', displayName: '已有主题' },
    ]
    const reads = vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: rows, hasMore: false })
    function Harness() { useArkmeRealtimeClientEvents(auth, 1, false); return null }
    let renderer!: ReactTestRenderer
    let off = () => {}
    try {
      await act(async () => { renderer = create(createElement(Harness)) })
      const cache = selfTopicDirectory(42, 'test')
      await cache.ensure()
      const sizes: number[] = []
      off = cache.subscribe(() => { sizes.push(cache.getSnapshot().sources.length) })
      const refreshed = Promise.withResolvers<unknown>()
      reads.mockReturnValue(refreshed.promise)
      await act(async () => {
        for (const revision of [10, 11, 12]) channel.onmessage?.({ data: JSON.stringify({
          type: 'projection-invalidated', projection: 'record', revision,
        }) } as MessageEvent<string>)
        await vi.advanceTimersByTimeAsync(250)
      })
      expect(cache.getSnapshot().sources).toEqual(rows)
      expect(reads.mock.calls.filter(([op]) => op === 'sources.list')).toHaveLength(2)
      // An authoritative removal (including a now-private topic) must still take effect.
      refreshed.resolve({ items: rows.slice(0, 2), hasMore: false })
      await cache.ensure()
      expect(cache.getSnapshot().sources).toEqual(rows.slice(0, 2))
      expect(sizes).not.toContain(0)
    } finally {
      off()
      if (renderer) await act(async () => { renderer.unmount() })
      resetSelfTopicDirectories()
      vi.useRealTimers()
    }
  })
  it('joins startup instance preparation on first connection without clearing a newly loaded directory', async () => {
    let channel!: { onopen: (() => void) | null }
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onmessage = null
      constructor() { channel = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
    const prepared = Promise.withResolvers<boolean>()
    vi.mocked(providerInstance.reconcileArkmeProviderInstance).mockReturnValue(prepared.promise)
    const reads = vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ directory: 'root', items: [], hasMore: false })
    const readiness: boolean[] = []
    const unsubscribe = arkmeChatDirectory.subscribe(() => { readiness.push(arkmeChatDirectory.getSnapshot().baselineReady) })
    const auth: ArkmeAuthSnapshot = { status: 'authenticated', userId: 84, environment: 'test' }
    function Harness() { useArkmeRealtimeClientEvents(auth, 1, true); return null }
    let renderer!: ReactTestRenderer
    try {
      await act(async () => { renderer = create(createElement(Harness)) })
      await act(async () => { channel.onopen?.(); channel.onopen?.() })
      expect(reads.mock.calls.filter(([operation]) => operation === 'sources.list')).toHaveLength(0)
      await act(async () => { prepared.resolve(true) })
      expect(reads.mock.calls.filter(([operation]) => operation === 'sources.list')).toHaveLength(1)
      expect(providerInstance.reconcileArkmeProviderInstance).toHaveBeenCalledTimes(1)
      expect(arkmeChatDirectory.getSnapshot().baselineReady).toBe(true)
      expect(readiness.slice(readiness.indexOf(true))).not.toContain(false)
    } finally {
      unsubscribe()
      if (renderer !== undefined) await act(async () => { renderer.unmount() })
    }
  })

  it('updates a mounted directory after a policy notification read fails transiently, without another event or focus', async () => {
    vi.useFakeTimers()
    let channel!: FakeWebSocket
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor() { channel = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
    const row = { sourceKey: 'group', sourceRef: 'group-ref', kind: 'group_chat' as const,
      displayName: '群聊', activeAtMillis: 1, unreadCount: 3, latestPreview: '消息保持',
      isPinned: false, chatPolicyUpdatedAtMillis: 1000 }
    const read = vi.spyOn(clientApi, 'callArkme')
      .mockRejectedValueOnce(new clientApi.ArkmeClientError({ code: 'arkme-code-1002', message: '服务器繁忙', retryable: true }))
      .mockResolvedValue({ directory: 'root', items: [{ ...row, isPinned: true, chatPolicyUpdatedAtMillis: 2000 }], hasMore: false })
    const auth: ArkmeAuthSnapshot = { status: 'authenticated', userId: 42, environment: 'test' }
    function Harness() {
      useArkmeRealtimeClientEvents(auth, 1, false)
      const snapshot = useSyncExternalStore(arkmeChatDirectory.subscribe, arkmeChatDirectory.getSnapshot)
      return createElement('div', null, snapshot.isRefreshing ? '刷新中' : snapshot.sources[0]?.isPinned ? '已置顶' : '未置顶')
    }
    let renderer!: ReactTestRenderer
    try {
      await act(async () => { renderer = create(createElement(Harness)) })
      await act(async () => { arkmeChatDirectory.publish([row]) })
      await act(async () => {
        channel.onmessage?.({ data: JSON.stringify({ type: 'chat-policy-invalidated', revision: 1 }) } as MessageEvent<string>)
      })
      expect(renderer.toJSON()).toMatchObject({ children: ['未置顶'] })
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      expect(renderer.toJSON()).toMatchObject({ children: ['已置顶'] })
      expect(read).toHaveBeenCalledTimes(2)
      expect(read.mock.calls.every(([operation]) => operation === 'sources.list')).toBe(true)
      expect(arkmeChatDirectory.getSnapshot().sources[0]).toMatchObject({ latestPreview: '消息保持', unreadCount: 3 })
    } finally {
      if (renderer !== undefined) await act(async () => { renderer.unmount() })
      vi.useRealTimers()
    }
  })

  it('applies reconnect pins without triggering directory, message, receipt or notification refreshes', async () => {
    let channel!: FakeWebSocket
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor() { channel = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
    const receipts = vi.spyOn(arkmeMessageReadReceipts, 'reconcile').mockImplementation(() => undefined)
    const interwoven = vi.spyOn(arkmeInterwovenInvalidation, 'invalidate')
    const refresh = vi.spyOn(arkmeChatDirectory, 'refreshRoot').mockResolvedValue([])
    function Harness() {
      useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false)
      return null
    }
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(createElement(Harness)) })
    const row = { sourceKey: 'bound-chat', sourceRef: 'current-ref', kind: 'group_chat' as const,
      displayName: '群聊', activeAtMillis: 1, unreadCount: 3, latestSequence: 10,
      isPinned: false, chatPolicyUpdatedAtMillis: 1000 }
    arkmeChatDirectory.publish([row])
    receipts.mockClear()
    interwoven.mockClear()
    await act(async () => {
      channel.onmessage?.({ data: JSON.stringify({ type: 'chat-pins-reconciled', revision: 1,
        pins: [{ sourceKey: 'bound-chat', pinned: true, policyUpdatedAtMillis: 3000 }] }) } as MessageEvent<string>)
    })
    expect(arkmeChatDirectory.getSnapshot().sources).toEqual([{ ...row, isPinned: true, chatPolicyUpdatedAtMillis: 3000 }])
    expect(refresh).not.toHaveBeenCalled()
    expect(receipts).not.toHaveBeenCalled()
    expect(interwoven).not.toHaveBeenCalled()
    await act(async () => { renderer.unmount() })
  })

  it('refreshes directory and interaction permissions for policy changes, deduplicating revisions', async () => {
    let source!: FakeWebSocket
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor() { source = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
    const receipts = vi.spyOn(arkmeMessageReadReceipts, 'reconcile').mockImplementation(() => undefined)
    const interwoven = vi.spyOn(arkmeInterwovenInvalidation, 'invalidate')
    const invalidate = vi.spyOn(arkmeChatDirectory, 'invalidateRoot')
    const refresh = vi.spyOn(arkmeChatDirectory, 'refreshRoot').mockResolvedValue([])
    function Harness() {
      useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false)
      return null
    }
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(createElement(Harness)) })
    receipts.mockClear()
    interwoven.mockClear()
    await act(async () => {
      const event = { data: JSON.stringify({ type: 'chat-policy-invalidated', revision: 1 }) } as MessageEvent<string>
      source.onmessage?.(event)
      source.onmessage?.(event)
    })
    expect(invalidate).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenCalledExactlyOnceWith({ force: true, silent: true })
    expect(invalidate.mock.invocationCallOrder[0]).toBeLessThan(refresh.mock.invocationCallOrder[0]!)
    expect(receipts).not.toHaveBeenCalled()
    expect(interwoven).toHaveBeenCalledOnce()
    await act(async () => { renderer.unmount() })
  })

  it('clears member-event memory on logout even when no conversation is mounted',async()=>{
    class FakeWebSocket { onopen=null;onmessage=null;close(){} }
    vi.stubGlobal('WebSocket',FakeWebSocket)
    vi.spyOn(arkmeAuthStore,'refresh').mockResolvedValue()
    vi.spyOn(arkmeMessageReadReceipts,'reconcile').mockImplementation(()=>undefined)
    function Harness({auth}:{auth:ArkmeAuthSnapshot}) {useArkmeRealtimeClientEvents(auth,1,false);return null}
    const auth:ArkmeAuthSnapshot={status:'authenticated',userId:42,environment:'test'}
    let renderer!:ReactTestRenderer
    await act(async()=>{renderer=create(createElement(Harness,{auth}))})
    const initial=arkmeMemberEvents.attach('test:42','group',async()=>({items:[{eventId:'secret',occurredAtMillis:100,type:'left',displayName:'李四'}],hasMore:false}),()=>{})
    await initial.timeline.enterWindow(0,1000,'latest');initial.release()
    await act(async()=>{renderer.update(createElement(Harness,{auth:{status:'logged-out',environment:'test'}}))})
    await act(async()=>{renderer.update(createElement(Harness,{auth}))})
    const read=vi.fn(async()=>({items:[],hasMore:false}))
    const next=arkmeMemberEvents.attach('test:42','group',read,()=>{})
    await next.timeline.enterWindow(0,1000,'latest')
    expect(read).toHaveBeenCalledTimes(1)
    expect(next.timeline.snapshot().events).toEqual([])
    next.release()
    await act(async()=>{renderer.unmount()})
  })

  it('refreshes members for a join without invalidating historical leave rows', async () => {
    let socket!: FakeWebSocket
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor() { socket = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
    const members = vi.spyOn(arkmeConversationMembers, 'invalidate').mockImplementation(() => {})
    const history = vi.spyOn(arkmeMemberEvents, 'invalidate')
    function Harness() { useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false); return null }
    let renderer!: ReactTestRenderer
    try {
      await act(async () => { renderer = create(createElement(Harness)) })
      await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'members-invalidated', revision: 1, sourceKey: 'group' }) } as MessageEvent<string>) })
      expect(members).toHaveBeenCalledWith('test:42', { sourceKey: 'group', sourceRef: '' })
      expect(history).not.toHaveBeenCalled()
    } finally { await act(async () => { renderer.unmount() }); arkmeConversationMembers.activateAccount(undefined) }
  })

  it('records a Host event hint for an inactive cached group without a background query',async()=>{
    vi.useFakeTimers();vi.setSystemTime(1000)
    let source!:FakeWebSocket
    class FakeWebSocket {
      onopen:(()=>void)|null=null
      onmessage:((event:MessageEvent<string>)=>void)|null=null
      constructor(){source=this}
      close(){}
    }
    vi.stubGlobal('WebSocket',FakeWebSocket)
    vi.spyOn(arkmeAuthStore,'refresh').mockResolvedValue()
    vi.spyOn(arkmeMessageReadReceipts,'reconcile').mockImplementation(()=>undefined)
    const refresh=vi.spyOn(arkmeChatDirectory,'refreshRoot').mockResolvedValue([])
    function Harness(){useArkmeRealtimeClientEvents({status:'authenticated',userId:42,environment:'test'},1,false);return null}
    let renderer!:ReactTestRenderer
    await act(async()=>{renderer=create(createElement(Harness))})
    let reads=0
    const read=async()=>{reads++;return {items:[],hasMore:false}}
    const initial=arkmeMemberEvents.attach('test:42','group',read,()=>{})
    await initial.timeline.enterWindow(0,1000,'latest');initial.release()
    await act(async()=>{
      source.onmessage?.({data:JSON.stringify({type:'member-events-invalidated',revision:1,sourceKey:'group',eventId:'new',occurredAtMillis:1100})} as MessageEvent<string>)
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(reads).toBe(1)
    expect(refresh).not.toHaveBeenCalled()
    const next=arkmeMemberEvents.attach('test:42','group',read,()=>{})
    await next.timeline.enterWindow(0,4000,'latest')
    expect(reads).toBe(2)
    next.release()
    await act(async()=>{renderer.unmount()})
    vi.useRealTimers()
  })
  it('does not refresh the directory when 75-second or lease reconnects publish refresh none', async () => {
    let source!: FakeWebSocket
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor(readonly url: string) { source = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
    const refreshRoot = vi.spyOn(arkmeChatDirectory, 'refreshRoot').mockResolvedValue([])
    const invalidate = vi.spyOn(arkmeInterwovenInvalidation, 'invalidate')
    vi.spyOn(arkmeMessageReadReceipts, 'reconcile').mockImplementation(() => undefined)

    function Harness() {
      useArkmeRealtimeClientEvents({
        status: 'authenticated', revision: 1, userId: 10001, environment: 'prod',
      }, 1, false)
      return null
    }
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(createElement(Harness)) })

    await act(async () => {
      source.onmessage?.({ data: JSON.stringify({
        type: 'reconcile', revision: 1, connected: true, connectionGeneration: 2, refresh: 'none',
      }) } as MessageEvent<string>)
    })

    expect(source.url).toBe('/arkme-self/api/events')
    expect(invalidate).toHaveBeenCalledOnce()
    expect(refreshRoot).not.toHaveBeenCalled()
    await act(async () => { renderer.unmount() })
  })

  it('applies timeline deletions once even when no conversation is in the foreground', async () => {
    let source!: FakeWebSocket
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor(readonly url: string) { source = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
    vi.spyOn(arkmeMessageReadReceipts, 'reconcile').mockImplementation(() => undefined)
    const apply = vi.spyOn(arkmeChatTimelineDelta, 'applyTimelineChange')
    const invalidate = vi.spyOn(arkmeInterwovenInvalidation, 'invalidate')

    function Harness() {
      useArkmeRealtimeClientEvents({
        status: 'authenticated', revision: 1, userId: 10001, environment: 'prod',
      }, 1, false)
      return null
    }
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(createElement(Harness)) })
    vi.spyOn(arkmeChatDirectory, 'getSnapshot').mockReturnValue({
      ...arkmeChatDirectory.getSnapshot(),
      sources: [{ sourceKey: 'opaque-source', sourceRef: 'group-ref', kind: 'group_chat',
        displayName: 'Group', activeAtMillis: 1, unreadCount: 0 }],
    })
    await act(async () => {
      source.onmessage?.({ data: JSON.stringify({
        type: 'timeline-changed', revision: 1,
        sourceKey: 'opaque-source', timelineItemKey: 'opaque-item',
        changeKind: 'deleted', changeVersion: 123456, relationTerminal: true, throughSequence: 9,
      }) } as MessageEvent<string>)
    })
    expect(apply).toHaveBeenCalledWith({
      type: 'timeline-changed', revision: 1,
      sourceKey: 'opaque-source', timelineItemKey: 'opaque-item',
      changeKind: 'deleted', changeVersion: 123456, relationTerminal: true, throughSequence: 9,
    })
    await act(async () => {
      source.onmessage?.({ data: JSON.stringify({
        type: 'timeline-changed', revision: 2,
        sourceKey: 'opaque-source', timelineItemKey: 'opaque-item',
        changeKind: 'deleted', changeVersion: 123456, relationTerminal: true, throughSequence: 9,
      }) } as MessageEvent<string>)
    })
    expect(invalidate).toHaveBeenCalledExactlyOnceWith('opaque-source', undefined, true, 'timeline-deleted')
    await act(async () => {
      for (const [revision, payload] of [
        [3, { type: 'timeline-changed', sourceKey: 'host-private', sourceKind: 'private_chat', timelineItemKey: 'private-item',
          changeKind: 'deleted', changeVersion: 123457, relationTerminal: true, throughSequence: 9 }],
        [4, { type: 'timeline-changed', sourceKey: 'host-unknown', timelineItemKey: 'unknown-item',
          changeKind: 'deleted', changeVersion: 123458, relationTerminal: true, throughSequence: 9 }],
        [5, { type: 'projection-invalidated', projection: 'record', recordReconnect: true }],
        [6, { type: 'projection-invalidated', projection: 'record' }],
      ] as const) source.onmessage?.({ data: JSON.stringify({ revision, ...payload }) } as MessageEvent<string>)
    })
    expect(invalidate.mock.calls.slice(1)).toEqual([
      ['host-private', undefined, true, 'timeline-private-deleted'],
      ['host-unknown', undefined, true, 'timeline-changed'],
      [undefined, undefined, false, 'record-projection'],
    ])
    await act(async () => { renderer.unmount() })
  })
})


describe('Host epoch recovery', () => {
  it('accepts a new Host zero baseline, rejects old Host frames, and keeps same-Host revision ordering', async () => {
    let channel!: FakeWebSocket
    class FakeWebSocket {
      onopen: (() => void) | null = null
      onmessage: ((event: MessageEvent<string>) => void) | null = null
      constructor() { channel = this }
      close() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
    vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ instanceId: 'host-for-recovery-test' })
    vi.spyOn(arkmeChatDirectory, 'refreshRoot').mockResolvedValue([])
    function Harness() {
      useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 789, environment: 'test' }, 1, false)
      return null
    }
    let renderer!: ReactTestRenderer
    const send = async (providerInstanceId: string, revision: number, count: number, type = 'attention-summary') => {
      const summary = { badgeCount: count, mutedUnreadCount: 0, sessionCountWithUnread: count > 0 ? 1 : 0,
        hasAttention: false, summaryVersion: 100 + revision, updatedAtMillis: 100 + revision }
      await act(async () => { channel.onmessage?.({ data: JSON.stringify({ providerInstanceId, revision, type,
        ...(type === 'reconcile' ? { refresh: 'none', attentionSummary: summary } : { summary }),
      }) } as MessageEvent<string>) })
    }
    try {
      await act(async () => { renderer = create(createElement(Harness)) })
      await send('old', 100, 3, 'reconcile')
      expect(arkmeAttentionSummary.getSnapshot().summary?.badgeCount).toBe(3)
      await act(async () => { channel.onopen?.() })
      await send('new', 1, 0, 'reconcile')
      expect(arkmeAttentionSummary.getSnapshot().summary?.badgeCount).toBe(0)
      await send('old', 101, 3)
      await send('new', 0, 9)
      expect(arkmeAttentionSummary.getSnapshot().summary?.badgeCount).toBe(0)
      await send('new', 2, 4)
      await act(async () => { channel.onopen?.() })
      await send('new', 1, 0, 'reconcile')
      expect(arkmeAttentionSummary.getSnapshot().summary?.badgeCount).toBe(4)
    } finally { await act(async () => { renderer?.unmount() }) }
  })
})

it('does not clear a new Host directory again when the slower provider-instance lookup completes', async () => {
  let channel!: { onopen: (() => void) | null; onmessage: ((event: MessageEvent<string>) => void) | null }
  vi.stubGlobal('WebSocket', class {
    onopen = null; onmessage = null
    constructor() { channel = this }
    close() {}
  })
  const provider = await import('../src/client/provider-instance-runtime.js')
  let release!: (changed: boolean) => void
  vi.spyOn(provider, 'reconcileArkmeProviderInstance').mockImplementation(() => new Promise(resolve => { release = resolve }))
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  vi.spyOn(arkmeChatDirectory, 'refreshRoot').mockResolvedValue([])
  function Harness() { useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 3456, environment: 'test' }, 1, false); return null }
  let renderer!: ReactTestRenderer
  const emit = async (update: unknown) => { await act(async () => { channel.onmessage?.({ data: JSON.stringify(update) } as MessageEvent<string>) }) }
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    await emit({ type: 'reconcile', revision: 100, providerInstanceId: 'old', refresh: 'none' })
    await act(async () => { channel.onopen?.() })
    await emit({ type: 'reconcile', revision: 1, providerInstanceId: 'new', refresh: 'none' })
    await emit({ type: 'directory-update', revision: 2, providerInstanceId: 'new', page: { directory: 'root', items: [{ sourceRef: 'new-ref', sourceKey: 'stable-key', kind: 'private_chat', displayName: 'Recovered', unreadCount: 0, activeAtMillis: 1 }], hasMore: false,
      projection: { revision: 2, phase: 'complete', cachedAtMillis: 1, bots: [], visibility: [{ entryKind: 'source', entryRef: 'new-ref', hidden: false }] } } })
    await act(async () => { release(true) })
    expect(arkmeChatDirectory.getConversationSnapshot().sources).toHaveLength(1)
  } finally { await act(async () => { renderer.unmount() }) }
})

it('revalidates the local directory cache on same-Host reconnect without forcing an upstream scan', async () => {
  let channel!: { onopen: (() => void) | null; onmessage: ((event: MessageEvent<string>) => void) | null }
  vi.stubGlobal('WebSocket', class { onopen = null; onmessage = null; constructor() { channel = this } close() {} })
  const provider = await import('../src/client/provider-instance-runtime.js')
  vi.spyOn(provider, 'reconcileArkmeProviderInstance').mockResolvedValue(false)
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  const refresh = vi.spyOn(arkmeChatDirectory, 'refreshRoot').mockResolvedValue([])
  const invalidate = vi.spyOn(arkmeChatDirectory, 'invalidateRoot')
  function Harness() { useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 4567, environment: 'test' }, 1, false); return null }
  let renderer!: ReactTestRenderer
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    await act(async () => { channel.onmessage?.({ data: JSON.stringify({ type: 'reconcile', revision: 1, providerInstanceId: 'same', refresh: 'none' }) } as MessageEvent<string>) })
    await act(async () => { channel.onopen?.() })
    await act(async () => { channel.onmessage?.({ data: JSON.stringify({ type: 'reconcile', revision: 2, providerInstanceId: 'same', refresh: 'if-stale' }) } as MessageEvent<string>) })
    expect(invalidate).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenLastCalledWith({ force: false })
  } finally { await act(async () => { renderer.unmount() }) }
})

it('uses Host directory deltas for managed pin and visibility events without another Browser read', async () => {
  let channel!: { onmessage: ((event: MessageEvent<string>) => void) | null }
  vi.stubGlobal('WebSocket', class {
    onopen = null; onmessage = null
    constructor() { channel = this }
    close() {}
  })
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  const read = vi.spyOn(clientApi, 'callArkme')
  const refresh = vi.spyOn(arkmeChatDirectory, 'refreshRoot').mockResolvedValue([])
  const auth: ArkmeAuthSnapshot = { status: 'authenticated', userId: 42, environment: 'test' }
  function Harness() {
    useArkmeRealtimeClientEvents(auth, 1, false)
    const state = useSyncExternalStore(arkmeChatDirectory.subscribe, arkmeChatDirectory.getSnapshot)
    return createElement('div', null, state.sources[0]?.isPinned ? '已置顶' : '未置顶')
  }
  let renderer!: ReactTestRenderer
  const emit = async (event: unknown) => { await act(async () => { channel.onmessage?.({ data: JSON.stringify(event) } as MessageEvent<string>) }) }
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    read.mockClear(); refresh.mockClear()
    await emit({ type: 'chat-policy-invalidated', revision: 1, refresh: 'none' })
    await emit({ type: 'conversation-list-preference-invalidated', revision: 2, refresh: 'none' })
    await emit({ type: 'directory-update', revision: 3, page: { directory: 'root', items: [
      { sourceRef: 'ref', sourceKey: 'key', kind: 'private_chat', displayName: 'Chat', activeAtMillis: 1, unreadCount: 0, isPinned: true },
    ], hasMore: false, projection: { revision: 3, phase: 'complete', cachedAtMillis: 1, bots: [],
      visibility: [{ entryKind: 'source', entryRef: 'ref', hidden: true }] } } })
    expect(renderer.toJSON()).toMatchObject({ children: ['已置顶'] })
    expect(arkmeChatDirectory.getSnapshot().projection?.visibility).toEqual([{ entryKind: 'source', entryRef: 'ref', hidden: true }])
    expect(read).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
  } finally { if (renderer !== undefined) await act(async () => renderer.unmount()) }
})

it('official hints refresh only the official owner and reconnect reconciles it even without chat refresh', async () => {
  let socket!: { onmessage: ((event: MessageEvent<string>) => void) | null }
  class FakeWebSocket { onopen = null; onmessage = null; constructor() { socket = this }; close() {} }
  vi.stubGlobal('WebSocket', FakeWebSocket)
  const invalidate = vi.spyOn(officialNotifications, 'invalidate').mockImplementation(() => {})
  const invalidateMiniApp = vi.spyOn(miniAppNotifications, 'invalidate').mockImplementation(() => {})
  const records = vi.spyOn(arkmeInterwovenInvalidation, 'invalidate')
  vi.spyOn(clientApi, 'callArkme').mockResolvedValue({items: [], hasMore: false})
  function Harness() { useArkmeRealtimeClientEvents({status:'authenticated',userId:42,environment:'test'},1,false); return null }
  let renderer!: ReactTestRenderer
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    records.mockClear()
    await act(async () => { socket.onmessage?.({data:JSON.stringify({type:'projection-invalidated',projection:'official_notification',revision:1})} as MessageEvent<string>) })
    expect(invalidate).toHaveBeenCalledWith('test:42'); expect(records).not.toHaveBeenCalled()
    invalidate.mockClear()
    await act(async () => { socket.onmessage?.({data:JSON.stringify({type:'projection-invalidated',projection:'miniapp_notifications',revision:2})} as MessageEvent<string>) })
    expect(invalidateMiniApp).toHaveBeenCalledWith('test:42'); expect(records).not.toHaveBeenCalled()
    invalidateMiniApp.mockClear()
    await act(async () => { socket.onmessage?.({data:JSON.stringify({type:'reconcile',revision:3,connected:true,refresh:'none'})} as MessageEvent<string>) })
    expect(invalidate).toHaveBeenCalledWith('test:42')
    expect(invalidateMiniApp).toHaveBeenCalledWith('test:42')
  } finally { await act(async () => renderer.unmount()) }
})

it('miniapp_team_data requires matching Host accountScope, compensates gapped reconcile once, and skips gapless resume', async () => {
  let socket!: { onmessage: ((event: MessageEvent<string>) => void) | null }
  class FakeWebSocket { onopen = null; onmessage = null; constructor() { socket = this }; close() {} }
  vi.stubGlobal('WebSocket', FakeWebSocket)
  const invalidateOfficial = vi.spyOn(officialNotifications, 'invalidate').mockImplementation(() => {})
  const invalidateMiniApp = vi.spyOn(miniAppNotifications, 'invalidate').mockImplementation(() => {})
  const records = vi.spyOn(arkmeInterwovenInvalidation, 'invalidate')
  const received: unknown[] = []
  const stopHostEvents = subscribeMiniAppHostEvents((ev) => {
    if (ev.type === 'team-data-changed') received.push(ev)
  })
  vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false })
  function Harness() { useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false); return null }
  let renderer!: ReactTestRenderer
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    records.mockClear(); invalidateOfficial.mockClear(); invalidateMiniApp.mockClear()
    await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'projection-invalidated', projection: 'miniapp_team_data', revision: 1 }) } as MessageEvent<string>) })
    await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'projection-invalidated', projection: 'miniapp_team_data', revision: 2, accountScope: 'test:99' }) } as MessageEvent<string>) })
    expect(received).toEqual([])
    await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'projection-invalidated', projection: 'miniapp_team_data', revision: 4, accountScope: 'test:42' }) } as MessageEvent<string>) })
    expect(received).toEqual([{ type: 'team-data-changed', accountKey: 'test:42' }])
    expect(invalidateOfficial).not.toHaveBeenCalled()
    expect(invalidateMiniApp).not.toHaveBeenCalled()
    expect(records).not.toHaveBeenCalled()
    received.length = 0
    await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'reconcile', revision: 5, connected: true, resumed: true, refresh: 'none' }) } as MessageEvent<string>) })
    await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'reconcile', revision: 6, connected: true, refresh: 'if-stale' }) } as MessageEvent<string>) })
    expect(received).toEqual([])
    await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'reconcile', revision: 7, connected: true, refresh: 'none' }) } as MessageEvent<string>) })
    expect(received).toEqual([{ type: 'team-data-changed', accountKey: 'test:42' }])
  } finally {
    stopHostEvents()
    await act(async () => renderer.unmount())
  }
})

it('mark hints refresh only visible marks, preserving bodies, quote sources and directory', async () => {
  const { subscribeMessageMarkInvalidations } = await import('../src/client/message-mark-invalidations.js')
  const { subscribeMessageQuoteInvalidations } = await import('../src/client/message-quote-invalidations.js')
  const marks = vi.fn(), quotes = vi.fn()
  const stopMarks = subscribeMessageMarkInvalidations(marks)
  const stopQuotes = subscribeMessageQuoteInvalidations(quotes)
  let socket!: { onmessage: ((event: MessageEvent<string>) => void) | null }
  class FakeWebSocket { onopen = null; onmessage = null; constructor() { socket = this }; close() {} }
  vi.stubGlobal('WebSocket', FakeWebSocket)
  const read = vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false })
  const records = vi.spyOn(arkmeInterwovenInvalidation, 'invalidate')
  const timeline = vi.spyOn(arkmeChatTimelineDelta, 'invalidateWindows')
  function Harness() { useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false); return null }
  let renderer!: ReactTestRenderer
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    read.mockClear(); records.mockClear(); timeline.mockClear(); marks.mockClear(); quotes.mockClear()
    await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'projection-invalidated', projection: 'message_annotations', revision: 1 }) } as MessageEvent<string>) })
    expect(marks).toHaveBeenCalledExactlyOnceWith(false)
    expect(quotes).not.toHaveBeenCalled()
    expect(records).not.toHaveBeenCalled()
    expect(timeline).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
  } finally {
    stopMarks(); stopQuotes()
    if (renderer !== undefined) await act(async () => renderer.unmount())
  }
})

it('keeps Codex and record-thought invalidations independent', async () => {
  const { subscribeThoughtInvalidation } = await import('../src/client/thought-invalidations.js')
  const { subscribeMessageMarkInvalidations } = await import('../src/client/message-mark-invalidations.js')
  let socket!: { onmessage: ((event: MessageEvent<string>) => void) | null }
  vi.stubGlobal('WebSocket', class { onopen = null; onmessage = null; constructor() { socket = this } close() {} })
  const window = new EventTarget()
  vi.stubGlobal('window', window)
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  const read = vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false })
  const thoughts = vi.fn(), marks = vi.fn()
  const stopThoughts = subscribeThoughtInvalidation(thoughts), stopMarks = subscribeMessageMarkInvalidations(marks)
  function Harness() { useArkmeRealtimeClientEvents({ status: 'authenticated', userId: 42, environment: 'test' }, 1, false); return null }
  let renderer!: ReactTestRenderer
  try {
    await act(async () => { renderer = create(createElement(Harness)) })
    read.mockClear(); thoughts.mockClear(); marks.mockClear()
    await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'projection-invalidated', projection: 'record', revision: 2 }) } as MessageEvent<string>) })
    expect(thoughts).toHaveBeenCalledExactlyOnceWith({ accountScope: 'test:42' })
    expect(marks).toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
  } finally {
    stopThoughts(); stopMarks()
    await act(async () => renderer?.unmount())
  }
})

it('retains Team notices across auth refresh and closes them only when the account retires', async () => {
  let socket!: FakeWebSocket
  class FakeWebSocket {
    onopen = null
    onmessage: ((event: MessageEvent<string>) => void) | null = null
    constructor() { socket = this }
    close() {}
  }
  const close = vi.fn()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('window', Object.assign(new EventTarget(), { focus: vi.fn() }))
  vi.stubGlobal('Notification', class { static permission = 'granted'; close = close })
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue()
  vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false })
  const auth: ArkmeAuthSnapshot = { status: 'authenticated', userId: 42, environment: 'test' }
  arkmeAuthStore.setAuth(auth)
  function Harness({ revision, account = auth }: { revision: number; account?: ArkmeAuthSnapshot }) {
    useArkmeRealtimeClientEvents(account, revision, false)
    return null
  }
  let renderer!: ReactTestRenderer
  try {
    await act(async () => { renderer = create(createElement(Harness, { revision: 1 })) })
    await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'team-message-notification', revision: 1,
      notification: { eventUid: 'team-event', sourceRef: 'team-ref', sourceKey: 'team-key', sourceKind: 'team_conversation',
        title: '团队', body: '消息', eventAtMillis: Date.now(), expiresAtMillis: Date.now()+300000 } }) } as MessageEvent<string>) })
    expect(close).not.toHaveBeenCalled()
    await act(async () => { renderer.update(createElement(Harness, { revision: 2 })) })
    expect(close).not.toHaveBeenCalled()
    const next: ArkmeAuthSnapshot = { ...auth, userId: 43 }
    arkmeAuthStore.setAuth(next)
    await act(async () => { renderer.update(createElement(Harness, { revision: 3, account: next })) })
    expect(close).toHaveBeenCalledOnce()
  } finally {
    await act(async () => renderer?.unmount())
    arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
  }
})

it('rejects a delayed retired-Host first reconcile baseline and publishes withdrawal when a new-Host first reconcile arrives after local baseline reset', async () => {
  const { arkmeComposerDraftStore, arkmeSourceComposerDraftKey } = await import('../src/client/composer-draft-store.js')
  const { arkmeSelfPrivacyAuthority } = await import('../src/client/self-privacy-authority.js')
  const { resetSelfPrivacyForProviderInstanceChange } = await import('../src/client/self-privacy-coordinator.js')
  let socket!: FakeWebSocket
  class FakeWebSocket {
    onopen: (() => void) | null = null
    onmessage: ((event: MessageEvent<string>) => void) | null = null
    constructor() { socket = this }
    close() {}
  }
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue({ status: 'authenticated', userId: 42, environment: 'test' })
  vi.spyOn(clientApi, 'callArkme').mockResolvedValue({ items: [], hasMore: false })

  const auth: ArkmeAuthSnapshot = { status: 'authenticated', userId: 42, environment: 'test' }
  arkmeSelfPrivacyAuthority.reset()
  arkmeComposerDraftStore.clearAccount(42)
  arkmeAuthStore.setAuth(auth)
  arkmeChatDirectory.activateAccount('test:42')

  function Harness({ revision }: { revision: number }) {
    useArkmeRealtimeClientEvents(auth, revision, false)
    return null
  }
  let renderer!: ReactTestRenderer
  const selfKey = arkmeSourceComposerDraftKey(42, { kind: 'send_to_self', sourceRef: 'self-ref', sourceKey: 'send_to_self:all' })!
  try {
    // Scenario 1: Global authority already switched host-old -> host-new (retiring host-old).
    // Newly mounted realtime hook (local providerInstanceId === undefined) receives a delayed host-old reconcile first,
    // then a valid host-new reconcile + directory-update. It MUST drop host-old and accept host-new!
    arkmeSelfPrivacyAuthority.observeProviderInstance('host-old')
    resetSelfPrivacyForProviderInstanceChange('host-new')
    expect(arkmeSelfPrivacyAuthority.isRetiredProviderInstance('host-old')).toBe(true)

    await act(async () => { renderer = create(createElement(Harness, { revision: 1 })) })
    await act(async () => {
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'reconcile',
          revision: 1,
          providerInstanceId: 'host-old',
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:0', fresh: true, unverified: false },
        }),
      } as MessageEvent<string>)
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'reconcile',
          revision: 1,
          providerInstanceId: 'host-new',
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:1', fresh: true, unverified: false },
        }),
      } as MessageEvent<string>)
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'directory-update',
          revision: 2,
          providerInstanceId: 'host-new',
          page: {
            directory: 'root',
            items: [],
            hasMore: false,
            projection: {
              phase: 'complete', revision: 1, cachedAtMillis: 1, pendingChanges: false, bots: [], visibility: [],
              sendToSelf: { kind: 'send_to_self', sourceRef: 'self-ref', displayName: '发给自己', activeAtMillis: 100, unreadCount: 0, latestPreview: '新实例公开摘要' },
              sendToSelfPrivacyEpoch: '0:0:1',
            },
          },
        }),
      } as MessageEvent<string>)
      await Promise.resolve()
    })
    expect(arkmeChatDirectory.getSnapshot().projection?.sendToSelf?.latestPreview).toBe('新实例公开摘要')
    expect(arkmeSelfPrivacyAuthority.currentProviderInstanceId()).toBe('host-new')

    // Scenario 2: Effect rebuilds (revision changes -> local providerInstanceId resets to undefined) while global authority
    // is still on host-new and a personal extensionTarget is open. First reconcile arrives from host-third ->
    // MUST switch authority AND publish unified privacy withdrawal so the personal extensionTarget is revoked!
    arkmeComposerDraftStore.setExtensionTarget(selfKey, {
      itemUid: 'rec-open-before-restart',
      messageActionRef: 'opaque-self',
      senderName: '我',
      isMe: true,
      sendAtMillis: 1000,
      title: '',
      textContent: '重启前已打开的个人延展正文',
      status: 1,
    })
    expect(arkmeComposerDraftStore.get(selfKey).extensionTarget?.item.textContent).toBe('重启前已打开的个人延展正文')

    await act(async () => { renderer.update(createElement(Harness, { revision: 2 })) })
    await act(async () => {
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'reconcile',
          revision: 1,
          providerInstanceId: 'host-third',
          selfPrivacy: { accountScope: 'test:42', epoch: '0:0:0', fresh: true, unverified: false },
        }),
      } as MessageEvent<string>)
      await Promise.resolve()
    })
    expect(arkmeSelfPrivacyAuthority.currentProviderInstanceId()).toBe('host-third')
    expect(arkmeComposerDraftStore.get(selfKey).extensionTarget).toBeUndefined()
  } finally {
    await act(async () => renderer?.unmount())
    arkmeComposerDraftStore.clearAccount(42)
    arkmeSelfPrivacyAuthority.reset()
    arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
  }
})
