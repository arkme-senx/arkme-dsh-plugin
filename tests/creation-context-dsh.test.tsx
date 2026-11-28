import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildDelegatedCreationSource,
  buildFallbackCreationContext,
  DELEGATED_CREATION_MAX_BYTES,
  extractDesktopCreationSnapshot,
  isBareOperationalAck,
  resolveDesktopCreationContext,
  type CreationContext,
} from '../src/creation-context.js'
import { registerModelHubTools } from '../src/model-hub-tools.js'
import {
  sanitizeCreationContextForViewer,
  sanitizeStickerPackDetailResponse,
  sanitizeWorkshopLaunchPayload,
  type StickerPackDetailResponse,
} from '../src/sticker-pack-contract.js'
import { createArkmeArkoAskToolDefinition } from '../src/tools/business/arko/index.js'
import { registerArkmeMiniAppTools } from '../src/tools/miniapps/index.js'

const { callArkmeMock } = vi.hoisted(() => ({
  callArkmeMock: vi.fn(),
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: callArkmeMock,
}))

import { ArkmeCreationProvenanceCard } from '../src/client/ArkmeCreationProvenanceCard.js'
import { ArkmeStickerDetailModal } from '../src/client/ArkmeStickerDetailModal.js'

function makeFakeAgent(events: unknown[], opts?: { id?: string; cwd?: string }) {
  return {
    id: opts?.id ?? 'dsh-agent-1',
    session: {
      id: opts?.id ?? 'dsh-sess-1',
      header: {
        id: opts?.id ?? 'dsh-sess-1',
        ...(opts?.cwd ? { cwd: opts.cwd } : {}),
      },
      snapshotEvents: () => events,
    },
  }
}

