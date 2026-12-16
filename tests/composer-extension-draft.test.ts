import { describe, expect, it, vi } from 'vitest'
import { ArkmeComposerDraftStore, arkmeComposerDraftStore, arkmeSourceComposerDraftKey } from '../src/client/composer-draft-store.js'
import { arkmeSelfPrivacyAuthority } from '../src/client/self-privacy-authority.js'
import {
  publishSelfPrivacyWithdrawal,
  reconcileSelfPrivacyNetworkEpoch,
  resetSelfPrivacyForProviderInstanceChange,
} from '../src/client/self-privacy-coordinator.js'
import type { ArkmeTimelineItem } from '../src/types.js'
import { arkmeDefaultEmojis } from '../src/client/arkme-emoji.js'

const parent: ArkmeTimelineItem = { itemUid: 'parent', messageActionRef: 'opaque-parent', senderName: '作者',
  isMe: false, sendAtMillis: 1, title: '', textContent: '父消息', status: 1 }
const key = arkmeSourceComposerDraftKey(42, { kind: 'group_chat', sourceRef: 'old', sourceKey: 'chat:stable' })!
function fixture() {
  let saved = '[]'
  const storage = { getItem: () => saved, setItem: vi.fn((_key: string, value: string) => { saved = value }) }
  return { storage, store: new ArkmeComposerDraftStore(storage) }
}

