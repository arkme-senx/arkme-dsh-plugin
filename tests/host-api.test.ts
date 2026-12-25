import { createServer } from 'node:http'
import { once } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { createArkmeHostApi, dispatchArkmeHostOperation } from '../src/host-api.js'
import { ARKME_RUNTIME_INSTANCE_ID } from '../src/runtime-instance.js'
import { createArkmeSdk } from '../src/sdk/index.js'
import { ArkmePluginError } from '../src/services/service.js'

it('passes paginated conversation-name reads and cancellation without trusting caller identity', async () => {
  const signal = new AbortController().signal
  const service = { searchConversationNames: vi.fn(async () => ({ items: [], hasMore: false })) }
  await dispatchArkmeHostOperation(service as never, 'search.conversations', { query: '周鹏', cursor: 'next', userId: 999 }, undefined, undefined, undefined, undefined, signal)
  expect(service.searchConversationNames).toHaveBeenCalledExactlyOnceWith({ query: '周鹏', cursor: 'next', signal })
})

it('resolves hidden topic identity with the Host session and cancellation, ignoring caller user IDs', async () => {
  const signal = new AbortController().signal
  const service = { hiddenTopicSource: vi.fn(async () => null) }
  await expect(dispatchArkmeHostOperation(service as never, 'topic.hidden-source', { sourceRef: 'signed-topic', userId: 999 }, undefined, undefined, undefined, undefined, signal)).resolves.toBeNull()
  expect(service.hiddenTopicSource).toHaveBeenCalledExactlyOnceWith('signed-topic', signal)
})

it('passes home preference read cancellation through the Host owner', async () => {
  const controller = new AbortController()
  const service = { topicHomeVisibility: vi.fn() }
  await dispatchArkmeHostOperation(service as never, 'topic.home-visibility', { sourceRef: 'topic-ref' }, undefined, undefined, undefined, undefined, controller.signal)
  expect(service.topicHomeVisibility).toHaveBeenCalledWith('topic-ref', undefined, controller.signal)
})

it('forwards timeline cancellation without accepting caller-owned user identity', async () => {
  const signal = new AbortController().signal
  const service = { readSource: vi.fn() }
  await dispatchArkmeHostOperation(service as never, 'source.timeline', { sourceRef: 'topic-ref', limit: 40, userId: 999 }, undefined, undefined, undefined, undefined, signal)
  expect(service.readSource).toHaveBeenCalledWith('topic-ref', { limit: 40, signal })
  await dispatchArkmeHostOperation(service as never, 'source.timeline', { sourceRef: 'chat-ref', limit: 40, background: true }, undefined, undefined, undefined, undefined, signal)
  expect(service.readSource).toHaveBeenLastCalledWith('chat-ref', { limit: 40, signal, background: true })
  await dispatchArkmeHostOperation(service as never, 'source.timeline', { sourceRef: 'chat-ref', cursor: { afterSequence: 0 }, limit: 20 }, undefined, undefined, undefined, undefined, signal)
  expect(service.readSource).toHaveBeenLastCalledWith('chat-ref', { cursor: { afterSequence: 0 }, limit: 20, signal })
  await dispatchArkmeHostOperation(service as never, 'source.timeline', { sourceRef: 'chat-ref', cursor: { afterSequence: 834, firstUnread: true }, limit: 1 }, undefined, undefined, undefined, undefined, signal)
  expect(service.readSource).toHaveBeenLastCalledWith('chat-ref', { cursor: { afterSequence: 834, firstUnread: true }, limit: 1, signal })

  await expect(dispatchArkmeHostOperation(service as never, 'source.timeline', { sourceRef: 'chat-ref', cursor: { afterSequence: -1 } }))
    .rejects.toMatchObject({ code: 'chat-timeline-sequence-invalid' })

})

it('passes contact detail request cancellation to each existing business owner', async () => {
  const controller = new AbortController()
  const service = {
    directoryContactProfile: vi.fn(), directoryContactWorld: vi.fn(), openDirectoryContactChat: vi.fn(),
  }
  for (const operation of ['directory.contact.profile', 'directory.contact.world', 'directory.contact.open-chat'] as const) {
    await dispatchArkmeHostOperation(service as never, operation, { contactRef: 'contact-ref' }, undefined, undefined, undefined, undefined, controller.signal)
  }
  expect(service.directoryContactProfile).toHaveBeenCalledWith('contact-ref', controller.signal)
  expect(service.directoryContactWorld).toHaveBeenCalledWith('contact-ref', expect.objectContaining({ signal: controller.signal }))
  expect(service.openDirectoryContactChat).toHaveBeenCalledWith('contact-ref', controller.signal)
})