describe('creation-context DSH extraction & delegated source', () => {
  it('extracts only genuine human messages verbatim with timestamps & assistant briefs, ignoring system/compaction events', () => {
    const agent = makeFakeAgent([
      { seq: 1, type: 'user/message', time: 1764000001000, data: { source: { kind: 'system' }, content: 'system bootstrap' } },
      { seq: 2, type: 'user/message', time: 1764000002000, data: { source: { kind: 'user' }, compaction: true, content: 'compacted summary' } },
      { seq: 3, type: 'user/message', time: 1764000003000, data: { id: 'u-1', source: { kind: 'user' }, content: '第一行：帮我做一个咖啡记录小程序\n第二行：支持记录浓缩与拿铁' } },
      { seq: 4, type: 'assistant/message', time: 1764000004000, data: { message: { content: '好的，已经先帮你搭好框架了。' } } },
      { seq: 5, type: 'user/message', time: 1764000005000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '把图表改成深色主题' }] } },
    ])

    const snap = extractDesktopCreationSnapshot(agent)
    expect(snap.conversationId).toBe('dsh-sess-1')
    expect(snap.anchorMessageId).toBe('seq:5')
    expect(snap.candidates).toHaveLength(2)
    expect(snap.candidates[0]).toMatchObject({
      message_id: 'u-1',
      sent_at_ms: 1764000003000,
      content: '第一行：帮我做一个咖啡记录小程序\n第二行：支持记录浓缩与拿铁',
      assistant_brief: '好的，已经先帮你搭好框架了。',
    })
    expect(snap.candidates[1]).toMatchObject({
      message_id: 'seq:5',
      sent_at_ms: 1764000005000,
      content: '把图表改成深色主题',
    })
  })

  it('skips bare operational acks during local fallback and falls back cleanly on extractor errors', async () => {
    expect(isBareOperationalAck('确认！')).toBe(true)
    expect(isBareOperationalAck('OK')).toBe(true)
    expect(isBareOperationalAck('加一个深色模式开关')).toBe(false)

    const agent = makeFakeAgent([
      { seq: 1, type: 'user/message', time: 1764000001000, data: { source: { kind: 'user' }, content: '帮我写一首深夜写代码听的 Lo-Fi 纯音乐' } },
      { seq: 2, type: 'user/message', time: 1764000002000, data: { source: { kind: 'user' }, content: '确认' } },
    ])

    const fb = buildFallbackCreationContext({
      conversationId: 'dsh-sess-1',
      candidates: extractDesktopCreationSnapshot(agent).candidates,
    })
    expect(fb?.extraction_status).toBe('fallback_single_turn')
    expect(fb?.messages).toHaveLength(1)
    expect(fb?.messages[0]?.content).toBe('帮我写一首深夜写代码听的 Lo-Fi 纯音乐')

    const resolved = await resolveDesktopCreationContext({
      agent,
      workKind: 'music',
      extract: async () => { throw new Error('network down') },
    })
    expect(resolved.originContext.source_surface).toBe('desktop_dsh')
    expect(resolved.originContext.prompt_summary).toBe('帮我写一首深夜写代码听的 Lo-Fi 纯音乐')
    expect(resolved.creationContext?.extraction_status).toBe('fallback_single_turn')
    expect(resolved.creationContext?.messages[0]?.content).toBe('帮我写一首深夜写代码听的 Lo-Fi 纯音乐')
  })

  it('preserves explicit empty structured creation_context from extractor without overriding show_public via fallback', async () => {
    const agent = makeFakeAgent([
      { seq: 1, type: 'user/message', time: 1764000001000, data: { source: { kind: 'user' }, content: '一段不想被自动公开的私聊内容' } },
    ], { id: 'dsh-empty-extract' })

    const resolved = await resolveDesktopCreationContext({
      agent,
      workKind: 'miniapp',
      extract: async () => ({
        creation_context: {
          schema_version: 1,
          extraction_status: 'empty',
          source_surface: 'desktop_dsh',
          conversation_id: 'dsh-empty-extract',
          show_public: false,
          messages: [],
        },
        used_llm: true,
      }),
    })

    expect(resolved.creationContext).toEqual({
      schema_version: 1,
      extraction_status: 'empty',
      source_surface: 'desktop_dsh',
      conversation_id: 'dsh-empty-extract',
      show_public: false,
      messages: [],
    })
  })

  it('trims oldest candidates in buildDelegatedCreationSource to stay within 48 KiB wire budget', () => {
    const big = '甲'.repeat(1400)
    const events = Array.from({ length: 35 }, (_, idx) => ({
      seq: idx + 1,
      type: 'user/message',
      time: 1764000000000 + idx * 1000,
      data: { source: { kind: 'user' }, content: `${big}-${idx}` },
    }))
    const delegated = buildDelegatedCreationSource(makeFakeAgent(events))
    expect(delegated).toBeDefined()
    expect(delegated!.source_surface).toBe('desktop_dsh')
    const byteLen = new TextEncoder().encode(JSON.stringify(delegated)).length
    expect(byteLen).toBeLessThanOrEqual(DELEGATED_CREATION_MAX_BYTES)
    expect(delegated!.candidate_messages[delegated!.candidate_messages.length - 1]?.message_id).toBe('seq:35')
  })
})

