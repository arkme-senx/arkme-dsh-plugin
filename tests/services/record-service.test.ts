import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ArkmeSessionStore } from '../../src/keychain-store.js'
import { ArkmeLocalDatabase } from '../../src/local-database.js'
import { ArkmeStateStore } from '../../src/state-store.js'
import type { ArkmePendingWrite } from '../../src/types.js'
import { MediaService } from '../../src/services/media-service.js'
import { ProfileService } from '../../src/services/profile-service.js'
import { arkmeRecordCaptureContextPayload, RecordService } from '../../src/services/record-service.js'
import { sendSelectedTextForward } from '../../src/services/selected-text-forward.js'
import { sendSelectedTextSelfNote } from '../../src/services/selected-text-self-note.js'
import { ArkmePluginError, ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'

const config: ArkmeServiceConfig = {
  environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
  maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
}

describe('RecordService', () => {
  it('reads a complete personal Team record without a Home or conversation dependency', async () => {
    const session = { userId: 42, refreshToken: 'test-session' }
    const core = { record_uid: 'team-record', owner_user_id: 42, origin_kind: 5, status: 1,
      content_access_state: 1, text_content: '正文'.repeat(2000), content_payload: { media_refs: [{ file_asset_uid: 'image' }] } }
    const post = vi.fn(async () => ({ record_core: core }))
    const runtime = { requireSession: async () => session, accountScopedSession: async () => session, authenticatedPost: post } as unknown as ServiceRuntime
    const displays = [{ file_asset_uid: 'image' }]
    const media = { hydrateRecordMediaPage: vi.fn(async () => ({ displayItemsByRecordUid: new Map([['team-record', displays]]), unavailableRecordUids: new Set() })),
      richContentBlocks: vi.fn(() => []), recordMediaUnavailable: () => false } as unknown as MediaService
    const service = new RecordService(runtime, media, {} as never)
    const item = await service.personalRecordDetail('team-record')
    expect(item.textContent).toBe(core.text_content)
    expect(item.isMe).toBe(true)
    expect(media.richContentBlocks).toHaveBeenCalledWith({ record_core: core }, 42, displays)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/api/v1/records/detail', { record_uid: 'team-record' }, session, undefined,
      { lane: 'interactive-read', bypassCache: true })
  })
  it.each([
    { owner_user_id: 43 }, { record_uid: 'another' }, { status: 2 },
    { content_access_state: 2 }, { content_access_state: 0 },
  ])('does not render inaccessible personal content: %j', async change => {
    const session = { userId: 42, refreshToken: 'test-session' }
    const runtime = { requireSession: async () => session,
      authenticatedPost: async () => ({ record_core: { record_uid: 'team-record', owner_user_id: 42,
        status: 1, content_access_state: 1, ...change } }) } as unknown as ServiceRuntime
    const hydrateRecordMediaPage = vi.fn()
    const service = new RecordService(runtime, { hydrateRecordMediaPage } as unknown as MediaService, {} as never)
    await expect(service.personalRecordDetail('team-record')).rejects.toMatchObject({ code: 'record-detail-unavailable' })
    expect(hydrateRecordMediaPage).not.toHaveBeenCalled()
  })
  it('discards a personal detail response when the authenticated account changes', async () => {
    const runtime = { requireSession: async () => ({ userId: 42, refreshToken: 'a' }),
      accountScopedSession: async () => ({ userId: 43, refreshToken: 'b' }),
      authenticatedPost: async () => ({ record_core: { record_uid: 'r', owner_user_id: 42, status: 1, content_access_state: 1 } }) } as unknown as ServiceRuntime
    const media = { hydrateRecordMediaPage: async () => ({ displayItemsByRecordUid: new Map(), unavailableRecordUids: new Set() }) } as unknown as MediaService
    await expect(new RecordService(runtime, media, {} as never).personalRecordDetail('r')).rejects.toMatchObject({ code: 'record-account-changed' })
  })
  it.each(['file_asset://avatar-at-creation', '42_old_avatar.jpg', 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/42_old_avatar.jpg'])('preserves the historical avatar %s through both self projections', avatar => {
    const media = new MediaService({ config } as ServiceRuntime, {} as never, {} as never, { recordUid() { return 'r' } })
    const service = new RecordService({} as ServiceRuntime, media, {} as never)
    const raw = { record_uid: 'r', record_core: { record_uid: 'r', avatar, nickname: '当时的名字' } }
    for (const item of [service.recordTimelineItemFromRaw(raw, 42), service.recordTimelineItem(service.recordItem(raw, 42)!)]) {
      expect(item).toMatchObject({ avatarSnapshot: true, avatarRef: avatar, senderName: '当时的名字' })
    }
  })
  it.each([{}, { avatar: 'arkme-profile-image-v1.current-profile' }])('marks missing or mutable historical avatars without substituting the current profile: %j', snapshot => {
    const media = new MediaService({ config } as ServiceRuntime, {} as never, {} as never, { recordUid() { return 'r' } })
    const service = new RecordService({} as ServiceRuntime, media, {} as never)
    const raw = { record_uid: 'r', record_core: { record_uid: 'r', ...snapshot } }
    for (const item of [service.recordTimelineItemFromRaw(raw, 42), service.recordTimelineItem(service.recordItem(raw, 42)!)]) {
      expect(item.avatarSnapshot).toBe(true)
      expect(item.avatarRef).toBeUndefined()
    }
  })
  it.each([true, false])('preserves manual edit fact %s through both self record projections', fact => {
    const media = new MediaService({ config } as ServiceRuntime, {} as never, {} as never, { recordUid() { return 'r' } })
    const service = new RecordService({} as ServiceRuntime, media, {} as never)
    const raw = { record_uid: 'r', record_core: { record_uid: 'r', has_manual_edit: fact, edit_status: 4 } }
    expect(service.recordTimelineItemFromRaw(raw, 42).hasManualEdit).toBe(fact)
    expect(service.recordTimelineItem(service.recordItem(raw, 42)!).hasManualEdit).toBe(fact)
  })

  it.each(['timeline', 'record-list'] as const)('carries partial media evidence through the %s projection', path => {
    const media = new MediaService({ config } as ServiceRuntime, {} as never, {} as never, { recordUid() { return 'r' } })
    const service = new RecordService({} as ServiceRuntime, media, {} as never)
    const raw = { record_uid: 'r', record_core: { record_uid: 'r', version: 8, status: 1,
      content_payload: { media_refs: [{ file_asset_uid: 'a' }, { file_asset_uid: 'b' }] } } }
    const displays = ['a', 'b'].map(file_asset_uid => ({ file_asset_uid, file_kind: 1,
      file_name: `${file_asset_uid}.png`, preview_url: `https://example.test/${file_asset_uid}` }))
    const project = (displayItems: unknown[]) => path === 'timeline'
      ? service.recordTimelineItemFromRaw(raw, 42, { displayItems })
      : service.recordTimelineItem(service.recordItem(raw, 42, { displayItems })!)
    expect(project(displays.slice(0, 1))).toMatchObject({ version: 8, mediaUnavailable: true, contentBlocks: [{ fileAssetUid: 'a' }] })
    expect(project(displays).contentBlocks).toHaveLength(2)
    expect(project(displays).mediaUnavailable).not.toBe(true)
  })

  it('preserves the Flutter battery contract including an explicit zero percent', () => {
    expect(arkmeRecordCaptureContextPayload({ electric: 0, charge: 2 })).toEqual({ electric: 0, charge: 2 })
    expect(arkmeRecordCaptureContextPayload({ electric: 100, charge: 1 })).toEqual({ electric: 100, charge: 1 })
  })

  it('migrates an edited long-article draft to the stable record re-edit owner', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-long-article-reedit-'))
    const stateStore = new ArkmeStateStore(root)
    await stateStore.putLongArticleDraft(42, {
      sourceRef: 'source-ref-old',
      itemUid: 'record-1',
      title: '草稿标题',
      textContent: '草稿正文',
      durationMillis: 1200,
      updatedAtMillis: 100,
    })
    const source = {
      async topicHierarchyKey() { return 'opaque-topic' },
      async openSourceRef(sourceRef: string) {
        return {
          version: 1 as const,
          userId: 42,
          kind: 'topic' as const,
          ownerRef: 'topic-1',
          displayName: sourceRef === 'source-ref-old' ? '旧主题名' : '新主题名',
        }
      },
    }
    const runtime = {
      config: { richMediaSendEnabled: true },
      stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost(path: string) {
        if (path.endsWith('/metadata')) return { topic_core: { topic_uid: 'topic-1', kind: 1, privacy_state: 1, show_in_home: true } }
        return {
          record_core: {
            record_uid: 'record-1', template_kind: 1, display_kind: 1,
            owner_user_id: 42, creator_user_id: 42,
            title: '服务端标题', text_content: '服务端正文', version: 3, status: 1,
          },
          topic_core: { topic_uid: 'topic-1' },
        }
      },
    }
    const service = new RecordService(runtime as never, { richContentBlocks: () => [], recordMediaUnavailable: () => false } as unknown as MediaService, source)

    await expect(service.getLongArticleDraft('source-ref-old', 'record-1')).resolves.toMatchObject({
      title: '草稿标题', textContent: '草稿正文', durationMillis: 1200,
    })
    await expect(stateStore.getLongArticleDraft(42, 'source-ref-old', 'record-1')).resolves.toBeUndefined()
    await expect(service.getLongArticleDraft('source-ref-new', 'record-1')).resolves.toMatchObject({
      sourceRef: 'source-ref-new', title: '草稿标题', textContent: '草稿正文', durationMillis: 1200,
    })
  })

  it.each([undefined, 0, 3])('preserves owner-controlled fields when editing with group epoch %s', async editEpoch => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-'))
    const stateStore = new ArkmeStateStore(root)
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    const originalCore = {
      record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42,
      origin_kind: 4, origin_container_ref: 'group-1',
      template_kind: 4, display_kind: 2, title: '原标题', text_content: '原正文',
      content_payload: {
        payload_kind: 2, schema_version: 1, text_state: 1,
        media_refs: [{
          file_asset_uid: 'asset-1', render_role: 1, sort_order: 0,
          duration_sec: 7, file_name: '示例.mp4',
          file_uid: 'read-side-only', size: 123, mime_type: 'video/mp4',
          duration_millis: 7_000, legacy_remote_available: true,
        }],
      },
      record_duration_millis: 3_200, edit_duration_millis: 800, send_at: 123_000,
      status: 1, version: 7, content_access_state: 1,
      ...(editEpoch === undefined ? {} : { edit_protocol_version: 2, edit_epoch: editEpoch }),
    }
    const runtime = {
      config: { maxTextLength: 20_000, richMediaSendEnabled: true },
      stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost(path: string, body: Record<string, unknown>) {
        calls.push({ path, body: structuredClone(body) })
        if (path === '/api/v1/records/detail') return { record_core: structuredClone(originalCore) }
        if (path === '/api/v1/records/update') {
          return {
            record_core: { ...structuredClone(originalCore), title: '新标题', text_content: '新正文', version: 8 },
            revision_uid: body.revision_uid,
          }
        }
        throw new Error(`unexpected path: ${path}`)
      },
    }
    const service = new RecordService(runtime as never, {
      async hydrateRecordMediaPage() { return { displayItemsByRecordUid: new Map(), unavailableRecordUids: new Set() } },
      richContentBlocks() { return [] },
    } as unknown as MediaService, {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'group_chat' as const, ownerRef: 'group-1', displayName: '研发群' }
      },
    })

    const prepared = await service.prepareRecordReedit({
      sourceRef: 'source-ref-1', itemUid: 'record-1', newTitle: '新标题', newText: '新正文',
    })
    expect(calls.map(call => call.path)).toEqual(['/api/v1/records/detail'])
    await expect(stateStore.getRecordReeditDraft(42, prepared.sourceIdentityKey, 'record-1')).resolves.toMatchObject({
      draftRevision: 1, title: '新标题', textContent: '新正文', baseVersion: 7,
    })

    await expect(service.commitRecordReedit(prepared)).resolves.toMatchObject({
      status: 'committed', itemUid: 'record-1', version: 8, revisionUid: expect.any(String),
    })
    expect(calls.map(call => call.path)).toEqual([
      '/api/v1/records/detail', '/api/v1/records/detail', '/api/v1/records/update',
    ])
    expect(calls[2]?.body).toEqual({
      record_uid: 'record-1', template_kind: 4, display_kind: 2,
      title: '新标题', text_content: '新正文',
      content_payload: {
        payload_kind: 2, schema_version: 1, text_state: 1,
        media_refs: [{
          file_asset_uid: 'asset-1', render_role: 1, sort_order: 0,
          duration_sec: 7, file_name: '示例.mp4',
        }],
      },
      edit_duration_known: false, revision_uid: expect.any(String), edit_at: expect.any(Number),
    })
    await expect(stateStore.getRecordReeditDraft(42, prepared.sourceIdentityKey, 'record-1')).resolves.toBeUndefined()
  })

  it.each([undefined, 'plain', 'markdown'] as const)('preserves %s format semantics through re-edit drafts and commits', async textFormat => {
    const stateStore = new ArkmeStateStore(await mkdtemp(join(tmpdir(), 'dsh-arkme-reedit-format-')))
    const originalCore = {
      record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42,
      origin_kind: 1, origin_container_ref: '', template_kind: 1, display_kind: 0,
      title: '', text_content: '原正文', status: 1, version: 1, content_access_state: 1,
      content_payload: {
        payload_kind: 1, schema_version: 1, text_state: 1,
        ...(textFormat === undefined ? {} : { text_format: textFormat }),
      },
    }
    let updateBody: Record<string, unknown> | undefined
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost(path: string, body: Record<string, unknown>) {
        if (path === '/api/v1/records/detail') return { record_core: structuredClone(originalCore) }
        if (path === '/api/v1/records/update') {
          updateBody = structuredClone(body)
          return { record_core: { ...originalCore, ...body, version: 2 }, revision_uid: body.revision_uid }
        }
        throw new Error(`unexpected path: ${path}`)
      },
    }
    const service = new RecordService(runtime as never, {} as MediaService, {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'send_to_self' as const, ownerRef: 'self', displayName: '我' }
      },
    })
    const target = { sourceRef: 'source-ref', itemUid: 'record-1' }
    const newText = '    **代码块**\n'
    const expectedText = textFormat === 'markdown' ? newText : newText.trim()
    await service.prepareRecordReedit({ ...target, newText })
    await expect(service.recordReeditEditor(target.sourceRef, target.itemUid)).resolves.toMatchObject({
      textFormat: textFormat ?? 'plain', draft: { textContent: expectedText },
    })
    const restored = await service.prepareRecordReedit(target)
    await service.commitRecordReedit(restored)
    expect(updateBody).toMatchObject({ text_content: expectedText })
    expect(updateBody?.content_payload).toEqual(originalCore.content_payload)
    await expect(service.prepareRecordReedit({ ...target, newText: '    \n' })).rejects.toMatchObject({
      code: 'record-reedit-content-invalid',
    })
  })

  it('does not confuse a plain content payload with attachments', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-plain-payload-'))
    const stateStore = new ArkmeStateStore(root)
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost() {
        return { record_core: {
          record_uid: 'record-plain', owner_user_id: 42, creator_user_id: 42,
          origin_kind: 1, origin_container_ref: '', template_kind: 1,
          title: '', text_content: '普通正文', status: 1, version: 1, content_access_state: 1,
          content_payload: { payload_kind: 1, schema_version: 1, text_state: 1 },
        } }
      },
    }
    const service = new RecordService(runtime as never, {} as never, {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'default_category' as const, ownerRef: 'uncategorized', displayName: '未分类' }
      },
    })

    await expect(service.recordReeditEditor('source-ref', 'record-plain')).resolves.toMatchObject({
      preservesAttachments: false,
    })
  })

  it('rejects migration-only legacy file projections instead of reinterpreting them as file assets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-legacy-file-'))
    const stateStore = new ArkmeStateStore(root)
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost() {
        return { record_core: {
          record_uid: 'record-legacy', owner_user_id: 42, creator_user_id: 42,
          origin_kind: 1, origin_container_ref: '', template_kind: 2,
          title: '', text_content: '历史图片', status: 1, version: 1, content_access_state: 1,
          content_payload: {
            payload_kind: 2, schema_version: 1, text_state: 1,
            media_refs: [{
              file_asset_uid: 'legacy-file-1', file_uid: 'legacy-file-1', legacy_file_ref: true,
              legacy_file_kind: 'image', render_role: 1, sort_order: 0,
            }],
          },
        } }
      },
    }
    const service = new RecordService(runtime as never, {} as never, {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'default_category' as const, ownerRef: 'uncategorized', displayName: '未分类' }
      },
    })

    await expect(service.prepareRecordReedit({
      sourceRef: 'source-ref', itemUid: 'record-legacy', newText: '更新正文',
    })).rejects.toMatchObject({ code: 'record-reedit-legacy-files-unsupported' })
  })

  it('rejects plain-text edits that would detach existing mention evidence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-mention-'))
    const stateStore = new ArkmeStateStore(root)
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost() {
        return { record_core: {
          record_uid: 'record-mention', owner_user_id: 42, creator_user_id: 42,
          origin_kind: 1, origin_container_ref: '', template_kind: 1,
          title: '', text_content: '@小明 原正文', status: 1, version: 1, content_access_state: 1,
          content_payload: {
            payload_kind: 1, schema_version: 1, text_state: 1,
            mention_metadata: {
              schema_version: 1, source_checksum: 'checksum-1',
              human_mentions: [{ user_id: 1001, display_name_snapshot: '小明', start_index: 0, length: 3 }],
            },
          },
        } }
      },
    }
    const service = new RecordService(runtime as never, {} as never, {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'default_category' as const, ownerRef: 'uncategorized', displayName: '未分类' }
      },
    })

    await expect(service.prepareRecordReedit({
      sourceRef: 'source-ref', itemUid: 'record-mention', newText: '@小明 修改后正文',
    })).rejects.toMatchObject({ code: 'record-reedit-rich-text-unsupported' })
    await expect(service.prepareRecordReedit({
      sourceRef: 'source-ref', itemUid: 'record-mention', newTitle: '只改标题', newText: '@小明 原正文',
    })).resolves.toMatchObject({ newTitle: '只改标题', newTextPreview: '@小明 原正文' })
    await expect(service.prepareRecordReedit({
      sourceRef: 'source-ref', itemUid: 'record-mention', newText: '😀 @小明 修改后正文',
      expectedVersion: 1,
      mentions: [{ originalIndex: 0, displayName: '小明', startIndex: 3, length: 3 }],
    })).resolves.toMatchObject({ newTextPreview: '😀 @小明 修改后正文' })

  })

  it('submits by completion time when the owner version changes before commit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-conflict-'))
    const stateStore = new ArkmeStateStore(root)
    let detailReads = 0
    let updateCalls = 0
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost(path: string, body: Record<string, unknown>) {
        if (path === '/api/v1/records/update') { updateCalls += 1; return { record_core: { record_uid: 'record-1', version: 12 }, revision_uid: body.revision_uid } }
        detailReads += 1
        return { record_core: {
          record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42, origin_kind: 1, template_kind: 1,
          title: '', text_content: detailReads === 1 ? '原正文' : '其他端正文',
          status: 1, version: detailReads === 1 ? 7 : 8, content_access_state: 1, send_at: 123_000,
        } }
      },
    }
    const source = {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'send_to_self' as const, ownerRef: '42', displayName: '即我' }
      },
    }
    const service = new RecordService(runtime as never, {} as never, source)
    const prepared = await service.prepareRecordReedit({ sourceRef: 'source-ref', itemUid: 'record-1', newText: '我的草稿' })

    await expect(service.commitRecordReedit(prepared)).resolves.toMatchObject({ status: 'committed', version: 12 })
    expect(updateCalls).toBe(1)
    await expect(stateStore.getRecordReeditDraft(42, prepared.sourceIdentityKey, 'record-1')).resolves.toBeUndefined()
  })

  it('keeps the explicit candidate when another edit changes the owner after opening', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-editor-cas-'))
    const stateStore = new ArkmeStateStore(root)
    let version = 7
    let textContent = '原正文'
    let updateCalls = 0
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost(path: string, body: Record<string, unknown>) {
        if (path === '/api/v1/records/update') {
          updateCalls += 1
          return { record_core: { record_uid: 'record-1', version: version + 1 }, revision_uid: body.revision_uid }
        }
        return { record_core: {
          record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42, origin_kind: 1, template_kind: 1,
          title: '', text_content: textContent, status: 1, version, content_access_state: 1, send_at: 123_000,
        } }
      },
    }
    const service = new RecordService(runtime as never, {} as never, {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'send_to_self' as const, ownerRef: '42', displayName: '即我' }
      },
    })
    const editor = await service.recordReeditEditor('source-ref', 'record-1')
    version = 8
    textContent = '其他端正文'

    const prepared = await service.prepareRecordReedit(
      { sourceRef: 'source-ref', itemUid: 'record-1', newText: '本机候选' },
      { expectedBaseVersion: editor.version },
    )
    await expect(service.commitRecordReedit(prepared)).resolves.toMatchObject({ status: 'committed', version: 9 })
    expect(updateCalls).toBe(1)
    await expect(stateStore.getRecordReeditDraft(42, prepared.sourceIdentityKey, 'record-1')).resolves.toBeUndefined()
  })

  it('rejects a stale confirmation after the candidate draft changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-stale-confirmation-'))
    const stateStore = new ArkmeStateStore(root)
    let updateCalls = 0
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost(path: string) {
        if (path === '/api/v1/records/update') { updateCalls += 1; return {} }
        return { record_core: {
          record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42, origin_kind: 1, template_kind: 1,
          title: '', text_content: '原正文', status: 1, version: 7, content_access_state: 1, send_at: 123_000,
        } }
      },
    }
    const source = {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'send_to_self' as const, ownerRef: '42', displayName: '即我' }
      },
    }
    const service = new RecordService(runtime as never, {} as never, source)
    const prepared = await service.prepareRecordReedit({ sourceRef: 'source-ref', itemUid: 'record-1', newText: '候选 A' })
    await service.prepareRecordReedit({ sourceRef: 'source-ref', itemUid: 'record-1', newText: '候选 B' })

    await expect(service.commitRecordReedit(prepared)).rejects.toMatchObject({ code: 'record-reedit-draft-changed' })
    expect(updateCalls).toBe(0)
  })

  it('reconciles an unknown write by its accepted revision after a later edit without replay', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-reconcile-'))
    const stateStore = new ArkmeStateStore(root)
    let detailReads = 0
    let updateCalls = 0
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost(path: string, body: Record<string, unknown>) {
        if (path === '/api/v1/records/receipt/get') return { record_uid: body.record_uid, revision_uid: body.revision_uid, accepted: true, accepted_version: 8, current_version: 9 }
        if (path === '/api/v1/records/update') {
          updateCalls += 1
          throw new ArkmePluginError('arkme-timeout', 'timeout', true, 504, { writeOutcomeUnknown: true })
        }
        detailReads += 1
        return { record_core: {
          record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42, origin_kind: 1, template_kind: 1,
          title: '', text_content: detailReads < 3 ? '原正文' : '新正文', status: 1,
          version: detailReads < 3 ? 7 : 8, content_access_state: 1, send_at: 123_000,
        } }
      },
    }
    const source = {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'send_to_self' as const, ownerRef: '42', displayName: '即我' }
      },
    }
    const service = new RecordService(runtime as never, {} as never, source)
    const prepared = await service.prepareRecordReedit({ sourceRef: 'source-ref', itemUid: 'record-1', newText: '新正文' })

    await expect(service.commitRecordReedit(prepared)).resolves.toMatchObject({ status: 'committed', version: 8 })
    expect(updateCalls).toBe(1)
    expect(detailReads).toBe(2)
    await expect(stateStore.getRecordReeditDraft(42, prepared.sourceIdentityKey, 'record-1')).resolves.toBeUndefined()
  })

  it.each([
    { current: { text_content: '原正文', version: 7 }, code: 'record-reedit-outcome-unknown' },
    { current: { text_content: '第三种正文', version: 8 }, code: 'record-reedit-outcome-unknown' },
  ])('keeps the candidate draft when an unknown write reconciles as $code', async ({ current, code }) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-unknown-'))
    const stateStore = new ArkmeStateStore(root)
    let detailReads = 0
    let updateCalls = 0
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost(path: string, body: Record<string, unknown>) {
        if (path === '/api/v1/records/receipt/get') return { record_uid: body.record_uid, revision_uid: body.revision_uid, accepted: false, accepted_version: 0, current_version: current.version }
        if (path === '/api/v1/records/update') {
          updateCalls += 1
          throw new ArkmePluginError('arkme-timeout', 'timeout', true, 504, { writeOutcomeUnknown: true })
        }
        detailReads += 1
        const reconciled = detailReads === 3
        return { record_core: {
          record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42, origin_kind: 1, template_kind: 1,
          title: '', text_content: reconciled ? current.text_content : '原正文', status: 1,
          version: reconciled ? current.version : 7, content_access_state: 1, send_at: 123_000,
        } }
      },
    }
    const service = new RecordService(runtime as never, {} as never, {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'send_to_self' as const, ownerRef: '42', displayName: '即我' }
      },
    })
    const prepared = await service.prepareRecordReedit({ sourceRef: 'source-ref', itemUid: 'record-1', newText: '新正文' })

    await expect(service.commitRecordReedit(prepared)).rejects.toMatchObject({ code })
    expect(updateCalls).toBe(1)
    await expect(stateStore.getRecordReeditDraft(42, prepared.sourceIdentityKey, 'record-1')).resolves.toMatchObject({
      textContent: '新正文', draftRevision: prepared.draftRevision,
    })
  })

  it.each([
    { core: { owner_user_id: 7 }, code: 'record-reedit-not-editable' },
    { core: { status: 2 }, code: 'record-reedit-not-editable' },
    { core: { content_access_state: 2 }, code: 'record-reedit-not-editable' },
    { core: { origin_container_ref: 'other-group' }, code: 'record-reedit-source-mismatch' },
    { core: { template_kind: 5 }, code: 'record-reedit-shape-unsupported' },
    { core: { template_kind: 8 }, code: 'record-reedit-shape-unsupported' },
  ])('rejects an unsafe owner detail before saving a draft: $code', async ({ core, code }) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-unsafe-'))
    const stateStore = new ArkmeStateStore(root)
    const service = new RecordService({
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost() {
        return { record_core: {
          record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42,
          origin_kind: 4, origin_container_ref: 'group-1', template_kind: 1, title: '', text_content: '原正文',
          status: 1, version: 7, content_access_state: 1, send_at: 123_000, ...core,
        } }
      },
    } as never, {} as never, {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'group_chat' as const, ownerRef: 'group-1', displayName: '研发群' }
      },
    })

    await expect(service.prepareRecordReedit({
      sourceRef: 'source-ref', itemUid: 'record-1', newText: '新正文',
    })).rejects.toMatchObject({ code })
  })

  it.each([
    {
      sourceKind: 'default_category' as const,
      ownerRef: 'uncategorized',
      core: { origin_kind: 2 },
    },
    {
      sourceKind: 'default_category' as const,
      ownerRef: 'uncategorized',
      core: { origin_kind: 1 },
      topicUid: 'topic-1',
    },
    {
      sourceKind: 'send_to_self' as const,
      ownerRef: 'all',
      core: { origin_kind: 4, origin_container_ref: 'group-1' },
    },
    {
      sourceKind: 'topic' as const,
      ownerRef: 'topic-1',
      core: { origin_kind: 1 },
      topicUid: 'topic-1',
    },
    {
      sourceKind: 'private_chat' as const,
      ownerRef: 'shared-container-ref',
      core: { origin_kind: 4, origin_container_ref: 'shared-container-ref' },
    },
    {
      sourceKind: 'group_chat' as const,
      ownerRef: 'shared-container-ref',
      core: { origin_kind: 3, origin_container_ref: 'shared-container-ref' },
    },
  ])('does not mix $sourceKind with a record from another source family', async ({ sourceKind, ownerRef, core, topicUid }) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-source-family-'))
    const stateStore = new ArkmeStateStore(root)
    const service = new RecordService({
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost() {
        return {
          record_core: {
            record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42,
            template_kind: 1, title: '', text_content: '原正文', status: 1,
            version: 7, content_access_state: 1, send_at: 123_000, ...core,
          },
          ...(topicUid === undefined ? {} : { topic_core: { topic_uid: topicUid } }),
        }
      },
    } as never, {} as never, {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: sourceKind, ownerRef, displayName: '来源' }
      },
    })

    await expect(service.prepareRecordReedit({
      sourceRef: 'source-ref', itemUid: 'record-1', newText: '新正文',
    })).rejects.toMatchObject({ code: 'record-reedit-source-mismatch' })
  })

  it.each([
    { sourceKind: 'topic' as const, ownerRef: 'topic-1', originKind: 2, topicUid: 'topic-1' },
    { sourceKind: 'private_chat' as const, ownerRef: 'private-1', originKind: 3 },
    { sourceKind: 'default_category' as const, ownerRef: 'uncategorized', originKind: 1 },
    { sourceKind: 'default_category' as const, ownerRef: 'uncategorized', originKind: 5 },
  ])('accepts a record from the exact $sourceKind family', async ({ sourceKind, ownerRef, originKind, topicUid }) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-source-family-valid-'))
    const stateStore = new ArkmeStateStore(root)
    const service = new RecordService({
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost() {
        return {
          record_core: {
            record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42,
            origin_kind: originKind,
            ...(originKind === 5 ? {source_kind:1,origin_container_ref:'team-conversation'} : {}),
            ...(sourceKind === 'private_chat' ? { origin_container_ref: ownerRef } : {}),
            template_kind: 1, title: '', text_content: '原正文', status: 1,
            version: 7, content_access_state: 1, send_at: 123_000,
          },
          ...(topicUid === undefined ? {} : { topic_core: { topic_uid: topicUid } }),
        }
      },
    } as never, {} as never, {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: sourceKind, ownerRef, displayName: '来源' }
      },
    })

    await expect(service.prepareRecordReedit({
      sourceRef: 'source-ref', itemUid: 'record-1', newText: '新正文',
    })).resolves.toMatchObject({ sourceKind, itemUid: 'record-1' })
  })

  it('discards only the exact confirmed draft without an owner update', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-discard-'))
    const stateStore = new ArkmeStateStore(root)
    let updateCalls = 0
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost(path: string, body: Record<string, unknown>) {
        if (path === '/api/v1/records/update') { updateCalls += 1; return {} }
        return { record_core: {
          record_uid: body.record_uid, owner_user_id: 42, creator_user_id: 42, origin_kind: 1, template_kind: 1,
          title: '', text_content: '原正文', status: 1, version: 7, content_access_state: 1, send_at: 123_000,
        } }
      },
    }
    const source = {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'send_to_self' as const, ownerRef: '42', displayName: '即我' }
      },
    }
    const service = new RecordService(runtime as never, {} as never, source)
    const first = await service.prepareRecordReedit({ sourceRef: 'source-ref', itemUid: 'record-1', newText: '草稿一' })
    const second = await service.prepareRecordReedit({ sourceRef: 'source-ref', itemUid: 'record-2', newText: '草稿二' })
    const discard = await service.prepareDiscardRecordReeditDraft('source-ref', 'record-1')

    await expect(service.discardRecordReeditDraft(discard)).resolves.toEqual({ status: 'discarded', itemUid: 'record-1' })
    expect(updateCalls).toBe(0)
    await expect(stateStore.getRecordReeditDraft(42, first.sourceIdentityKey, 'record-1')).resolves.toBeUndefined()
    await expect(stateStore.getRecordReeditDraft(42, second.sourceIdentityKey, 'record-2')).resolves.toMatchObject({ textContent: '草稿二' })
  })

  it('restores a durable draft after service reload but refreshes its owner baseline', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-reload-'))
    const stateStore = new ArkmeStateStore(root)
    let version = 7
    let textContent = '原正文'
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost() { return { record_core: {
        record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42, origin_kind: 1, template_kind: 1,
        title: '', text_content: textContent, status: 1, version, content_access_state: 1, send_at: 123_000,
      } } },
    }
    const source = {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'send_to_self' as const, ownerRef: '42', displayName: '即我' }
      },
    }
    const firstService = new RecordService(runtime as never, {} as never, source)
    const first = await firstService.prepareRecordReedit({ sourceRef: 'source-ref-old', itemUid: 'record-1', newText: '未提交草稿' })
    version = 8
    textContent = '其他端已更新正文'
    const reloadedService = new RecordService(runtime as never, {} as never, source)

    const restored = await reloadedService.prepareRecordReedit({ sourceRef: 'source-ref-new', itemUid: 'record-1' })
    expect(restored).toMatchObject({
      draftRevision: first.draftRevision + 1, baseVersion: 8,
      oldTextPreview: '其他端已更新正文', newTextPreview: '未提交草稿', sourceRef: 'source-ref-new',
    })
    await expect(stateStore.getRecordReeditDraft(42, restored.sourceIdentityKey, 'record-1')).resolves.toMatchObject({
      textContent: '未提交草稿', baseVersion: 8,
    })
  })

  it('rejects commit after an account switch before reading or updating the owner', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-account-'))
    const stateStore = new ArkmeStateStore(root)
    let userId = 42
    let calls = 0
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost() {
        calls += 1
        return { record_core: {
          record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42, origin_kind: 1, template_kind: 1,
          title: '', text_content: '原正文', status: 1, version: 7, content_access_state: 1, send_at: 123_000,
        } }
      },
    }
    const service = new RecordService(runtime as never, {} as never, {
      async openSourceRef(_sourceRef: string, expectedUserId: number) {
        return { version: 1 as const, userId: expectedUserId, kind: 'send_to_self' as const, ownerRef: String(expectedUserId), displayName: '即我' }
      },
    })
    const prepared = await service.prepareRecordReedit({ sourceRef: 'source-ref', itemUid: 'record-1', newText: '草稿' })
    userId = 43

    await expect(service.commitRecordReedit(prepared)).rejects.toMatchObject({ code: 'record-reedit-account-changed' })
    expect(calls).toBe(1)
    await expect(stateStore.getRecordReeditDraft(42, prepared.sourceIdentityKey, 'record-1')).resolves.toMatchObject({ textContent: '草稿' })
  })

  it('retains a draft after a definite owner rejection', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-arkme-record-reedit-rejected-'))
    const stateStore = new ArkmeStateStore(root)
    const runtime = {
      config: { maxTextLength: 20_000 }, stateStore,
      async requireSession() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async authenticatedPost(path: string) {
        if (path === '/api/v1/records/update') throw new ArkmePluginError('record-http-400', 'invalid', false, 400)
        return { record_core: {
          record_uid: 'record-1', owner_user_id: 42, creator_user_id: 42, origin_kind: 1, template_kind: 1,
          title: '', text_content: '原正文', status: 1, version: 7, content_access_state: 1, send_at: 123_000,
        } }
      },
    }
    const source = {
      async openSourceRef() {
        return { version: 1 as const, userId: 42, kind: 'send_to_self' as const, ownerRef: '42', displayName: '即我' }
      },
    }
    const service = new RecordService(runtime as never, {} as never, source)
    const prepared = await service.prepareRecordReedit({ sourceRef: 'source-ref', itemUid: 'record-1', newText: '新正文' })

    await expect(service.commitRecordReedit(prepared)).rejects.toMatchObject({ code: 'record-http-400' })
    await expect(stateStore.getRecordReeditDraft(42, prepared.sourceIdentityKey, 'record-1')).resolves.toMatchObject({
      textContent: '新正文',
    })
  })

  it.each([undefined, { role_id: 'parent-role', name: '角色作者' }])('restores a record extension parent preview with frozen role %j', selfRole => {
    const media = {
      recordMediaUnavailable: () => false, richContentBlocks: vi.fn((raw: unknown) => {
        const core = (raw as { record_core?: { record_uid?: string } }).record_core
        return core?.record_uid === 'record-parent' ? [{
          kind: 'image', mediaRef: 'parent-image-ref', fileName: 'parent.png', mimeType: 'image/png', size: 12, sortOrder: 0,
        }] : []
      }),
    }
    const service = new RecordService({} as ServiceRuntime, media as never, {
      async openSourceRef() { throw new Error('unexpected') },
    })

    expect(service.recordTimelineItemFromRaw({
      record_uid: 'record-child',
      send_at: 300,
      record_core: {
        record_uid: 'record-child', text_content: '延展正文', template_kind: 1, status: 1,
        parent_record_uid: 'record-parent',
        extension_parent_preview: {
          record: {
            record_uid: 'record-parent', nickname: '我', self_role_snapshot: selfRole, title: '', text_content: '原快记内容',
            template_kind: 2, status: 1,
          },
        },
      },
    }, 42, { isMe: true })).toMatchObject({
      itemUid: 'record-child',
      textContent: '延展正文',
      extensionParentRecordUid: 'record-parent',
      extensionParent: {
        itemUid: 'record-parent', senderName: selfRole?.name ?? '我', title: '', textContent: '原快记内容',
        contentBlocks: [{ kind: 'image', mediaRef: 'parent-image-ref', fileName: 'parent.png' }],
      },
    })
  })

  it('keeps composer duration and browser context through a failed write and durable retry', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let pending: ArkmePendingWrite[] = []
    const stateStore = {
      async putPending(_userId: number, item: ArkmePendingWrite) { pending = [structuredClone(item)] },
      async listPending() { return structuredClone(pending) },
      async markAttempt(_userId: number, recordUid: string, error: string) {
        pending = pending.map(item => item.recordUid === recordUid ? { ...item, attempts: item.attempts + 1, lastError: error } : item)
      },
      async markSynced(_userId: number, recordUid: string) { pending = pending.filter(item => item.recordUid !== recordUid) },
    } as StateStore
    const requests: Array<{ url: string; body: Record<string, unknown> }> = []
    const fetchImpl = vi.fn(async (input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      const url = String(input)
      requests.push({ url, body })
      if (requests.length === 1) throw new TypeError('offline')
      if (url.endsWith('/api/v1/records/tags/set')) {
        return new Response(JSON.stringify({ code: 0, data: {
          record_uid: body.record_uid, semantic_version: 1, projection_refresh_pending: false,
        } }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 0, data: { record_uid: body.record_uid, status: 1 } }), { status: 200 })
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, stateStore, fetchImpl)
    const profile = new ProfileService(runtime)
    const media = new MediaService(runtime, profile, {
      async openWorldImageRef() { throw new Error('unexpected') },
    }, { recordUid() { return '' } })
    const service = new RecordService(runtime, media, {
      async openSourceRef() { throw new Error('unexpected') },
    }, undefined, undefined, undefined, undefined,
    async () => ({ avatar: 'file_asset://historical_avatar_42', nickname: '当时的昵称' }))
    const recordUid = 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b'
    const captureContext = {
      clientName: 'Google Chrome（DeepSeek Harness）', networkName: '网络已连接', electric: 100, charge: 1,
    }

    await expect(service.createTextForConversation(recordUid, '#项目 浏览器采集验证', {
      recordDurationMillis: 3_200,
      captureContext,
    })).resolves.toMatchObject({ recordUid, localState: 'failed' })
    expect(pending).toMatchObject([{ recordUid, recordDurationMillis: 3_200, captureContext, attempts: 1 }])

    await expect(service.retryPending(recordUid)).resolves.toEqual({ recordUid, status: 1, sendAtMillis: expect.any(Number) })
    const createBodies = requests.filter(request => request.url.endsWith('/api/v1/records/create')).map(request => request.body)
    expect(createBodies).toHaveLength(2)
    for (const body of createBodies) {
      expect(body).toMatchObject({
        record_uid: recordUid,
        text_content: '#项目 浏览器采集验证',
        sender_snapshot: { avatar: 'file_asset://historical_avatar_42', nickname: '当时的昵称' },
        record_duration_millis: 3_200,
        capture_context: {
          client_name: 'Google Chrome（DeepSeek Harness）', network_name: '网络已连接', electric: 100, charge: 1,
        },
        content_payload: {
          payload_kind: 1, schema_version: 1, text_state: 1,
          hash_tags: [{ tag: '项目', start_index: 0, length: 3 }],
        },
      })
    }
    expect(requests.find(request => request.url.endsWith('/api/v1/records/tags/set'))?.body).toEqual({
      record_uid: recordUid,
      expected_record_version: 1,
      tags: [{ tag_text: '项目', start_index: 0, length: 3 }],
    })
    expect(pending).toEqual([])
  })

  it('refreshes stale send_at (>5m) in real SQLite after negative receipt while preserving createdAtMillis, exact-5m boundary, and valid forward excerpts across restart', async () => {
    vi.useFakeTimers()
    const directory = await mkdtemp(join(tmpdir(), 'arkme-stale-sendat-sqlite-'))
    let db: ArkmeLocalDatabase | undefined
    try {
      const baseTime = 1_700_000_000_000
      const retryTime = baseTime + 5 * 60 * 1000 + 1
      vi.setSystemTime(baseTime)
      const sessions: ArkmeSessionStore = {
        async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
        async write() {}, async delete() {},
      }
      const staleUid = '11111111-1111-4111-8111-111111111111'
      const exactUid = '22222222-2222-4222-8222-222222222222'
      const forwardUid = '33333333-3333-4333-8333-333333333333'
      db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
      let offline = true
      const requests: Array<{ path: string; body: Record<string, unknown> }> = []
      const fetchImpl = vi.fn(async (input, init) => {
        const url = String(input)
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        requests.push({ path: new URL(url).pathname, body })
        if (offline) throw new TypeError('offline')
        if (url.endsWith('/api/v1/records/receipt/get')) {
          return new Response(JSON.stringify({
            code: 0,
            data: { record_uid: body.record_uid, revision_uid: '', accepted: false, record_exists: false },
          }), { status: 200 })
        }
        return new Response(JSON.stringify({ code: 0, data: { record_uid: body.record_uid, status: 1 } }), { status: 200 })
      }) as typeof fetch
      const makeService = (store: ArkmeLocalDatabase) => {
        const runtime = new ServiceRuntime(config, sessions, store, fetchImpl)
        const profile = new ProfileService(runtime)
        const media = new MediaService(runtime, profile, {
          async openWorldImageRef() { throw new Error('unexpected') },
        }, { recordUid() { return '' } })
        return { runtime, service: new RecordService(runtime, media, { async openSourceRef() { throw new Error('unexpected') } }) }
      }

      const first = makeService(db)
      await expect(first.service.createText(staleUid, 'delayed offline note')).rejects.toThrow()
      await expect(sendSelectedTextForward(first.runtime, {
        expectedAccountKey: 'test:42',
        recordUid: forwardUid,
        relationUid: forwardUid,
        sendAtMillis: baseTime,
        commentText: '',
        quote: { version: 1, sourceLabel: '私聊', senderName: '作者', sourceAtMillis: 1, text: '独立摘录' },
      }, { kind: 'send_to_self', ownerRef: 'self' }, async (text, userId, excerpt) => {
        const res = await first.service.createTextForConversation(forwardUid, text, { expectedUserId: userId, excerpt, sendAtMillis: baseTime })
        return { sourceRef: 'self', itemUid: res.recordUid, status: res.status, localState: res.localState }
      })).rejects.toThrow()
      vi.setSystemTime(retryTime - 5 * 60 * 1000)
      await expect(first.service.createText(exactUid, 'exact 5m note')).rejects.toThrow()

      // Reopen SQLite after restart and retry >5m later.
      db.close()
      db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
      const second = makeService(db)
      requests.length = 0
      offline = false
      vi.setSystemTime(retryTime)

      await expect(second.service.retryPending(staleUid)).resolves.toEqual({ recordUid: staleUid, status: 1, sendAtMillis: retryTime })
      await expect(second.service.retryPending(exactUid)).resolves.toEqual({ recordUid: exactUid, status: 1, sendAtMillis: retryTime - 5 * 60 * 1000 })
      await expect(second.service.retryPending(forwardUid)).resolves.toEqual({ recordUid: forwardUid, status: 1, sendAtMillis: baseTime })

      expect(requests.filter(r => r.path === '/api/v1/records/receipt/get').map(r => r.body.record_uid)).toEqual([staleUid])
      expect(requests.filter(r => r.path === '/api/v1/records/create').map(r => [r.body.record_uid, r.body.send_at])).toEqual([
        [staleUid, retryTime],
        [exactUid, retryTime - 5 * 60 * 1000],
        [forwardUid, baseTime],
      ])
      expect(await db.listPending(42)).toEqual([])
      const cached = (await db.cachedSnapshot(42)).items
      expect(cached.find(i => i.recordUid === staleUid)).toMatchObject({ sendAtMillis: retryTime, localState: 'synced' })
      expect(cached.find(i => i.recordUid === exactUid)).toMatchObject({ sendAtMillis: retryTime - 5 * 60 * 1000, localState: 'synced' })
      expect(cached.find(i => i.recordUid === forwardUid)).toMatchObject({ sendAtMillis: baseTime, localState: 'synced' })
    } finally {
      db?.close()
      await rm(directory, { recursive: true, force: true })
      vi.useRealTimers()
    }
  })

  it('replays pending-completion create with authoritative server send_at (without self_role_snapshot) across restart without overwriting send_at on subsequent >5m retries', async () => {
    vi.useFakeTimers()
    const directory = await mkdtemp(join(tmpdir(), 'arkme-pending-completion-replay-'))
    let db: ArkmeLocalDatabase | undefined
    try {
      const baseTime = 1_700_000_000_000
      const retry1Time = baseTime + 10 * 60 * 1000
      const retry2Time = baseTime + 20 * 60 * 1000
      vi.setSystemTime(baseTime)
      const sessions: ArkmeSessionStore = {
        async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
        async write() {}, async delete() {},
      }
      const recordUid = 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b'
      db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
      await db.putPending(42, {
        recordUid,
        textContent: 'lost response note',
        createdAtMillis: baseTime,
        sendAtMillis: baseTime,
        attempts: 1,
      })

      let failReplayOnce = true
      const requests: Array<{ path: string; body: Record<string, unknown> }> = []
      const fetchImpl = vi.fn(async (input, init) => {
        const url = String(input)
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        requests.push({ path: new URL(url).pathname, body })
        if (url.endsWith('/api/v1/records/receipt/get')) {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              record_uid: recordUid,
              revision_uid: '',
              accepted: true,
              accepted_version: 1,
              accepted_at: baseTime,
              record_exists: true,
              record_status: 1,
              current_version: 1,
              completion_status: 'pending',
            },
          }), { status: 200 })
        }
        if (url.endsWith('/api/v1/records/create')) {
          if (failReplayOnce) {
            failReplayOnce = false
            throw new TypeError('network timeout during replay')
          }
          expect(body.send_at).toBe(baseTime)
          expect(body.self_role_snapshot).toBeUndefined()
          return new Response(JSON.stringify({ code: 0, data: { record_uid: recordUid, status: 1 } }), { status: 200 })
        }
        throw new Error(`unexpected url ${url}`)
      }) as typeof fetch

      const makeService = (store: ArkmeLocalDatabase) => {
        const runtime = new ServiceRuntime(config, sessions, store, fetchImpl)
        const profile = new ProfileService(runtime)
        const media = new MediaService(runtime, profile, {
          async openWorldImageRef() { throw new Error('unexpected') },
        }, { recordUid() { return '' } })
        const service = new RecordService(runtime, media, { async openSourceRef() { throw new Error('unexpected') } })
        service.selfRoles = {
          prepare: vi.fn(async () => ({ role_id: 'drifted-role', name: '新角色' })),
          acknowledge: vi.fn(async () => {}),
        } as never
        return service
      }

      // Retry #1 at +10m: sees accepted+pending at baseTime, replays with baseTime (not retry1Time), replay times out.
      vi.setSystemTime(retry1Time)
      await expect(makeService(db).createText(recordUid, 'lost response note')).rejects.toThrow()
      expect((await db.listPending(42))[0]).toMatchObject({ recordUid, sendAtMillis: baseTime, createdAtMillis: baseTime })

      // Reopen SQLite & Retry #2 at +20m: still queries receipt, keeps baseTime (never overwrites with retry2Time), replays once & settles.
      db.close()
      db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
      vi.setSystemTime(retry2Time)
      await expect(makeService(db).retryPending(recordUid)).resolves.toEqual({ recordUid, status: 1, sendAtMillis: baseTime })
      expect(requests.map(r => [r.path, r.body.send_at])).toEqual([
        ['/api/v1/records/receipt/get', undefined],
        ['/api/v1/records/create', baseTime],
        ['/api/v1/records/receipt/get', undefined],
        ['/api/v1/records/create', baseTime],
      ])
      expect(await db.listPending(42)).toEqual([])
      expect((await db.cachedSnapshot(42)).items.find(i => i.recordUid === recordUid))
        .toMatchObject({ status: 1, localState: 'synced', sendAtMillis: baseTime })
    } finally {
      db?.close()
      await rm(directory, { recursive: true, force: true })
      vi.useRealTimers()
    }
  })

  it('settles completed v2+ edited quoted notes by discarding stale v0 pending cache while keeping v1 synced cache, and defers v2+/deleted pending-completion without v1 create replay (R1-003/R2-002/R2-003)', async () => {
    vi.useFakeTimers()
    const directory = await mkdtemp(join(tmpdir(), 'arkme-v2-quoted-receipt-'))
    let db: ArkmeLocalDatabase | undefined
    try {
      const baseTime = 1_700_000_000_000
      const retryTime = baseTime + 10 * 60 * 1000
      vi.setSystemTime(baseTime)
      const sessions: ArkmeSessionStore = {
        async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
        async write() {}, async delete() {},
      }
      const v2Uid = '44444444-4444-4444-8444-444444444444'
      const v1Uid = '44444444-4444-4444-8444-444444444445'
      const deletedPendingUid = '44444444-4444-4444-8444-444444444446'
      db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
      let offline = true
      const receiptByUid = new Map<string, Record<string, unknown>>([
        [v2Uid, {
          record_uid: v2Uid, revision_uid: '', accepted: true, accepted_version: 1,
          accepted_at: baseTime, record_exists: true, record_status: 1, current_version: 2, completion_status: 'pending',
        }],
        [v1Uid, {
          record_uid: v1Uid, revision_uid: '', accepted: true, accepted_version: 1,
          accepted_at: baseTime, record_exists: true, record_status: 1, current_version: 1, completion_status: 'completed',
        }],
        [deletedPendingUid, {
          record_uid: deletedPendingUid, revision_uid: '', accepted: true, accepted_version: 1,
          accepted_at: baseTime, record_exists: true, record_status: 2, current_version: 2, completion_status: 'pending',
        }],
      ])
      const requests: string[] = []
      const fetchImpl = vi.fn(async (input, init) => {
        const path = new URL(String(input)).pathname
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        requests.push(path)
        if (offline) throw new TypeError('response lost after server accepted')
        if (path === '/api/v1/records/receipt/get') {
          return new Response(JSON.stringify({ code: 0, data: receiptByUid.get(String(body.record_uid)) }), { status: 200 })
        }
        if (path === '/api/v1/records/create') {
          return new Response(JSON.stringify({
            code: 0,
            data: { record_uid: body.record_uid, status: 1, version: 1, send_at: body.send_at },
          }), { status: 200 })
        }
        if (path === '/api/v1/records/tags/set') {
          return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
        }
        throw new Error(`unexpected replay ${path}`)
      }) as typeof fetch
      const runtime = new ServiceRuntime(config, sessions, db, fetchImpl)
      const service = new RecordService(runtime, { richContentBlocks: () => [], recordMediaUnavailable: () => false } as never, {} as never)

      for (const uid of [v2Uid, v1Uid, deletedPendingUid]) {
        await expect(sendSelectedTextSelfNote(runtime, {
          expectedAccountKey: 'test:42',
          recordUid: uid,
          noteText: '自己 #笔记',
          quote: { version: 1, sourceLabel: 'Codex', senderName: '作者', sourceAtMillis: 1, text: '引用正文' },
        }, async (text, user, excerpt) => {
          const res = await service.createTextForConversation(uid, text, { expectedUserId: user, excerpt })
          return { sourceRef: 'self', itemUid: res.recordUid, status: res.status, localState: res.localState }
        })).rejects.toMatchObject({ code: 'self-note-unconfirmed' })
      }

      requests.length = 0
      offline = false
      vi.setSystemTime(retryTime)

      // R2-002: v2 edited or soft-deleted records still in pending completion must NEVER replay v1 create.
      await expect(service.retryPending(v2Uid)).rejects.toMatchObject({ code: 'record-send-completion-pending', retryable: true })
      await expect(service.retryPending(deletedPendingUid)).rejects.toMatchObject({ code: 'record-send-completion-pending', retryable: true })
      expect(requests).toEqual(['/api/v1/records/receipt/get', '/api/v1/records/receipt/get'])

      // Once server completion finishes for v2 & deleted records, settle by discarding stale v0 pending row (R2-003).
      receiptByUid.set(v2Uid, { ...receiptByUid.get(v2Uid)!, completion_status: 'completed' })
      receiptByUid.set(deletedPendingUid, { ...receiptByUid.get(deletedPendingUid)!, completion_status: 'completed' })
      requests.length = 0
      await expect(service.retryPending(v2Uid)).resolves.toEqual({ recordUid: v2Uid, status: 1, sendAtMillis: baseTime, recordVersion: 2, contentSuperseded: true })
      await expect(service.retryPending(deletedPendingUid)).resolves.toEqual({ recordUid: deletedPendingUid, status: 2, sendAtMillis: baseTime, recordVersion: 2, contentSuperseded: true })
      expect(requests).toEqual(['/api/v1/records/receipt/get', '/api/v1/records/receipt/get'])
      expect((await db.cachedSnapshot(42)).items.find(i => i.recordUid === v2Uid)).toBeUndefined()
      expect((await db.cachedSnapshot(42)).items.find(i => i.recordUid === deletedPendingUid)).toBeUndefined()

      // Active v1 completed record still promotes to synced cache with authoritative accepted_at.
      await expect(service.retryPending(v1Uid)).resolves.toEqual({ recordUid: v1Uid, status: 1, sendAtMillis: baseTime, recordVersion: 1 })
      expect(await db.listPending(42)).toEqual([])
      expect((await db.cachedSnapshot(42)).items.find(i => i.recordUid === v1Uid))
        .toMatchObject({ status: 1, localState: 'synced', sendAtMillis: baseTime })
    } finally {
      db?.close()
      await rm(directory, { recursive: true, force: true })
      vi.useRealTimers()
    }
  })

  it('does not resurrect or overwrite a concurrently synced SQLite row during stale retry, and preserves original create rejection errors (R1-004/R1-005)', async () => {
    vi.useFakeTimers()
    const directory = await mkdtemp(join(tmpdir(), 'arkme-cas-race-and-err-'))
    let db: ArkmeLocalDatabase | undefined
    try {
      const baseTime = 1_700_000_000_000
      const retryTime = baseTime + 10 * 60 * 1000
      vi.setSystemTime(retryTime)
      const sessions: ArkmeSessionStore = {
        async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
        async write() {}, async delete() {},
      }
      const racedUid = '55555555-5555-4555-8555-555555555555'
      const rejectedUid = '66666666-6666-4666-8666-666666666666'
      db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
      await db.putPending(42, {
        recordUid: racedUid,
        textContent: 'concurrently synced note',
        createdAtMillis: baseTime,
        sendAtMillis: baseTime,
        attempts: 1,
      })
      await db.putPending(42, {
        recordUid: rejectedUid,
        textContent: 'rejected note',
        createdAtMillis: baseTime,
        sendAtMillis: baseTime,
        attempts: 1,
      })

      let releaseReceipt!: () => void
      let receiptCallsForRejected = 0
      const fetchImpl = vi.fn(async (input, init) => {
        const path = new URL(String(input)).pathname
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        if (body.record_uid === racedUid && path === '/api/v1/records/receipt/get') {
          await new Promise<void>(resolve => { releaseReceipt = resolve })
          return new Response(JSON.stringify({
            code: 0,
            data: { record_uid: racedUid, revision_uid: '', accepted: false, record_exists: false },
          }), { status: 200 })
        }
        if (body.record_uid === rejectedUid && path === '/api/v1/records/receipt/get') {
          receiptCallsForRejected += 1
          if (receiptCallsForRejected === 1) {
            return new Response(JSON.stringify({
              code: 0,
              data: { record_uid: rejectedUid, revision_uid: '', accepted: false, record_exists: false },
            }), { status: 200 })
          }
          return new Response('server unavailable', { status: 503 })
        }
        if (body.record_uid === rejectedUid && path === '/api/v1/records/create') {
          return new Response(JSON.stringify({ code: 40001, message: 'content blocked by policy' }), { status: 200 })
        }
        throw new Error(`unexpected ${path} for ${body.record_uid}`)
      }) as typeof fetch

      const runtime = new ServiceRuntime(config, sessions, db, fetchImpl)
      const service = new RecordService(runtime, {} as never, {} as never)

      // Race: while retryPending awaits receipt/get, another caller marks the SQLite row synced at baseTime.
      const racedRetry = service.retryPending(racedUid)
      await vi.waitFor(() => expect(releaseReceipt).toBeTypeOf('function'))
      await db.markSynced(42, racedUid, 1, baseTime)
      releaseReceipt()
      await expect(racedRetry).rejects.toMatchObject({ code: 'outbox-entry-not-found' })
      expect((await db.listPending(42)).map(i => i.recordUid)).toEqual([rejectedUid])
      expect((await db.cachedSnapshot(42)).items.find(i => i.recordUid === racedUid))
        .toMatchObject({ status: 1, localState: 'synced', sendAtMillis: baseTime })

      // Original 40001 create rejection must NOT be masked when follow-up receipt lookup fails with 503.
      await expect(service.retryPending(rejectedUid)).rejects.toMatchObject({
        code: 'arkme-code-40001',
        message: expect.stringContaining('content blocked by policy'),
      })
      const stillPending = (await db.listPending(42)).find(i => i.recordUid === rejectedUid)
      expect(stillPending?.lastError).toContain('content blocked by policy')
    } finally {
      db?.close()
      await rm(directory, { recursive: true, force: true })
      vi.useRealTimers()
    }
  })

  it('pre-checks receipt within 5m after a prior refresh without issuing stale v1 create (R3-002), and discards stale v0 cache when create replay returns v2+/deleted (R3-003)', async () => {
    vi.useFakeTimers()
    const directory = await mkdtemp(join(tmpdir(), 'arkme-r3-precheck-and-v2-ack-'))
    let db: ArkmeLocalDatabase | undefined
    try {
      const t0 = 1_700_000_000_000
      const t6 = t0 + 6 * 60 * 1000
      const t7 = t0 + 7 * 60 * 1000
      const sessions: ArkmeSessionStore = {
        async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
        async write() {}, async delete() {},
      }
      const v2PendingUid = '77777777-7777-4777-8777-777777777771'
      const deletedPendingUid = '77777777-7777-4777-8777-777777777772'
      const replayReturnsV2Uid = '77777777-7777-4777-8777-777777777773'
      const replayReturnsDeletedUid = '77777777-7777-4777-8777-777777777774'

      db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
      const acknowledgeSpy = vi.spyOn(db.selfFeed, 'acknowledge')
      // R3-002: entries already refreshed at minute 6 (sendAtMillis=t6, createdAtMillis=t0), retried 1m later at t7.
      await db.putPending(42, {
        recordUid: v2PendingUid, textContent: 'old v1 text', createdAtMillis: t0, sendAtMillis: t6, attempts: 2,
      })
      await db.putPending(42, {
        recordUid: deletedPendingUid, textContent: 'old deleted text', createdAtMillis: t0, sendAtMillis: t6, attempts: 2,
      })
      // R3-003: active v1 pending entries whose replay returns v2 active / deleted from server readback.
      await db.putPending(42, {
        recordUid: replayReturnsV2Uid, textContent: 'stale pre-edit body', createdAtMillis: t0, sendAtMillis: t0, attempts: 1,
      })
      await db.putPending(42, {
        recordUid: replayReturnsDeletedUid, textContent: 'stale pre-delete body', createdAtMillis: t0, sendAtMillis: t0, attempts: 1,
      })

      const requests: Array<{ path: string; uid: string }> = []
      const fetchImpl = vi.fn(async (input, init) => {
        const path = new URL(String(input)).pathname
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        const uid = String(body.record_uid)
        requests.push({ path, uid })
        if (path === '/api/v1/records/receipt/get') {
          if (uid === v2PendingUid) {
            return new Response(JSON.stringify({
              code: 0,
              data: { record_uid: uid, revision_uid: '', accepted: true, accepted_version: 1, accepted_at: t6, record_exists: true, record_status: 1, current_version: 2, completion_status: 'pending' },
            }), { status: 200 })
          }
          if (uid === deletedPendingUid) {
            return new Response(JSON.stringify({
              code: 0,
              data: { record_uid: uid, revision_uid: '', accepted: true, accepted_version: 1, accepted_at: t6, record_exists: true, record_status: 2, current_version: 2, completion_status: 'pending' },
            }), { status: 200 })
          }
          return new Response(JSON.stringify({
            code: 0,
            data: { record_uid: uid, revision_uid: '', accepted: true, accepted_version: 1, accepted_at: t0, record_exists: true, record_status: 1, current_version: 1, completion_status: 'pending' },
          }), { status: 200 })
        }
        if (path === '/api/v1/records/create') {
          if (uid === replayReturnsV2Uid) {
            return new Response(JSON.stringify({ code: 0, data: { record_uid: uid, status: 1, version: 2, send_at: t0 } }), { status: 200 })
          }
          if (uid === replayReturnsDeletedUid) {
            return new Response(JSON.stringify({ code: 0, data: { record_uid: uid, status: 2, version: 2, send_at: t0 } }), { status: 200 })
          }
          throw new Error(`unexpected create for ${uid}`)
        }
        throw new Error(`unexpected ${path}`)
      }) as typeof fetch

      const runtime = new ServiceRuntime(config, sessions, db, fetchImpl)
      const service = new RecordService(runtime, {} as never, {} as never)

      vi.setSystemTime(t7)
      await expect(service.retryPending(v2PendingUid)).rejects.toMatchObject({ code: 'record-send-completion-pending', retryable: true })
      await expect(service.retryPending(deletedPendingUid)).rejects.toMatchObject({ code: 'record-send-completion-pending', retryable: true })
      expect(requests).toEqual([
        { path: '/api/v1/records/receipt/get', uid: v2PendingUid },
        { path: '/api/v1/records/receipt/get', uid: deletedPendingUid },
      ])

      await expect(service.retryPending(replayReturnsV2Uid)).resolves.toEqual({ recordUid: replayReturnsV2Uid, status: 1, sendAtMillis: t0, recordVersion: 2, contentSuperseded: true })
      await expect(service.retryPending(replayReturnsDeletedUid)).resolves.toEqual({ recordUid: replayReturnsDeletedUid, status: 2, sendAtMillis: t0, recordVersion: 2, contentSuperseded: true })
      expect(acknowledgeSpy).not.toHaveBeenCalled()
      const cached = (await db.cachedSnapshot(42)).items
      expect(cached.find(i => i.recordUid === replayReturnsV2Uid)).toBeUndefined()
      expect(cached.find(i => i.recordUid === replayReturnsDeletedUid)).toBeUndefined()
      expect((await db.listPending(42)).map(i => i.recordUid).sort()).toEqual([v2PendingUid, deletedPendingUid].sort())
    } finally {
      db?.close()
      await rm(directory, { recursive: true, force: true })
      vi.useRealTimers()
    }
  })

  it('reconciles persisted self_feed_rows in real SQLite on v2 edit/delete receipt so offline reopen cannot resurface stale v1 while preserving restored v3 (R7-001)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const directory = await mkdtemp(join(tmpdir(), 'arkme-r7-self-feed-reconcile-'))
    let db: ArkmeLocalDatabase | undefined
    try {
      const t0 = 1_700_000_000_000
      const t10 = t0 + 10 * 60 * 1000
      const editedUid = '88888888-8888-4888-8888-888888888881'
      const deletedUid = '88888888-8888-4888-8888-888888888882'
      const restoredUid = '88888888-8888-4888-8888-888888888883'
      const sessions: ArkmeSessionStore = {
        async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
        async write() {}, async delete() {},
      }
      db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
      const baseItem = (uid: string, text: string, version: number) => ({
        itemUid: uid, title: '', textContent: text, textFormat: 'plain' as const,
        sendAtMillis: t0, senderName: '我', isMe: true, status: 1, version, recordVersion: version,
      })

      // Seed both pending_writes AND persisted self_feed_rows (v1 for edited/deleted, already-restored v3 for restoredUid).
      await db.putPending(42, { recordUid: editedUid, textContent: '旧v1待编辑正文', createdAtMillis: t0, sendAtMillis: t0, attempts: 1 })
      await db.putPending(42, { recordUid: deletedUid, textContent: '旧v1待删除正文', createdAtMillis: t0, sendAtMillis: t0, attempts: 1 })
      await db.putPending(42, { recordUid: restoredUid, textContent: '旧v1已恢复正文', createdAtMillis: t0, sendAtMillis: t0, attempts: 1 })
      const seedTicket = db.selfFeed.reserve('test', 42)
      expect(db.selfFeed.commit('test', 42, seedTicket, undefined, {
        items: [
          baseItem(editedUid, '磁盘旧v1待编辑正文', 1),
          baseItem(deletedUid, '磁盘旧v1待删除正文', 1),
          baseItem(restoredUid, '回收站恢复后的磁盘v3正文', 3),
        ],
        hasMore: false,
      })).toBe(true)

      // Start an older read flight BEFORE reconciliation to ensure stale in-flight commits are invalidated.
      const staleReadTicket = db.selfFeed.reserve('test', 42)

      const fetchImpl = vi.fn(async (input, init) => {
        const path = new URL(String(input)).pathname
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        const uid = String(body.record_uid)
        if (path === '/api/v1/records/receipt/get') {
          if (uid === editedUid) {
            return new Response(JSON.stringify({
              code: 0,
              data: { record_uid: uid, revision_uid: '', accepted: true, accepted_version: 1, accepted_at: t0, record_exists: true, record_status: 1, current_version: 2, completion_status: 'completed' },
            }), { status: 200 })
          }
          return new Response(JSON.stringify({
            code: 0,
            data: { record_uid: uid, revision_uid: '', accepted: true, accepted_version: 1, accepted_at: t0, record_exists: true, record_status: 2, current_version: 2, completion_status: 'completed' },
          }), { status: 200 })
        }
        throw new Error(`unexpected ${path}`)
      }) as typeof fetch

      vi.setSystemTime(t10)
      const runtime = new ServiceRuntime(config, sessions, db, fetchImpl)
      const service = new RecordService(runtime, {} as never, {} as never)

      await expect(service.retryPending(editedUid)).resolves.toEqual({ recordUid: editedUid, status: 1, sendAtMillis: t0, recordVersion: 2, contentSuperseded: true })
      await expect(service.retryPending(deletedUid)).resolves.toEqual({ recordUid: deletedUid, status: 2, sendAtMillis: t0, recordVersion: 2, contentSuperseded: true })
      await expect(service.retryPending(restoredUid)).resolves.toEqual({ recordUid: restoredUid, status: 2, sendAtMillis: t0, recordVersion: 2, contentSuperseded: true })

      // Active v2 edits and preserved restored v3 records MUST NOT enter hiddenLocalSubset (so active
      // progressive attachment tasks remain visible/retryable), while deleted records are hidden.
      expect(db.selfFeed.hiddenLocalSubset('test', 42, [editedUid, deletedUid, restoredUid])).toEqual(new Set([deletedUid]))

      // Stale in-flight read ticket from before reconciliation must fail to commit stale v1 back to disk.
      expect(db.selfFeed.commit('test', 42, staleReadTicket, undefined, {
        items: [baseItem(editedUid, '迟到的旧v1正文', 1)],
        hasMore: false,
      })).toBe(false)

      // A late stale v1 write acknowledgement is also blocked by self_feed_min_versions.
      const staleAckTicket = db.selfFeed.reserve('test', 42, editedUid)
      db.selfFeed.acknowledge('test', 42, staleAckTicket, baseItem(editedUid, '迟到的本地ack旧v1', 1))
      expect(db.selfFeed.read('test', 42, undefined, 20).find(i => i.itemUid === editedUid)).toBeUndefined()

      // Even a brand-new read ticket returning stale v1 (or deleted v2) is blocked by self_feed_min_versions/self_feed_deletions;
      // authoritative v2 (for edit) and restored v3 (for delete) are accepted.
      const staleFreshTicket = db.selfFeed.reserve('test', 42)
      expect(db.selfFeed.commit('test', 42, staleFreshTicket, undefined, {
        items: [baseItem(editedUid, '再次返回的旧v1', 1)],
        hasMore: false,
      })).toBe(false)
      const staleDeletedTicket = db.selfFeed.reserve('test', 42)
      expect(db.selfFeed.commit('test', 42, staleDeletedTicket, undefined, {
        items: [baseItem(deletedUid, '删除前的v2', 2)],
        hasMore: false,
      })).toBe(false)
      const staleRestoredTicket = db.selfFeed.reserve('test', 42)
      expect(db.selfFeed.commit('test', 42, staleRestoredTicket, undefined, {
        items: [baseItem(restoredUid, '旧v2不能覆盖v3', 2)],
        hasMore: false,
      })).toBe(false)

      // Simulate offline reopen after remote refresh failure: reopen SQLite from disk!
      db.close()
      db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
      const offlineItems = db.selfFeed.read('test', 42, undefined, 20)
      expect(offlineItems.map(i => [i.itemUid, i.textContent, i.recordVersion])).toEqual([
        [restoredUid, '回收站恢复后的磁盘v3正文', 3],
      ])

      // Later authoritative v2 edit & v3 restored commits succeed cleanly while retaining version floors
      // so higher-ticket stale reads started before edit/restore still cannot overwrite disk rows (R8-001).
      const lowTicket1 = db.selfFeed.reserve('test', 42)
      const lowTicket2 = db.selfFeed.reserve('test', 42)
      const highStaleTicket = db.selfFeed.reserve('test', 42)
      expect(db.selfFeed.commit('test', 42, lowTicket1, undefined, {
        items: [
          baseItem(editedUid, '权威新版v2正文', 2),
          baseItem(deletedUid, '回收站恢复后的v3正文', 3),
          baseItem(restoredUid, '回收站恢复后的磁盘v3正文', 3),
        ],
        hasMore: false,
      })).toBe(true)
      // Re-running reconciliation when v2/v3 is already cached keeps version floors intact.
      db.selfFeed.reconcileSupersededReceipt('test', 42, editedUid, 1, 2)
      db.selfFeed.reconcileSupersededReceipt('test', 42, deletedUid, 2, 2)
      expect(db.selfFeed.commit('test', 42, lowTicket2, undefined, {
        items: [
          baseItem(editedUid, '权威新版v2正文', 2),
          baseItem(deletedUid, '回收站恢复后的v3正文', 3),
          baseItem(restoredUid, '回收站恢复后的磁盘v3正文', 3),
        ],
        hasMore: false,
      })).toBe(true)
      // Higher-ticket late reads carrying stale v1 (edited) or pre-delete v2 (restored) MUST be rejected.
      expect(db.selfFeed.commit('test', 42, highStaleTicket, undefined, {
        items: [baseItem(editedUid, '高票号迟到的旧v1正文', 1)],
        hasMore: false,
      })).toBe(false)
      const highStaleRestoredTicket = db.selfFeed.reserve('test', 42)
      expect(db.selfFeed.commit('test', 42, highStaleRestoredTicket, undefined, {
        items: [baseItem(deletedUid, '高票号迟到的删除前v2正文', 2)],
        hasMore: false,
      })).toBe(false)

      // Reopen SQLite from disk again to prove v2 & restored v3 survive interleaved high-ticket stale reads.
      db.close()
      db = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
      expect(db.selfFeed.read('test', 42, undefined, 20).map(i => [i.itemUid, i.textContent, i.recordVersion]).sort()).toEqual([
        [editedUid, '权威新版v2正文', 2],
        [deletedUid, '回收站恢复后的v3正文', 3],
        [restoredUid, '回收站恢复后的磁盘v3正文', 3],
      ].sort())
    } finally {
      db?.close()
      await rm(directory, { recursive: true, force: true })
      vi.useRealTimers()
    }
  })

  it('keeps an accepted record synced when post-commit tag projection sync fails', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let pending: ArkmePendingWrite[] = []
    const stateStore = {
      async putPending(_userId: number, item: ArkmePendingWrite) { pending = [structuredClone(item)] },
      async listPending() { return structuredClone(pending) },
      async markAttempt() { throw new Error('accepted record must not be marked failed') },
      async markSynced(_userId: number, recordUid: string) { pending = pending.filter(item => item.recordUid !== recordUid) },
    } as StateStore
    const fetchImpl = vi.fn(async (input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      if (String(input).endsWith('/api/v1/records/tags/set')) {
        return new Response(JSON.stringify({ code: 500, message: 'projection unavailable' }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 0, data: { record_uid: body.record_uid, status: 1 } }), { status: 200 })
    }) as typeof fetch
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const service = new RecordService(
      new ServiceRuntime(config, sessions, stateStore, fetchImpl),
      {} as MediaService,
      { async openSourceRef() { throw new Error('unexpected') } },
    )
    const recordUid = 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b'

    await expect(service.createTextForConversation(recordUid, '#项目')).resolves.toEqual({
      recordUid, status: 1, sendAtMillis: expect.any(Number), localState: 'synced',
    })
    expect(pending).toEqual([])
    expect(warn).toHaveBeenCalledWith(
      'dsh-arkme: record tag post-commit sync failed',
      'projection unavailable',
    )
  })

  it('does not create a pending record under a different current account', async () => {
    const putPending = vi.fn()
    const service = new RecordService({
      config: { maxTextLength: 20_000 },
      requireSession: async () => ({ userId: 43, accessToken: 'access', refreshToken: 'refresh' }),
      stateStore: { putPending },
    } as never, {} as never, {} as never)

    await expect(service.createTextForConversation(
      'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      '账号 A 的输入',
      { expectedUserId: 42 },
    )).rejects.toMatchObject({ code: 'file-account-changed' })
    expect(putPending).not.toHaveBeenCalled()
  })

  it('reads and caches the self-record summary', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let cached: unknown
    const stateStore = { async cacheSummary(_userId: number, summary: unknown) { cached = summary } } as StateStore
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 0, data: {
      record_count: 3, words_count: 120, total_sec: 45,
    } }), { status: 200 })) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, stateStore, fetchImpl)
    const profile = new ProfileService(runtime)
    const media = new MediaService(runtime, profile, {
      async openWorldImageRef() { throw new Error('unexpected') },
    }, { recordUid() { return '' } })
    const service = new RecordService(runtime, media, {
      async openSourceRef() { throw new Error('unexpected') },
    })

    await expect(service.summary()).resolves.toEqual({ recordCount: 3, wordsCount: 120, totalSec: 45 })
    expect(cached).toEqual({ recordCount: 3, wordsCount: 120, totalSec: 45 })
  })

  it('lists hashtag candidates with their usage counts', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let requestedUrl = ''
    let requestBody: Record<string, unknown> = {}
    const fetchImpl = vi.fn(async (input, init) => {
      requestedUrl = String(input)
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response(JSON.stringify({ code: 0, data: { items: [{
        normalized_tag: 'project', tag_text: 'Project', record_count: 7,
        latest_record_uid: 'record-1', latest_send_at: 1_700_000_000_000,
      }] } }), { status: 200 })
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const service = new RecordService(runtime, {} as MediaService, {
      async openSourceRef() { throw new Error('unexpected') },
    })

    await expect(service.listTags(100)).resolves.toEqual({ items: [{
      normalizedTag: 'project', tagText: 'Project', recordCount: 7,
      latestRecordUid: 'record-1', latestSendAtMillis: 1_700_000_000_000,
    }] })
    expect(requestedUrl).toBe('https://record.test/api/v1/records/tags/list')
    expect(requestBody).toEqual({ limit: 100 })
  })

  it('sends tag search and pagination to the server and preserves page metadata', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let requestBody: unknown
    const fetchImpl = vi.fn(async (_input, init) => {
      requestBody = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: true, next_cursor: 'next-page' } }), { status: 200 })
    }) as typeof fetch
    const service = new RecordService(new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl), {} as MediaService, {
      async openSourceRef() { throw new Error('unexpected') },
    })
    await expect(service.listTags({ query: '项目', limit: 20, cursor: 'previous-page' })).resolves.toEqual({ items: [], hasMore: true, nextCursor: 'next-page' })
    expect(requestBody).toEqual({ query: '项目', limit: 20, cursor: 'previous-page' })
  })

  it('creates a canonical Record whose file assets stay in content_payload media refs', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let requestBody: Record<string, unknown> | undefined
    const fetchImpl = vi.fn(async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response(JSON.stringify({ code: 0, data: { record_uid: requestBody.record_uid, status: 1 } }), { status: 200 })
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const profile = new ProfileService(runtime)
    const media = new MediaService(runtime, profile, {
      async openWorldImageRef() { throw new Error('unexpected') },
    }, { recordUid() { return '' } })
    const service = new RecordService(runtime, media, {
      async openSourceRef() { throw new Error('unexpected') },
    }, undefined, undefined, undefined, undefined,
    async () => ({ avatar: 'file_asset://historical_avatar_42', nickname: '当时的昵称' }))

    await expect(service.createFileAssetsForConversation(
      'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      '图片正文',
      [{ fileAssetUid: 'asset-12345678', fileName: 'a.png', mimeType: 'image/png', size: 128, fileKind: 1 }],
    )).resolves.toEqual({ recordUid: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b', status: 1 })
    expect(requestBody).toEqual({
      record_uid: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      template_kind: 2,
      display_kind: 0,
      title: '',
      text_content: '图片正文',
      sender_snapshot: { avatar: 'file_asset://historical_avatar_42', nickname: '当时的昵称' },
      content_payload: {
        payload_kind: 2,
        schema_version: 1,
        text_state: 1,
        media_refs: [{
          file_asset_uid: 'asset-12345678', content_file_role: 1, render_role: 1,
          sort_order: 0, file_name: 'a.png',
        }],
      },
      send_at: expect.any(Number),
    })
    expect(requestBody).not.toHaveProperty('file_assets')
  })

  it('creates a durable record extension with the desktop endpoint and parent edge', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let requestPath = ''
    let requestBody: Record<string, unknown> | undefined
    const fetchImpl = vi.fn(async (input, init) => {
      requestPath = String(input)
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response(JSON.stringify({ code: 0, data: {
        record_uid: requestBody.record_uid,
        record_status: 1,
        edge_uid: 'edge-extension-1',
        parent_record_uid: requestBody.parent_record_uid,
        root_record_uid: requestBody.parent_record_uid,
        edge_status: 1,
      } }), { status: 200 })
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const service = new RecordService(runtime, {} as MediaService, {
      async openSourceRef() { throw new Error('unexpected') },
    }, undefined, undefined, undefined, undefined,
    async () => ({ avatar: 'file_asset://historical_avatar_42', nickname: '当时的昵称' }))
    const childRecordUid = 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b'

    await expect(service.createExtensionForConversation(
      'parent-record-1',
      childRecordUid,
      '附件延展',
      [{ fileAssetUid: 'asset-12345678', fileName: 'a.png', mimeType: 'image/png', size: 128, fileKind: 1 }],
    )).resolves.toEqual({ recordUid: childRecordUid, status: 1, localState: 'synced' })
    expect(requestPath).toBe('https://record.test/api/v1/records/extensions/create')
    expect(requestBody).toEqual({
      parent_record_uid: 'parent-record-1',
      record_uid: childRecordUid,
      template_kind: 2,
      title: '',
      text_content: '附件延展',
      sender_snapshot: { avatar: 'file_asset://historical_avatar_42', nickname: '当时的昵称' },
      content_payload: {
        payload_kind: 2,
        schema_version: 1,
        text_state: 1,
        media_refs: [{
          file_asset_uid: 'asset-12345678', content_file_role: 1, render_role: 1, sort_order: 0,
          file_name: 'a.png', file_kind: 1, mime_type: 'image/png', size: 128,
        }],
      },
      send_at: expect.any(Number),
    })
  })

  it('creates a DSH Agent input Record through the fixed-source route', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let requestPath = ''
    let requestBody: Record<string, unknown> | undefined
    const fetchImpl = vi.fn(async (input, init) => {
      requestPath = String(input)
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response(JSON.stringify({ code: 0, data: { record_uid: requestBody.record_uid, status: 1 } }), { status: 200 })
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const profile = new ProfileService(runtime)
    const media = new MediaService(runtime, profile, {
      async openWorldImageRef() { throw new Error('unexpected') },
    }, { recordUid() { return '' } })
    const service = new RecordService(runtime, media, {
      async openSourceRef() { throw new Error('unexpected') },
    })

    await expect(service.createDSHAgentInputText(
      'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      '用户在 DSH 的输入',
      1713830400000,
    )).resolves.toEqual({ recordUid: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b', status: 1 })
    expect(requestPath).toBe('https://record.test/api/v1/records/dsh-agent-input/create')
    expect(requestBody).toEqual({
      record_uid: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      template_kind: 1,
      title: '',
      text_content: '用户在 DSH 的输入',
      send_at: 1713830400000,
    })
    expect(requestBody).not.toHaveProperty('creation_source')
  })

  it('excludes DSH Agent input records from the default category page', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let cachedPage: unknown
    const stateStore = {
      async cachePage(_userId: number, page: unknown) { cachedPage = page },
    } as StateStore
    const fetchImpl = vi.fn(async (url) => new Response(JSON.stringify({ code: 0, data:
      String(url).endsWith('/api/v1/records/privacy/visibility-snapshot') ? { items: [], has_more: false } : {
      items: [{
        record_uid: 'dsh-input-1',
        send_at: 200,
        record_core: {
          record_uid: 'dsh-input-1',
          title: '',
          text_content: '不应出现在默认分类',
          template_kind: 1,
          status: 1,
          version: 1,
          creation_source: 3,
          send_at: 200,
        },
      }, {
        record_uid: 'normal-1',
        send_at: 190,
        record_core: {
          record_uid: 'normal-1',
          title: '',
          text_content: '普通发给自己',
          template_kind: 1,
          status: 1,
          version: 1,
          creation_source: 0,
          send_at: 190,
        },
      }],
      has_more: false,
    } }), { status: 200 })) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, stateStore, fetchImpl)
    const profile = new ProfileService(runtime)
    const media = new MediaService(runtime, profile, {
      async openWorldImageRef() { throw new Error('unexpected') },
    }, { recordUid() { return '' } })
    const service = new RecordService(runtime, media, {
      async openSourceRef() { throw new Error('unexpected') },
    })

    await expect(service.list(30)).resolves.toMatchObject({
      items: [{ recordUid: 'normal-1', textContent: '普通发给自己' }],
      hasMore: false,
    })
    expect(cachedPage).toMatchObject({
      items: [{ recordUid: 'normal-1' }],
      hasMore: false,
    })
  })

  it('backfills default category pages after filtering DSH Agent input records', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const requestBodies: Record<string, unknown>[] = []
    const fetchImpl = vi.fn(async (input, init) => {
      if (String(input).endsWith('/api/v1/records/privacy/visibility-snapshot')) {
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      requestBodies.push(body)
      const firstPage = body.cursor_record_uid === undefined
      if (firstPage) return new Response(JSON.stringify({ code: 0, data: {
        items: [{
          record_uid: 'dsh-input-1',
          send_at: 200,
          record_core: {
            record_uid: 'dsh-input-1',
            title: '',
            text_content: '被过滤',
            template_kind: 1,
            status: 1,
            version: 1,
            creation_source: 3,
            send_at: 200,
          },
        }],
        has_more: true,
        next_cursor_send_at: 200,
        next_cursor_record_uid: 'dsh-input-1',
      } }), { status: 200 })
      return new Response(JSON.stringify({ code: 0, data: {
        items: [{
          record_uid: 'normal-2',
          send_at: 190,
          record_core: {
            record_uid: 'normal-2',
            title: '',
            text_content: '补拉出来的普通内容',
            template_kind: 1,
            status: 1,
            version: 1,
            send_at: 190,
          },
        }],
        has_more: false,
      } }), { status: 200 })
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {
      async cachePage() {},
    } as StateStore, fetchImpl)
    const profile = new ProfileService(runtime)
    const media = new MediaService(runtime, profile, {
      async openWorldImageRef() { throw new Error('unexpected') },
    }, { recordUid() { return '' } })
    const service = new RecordService(runtime, media, {
      async openSourceRef() { throw new Error('unexpected') },
    })

    await expect(service.list(1)).resolves.toMatchObject({
      items: [{ recordUid: 'normal-2', textContent: '补拉出来的普通内容' }],
      hasMore: false,
    })
    expect(requestBodies).toEqual([
      { limit: 1 },
      { limit: 1, cursor_send_at: 200, cursor_record_uid: 'dsh-input-1' },
    ])
  })

  it('identifies DSH Agent input from record core creation source', () => {
    const runtime = new ServiceRuntime(config, {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }, {} as StateStore, vi.fn<typeof fetch>())
    const profile = new ProfileService(runtime)
    const media = new MediaService(runtime, profile, {
      async openWorldImageRef() { throw new Error('unexpected') },
    }, { recordUid() { return '' } })
    const service = new RecordService(runtime, media, {
      async openSourceRef() { throw new Error('unexpected') },
    })

    expect(service.isDSHAgentInput({
      record_core: { record_uid: 'dsh-input-1', creation_source: '3' },
    })).toBe(true)
    expect(service.isDSHAgentInput({
      record_core: { record_uid: 'agent-1', creation_source: 1 },
    })).toBe(false)
  })

  it('rejects invalid file-asset records before making a Record request', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const fetchImpl = vi.fn<typeof fetch>()
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const profile = new ProfileService(runtime)
    const media = new MediaService(runtime, profile, {
      async openWorldImageRef() { throw new Error('unexpected') },
    }, { recordUid() { return '' } })
    const service = new RecordService(runtime, media, {
      async openSourceRef() { throw new Error('unexpected') },
    })

    await expect(service.createFileAssetsForConversation(
      'ccfe56ca-4d7a-4c95-b383-fce1c65a635b', '', [],
    )).rejects.toMatchObject({ code: 'record-file-assets-invalid' })
    await expect(service.createFileAssetsForConversation(
      'ccfe56ca-4d7a-4c95-b383-fce1c65a635b', '正文',
      [{ fileAssetUid: 'bad', fileName: 'a.png', mimeType: 'image/png', size: 128, fileKind: 1 }],
    )).rejects.toMatchObject({ code: 'record-file-asset-invalid' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

it('does not cancel a concurrent authorized write when a DSH user input is persisted', async () => {
  const sessions: ArkmeSessionStore = {
    async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
    async write() {}, async delete() {},
  }
  const runtime = new ServiceRuntime(config, sessions, {} as StateStore, async () => new Response(JSON.stringify({ code: 0, data: { record_uid: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b', status: 1 } })))
  const service = new RecordService(runtime, {} as MediaService, {} as never)
  let entered!: () => void, finish!: () => void, writeSignal!: AbortSignal
  const started = new Promise<void>(resolve => { entered = resolve })
  const held = new Promise<void>(resolve => { finish = resolve })
  const pending = runtime.requestCoordinator.run({ scope: 'user:42', lane: 'write', service: 'chat', operation: async signal => {
    writeSignal = signal; entered(); await held; return 'confirmed'
  } }).then(value => ({ value }), error => ({ error }))
  try {
    await started
    await service.createDSHAgentInputText('ccfe56ca-4d7a-4c95-b383-fce1c65a635b', '确认本次词频任务', Date.now())
    expect(writeSignal.aborted).toBe(false)
    finish()
    expect(await pending).toEqual({ value: 'confirmed' })
  } finally { finish(); await pending; runtime.dispose() }
})

it.each([
  ['send_to_self', { topic_uid: 't', title: '当前名' }, 42, '当前名'],
  ['topic', { topic_uid: 't', title: '' }, 42, ''],
  ['send_to_self', undefined, 42, undefined],
  ['send_to_self', { topic_uid: 't', title: '私密', privacy_state: 2 }, 42, undefined],
  ['private_chat', { topic_uid: 't', title: '私人主题' }, 42, undefined],
  ['group_chat', { topic_uid: 't', title: '他人私人主题' }, 99, undefined],
])('projects only visible owned personal topics for long article export: %s %j', async (kind, topic, owner, title) => {
  const post = vi.fn(async (path: string) => path.endsWith('/metadata') ? { topic_core: { topic_uid: 't', kind: 1, privacy_state: 1, show_in_home: true } } : ({ record_core: { record_uid: 'r', template_kind: 8, owner_user_id: owner,
    origin_container_ref: 't', status: 1, title: '长文', text_content: '正文', content_payload: {} }, topic_core: topic }))
  const service = new RecordService({ requireSession: async () => ({ userId: 42 }), authenticatedPost: post, stateStore: {} } as never, { richContentBlocks: () => [], recordMediaUnavailable: () => false } as never,
    { openSourceRef: async () => ({ kind, ownerRef: 't' }), topicHierarchyKey: async () => 'opaque-topic' } as never)
  const detail = await service.longArticleDetail('source', 'r')
  expect(detail.actionItem?.selfTopic).toEqual(title === undefined ? undefined : { topicHierarchyKey: 'opaque-topic', title })
  expect(post).toHaveBeenCalledTimes(title === undefined ? 1 : 2)
})