it('serializes only safe Host recovery and image failure metadata across the real HTTP boundary', async () => {
  const service = { listDirectory: async () => {
    throw new ArkmePluginError('arkme-code-1002', '服务器繁忙', true, 502, {
      failureKind: 'rate_limited', retryAfterMillis: 1200, retryScope: 'route',
      recovery: { owner: 'host', attempts: 3, exhausted: true },
      imageFailures: [{ fileRef: 'arkme-file-v1.failed', fileName: 'image.png', phase: 'upload' }],
      responseData: { accessToken: 'must-not-leak' }, cause: new Error('private-upstream-details'),
    })
  } }
  const server = createServer(createArkmeHostApi(service as never, { expectedPort: 0, allowNonLoopback: false }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('test server address missing')
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/arkme-self/api`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'directory.list', params: { section: 'contacts', limit: 1 } }),
    })
    expect(response.status).toBe(502)
    expect(response.headers.get('server-timing')).toMatch(/^arkme;dur=\d+\.\d$/)
    expect(await response.json()).toEqual({ ok: false, error: {
      code: 'arkme-code-1002', message: '服务器繁忙', retryable: true,
      failureKind: 'rate_limited', retryAfterMillis: 1200, retryScope: 'route',
      recovery: { owner: 'host', attempts: 3, exhausted: true },
      imageFailures: [{ fileRef: 'arkme-file-v1.failed', fileName: 'image.png', phase: 'upload' }],
    } })
  } finally {
    server.close()
    await once(server, 'close')
  }
})

function fakeService() {
  return {
    resolveLinkMetadata: vi.fn(async (
      url: string,
      _options?: unknown,
    ): Promise<{ url: string; title: string } | null> => ({ url, title: '即我 Jotmo' })),
    prepareOutgoingCall: vi.fn(async (input: unknown) => input),
    createShareCallLink: vi.fn(async (input: unknown) => input),
    prepareCallReceiver: vi.fn(async () => ({})),
    claimIncomingCall: vi.fn(async (input: unknown) => input),
    listCallHistory: vi.fn(async (input: unknown) => input),
    callDetail: vi.fn(async (callRef: string) => ({ callRef })),
    retryCallSummary: vi.fn(async (callRef: string) => ({ callRef, status: 'submitted' })),
    claimOutgoingCallIntent: vi.fn(async () => null),
    resolveOutgoingCallIntent: vi.fn(async () => undefined),
    heartbeatOutgoingCall: vi.fn(async () => ({ expiresAtMillis: 1 })),
    releaseOutgoingCall: vi.fn(async () => undefined),
    searchRemote: vi.fn(async (input: unknown) => input),
    searchTagRecords: vi.fn(async (input: unknown) => input),
    searchScene: vi.fn(async (input: unknown) => input),
    searchImages: vi.fn(async (input: unknown) => input),
    searchRecordings: vi.fn(async (input: unknown) => input),
    calendarBuckets: vi.fn(async (input: unknown) => input),
    calendarChatStatistics: vi.fn(async (input: unknown) => input),
    calendarRecords: vi.fn(async (input: unknown) => input),
    searchContact: vi.fn(async (identifier: string) => ({ identifier })),
    addContact: vi.fn(async (_contactRef: string, options: unknown) => options),
    createGroup: vi.fn(async (title: string, clientMutationId: string) => ({ title, clientMutationId })),
    createBotSummary: vi.fn(async (input: unknown) => input),
    aiVideoList: vi.fn(async (input: unknown) => input),
    queryFileAssets: vi.fn(async (input: unknown) => input),
    arkoRunStatus: vi.fn(async () => ({ status: 'running' })),
    arkoCancel: vi.fn(async () => ({ status: 'cancel_requested' })),
    interwovenMoments: vi.fn(async (sourceRef: string) => ({ sourceRef })),
    interwovenMomentDetail: vi.fn(async (sourceRef: string, momentRef: string) => ({ sourceRef, momentRef })),
    interwovenReadReceipts: vi.fn(async () => ({ items: [] })),
    relatedQuickNotesFromMessage: vi.fn(async (sourceRef: string, messageActionRef: string) => ({ sourceRef, messageActionRef })),
    relatedQuickNotesFromMoment: vi.fn(async (sourceRef: string, momentRef: string) => ({ sourceRef, momentRef })),
    relatedQuickNoteDetail: vi.fn(async (sourceRef: string, relatedRef: string) => ({ sourceRef, relatedRef })),
    readSourceAround: vi.fn(async (sourceRef: string, itemUid: string, recordOwnerUserId: number, options: unknown) => ({ sourceRef, itemUid, recordOwnerUserId, options })),
    listSourceMembers: vi.fn(async (sourceRef: string, options: unknown) => ({ sourceRef, options })),
    sourceMemberRecords: vi.fn(async (sourceRef: string, memberRef: string, mode: string, options: unknown) => ({ sourceRef, memberRef, mode, options })),
    messageReadReceiptSummaries: vi.fn(async (sourceRef: string, items: unknown, options: unknown) => ({ sourceRef, items, options })),
    messageReadReceiptDetail: vi.fn(async (sourceRef: string, itemUid: string, sequence: number, options: unknown) => ({ sourceRef, itemUid, sequence, options })),
    recordEditHistoryPage: vi.fn(async () => ({ items: [], hasMore: false })),
    messageSnapshotDetail: vi.fn(async (sourceRef: string, actionRef: string, options: unknown) => ({ sourceRef, actionRef, options })),
    officialAuthorProfile: vi.fn(async () => ({ userId: 11, displayName: '阿森', avatarRef: 'author-avatar-ref' })),
    openOfficialAuthorPrivateChat: vi.fn(async () => ({ source: { sourceRef: 'official-author-source' } })),
    openPrivateChatFromUser: vi.fn(async (peerUserId: number, options: unknown) => ({ peerUserId, options })),
    openPrivateChatFromContact: vi.fn(async (contactRef: string) => ({ source: { sourceRef: `source:${contactRef}` } })),
    openPrivateChatFromMember: vi.fn(async (sourceRef: string, memberRef: string) => ({ sourceRef, memberRef })),
    reportMessage: vi.fn(async (messageRef: string, reportType: number, options: unknown) => ({ messageRef, reportType, options })),
    withdrawGroupMessage: vi.fn(async (messageWithdrawalRef: string, options: unknown) => ({ messageWithdrawalRef, options })),
    copySourceMessageLink: vi.fn(async (sourceRef: string, actionRefs: unknown, options: unknown) => ({ sourceRef, actionRefs, options })),
    resolveMessageCopyLink: vi.fn(async (sid: string, options: unknown) => ({ sid, options })),
    extendMessageCopyLink: vi.fn(async (sid: string, itemIndex: number, textContent: string, recordUid: string, options: unknown) => ({ sid, itemIndex, textContent, recordUid, options })),
    sourceMessageExtensionContext: vi.fn(async (sourceRef: string, messageActionRef: string, options: unknown) => ({ sourceRef, messageActionRef, options })),
    sourceMessageExtensionParent: vi.fn(async (sourceRef: string, messageActionRef: string, options: unknown) => ({ sourceRef, messageActionRef, options })),
    extendSourceMessage: vi.fn(async (sourceRef: string, messageActionRef: string, textContent: string, recordUid: string, fileRefs: unknown, options: unknown) => ({ sourceRef, messageActionRef, textContent, recordUid, fileRefs, options })),
    sharedRecordingDetail: vi.fn(async (detailRef: string, options: unknown) => ({ detailRef, options })),
    forwardSourceMessages: vi.fn(async (sourceRef: string, actionRefs: unknown, options: unknown) => ({ sourceRef, actionRefs, options })),
    sendSourceText: vi.fn(async (_sourceRef: string, _text: string, options: unknown) => options),
    sendSourceRich: vi.fn(async () => undefined),
    fileSend: vi.fn(async (input: unknown) => input),
    backgroundSoundPreference: vi.fn(async () => ({ userId: 42, found: true, enabled: false })),
    updateBackgroundSoundPreference: vi.fn(async (enabled: boolean) => ({ userId: 42, found: true, enabled })),
    favoriteStickers: vi.fn(async () => ({ items: [], itemCount: 0, updatedAtMillis: 0 })),
    addFavoriteSticker: vi.fn(async (item: unknown) => item),
    manageFavoriteSticker: vi.fn(async (fileAssetUid: string, action: string) => ({ fileAssetUid, action })),
    sendFavoriteSticker: vi.fn(async (_sourceRef: string, _fileAssetUid: string, options: unknown) => options),
    longArticleDetail: vi.fn(async (sourceRef: string, itemUid: string) => ({ sourceRef, itemUid })),
    updateLongArticle: vi.fn(async (_sourceRef: string, _itemUid: string, input: unknown) => input),
    getLongArticleDraft: vi.fn(async () => undefined),
    putLongArticleDraft: vi.fn(async () => undefined),
    removeLongArticleDraft: vi.fn(async () => undefined),
    recordReeditEditor: vi.fn(async (sourceRef: string, itemUid: string) => ({ sourceRef, itemUid })),
    saveRecordReeditDraft: vi.fn(async () => ({ draftRevision: 7 })),
    submitRecordReedit: vi.fn(async () => ({ state: 'pending', submissionId: 'submission' })),
    recordReeditSubmissions: vi.fn(async () => []),
    resumeRecordReeditSubmissions: vi.fn(async () => {}),
    prepareRecordReedit: vi.fn(async (input: unknown) => ({
      ...(input as Record<string, unknown>), expectedUserId: 42, sourceIdentityKey: 'host-only',
      draftRevision: 7, baseVersion: 3, baseContentFingerprint: 'fingerprint',
    })),
    commitRecordReedit: vi.fn(async () => ({
      status: 'committed', itemUid: 'record-1', version: 4, revisionUid: 'revision-1', projectionState: 'pending',
    })),
    prepareDiscardRecordReeditDraft: vi.fn(async () => ({
      expectedUserId: 42, sourceRef: 'source-1', sourceIdentityKey: 'host-only', sourceDisplayName: '会话',
      itemUid: 'record-1', draftRevision: 7, textPreview: '草稿',
    })),
    discardRecordReeditDraft: vi.fn(async () => ({ status: 'discarded', itemUid: 'record-1' })),
    listGroupMemberCandidates: vi.fn(async () => ({ items: [] })),
    addGroupMembers: vi.fn(async () => ({ items: [] })),
    removeGroupMember: vi.fn(async (sourceRef: string, memberRef: string, options: unknown) => ({ sourceRef, memberRef, options })),
    listGroupJoinRestrictions: vi.fn(async (sourceRef: string, options: unknown) => ({ sourceRef, options, items: [] })),
    setGroupJoinRestriction: vi.fn(async (sourceRef: string, memberRef: string, restricted: boolean, options: unknown) => ({ sourceRef, memberRef, restricted, options })),
    groupInvitePreview: vi.fn(async () => ({ inviteLink: 'https://example.test/invite' })),
    listGroupBots: vi.fn(async () => ({ items: [] })),
    addGroupBot: vi.fn(async () => ({ installed: true })),
    removeGroupBot: vi.fn(async (sourceRef: string, botRef: string, options: unknown) => ({ sourceRef, botRef, options, installed: false })),
    generateGroupAiPolishRuleForSource: vi.fn(async () => ({ confirmationRef: 'confirm-1' })),
    prepareEnableGroupAiPolishRuleForSource: vi.fn(async () => ({ confirmationRef: 'confirm-2' })),
    listMyWorldFeed: vi.fn(async (input: unknown) => input),
    listUserWorldFeed: vi.fn(async (_userId: number, input: unknown) => input),
    publishWorldText: vi.fn(async (input: unknown) => input),
    publishWorldFileAssets: vi.fn(async (input: unknown) => input),
    worldVoiceprintSocialContext: vi.fn(async (recordRef: string, options: unknown) => ({ recordRef, options })),
    inviteWorldVoiceprint: vi.fn(async (recordRef: string) => ({ sent: true, peerDisplayName: '小林', recordRef })),
    billingQuota: vi.fn(async () => ({
      availableNanoCny: '1200', totalNanoCny: '1500', reservedNanoCny: '300', currency: 'CNY',
    })),
    billingProducts: vi.fn(async () => ({ items: [] })),
    createBillingOrder: vi.fn(async (input: unknown) => input),
    billingOrderStatus: vi.fn(async (orderId: string) => ({ orderId, status: 'pending' })),
    checkArkmeIdAvailability: vi.fn(async (arkmeId: string) => ({ available: true, reason: '', arkmeId })),
    setArkmeIdOnce: vi.fn(async (arkmeId: string) => ({ arkmeId, changed: true, canUpdate: false, revision: 2 })),
    userBanStatus: vi.fn(async (sourceRef: string) => ({
      sourceRef, targetUserId: 42, displayName: '何', exists: false, banned: false,
    })),
    banPrivateChatUser: vi.fn(async (sourceRef: string, remark: string) => ({
      sourceRef, targetUserId: 42, displayName: '何', status: 'banned', operatorUserId: 7, remark,
      bannedAtMillis: 1, unbannedAtMillis: 0, updatedAtMillis: 1,
    })),
    unbanPrivateChatUser: vi.fn(async (sourceRef: string, remark: string) => ({
      sourceRef, targetUserId: 42, displayName: '何', status: 'unbanned', operatorUserId: 7, remark,
      bannedAtMillis: 1, unbannedAtMillis: 2, updatedAtMillis: 2,
    })),
  }
}

describe('provider instance Host API dispatch', () => {
  it('returns the same process identity used by the realtime transport', async () => {
    await expect(dispatchArkmeHostOperation({} as never, 'provider.instance', {}))
      .resolves.toEqual({ instanceId: ARKME_RUNTIME_INSTANCE_ID })
    await expect(dispatchArkmeHostOperation({} as never, 'provider.instance', {}))
      .resolves.toEqual({ instanceId: ARKME_RUNTIME_INSTANCE_ID })
  })
})

describe('account settings Host API dispatch', () => {
  it('dispatches Arkme ID checks and writes without browser-owned account fields', async () => {
    const service = fakeService()

    await expect(dispatchArkmeHostOperation(service as never, 'user.arkme-id.check', {
      arkmeId: '  Lucis_01  ', userId: 999,
    })).resolves.toMatchObject({ arkmeId: '  Lucis_01  ' })
    await expect(dispatchArkmeHostOperation(service as never, 'user.arkme-id.set', {
      arkmeId: 'Lucis_01', accessToken: 'secret',
    })).resolves.toMatchObject({ arkmeId: 'Lucis_01', changed: true })

    expect(service.checkArkmeIdAvailability).toHaveBeenCalledWith('  Lucis_01  ')
    expect(service.setArkmeIdOnce).toHaveBeenCalledWith('Lucis_01')
  })
})

describe('user-ban Host API dispatch', () => {
  it('shares and withdraws only through signed recording and conversation references', async () => {
    const service = { shareRelatedRecording: vi.fn(), withdrawRelatedRecording: vi.fn() }
    const params = { sourceRef: 'current-chat', actionRef: 'signed-recording', counterpartUserId: 999, transcript: 'forged', rel_uid: 'other-relation' }
    await dispatchArkmeHostOperation(service as never, 'related-recordings.share', params)
    await dispatchArkmeHostOperation(service as never, 'related-recordings.withdraw', params)
    expect(service.shareRelatedRecording).toHaveBeenCalledWith('current-chat', 'signed-recording')
    expect(service.withdrawRelatedRecording).toHaveBeenCalledWith('current-chat', 'signed-recording')
  })
  it('preserves cancellation through both related-recording routes', async () => {
    const controller = new AbortController()
    const service = { relatedRecordingEligibility: vi.fn(), relatedRecordings: vi.fn() }
    await dispatchArkmeHostOperation(service as never, 'related-recordings.eligibility', { sourceRef: 'source' },
      undefined, undefined, undefined, undefined, controller.signal)
    await dispatchArkmeHostOperation(service as never, 'related-recordings.page', { sourceRef: 'source' },
      undefined, undefined, undefined, undefined, controller.signal)
    expect(service.relatedRecordingEligibility).toHaveBeenCalledWith('source', controller.signal)
    expect(service.relatedRecordings).toHaveBeenCalledWith('source', expect.objectContaining({ signal: controller.signal }))
  })
  it('forwards only the account-bound private-chat source and bounded remark', async () => {
    const service = fakeService()

    const status = await dispatchArkmeHostOperation(service as never, 'user-ban.status', {
      sourceRef: 'source-ref', userId: 999, accessToken: 'secret',
    })
    const banned = await dispatchArkmeHostOperation(service as never, 'user-ban.ban', {
      sourceRef: 'source-ref', remark: '私聊复核', userId: 999,
    })
    const unbanned = await dispatchArkmeHostOperation(service as never, 'user-ban.unban', {
      sourceRef: 'source-ref', remark: '复核通过', operatorId: 999,
    })

    expect(service.userBanStatus).toHaveBeenCalledWith('source-ref', undefined)
    expect(service.banPrivateChatUser).toHaveBeenCalledWith('source-ref', '私聊复核', undefined)
    expect(service.unbanPrivateChatUser).toHaveBeenCalledWith('source-ref', '复核通过', undefined)
    expect(status).toEqual({ sourceRef: 'source-ref', displayName: '何', exists: false, banned: false })
    expect(banned).not.toHaveProperty('targetUserId')
    expect(banned).not.toHaveProperty('operatorUserId')
    expect(unbanned).not.toHaveProperty('targetUserId')
  })

  it('passes the creating conversation capability and cancellation signal to the existing topic owner', async () => {
    const service = { createTopic: vi.fn(async () => ({ source: {} })) }
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'topic.create', { title: '新主题', contextSourceRef: 'signed-self' },
      undefined, undefined, undefined, undefined, signal)
    expect(service.createTopic).toHaveBeenCalledWith('新主题', undefined, { contextSourceRef: 'signed-self', signal })
  })

  it('routes topic candidates separately from conversation directory reads with cancellation', async () => {
    const service = { listTopicCandidates: vi.fn(async () => ({ items: [], hasMore: false })) }
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'topic.candidates', { keyword: '工作', cursor: 'opaque-cursor' },
      undefined, undefined, undefined, undefined, signal)
    expect(service.listTopicCandidates).toHaveBeenCalledWith('工作', 'opaque-cursor', signal)
  })

  it('dispatches topic assignment with exact references and the request cancellation signal', async () => {
    const service = { assignRecordTopic: vi.fn(async () => ({ movedRecordUids: ['r1'], projectionRefreshPending: false })) }
    const signal = new AbortController().signal
    const params = { sourceRef: 'self', assignmentRefs: ['signed-r1'], targetSourceRef: 'topic' }
    await dispatchArkmeHostOperation(service as never, 'source.record-topic.assign', params,
      undefined, undefined, undefined, undefined, signal)
    expect(service.assignRecordTopic).toHaveBeenCalledWith(params, signal)
  })

  it.each([null, 1, {}, []])('never coerces a malformed assignment target into release: %j', async targetSourceRef => {
    const service = { assignRecordTopic: vi.fn() }
    await expect(dispatchArkmeHostOperation(service as never, 'source.record-topic.assign', {
      sourceRef: 'topic', assignmentRefs: ['signed-r1'], targetSourceRef,
    })).rejects.toMatchObject({ code: 'record-topic-target-invalid' })
    expect(service.assignRecordTopic).not.toHaveBeenCalled()
  })

  it.each([undefined, 'ref', ['ref', null]])('rejects malformed assignment arrays: %j', async assignmentRefs => {
    const service = { assignRecordTopic: vi.fn() }
    await expect(dispatchArkmeHostOperation(service as never, 'source.record-topic.assign', {
      sourceRef: 'topic', assignmentRefs,
    })).rejects.toMatchObject({ code: 'record-topic-selection-invalid' })
    expect(service.assignRecordTopic).not.toHaveBeenCalled()
  })

  it('requires the active same-origin Browser before a ban mutation', async () => {
    const service = fakeService()
    const server = createServer(createArkmeHostApi(service as never, {
      expectedPort: 3080,
      allowNonLoopback: false,
    }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server address missing')
    const endpoint = `http://127.0.0.1:${String(address.port)}/arkme-self/api`
    const body = JSON.stringify({ operation: 'user-ban.ban', params: { sourceRef: 'source-ref', remark: '私聊复核' } })
    try {
      const rejected = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      })
      expect(rejected.status).toBe(403)
      await expect(rejected.json()).resolves.toMatchObject({ ok: false, error: { code: 'origin-required' } })
      expect(service.banPrivateChatUser).not.toHaveBeenCalled()

      const accepted = await fetch(endpoint, {
        method: 'POST', headers: { Origin: 'http://127.0.0.1:3080', 'Content-Type': 'application/json' }, body,
      })
      expect(accepted.status).toBe(200)
      expect(service.banPrivateChatUser).toHaveBeenCalledWith('source-ref', '私聊复核', expect.any(AbortSignal))

      for (const operation of ['beans.topup.create', 'beans.aiPoints.purchase'] as const) {
        const beansRes = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operation,
            params: {
              expectedAccountScope: 'test:42',
              productCode: 'beans-cny-6',
              paymentMethod: 'wechat_native',
              clientRequestId: '8e37aebc-e2ba-4db2-b589-da729867410c',
            },
          }),
        })
        expect(beansRes.status).toBe(403)
        await expect(beansRes.json()).resolves.toMatchObject({ ok: false, error: { code: 'origin-required' } })
      }
    } finally {
      server.close()
      await once(server, 'close')
    }
  })
})