describe('DSH tools integration: miniapp, music persist-job, and delegated arkme_arko_ask', () => {
  it('arkme_arko_ask forwards delegatedCreationSource from local DSH session', async () => {
    const arkoAsk = vi.fn().mockResolvedValue({
      sessionId: 88,
      userMsgId: 101,
      assistantMsgId: 102,
      runUid: 'run-1',
      text: '已提交表情包工坊任务',
      reasoning: '',
      status: 'completed',
      terminal: true,
      timedOut: false,
      createdRecordUids: [],
    })
    const tool = createArkmeArkoAskToolDefinition({ arkoAsk } as never)
    const agent = makeFakeAgent([
      { seq: 1, type: 'user/message', time: 1764000001000, data: { source: { kind: 'user' }, content: '帮我做一套柴犬打工人表情包，要可爱一点' } },
      { seq: 2, type: 'assistant/message', time: 1764000002000, data: { message: { content: '好的，我委托云端表情包工坊来制作' } } },
    ], { id: 'dsh-sticker-sess' })

    await (tool as unknown as { execute: (args: unknown, exec: unknown) => Promise<string> }).execute(
      { text: '请帮用户制作一套可爱柴犬打工人表情包' },
      { agent, callId: 'call-arko-1', signal: new AbortController().signal },
    )

    expect(arkoAsk).toHaveBeenCalledTimes(1)
    const opts = arkoAsk.mock.calls[0]?.[1]
    expect(opts.delegatedCreationSource).toMatchObject({
      source_surface: 'desktop_dsh',
      conversation_id: 'dsh-sticker-sess',
      anchor_message_id: 'seq:1',
    })
    expect(opts.delegatedCreationSource.candidate_messages[0]?.content).toBe('帮我做一套柴犬打工人表情包，要可爱一点')
  })

  it('arkme_generate_music extracts DSH creation_context and persists MusicWork on sync & async completions', async () => {
    const tools = new Map<string, { execute: (args: unknown, exec: unknown) => Promise<string> }>()
    const fakeCtx = {
      tools: {
        register: (def: { name: string; execute: (args: unknown, exec: unknown) => Promise<string> }) => {
          tools.set(def.name, def)
        },
      },
    }
    const extractedCC: CreationContext = {
      schema_version: 1,
      extraction_status: 'ready',
      source_surface: 'desktop_dsh',
      conversation_id: 'dsh-music-1',
      show_public: true,
      messages: [
        { message_id: 'seq:1', sent_at_ms: 1764000001000, content: '写一首雨夜电台 City Pop', intent_kind: 'create', selected: true },
      ],
    }
    const executeModelHubMedia = vi.fn().mockResolvedValue({
      status: 'succeeded',
      async: false,
      job: {
        job_uid: 'mhub_sync_1',
        action: 'generate_music',
        status: 'succeeded',
        output_assets: [{ asset_ref: 'file-asset://fa_1', url: 'https://cdn.example/1.mp3', mime_type: 'audio/mpeg' }],
      },
    })
    const queryModelHubMediaJobs = vi.fn().mockResolvedValue({
      job: {
        job_uid: 'mhub_async_2',
        action: 'generate_music',
        status: 'succeeded',
        output_assets: [{ asset_ref: 'file-asset://fa_2', url: 'https://cdn.example/2.mp3', mime_type: 'audio/mpeg' }],
      },
    })
    const extractCreationContext = vi.fn().mockResolvedValue({ creation_context: extractedCC, used_llm: true })
    const persistMusicWorkFromJob = vi.fn().mockImplementation(async (input: { job_uid: string; title?: string }) => ({
      work: {
        work_id: `mw_${input.job_uid}`,
        title: input.title || '雨夜电台',
        creation_context: extractedCC,
      },
    }))

    registerModelHubTools(fakeCtx as never, {
      executeModelHubMedia,
      queryModelHubMediaJobs,
      extractCreationContext,
      persistMusicWorkFromJob,
    })

    const agent = makeFakeAgent([
      { seq: 1, type: 'user/message', time: 1764000001000, data: { source: { kind: 'user' }, content: '写一首雨夜电台 City Pop' } },
    ], { id: 'dsh-music-1' })

    const rawSync = await tools.get('arkme_generate_music')!.execute(
      { prompt: 'rainy city pop synth', title: '雨夜电台', style: 'City Pop' },
      { agent, callId: 'call-music-1', signal: new AbortController().signal },
    )
    const parsedSync = JSON.parse(rawSync)
    expect(executeModelHubMedia.mock.calls[0]?.[1]).toMatchObject({
      action: 'generate_music',
      title: '雨夜电台',
      creation_context: extractedCC,
    })
    expect(persistMusicWorkFromJob).toHaveBeenCalledWith(
      expect.objectContaining({ job_uid: 'mhub_sync_1', title: '雨夜电台', creation_context: extractedCC }),
      expect.anything(),
    )
    expect(parsedSync.music_work.work_id).toBe('mw_mhub_sync_1')
    expect(parsedSync.markdown_preview).toContain('arkme://music-work/mw_mhub_sync_1')

    // Async poll calls persistMusicWorkFromJob ONLY with job_uid (never polling turn text).
    const rawAsync = await tools.get('arkme_media_job_status')!.execute(
      { job_uid: 'mhub_async_2' },
      { agent, callId: 'call-poll-1', signal: new AbortController().signal },
    )
    const parsedAsync = JSON.parse(rawAsync)
    expect(persistMusicWorkFromJob).toHaveBeenLastCalledWith(
      { job_uid: 'mhub_async_2' },
      expect.anything(),
    )
    expect(parsedAsync.music_work.work_id).toBe('mw_mhub_async_2')
  })

  it('arkme_miniapp_publish attaches extracted creation_context and preserves verbatim user prompt over LLM prompt_summary', async () => {
    const tmpRoot = mkdtempSync(path.join(tmpdir(), 'dsh-miniapp-cc-'))
    try {
      const distDir = path.join(tmpRoot, 'dist')
      const { mkdirSync } = await import('node:fs')
      mkdirSync(distDir, { recursive: true })
      const png1x1 = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      )
      writeFileSync(path.join(distDir, 'icon.png'), png1x1)
      writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body><div id="app"></div></body></html>')
      writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '咖啡记录',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '记录每日咖啡因摄入',
        entry: 'index.html',
        icon: 'icon.png',
        storage: { schema_version: 1 },
        permissions: [],
        allowed_external_urls: [],
      }))

      const tools = new Map<string, { execute: (args: unknown, exec: unknown) => Promise<string> }>()
      const fakeCtx = {
        systemPrompt: { section: vi.fn() },
        tools: {
          register: (def: { name: string; execute: (args: unknown, exec: unknown) => Promise<string> }) => {
            tools.set(def.name, def)
          },
        },
      }
      const postCalls: Array<{ path: string; body: Record<string, unknown> }> = []
      const post = vi.fn().mockImplementation(async (endpoint: string, body: Record<string, unknown>) => {
        postCalls.push({ path: endpoint, body })
        if (endpoint === '/api/v1/extensions/publish-session/create') {
          return {
            publish_session_id: 'ps-1',
            extension_id: 'mp-0123456789abcdef0123456789abcdef',
            version: '1.0.0',
            upload_url: 'https://upload.example/put',
          }
        }
        return { status: 'published', extension_id: 'mp-0123456789abcdef0123456789abcdef', version: '1.0.0' }
      })
      const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
      const extractedCC: CreationContext = {
        schema_version: 1,
        extraction_status: 'ready',
        source_surface: 'desktop_dsh',
        conversation_id: 'dsh-ma-1',
        show_public: true,
        messages: [
          { message_id: 'seq:1', sent_at_ms: 1764000001000, content: '帮我做个记录咖啡因的小程序', intent_kind: 'create', selected: true },
        ],
      }
      const extractCreationContext = vi.fn().mockResolvedValue({ creation_context: extractedCC })

      registerArkmeMiniAppTools(
        fakeCtx as never,
        post as never,
        'business',
        fakeFetch as unknown as typeof fetch,
        undefined,
        extractCreationContext,
      )

      const agent = makeFakeAgent([
        { seq: 1, type: 'user/message', time: 1764000001000, data: { source: { kind: 'user' }, content: '帮我做个记录咖啡因的小程序' } },
      ], { id: 'dsh-ma-1', cwd: tmpRoot })

      await tools.get('arkme_miniapp_publish')!.execute(
        { dist_dir: 'dist', prompt_summary: 'AI擅自总结的摘要不应覆盖原话' },
        { agent, callId: 'call-ma-1', signal: new AbortController().signal },
      )

      const createCall = postCalls.find(c => c.path === '/api/v1/extensions/publish-session/create')
      expect(createCall?.body.creation_context).toEqual(extractedCC)
      expect((createCall?.body.origin_context as Record<string, unknown>)?.prompt_summary).toBe('帮我做个记录咖啡因的小程序')
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})