describe('extension draft ownership', () => {
  it.each(['', '未发出的正文'])('restores the parent and text after a full browser store reload (%s)', text => {
    const { store, storage } = fixture()
    store.setExtensionTarget(key, parent)
    store.setText(key, text)
    const refreshedKey = arkmeSourceComposerDraftKey(42, { kind: 'group_chat', sourceRef: 'new', sourceKey: 'chat:stable' })!
    expect(new ArkmeComposerDraftStore(storage).get(refreshedKey)).toMatchObject({ text, extensionTarget: { item: parent } })
  })

  it('preserves the parent through every plain editor operation and removing the last attachment', () => {
    const { store } = fixture()
    store.setExtensionTarget(key, parent)
    store.setText(key, '正文')
    store.insertMention(key, 'mention', '成员', 0)
    store.insertBotMention(key, 'bot', '助手', 0)
    store.insertAllMention(key, 0)
    store.insertHashTag(key, '标签', 0)
    store.insertEmoji(key, arkmeDefaultEmojis[0]!, 0)
    store.setRichText(key, '', [])
    store.appendAttachments(key, [{ localFile: { fileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000001',
      fileName: 'a.txt', mimeType: 'text/plain', size: 1, fileKind: 4 } }])
    store.removeAttachment(key, 'arkme-file-v1.00000000-0000-4000-8000-000000000001')
    expect(store.get(key)).toMatchObject({ text: '', attachments: [], extensionTarget: { item: parent } })
  })

  it('cancels only the parent and does not resurrect it on reload', () => {
    const { store, storage } = fixture()
    store.setExtensionTarget(key, parent)
    store.setText(key, '保留正文')
    store.setExtensionTarget(key, undefined)
    expect(store.get(key).text).toBe('保留正文')
    expect(store.get(key).extensionTarget).toBeUndefined()
    expect(new ArkmeComposerDraftStore(storage).get(key).extensionTarget).toBeUndefined()
  })

  it('consumes the parent with the draft and restores both plus send identity after failure', () => {
    const { store, storage } = fixture()
    store.setExtensionTarget(key, parent); store.setText(key, '延展正文')
    const identity = store.beginFileSend(key, 'extension:parent')
    const pending = store.take(key)
    expect(new ArkmeComposerDraftStore(storage).get(key).extensionTarget).toBeUndefined()
    store.restore(key, pending)
    const restored = new ArkmeComposerDraftStore(storage)
    expect(restored.get(key).extensionTarget?.item).toEqual(parent)
    expect(restored.beginFileSend(key, 'extension:parent')).toEqual(identity)
  })

  it.each(['plain', 'extension'] as const)('never attaches an old parent to a newer %s draft on late failure', mode => {
    const { store } = fixture()
    store.setExtensionTarget(key, parent); store.setText(key, '旧正文')
    store.beginFileSend(key, 'extension:parent')
    const pending = store.take(key)
    if (mode === 'extension') store.setExtensionTarget(key, { ...parent, itemUid: 'new', messageActionRef: 'new-action' })
    store.setText(key, '新正文')
    store.restore(key, pending)
    expect(store.get(key).text).toBe('新正文')
    expect(store.get(key).extensionTarget?.item.itemUid).toBe(mode === 'plain' ? undefined : 'new')
    expect(store.get(key).fileSendIdentity).toBeUndefined()
  })

  it('isolates accounts and clears the persisted parent on logout', () => {
    const { store, storage } = fixture()
    store.setExtensionTarget(key, parent)
    const other = arkmeSourceComposerDraftKey(43, { kind: 'group_chat', sourceRef: 'old', sourceKey: 'chat:stable' })!
    expect(store.get(other).extensionTarget).toBeUndefined()
    store.clearAccount(42)
    expect(new ArkmeComposerDraftStore(storage).get(key).extensionTarget).toBeUndefined()
  })

  it('replicates the parent with its text using the existing desktop draft snapshot', () => {
    const { store } = fixture()
    store.setExtensionTarget(key, parent); store.setText(key, '正文')
    const secondary = new ArkmeComposerDraftStore()
    secondary.applyRemote(key, JSON.parse(JSON.stringify(store.get(key))))
    expect(secondary.get(key)).toEqual(store.get(key))
    secondary.applyRemote(key, null)
    expect(secondary.get(key).extensionTarget).toBeUndefined()
  })

  it('persists a bounded preview without retaining the original timeline payload', () => {
    const { store, storage } = fixture()
    const block = { kind: 'image' as const, mediaRef: 'media', fileName: 'image.png', mimeType: 'image/png', size: 1, sortOrder: 0 }
    store.setExtensionTarget(key, { ...parent, textContent: '长'.repeat(20_000),
      contentBlocks: Array.from({ length: 20 }, () => ({ ...block, originalRef: 'unused-original' })),
      locationCapture: { ignored: 'not a preview' } as never,
    })
    const restored = new ArkmeComposerDraftStore(storage).get(key).extensionTarget!.item
    expect(restored.textContent).toHaveLength(2_000)
    expect(restored.contentBlocks).toHaveLength(3)
    expect(restored.contentBlocks![0]).not.toHaveProperty('originalRef')
    expect(restored).not.toHaveProperty('locationCapture')
  })

  it.each([20_000, 100_000])('restores long-message action refs with a %s-character signed payload', length => {
    const { store, storage } = fixture()
    // Host action refs contain the original text, up to the configured maxTextLength.
    const messageActionRef = `arkme-message-action-v1.${Buffer.from(JSON.stringify({ textContent: '长'.repeat(length) })).toString('base64url')}.signature`
    store.setExtensionTarget(key, { ...parent, messageActionRef })
    store.setText(key, '延展正文')
    expect(new ArkmeComposerDraftStore(storage).get(key).extensionTarget?.item.messageActionRef).toBe(messageActionRef)
    const secondary = new ArkmeComposerDraftStore()
    secondary.applyRemote(key, JSON.parse(JSON.stringify(store.get(key))))
    expect(secondary.get(key).extensionTarget?.item.messageActionRef).toBe(messageActionRef)
  })

  it('does not downgrade a corrupt persisted extension draft into an ordinary send', () => {
    const saved = JSON.stringify([[key, { text: '延展正文', attachments: [], mentions: [], emojis: [],
      extensionTarget: { item: { ...parent, messageActionRef: '' } } }]])
    const restored = new ArkmeComposerDraftStore({ getItem: () => saved, setItem: () => {} })
    expect(restored.get(key).text).toBe('')
  })

  it('keeps the parent in memory when browser persistence is unavailable', () => {
    const store = new ArkmeComposerDraftStore({ getItem: () => null, setItem: () => { throw new Error('quota') } })
    store.setExtensionTarget(key, parent); store.setText(key, '正文')
    expect(store.get(key)).toMatchObject({ text: '正文', extensionTarget: { item: parent } })
  })

  it('revokes personal extensionTarget across all personal drafts on privacy withdrawal, prevents send-failure rollback and desktop draft bridge from resurrecting it, and preserves user text and attachments', () => {
    arkmeSelfPrivacyAuthority.reset()
    arkmeComposerDraftStore.clearAccount(42)
    try {
      reconcileSelfPrivacyNetworkEpoch('prod:42', '0:0:0', { userId: 42 })
      const selfKey = arkmeSourceComposerDraftKey(42, { kind: 'send_to_self', sourceRef: 'self-ref', sourceKey: 'send_to_self:all' })!
      const otherTopicKey = arkmeSourceComposerDraftKey(42, { kind: 'topic', sourceRef: 'topic-ref', topicHierarchyKey: 'topic:t1' })!
      const chatKey = arkmeSourceComposerDraftKey(42, { kind: 'group_chat', sourceRef: 'group-ref', sourceKey: 'chat:g1' })!
      const selfItem: ArkmeTimelineItem = { ...parent, itemUid: 'rec-secret-1', textContent: '锁前延展正文', isMe: true }
      const topicItem: ArkmeTimelineItem = { ...parent, itemUid: 'rec-secret-2', textContent: '另一主题延展正文', isMe: true }
      const localAttachment = {
        localFile: {
          fileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000002',
          fileName: 'note.txt',
          mimeType: 'text/plain',
          size: 12,
          fileKind: 4 as const,
        },
      }

      // 1) Set extension targets on active self draft, unopened topic draft, and an unrelated group chat draft.
      arkmeComposerDraftStore.setExtensionTarget(selfKey, selfItem)
      arkmeComposerDraftStore.setText(selfKey, '我的补充文字')
      arkmeComposerDraftStore.appendAttachments(selfKey, [localAttachment])

      arkmeComposerDraftStore.setExtensionTarget(otherTopicKey, topicItem)
      arkmeComposerDraftStore.setText(otherTopicKey, '未打开主题里的用户草稿')

      arkmeComposerDraftStore.setExtensionTarget(chatKey, parent)
      arkmeComposerDraftStore.setText(chatKey, '群聊回复草稿')

      // Capture a pre-revocation remote snapshot (as desktop draft bridge would sync from a lagging window).
      const staleRemoteSnapshot = JSON.parse(JSON.stringify(arkmeComposerDraftStore.get(otherTopicKey)))

      // 2) Take self draft out of store to simulate an in-flight extension send.
      const pendingSendDraft = arkmeComposerDraftStore.take(selfKey)
      expect(pendingSendDraft.extensionTarget?.item.textContent).toBe('锁前延展正文')

      // 3) Privacy withdrawal arrives while send is in flight (epoch advances to 0:0:1).
      arkmeSelfPrivacyAuthority.markHardInvalidated('prod:42', {
        accountScope: 'prod:42', epoch: '0:0:1', fresh: false, unverified: true,
      })
      publishSelfPrivacyWithdrawal(42)

      // Unopened personal topic draft immediately loses extensionTarget while keeping user text.
      expect(arkmeComposerDraftStore.get(otherTopicKey).extensionTarget).toBeUndefined()
      expect(arkmeComposerDraftStore.get(otherTopicKey).text).toBe('未打开主题里的用户草稿')
      // Group chat draft MUST remain completely untouched.
      expect(arkmeComposerDraftStore.get(chatKey).extensionTarget?.item).toEqual(parent)
      expect(arkmeComposerDraftStore.get(chatKey).text).toBe('群聊回复草稿')

      // 4) In-flight send fails and rolls back pendingSendDraft -> MUST NOT resurrect revoked extensionTarget,
      // while preserving user text and attachment!
      arkmeComposerDraftStore.restore(selfKey, pendingSendDraft)
      expect(arkmeComposerDraftStore.get(selfKey).extensionTarget).toBeUndefined()
      expect(arkmeComposerDraftStore.get(selfKey).text).toBe('我的补充文字')
      expect(arkmeComposerDraftStore.get(selfKey).attachments).toHaveLength(1)

      // 5) Desktop draft bridge delivers the stale pre-revocation snapshot from another window -> MUST strip stale extensionTarget
      // while retaining the remote user text!
      reconcileSelfPrivacyNetworkEpoch('prod:42', '0:0:1', { userId: 42 })
      arkmeComposerDraftStore.applyRemote(otherTopicKey, staleRemoteSnapshot)
      expect(arkmeComposerDraftStore.get(otherTopicKey).extensionTarget).toBeUndefined()
      expect(arkmeComposerDraftStore.get(otherTopicKey).text).toBe('未打开主题里的用户草稿')

      // 6) Cold start from localStorage MUST strip persisted personal extensionTarget while preserving durable attachments/text.
      const saved = JSON.stringify([[selfKey, {
        text: '冷启动保留正文',
        attachments: [localAttachment],
        mentions: [],
        emojis: [],
        extensionTarget: { item: selfItem },
      }]])
      const coldStore = new ArkmeComposerDraftStore({ getItem: () => saved, setItem: () => {} })
      expect(coldStore.get(selfKey).extensionTarget).toBeUndefined()
      expect(coldStore.get(selfKey).text).toBe('冷启动保留正文')
      expect(coldStore.get(selfKey).attachments).toHaveLength(1)
    } finally {
      arkmeComposerDraftStore.clearAccount(42)
      arkmeSelfPrivacyAuthority.reset()
    }
  })

  it('rejects cross-Host personal extensionTarget even with matching numeric epoch 0:0:0 and scrubs legacy browser storage in place on cold start', () => {
    arkmeSelfPrivacyAuthority.reset()
    arkmeComposerDraftStore.clearAccount(42)
    try {
      const selfKey = arkmeSourceComposerDraftKey(42, { kind: 'send_to_self', sourceRef: 'self-ref', sourceKey: 'send_to_self:all' })!
      const selfItem: ArkmeTimelineItem = { ...parent, itemUid: 'rec-cross-host', textContent: '跨实例锁前正文', isMe: true }
      const localAttachment = {
        localFile: {
          fileRef: 'arkme-file-v1.00000000-0000-4000-8000-000000000003',
          fileName: 'keep.txt',
          mimeType: 'text/plain',
          size: 10,
          fileKind: 4 as const,
        },
      }

      // 1) Legacy browser localStorage containing personal extensionTarget and extension fileSendIdentity
      // MUST be scrubbed in place immediately during cold-start constructor!
      let rawSaved = JSON.stringify([[selfKey, {
        text: '旧盘保留文字',
        attachments: [localAttachment],
        mentions: [],
        emojis: [],
        extensionTarget: { item: selfItem, privacyEpoch: '0:0:0' },
        fileSendIdentity: {
          recordUid: '00000000-0000-4000-8000-000000000021',
          relationUid: '00000000-0000-4000-8000-000000000022',
          fingerprint: JSON.stringify(['source-message-extension', selfKey, 'rec-cross-host', { text: '旧盘引用密文' }, null]),
        },
      }]])
      const setItem = vi.fn((_k: string, value: string) => { rawSaved = value })
      const coldStore = new ArkmeComposerDraftStore({ getItem: () => rawSaved, setItem })
      expect(coldStore.get(selfKey).extensionTarget).toBeUndefined()
      expect(coldStore.get(selfKey).text).toBe('旧盘保留文字')
      expect(coldStore.get(selfKey).attachments).toHaveLength(1)
      expect(setItem).toHaveBeenCalled()
      expect(rawSaved).not.toContain('跨实例锁前正文')
      expect(rawSaved).not.toContain('旧盘引用密文')

      // 1b) Real beginFileSend() on a personal draft with an attachment MUST NOT persist double-encoded
      //     source-message-extension fingerprint (containing quoted plaintext) into browser storage!
      coldStore.setExtensionTarget(selfKey, selfItem)
      coldStore.beginFileSend(
        selfKey,
        JSON.stringify(['source-message-extension', selfKey, selfItem.itemUid, { text: '真实发送引用密文' }, null]),
      )
      expect(rawSaved).not.toContain('真实发送引用密文')
      expect(rawSaved).not.toContain('source-message-extension')

      // 2) Host A at epoch 0:0:0 -> take pending draft -> Host restarts to Host B (which ALSO starts at 0:0:0!).
      // Rolling back Host A's pending draft MUST NOT resurrect Host A's extensionTarget even though numeric epoch is still 0:0:0!
      reconcileSelfPrivacyNetworkEpoch('prod:42', '0:0:0', { userId: 42, providerInstanceId: 'host-a' })
      arkmeComposerDraftStore.setExtensionTarget(selfKey, selfItem)
      arkmeComposerDraftStore.setText(selfKey, '跨重启保留正文')
      const pendingFromHostA = arkmeComposerDraftStore.take(selfKey)
      expect(pendingFromHostA.extensionTarget?.item.textContent).toBe('跨实例锁前正文')

      resetSelfPrivacyForProviderInstanceChange('host-b')
      reconcileSelfPrivacyNetworkEpoch('prod:42', '0:0:0', { userId: 42, providerInstanceId: 'host-b' })
      arkmeComposerDraftStore.restore(selfKey, pendingFromHostA)
      expect(arkmeComposerDraftStore.get(selfKey).extensionTarget).toBeUndefined()
      expect(arkmeComposerDraftStore.get(selfKey).text).toBe('跨重启保留正文')
    } finally {
      arkmeComposerDraftStore.clearAccount(42)
      arkmeSelfPrivacyAuthority.reset()
    }
  })
})