describe('billing Host API dispatch', () => {
  it('dispatches quota and product reads without browser account fields', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'billing.quota', { userId: 999 })
    await dispatchArkmeHostOperation(service as never, 'billing.products', { accessToken: 'secret' })

    expect(service.billingQuota).toHaveBeenCalledWith()
    expect(service.billingProducts).toHaveBeenCalledWith()
  })

  it('passes only the normalized order creation identity to the service', async () => {
    const service = fakeService()
    const clientRequestId = '8e37aebc-e2ba-4db2-b589-da729867410c'

    await dispatchArkmeHostOperation(service as never, 'billing.order.create', {
      productId: 'product-1', paymentMethod: 'wechat_native', clientRequestId,
      amountMinor: 1, userId: 999,
    })

    expect(service.createBillingOrder).toHaveBeenCalledWith({
      productId: 'product-1', paymentMethod: 'wechat_native', clientRequestId,
    })
  })

  it.each([
    [{ productId: '', paymentMethod: 'wechat_native', clientRequestId: '8e37aebc-e2ba-4db2-b589-da729867410c' }, 'billing-product-id-invalid'],
    [{ productId: 'product-1', paymentMethod: 'card', clientRequestId: '8e37aebc-e2ba-4db2-b589-da729867410c' }, 'billing-payment-method-invalid'],
    [{ productId: 'product-1', paymentMethod: 'alipay_pc_web', clientRequestId: '' }, 'billing-client-request-id-invalid'],
    [{ productId: 'product-1', paymentMethod: 'alipay_pc_web', clientRequestId: 'request-1' }, 'billing-client-request-id-invalid'],
  ])('rejects invalid order creation parameters', async (params, code) => {
    const service = fakeService()

    await expect(dispatchArkmeHostOperation(service as never, 'billing.order.create', params))
      .rejects.toMatchObject({ code })
    expect(service.createBillingOrder).not.toHaveBeenCalled()
  })

  it('requires an order UUID and does not forward unknown status fields', async () => {
    const service = fakeService()
    const orderId = '755a40f2-b5a5-420f-a7c5-1e4543cf016c'

    await expect(dispatchArkmeHostOperation(service as never, 'billing.order.status', { orderId: '' }))
      .rejects.toMatchObject({ code: 'billing-order-id-invalid' })
    await expect(dispatchArkmeHostOperation(service as never, 'billing.order.status', { orderId: 'order-1' }))
      .rejects.toMatchObject({ code: 'billing-order-id-invalid' })
    await dispatchArkmeHostOperation(service as never, 'billing.order.status', { orderId, accessToken: 'secret' })
    expect(service.billingOrderStatus).toHaveBeenCalledWith(orderId)
  })
})

describe('favorite sticker Host API dispatch', () => {
  it('forwards one bounded favorite sticker addition', async () => {
    const service = fakeService()
    const item = {
      fileAssetUid: 'asset-12345678', fileName: 'wave.gif', mimeType: 'image/gif', size: 128, fileKind: 1,
      isAnimated: true,
    }

    await dispatchArkmeHostOperation(service as never, 'favorite-stickers.add', { item, signedUrl: 'must-not-forward' })

    expect(service.addFavoriteSticker).toHaveBeenCalledWith(item)
  })

  it('forwards only the bounded sticker id and management action', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'favorite-stickers.manage', {
      fileAssetUid: 'asset-12345678', action: 'move-to-front', accountId: 999, signedUrl: 'must-not-forward',
    })

    expect(service.manageFavoriteSticker).toHaveBeenCalledWith('asset-12345678', 'move-to-front')
    await expect(dispatchArkmeHostOperation(service as never, 'favorite-stickers.manage', {
      fileAssetUid: 'asset-12345678', action: 'replace',
    })).rejects.toMatchObject({ code: 'favorite-sticker-manage-invalid' })
  })
})

describe('link metadata Host API dispatch', () => {
  it('dispatches bounded share preview without invoking message detail', async () => {
    const service = { resolveSharePreview: vi.fn(async () => ({ kind: 'message', state: 'ready', author: '原作者' })) }
    const controller = new AbortController()
    await expect(dispatchArkmeHostOperation(service as never, 'share.preview', { url: 'https://jiwo.cc/s/Abcdef1234567890' }, undefined, undefined, undefined, undefined, controller.signal)).resolves.toMatchObject({ author: '原作者' })
    expect(service.resolveSharePreview).toHaveBeenCalledWith('https://jiwo.cc/s/Abcdef1234567890', controller.signal)
  })
  it('dispatches link title resolution through its dedicated infrastructure owner', async () => {
    const service = fakeService()
    const request = new AbortController()

    await expect(dispatchArkmeHostOperation(service as never, 'link.metadata', {
      url: 'https://jotmo.ai/path',
    }, undefined, undefined, undefined, undefined, request.signal)).resolves.toEqual({
      url: 'https://jotmo.ai/path', title: '即我 Jotmo',
    })
    expect(service.resolveLinkMetadata).toHaveBeenCalledWith('https://jotmo.ai/path', { signal: request.signal })
  })

  it('uses the extension share page title for Arkme extension share links', async () => {
    const service = fakeService()
    const url = 'https://jiwo.cc/app/share/extension/extshare_0123456789abcdef0123456789abcdef'
    const pageMetadata = {
      url,
      title: '指尖烟花 - 即我扩展',
      siteName: 'jiwo.cc',
    }
    service.resolveLinkMetadata.mockResolvedValueOnce(pageMetadata)
    const request = new AbortController()
    const extensionManager = {
      readSharedDetail: vi.fn(async () => ({
        name: '指尖烟花',
        description: '点击夜空燃放烟花。',
        visibility: 'public',
        share_scope: 'link_readonly',
        latest_stable_version: '1.0.0',
        preview_images: [],
        rating_summary: { average: 0, count: 0, histogram: [0, 0, 0, 0, 0] },
      })),
    }

    await expect(dispatchArkmeHostOperation(
      service as never,
      'link.metadata',
      { url },
      undefined,
      extensionManager as never,
      undefined,
      undefined,
      request.signal,
    )).resolves.toEqual({
      url,
      title: '指尖烟花 - 即我扩展',
      siteName: 'jiwo.cc',
    })
    expect(service.resolveLinkMetadata).toHaveBeenCalledWith(url, { signal: request.signal })
    expect(extensionManager.readSharedDetail).not.toHaveBeenCalled()
  })

  it('falls back to extension share detail when the page title is unavailable', async () => {
    const service = fakeService()
    const url = 'https://jiwo.cc/app/share/extension/extshare_0123456789abcdef0123456789abcdef'
    const genericPageMetadata = {
      url,
      title: '即我',
      siteName: 'jiwo.cc',
    }
    service.resolveLinkMetadata.mockResolvedValueOnce(genericPageMetadata)
    const request = new AbortController()
    const extensionManager = {
      readSharedDetail: vi.fn(async () => ({
        name: '指尖烟花',
        description: '点击夜空燃放烟花。',
        visibility: 'public',
        share_scope: 'link_readonly',
        latest_stable_version: '1.0.0',
        preview_images: [],
        rating_summary: { average: 0, count: 0, histogram: [0, 0, 0, 0, 0] },
      })),
    }

    await expect(dispatchArkmeHostOperation(
      service as never,
      'link.metadata',
      { url },
      undefined,
      extensionManager as never,
      undefined,
      undefined,
      request.signal,
    )).resolves.toEqual({
      url,
      title: '指尖烟花',
      description: '点击夜空燃放烟花。',
      siteName: 'jiwo.cc',
    })
    expect(service.resolveLinkMetadata).toHaveBeenCalledWith(url, { signal: request.signal })
    expect(extensionManager.readSharedDetail).toHaveBeenCalledWith(
      'extshare_0123456789abcdef0123456789abcdef',
      request.signal,
    )
  })

  it('owns the public SDK non-null fallback without forwarding that policy into infrastructure', async () => {
    const service = fakeService()
    service.resolveLinkMetadata.mockResolvedValueOnce(null)
    const request = new AbortController()

    await expect(dispatchArkmeHostOperation(service as never, 'source.link-metadata.resolve', {
      url: ' https://example.com/a ', cookie: 'must-not-forward',
    }, undefined, undefined, undefined, undefined, request.signal)).resolves.toEqual({
      url: 'https://example.com/a', title: '分享链接', siteName: 'example.com',
    })
    expect(service.resolveLinkMetadata).toHaveBeenCalledWith(' https://example.com/a ', {
      signal: request.signal,
    })

    service.resolveLinkMetadata.mockResolvedValueOnce(null)
    await expect(dispatchArkmeHostOperation(service as never, 'source.link-metadata.resolve', {
      url: 'https://github.com/arkme-senx/arkme-dsh-plugin/pull/145',
    })).resolves.toEqual({
      url: 'https://github.com/arkme-senx/arkme-dsh-plugin/pull/145',
      title: 'Pull Request #145 · arkme-senx/arkme-dsh-plugin',
      siteName: 'github.com',
    })
  })

  it('requires a same-origin Browser request before starting link metadata work', async () => {
    const service = fakeService()
    const server = createServer(createArkmeHostApi(service as never, {
      expectedPort: 3080,
      allowNonLoopback: false,
    }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server address missing')
    try {
      const response = await fetch(`http://127.0.0.1:${String(address.port)}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'link.metadata', params: { url: 'https://jotmo.ai/' } }),
      })

      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({ ok: false, error: { code: 'origin-required' } })
      expect(service.resolveLinkMetadata).not.toHaveBeenCalled()

      const accepted = await fetch(`http://127.0.0.1:${String(address.port)}/arkme-self/api`, {
        method: 'POST',
        headers: { Origin: 'http://127.0.0.1:3080', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'link.metadata', params: { url: 'https://jotmo.ai/' } }),
      })
      expect(accepted.status).toBe(200)
      expect(service.resolveLinkMetadata).toHaveBeenCalledWith('https://jotmo.ai/', {
        signal: expect.any(AbortSignal),
      })
    } finally {
      server.close()
      await once(server, 'close')
    }
  })
})