describe('Sticker creation_context sanitization & unified desktop UI', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    callArkmeMock.mockReset()
  })

  afterEach(async () => {
    if (renderer !== undefined) {
      await act(async () => { renderer!.unmount() })
      renderer = undefined
    }
  })

  it('strips private metadata & unselected/hidden messages for non-authors', () => {
    const rawCC: CreationContext = {
      schema_version: 1,
      extraction_status: 'ready',
      source_surface: 'desktop_dsh',
      conversation_id: 'dsh-secret-conv',
      show_public: true,
      extracted_at_ms: 1764000099000,
      messages: [
        { message_id: 'seq:1', sent_at_ms: 1764000001000, content: '做一套柴犬表情包', intent_kind: 'create', selected: true },
        { message_id: 'seq:2', sent_at_ms: 1764000002000, content: '我的隐私电话13800138000', intent_kind: 'refine', selected: false },
      ],
    }

    const viewerCC = sanitizeCreationContextForViewer(rawCC, false)
    expect(viewerCC).toEqual({
      schema_version: 1,
      show_public: true,
      messages: [
        { sent_at_ms: 1764000001000, content: '做一套柴犬表情包', intent_kind: 'create', selected: true },
      ],
    })

    const hiddenDetail: StickerPackDetailResponse = {
      visibility_outcome: 'full',
      pack_id: 'stk-hidden',
      is_author: false,
      is_subscribed: false,
      creation_context: { ...rawCC, show_public: false },
      creation_provenance: {
        schema_version: 1,
        artifact_kind: 'arkme-sticker-pack',
        creator_user_id: 1,
        created_at: 1764000001000,
        public_recipe: { visible: true, prompt: 'SHOULD_NOT_LEAK' },
      },
      workshop_launch_payload: {
        kind: 'sticker_pack',
        lane: 'thread',
        ref_pack_id: 'stk-hidden',
        ref_pack_name: '柴犬',
        public_prompt: 'SHOULD_NOT_LEAK',
      },
    }
    const clean = sanitizeStickerPackDetailResponse(hiddenDetail)
    expect(clean.creation_context?.messages).toEqual([])
    expect(clean.creation_provenance?.public_recipe?.prompt).toBeUndefined()
    const starter = sanitizeWorkshopLaunchPayload(hiddenDetail)
    expect(starter.promptHiddenByAuthor).toBe(true)
    expect(starter.publicPrompt).toBeUndefined()
  })

  it('renders unified timeline in ArkmeCreationProvenanceCard with folding >3 items and author-only 未公开 badge', async () => {
    const cc: CreationContext = {
      schema_version: 1,
      extraction_status: 'ready',
      show_public: true,
      messages: [
        { message_id: 'm1', sent_at_ms: 1764000001000, content: '第一句发起需求', intent_kind: 'create', selected: true },
        { message_id: 'm2', sent_at_ms: 1764000002000, content: '第二句微调', intent_kind: 'refine', selected: false },
        { message_id: 'm3', sent_at_ms: 1764000003000, content: '第三句加动态', intent_kind: 'refine', selected: true },
        { message_id: 'm4', sent_at_ms: 1764000004000, content: '第四句换颜色', intent_kind: 'refine', selected: true },
      ],
    }

    await act(async () => {
      renderer = create(<ArkmeCreationProvenanceCard creationContext={cc} isAuthor />)
    })

    expect(renderer!.root.findAllByProps({ 'data-arkme-creation-context-item': '0' })).toHaveLength(1)
    expect(renderer!.root.findAllByProps({ 'data-arkme-creation-context-item': '3' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-creation-context-private-badge': 'true' })).toHaveLength(1)

    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-creation-context-expand': 'true' }).props.onClick()
    })
    expect(renderer!.root.findAllByProps({ 'data-arkme-creation-context-item': '3' })).toHaveLength(1)
  })

  it('ArkmeStickerDetailModal author publish panel renders per-message checkboxes without textarea and submits selected_context_message_ids', async () => {
    const authorDetail: StickerPackDetailResponse = {
      visibility_outcome: 'full',
      pack_id: 'stk-dsh-1',
      version: '1.0.0',
      visibility: 'private',
      status: 'active',
      is_author: true,
      is_subscribed: true,
      manifest: {
        format: 'arkme-sticker-pack',
        format_version: 1,
        name: '柴犬打工人',
        pack_mode: 'static',
        cover_sticker_id: 's1',
        cover_file_asset_uid: 'fa-1',
        white_stroke_enabled: true,
        items: [{
          sticker_id: 's1',
          item_revision: 1,
          sort_order: 0,
          caption: '加班中',
          is_animated: false,
          animation_tier: 'none',
          mime_type: 'image/webp',
          width: 512,
          height: 512,
          file_size: 1234,
          file_asset_uid: 'fa-1',
          file_sha256: 'abc',
          thumb_url: 'https://cdn.example/s1.webp',
        }],
      },
      creation_context: {
        schema_version: 1,
        extraction_status: 'ready',
        source_surface: 'desktop_dsh',
        conversation_id: 'dsh-sess-9',
        show_public: true,
        messages: [
          { message_id: 'seq:1', sent_at_ms: 1764000001000, content: '做一套柴犬打工人表情包', intent_kind: 'create', selected: true },
          { message_id: 'seq:2', sent_at_ms: 1764000002000, content: '加一句不想加班', intent_kind: 'refine', selected: true },
        ],
      },
    }

    callArkmeMock.mockImplementation(async (op: string) => {
      if (op === 'sticker-packs.detail') return authorDetail
      if (op === 'sticker-packs.derivatives.list') return { parentPackId: 'stk-dsh-1', items: [], hasMore: false, totalCount: 0 }
      if (op === 'sticker-packs.visibility.update') {
        return { pack_id: 'stk-dsh-1', visibility: 'public', review_status: 'approved', live_public_version: '1.0.0' }
      }
      throw new Error(`unexpected op: ${op}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-dsh-1" onClose={() => undefined} />)
    })

    // Open manage panel
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-author-manage-btn': 'true' }).props.onClick()
    })

    // Must NOT render any editable textarea!
    expect(renderer!.root.findAllByType('textarea')).toHaveLength(0)

    // Uncheck both messages to verify explicit empty array `[]` submission, then check only seq:1
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-creation-context-msg-checkbox': 'seq:2' }).props.onChange({ target: { checked: false } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-portrait-confirm': 'true' }).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' }).props.onClick()
    })

    const updateCall = callArkmeMock.mock.calls.find(call => call[0] === 'sticker-packs.visibility.update')
    expect(updateCall?.[1]).toMatchObject({
      pack_id: 'stk-dsh-1',
      target_visibility: 'public',
      show_creation_context: true,
      selected_context_message_ids: ['seq:1'],
      portrait_rights_confirmed: true,
    })
    expect(updateCall?.[1]).not.toHaveProperty('public_recipe_prompt')
  })

  it('rebuilds legacy public_prompt / public_recipe.prompt from selected creation_context messages so unselected private text never leaks', () => {
    const partialDetail: StickerPackDetailResponse = {
      visibility_outcome: 'full',
      pack_id: 'stk-partial',
      is_author: false,
      is_subscribed: false,
      creation_context: {
        schema_version: 1,
        extraction_status: 'ready',
        source_surface: 'desktop_dsh',
        conversation_id: 'dsh-secret',
        show_public: true,
        messages: [
          { message_id: 'seq:1', sent_at_ms: 1764000001000, content: '做一套猫猫表情包', intent_kind: 'create', selected: true },
          { message_id: 'seq:2', sent_at_ms: 1764000002000, content: '私密手机号13900001111', intent_kind: 'refine', selected: false },
        ],
      },
      creation_provenance: {
        schema_version: 1,
        artifact_kind: 'arkme-sticker-pack',
        creator_user_id: 1,
        created_at: 1764000001000,
        public_recipe: { visible: true, prompt: '做一套猫猫表情包\n私密手机号13900001111' },
      },
      workshop_launch_payload: {
        kind: 'sticker_pack',
        lane: 'thread',
        ref_pack_id: 'stk-partial',
        ref_pack_name: '猫猫',
        public_prompt: '做一套猫猫表情包\n私密手机号13900001111',
      },
    }

    const clean = sanitizeStickerPackDetailResponse(partialDetail)
    expect(clean.creation_context?.messages).toEqual([
      { sent_at_ms: 1764000001000, content: '做一套猫猫表情包', intent_kind: 'create', selected: true },
    ])
    expect(clean.creation_provenance?.public_recipe?.prompt).toBe('做一套猫猫表情包')
    expect(clean.workshop_launch_payload?.public_prompt).toBe('做一套猫猫表情包')
    expect(JSON.stringify(clean)).not.toContain('13900001111')

    const starter = sanitizeWorkshopLaunchPayload(partialDetail)
    expect(starter.publicPrompt).toBe('做一套猫猫表情包')
    expect(starter.publicPrompt).not.toContain('13900001111')
  })

  it('treats empty structured creation_context ({ show_public: false, messages: [] }) as structured contract on submit', async () => {
    const emptyStructuredDetail: StickerPackDetailResponse = {
      visibility_outcome: 'full',
      pack_id: 'stk-empty-cc',
      version: '1.0.0',
      visibility: 'private',
      status: 'active',
      is_author: true,
      is_subscribed: true,
      manifest: {
        format: 'arkme-sticker-pack',
        format_version: 1,
        name: '极简猫',
        pack_mode: 'static',
        cover_sticker_id: 's1',
        cover_file_asset_uid: 'fa-1',
        white_stroke_enabled: true,
        items: [{
          sticker_id: 's1',
          item_revision: 1,
          sort_order: 0,
          caption: '发呆',
          is_animated: false,
          animation_tier: 'none',
          mime_type: 'image/webp',
          width: 512,
          height: 512,
          file_size: 1234,
          file_asset_uid: 'fa-1',
          file_sha256: 'abc',
          thumb_url: 'https://cdn.example/s1.webp',
        }],
      },
      creation_context: {
        schema_version: 1,
        extraction_status: 'ready',
        show_public: false,
        messages: [],
      },
    }

    callArkmeMock.mockImplementation(async (op: string) => {
      if (op === 'sticker-packs.detail') return emptyStructuredDetail
      if (op === 'sticker-packs.derivatives.list') return { parentPackId: 'stk-empty-cc', items: [], hasMore: false, totalCount: 0 }
      if (op === 'sticker-packs.visibility.update') {
        return { pack_id: 'stk-empty-cc', visibility: 'public', review_status: 'approved', live_public_version: '1.0.0' }
      }
      throw new Error(`unexpected op: ${op}`)
    })

    await act(async () => {
      renderer = create(<ArkmeStickerDetailModal packId="stk-empty-cc" onClose={() => undefined} />)
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-sticker-author-manage-btn': 'true' }).props.onClick()
    })

    // Structured selector container is shown (not legacy recipe fallback), initially dimmed because show_public=false.
    const selector = renderer!.root.findByProps({ 'data-arkme-creation-context-selector': 'true' })
    expect(selector.props['data-arkme-creation-context-dimmed']).toBe('true')

    // Toggle show_creation_context ON, confirm portrait rights, and publish.
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-prompt-visible-toggle': 'true' }).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-portrait-confirm': 'true' }).props.onChange({ target: { checked: true } })
    })
    await act(async () => {
      renderer!.root.findByProps({ 'data-arkme-author-publish-btn': 'true' }).props.onClick()
    })

    const updateCall = callArkmeMock.mock.calls.find(call => call[0] === 'sticker-packs.visibility.update')
    expect(updateCall?.[1]).toMatchObject({
      pack_id: 'stk-empty-cc',
      target_visibility: 'public',
      show_creation_context: true,
      selected_context_message_ids: [],
      public_recipe_visible: true,
    })
  })
})
