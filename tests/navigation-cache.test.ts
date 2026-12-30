import { describe, expect, it } from 'vitest'
import {
  cachedSelectedSource, clearLastNavigationCache, clearNavigationSelectedSource, readLastNavigationCache,
  forgetNavigationProviderInstance, readNavigationCache, reconcileNavigationProviderInstance, reconcileSelectedSource,
  writeNavigationCache, type ArkmeNavigationCache,
} from '../src/client/navigation-cache.js'
import { arkmePrependSourceByIdentity } from '../src/client/source-identity.js'

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>()
  get length() { return this.values.size }
  clear() { this.values.clear() }
  getItem(key: string) { return this.values.get(key) ?? null }
  key(index: number) { return [...this.values.keys()][index] ?? null }
  removeItem(key: string) { this.values.delete(key) }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

describe('Arkme navigation cache', () => {
  it('restores activity freshness together with the preview without account crossover', () => {
    const storage = new MemoryStorage()
    writeNavigationCache({ version: 1, userId: 42, directory: 'root', updatedAtMillis: 1,
      sources: { root: [{ sourceRef: 'group', kind: 'group_chat', displayName: '群', activeAtMillis: 200, unreadCount: 0,
        latestPreview: '李四 加入了群聊', latestActivityAtMillis: 200, latestActivityKind: 'member_joined' }] } }, storage)
    expect(readNavigationCache(42, storage)?.sources.root?.[0]).toMatchObject({ latestPreview: '李四 加入了群聊', latestActivityAtMillis: 200, latestActivityKind: 'member_joined' })
    expect(readNavigationCache(43, storage)).toBeUndefined()
  })

  it('restores persisted custom topic ranks and rejects malformed ranks', () => {
    const storage = new MemoryStorage()
    writeNavigationCache({
      version: 1, userId: 42, directory: 'send_to_self', updatedAtMillis: 1,
      sources: { send_to_self: [1024, 2048, -1, 0, 1.5, Infinity].map((siblingOrder, index) => ({
        sourceRef: `topic-${index}`, kind: 'topic', displayName: `主题 ${index}`,
        activeAtMillis: 1, unreadCount: 0, siblingOrder,
      })) },
    }, storage)
    expect(readNavigationCache(42, storage)?.sources.send_to_self?.map(item => item.siblingOrder))
      .toEqual([1024, 2048, undefined, undefined, undefined, undefined])
  })
  it('removes cached DSH topic and its selection without renaming same-name ordinary topics', () => {
    const storage = new MemoryStorage()
    const sources = [3, 1, 2].map(topicKind => ({
      sourceRef: 'topic-' + String(topicKind), kind: 'topic' as const, topicKind,
      displayName: 'DSH Agent Input', activeAtMillis: 1, unreadCount: 0,
    }))
    writeNavigationCache({
      version: 1, userId: 42, directory: 'send_to_self', selectedSourceRef: 'topic-3',
      sources: { send_to_self: sources }, updatedAtMillis: 1,
    }, storage)
    const restored = readNavigationCache(42, storage)!
    expect(restored.sources.send_to_self?.map(source => [source.topicKind, source.displayName])).toEqual([
      [1, 'DSH Agent Input'], [2, 'DSH Agent Input'],
    ])
    expect(restored.selectedSourceRef).toBeUndefined()
    expect(cachedSelectedSource(restored)?.sourceRef).not.toBe('topic-3')
    expect(sources[0]?.displayName).toBe('DSH Agent Input')
  })
  it('replaces a rotated chat projection by stable identity when prepending it', () => {
    const previous = {
      sourceRef: 'source-before', sourceKey: 'chat:stable', kind: 'group_chat' as const,
      displayName: '群聊', activeAtMillis: 1, unreadCount: 0,
    }
    const rotated = { ...previous, sourceRef: 'source-after', activeAtMillis: 2 }

    expect(arkmePrependSourceByIdentity(rotated, [previous])).toEqual([rotated])
  })

  it('rebinds a renamed topic by topic identity without matching another same-name topic', () => {
    const cached = {
      sourceRef: 'topic-ref-before', topicHierarchyKey: 'topic:stable-1', kind: 'topic' as const,
      displayName: '项目', activeAtMillis: 1, unreadCount: 0,
    }
    const renamed = {
      ...cached,
      sourceRef: 'topic-ref-after',
      displayName: '新项目',
    }
    const sameNameDifferentTopic = {
      ...renamed,
      sourceRef: 'topic-ref-other',
      topicHierarchyKey: 'topic:stable-2',
    }

    expect(reconcileSelectedSource(cached, [sameNameDifferentTopic, renamed])).toEqual(renamed)
    expect(arkmePrependSourceByIdentity(renamed, [cached, sameNameDifferentTopic]))
      .toEqual([renamed, sameNameDifferentTopic])
  })

  it('persists account-scoped directories and the last selected source', () => {
    const storage = new MemoryStorage()
    const source = {
      sourceRef: 'source-private', sourceKey: 'chat:private-1', kind: 'private_chat' as const, displayName: '联系人',
      activeAtMillis: 1, unreadCount: 2, latestPreview: '你好', avatarRef: 'avatar-ref',
      hasUnreadMention: true, isMuted: true,
    }
    const cache: ArkmeNavigationCache = {
      version: 1, userId: 10001, directory: 'root', selectedSourceRef: source.sourceRef,
      sources: { root: [source] }, updatedAtMillis: 2,
    }

    writeNavigationCache(cache, storage)
    expect(readNavigationCache(10001, storage)).toEqual(cache)
    expect(readLastNavigationCache(storage)).toEqual(cache)
    expect(cachedSelectedSource(cache)).toEqual(source)
    expect(readNavigationCache(10002, storage)).toBeUndefined()

    clearLastNavigationCache(storage)
    expect(readLastNavigationCache(storage)).toBeUndefined()
    expect(readNavigationCache(10001, storage)).toEqual(cache)

    // Re-save selection for two accounts plus an unrelated team cache key and verify
    // clearNavigationSelectedSource strips only the target account's selectedSourceRef
    // while retaining its directory list, the other account's cache, and team caches.
    const otherCache: ArkmeNavigationCache = {
      version: 1, userId: 10002, directory: 'root', selectedSourceRef: 'other-selected',
      sources: { root: [{ ...source, sourceRef: 'other-selected' }] }, updatedAtMillis: 3,
    }
    writeNavigationCache(otherCache, storage)
    writeNavigationCache(cache, storage)
    storage.setItem('dsh-arkme:team-workspace:v1:user:10001', '{"keep":true}')
    clearNavigationSelectedSource({ userId: 10001, storage })
    expect(readLastNavigationCache(storage)).toBeUndefined()
    expect(readNavigationCache(10001, storage)?.selectedSourceRef).toBeUndefined()
    expect(readNavigationCache(10001, storage)?.sources.root).toEqual([source])
    expect(readNavigationCache(10002, storage)).toEqual(otherCache)
    expect(storage.getItem('dsh-arkme:team-workspace:v1:user:10001')).toBe('{"keep":true}')
  })

  it('preserves opaque topic parent references', () => {
    const storage = new MemoryStorage()
    const parent = {
      sourceRef: 'topic-parent', kind: 'topic' as const, displayName: '父主题',
      activeAtMillis: 1, unreadCount: 0,
    }
    const child = {
      sourceRef: 'topic-child', parentSourceRef: parent.sourceRef, kind: 'topic' as const,
      displayName: '子主题', activeAtMillis: 1, unreadCount: 0,
    }
    writeNavigationCache({
      version: 1, userId: 10001, directory: 'send_to_self',
      sources: { send_to_self: [parent, child] }, updatedAtMillis: 2,
    }, storage)

    expect(readNavigationCache(10001, storage)?.sources.send_to_self?.[1]).toMatchObject({
      sourceRef: child.sourceRef,
      parentSourceRef: parent.sourceRef,
    })
  })

  it('preserves the five-slot group avatar presentation and sanitizes fallback metadata', () => {
    const storage = new MemoryStorage()
    const source = {
      sourceRef: 'source-group', kind: 'group_chat' as const, displayName: '群聊',
      activeAtMillis: 1, unreadCount: 0,
      avatarRefs: ['one', 'two', 'three', 'four', 'five', 'ignored'],
      groupAvatar: {
        memberCount: 12, strategy: 'owner_recent_speakers', computedAtMillis: 1787036400000,
        slots: [
          { avatarRef: 'one' },
          { fallback: { kind: 'phone_default' as const, colorIndex: 17, label: '536789' } },
          { fallback: { kind: 'default' as const } },
          { fallback: { kind: 'default' as const } },
          { fallback: { kind: 'default' as const } },
        ],
      },
    }
    writeNavigationCache({
      version: 1, userId: 10001, directory: 'root', sources: { root: [source] }, updatedAtMillis: 2,
    }, storage)

    const restored = readNavigationCache(10001, storage)?.sources.root?.[0]
    expect(restored?.avatarRefs).toEqual(['one', 'two', 'three', 'four', 'five'])
    expect(restored?.groupAvatar?.memberCount).toBe(12)
    expect(restored?.groupAvatar?.slots[0]).toEqual({ avatarRef: 'one' })
    expect(restored?.groupAvatar?.slots[1]).toEqual({
      fallback: { kind: 'phone_default', colorIndex: 5, label: '5367' },
    })
    expect(restored?.groupAvatar?.slots).toHaveLength(5)
  })

  it('ignores malformed persisted source data', () => {
    const storage = new MemoryStorage()
    storage.setItem('dsh-arkme:navigation:v1:last-user', '10001')
    storage.setItem('dsh-arkme:navigation:v1:user:10001', JSON.stringify({
      version: 1, userId: 10001, directory: 'root', sources: { root: [{ displayName: 'bad' }] },
    }))
    expect(readLastNavigationCache(storage)?.sources.root).toEqual([])
  })

  it('rebinds a cached selection to the current Provider source reference', () => {
    const cached = {
      sourceRef: 'old-signed-ref', kind: 'default_category' as const, displayName: '默认分类',
      activeAtMillis: 1, unreadCount: 0,
    }
    const current = { ...cached, sourceRef: 'new-signed-ref' }

    expect(reconcileSelectedSource(cached, [current])).toEqual(current)
    expect(reconcileSelectedSource(cached, [
      { ...current, sourceRef: 'new-ref-1' },
      { ...current, sourceRef: 'new-ref-2' },
    ])).toBeUndefined()
  })

  it('rebinds a chat selection by its stable source key when activity rotates the capability ref', () => {
    const cached = {
      sourceRef: 'source-before-activity', sourceKey: 'chat:stable-1',
      kind: 'group_chat' as const, displayName: '同名群聊', activeAtMillis: 1, unreadCount: 0,
    }
    const current = {
      ...cached,
      sourceRef: 'source-after-activity',
      activeAtMillis: 2,
      latestSequence: 9,
    }
    const sameNameDifferentChat = {
      ...current,
      sourceRef: 'source-other-chat',
      sourceKey: 'chat:stable-2',
    }

    expect(reconcileSelectedSource(cached, [sameNameDifferentChat, current])).toEqual(current)
  })

  it('does not infer chat identity from a matching display name when the stable source key is absent', () => {
    const previous = {
      sourceRef: 'expired-chat-ref', kind: 'group_chat' as const, displayName: '项目群',
      activeAtMillis: 1, unreadCount: 0,
    }
    const unrelated = {
      ...previous,
      sourceRef: 'different-chat-ref',
    }

    expect(reconcileSelectedSource(previous, [unrelated])).toBeUndefined()
  })

  it('invalidates legacy navigation caches when the Provider instance is first observed', () => {
    const storage = new MemoryStorage()
    writeNavigationCache({
      version: 1, userId: 10001, directory: 'root', sources: { root: [] }, updatedAtMillis: 2,
    }, storage)

    expect(reconcileNavigationProviderInstance('instance-a', storage)).toBe(true)
    expect(readLastNavigationCache(storage)).toBeUndefined()
    expect(readNavigationCache(10001, storage)).toBeUndefined()
    expect(reconcileNavigationProviderInstance('instance-a', storage)).toBe(false)
  })

  it('keeps current-instance caches and clears every account cache after an instance change', () => {
    const storage = new MemoryStorage()
    expect(reconcileNavigationProviderInstance('instance-a', storage)).toBe(true)
    for (const userId of [10001, 10002]) {
      writeNavigationCache({
        version: 1, userId, directory: 'root', sources: { root: [] }, updatedAtMillis: 2,
      }, storage)
    }

    expect(reconcileNavigationProviderInstance('instance-a', storage)).toBe(false)
    expect(readNavigationCache(10001, storage)).toBeDefined()
    expect(readNavigationCache(10002, storage)).toBeDefined()

    expect(reconcileNavigationProviderInstance('instance-b', storage)).toBe(true)
    expect(readLastNavigationCache(storage)).toBeUndefined()
    expect(readNavigationCache(10001, storage)).toBeUndefined()
    expect(readNavigationCache(10002, storage)).toBeUndefined()
    expect(reconcileNavigationProviderInstance('instance-b', storage)).toBe(false)
  })

  it('allows a failed Provider recovery to be retried', () => {
    const storage = new MemoryStorage()

    expect(reconcileNavigationProviderInstance('instance-a', storage)).toBe(true)
    expect(reconcileNavigationProviderInstance('instance-a', storage)).toBe(false)
    forgetNavigationProviderInstance(storage)
    expect(reconcileNavigationProviderInstance('instance-a', storage)).toBe(true)
  })
})