describe('World publish Host API dispatch', () => {
  it('aborts an in-flight voiceprint generation when its Browser request disconnects', async () => {
    let upstreamSignal: AbortSignal | undefined
    const generationStarted = Promise.withResolvers<void>()
    const generationAborted = Promise.withResolvers<void>()
    const service = {
      generateWorldVoiceprintPlayback: vi.fn(async (input: { signal?: AbortSignal }) => {
        upstreamSignal = input.signal
        generationStarted.resolve()
        await new Promise<void>(resolve => {
          if (input.signal?.aborted === true) resolve()
          else input.signal?.addEventListener('abort', () => { resolve() }, { once: true })
        })
        generationAborted.resolve()
        throw new Error('cancelled')
      }),
    }
    const server = createServer(createArkmeHostApi(service as never, {
      expectedPort: 0,
      allowNonLoopback: false,
    }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server address missing')
    const controller = new AbortController()
    try {
      const request = fetch(`http://127.0.0.1:${String(address.port)}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'world.voiceprint.playback.generate',
          params: { recordRef: 'record-ref', chunkIndex: 0 },
        }),
        signal: controller.signal,
      })
      await generationStarted.promise
      controller.abort()
      await expect(request).rejects.toMatchObject({ name: 'AbortError' })
      await generationAborted.promise
      expect(upstreamSignal?.aborted).toBe(true)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  it('keeps text publishing separate and drops Browser-owned fields', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'world.publish-text', {
      clientMutationId: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      textContent: ' 世界正文 ',
      recordUid: 'must-not-forward',
      accessToken: 'must-not-forward',
      fileAssets: [{ fileAssetUid: 'must-not-forward' }],
    })

    expect(service.publishWorldText).toHaveBeenCalledWith({
      clientMutationId: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      textContent: ' 世界正文 ',
    })
    expect(service.publishWorldFileAssets).not.toHaveBeenCalled()
  })

  it('accepts only bounded image upload results for file-asset publishing', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'world.publish-file-assets', {
      clientMutationId: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      textContent: '图片正文',
      fileAssets: [{
        fileAssetUid: 'asset-12345678', fileName: 'a.png', mimeType: 'image/png',
        size: 128, fileKind: 1, sortOrder: 99, signedUrl: 'must-not-forward',
      }],
    })

    expect(service.publishWorldFileAssets).toHaveBeenCalledWith({
      clientMutationId: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      textContent: '图片正文',
      fileAssets: [{
        fileAssetUid: 'asset-12345678', fileName: 'a.png', mimeType: 'image/png',
        size: 128, fileKind: 1,
      }],
    })
  })

  it('matches the mobile limit of 27 images when publishing World posts', async () => {
    const service = fakeService()
    const image = (index: number) => ({
      fileAssetUid: `asset-${String(index).padStart(8, '0')}`,
      fileName: `${String(index)}.png`,
      mimeType: 'image/png',
      size: 128,
      fileKind: 1,
    })

    await dispatchArkmeHostOperation(service as never, 'world.publish-file-assets', {
      clientMutationId: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      textContent: '二十七张图片',
      fileAssets: Array.from({ length: 27 }, (_value, index) => image(index + 1)),
    })
    expect(service.publishWorldFileAssets).toHaveBeenCalledOnce()

    await expect(dispatchArkmeHostOperation(service as never, 'world.publish-file-assets', {
      clientMutationId: '7e0f21bf-5f04-477c-b221-f8285d4a88b2',
      textContent: '二十八张图片',
      fileAssets: Array.from({ length: 28 }, (_value, index) => image(index + 1)),
    })).rejects.toMatchObject({ code: 'world-publish-assets-invalid', message: '请选择 1 至 27 张图片' })
  })

  it('rejects non-image assets before entering the World domain', async () => {
    const service = fakeService()

    await expect(dispatchArkmeHostOperation(service as never, 'world.publish-file-assets', {
      clientMutationId: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      textContent: '文件正文',
      fileAssets: [{
        fileAssetUid: 'asset-12345678', fileName: 'a.pdf', mimeType: 'application/pdf',
        size: 128, fileKind: 4,
      }],
    })).rejects.toMatchObject({ code: 'world-publish-assets-invalid' })
    expect(service.publishWorldFileAssets).not.toHaveBeenCalled()
  })
})

describe('group member Host API dispatch', () => {
  it('forwards only bounded candidate discovery and add fields', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'group.member-candidates', {
      sourceRef: 'group-ref', query: '林', limit: 12.8, userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'group.member-candidates', {
      sourceRef: 'group-ref', groupSourceRefs: ['peer-group-ref'], userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'group.members.add', {
      sourceRef: 'group-ref', candidateRefs: ['candidate-1'], userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'group.invite-preview', {
      sourceRef: 'group-ref', userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'group.bots', { sourceRef: 'group-ref', userId: 999 })
    await dispatchArkmeHostOperation(service as never, 'group.bot.add', { sourceRef: 'group-ref', botRef: 'bot-ref', userId: 999 })
    await dispatchArkmeHostOperation(service as never, 'group.bot.remove', { sourceRef: 'group-ref', botRef: 'bot-ref', userId: 999 })
    expect(service.listGroupMemberCandidates).toHaveBeenCalledWith('group-ref', { query: '林', limit: 12.8 })
    expect(service.listGroupMemberCandidates).toHaveBeenCalledWith('group-ref', { limit: 20, groupSourceRefs: ['peer-group-ref'] })
    expect(service.addGroupMembers).toHaveBeenCalledWith('group-ref', ['candidate-1'])
    expect(service.groupInvitePreview).toHaveBeenCalledWith('group-ref')
    expect(service.listGroupBots).toHaveBeenCalledWith('group-ref')
    expect(service.addGroupBot).toHaveBeenCalledWith('group-ref', 'bot-ref')
    expect(service.removeGroupBot).toHaveBeenCalledWith('group-ref', 'bot-ref', {})
  })
})

describe('group AI polish Host API dispatch', () => {
  it('forwards only source-bound rule data and a bounded browser-safe conversation', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.ai-polish.generate-rule', {
      sourceRef: 'group-ref', requirement: '更简洁', userId: 999,
      targetRuleRef: 'rule-ref',
      threadMessages: [
        { id: 'r0', role: 'ai', text: '说明要求' },
        { id: 'bad', role: 'system', text: '不能进入 Host owner' },
        { id: 'r1', role: 'user', text: '更简洁', ruleRef: 'internal-rule-ref' },
      ],
    })
    await dispatchArkmeHostOperation(service as never, 'source.ai-polish.prepare-enable', {
      sourceRef: 'group-ref', ruleRef: 'rule-ref', userId: 999,
    })
    expect(service.generateGroupAiPolishRuleForSource).toHaveBeenCalledWith('group-ref', '更简洁', {
      threadMessages: [
        { id: 'r0', role: 'ai', text: '说明要求' },
        { id: 'r1', role: 'user', text: '更简洁', ruleRef: 'internal-rule-ref' },
      ],
      targetRuleRef: 'rule-ref',
    })
    expect(service.prepareEnableGroupAiPolishRuleForSource).toHaveBeenCalledWith('group-ref', 'rule-ref')
  })
})

describe('conversation member Host API dispatch', () => {
  it('propagates timeline cancellation without changing its query', async () => {
    const service = { readSource: vi.fn().mockResolvedValue({ items: [] }) }
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'source.timeline', {
      sourceRef: 'source-ref', limit: 40,
    }, undefined, undefined, undefined, undefined, signal)
    expect(service.readSource).toHaveBeenCalledWith('source-ref', { limit: 40, signal })
  })
  it.each([7, '6690025278483443577'].flatMap(ownerId => [false, true].map(deferBotProfiles => ({ownerId, deferBotProfiles}))))('forwards the exact record identity and bounded around window for %s', async ({ownerId, deferBotProfiles}) => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.timeline-around', {
      sourceRef: 'source-ref', itemUid: 'record-parent', recordOwnerUserId: ownerId,
      beforeLimit: 20, afterLimit: 21, deferBotProfiles, chatSessionUid: 'must-not-forward',
    })
    expect(service.readSourceAround).toHaveBeenCalledWith('source-ref', 'record-parent', ownerId, {
      beforeLimit: 20, afterLimit: 21, ...(deferBotProfiles ? {deferBotProfiles: true} : {}),
    })
  })

  it('forwards only opaque member references and bounded paging fields', async () => {
    const service = fakeService()
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'source.members', {
      sourceRef: 'source-ref', activeOnly: false, userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'source.member-records', {
      sourceRef: 'source-ref', memberRef: 'member-ref', mode: 'mentioned', limit: 19, beforeSequence: 44,
      memberUserId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'chat.member.private.open', {
      sourceRef: 'source-ref', memberRef: 'member-ref', peerUserId: 999,
    }, undefined, undefined, undefined, undefined, signal)
    expect(service.listSourceMembers).toHaveBeenCalledWith('source-ref', { activeOnly: false })
    expect(service.sourceMemberRecords).toHaveBeenCalledWith('source-ref', 'member-ref', 'mentioned', {
      limit: 19,
      beforeSequence: 44,
    })
    expect(service.openPrivateChatFromMember).toHaveBeenCalledWith('source-ref', 'member-ref', { signal })
  })

  it('treats the browser-provided private-chat name as presentation-only input', async () => {
    const service = fakeService()
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'chat.private.open', {
      peerUserId: 7,
      displayName: '我的备注',
      title: '不得透传',
      peerDisplayNameSnapshot: '不得透传',
    }, undefined, undefined, undefined, undefined, signal)
    expect(service.openPrivateChatFromUser).toHaveBeenCalledWith(7, {
      presentationDisplayName: '我的备注',
      signal,
    })
  })

  it('opens the official author chat through its Host-owned route', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'chat.official-author.private.open', {
      peerUserId: 11,
      displayName: '伪造作者',
      sourceRef: 'leak',
    })
    expect(service.openOfficialAuthorPrivateChat).toHaveBeenCalledWith()
  })

  it('reads the official author profile through its Host-owned route', async () => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, 'chat.official-author.profile', {
      peerUserId: 999,
      displayName: '伪造作者',
    })).resolves.toEqual({ userId: 11, displayName: '阿森', avatarRef: 'author-avatar-ref' })
    expect(service.officialAuthorProfile).toHaveBeenCalledWith()
  })

  it('rejects an unknown member-record mode instead of silently widening it', async () => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, 'source.member-records', {
      sourceRef: 'source-ref', memberRef: 'member-ref', mode: 'all',
    })).rejects.toMatchObject({ code: 'chat-member-record-mode-invalid' })
    expect(service.sourceMemberRecords).not.toHaveBeenCalled()
  })

  it('keeps structured human mention fields while dropping browser-owned ids', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.send-text', {
      sourceRef: 'source-ref', textContent: '@小林 请看', recordUid: 'record-ref', relationUid: 'relation-ref',
      expectedUserId: 42,
      humanMentions: [{ mentionRef: 'mention-ref', startIndex: 0, length: 3, userId: 999 }],
    })
    expect(service.sendSourceText).toHaveBeenCalledWith('source-ref', '@小林 请看', {
      recordUid: 'record-ref',
      relationUid: 'relation-ref',
      expectedUserId: 42,
      humanMentions: [{ mentionRef: 'mention-ref', startIndex: 0, length: 3 }],
    })
  })

  it('rejects member action refs in the mention-scoped send contract', async () => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, 'source.send-text', {
      sourceRef: 'source-ref', textContent: '@小林 请看', recordUid: 'record-ref', relationUid: 'relation-ref',
      humanMentions: [{ memberRef: 'member-ref', startIndex: 0, length: 3, userId: 999 }],
    })).rejects.toMatchObject({ code: 'human-mention-invalid' })
    expect(service.sendSourceText).not.toHaveBeenCalled()
  })

  it('rejects ambiguous human mention refs instead of choosing one implicitly', async () => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, 'source.send-text', {
      sourceRef: 'source-ref', textContent: '@小林 请看', recordUid: 'record-ref', relationUid: 'relation-ref',
      humanMentions: [{ mentionRef: 'mention-ref', memberRef: 'member-ref', startIndex: 0, length: 3 }],
    })).rejects.toMatchObject({ code: 'human-mention-invalid' })
    expect(service.sendSourceText).not.toHaveBeenCalled()
  })

  it('keeps @所有人 human mention intent without requiring a member ref', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.send-text', {
      sourceRef: 'source-ref', textContent: '@所有人 请看', recordUid: 'record-ref', relationUid: 'relation-ref',
      humanMentions: [{ all: true, startIndex: 0, length: 4 }],
    })
    expect(service.sendSourceText).toHaveBeenCalledWith('source-ref', '@所有人 请看', {
      recordUid: 'record-ref',
      relationUid: 'relation-ref',
      humanMentions: [{ all: true, startIndex: 0, length: 4 }],
    })
  })

  it('rejects a member-scoped capability on an @所有人 range', async () => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, 'source.send-text', {
      sourceRef: 'source-ref', textContent: '@所有人 请看', recordUid: 'record-ref', relationUid: 'relation-ref',
      humanMentions: [{ all: true, mentionRef: 'mention-ref', startIndex: 0, length: 4 }],
    })).rejects.toMatchObject({ code: 'human-mention-invalid' })
    expect(service.sendSourceText).not.toHaveBeenCalled()
  })

  it('keeps structured Bot mention ranges without exposing browser-owned fields', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.send-text', {
      sourceRef: 'source-ref', textContent: '@总结助手 请看', recordUid: 'record-ref', relationUid: 'relation-ref',
      botMentions: [{ botRef: 'bot-ref', startIndex: 0, length: 5, botId: 'browser-owned' }],
    })
    expect(service.sendSourceText).toHaveBeenCalledWith('source-ref', '@总结助手 请看', {
      recordUid: 'record-ref',
      relationUid: 'relation-ref',
      botMentions: [{ botRef: 'bot-ref', startIndex: 0, length: 5 }],
    })
  })
})

describe('message snapshot Host API dispatch', () => {
  it('forwards only the opaque source/action identity, request lifecycle signal and default attachment option', async () => {
    const service = fakeService()
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'source.message-snapshot.detail', {
      sourceRef: 'source-ref',
      actionRef: 'arkme-message-action-v1.payload.signature',
      recordUid: 'must-not-forward',
      userId: 999,
    }, undefined, undefined, undefined, undefined, signal)

    expect(service.messageSnapshotDetail).toHaveBeenCalledWith(
      'source-ref',
      'arkme-message-action-v1.payload.signature',
      { signal, includeAttachments: false },
    )
  })

  it.each([
    { input: true, expected: true },
    { input: false, expected: false },
    { input: 'true', expected: false },
    { input: 1, expected: false },
  ])('enables attachments only for explicit boolean true (input: $input)', async ({ input, expected }) => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.message-snapshot.detail', {
      sourceRef: 'source-ref',
      actionRef: 'arkme-message-action-v1.payload.signature',
      includeAttachments: input,
      recordUid: 'must-not-forward',
      userId: 999,
    })

    expect(service.messageSnapshotDetail).toHaveBeenCalledWith(
      'source-ref',
      'arkme-message-action-v1.payload.signature',
      { includeAttachments: expected },
    )
  })
})

describe('message read receipt Host API dispatch', () => {
  it('forwards only opaque message identities and the request lifecycle signal', async () => {
    const service = fakeService()
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'source.read-receipts.summary-list', {
      sourceRef: 'source-ref',
      items: [{ itemUid: 'record-1', sequence: 8, readerUserId: 999 }],
      chatSessionUid: 'must-not-forward',
    }, undefined, undefined, undefined, undefined, signal)
    await dispatchArkmeHostOperation(service as never, 'source.read-receipts.detail', {
      sourceRef: 'source-ref', itemUid: 'record-1', sequence: 8, readerUserId: 999,
    }, undefined, undefined, undefined, undefined, signal)

    expect(service.messageReadReceiptSummaries).toHaveBeenCalledWith(
      'source-ref', [{ itemUid: 'record-1', sequence: 8 }], { signal },
    )
    expect(service.messageReadReceiptDetail).toHaveBeenCalledWith(
      'source-ref', 'record-1', 8, { signal },
    )
  })

  it('rejects a non-array summary input before entering the Host owner', async () => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, 'source.read-receipts.summary-list', {
      sourceRef: 'source-ref', items: { itemUid: 'record-1', sequence: 8 },
    })).rejects.toMatchObject({ code: 'message-read-receipt-items-invalid' })
    expect(service.messageReadReceiptSummaries).not.toHaveBeenCalled()
  })
})

describe('message action Host API dispatch', () => {
  it('forwards only the opaque shared-recording detail reference', async () => {
    const service = fakeService()
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'source.shared-recording-detail', {
      detailRef: ' shared-detail-ref ',
      chatSessionUid: 'must-not-forward',
      recordOwnerUserId: 999,
      recordUid: 'must-not-forward',
    }, undefined, undefined, undefined, undefined, signal)
    expect(service.sharedRecordingDetail).toHaveBeenCalledWith(' shared-detail-ref ', { signal })
  })

  it('forwards only opaque message action references and bounded send identifiers', async () => {
    const service = fakeService()
    const requestUid = '019d8590-ebb4-7232-90f2-000000000001'
    await dispatchArkmeHostOperation(service as never, 'source.message-report', {
      messageRef: ' arkme-message-v1.payload.signature ', reportType: 4, reason: ' 补充说明 ', requestUid,
      chatSessionUid: 'must-not-forward', relationUid: 'must-not-forward', reporterUserId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'source.message-copy-link', {
      sourceRef: 'source-ref', actionRefs: ['action-1', '', 'action-2'], relationUid: 'must-not-forward',
    })
    await dispatchArkmeHostOperation(service as never, 'source.message-copy-link.resolve', {
      sid: 'U2HQgn1RhPJZaFmx', sourceRef: 'must-not-forward',
    })
    await dispatchArkmeHostOperation(service as never, 'source.message-copy-link.extend', {
      sid: 'U2HQgn1RhPJZaFmx', itemIndex: 1, textContent: ' 延展 ', recordUid: 'record-1', relationUid: 'must-not-forward',
    })
    await dispatchArkmeHostOperation(service as never, 'source.message-extension.context', {
      sourceRef: 'source-ref', messageActionRef: 'action-1', sid: 'must-not-forward',
    })
    const parentReadController = new AbortController()
    await dispatchArkmeHostOperation(service as never, 'source.message-extension.parent', {
      sourceRef: 'source-ref', messageActionRef: 'action-1', recordUid: 'must-not-forward',
    }, undefined, undefined, undefined, undefined, parentReadController.signal)
    await dispatchArkmeHostOperation(service as never, 'source.message-extension.extend', {
      sourceRef: 'source-ref', messageActionRef: 'action-1', textContent: ' 附件延展 ', recordUid: 'record-2',
      relationUid: 'relation-2', parentRecordUid: 'parent-extension-2',
      fileRefs: ['file-1', '', 'file-2'], sid: 'must-not-forward',
    })
    await dispatchArkmeHostOperation(service as never, 'source.forward-messages', {
      sourceRef: 'source-ref', actionRefs: ['action-1'], recordUid: 'record-1', relationUid: 'rel-1',
      targetSourceRef: 'target-source-ref', commentText: ' 附言 ',
      textContent: 'must-not-forward',
    })

    expect(service.reportMessage).toHaveBeenCalledWith('arkme-message-v1.payload.signature', 4, {
      reason: '补充说明', requestUid,
    })
    expect(service.copySourceMessageLink).toHaveBeenCalledWith('source-ref', ['action-1', 'action-2'], expect.any(Object))
    expect(service.resolveMessageCopyLink).toHaveBeenCalledWith('U2HQgn1RhPJZaFmx', expect.any(Object))
    expect(service.extendMessageCopyLink).toHaveBeenCalledWith('U2HQgn1RhPJZaFmx', 1, ' 延展 ', 'record-1', expect.any(Object))
    expect(service.sourceMessageExtensionContext).toHaveBeenCalledWith('source-ref', 'action-1', expect.any(Object))
    expect(service.sourceMessageExtensionParent).toHaveBeenCalledWith('source-ref', 'action-1', { signal: parentReadController.signal })
    expect(service.extendSourceMessage).toHaveBeenCalledWith(
      'source-ref', 'action-1', ' 附件延展 ', 'record-2', ['file-1', 'file-2'], {
        title: '', textContent: ' 附件延展 ', displayKind: 0, assets: [],
        relationUid: 'relation-2', parentRecordUid: 'parent-extension-2',
      },
    )
    expect(service.forwardSourceMessages).toHaveBeenCalledWith('source-ref', ['action-1'], {
      recordUid: 'record-1',
      relationUid: 'rel-1',
      targetSourceRef: 'target-source-ref',
      commentText: ' 附言 ',
    })
    await expect(dispatchArkmeHostOperation(service as never, 'source.message-report', {
      messageRef: 'arkme-message-v1.payload.signature', reportType: 4, reason: '', requestUid,
    })).rejects.toMatchObject({ code: 'message-report-invalid' })
  })

  it('forwards only opaque group-governance references and explicit options', async () => {
    const service = fakeService()
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'source.message-withdraw', {
      messageWithdrawalRef: ' arkme-message-withdrawal-v1.payload.signature ',
      chatSessionUid: 'must-not-forward', relationUid: 'must-not-forward', actorUserId: 999,
    }, undefined, undefined, undefined, undefined, signal)
    await dispatchArkmeHostOperation(service as never, 'group.member-remove', {
      sourceRef: ' group-ref ', memberRef: ' member-ref ', preventRejoin: true, targetUserId: 999,
    }, undefined, undefined, undefined, undefined, signal)
    await dispatchArkmeHostOperation(service as never, 'group.join-restrictions', {
      sourceRef: ' group-ref ', cursor: ' cursor-ref ', limit: 25, targetUserId: 999,
    }, undefined, undefined, undefined, undefined, signal)
    await dispatchArkmeHostOperation(service as never, 'group.join-restriction.set', {
      sourceRef: ' group-ref ', memberRef: ' member-ref ', restricted: false, targetUserId: 999,
    }, undefined, undefined, undefined, undefined, signal)

    expect(service.withdrawGroupMessage).toHaveBeenCalledWith('arkme-message-withdrawal-v1.payload.signature', { signal })
    expect(service.removeGroupMember).toHaveBeenCalledWith('group-ref', 'member-ref', { preventRejoin: true, signal })
    expect(service.listGroupJoinRestrictions).toHaveBeenCalledWith('group-ref', { cursor: 'cursor-ref', limit: 25, signal })
    expect(service.setGroupJoinRestriction).toHaveBeenCalledWith('group-ref', 'member-ref', false, { signal })
    await expect(dispatchArkmeHostOperation(service as never, 'group.join-restriction.set', {
      sourceRef: 'group-ref', memberRef: 'member-ref',
    })).rejects.toMatchObject({ code: 'join-restriction-invalid' })
    await expect(dispatchArkmeHostOperation(service as never, 'group.member-remove', {
      sourceRef: 'group-ref', memberRef: 'member-ref', preventRejoin: 'true',
    })).rejects.toMatchObject({ code: 'group-member-remove-invalid' })
    await expect(dispatchArkmeHostOperation(service as never, 'group.join-restrictions', {
      sourceRef: 'group-ref', limit: '25',
    })).rejects.toMatchObject({ code: 'join-restrictions-invalid' })
  })
})

describe('related quick note Host API dispatch', () => {
  it('forwards only viewer-safe opaque references and the request signal', async () => {
    const service = fakeService()
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'source.related-quick-notes.from-message', {
      sourceRef: ' source-ref ', messageActionRef: ' action-ref ',
      recordUid: 'must-not-forward', recordOwnerUserId: 999, chatSessionUid: 'must-not-forward',
    }, undefined, undefined, undefined, undefined, signal)
    await dispatchArkmeHostOperation(service as never, 'source.related-quick-notes.from-moment', {
      sourceRef: ' source-ref ', momentRef: ' moment-ref ', recordUid: 'must-not-forward',
    }, undefined, undefined, undefined, undefined, signal)
    await dispatchArkmeHostOperation(service as never, 'source.related-quick-note.detail', {
      sourceRef: ' source-ref ', relatedRef: ' related-ref ', ownerUserId: 999,
    }, undefined, undefined, undefined, undefined, signal)

    expect(service.relatedQuickNotesFromMessage).toHaveBeenCalledWith('source-ref', 'action-ref', signal)
    expect(service.relatedQuickNotesFromMoment).toHaveBeenCalledWith('source-ref', 'moment-ref', signal)
    expect(service.relatedQuickNoteDetail).toHaveBeenCalledWith('source-ref', 'related-ref', signal)
  })

  it('accepts a long opaque message action reference within the signed envelope limit', async () => {
    const service = fakeService()
    const messageActionRef = `arkme-message-action-v1.${'a'.repeat(5_000)}.signature`

    await dispatchArkmeHostOperation(service as never, 'source.related-quick-notes.from-message', {
      sourceRef: 'source-ref', messageActionRef,
    })

    expect(service.relatedQuickNotesFromMessage).toHaveBeenCalledWith(
      'source-ref', messageActionRef, undefined,
    )
  })

  it('accepts a maximum-configured CJK action envelope without widening unrelated Host API requests', async () => {
    const service = fakeService()
    const encoded = Buffer.from(JSON.stringify({ textContent: '快'.repeat(100_000) })).toString('base64url')
    const messageActionRef = `arkme-message-action-v1.${encoded}.signature`
    const server = createServer(createArkmeHostApi(service as never, {
      expectedPort: 0,
      allowNonLoopback: false,
    }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('test server address missing')
    try {
      const response = await fetch(`http://127.0.0.1:${String(address.port)}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'source.related-quick-notes.from-message',
          params: { sourceRef: 'source-ref', messageActionRef },
        }),
      })

      expect(response.status).toBe(200)
      expect(service.relatedQuickNotesFromMessage).toHaveBeenCalledWith(
        'source-ref', messageActionRef, expect.any(AbortSignal),
      )

      const unrelated = await fetch(`http://127.0.0.1:${String(address.port)}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'billing.quota', params: { padding: 'a'.repeat(130 * 1024) } }),
      })
      expect(unrelated.status).toBe(413)
      expect(service.billingQuota).not.toHaveBeenCalled()
    } finally {
      server.close()
      await once(server, 'close')
    }
  })
})

describe('outgoing call Host API dispatch', () => {
  it('routes invitation and receiver operations without accepting a browser-supplied owner', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'calls.invite.create', { mediaType: 'video', userId: 999 })
    expect(service.createShareCallLink).toHaveBeenCalledWith('video')
    await dispatchArkmeHostOperation(service as never, 'calls.receiver.prepare', { userId: 999 })
    expect(service.prepareCallReceiver).toHaveBeenCalledWith()
    await dispatchArkmeHostOperation(service as never, 'calls.receiver.claim', { callRequestId: 'incoming-1', userId: 999 })
    expect(service.claimIncomingCall).toHaveBeenCalledWith('incoming-1')
    await expect(dispatchArkmeHostOperation(service as never, 'calls.invite.create', { mediaType: 'invalid' })).rejects.toThrow()
    await expect(dispatchArkmeHostOperation(service as never, 'calls.receiver.claim', {})).rejects.toThrow()
  })
  it('dispatches contact search/add without forwarding browser-owned account fields', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'contacts.search', { identifier: 'lin-lin', userId: 999 })
    await dispatchArkmeHostOperation(service as never, 'contacts.add', {
      contactRef: 'contact-ref', remark: '同事', requestUid: 'request-uid', targetUserId: 999,
    })
    expect(service.searchContact).toHaveBeenCalledWith('lin-lin')
    expect(service.addContact).toHaveBeenCalledWith('contact-ref', { remark: '同事', requestUid: 'request-uid' })
  })

  it('opens a private chat from contact search without forwarding browser-owned account fields', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'chat.private.open-from-contact', {
      contactRef: 'contact-ref', peerUserId: 999, displayName: '伪造名称', requestUid: 'must-not-forward',
    })
    expect(service.openPrivateChatFromContact).toHaveBeenCalledWith('contact-ref')
    expect(service.addContact).not.toHaveBeenCalled()
  })

  it('dispatches group and Bot quick-add through strict domain adapters', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'group.create', {
      title: '项目群', clientMutationId: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b', userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'bots.create', {
      name: '总结助手', provider: 'openclaw', description: '总结群聊',
      avatar: 'file_asset://avatar-asset-1', token: 'must-not-forward',
    })
    expect(service.createGroup).toHaveBeenCalledWith('项目群', 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b', {})
    expect(service.createBotSummary).toHaveBeenCalledWith({
      name: '总结助手', provider: 'openclaw', description: '总结群聊', avatar: 'file_asset://avatar-asset-1',
    })

    await expect(dispatchArkmeHostOperation(service as never, 'bots.create', {
      name: '错误 Bot', provider: 'arbitrary',
    })).rejects.toMatchObject({ code: 'bot-provider-unsupported' })

    await expect(dispatchArkmeHostOperation(service as never, 'bots.create', {
      name: '错误头像 Bot', provider: 'openclaw', avatar: 'https://untrusted.example/avatar.png',
    })).rejects.toMatchObject({ code: 'bot-avatar-invalid' })
  })

  it('rejects an unknown outgoing media type before calling the service', async () => {
    const service = fakeService()

    await expect(dispatchArkmeHostOperation(service as never, 'calls.outgoing.prepare', {
      sourceRef: 'source-ref', mediaType: 'screen', callRequestId: 'request-1',
    })).rejects.toMatchObject({ code: 'call-media-type-invalid' })
    expect(service.prepareOutgoingCall).not.toHaveBeenCalled()
  })

  it('passes only the strict prepare fields to the service', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'calls.outgoing.prepare', {
      sourceRef: 'source-ref', mediaType: 'video', callRequestId: 'request-1', userId: 999,
    })

    expect(service.prepareOutgoingCall).toHaveBeenCalledWith({
      sourceRef: 'source-ref', mediaType: 'video', callRequestId: 'request-1',
    })
  })

  it('requires non-empty one-time intent credentials', async () => {
    const service = fakeService()

    await expect(dispatchArkmeHostOperation(service as never, 'calls.outgoing.intent.resolve', {
      intentId: '', claimToken: '', status: 'calling',
    })).rejects.toMatchObject({ code: 'call-intent-invalid' })
    expect(service.resolveOutgoingCallIntent).not.toHaveBeenCalled()
  })

  it('accepts calling completion without forwarding caller-supplied failure text', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'calls.outgoing.intent.resolve', {
      intentId: 'intent-1', claimToken: 'claim-1', status: 'calling',
      code: 'call-engine-failed', message: 'secret details', userId: 999,
    })

    expect(service.resolveOutgoingCallIntent).toHaveBeenCalledWith({
      intentId: 'intent-1', claimToken: 'claim-1', outcome: { status: 'calling' },
    })
  })

  it('accepts only known bounded failure details', async () => {
    const service = fakeService()

    await expect(dispatchArkmeHostOperation(service as never, 'calls.outgoing.intent.resolve', {
      intentId: 'intent-1', claimToken: 'claim-1', status: 'failed',
      code: 'arbitrary-secret-code', message: '失败',
    })).rejects.toMatchObject({ code: 'call-failure-invalid' })

    await dispatchArkmeHostOperation(service as never, 'calls.outgoing.intent.resolve', {
      intentId: 'intent-1', claimToken: 'claim-1', status: 'failed',
      code: 'call-permission-denied', message: '麦克风权限被拒绝',
    })
    expect(service.resolveOutgoingCallIntent).toHaveBeenCalledWith({
      intentId: 'intent-1',
      claimToken: 'claim-1',
      outcome: { status: 'failed', code: 'call-permission-denied', message: '麦克风权限被拒绝' },
    })
  })

  it('validates heartbeat and release request IDs', async () => {
    const service = fakeService()

    await expect(dispatchArkmeHostOperation(service as never, 'calls.outgoing.heartbeat', {
      callRequestId: '',
    })).rejects.toMatchObject({ code: 'call-request-invalid' })
    await dispatchArkmeHostOperation(service as never, 'calls.outgoing.release', {
      callRequestId: 'request-1', userId: 999,
    })
    expect(service.releaseOutgoingCall).toHaveBeenCalledWith('request-1')
  })

  it('dispatches call history operations through opaque refs only', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'calls.history.list', {
      limit: 12,
      cursor: ' next ',
      includeRecentContacts: false,
      roomId: 'must-not-forward',
    })
    await dispatchArkmeHostOperation(service as never, 'calls.history.detail', {
      callRef: 'call-ref-1',
      roomId: 'must-not-forward',
      accessToken: 'must-not-forward',
    })
    await dispatchArkmeHostOperation(service as never, 'calls.history.summary.retry', {
      callRef: 'call-ref-1',
      roomId: 'must-not-forward',
    })

    expect(service.listCallHistory).toHaveBeenCalledWith({
      limit: 12,
      cursor: 'next',
      includeRecentContacts: false,
    })
    expect(service.callDetail).toHaveBeenCalledWith('call-ref-1')
    expect(service.retryCallSummary).toHaveBeenCalledWith('call-ref-1')
  })

  it('dispatches strict UI-only interwoven operations', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'source.interwoven-moments', {
      sourceRef: 'source-ref', rawLocator: 'must-not-forward',
    })
    await dispatchArkmeHostOperation(service as never, 'source.interwoven-detail', {
      sourceRef: 'source-ref', momentRef: 'moment-ref', recordUid: 'must-not-forward',
    })

    expect(service.interwovenMoments).toHaveBeenCalledWith('source-ref')
    expect(service.interwovenMomentDetail).toHaveBeenCalledWith('source-ref', 'moment-ref')
    const controller = new AbortController()
    await dispatchArkmeHostOperation(service as never, 'source.interwoven-read-receipts', {
      sourceRef: 'source-ref', momentRefs: ['moment-ref'], recordUid: 'must-not-forward',
    }, undefined, undefined, undefined, undefined, controller.signal)
    expect(service.interwovenReadReceipts).toHaveBeenCalledWith('source-ref', ['moment-ref'], controller.signal)
    await expect(dispatchArkmeHostOperation(service as never, 'source.interwoven-read-receipts', {
      sourceRef: 'source-ref', momentRefs: ['moment-ref', 1],
    })).rejects.toMatchObject({ code: 'interwoven-param-invalid' })
  })

  it('dispatches record calendar operations without forwarding raw scope fields', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'calendar.buckets', {
      startDate: '2026-08-01',
      endDate: '2026-08-31',
      timezone: 'Asia/Shanghai',
      bucket_scope_uid: 'must-not-forward',
    })
    await dispatchArkmeHostOperation(service as never, 'calendar.records', {
      bucketDate: '2026-08-21',
      timezone: 'Asia/Shanghai',
      limit: 10,
      cursor: { sendAtMillis: 1_787_300_000_000, recordUid: 'record-next' },
      chat_core: { owner_user_id: 999 },
    })

    expect(service.calendarBuckets).toHaveBeenCalledWith({
      startDate: '2026-08-01',
      endDate: '2026-08-31',
      timezone: 'Asia/Shanghai',
    })
    expect(service.calendarRecords).toHaveBeenCalledWith({
      bucketDate: '2026-08-21',
      timezone: 'Asia/Shanghai',
      limit: 10,
      cursor: { sendAtMillis: 1_787_300_000_000, recordUid: 'record-next' },
    })
  })

  it('forwards the signed calendar source reference for both month and day reads', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'calendar.buckets', {
      startDate: '2026-09-01', endDate: '2026-09-30', sourceRef: 'signed-topic', bucket_scope_uid: 'not-forwarded',
    })
    await dispatchArkmeHostOperation(service as never, 'calendar.records', {
      bucketDate: '2026-09-16', sourceRef: 'signed-topic', bucket_scope_kind: 1, oldestFirst: true,
    })
    expect(service.calendarBuckets).toHaveBeenCalledWith({ startDate: '2026-09-01', endDate: '2026-09-30', sourceRef: 'signed-topic' })
    expect(service.calendarRecords).toHaveBeenCalledWith({ bucketDate: '2026-09-16', sourceRef: 'signed-topic', limit: 20, oldestFirst: true })
  })

  it.each([{ sendAtMillis: 100 }, { recordUid: 'id' }, { sendAtMillis: 1.5, recordUid: 'id' }, null])('rejects incomplete calendar cursor %j', async cursor => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, 'calendar.records', { bucketDate: '2026-09-16', cursor }))
      .rejects.toMatchObject({ code: 'calendar-cursor-invalid' })
    expect(service.calendarRecords).not.toHaveBeenCalled()
  })

  it('uses an authorized source reference for the chat calendar, ignoring caller-supplied session ids', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'calendar.chat-statistics', {
      sourceRef: 'signed-chat', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28800000,
      chat_session_uid: 'must-not-forward', user_id: 999,
    })
    expect(service.calendarChatStatistics).toHaveBeenCalledWith({ sourceRef: 'signed-chat', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28800000 })
    await dispatchArkmeHostOperation(service as never, 'calendar.chat-statistics', { sourceRef: 'signed-chat', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28800000, background: true })
    expect(service.calendarChatStatistics).toHaveBeenLastCalledWith({ sourceRef: 'signed-chat', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28800000, background: true })
  })

  it('rejects missing or oversized interwoven references', async () => {
    const service = fakeService()

    await expect(dispatchArkmeHostOperation(service as never, 'source.interwoven-detail', {
      sourceRef: 'source-ref', momentRef: '',
    })).rejects.toMatchObject({ code: 'interwoven-param-invalid' })
    await expect(dispatchArkmeHostOperation(service as never, 'source.interwoven-moments', {
      sourceRef: 'x'.repeat(4097),
    })).rejects.toMatchObject({ code: 'interwoven-param-invalid' })
    expect(service.interwovenMomentDetail).not.toHaveBeenCalled()
  })

  it('normalizes rich-send assets and does not forward unknown browser fields', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.send-rich', {
      sourceRef: 'source-1', title: '标题', textContent: '正文', displayKind: 1,
      recordUid: 'record-1', relationUid: 'relation-1', accessToken: 'must-not-forward',
      assets: [{ fileAssetUid: 'asset-12345678', fileName: 'a.png', mimeType: 'image/png', size: 8, fileKind: 1, signedUrl: 'secret' }],
    })
    expect(service.sendSourceRich).toHaveBeenCalledWith('source-1', {
      title: '标题', textContent: '正文', displayKind: 1,
      assets: [{ fileAssetUid: 'asset-12345678', fileName: 'a.png', mimeType: 'image/png', size: 8, fileKind: 1 }],
    }, { recordUid: 'record-1', relationUid: 'relation-1' })
  })

  it('keeps mention-scoped refs on rich sends without forwarding browser-owned identities', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.send-rich', {
      sourceRef: 'source-1', textContent: '@小林 请看', displayKind: 0,
      recordUid: 'record-1', relationUid: 'relation-1',
      humanMentions: [{ mentionRef: 'mention-ref', userId: 999, startIndex: 0, length: 3 }],
    })
    expect(service.sendSourceRich).toHaveBeenCalledWith('source-1', {
      title: '', textContent: '@小林 请看', displayKind: 0,
      assets: [],
      humanMentions: [{ mentionRef: 'mention-ref', startIndex: 0, length: 3 }],
    }, { recordUid: 'record-1', relationUid: 'relation-1' })
  })

  it('normalizes explicit direct and durable background-sound descriptors', async () => {
    const service = fakeService()
    const backgroundAsset = {
      fileAssetUid: 'asset-background-audio', fileName: 'background.m4a',
      mimeType: 'audio/mp4', size: 8, fileKind: 4,
    }
    await dispatchArkmeHostOperation(service as never, 'source.send-rich', {
      sourceRef: 'source-1', textContent: '背景文字', recordUid: 'record-1', relationUid: 'relation-1',
      expectedUserId: 42,
      backgroundSound: { assets: [{ ...backgroundAsset, signedUrl: 'secret' }], amplitudes: [0, 0.5, 1] },
    })
    await dispatchArkmeHostOperation(service as never, 'files.send', {
      sourceRef: 'source-1', textContent: '背景文字', recordUid: '00000000-0000-4000-8000-000000000001',
      relationUid: '00000000-0000-4000-8000-000000000002',
      expectedUserId: 42,
      fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-000000000003'],
      backgroundSound: {
        fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-000000000003'], amplitudes: [0.2, 0.7],
      },
      location: { latitude: 30.52, longitude: 114.31, accuracyMeters: 18, capturedAtMillis: 100 },
    })

    expect(service.sendSourceRich).toHaveBeenCalledWith('source-1', {
      title: '', textContent: '背景文字', displayKind: 0, assets: [],
      backgroundSound: { assets: [backgroundAsset], amplitudes: [0, 0.5, 1] },
    }, { recordUid: 'record-1', relationUid: 'relation-1', expectedUserId: 42 })
    expect(service.fileSend).toHaveBeenCalledWith(expect.objectContaining({
      expectedUserId: 42,
      backgroundSound: {
        fileRefs: ['arkme-file-v1.00000000-0000-4000-8000-000000000003'], amplitudes: [0.2, 0.7],
      },
      location: { latitude: 30.52, longitude: 114.31, accuracyMeters: 18, capturedAtMillis: 100 },
    }))
  })

  it('rejects malformed background-sound Host parameters before calling service owners', async () => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, 'source.send-rich', {
      sourceRef: 'source-1', textContent: '背景文字',
      backgroundSound: {
        assets: [{ fileAssetUid: 'asset-background-audio', fileName: 'background.pdf', mimeType: 'application/pdf', size: 8, fileKind: 4 }],
        amplitudes: [0.5],
      },
    })).rejects.toMatchObject({ code: 'background-sound-file-invalid' })
    await expect(dispatchArkmeHostOperation(service as never, 'files.send', {
      sourceRef: 'source-1', fileRefs: ['one'],
      backgroundSound: { fileRefs: ['two'], amplitudes: [-0.1] },
    })).rejects.toMatchObject({ code: 'background-sound-invalid' })
    expect(service.sendSourceRich).not.toHaveBeenCalled()
    expect(service.fileSend).not.toHaveBeenCalled()
  })

  it('dispatches background-sound preference reads and strictly typed writes', async () => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, 'settings.background-sound.get', {}))
      .resolves.toMatchObject({ enabled: false })
    await expect(dispatchArkmeHostOperation(service as never, 'settings.background-sound.update', { enabled: true, expectedUserId: 42, userId: 99 }))
      .resolves.toMatchObject({ enabled: true })
    expect(service.backgroundSoundPreference).toHaveBeenCalledWith(undefined)
    expect(service.updateBackgroundSoundPreference).toHaveBeenCalledWith(true, undefined, 42)
    await expect(dispatchArkmeHostOperation(service as never, 'settings.background-sound.update', { enabled: 1 }))
      .rejects.toMatchObject({ code: 'background-sound-preference-invalid' })
    await expect(dispatchArkmeHostOperation(service as never, 'settings.background-sound.update', { enabled: false, expectedUserId: 0 }))
      .rejects.toMatchObject({ code: 'background-sound-expected-user-invalid' })
    expect(service.updateBackgroundSoundPreference).toHaveBeenCalledTimes(1)
  })

  it('normalizes long-article detail, update, and draft operations', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.long-article.detail', {
      sourceRef: 'source-1', itemUid: 'record-1', messageActionRef: 'signed-message', accessToken: 'must-not-forward',
    })
    await dispatchArkmeHostOperation(service as never, 'source.long-article.update', {
      sourceRef: 'source-1', itemUid: 'record-1', title: '标题', textContent: '正文',
      version: 2.8, editDurationMillis: 1200.9, ownerUserId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'source.long-article.draft.put', {
      sourceRef: 'source-1', itemUid: 'record-1', title: '草稿', textContent: '正文', durationMillis: 500,
    })

    expect(service.longArticleDetail).toHaveBeenCalledWith('source-1', 'record-1', undefined, 'signed-message')
    expect(service.updateLongArticle).toHaveBeenCalledWith('source-1', 'record-1', {
      title: '标题', textContent: '正文', editDurationMillis: 1200,
    })
    expect(service.putLongArticleDraft).toHaveBeenCalledWith({
      sourceRef: 'source-1', itemUid: 'record-1', title: '草稿', textContent: '正文',
      durationMillis: 500, updatedAtMillis: expect.any(Number),
    })
  })

  it('keeps record re-edit owner context inside the Host for UI operations', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.record-reedit.detail', {
      sourceRef: 'source-1', itemUid: 'record-1', expectedUserId: 999,
    })
    const draft = await dispatchArkmeHostOperation(service as never, 'source.record-reedit.draft.put', {
      sourceRef: 'source-1', itemUid: 'record-1', newText: '草稿正文', expectedVersion: 3, expectedUserId: 999,
    })
    const updated = await dispatchArkmeHostOperation(service as never, 'source.record-reedit.update', {
      sourceRef: 'source-1', itemUid: 'record-1', newText: '最终正文', expectedVersion: 3, ownerUserId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'source.record-reedit.draft.delete', {
      sourceRef: 'source-1', itemUid: 'record-1', draftRevision: 999,
    })

    expect(service.recordReeditEditor).toHaveBeenCalledWith('source-1', 'record-1')
    expect(service.saveRecordReeditDraft).toHaveBeenCalledWith({
      sourceRef: 'source-1', itemUid: 'record-1', newText: '草稿正文', expectedVersion: 3,
    })
    expect(service.prepareRecordReedit).toHaveBeenNthCalledWith(1, {
      sourceRef: 'source-1', itemUid: 'record-1', newText: '最终正文',
    })
    expect(draft).toEqual({ saved: true, draftRevision: 7 })
    expect(service.commitRecordReedit).toHaveBeenCalledWith(expect.objectContaining({ sourceIdentityKey: 'host-only' }))
    expect(updated).toMatchObject({ status: 'committed', version: 4 })
    expect(service.prepareDiscardRecordReeditDraft).toHaveBeenCalledWith('source-1', 'record-1')
    expect(service.discardRecordReeditDraft).toHaveBeenCalledOnce()
  })

  it('separates receipt reads from explicit recovery commands', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.record-reedit.submissions', { sourceRef: 'source-1', reconcile: true })
    expect(service.recordReeditSubmissions).toHaveBeenCalledWith('source-1')
    expect(service.resumeRecordReeditSubmissions).not.toHaveBeenCalled()
    await dispatchArkmeHostOperation(service as never, 'source.record-reedit.resume', { sourceRef: 'source-1', reconcile: true })
    expect(service.resumeRecordReeditSubmissions).toHaveBeenCalledWith('source-1', true)
  })

  it('forwards re-edit mention identities and explicit removal, rejecting ambiguous input', async () => {
    const service = fakeService()
    const mentions = [{ mentionRef: 'signed-ref', displayName: '小明', startIndex: 0, length: 3 }]
    await dispatchArkmeHostOperation(service as never, 'source.record-reedit.draft.put', {
      sourceRef: 's', itemUid: 'r', newText: '@小明', mentions, expectedVersion: 7,
    })
    expect(service.saveRecordReeditDraft).toHaveBeenCalledWith(expect.objectContaining({ mentions }))
    await dispatchArkmeHostOperation(service as never, 'source.record-reedit.submit', {
      sourceRef: 's', itemUid: 'r', newText: '删除', mentions: [], expectedVersion: 7,
    })
    expect(service.submitRecordReedit).toHaveBeenCalledWith(expect.objectContaining({ mentions: [] }))
    await expect(dispatchArkmeHostOperation(service as never, 'source.record-reedit.draft.put', {
      sourceRef: 's', itemUid: 'r', mentions: [{ ...mentions[0], originalIndex: 0 }], expectedVersion: 7,
    })).rejects.toThrow()
    expect(service.saveRecordReeditDraft).toHaveBeenCalledTimes(1)
  })

  it('forwards explicit attachment removal and draft CAS without inventing replacement text', async () => {
    const service = fakeService()
    await dispatchArkmeHostOperation(service as never, 'source.record-reedit.draft.put', {
      sourceRef: 's', itemUid: 'r', attachments: [], expectedVersion: 7, expectedDraftRevision: 4,
    })
    expect(service.saveRecordReeditDraft).toHaveBeenCalledWith({
      sourceRef: 's', itemUid: 'r', attachments: [], expectedDraftRevision: 4, expectedVersion: 7,
    })
  })
  it('keeps local admission distinct from committed Tool results', async () => {
    const service = fakeService()
    const accepted = await dispatchArkmeHostOperation(service as never, 'source.record-reedit.submit', {
      sourceRef: 's', itemUid: 'r', attachments: [], expectedVersion: 7, expectedDraftRevision: 4, expectedUserId: 999,
    })
    expect(accepted).toMatchObject({ state: 'pending' })
    expect(service.submitRecordReedit).toHaveBeenCalledWith({ sourceRef: 's', itemUid: 'r', attachments: [], expectedDraftRevision: 4 })
    expect(service.commitRecordReedit).not.toHaveBeenCalled()
  })
  it('does not discard a newer draft than the one confirmed in the editor', async () => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, 'source.record-reedit.draft.delete', {
      sourceRef: 'source-1', itemUid: 'record-1', expectedDraftRevision: 1,
    })).rejects.toMatchObject({ code: 'record-reedit-draft-changed' })
    expect(service.discardRecordReeditDraft).not.toHaveBeenCalled()
  })

  it('dispatches built-in search lanes without forwarding caller account fields', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'search.records', {
      query: '复盘', limit: 12, cursor: 'next-records', searchScope: 'topic', sourceUid: 'topic-1', userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'search.scene', {
      scene: 'image_video', limit: 8, userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'images.list', {
      limit: 50, cursor: 'next-images', userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'search.recordings', {
      query: '北京', limit: 9, userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'records.tags.query', {
      normalizedTag: '项目', limit: 25, cursorSendAt: 123, cursorRecordUid: 'record-1', userId: 999,
    })

    expect(service.searchRemote).toHaveBeenCalledWith({ query: '复盘', limit: 12, cursor: 'next-records', searchScope: 'topic', sourceUid: 'topic-1' })
    expect(service.searchScene).toHaveBeenCalledWith({ scene: 'image_video', limit: 8 })
    expect(service.searchImages).toHaveBeenCalledWith({ limit: 50, cursor: 'next-images' })
    expect(service.searchRecordings).toHaveBeenCalledWith({ query: '北京', limit: 9 })
    expect(service.searchTagRecords).toHaveBeenCalledWith({
      normalizedTag: '项目', limit: 25, cursorSendAt: 123, cursorRecordUid: 'record-1',
    })
  })

  it.each(['search.records', 'search.scene'] as const)('rejects invalid scopes and preserves invalid references in %s', async operation => {
    const service = fakeService()
    await expect(dispatchArkmeHostOperation(service as never, operation, { query: '词', scene: 'file', searchScope: 'unknown' })).rejects.toMatchObject({ code: 'search-source-invalid' })
    await dispatchArkmeHostOperation(service as never, operation, { query: '词', scene: 'file', sourceRef: '' })
    expect(operation === 'search.records' ? service.searchRemote : service.searchScene).toHaveBeenCalledWith(expect.objectContaining({ sourceRef: '' }))
  })

  it('forwards conversation search references and cancellation through both search lanes', async () => {
    const service = fakeService()
    const controller = new AbortController()
    await dispatchArkmeHostOperation(service as never, 'search.records', { query: '复盘', sourceRef: 'signed-chat', userId: 999 }, undefined, undefined, undefined, undefined, controller.signal)
    await dispatchArkmeHostOperation(service as never, 'search.scene', { scene: 'file', sourceRef: 'signed-chat', cursor: 'next', userId: 999 }, undefined, undefined, undefined, undefined, controller.signal)
    expect(service.searchRemote).toHaveBeenCalledWith({ query: '复盘', limit: 20, sourceRef: 'signed-chat', signal: controller.signal })
    expect(service.searchScene).toHaveBeenCalledWith({ scene: 'file', limit: 20, cursor: 'next', sourceRef: 'signed-chat', signal: controller.signal })
  })

  it('keeps AI video list and signed asset resolution in built-in Host operations', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'ai-video.list', {
      limit: 20, statuses: ['succeeded'], cursor: 'next-videos', userId: 999,
    })
    await dispatchArkmeHostOperation(service as never, 'files.assets', {
      fileAssetUids: ['video-1', 999, 'cover-1'], userId: 999,
    })

    expect(service.aiVideoList).toHaveBeenCalledWith({ limit: 20, statuses: ['succeeded'], cursor: 'next-videos' })
    expect(service.queryFileAssets).toHaveBeenCalledWith(['video-1', 'cover-1'], undefined)
  })

  it('dispatches World voiceprint invites without forwarding browser-owned fields', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'world.voiceprint.invite', {
      recordRef: ' world-ref ',
      peerUserId: 999,
      inviteToken: 'must-not-forward',
    })

    expect(service.inviteWorldVoiceprint).toHaveBeenCalledWith('world-ref')
  })

  it('dispatches only the opaque World reference and refresh flag for voiceprint social context', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'world.voiceprint.social-context', {
      recordRef: ' world-ref ', forceRefresh: true, authorUserId: 999, chatSessionUid: 'must-not-forward',
    })

    expect(service.worldVoiceprintSocialContext).toHaveBeenCalledWith('world-ref', { forceRefresh: true })
  })

  it('dispatches a bounded current-account World page', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'world.mine', {
      limit: 999,
      offset: -4,
      userId: 999,
    })

    expect(service.listMyWorldFeed).toHaveBeenCalledWith({ limit: 20, offset: 0 })
  })

  it('dispatches a bounded target-user World page and rejects invalid identities', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'world.user', {
      userId: 7,
      limit: 999,
      offset: -4,
      stableRecordId: 'must-not-forward',
    })
    expect(service.listUserWorldFeed).toHaveBeenCalledWith(7, { limit: 20, offset: 0 })

    await expect(dispatchArkmeHostOperation(service as never, 'world.user', { userId: 0 }))
      .rejects.toMatchObject({ code: 'world-user-id-invalid' })
  })
})

describe('Arko Host API dispatch', () => {
  it('passes only the authoritative run identity to status polling', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'arko.run.status', {
      sessionId: 1024, runUid: 'run-1', assistantMsgId: 999,
    })

    expect(service.arkoRunStatus).toHaveBeenCalledWith(1024, 'run-1')
  })

  it('passes the complete authoritative run identity to cancellation', async () => {
    const service = fakeService()

    await dispatchArkmeHostOperation(service as never, 'arko.cancel', {
      sessionId: 1024, assistantMsgId: 2048, runUid: 'run-1', userId: 999,
    })

    expect(service.arkoCancel).toHaveBeenCalledWith(1024, 2048, 'run-1')
  })
})

describe('plugin update Host API dispatch', () => {
  it('reads and checks update state without touching the Arkme service', async () => {
    const updates = {
      status: vi.fn(async () => ({ availability: 'current' })),
      check: vi.fn(async () => ({ availability: 'available' })),
      acknowledge: vi.fn(async () => ({ acknowledged: true })),
      install: vi.fn(async () => ({ phase: 'preparing' })),
      installStatus: vi.fn(async () => ({ phase: 'installing' })),
    }
    const service = {} as never

    await expect(dispatchArkmeHostOperation(service, 'plugin.update.status', {}, updates as never))
      .resolves.toEqual({ availability: 'current' })
    await expect(dispatchArkmeHostOperation(service, 'plugin.update.check', {}, updates as never))
      .resolves.toEqual({ availability: 'available' })
    expect(updates.check).toHaveBeenCalledWith({ manual: true })
    await expect(dispatchArkmeHostOperation(service, 'plugin.update.acknowledge', {
      snoozeHours: 12,
      latestVersion: 'attacker-controlled',
    }, updates as never)).resolves.toEqual({ acknowledged: true })
    expect(updates.acknowledge).toHaveBeenCalledWith(12)
    await expect(dispatchArkmeHostOperation(service, 'plugin.update.install', {}, updates as never))
      .resolves.toEqual({ phase: 'preparing' })
    await expect(dispatchArkmeHostOperation(service, 'plugin.update.install-status', {}, updates as never))
      .resolves.toEqual({ phase: 'installing' })
  })

  it('rejects invalid snooze values and missing update runtime', async () => {
    const updates = {
      status: vi.fn(), check: vi.fn(), acknowledge: vi.fn(), install: vi.fn(), installStatus: vi.fn(),
    }
    await expect(dispatchArkmeHostOperation({} as never, 'plugin.update.acknowledge', {
      snoozeHours: 25,
    }, updates as never)).rejects.toMatchObject({ code: 'plugin-update-snooze-invalid' })
    expect(updates.acknowledge).not.toHaveBeenCalled()

    await expect(dispatchArkmeHostOperation({} as never, 'plugin.update.status', {}))
      .rejects.toMatchObject({ code: 'plugin-update-unavailable' })
  })
})

it('resolves the self target from the session without accepting a caller account', async () => {
  const service = { selfTarget: vi.fn() }
  const signal = new AbortController().signal
  await dispatchArkmeHostOperation(service as never, 'sources.self-target', { userId: 999 }, undefined, undefined, undefined, undefined, signal)
  expect(service.selfTarget).toHaveBeenCalledWith(signal)
})

it('routes long article images and durable draft metadata without trusting prepared assets', async () => {
  const service = { publishLongArticle: vi.fn(), updateLongArticle: vi.fn(), putLongArticleDraft: vi.fn() }
  const input = { sourceRef:'source', title:'title', textContent:'![x](arkme-local:arkme-file-v1.a)',textFormat:'markdown',images:[{fileRef:'arkme-file-v1.a'}],recordUid:'record-uid',relationUid:'relation-uid',assets:[{fileAssetUid:'untrusted'}] }
  await dispatchArkmeHostOperation(service as never, 'source.long-article.publish', input)
  expect(service.publishLongArticle).toHaveBeenCalledWith('source', {title:'title',textContent:input.textContent,textFormat:'markdown',images:input.images,recordUid:'record-uid',relationUid:'relation-uid',recordDurationMillis:0}, undefined)
  await dispatchArkmeHostOperation(service as never, 'source.long-article.draft.put', {...input,document:{type:'doc'}})
  expect(service.putLongArticleDraft).toHaveBeenCalledWith(expect.objectContaining({textFormat:'markdown',images:input.images,recordUid:'record-uid',relationUid:'relation-uid',document:{type:'doc'}}))
})
 it('dispatches revision reads with only signed source/action, cursor and cancellation', async () => {
  const service = fakeService()
  const signal = new AbortController().signal
  await dispatchArkmeHostOperation(service as never, 'source.record-edit-history', {
    sourceRef: 'source', messageActionRef: 'action', cursorVersion: 100, recordUid: 'forged', userId: 999,
  }, undefined, undefined, undefined, undefined, signal)
  expect(service.recordEditHistoryPage).toHaveBeenCalledWith('source', 'action', 100, signal)
 })

describe('call sharing host cancellation', () => {
  it('passes request cancellation to both sharing operations', async () => {
    const service = { callShareLink: vi.fn(), callShareViewers: vi.fn() }
    const signal = new AbortController().signal
    await dispatchArkmeHostOperation(service as never, 'calls.share.ensure', { callRef: 'ref' }, undefined, undefined, undefined, undefined, signal)
    await dispatchArkmeHostOperation(service as never, 'calls.share.viewers', { callRef: 'ref', cursor: '10:2' }, undefined, undefined, undefined, undefined, signal)
    expect(service.callShareLink).toHaveBeenCalledWith('ref', signal)
    expect(service.callShareViewers).toHaveBeenCalledWith('ref', '10:2', signal)
  })
})


it('routes common-group list and sync to one owner, without caller-owned viewer identity', async () => {
  const service = {listCommonGroups:vi.fn(),syncCommonGroups:vi.fn()}
  const signal = new AbortController().signal
  await dispatchArkmeHostOperation(service as never,'group.common.list',{sourceRef:'p',cursor:'c',userId:999},undefined,undefined,undefined,undefined,signal)
  await dispatchArkmeHostOperation(service as never,'group.common.sync',{sourceRef:'p',userId:999},undefined,undefined,undefined,undefined,signal)
  expect(service.listCommonGroups).toHaveBeenCalledExactlyOnceWith('p',{cursor:'c',signal})
  expect(service.syncCommonGroups).toHaveBeenCalledExactlyOnceWith('p',signal)
})

it('cancels the live membership check when a common-group panel closes', async () => {
  const controller = new AbortController()
  const service = { groupSettings: vi.fn(async (_ref: string, signal?: AbortSignal) => {
    expect(signal).toBe(controller.signal)
    controller.abort()
    signal!.throwIfAborted()
  }) }
  await expect(dispatchArkmeHostOperation(service as never, 'group.settings', { sourceRef: 'group' },
    undefined, undefined, undefined, undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
})

it('forwards cache-only image probes without changing ordinary reads or trusting a supplied user ID', async () => {
 const image={mediaType:'image/png',data:Uint8Array.from([1,2,3]),bytes:3}
 const service={readImage:vi.fn(async()=>image)}
 await dispatchArkmeHostOperation(service as never,'image.read',{imageRef:'file_asset://cached-avatar',cacheOnly:true,userId:999})
 expect(service.readImage).toHaveBeenLastCalledWith('file_asset://cached-avatar',{cacheOnly:true})
 await dispatchArkmeHostOperation(service as never,'image.read',{imageRef:'file_asset://cached-avatar'})
 expect(service.readImage).toHaveBeenLastCalledWith('file_asset://cached-avatar', {})
})


describe('correction selection request budget', () => {
  it('accepts 100 signed references while keeping the ordinary request limit', async () => {
    const apply = vi.fn(async () => ({ state: 'applied', affectedCount: 100 }))
    const service = { ...fakeService(), applyRecordingSpeakerCorrection: apply }
    const options = { expectedPort: 0, allowNonLoopback: false }
    const server = createServer(createArkmeHostApi(service as never, options))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    options.expectedPort = address.port
    const call = (operation: string, params: unknown) => fetch(`http://127.0.0.1:${address.port}/arkme-self/api`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${address.port}` }, body: JSON.stringify({ operation, params }),
    })
    const refs = Array.from({ length: 100 }, (_, i) => `signed-${i}-${'x'.repeat(2000)}`)
    try {
      const response = await call('recordings.speaker.correction.apply', { itemRef: refs[0], itemRefs: refs, detach: false, soundSource: 'playback', expectedVersion: 'v1', idempotencyKey: 'correction-budget-0001' })
      expect(response.status).toBe(200)
      expect(apply).toHaveBeenCalledOnce()
      expect((await call('billing.quota', { padding: 'x'.repeat(130 * 1024) })).status).toBe(413)
      expect((await call('recordings.speaker.correction.apply', { padding: 'x'.repeat(1024 * 1024) })).status).toBe(413)
    } finally { server.close(); await once(server, 'close') }
  })
})

it.each([
  ['query', 'background', 'background-read'],
  ['query', 'interactive', 'interactive-read'],
  ['query', 'invalid', undefined],
  ['set', 'background', undefined],
] as const)('applies the %s %s read hint only to supported reads', async (action, priority, lane) => {
  const service = {
    reactions: vi.fn(async () => ({ items: [] })),
    runWithReadPriority: vi.fn(async (_lane: string, operation: () => Promise<unknown>) => operation()),
  }
  const server = createServer(createArkmeHostApi(service as never, { expectedPort: 0, allowNonLoopback: false }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('test server address missing')
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/arkme-self/api`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Arkme-Read-Priority': priority },
      body: JSON.stringify({ operation: 'reactions', params: { action, accountKey: 'test:42', targets: [] } }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true })
    expect(service.reactions).toHaveBeenCalledOnce()
    if (lane) expect(service.runWithReadPriority).toHaveBeenCalledWith(lane, expect.any(Function))
    else expect(service.runWithReadPriority).not.toHaveBeenCalled()
  } finally { server.closeAllConnections(); server.close(); await once(server, 'close') }
})

describe('high-risk operation origin enforcement', () => {
  it.each([
    'bots.manage.reveal-token',
    'bots.manage.delete',
    'bots.manage.update',
    'bots.manage.webhook.rotate',
    'auth.logout',
    'auth.cancellation.submit',
    'auth.qr.begin',
    'auth.sms.send',
    'plugin.update.install',
    'device.lock.setup',
    'device.lock.change-passcode',
    'device.lock.disable',
    'miniapps.desktop.bridge',
  ])('rejects %s without Origin or from a cross-site Origin with 403', async operation => {
    const service = fakeService()
    const server = createServer(createArkmeHostApi(service as never, { expectedPort: 3080, allowNonLoopback: false }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server address missing')
    const endpoint = `http://127.0.0.1:${address.port}/arkme-self/api`
    try {
      const missingOrigin = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, params: {} }),
      })
      expect(missingOrigin.status).toBe(403)
      await expect(missingOrigin.json()).resolves.toMatchObject({ ok: false, error: { code: 'origin-required' } })

      const crossSite = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: JSON.stringify({ operation, params: {} }),
      })
      expect(crossSite.status).toBe(403)
      await expect(crossSite.json()).resolves.toMatchObject({ ok: false, error: { code: 'origin-rejected' } })
    } finally {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    }
  })

  it('keeps public Node ArkmeSdk operations callable without Origin while still rejecting cross-site Origin', async () => {
    const service = {
      providerCapabilities: vi.fn(() => ({ contractVersion: 1, features: { passwordLogin: true } })),
      authStatus: vi.fn(async () => ({ status: 'logged-out' })),
      loginByPassword: vi.fn(async () => ({ status: 'logged-in' })),
      checkPhoneUnbindEligibility: vi.fn(async () => ({ allowed: true })),
      unbindPhone: vi.fn(async () => ({ status: 'logged-in' })),
      listBots: vi.fn(async () => ({ bots: [] })),
      createGroup: vi.fn(async () => ({ sourceRef: 'g1', kind: 'group_chat', title: 'sdk-group' })),
      createBotSummary: vi.fn(async () => ({ botRef: 'b1', name: 'sdk-bot', provider: 'webhook' })),
      addGroupBot: vi.fn(async () => ({ groupSourceRef: 'g1', botRef: 'b1', installed: true })),
      removeGroupBot: vi.fn(async () => ({ groupSourceRef: 'g1', botRef: 'b1', installed: false })),
      deviceLockStatus: vi.fn(async () => ({ status: 'unlocked', locked: false })),
      lockDevice: vi.fn(async () => ({ status: 'locked', locked: true })),
      requestDeviceUnlock: vi.fn(async () => ({ status: 'unlocked', locked: false })),
      saveModelHubPreferences: vi.fn(async () => ({ ok: true })),
    }
    const server = createServer(createArkmeHostApi(service as never, { expectedPort: 3080, allowNonLoopback: false }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server address missing')
    const endpoint = `http://127.0.0.1:${address.port}/arkme-self/api`
    const sdk = createArkmeSdk({
      route: '/arkme-self/api',
      fetchImpl: (input, init) => fetch(`http://127.0.0.1:${address.port}${String(input)}`, init),
    })
    try {
      const authRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'auth.status', params: {} }),
      })
      expect(authRes.status).toBe(200)
      await expect(sdk.loginByPassword('13800138000', 'pw')).resolves.toMatchObject({ status: 'logged-in' })
      await expect(sdk.checkPhoneUnbindEligibility(1)).resolves.toMatchObject({ allowed: true })
      await expect(sdk.unbindPhone('123456')).resolves.toMatchObject({ status: 'logged-in' })
      await expect(sdk.listBots()).resolves.toMatchObject({ bots: [] })
      await expect(sdk.createGroup('sdk-group')).resolves.toMatchObject({ sourceRef: 'g1' })
      await expect(sdk.createBot({ name: 'sdk-bot', provider: 'webhook' })).resolves.toMatchObject({ botRef: 'b1' })
      await expect(sdk.addGroupBot('g1', 'b1')).resolves.toMatchObject({ installed: true })
      await expect(sdk.removeGroupBot('g1', 'b1')).resolves.toMatchObject({ installed: false })
      await expect(sdk.deviceLockStatus()).resolves.toMatchObject({ status: 'unlocked' })
      await expect(sdk.lockDevice()).resolves.toMatchObject({ status: 'locked' })
      await expect(sdk.requestDeviceUnlock()).resolves.toMatchObject({ status: 'unlocked' })
      const prefsRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'models.hub.preferences.save', params: { input: {} } }),
      })
      expect(prefsRes.status).toBe(200)

      // Browser cross-site requests to public SDK ops are still unconditionally blocked.
      for (const operation of [
        'auth.password.login', 'auth.phone.unbind', 'auth.phone.send',
        'group.create', 'bots.create', 'group.bot.add', 'group.bot.remove',
        'device.lock.status', 'device.lock.lock', 'device.lock.unlock',
        'models.hub.preferences.save',
      ]) {
        const crossSite = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
          body: JSON.stringify({ operation, params: {} }),
        })
        expect(crossSite.status, operation).toBe(403)
        await expect(crossSite.json()).resolves.toMatchObject({ ok: false, error: { code: 'origin-rejected' } })
      }
    } finally {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    }
  })
})
