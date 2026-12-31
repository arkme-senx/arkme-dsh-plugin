import { appendAssistantQuestion, recordToolResults, sessionEvents } from '../helpers/tool-session.js'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AttachmentStore, { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type {
  ImageAttachmentLimits, ImageAttachmentRef, SaveImageAttachment, StoredImageAttachment,
} from '@deepseek-ai/dsh-attachment'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { ToolCallId as CallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import type { ArkmeToolPorts } from '../../src/tools/index.js'
import type { ArkmeToolProfile } from '../../src/tools/index.js'
import type { PreparedRecordingDirectory } from '../../src/recording-directory-import.js'
import { preparedDirectory, directoryResult } from '../helpers/recording-directory.js'
import { promptForArkmeToolProfile, registerArkmeTools } from '../../src/tools/index.js'

const ports = {
  backgroundSoundPreference: async () => ({ userId: 42, found: true, enabled: true }),
  providerCapabilities: () => ({
    contractVersion: 1,
    provider: '@senguoyun/dsh-arkme',
    sdk: '@senguoyun/dsh-arkme/sdk',
    environment: 'test',
    features: {
      authStatus: true, cachedSnapshot: true, remoteRefresh: true, search: true,
      createText: true, retryOutbox: true, revisionPolling: true, userProfile: true,
      imageRead: true, sourceDirectory: true, sourceTimeline: true, sourceTextSend: true,
    },
    limits: { maxTextLength: 20_000, maxSearchResults: 30, maxSyncPages: 20, maxImageBytes: 2_097_152 },
  }),
} as unknown as ArkmeToolPorts

const IMAGE_LIMITS: ImageAttachmentLimits = {
  maxImageBytes: 1024,
  maxImagesPerMessage: 4,
  maxMessageImageBytes: 2048,
  maxImagePixels: 1024,
  mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
}

class RecordingAttachmentStore extends AttachmentStore {
  readonly imageLimits = IMAGE_LIMITS

  validateImage(_input: SaveImageAttachment): Promise<void> {
    return Promise.resolve()
  }

  saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    return Promise.resolve({
      attachmentId: AttachmentId(`sha256:${'0'.repeat(64)}`),
      mediaType: input.mediaType,
      bytes: input.data.byteLength,
      width: 1,
      height: 1,
    })
  }

  readImage(_ref: ImageAttachmentRef): Promise<StoredImageAttachment> {
    throw new Error('not used')
  }
}

async function setup({ presentConfirmation = true }: { presentConfirmation?: boolean } = {}) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  if (presentConfirmation) {
    const execute = ctx.tools.execute.bind(ctx.tools)
    vi.spyOn(ctx.tools, 'execute').mockImplementation(async input => {
      const result = await execute(input)
      if (input.agent?.session !== undefined) {
        const events = input.agent.session.events as unknown as Array<Record<string, unknown>>
        const { createToolResultMessage } = await import('@deepseek-ai/dsh-llm')
        events.push({ seq: events.length, type: 'tool/result', data: { turn: 1, step: 1,
          message: createToolResultMessage({ callId: input.rootCallId ?? input.callId, content: result.content, isError: result.isError }),
        } })
        if (!result.isError && typeof result.value === 'string') {
          try {
            const parsed = JSON.parse(result.value) as { status?: string; question?: string }
            if (parsed.status === 'confirmation_required' && parsed.question) {
              events.push({
                seq: events.length,
                type: 'assistant/message',
                surfaceOp: 'append',
                data: { message: { role: 'assistant', content: [{ type: 'text', text: parsed.question }] } },
              })
            }
          } catch { /* non-JSON tool result */ }
        }
      }
      return result
    })
  } else {
    recordToolResults(ctx)
  }
  return ctx
}

async function mountArkmeTools(
  ctx: Context,
  profile: ArkmeToolProfile,
  runtimePorts: ArkmeToolPorts = ports,
) {
  return await ctx.plugin(Object.assign(
    (toolCtx: Context) => { registerArkmeTools(toolCtx, runtimePorts, profile) },
    { inject: ['tools', 'systemPrompt'] },
  ))
}

describe('registerArkmeTools', () => {
  it('requires human confirmation for the exact Host-prepared login target', async () => {
    const ctx = await setup()
    const loginDevices = vi.fn(async (input: { action: string }) => input.action === 'prepare'
      ? { accountScope: 'test:7', name: '工作电脑', kind: 'logout', ticket: 'host-ticket', expiresAt: Date.now() + 300000 }
      : { accountScope: 'test:7', kind: 'logout', state: 'applied', cleanup: 'pending' })
    const mounted = await mountArkmeTools(ctx, 'business', { ...ports, loginDevices } as unknown as ArkmeToolPorts)
    const events = sessionEvents(), agent = { id: SessionId('login-devices'), session: { events } } as unknown as Agent
    const run = (id: string) => ctx.tools.execute({ callId: CallId(id), name: 'arkme_login_device_change', arguments: { account_scope: 'test:7', ref: 'opaque-ref', kind: 'logout' }, agent, signal: new AbortController().signal })
    const prepared = await run('prepare')
    expect(JSON.stringify(prepared)).toContain('工作电脑')
    expect(loginDevices.mock.calls.every(([x]) => x.action === 'prepare')).toBe(true)
    events.push({ type: 'user/message', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: '确认' }] } })
    expect(JSON.stringify(await run('plugin'))).toContain('confirmation_required')
    appendAssistantQuestion(events)
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认退出' }] } })
    expect((await run('human')).isError).toBe(false)
    expect(loginDevices).toHaveBeenLastCalledWith({ action: 'confirm', accountScope: 'test:7', ticket: 'host-ticket' }, expect.any(AbortSignal))
    await mounted.dispose()
  })
  it.each(['select', 'generate', 'continue'] as const)('requires a later trusted confirmation for recording analysis %s', async action => {
    const ctx = await setup(), recordingAnalysis = vi.fn(async () => ({ accountScope: 'test:42' }))
    const mounted = await mountArkmeTools(ctx, 'business', { ...ports, recordingAnalysis } as unknown as ArkmeToolPorts)
    const events = sessionEvents(), agent = { id: SessionId(`recording-analysis-${action}`), session: { events } } as unknown as Agent
    const args = { action, kind: 'summary', account_scope: 'test:42', route_key: 'dashscope/selected', date_stamp: 0, version_id: 'a'.repeat(24), model_binding: { catalogReleaseId: '11', offeringRevisionId: '22', publicModelCode: 'selected' } }
    const run = (id: string, input = args) => ctx.tools.execute({ callId: CallId(id), name: 'arkme_recording_analysis', arguments: input, agent, signal: new AbortController().signal })
    const prepared = JSON.stringify(await run('prepare'))
    expect(prepared).toContain('confirmation_required')
    expect(prepared).toContain(action === 'select' ? '不会开始生成或扣除' : action === 'continue' ? '沿用原版本的计费方式' : 'AI 积分')
    expect(recordingAnalysis).not.toHaveBeenCalled()
    events.push({ type: 'user/message', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: '确认' }] } })
    expect(JSON.stringify(await run('untrusted'))).toContain('confirmation_required')
    expect(recordingAnalysis).not.toHaveBeenCalled()
    appendAssistantQuestion(events)
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } })
    // A changed target needs a fresh confirmation, even after the human approves the original.
    const changed = { ...args, account_scope: 'test:43' }
    expect(JSON.stringify(await run('changed', changed))).toContain('confirmation_required')
    expect(recordingAnalysis).not.toHaveBeenCalled()
    appendAssistantQuestion(events)
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } })
    expect((await run('confirmed', changed)).isError).toBe(false)
    expect(recordingAnalysis).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action, accountScope: 'test:43', kind: 'summary' }), expect.any(AbortSignal))
    await mounted.dispose()
  })
  it('requires trusted human confirmation before a private transcript mutation reaches its owner', async () => {
    const ctx = await setup(), changeTranscriptView = vi.fn(async () => ({revision:1}))
    const mounted = await mountArkmeTools(ctx, 'business', {...ports, changeTranscriptView} as unknown as ArkmeToolPorts)
    const events = sessionEvents(), agent = {id:SessionId('private-transcript-grant'),session:{events}} as unknown as Agent
    const args = {action:'change',account_key:'test:7',ref:'sealed',command_json:JSON.stringify({operation_id:'one',expected_revision:0,original_version:'v1',action:'restore'})}
    const run = (id:string) => ctx.tools.execute({callId:CallId(id),name:'arkme_transcript_view_change',arguments:args,agent,signal:new AbortController().signal})
    expect(JSON.stringify(await run('prepare'))).toContain('confirmation_required');expect(changeTranscriptView).not.toHaveBeenCalled()
    appendAssistantQuestion(events)
    events.push({type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'确认'}]}})
    expect((await run('confirmed')).isError).toBe(false);expect(changeTranscriptView).toHaveBeenCalledOnce()
    await mounted.dispose()
  })
  it('requires a later trusted human confirmation before replying to an Arko thought', async () => {
    const ctx = await setup(), extendSourceMessage = vi.fn(async () => ({ recordUid: 'reply', localState: 'synced' }))
    const mounted = await mountArkmeTools(ctx, 'business', { ...ports, extendSourceMessage } as unknown as ArkmeToolPorts)
    const events = sessionEvents(), agent = { id: SessionId('thought-confirmation'), session: { events } } as unknown as Agent
    const args = { source_ref: 'source', message_action_ref: 'action', thought_reply_ref: 'signed-target', text: '继续讨论', operation_uid: 'stable' }
    const run = (id: string) => ctx.tools.execute({ callId: CallId(id), name: 'arkme_thought_reply', arguments: args, agent, signal: new AbortController().signal })
    expect(JSON.stringify(await run('prepare'))).toContain('confirmation_required')
    expect(extendSourceMessage).not.toHaveBeenCalled()
    events.push({ type: 'user/message', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: '确认' }] } })
    expect(JSON.stringify(await run('untrusted'))).toContain('confirmation_required')
    expect(extendSourceMessage).not.toHaveBeenCalled()
    appendAssistantQuestion(events)
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发送' }] } })
    expect((await run('confirmed')).isError).toBe(false)
    expect(extendSourceMessage).toHaveBeenCalledOnce()
    await mounted.dispose()
  })
  it('requires a subsequent trusted human confirmation for public social writes', async () => {
    const ctx=await setup(), publicSocialWrite=vi.fn(async()=>({operation:'resolve',status:2,requestRef:'opaque'}))
    const mounted=await mountArkmeTools(ctx,'business',{...ports,publicSocialWrite} as unknown as ArkmeToolPorts)
    const events=sessionEvents(), agent={id:SessionId('social-confirmation'),session:{events}} as unknown as Agent
    const args={operation:'resolve',account_scope:'test:1',reference:'group-source',request_ref:'opaque',enabled:true}
    const run=(id:string)=>ctx.tools.execute({callId:CallId(id),name:'arkme_social_write',arguments:args,agent,signal:new AbortController().signal})
    expect(JSON.stringify(await run('prepare'))).toContain('confirmation_required');expect(publicSocialWrite).not.toHaveBeenCalled()
    events.push({type:'user/message',data:{source:{kind:'plugin'},content:[{type:'text',text:'确认'}]}})
    expect(JSON.stringify(await run('untrusted'))).toContain('confirmation_required');expect(publicSocialWrite).not.toHaveBeenCalled()
    appendAssistantQuestion(events)
    events.push({type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'确认'}]}})
    expect((await run('confirmed')).isError).toBe(false);expect(publicSocialWrite).toHaveBeenCalledOnce()
    await mounted.dispose()
  })

  it('requires a later human grant before changing personal Team entries', async () => {
    const ctx = await setup(), changeTeamEntryPreferences = vi.fn(async () => ({ schemaVersion: 1, items: [], hasMore: false }))
    await mountArkmeTools(ctx, 'business', { ...ports, changeTeamEntryPreferences } as unknown as ArkmeToolPorts)
    const events = sessionEvents(), agent = { id: SessionId('team-entry'), session: { events } } as unknown as Agent
    const args = { kind: 'folder', ref: 'opaque', action: 'pin', expected_version: 0, operation_id: '11111111-1111-4111-8111-111111111111' }
    const run = (id: string) => ctx.tools.execute({ callId: CallId(id), name: 'arkme_team_entry_preference_change', arguments: args, agent, signal: new AbortController().signal })
    expect(JSON.stringify(await run('prepare'))).toContain('confirmation_required')
    expect(changeTeamEntryPreferences).not.toHaveBeenCalled()
    events.push({ type: 'user/message', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: '确认' }] } })
    expect(JSON.stringify(await run('untrusted'))).toContain('confirmation_required')
    appendAssistantQuestion(events)
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认置顶' }] } })
    expect((await run('human')).isError).toBe(false)
    expect(changeTeamEntryPreferences).toHaveBeenCalledExactlyOnceWith({ operationId: args.operation_id, changes: [{ target: { kind: 'folder', ref: 'opaque' }, action: 'pin', expectedVersion: 0 }] }, expect.any(AbortSignal))
  })

  it('requires the existing conversation confirmation before scheduling evidence', async () => {
    const ctx = await setup()
    const recordingSpeakerEvidenceQuery = vi.fn(async () => ({state:'building',queuedCount:1,missingMaterialChildren:0}))
    const mounted = await mountArkmeTools(ctx,'business',{...ports,recordingSpeakerEvidenceQuery} as unknown as ArkmeToolPorts)
    const events = sessionEvents([{seq:0,type:'user/message',data:{content:[{type:'text',text:'计算选中声音证据'}],source:{kind:'user'}}}])
    const agent={id:SessionId('evidence-build'),session:{get events(){return events}}} as unknown as Agent
    const invoke=(call:string)=>ctx.tools.execute({callId:CallId(call),name:'arkme_recording_speaker_evidence_build',arguments:{request_json:JSON.stringify({action:'build',itemRefs:['opaque']})},agent,signal:new AbortController().signal})
    const prepared=await invoke('evidence-prepare')
    expect(prepared.isError?'':prepared.value).toContain('confirmation_required')
    expect(prepared.isError?'':prepared.value).toContain('不会改动人物归属')
    expect(recordingSpeakerEvidenceQuery).not.toHaveBeenCalled()
    events.push({seq:1,type:'user/message',data:{content:[{type:'text',text:'确认计算'}],source:{kind:'user'}}})
    expect((await invoke('evidence-execute')).isError).toBe(false)
    expect(recordingSpeakerEvidenceQuery).toHaveBeenCalledTimes(1)
    await mounted.dispose()
  })


  it('executes common-group reads with paging and cancellation, and keeps sync separate from paging', async () => {
    const ctx = await setup()
    const result = {items:[],totalCached:0,hasMore:false,syncHasMore:false,syncedAtMillis:1,revision:1}
    const listCommonGroups = vi.fn(async()=>result), syncCommonGroups = vi.fn(async()=>result)
    const mounted = await mountArkmeTools(ctx,'business',{...ports,listCommonGroups,syncCommonGroups} as unknown as ArkmeToolPorts)
    const agent = {id:SessionId('common-groups'),session:{events:sessionEvents()}} as unknown as Agent
    const signal=new AbortController().signal
    const run=(args:Record<string,unknown>)=>ctx.tools.execute({callId:CallId('common-groups-call'),name:'arkme_common_groups',arguments:args,agent,signal})
    expect((await run({source_ref:'p',cursor:'c'})).isError).toBe(false)
    expect(listCommonGroups).toHaveBeenCalledExactlyOnceWith('p',{cursor:'c',signal:expect.any(AbortSignal)})
    expect((await run({source_ref:'p',sync:true})).isError).toBe(false)
    expect(syncCommonGroups).toHaveBeenCalledExactlyOnceWith('p',expect.any(AbortSignal))
    expect((await run({source_ref:'p',sync:true,cursor:'c'})).isError).toBe(true)
    expect(syncCommonGroups).toHaveBeenCalledTimes(1)
    await mounted.dispose()
  })

  it('requires a published day-review confirmation and later human input before charging', async () => {
    const ctx = await setup()
    const createDayReview = vi.fn(async () => ({ supported: true, job: { id: 'job', status: 'queued' } }))
    const registration = await mountArkmeTools(ctx, 'business', { ...ports, createDayReview } as unknown as ArkmeToolPorts)
    const events = sessionEvents()
    const agent = { id: SessionId('day-review'), session: { get events() { return events } } } as unknown as Agent
    const args = { account_scope: 'test:7', date: '2026-10-16', timezone: 'Asia/Shanghai', action: 'create', request_id: '00000000-0000-4000-8000-000000000000', source_kinds: ['self'] }
    const run = (id: string) => ctx.tools.execute({ callId: CallId(id), name: 'arkme_day_review_generate', arguments: args, agent, signal: new AbortController().signal })
    expect(JSON.stringify(await run('prepare'))).toContain('confirmation_required')
    expect(JSON.stringify(await run('repeat'))).toContain('confirmation_required')
    events.push({ type: 'user/message', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: '确认' }] } })
    expect(JSON.stringify(await run('untrusted'))).toContain('confirmation_required')
    expect(createDayReview).not.toHaveBeenCalled()
    appendAssistantQuestion(events)
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认生成' }] } })
    expect((await run('confirmed')).isError).toBe(false)
    expect(createDayReview).toHaveBeenCalledExactlyOnceWith({ accountScope: 'test:7', bucketDate: '2026-10-16', timezone: 'Asia/Shanghai', requestId: args.request_id, sourceKinds: ['self'] }, expect.any(AbortSignal))
    await registration.dispose()
  })

  it('discovers shared chats and requires human consent before publishing private history', async () => {
    const ctx = await setup()
    const externalChats = vi.fn(async () => ({items:[],hasMore:false}))
    const registration = await mountArkmeTools(ctx, 'business', {...ports,externalChats} as unknown as ArkmeToolPorts)
    const events = sessionEvents([{seq:0,type:'user/message',data:{content:[{type:'text',text:'共享这段私聊到团队'}],source:{kind:'user'}}}])
    const agent = {id:SessionId('external-share'),session:{get events(){return events}}} as unknown as Agent
    const signal = new AbortController().signal
    const read = await ctx.tools.execute({callId:CallId('external-read'),name:'arkme_team_external_chats',arguments:{operation:'list',team_ref:'team-ref'},agent,signal})
    expect(read.isError).toBe(false)
    const base={name:'arkme_team_external_chat_share',arguments:{operation:'share',team_ref:'team-ref',source_ref:'source-ref'},agent,signal}
    const prepared=await ctx.tools.execute({...base,callId:CallId('external-prepare')})
    expect(JSON.stringify(prepared)).toContain('完整历史和后续消息')
    expect(externalChats).toHaveBeenCalledTimes(1)
    events.push({seq:1,type:'user/message',data:{content:[{type:'text',text:'确认共享'}],source:{kind:'user'}}})
    const saved=await ctx.tools.execute({...base,callId:CallId('external-confirm')})
    expect(saved.isError).toBe(false)
    expect(externalChats).toHaveBeenLastCalledWith('share',expect.objectContaining({teamRef:'team-ref',sourceRef:'source-ref'}),expect.any(AbortSignal))
    await registration.dispose()
  })
  it('preserves shared message direction through the registered read tool', async () => {
    const ctx = await setup()
    const externalChats = vi.fn(async () => ({items:[{itemUid:'opaque-message',senderName:'用户',senderSide:'sharer',isMe:false,textContent:'共享正文'}],hasMore:false,beforeSeq:1,mediaUrls:{}}))
    const registration = await mountArkmeTools(ctx, 'business', {...ports,externalChats} as unknown as ArkmeToolPorts)
    const events = sessionEvents([])
    const agent = {id:SessionId('external-direction'),session:{get events(){return events}}} as unknown as Agent
    const signal = new AbortController().signal
    try {
      const result = await ctx.tools.execute({callId:CallId('external-page'),name:'arkme_team_external_chats',arguments:{operation:'page',share_ref:'opaque-share'},agent,signal})
      expect(result.isError).toBe(false)
      expect(JSON.stringify(result)).toContain('sharer')
      expect(externalChats).toHaveBeenCalledWith('page',expect.objectContaining({shareRef:'opaque-share'}),expect.any(AbortSignal))
    } finally {await registration.dispose()}
  })
  it('requires a later confirmation for account recording preference and keeps import schema unified', async () => {
    const ctx = await setup()
    const recordingStrategies = vi.fn(async () => ({ userId: 42, strategy: 'baseline-sd-asr/20261026' }))
    const registration = await mountArkmeTools(ctx, 'business', { ...ports, recordingStrategies } as unknown as ArkmeToolPorts)
    const events = sessionEvents([{ seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '以后录音使用默认版' }], source: { kind: 'user' } } }])
    const agent = { id: SessionId('recording-setting'), session: { get events() { return events } } } as unknown as Agent
    const base = { name: 'arkme_recording_strategy_preference', arguments: { strategy: 'baseline-sd-asr/20261026' }, agent, signal: new AbortController().signal }
    const prepared = await ctx.tools.execute({ ...base, callId: CallId('preference-prepare') })
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(recordingStrategies).not.toHaveBeenCalled()
    events.push({ seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '确认' }], source: { kind: 'user' } } })
    const saved = await ctx.tools.execute({ ...base, callId: CallId('preference-save') })
    expect(saved.isError).toBe(false)
    expect(recordingStrategies).toHaveBeenCalledExactlyOnceWith({ action: 'preference-set', strategy: 'baseline-sd-asr/20261026' }, expect.any(AbortSignal))
    const schema = ctx.tools.schemas().find(tool => tool.name === 'arkme_recording_import')!
    expect(schema.parameters.properties).not.toHaveProperty('strategy')
    await registration.dispose()
  })
  it('discovers reactions through official ToolRuntime and requires a later user confirmation for writes', async () => {
    const ctx = await setup()
    const reactions = vi.fn(async () => ({ revision: 0, items: [] }))
    const registration = await mountArkmeTools(ctx, 'business', { ...ports, reactions } as unknown as ArkmeToolPorts)
    const events = sessionEvents([{ seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: '保存收到这个短语' }], source: { kind: 'user' } } }])
    const agent = { id: SessionId('reactions'), session: { get events() { return events } } } as unknown as Agent
    const signal = new AbortController().signal
    const read = await ctx.tools.execute({ callId: CallId('reaction-read'), name: 'arkme_reactions_read', arguments: { request_json: JSON.stringify({action:'library-query',accountKey:'test:7'}) }, agent, signal })
    expect(read.isError).toBe(false)
    const args = { request_json: JSON.stringify({action:'library-set',accountKey:'test:7',expected_revision:0,request_id:'stable',items:[{text:'收到'}]}) }
    const base = { name: 'arkme_reactions_write', arguments: args, agent, signal }
    const prepared = await ctx.tools.execute({ ...base, callId: CallId('reaction-prepare') })
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(reactions).toHaveBeenCalledTimes(1)
    events.push({seq:1,type:'user/message',data:{content:[{type:'text',text:'确认保存'}],source:{kind:'user'}}})
    const saved = await ctx.tools.execute({...base,callId:CallId('reaction-save')})
    expect(saved.isError).toBe(false)
    expect(reactions).toHaveBeenCalledTimes(2)
    await registration.dispose()
    expect(ctx.tools.schemas().some(item=>item.name==='arkme_reactions_read')).toBe(false)
  })
  it.each(['business', 'hybrid'] as const)('keeps attachment-only re-edit instructions consistent in the %s profile', profile => {
    const prompt = promptForArkmeToolProfile(profile)
    expect(prompt).toContain('text, title, or attachments')
    expect(prompt).toContain('Omit new_text to retain the draft or original text when editing attachments')
    expect(prompt).toContain('never use arkme_files_send to edit an existing record')
    expect(prompt).not.toContain('Omit new_text only to restore')
  })

  it('executes personal refusal through the official runtime and a later explicit confirmation', async () => {
    const ctx = await setup()
    const admission = { state: 'allowed', canSend: true, ownRefused: false, counterpartRefused: false, ownRevision: 0, counterpartRevision: 0 }
    const directMessageAdmission = vi.fn(async () => admission)
    const setDirectMessageRefusal = vi.fn(async () => ({ ...admission, state: 'refused_by_self', canSend: false, ownRefused: true, ownRevision: 1 }))
    const registration = await mountArkmeTools(ctx, 'business', { ...ports, directMessageAdmission, setDirectMessageRefusal } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '拒收这个私聊用户的消息' }], source: { kind: 'user' } } },
    ])
    const agent = { id: SessionId('session-personal-refusal'), session: { get events() { return events } } } as unknown as Agent
    const signal = new AbortController().signal
    const read = await ctx.tools.execute({ callId: CallId('refusal-read'), name: 'arkme_direct_message_admission', arguments: { source_ref: 'opaque' }, agent, signal })
    expect(read.isError).toBe(false)
    expect(read.isError ? '' : read.value).toContain('allowed')
    const args = { source_ref: 'opaque', refused: true, expected_revision: 0 }
    const prepared = await ctx.tools.execute({ callId: CallId('refusal-prepare'), name: 'arkme_direct_message_refusal_set', arguments: args, agent, signal })
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(setDirectMessageRefusal).not.toHaveBeenCalled()
    events.push({ seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '确认拒收' }], source: { kind: 'user' } } })
    const result = await ctx.tools.execute({ callId: CallId('refusal-confirm'), name: 'arkme_direct_message_refusal_set', arguments: args, agent, signal })
    expect(result.isError).toBe(false)
    expect(setDirectMessageRefusal).toHaveBeenCalledExactlyOnceWith('opaque', true, 0, signal)
    expect(result.isError ? '' : result.value).toContain('refused_by_self')
    await registration.dispose()
    expect(ctx.tools.schemas().some(tool => tool.name === 'arkme_direct_message_refusal_set')).toBe(false)
  })
  it('reads home visibility immediately but confirms a policy write through the existing grant', async () => {
    const ctx = await setup()
    const topicHomeVisibility = vi.fn(async (_ref: string, value?: boolean) => ({ showInHome: value ?? false }))
    await mountArkmeTools(ctx, 'business', { ...ports, topicHomeVisibility } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '展示这个主题' }] } },
    ])
    const agent = { id: SessionId('home-setting'), session: { get events() { return events } } } as unknown as Agent
    const signal = new AbortController().signal
    const base = { name: 'arkme_topic_home_visibility', agent, signal }
    const read = await ctx.tools.execute({ ...base, callId: CallId('read'), arguments: { source_ref: 'topic-ref' } })
    expect(read.isError).toBe(false)
    expect(topicHomeVisibility).toHaveBeenCalledOnce()
    const args = { source_ref: 'topic-ref', show_in_home: true }
    const prepared = await ctx.tools.execute({ ...base, callId: CallId('prepare'), arguments: args })
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(topicHomeVisibility).toHaveBeenCalledOnce()
    events.push({ seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认' }] } })
    const saved = await ctx.tools.execute({ ...base, callId: CallId('save'), arguments: args })
    expect(saved.isError).toBe(false)
    expect(topicHomeVisibility).toHaveBeenLastCalledWith('topic-ref', true)
  })
  it('registers the core business surface and matching prompt', async () => {
    const ctx = await setup()
    await mountArkmeTools(ctx, 'business')

    expect(ctx.tools.schemas().map(schema => schema.name)).toEqual([
      'arkme_plugin_contract',
      'arkme_records_export_preflight', 'arkme_records_export',
      'arkme_team_outbound_open','arkme_group_identities', 'arkme_team_public_card','arkme_team_groups_read','arkme_team_groups_change','arkme_team_workspace',
      'arkme_realtime_dictation',
      'arkme_dsh_annotations_read', 'arkme_dsh_annotations_write',
      'arkme_message_sync_status', 'arkme_message_sync_retry',
      'arkme_self_roles_list', 'arkme_self_roles_write',
      'arkme_official_notifications_list', 'arkme_official_notification_detail', 'arkme_official_notifications_read', 'arkme_team_profile', 'arkme_team_profile_update', 'arkme_team_member_candidates', 'arkme_team_members_add', 'arkme_team_member_set_role', 'arkme_team_self_nickname_set', 'arkme_team_invite_get', 'arkme_team_invite_manage', 'arkme_team_hardware_status', 'arkme_team_hardware_door_open', 'arkme_team_hardware_door_job', 'arkme_team_hardware_door_policy', 'arkme_team_external_chats', 'arkme_team_external_chat_share', 'arkme_team_message_delete', 'arkme_team_message_recall', 'arkme_team_message_edit', 'arkme_team_message_forward', 'arkme_team_message_copy_link', 'arkme_team_message_report', 'arkme_team_send_task', 'arkme_team_marks', 'arkme_team_mark_change', 'arkme_team_history', 'arkme_team_messages', 'arkme_team_message_send',
      'arkme_team_notification_conversations',
      'arkme_team_notification_policy',
      'arkme_team_notification_policy_set',
      'arkme_team_entry_preferences',
      'arkme_team_entry_preference',
      'arkme_team_entry_preference_change',
      'arkme_records_recent',
      'arkme_user_profile',
      'arkme_device_lock_status',
      'arkme_device_lock',
      'arkme_device_unlock_request',
      'arkme_login_devices', 'arkme_login_device_change', 'arkme_login_device_notifications',
      'arkme_ai_points',
      'arkme_ai_points_consumption',
      'arkme_ai_points_statistics','arkme_ai_points_consumption_range',
      'arkme_beans_wallet', 'arkme_beans_ledger', 'arkme_beans_catalog', 'arkme_beans_buy_ai_points',
      'arkme_account_models','arkme_account_model_binding','arkme_account_model_usage','arkme_account_model_preference','arkme_account_model_disable',
      'arkme_automatic_ai_settings', 'arkme_disable_automatic_ai',
      'arkme_background_sound_status',
      'arkme_background_sound_disable',
      'arkme_id_set',
      'arkme_contact_search',
      'arkme_contact_add',
      'arkme_contact_private_chat_open',
      'arkme_contact_remark_update',
      'arkme_team_join',
      'arkme_group_create',
      'arkme_group_rename',
      'arkme_group_owner_transfer',
      'arkme_arko_interactions', 'arkme_arko_interaction_open', 'arkme_arko_timeline_cache',
      'arkme_arko_lifecycle', 'arkme_arko_change_lifecycle',
      'arkme_arko_models', 'arkme_product_guide', 'arkme_arko_pending',
      'arkme_arko_profile',
      'arkme_arko_history',
      'arkme_arko_session',
      'arkme_arko_ask',
      'arkme_arko_run_status',
      'arkme_arko_cancel',
      'arkme_memory_search',
      'arkme_memory_save',
      'arkme_memory_forget',
      'arkme_records_search',
      'arkme_record_calendar_days',
      'arkme_record_calendar_read',
      'arkme_day_review_read', 'arkme_day_review_generate',
      'arkme_arrangement_create',
      'arkme_arrangements_list',
      'arkme_arrangement_detail',
      'arkme_arrangement_edit',
      'arkme_arrangement_mutate',
      'arkme_arrangement_reminder_set',
      'arkme_arrangement_reminders_read',
      'arkme_arrangement_reminders_mark_read',
      'arkme_images_list',
      'arkme_record_create',
      'arkme_record_reedit',
      'arkme_record_history',
      'arkme_bots_list',
      'arkme_bot_create',
      'arkme_bot_openclaw_connect',
      'arkme_bot_chat_open',
      'arkme_bot_manage_profile',
      'arkme_bot_manage_update',
      'arkme_bot_manage_delete',
      'arkme_group_bots_list',
      'arkme_group_bot_add',
      'arkme_group_bot_remove',
      'arkme_world_recent',
      'arkme_world_reactions_read',
      'arkme_world_reactions_write',
      'arkme_team_world_read',
      'arkme_team_world_write',
      'arkme_world_reply',
      'arkme_world_sound_read',
      'arkme_world_sound_write',
      'arkme_world_suggestions_read', 'arkme_world_suggestions_change',
      'arkme_world_mine',
      'arkme_world_user',
      'arkme_world_voiceprint_social_context',
      'arkme_world_voiceprint_invite',
      'arkme_world_private_chat_open',
      'arkme_voiceprint_status',
      'arkme_voiceprint_grants',
      'arkme_voiceprint_recognized_people',
      'arkme_voiceprint_recognized_person_invite',
      'arkme_voiceprint_invite',
      'arkme_voiceprint_revoke',
      'arkme_voiceprint_restore_playback',
      'arkme_world_publish_text',
      'arkme_music_works_list',
      'arkme_music_work_detail',
      'arkme_music_work_publish_change',
      'arkme_extension_reviews_read',
      'arkme_extension_review_create',
      'arkme_relation_pages',
      'arkme_transcript_views', 'arkme_transcript_view_change',
      'arkme_recording_voice_triggers', 'arkme_recording_voice_trigger_command', 'arkme_recording_analysis_models', 'arkme_recording_analysis', 'arkme_recording_delivery', 'arkme_recording_file_storage', 'arkme_recording_strategies', 'arkme_recording_strategy_start', 'arkme_recording_strategy_preference',
      'arkme_offline_context_read', 'arkme_offline_context_command',
      'arkme_recording_speaker_evidence', 'arkme_recording_speaker_evidence_build', 'arkme_recording_speaker_correction_context', 'arkme_recording_speaker_correct',
      'arkme_recording_entities', 'arkme_recording_entities_start',
      'arkme_recording_notifications',
      'arkme_recording_notifications_read',
      'arkme_recording_favorites',
      'arkme_recording_favorites_change',
      'arkme_recording_import',
      'arkme_recording_import_folder',
      'arkme_speaker_presence',
      'arkme_wechat_conversations',
      'arkme_wechat_messages',
      'arkme_wechat_conversation_detail',
      'arkme_wechat_group_members',
      'arkme_wechat_phones',
      'arkme_wechat_common_groups',
      'arkme_wechat_money_flows',
      'arkme_wechat_locations',
      'arkme_sources_list',
      'arkme_bot_conversation_pin',
      'arkme_topic_home_visibility',
      'arkme_topic_candidates',
      'arkme_topic_create',
      'arkme_topic_move',
      'arkme_docs_link_preview',
      'arkme_docs_notifications_list',
      'arkme_docs_notifications_read',
      'arkme_archives_list',
      'arkme_archive_state',
      'arkme_archive_set',
      'arkme_unread_conversations',
      'arkme_private_interaction_summary',
      'arkme_private_interactions_query',
      'arkme_group_member_candidates',
      'arkme_group_member_add',
      'arkme_group_member_remove',
      'arkme_group_join_restrictions',
      'arkme_group_join_restriction_set',
      'arkme_group_self_nickname',
      'arkme_group_self_nickname_set',
      'arkme_common_groups',
      'arkme_social_read', 'arkme_social_write',
      'arkme_source_read',
      'arkme_analytics_read', 'arkme_conversation_words_generate',
      'arkme_copy_link_extend',
      'arkme_articles_list',
      'arkme_source_members',
      'arkme_source_members_page',
      'arkme_source_members_presentation',
      'arkme_source_members_cached',
      'arkme_source_member_records',
      'arkme_person_records',
      'arkme_message_read_statuses',
      'arkme_message_read_members',
      'arkme_conversation_mark_read',
      'arkme_message_report',
      'arkme_message_withdraw', 'arkme_chat_message_action',
      'arkme_recall_policy', 'arkme_recall_policy_change', 'arkme_recall_snapshot',
      'arkme_related_recordings_read',
      'arkme_shared_recording_read',
      'arkme_user_ban_status',
      'arkme_user_ban',
      'arkme_user_unban',
      'arkme_direct_message_admission',
      'arkme_direct_message_refusal_set',
      'arkme_group_ai_polish_manage',
      'arkme_favorite_stickers_list',
      'arkme_reactions_read', 'arkme_reactions_write',
      'arkme_selected_text_prepare', 'arkme_selected_text_forward', 'arkme_selected_text_original',
      'arkme_message_comments_summary', 'arkme_message_marks_read', 'arkme_message_mark', 'arkme_message_quote_reply',
      'arkme_message_thoughts', 'arkme_thought_reply',
      'arkme_favorite_sticker_add',
      'arkme_favorite_sticker_send',
      'arkme_favorite_sticker_manage',
      'arkme_call_history',
      'arkme_call_detail',
      'arkme_call_summary_retry',
      'arkme_text_send',
      'arkme_direct_text_send',
      'arkme_call_start',
      'arkme_ai_video',
      'arkme_text_ai_video',
      'arkme_files_list', 'arkme_files_search', 'arkme_file_prepare', 'arkme_files_send', 'arkme_file_task', 'arkme_file_receive', 'arkme_file_resolve_asset',
      'arkme_directory_list',
      'arkme_records_import_manifest',
      'arkme_recording_transcript_versions', 'arkme_recording_delete_prepare',
      'arkme_file_stage',
    ])
    const assembly = await ctx.systemPrompt.assemble()
    expect(assembly.sections.find(section => section.name === 'tool:arkme')?.text)
      .toBe(promptForArkmeToolProfile('business', { attachments: false }))
    const confirmationPrompt = assembly.sections
      .find(section => section.name === 'tool:arkme-conversational-confirmation')?.text
    expect(confirmationPrompt).toContain('any language or wording')
    expect(confirmationPrompt).toContain('never require a fixed phrase')
  })

  it('keeps atomic and disabled profiles free of inherited business tools and guidance', async () => {
    const atomic = await setup()
    await mountArkmeTools(atomic, 'atomic')
    expect(atomic.tools.schemas().map(schema => schema.name)).toEqual(['arkme_plugin_contract'])
    expect((await atomic.systemPrompt.assemble()).sections.some(section => section.name === 'tool:arkme')).toBe(false)
    expect((await atomic.systemPrompt.assemble()).sections.some(
      section => section.name === 'tool:arkme-conversational-confirmation',
    )).toBe(false)

    const disabled = await setup()
    await mountArkmeTools(disabled, 'disabled')
    expect(disabled.tools.schemas()).toEqual([])
    expect((await disabled.systemPrompt.assemble()).sections.some(section => section.name === 'tool:arkme')).toBe(false)
    expect((await disabled.systemPrompt.assemble()).sections.some(
      section => section.name === 'tool:arkme-conversational-confirmation',
    )).toBe(false)
  })

  it('requires a later direct confirmation before sending a World voiceprint invite', async () => {
    const ctx = await setup()
    const inviteWorldVoiceprint = vi.fn(async () => ({
      sent: true as const,
      peerDisplayName: '小林',
      messageItemUid: 'message-1',
      expiresAtMillis: 1_900_000_000_000,
    }))
    await mountArkmeTools(ctx, 'business', {
      ...ports,
      inviteWorldVoiceprint,
    } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '提醒这条动态的作者开启声纹' }], source: { kind: 'user' } } },
      { seq: 2, type: 'tool/call', data: { turn: 1, step: 1, callId: 'prepare', name: 'arkme_world_voiceprint_invite', arguments: '{}' } },
    ])
    const agent = {
      id: SessionId('session-world-voiceprint-invite'),
      session: { get events() { return events } },
    } as unknown as Agent
    const signal = new AbortController().signal
    const args = { record_ref: 'arkme-world-record-v1.opaque' }

    const prepared = await ctx.tools.execute({
      callId: CallId('prepare'), name: 'arkme_world_voiceprint_invite', arguments: args, agent, signal,
    })
    expect(prepared.isError).toBe(false)
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(inviteWorldVoiceprint).not.toHaveBeenCalled()
    appendAssistantQuestion(events, prepared)
    events.push(
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: 'completed' } },
      { seq: 4, type: 'turn/start', data: { turn: 2 } },
      { seq: 5, type: 'user/message', data: { content: [{ type: 'text', text: '确认' }], source: { kind: 'user' } } },
    )
    const confirmed = await ctx.tools.execute({
      callId: CallId('confirmed'), name: 'arkme_world_voiceprint_invite', arguments: args, agent, signal,
    })
    expect(confirmed.isError).toBe(false)
    expect(inviteWorldVoiceprint).toHaveBeenCalledWith('arkme-world-record-v1.opaque', signal)
  })

  it('requires a later direct confirmation for a targeted recognized-person invitation', async () => {
    const ctx = await setup()
    const createRecognizedPersonVoiceprintInvitation = vi.fn(async () => ({
      inviteUrl: 'https://example.test/v#t=target', expiresAtMillis: 1_900_000_000_000,
    }))
    await mountArkmeTools(ctx, 'business', {
      ...ports, createRecognizedPersonVoiceprintInvitation,
    } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '邀请小林认领这个声音并授权' }], source: { kind: 'user' } } },
      { seq: 2, type: 'tool/call', data: { turn: 1, step: 1, callId: 'prepare', name: 'arkme_voiceprint_recognized_person_invite', arguments: '{}' } },
    ])
    const agent = {
      id: SessionId('session-recognized-person-invite'), session: { get events() { return events } },
    } as unknown as Agent
    const signal = new AbortController().signal
    const args = {
      person_ref: 'arkme-voiceprint-person-v1.opaque', target_contact_ref: 'arkme-contact-v1.opaque',
    }

    const prepared = await ctx.tools.execute({
      callId: CallId('prepare'), name: 'arkme_voiceprint_recognized_person_invite', arguments: args, agent, signal,
    })
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(prepared.isError ? '' : prepared.value).toContain('刚才搜索到的 Arkme 用户')
    expect(createRecognizedPersonVoiceprintInvitation).not.toHaveBeenCalled()
    appendAssistantQuestion(events, prepared)
    events.push(
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: 'completed' } },
      { seq: 4, type: 'turn/start', data: { turn: 2 } },
      { seq: 5, type: 'user/message', data: { content: [{ type: 'text', text: '确认生成' }], source: { kind: 'user' } } },
    )
    await ctx.tools.execute({
      callId: CallId('confirmed'), name: 'arkme_voiceprint_recognized_person_invite', arguments: args, agent, signal,
    })
    expect(createRecognizedPersonVoiceprintInvitation).toHaveBeenCalledWith(
      'arkme-voiceprint-person-v1.opaque', 'arkme-contact-v1.opaque', { signal },
    )
  })

  it('confirms a bound recognized-person invitation without inventing a contact target', async () => {
    const ctx = await setup()
    const createRecognizedPersonVoiceprintInvitation = vi.fn(async () => ({
      inviteUrl: 'https://example.test/v#t=bound', expiresAtMillis: 1_900_000_000_000,
    }))
    await mountArkmeTools(ctx, 'business', {
      ...ports, createRecognizedPersonVoiceprintInvitation,
    } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '给这个已绑定的人生成邀请' }], source: { kind: 'user' } } },
      { seq: 2, type: 'tool/call', data: { turn: 1, step: 1, callId: 'prepare', name: 'arkme_voiceprint_recognized_person_invite', arguments: '{}' } },
    ])
    const agent = {
      id: SessionId('session-bound-person-invite'), session: { get events() { return events } },
    } as unknown as Agent
    const signal = new AbortController().signal
    const args = { person_ref: 'arkme-voiceprint-person-v1.bound' }

    const prepared = await ctx.tools.execute({
      callId: CallId('prepare'), name: 'arkme_voiceprint_recognized_person_invite', arguments: args, agent, signal,
    })
    expect(prepared.isError ? '' : prepared.value).toContain('当前绑定用户')
    events.push(
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: 'completed' } },
      { seq: 4, type: 'turn/start', data: { turn: 2 } },
      { seq: 5, type: 'user/message', data: { content: [{ type: 'text', text: '确认生成' }], source: { kind: 'user' } } },
    )
    await ctx.tools.execute({
      callId: CallId('confirmed'), name: 'arkme_voiceprint_recognized_person_invite', arguments: args, agent, signal,
    })
    expect(createRecognizedPersonVoiceprintInvitation).toHaveBeenCalledWith(
      'arkme-voiceprint-person-v1.bound', undefined, { signal },
    )
  })

  it.each([
    { name: 'arkme_official_notifications_read', args: { account_key: 'test:42', all: true }, prompt: '是否将当前全部官方通知标记为已读', port: 'readOfficialNotifications' },
    {
      name: 'arkme_background_sound_disable', args: {}, prompt: '关闭当前 Arkme 账号的文字背景音', port: 'updateBackgroundSoundPreference',
    },
    {
      name: 'arkme_voiceprint_invite', args: {}, prompt: '24 小时有效', port: 'createVoiceprintInvitation',
    },
    {
      name: 'arkme_voiceprint_revoke', args: { grant_ref: 'arkme-voiceprint-grant-v1.opaque' },
      prompt: '不会删除已有识别数据', port: 'revokeVoiceprintPlaybackGrant',
    },
    {
      name: 'arkme_voiceprint_restore_playback', args: {}, prompt: '留底参考音频', port: 'restoreVoiceprintPlayback',
    },
  ] as const)('keeps $name behind the later-confirmation boundary', async ({ name, args, prompt, port }) => {
    const ctx = await setup()
    const write = vi.fn(async () => ({ ok: true }))
    await mountArkmeTools(ctx, 'business', { ...ports, [port]: write } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '执行这项声纹操作' }], source: { kind: 'user' } } },
      { seq: 2, type: 'tool/call', data: { turn: 1, step: 1, callId: 'prepare', name, arguments: '{}' } },
    ])
    const agent = {
      id: SessionId(`session-${name}`), session: { get events() { return events } },
    } as unknown as Agent

    const prepared = await ctx.tools.execute({
      callId: CallId('prepare'), name, arguments: args, agent, signal: new AbortController().signal,
    })

    expect(prepared.isError).toBe(false)
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(prepared.isError ? '' : prepared.value).toContain(prompt)
    expect(write).not.toHaveBeenCalled()
  })

  it('reads a private-chat ban state without exposing bound identifiers', async () => {
    const ctx = await setup()
    const userBanStatus = vi.fn(async () => ({
      sourceRef: 'arkme-source-v1.account-bound', targetUserId: 91, displayName: '小林',
      exists: true, banned: true,
      record: {
        sourceRef: 'arkme-source-v1.account-bound', targetUserId: 91, displayName: '小林',
        status: 'banned' as const, operatorUserId: 42, remark: '违规操作',
        bannedAtMillis: 1_900_000_000_000, unbannedAtMillis: 0, updatedAtMillis: 1_900_000_000_000,
      },
    }))
    await mountArkmeTools(ctx, 'business', { ...ports, userBanStatus } as unknown as ArkmeToolPorts)
    const signal = new AbortController().signal
    const result = await ctx.tools.execute({
      callId: CallId('user-ban-status'), name: 'arkme_user_ban_status',
      arguments: { source_ref: 'arkme-source-v1.account-bound' }, signal,
    })

    expect(result.isError).toBe(false)
    expect(result.isError ? '' : result.value).toContain('小林')
    expect(result.isError ? '' : result.value).toContain('banned')
    expect(result.isError ? '' : result.value).not.toContain('arkme-source-v1.account-bound')
    expect(result.isError ? '' : result.value).not.toContain('91')
    expect(userBanStatus).toHaveBeenCalledWith('arkme-source-v1.account-bound', signal)
  })

  it.each([false, true])('persists a record re-edit draft before confirmation and commits only after a later user message (attachments=%s)', async withAttachments => {
    const ctx = await setup()
    const preparedContext = {
      expectedUserId: 42,
      sourceRef: 'arkme-source-v1.secret',
      sourceIdentityKey: 'arkme-record-reedit-source-v1.secret',
      sourceKind: 'group_chat' as const,
      sourceDisplayName: '研发群',
      itemUid: 'record-secret-1',
      draftRevision: 3,
      baseVersion: 8,
      baseContentFingerprint: 'a'.repeat(64),
      oldTitle: '',
      oldTextPreview: '原来的正文',
      newTitle: '',
      newTextPreview: '修改后的正文',
      sendAtMillis: 1_756_800_000_000,
      preservesAttachments: true,
      ...(withAttachments ? { attachmentChanges: { added: 1, removed: 2, retained: 1, reordered: true } } : {}),
    }
    const prepareRecordReedit = vi.fn(async () => preparedContext)
    const commitRecordReedit = vi.fn(async () => ({
      status: 'committed' as const,
      itemUid: 'record-secret-1',
      version: 9,
      revisionUid: 'revision-secret-1',
      projectionState: 'pending' as const,
    }))
    await mountArkmeTools(ctx, 'business', {
      ...ports, prepareRecordReedit, commitRecordReedit,
    } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '把这条改一下' }] } },
    ])
    const agent = {
      id: SessionId('session-record-reedit'), session: { get events() { return events } },
    } as unknown as Agent
    const signal = new AbortController().signal
    const args = { source_ref: 'arkme-source-v1.secret', item_uid: 'record-secret-1', new_text: '修改后的正文',
      ...(withAttachments ? { attachments: [{ file_asset_uid: 'retained' }, { file_ref: 'arkme-file-v1.11111111-1111-4111-8111-111111111111' }] } : {}) }

    const prepared = await ctx.tools.execute({
      callId: CallId('record-reedit-prepare'), name: 'arkme_record_reedit', arguments: args, agent, signal,
    })
    expect(prepared.isError).toBe(false)
    const preparedValue = prepared.isError ? '' : prepared.value
    expect(preparedValue).toContain('confirmation_required')
    expect(preparedValue).toContain('研发群')
    expect(preparedValue).toContain('原来的正文')
    expect(preparedValue).toContain('修改后的正文')
    if (withAttachments) {
      expect(preparedValue).toContain('新增 1')
      expect(preparedValue).toContain('移除 2')
      expect(preparedValue).toContain('调整顺序')
      expect(preparedValue).not.toContain('附件将保持不变')
      expect(prepareRecordReedit).toHaveBeenCalledWith(expect.objectContaining({
        attachments: [{ fileAssetUid: 'retained' }, { fileRef: 'arkme-file-v1.11111111-1111-4111-8111-111111111111' }],
      }))
    } else expect(preparedValue).toContain('附件将保持不变')
    expect(preparedValue).not.toContain('record-secret-1')
    expect(preparedValue).not.toContain('arkme-record-reedit-source-v1.secret')
    expect(prepareRecordReedit).toHaveBeenCalledOnce()
    expect(commitRecordReedit).not.toHaveBeenCalled()

    const repeated = await ctx.tools.execute({
      callId: CallId('record-reedit-repeat'), name: 'arkme_record_reedit', arguments: args, agent, signal,
    })
    expect(repeated.isError ? '' : repeated.value).toContain('confirmation_required')
    expect(prepareRecordReedit).toHaveBeenCalledOnce()
    expect(commitRecordReedit).not.toHaveBeenCalled()

    events.push({
      seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认更新' }] },
    })
    const committed = await ctx.tools.execute({
      callId: CallId('record-reedit-confirm'), name: 'arkme_record_reedit', arguments: args, agent, signal,
    })
    expect(committed.isError).toBe(false)
    const committedValue = committed.isError ? '' : committed.value
    expect(committedValue).toContain('已更新')
    expect(committedValue).not.toContain('record-secret-1')
    expect(committedValue).not.toContain('revision-secret-1')
    expect(commitRecordReedit).toHaveBeenCalledOnce()
    expect(commitRecordReedit).toHaveBeenCalledWith(preparedContext)
  })

  it('confirms discarding only the exact local re-edit draft without committing a record update', async () => {
    const ctx = await setup()
    const discardContext = {
      expectedUserId: 42,
      sourceRef: 'arkme-source-v1.secret',
      sourceIdentityKey: 'arkme-record-reedit-source-v1.secret',
      sourceDisplayName: '即我',
      itemUid: 'record-secret-1',
      draftRevision: 4,
      textPreview: '不再需要的草稿',
    }
    const prepareDiscardRecordReeditDraft = vi.fn(async () => discardContext)
    const discardRecordReeditDraft = vi.fn(async () => ({ status: 'discarded' as const, itemUid: 'record-secret-1' }))
    const commitRecordReedit = vi.fn()
    await mountArkmeTools(ctx, 'business', {
      ...ports, prepareDiscardRecordReeditDraft, discardRecordReeditDraft, commitRecordReedit,
    } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '放弃刚才的草稿' }] } },
    ])
    const agent = {
      id: SessionId('session-record-reedit-discard'), session: { get events() { return events } },
    } as unknown as Agent
    const signal = new AbortController().signal
    const args = { source_ref: 'arkme-source-v1.secret', item_uid: 'record-secret-1', discard_draft: true }

    const prepared = await ctx.tools.execute({
      callId: CallId('record-reedit-discard-prepare'), name: 'arkme_record_reedit', arguments: args, agent, signal,
    })
    expect(prepared.isError ? '' : prepared.value).toContain('线上快记')
    expect(prepared.isError ? '' : prepared.value).toContain('不再需要的草稿')
    expect(discardRecordReeditDraft).not.toHaveBeenCalled()

    events.push({
      seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认放弃' }] },
    })
    const discarded = await ctx.tools.execute({
      callId: CallId('record-reedit-discard-confirm'), name: 'arkme_record_reedit', arguments: args, agent, signal,
    })
    expect(discarded.isError).toBe(false)
    expect(discarded.isError ? '' : discarded.value).toContain('本机草稿已放弃')
    expect(discarded.isError ? '' : discarded.value).not.toContain('record-secret-1')
    expect(discardRecordReeditDraft).toHaveBeenCalledWith(discardContext)
    expect(commitRecordReedit).not.toHaveBeenCalled()
  })

  it('rechecks the private-chat peer after confirmation before a ban write', async () => {
    const ctx = await setup()
    const sourceRef = 'arkme-source-v1.account-bound'
    const userBanStatus = vi
      .fn()
      .mockResolvedValueOnce({ sourceRef, targetUserId: 91, displayName: '小林', exists: false, banned: false })
      .mockResolvedValueOnce({ sourceRef, targetUserId: 92, displayName: '小周', exists: false, banned: false })
    const banPrivateChatUser = vi.fn()
    await mountArkmeTools(ctx, 'business', {
      ...ports, userBanStatus, banPrivateChatUser,
    } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '封禁这个私聊用户' }], source: { kind: 'user' } } },
    ])
    const agent = {
      id: SessionId('session-user-ban-target-fence'), session: { get events() { return events } },
    } as unknown as Agent
    const signal = new AbortController().signal
    const args = { source_ref: sourceRef, remark: '违规操作' }

    const prepared = await ctx.tools.execute({
      callId: CallId('user-ban-prepare'), name: 'arkme_user_ban', arguments: args, agent, signal,
    })
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(prepared.isError ? '' : prepared.value).toContain('其他仅离线验 JWT 的服务中，旧 Access Token 最迟约 1 小时失效')
    expect(banPrivateChatUser).not.toHaveBeenCalled()

    events.push({
      seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '确认封禁' }], source: { kind: 'user' } },
    })
    const confirmed = await ctx.tools.execute({
      callId: CallId('user-ban-confirm'), name: 'arkme_user_ban', arguments: args, agent, signal,
    })
    expect(confirmed.isError).toBe(true)
    expect(confirmed.isError ? confirmed.error.message : '').toContain('封禁目标已变化')
    expect(userBanStatus).toHaveBeenCalledTimes(2)
    expect(banPrivateChatUser).not.toHaveBeenCalled()
  })

  it('binds background-sound confirmation to the account verified during prepare', async () => {
    const ctx = await setup()
    let userId = 42
    const writes: number[] = []
    const backgroundSoundPreference = vi.fn(async () => ({ userId, found: true, enabled: true }))
    const updateBackgroundSoundPreference = vi.fn(async (enabled: boolean, _signal?: AbortSignal, expectedUserId?: number) => {
      if (expectedUserId !== userId) throw new Error('账号已切换，本次背景音设置未保存')
      writes.push(userId)
      return { userId, found: true, enabled }
    })
    await mountArkmeTools(ctx, 'business', {
      ...ports, backgroundSoundPreference, updateBackgroundSoundPreference,
    } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '关闭背景音' }], source: { kind: 'user' } } },
    ])
    const agent = {
      id: SessionId('session-background-sound-account-fence'), session: { get events() { return events } },
    } as unknown as Agent
    const signal = new AbortController().signal

    const prepared = await ctx.tools.execute({
      callId: CallId('prepare'), name: 'arkme_background_sound_disable', arguments: {}, agent, signal,
    })
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(backgroundSoundPreference).toHaveBeenCalledOnce()
    expect(updateBackgroundSoundPreference).not.toHaveBeenCalled()

    userId = 43
    events.push({
      seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '确认关闭' }], source: { kind: 'user' } },
    })
    const confirmed = await ctx.tools.execute({
      callId: CallId('confirm'), name: 'arkme_background_sound_disable', arguments: {}, agent, signal,
    })
    expect(confirmed.isError).toBe(true)
    expect(updateBackgroundSoundPreference).toHaveBeenCalledWith(false, signal, 42)
    expect(writes).toEqual([])
  })

  it('reads World voiceprint social context without entering the write confirmation flow', async () => {
    const ctx = await setup()
    const worldVoiceprintSocialContext = vi.fn(async () => ({ relations: [{
      type: 'world_interaction' as const,
      displayLine: '你们曾在世界回应过彼此',
      reasonCode: 'relationship_world',
      reasonLabel: '因为我们在世界里回应过彼此',
    }] }))
    await mountArkmeTools(ctx, 'business', {
      ...ports,
      worldVoiceprintSocialContext,
    } as unknown as ArkmeToolPorts)
    const signal = new AbortController().signal
    const result = await ctx.tools.execute({
      callId: CallId('social-context'),
      name: 'arkme_world_voiceprint_social_context',
      arguments: { record_ref: 'arkme-world-record-v1.opaque', force_refresh: true },
      signal,
    })

    expect(result.isError).toBe(false)
    expect(result.isError ? '' : result.value).toContain('你们曾在世界回应过彼此')
    expect(worldVoiceprintSocialContext).toHaveBeenCalledWith('arkme-world-record-v1.opaque', {
      forceRefresh: true,
      signal,
    })
  })

  it('adds and withdraws attachment-phase tools with the dependency fiber', async () => {
    const ctx = await setup()
    const tools = await mountArkmeTools(ctx, 'business')
    const names = () => ctx.tools.schemas().map(schema => schema.name)
    expect(names()).not.toContain('arkme_image_read')

    const attachments = await ctx.plugin(RecordingAttachmentStore)
    await new Promise(resolve => setImmediate(resolve))
    expect(names()).toContain('arkme_image_read')
    expect((await ctx.systemPrompt.assemble()).sections.find(section => section.name === 'tool:arkme')?.text)
      .toContain('arkme_image_read')

    await attachments.dispose()
    expect(names()).not.toContain('arkme_image_read')
    expect((await ctx.systemPrompt.assemble()).sections.find(section => section.name === 'tool:arkme')?.text)
      .not.toContain('arkme_image_read')

    const remounted = await ctx.plugin(RecordingAttachmentStore)
    await new Promise(resolve => setImmediate(resolve))
    expect(names()).toContain('arkme_image_read')
    await tools.dispose()
    expect(names()).toEqual([])
    await remounted.dispose()
  })
})

describe('recording import write authorization', () => {
  async function directoryFixture() {
    const ctx = await setup()
    const prepared = preparedDirectory()
    const prepareRecordingDirectory = vi.fn(async () => prepared)
    const importRecordingDirectory = vi.fn(async () => directoryResult())
    const backgroundSoundPreference = vi.fn<ArkmeToolPorts['backgroundSoundPreference']>(async () => ({
      userId: 42, found: true, enabled: true, eligible: true, eligibilityReason: 'eligible',
    }))
    const updateBackgroundSoundPreference = vi.fn<ArkmeToolPorts['updateBackgroundSoundPreference']>(async () => ({
      userId: 42, found: true, enabled: false, eligible: true, eligibilityReason: 'eligible',
    }))
    await mountArkmeTools(ctx, 'business', { ...ports, prepareRecordingDirectory, importRecordingDirectory, backgroundSoundPreference, updateBackgroundSoundPreference })
    const events = sessionEvents()
    const agent = { id: SessionId('directory-intent'), session: { get events() { return events } } } as unknown as Agent
    let call = 0
    const args = { action: 'prepare', directory_path: '/recordings' }
    const invoke = (arguments_: Record<string, unknown> = args, signal = new AbortController().signal) => ctx.tools.execute({
      callId: CallId(`directory-${++call}`), name: 'arkme_recording_import_folder', arguments: arguments_, agent, signal,
    })
    const message = (text: string) => {
      appendAssistantQuestion(events)
      events.push({ seq: events.length + 1, type: 'user/message',
        data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    }
    return { ctx, prepared, prepareRecordingDirectory, importRecordingDirectory, backgroundSoundPreference, updateBackgroundSoundPreference, agent, args, invoke, message }
  }

  it.each(['preparing', 'uploading'] as const)('lets another business tool finish while a directory is %s', async phase => {
    const f = await directoryFixture()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    if (phase === 'uploading') {
      await f.invoke()
      f.message('确认上传')
      f.importRecordingDirectory.mockImplementationOnce(async () => { await gate; return directoryResult() })
    } else f.prepareRecordingDirectory.mockImplementationOnce(async () => { await gate; return f.prepared })
    const directory = f.invoke({ ...f.args, action: phase === 'preparing' ? 'prepare' : 'upload' })
    try {
      await vi.waitFor(() => expect(phase === 'preparing' ? f.prepareRecordingDirectory : f.importRecordingDirectory).toHaveBeenCalledOnce())
      f.message('关闭文字背景音')
      const invokeOther = (call: string) => f.ctx.tools.execute({
        callId: CallId(call), name: 'arkme_background_sound_disable', arguments: {}, agent: f.agent,
        signal: new AbortController().signal,
      })
      const prepared = await invokeOther('background-prepare')
      expect(prepared.isError).toBe(false)
      expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
      f.message('确认关闭')
      expect((await invokeOther('background-confirm')).isError).toBe(false)
      expect(f.updateBackgroundSoundPreference).toHaveBeenCalledOnce()
    } finally { release() }
    const result = await directory
    expect(result.isError).toBe(phase === 'preparing')
    expect(f.importRecordingDirectory).toHaveBeenCalledTimes(phase === 'preparing' ? 0 : 1)
    expect((await f.invoke()).isError).toBe(false)
  })

  it('preserves the human confirmation when a missing action is corrected to upload', async () => {
    const f = await directoryFixture()
    await f.invoke({ ...f.args, action: 'prepare' })
    f.message('确认')
    const missing = await f.invoke({ directory_path: f.args.directory_path })
    const corrected = await f.invoke({ ...f.args, action: 'upload' })
    expect(missing.isError).toBe(true)
    expect(corrected.isError).toBe(false)
    expect(corrected.isError ? '' : corrected.value).not.toContain('confirmation_required')
    expect(f.prepareRecordingDirectory).toHaveBeenCalledOnce()
    expect(f.importRecordingDirectory).toHaveBeenCalledExactlyOnceWith(
      { directoryPath: '/recordings', recursive: true, ownership: 'self' }, f.prepared, expect.any(AbortSignal),
    )
  })

  it('refreshes the same directory after refusal without treating the read as upload confirmation', async () => {
    const f = await directoryFixture()
    await f.invoke()
    f.message('取消，这次先不上传')
    f.message('重新看一下这个目录现在还剩哪些录音需要上传')
    const refreshed = await f.invoke()
    expect(refreshed.isError).toBe(false)
    expect(refreshed.isError ? '' : refreshed.value).toContain('confirmation_required')
    expect(f.prepareRecordingDirectory).toHaveBeenCalledTimes(2)
    expect(f.importRecordingDirectory).not.toHaveBeenCalled()
    const earlyUpload = await f.invoke({ ...f.args, action: 'upload' })
    expect(earlyUpload.isError ? '' : earlyUpload.value).toContain('confirmation_required')
    expect(f.importRecordingDirectory).not.toHaveBeenCalled()
  })

  it('repeated preparation refreshes the snapshot and only explicit upload commits it after a human message', async () => {
    const f = await directoryFixture()
    await f.invoke()
    const refreshed = { ...f.prepared, scan: { ...f.prepared.scan, files: f.prepared.scan.files.map(file => ({ ...file, sourceSnapshot: 'refreshed-source' })) } }
    f.prepareRecordingDirectory.mockResolvedValue(refreshed)
    await f.invoke({ ...f.args, action: 'prepare' })
    const early = await f.invoke({ ...f.args, action: 'upload', recursive: true, ownership: 'self' })
    expect(early.isError ? '' : early.value).toContain('confirmation_required')
    expect(f.importRecordingDirectory).not.toHaveBeenCalled()
    f.message('确认上传')
    const uploaded = await f.invoke({ ...f.args, action: 'upload', recursive: true, ownership: 'self' })
    expect(uploaded.isError).toBe(false)
    expect(f.prepareRecordingDirectory).toHaveBeenCalledTimes(2)
    expect(f.importRecordingDirectory).toHaveBeenCalledExactlyOnceWith(
      { directoryPath: '/recordings', recursive: true, ownership: 'self' }, refreshed, expect.any(AbortSignal),
    )
  })

  it('prepares an explicit upload without an existing confirmation instead of writing immediately', async () => {
    const f = await directoryFixture()
    const response = await f.invoke({ ...f.args, action: 'upload' })
    expect(response.isError ? '' : response.value).toContain('confirmation_required')
    expect(f.prepareRecordingDirectory).toHaveBeenCalledOnce()
    expect(f.importRecordingDirectory).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'omitted to empty times', prepare: {}, upload: { start_times: [] }, expectedTimes: undefined },
    { name: 'empty to omitted times', prepare: { start_times: [] }, upload: {}, expectedTimes: undefined },
    {
      name: 'reordered per-file times',
      prepare: { start_times: [
        { relative_path: 'b.wav', start_at_millis: 1_700_000_001_000 },
        { relative_path: 'a.wav', start_at_millis: 1_700_000_000_000 },
      ] },
      upload: { start_times: [
        { relative_path: 'a.wav', start_at_millis: 1_700_000_000_000 },
        { relative_path: 'b.wav', start_at_millis: 1_700_000_001_000 },
      ] },
      expectedTimes: [
        { relativePath: 'a.wav', startAtMillis: 1_700_000_000_000 },
        { relativePath: 'b.wav', startAtMillis: 1_700_000_001_000 },
      ],
    },
  ])('keeps one confirmation for equivalent directory arguments: $name', async ({ prepare, upload, expectedTimes }) => {
    const f = await directoryFixture()
    await f.invoke({ ...f.args, ...prepare })
    f.message('确认上传')
    const result = await f.invoke({ ...f.args, ...upload, action: 'upload' })
    expect(result.isError).toBe(false)
    expect(result.isError ? '' : result.value).not.toContain('confirmation_required')
    const input = { directoryPath: '/recordings', recursive: true, ownership: 'self',
      ...(expectedTimes === undefined ? {} : { startTimes: expectedTimes }) }
    expect(f.prepareRecordingDirectory).toHaveBeenCalledExactlyOnceWith(input, expect.any(AbortSignal))
    expect(f.importRecordingDirectory).toHaveBeenCalledExactlyOnceWith(input, f.prepared, expect.any(AbortSignal))
  })

  it('requires fresh confirmation for an expired explicit upload', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_788_500_000_000)
    try {
      const f = await directoryFixture()
      await f.invoke()
      now.mockReturnValue(1_788_500_600_001)
      f.message('确认上传')
      const expired = await f.invoke({ ...f.args, action: 'upload' })
      expect(expired.isError ? '' : expired.value).toContain('confirmation_required')
      expect(f.prepareRecordingDirectory).toHaveBeenCalledTimes(2)
      expect(f.importRecordingDirectory).not.toHaveBeenCalled()
      f.message('确认')
      expect((await f.invoke({ ...f.args, action: 'upload' })).isError).toBe(false)
      expect(f.importRecordingDirectory).toHaveBeenCalledOnce()
    } finally { now.mockRestore() }
  })

  it.each([
    { directory_path: '/other-recordings' }, { recursive: false }, { ownership: 'other' },
    { start_times: [{ relative_path: 'meeting.wav', start_at_millis: 1_700_000_000_000 }] },
  ])('reconfirms changed directory scope before upload: %j', async changed => {
    const f = await directoryFixture()
    await f.invoke()
    f.message('改成这个范围上传')
    const args = { ...f.args, ...changed, action: 'upload' }
    const response = await f.invoke(args)
    expect(response.isError ? '' : response.value).toContain('confirmation_required')
    expect(f.prepareRecordingDirectory).toHaveBeenCalledTimes(2)
    expect(f.importRecordingDirectory).not.toHaveBeenCalled()
    f.message('确认上传')
    expect((await f.invoke(args)).isError).toBe(false)
    expect(f.importRecordingDirectory).toHaveBeenCalledOnce()
  })

  it('blocks concurrent upload during preparation and releases other business confirmations after cancellation', async () => {
    const f = await directoryFixture()
    const controller = new AbortController()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    f.prepareRecordingDirectory.mockImplementationOnce(async () => { await gate; controller.signal.throwIfAborted(); return f.prepared })
    const preparing = f.invoke(f.args, controller.signal)
    try {
      await vi.waitFor(() => expect(f.prepareRecordingDirectory).toHaveBeenCalledOnce())
      const concurrent = await f.invoke({ ...f.args, action: 'upload' })
      expect(concurrent.isError).toBe(true)
      expect(f.importRecordingDirectory).not.toHaveBeenCalled()
      controller.abort()
    } finally { release(); await preparing }
    const background = await f.ctx.tools.execute({ callId: CallId('after-directory-abort'), name: 'arkme_background_sound_disable',
      arguments: {}, agent: f.agent, signal: new AbortController().signal })
    expect(background.isError ? '' : background.value).toContain('confirmation_required')
    expect(f.backgroundSoundPreference).toHaveBeenCalledOnce()
  })

  it('does not replace another business confirmation during an unsolicited directory preparation', async () => {
    const f = await directoryFixture()
    await f.ctx.tools.execute({ callId: CallId('pending-background'), name: 'arkme_background_sound_disable',
      arguments: {}, agent: f.agent, signal: new AbortController().signal })
    expect((await f.invoke()).isError).toBe(true)
    expect(f.prepareRecordingDirectory).not.toHaveBeenCalled()
    f.message('先检查这个录音目录')
    const prepared = await f.invoke()
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(f.importRecordingDirectory).not.toHaveBeenCalled()
  })

  it('executes a confirmed upload only once when another upload call arrives concurrently', async () => {
    const f = await directoryFixture()
    await f.invoke()
    f.message('确认上传')
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const result = directoryResult()
    f.importRecordingDirectory.mockImplementationOnce(async () => { await gate; return result })
    const uploading = f.invoke({ ...f.args, action: 'upload' })
    try {
      await vi.waitFor(() => expect(f.importRecordingDirectory).toHaveBeenCalledOnce())
      const concurrent = await f.invoke({ ...f.args, action: 'upload' })
      expect(concurrent.isError).toBe(true)
      expect(JSON.stringify(concurrent)).toContain('正在执行')
      expect(f.importRecordingDirectory).toHaveBeenCalledOnce()
    } finally { release(); await uploading }
  })

  it('returns an empty preflight without confirmation or an import execution', async () => {
    const f = await directoryFixture()
    f.prepareRecordingDirectory.mockResolvedValue({ ...f.prepared, scan: { ...f.prepared.scan, files: [] }, preview: [] })
    const response = await f.invoke()
    expect(response.isError).toBe(false)
    expect(response.isError ? '' : response.value).not.toContain('confirmation_required')
    expect(response.isError ? '' : response.value).toContain('"total": 0')
    expect(f.importRecordingDirectory).not.toHaveBeenCalled()
  })

  it('returns a read-only summary without confirmation when every recording is already uploaded', async () => {
    const ctx = await setup()
    const prepared = preparedDirectory([{ relativePath: 'recording.wav', outcome: 'matched_uploaded' }])
    const prepareRecordingDirectory = vi.fn(async () => prepared)
    const importRecordingDirectory = vi.fn(async () => directoryResult([{ relativePath: 'recording.wav', outcome: 'matched_uploaded' }]))
    await mountArkmeTools(ctx, 'business', { ...ports, prepareRecordingDirectory, importRecordingDirectory })
    const agent = { id: SessionId('all-uploaded-folder'), session: { events: [] } } as unknown as Agent
    const output = await ctx.tools.execute({ callId: CallId('folder-preflight'), name: 'arkme_recording_import_folder',
      arguments: { action: 'prepare', directory_path: '/recordings' }, agent, signal: new AbortController().signal })
    expect(output.isError).toBe(false)
    expect(output.isError ? '' : output.value).not.toContain('confirmation_required')
    expect(output.isError ? '' : output.value).toContain('matched_uploaded')
    expect(output.isError ? '' : output.value).toContain('"total": 1')
    expect(importRecordingDirectory).not.toHaveBeenCalled()
    expect(prepareRecordingDirectory).toHaveBeenCalledWith({ directoryPath: '/recordings', recursive: true, ownership: 'self' }, expect.any(AbortSignal))
  })

  it('identifies exceptional files before confirmation and refreshes the plan when recording times are supplied', async () => {
    const ctx = await setup()
    const preview: PreparedRecordingDirectory['preview'] = [
      { relativePath: '20260901-100000.wav', outcome: 'pending_upload' },
      { relativePath: 'unknown-one.wav', outcome: 'time_required' },
      { relativePath: 'nested/unknown-two.wav', outcome: 'time_required' },
      { relativePath: 'collision.wav', outcome: 'conflict' },
      { relativePath: 'broken.wav', outcome: 'invalid', errorCode: 'private-details-must-stay-in-host' },
    ]
    const captured = preparedDirectory(preview)
    const prepareRecordingDirectory = vi.fn(async () => captured)
    const importRecordingDirectory = vi.fn(async () => directoryResult(preview.map(item => ({
      ...item, outcome: item.outcome === 'conflict' || item.outcome === 'invalid' ? item.outcome : 'uploaded',
    }))))
    await mountArkmeTools(ctx, 'business', { ...ports, prepareRecordingDirectory, importRecordingDirectory })
    const events = sessionEvents()
    const agent = { id: SessionId('mixed-directory-confirmation'), session: { get events() { return events } } } as unknown as Agent
    const signal = new AbortController().signal
    const args = { action: 'prepare', directory_path: '/private/recordings' }
    const first = await ctx.tools.execute({ callId: CallId('mixed-preflight'), name: 'arkme_recording_import_folder', arguments: args, agent, signal })
    expect(first.isError).toBe(false)
    const text = first.isError ? '' : first.value
    expect(text).toContain('confirmation_required')
    for (const item of preview.slice(1)) expect(text).toContain(item.relativePath)
    expect(text).not.toContain('private-details-must-stay-in-host')
    expect(text).not.toContain('expectedUserId')
    expect(importRecordingDirectory).not.toHaveBeenCalled()

    const revised: PreparedRecordingDirectory = { ...captured, preview: preview.map(item => item.outcome === 'time_required'
      ? { ...item, outcome: 'pending_upload' } : item) }
    prepareRecordingDirectory.mockResolvedValue(revised)
    events.push({ seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '这两个文件都是9月1日上午录的，补上时间再确认' }], source: { kind: 'user' } } })
    const corrected = { ...args, start_times: [
      { relative_path: 'unknown-one.wav', start_at_millis: 1_788_228_000_000 },
      { relative_path: 'nested/unknown-two.wav', start_at_millis: 1_788_231_600_000 },
    ] }
    const next = await ctx.tools.execute({ callId: CallId('corrected-preflight'), name: 'arkme_recording_import_folder', arguments: corrected, agent, signal })
    expect(next.isError ? '' : next.value).toContain('待上传 3')
    expect(next.isError ? '' : next.value).toContain('时间待补 0')
    expect(importRecordingDirectory).not.toHaveBeenCalled()
    appendAssistantQuestion(events, next)
    events.push({ seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '确认上传' }], source: { kind: 'user' } } })
    const done = await ctx.tools.execute({ callId: CallId('mixed-confirmed'), name: 'arkme_recording_import_folder', arguments: { ...corrected, action: 'upload' }, agent, signal })
    expect(done.isError).toBe(false)
    expect(prepareRecordingDirectory).toHaveBeenCalledTimes(2)
    expect(importRecordingDirectory).toHaveBeenCalledExactlyOnceWith({
      directoryPath: '/private/recordings', recursive: true, ownership: 'self',
      startTimes: [
        { relativePath: 'nested/unknown-two.wav', startAtMillis: 1_788_231_600_000 },
        { relativePath: 'unknown-one.wav', startAtMillis: 1_788_228_000_000 },
      ],
    }, revised, signal)
  })

  it('captures the directory scope before confirmation and imports that snapshot after confirmation', async () => {
    const ctx = await setup()
    const captured = preparedDirectory()
    const prepareRecordingDirectory = vi.fn(async () => captured)
    const importRecordingDirectory = vi.fn(async () => directoryResult())
    await mountArkmeTools(ctx, 'business', { ...ports, prepareRecordingDirectory, importRecordingDirectory })
    const events = sessionEvents([
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '导入这个目录及子目录的录音，归属其他' }], source: { kind: 'user' } } },
    ])
    const agent = { id: SessionId('recording-directory-confirmation'), session: { get events() { return events } } } as unknown as Agent
    const signal = new AbortController().signal
    const args = { action: 'prepare', directory_path: '/private/folder', ownership: 'other' }
    const prepared = await ctx.tools.execute({ callId: CallId('prepare-directory'), name: 'arkme_recording_import_folder', arguments: args, agent, signal })
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(prepared.isError ? '' : prepared.value).toContain('子目录')
    expect(prepared.isError ? '' : prepared.value).toContain('其他')
    expect(prepared.isError ? '' : prepared.value).toContain('/private/folder')
    expect(prepared.isError ? '' : prepared.value).toContain('待上传 1')
    expect(prepared.isError ? '' : prepared.value).toContain('已匹配上传 0')
    expect(prepareRecordingDirectory).toHaveBeenCalledOnce()
    expect(importRecordingDirectory).not.toHaveBeenCalled()
    prepareRecordingDirectory.mockResolvedValue({ ...captured, expectedUserId: 77 })
    appendAssistantQuestion(events, prepared)
    events.push({ seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '确认' }], source: { kind: 'user' } } })
    const confirmed = await ctx.tools.execute({ callId: CallId('confirm-directory'), name: 'arkme_recording_import_folder', arguments: { ...args, action: 'upload' }, agent, signal })
    expect(confirmed.isError).toBe(false)
    expect(prepareRecordingDirectory).toHaveBeenCalledOnce()
    expect(importRecordingDirectory).toHaveBeenCalledWith(
      { directoryPath: '/private/folder', recursive: true, ownership: 'other' }, captured, signal,
    )
  })

  it.each([
    { action: 'upload', file_ref: 'arkme-file-v1.00000000-0000-4000-8000-000000000001', start_at_millis: 1_700_000_000_000 },
    { action: 'retry', import_ref: 'opaque-import', revision: 3 },
  ])('confirms $action while status remains a direct read', async args => {
    const ctx = await setup()
    const job = { importRef: 'opaque-import', phase: 'prepared', revision: 3 }
    const importRecordingFile = vi.fn(async () => job)
    const retryRecordingImport = vi.fn(async () => job)
    const recordingImportStatus = vi.fn(async () => job)
    await mountArkmeTools(ctx, 'business', { ...ports, importRecordingFile, retryRecordingImport, recordingImportStatus } as unknown as ArkmeToolPorts)
    const events = sessionEvents([
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '导入这份录音' }], source: { kind: 'user' } } },
    ])
    const agent = { id: SessionId(`recording-${args.action}`), session: { get events() { return events } } } as unknown as Agent
    const signal = new AbortController().signal
    const prepared = await ctx.tools.execute({ callId: CallId('prepare'), name: 'arkme_recording_import', arguments: args, agent, signal })
    expect(prepared.isError ? '' : prepared.value).toContain('confirmation_required')
    expect(importRecordingFile).not.toHaveBeenCalled()
    expect(retryRecordingImport).not.toHaveBeenCalled()
    const status = await ctx.tools.execute({ callId: CallId('status'), name: 'arkme_recording_import', arguments: { action: 'status', import_ref: 'opaque-import' }, signal })
    expect(status.isError).toBe(false)
    expect(status.isError ? '' : status.value).not.toContain('confirmation_required')
    expect(recordingImportStatus).toHaveBeenCalledWith('opaque-import')
    // Reading status must not replace the pending write confirmation.
    events.push({ seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '确认' }], source: { kind: 'user' } } })
    const confirmed = await ctx.tools.execute({ callId: CallId('confirm'), name: 'arkme_recording_import', arguments: args, agent, signal })
    expect(confirmed.isError).toBe(false)
    expect(args.action === 'upload' ? importRecordingFile : retryRecordingImport).toHaveBeenCalledOnce()
  })

  it('rejects a recording write outside a human Agent session', async () => {
    const ctx = await setup()
    const importRecordingFile = vi.fn(async () => ({ phase: 'prepared' }))
    await mountArkmeTools(ctx, 'business', { ...ports, importRecordingFile } as unknown as ArkmeToolPorts)
    const result = await ctx.tools.execute({
      callId: CallId('unscoped'), name: 'arkme_recording_import',
      arguments: { action: 'upload', file_ref: 'arkme-file-v1.00000000-0000-4000-8000-000000000001', start_at_millis: 1_700_000_000_000 },
      signal: new AbortController().signal,
    })
    expect(result.isError).toBe(true)
    expect(importRecordingFile).not.toHaveBeenCalled()
  })
  it('requires a later human confirmation for exact Team edits and redacts private snapshot output',async()=>{
    const ctx=await setup(),revisionUid='11111111-1111-4111-8111-111111111111'
    const editTeamMessage=vi.fn(async()=>({version:2})),readTeamEditReceipt=vi.fn(async()=>({revisionUid,accepted:false}))
    const readTeamMessageSnapshot=vi.fn(async()=>({schemaVersion:1,recorded:true,version:1,snapshotVersion:1,captureStates:{device:'recorded',location:'recorded'},detail:{itemUid:'opaque',textContent:'',backgroundSound:'unknown',startAtMillis:1000,captureContext:{clientName:'private-device'},locationCapture:{latitude:30,longitude:120}}}))
    const preflightTeamMessages=vi.fn(async()=>[{own:true,canEdit:true,version:1,content:{template_kind:1,text_content:'original'}}])
    const registration=await mountArkmeTools(ctx,'business',{...ports,editTeamMessage,readTeamEditReceipt,readTeamMessageSnapshot,preflightTeamMessages} as unknown as ArkmeToolPorts)
    const events=sessionEvents([{type:'user/message',data:{content:[{type:'text',text:'帮我修改这条团队消息'}],source:{kind:'user'}}}])
    const agent={id:SessionId('team-snapshot'),session:{get events(){return events}}} as unknown as Agent,signal=new AbortController().signal
    const read=await ctx.tools.execute({name:'arkme_team_messages',callId:CallId('snapshot-read'),arguments:{snapshot:true,conversation_ref:'conversation',message_ref:'message'},agent,signal})
    expect(read.isError).toBe(false);expect(JSON.stringify(read)).not.toMatch(/private-device|latitude|longitude/)
    const args={conversation_ref:'conversation',message_ref:'message',version:1,revision_uid:revisionUid,text:'new'}
    const first=await ctx.tools.execute({name:'arkme_team_message_edit',callId:CallId('edit-prepare'),arguments:args,agent,signal})
    expect(first.isError?'':first.value).toContain('confirmation_required');expect(editTeamMessage).not.toHaveBeenCalled();expect(readTeamEditReceipt).not.toHaveBeenCalled()
    appendAssistantQuestion(events, first)
    events.push({type:'user/message',data:{content:[{type:'text',text:'确认'}],source:{kind:'user'}}})
    const accepted=await ctx.tools.execute({name:'arkme_team_message_edit',callId:CallId('edit-confirmed'),arguments:args,agent,signal})
    expect(accepted.isError).toBe(false);expect(editTeamMessage).toHaveBeenCalledOnce();expect(editTeamMessage.mock.calls[0]![0]).toMatchObject({revisionUid,version:1})
    await registration.dispose()
  })

})
it('discovers account/points tools and fences preference changes behind a current human confirmation and CAS',async()=>{
 const ctx=await setup(),settings={accountScope:'test:42',revision:8,enabled:true,models:[],connectors:[],scenes:[],preferences:{default_route:'',scenes:{},points_fallback:false},api_key:'must-not-cross-tool'}
 const save=vi.fn(async()=>({...settings,revision:9})),mounted=await mountArkmeTools(ctx,'business',{...ports,accountModels:async()=>settings,accountModelPreferences:save}as unknown as ArkmeToolPorts)
 const events=sessionEvents(),agent={id:SessionId('account-model-change'),session:{events}}as unknown as Agent
 const names=ctx.tools.schemas(agent).map(tool=>tool.name)
 expect(names).toContain('arkme_account_models');expect(names).toContain('arkme_ai_points_statistics');expect(names).toContain('arkme_ai_points_consumption_range')
 const invoke=(name:string,id:string,args:Record<string,unknown>={})=>ctx.tools.execute({callId:CallId(id),name,arguments:args,agent,signal:new AbortController().signal})
 expect(JSON.stringify(await invoke('arkme_account_models','query'))).not.toContain('must-not-cross-tool')
 expect(JSON.stringify(await invoke('arkme_account_model_binding','bind'))).toContain('credential_entry_required')
 const args={route:'system-default'}
 expect(JSON.stringify(await invoke('arkme_account_model_preference','prepare',args))).toContain('confirmation_required');expect(save).not.toHaveBeenCalled()
 events.push({type:'user/message',data:{source:{kind:'plugin'},content:[{type:'text',text:'确认'}]}})
 await invoke('arkme_account_model_preference','untrusted',args);expect(save).not.toHaveBeenCalled()
 appendAssistantQuestion(events)
 events.push({type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'确认'}]}})
 await invoke('arkme_account_model_preference','commit',args)
 expect(save).toHaveBeenCalledWith('test:42',8,expect.objectContaining({default_route:'system-default',points_fallback:false}),expect.any(AbortSignal))
 await mounted.dispose()
})
it('fences arkme_beans_buy_ai_points behind prepared balance/product confirmation and binds accountScope across prepare/commit',async()=>{
 const ctx=await setup()
 let activeScope='test:42'
 const beansWallet=vi.fn(async()=>({accountScope:activeScope,unit:'jiwo_beans' as const,beansPerCny:10,pointsPerBean:10,availableBeans:300,accountVersion:1,updatedAt:1000}))
 const beansAiPointsProducts=vi.fn(async()=>({accountScope:activeScope,products:[
  {productCode:'ai_points_600',title:'600 AI 积分',beanCost:60,points:600,creditNanoCny:'6000000000',sortOrder:10,enabled:true},
  {productCode:'ai_points_1800',title:'1800 AI 积分',beanCost:180,points:1800,creditNanoCny:'18000000000',sortOrder:20,enabled:true},
 ]}))
 const purchaseAiPointsWithBeans=vi.fn(async(input:{productCode:string;clientRequestId:string},scope?:string)=>({
  order:{accountScope:scope??'test:42',orderId:'spend_1',bizType:'ai_points',productCode:input.productCode,title:'600 AI 积分',beanCost:60,points:600,creditNanoCny:'6000000000',status:'completed' as const,createdAt:1000},
  wallet:{accountScope:scope??'test:42',unit:'jiwo_beans' as const,availableBeans:240,beansPerCny:10,pointsPerBean:10,accountVersion:2,updatedAt:1001},
 }))
 const mounted=await mountArkmeTools(ctx,'business',{...ports,beansWallet,beansAiPointsProducts,purchaseAiPointsWithBeans}as unknown as ArkmeToolPorts)
 const events=sessionEvents(),agent={id:SessionId('beans-buy-ai-points'),session:{events}}as unknown as Agent
 const names=ctx.tools.schemas(agent).map(tool=>tool.name)
 expect(names).toEqual(expect.arrayContaining(['arkme_beans_wallet','arkme_beans_ledger','arkme_beans_catalog','arkme_beans_buy_ai_points']))
 const args={productCode:'ai_points_600',clientRequestId:'11111111-1111-4111-8111-111111111111'}
 const invoke=(id:string,input:Record<string,unknown>=args)=>ctx.tools.execute({callId:CallId(id),name:'arkme_beans_buy_ai_points',arguments:input,agent,signal:new AbortController().signal})
 const prepared=JSON.stringify(await invoke('prepare'))
 expect(prepared).toContain('confirmation_required')
 expect(prepared).toContain('60 即我豆')
 expect(prepared).toContain('600 AI 积分')
 expect(prepared).not.toContain('发表')
 expect(purchaseAiPointsWithBeans).not.toHaveBeenCalled()
 events.push({type:'user/message',data:{source:{kind:'plugin'},content:[{type:'text',text:'确认'}]}})
 expect(JSON.stringify(await invoke('untrusted'))).toContain('confirmation_required')
 expect(purchaseAiPointsWithBeans).not.toHaveBeenCalled()
 appendAssistantQuestion(events)
 events.push({type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'确认兑换'}]}})
 expect(JSON.stringify(await invoke('changed',{...args,productCode:'ai_points_1800'}))).toContain('confirmation_required')
 expect(purchaseAiPointsWithBeans).not.toHaveBeenCalled()
 events.push({type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'还是兑换 600 AI 积分'}]}})
 expect(JSON.stringify(await invoke('reprepare',args))).toContain('confirmation_required')
 events.push({type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'确认'}]}})
 activeScope='test:99'
 const committed=await invoke('commit',args)
 expect(committed.isError).toBe(false)
 expect(purchaseAiPointsWithBeans).toHaveBeenCalledExactlyOnceWith({productCode:'ai_points_600',clientRequestId:'11111111-1111-4111-8111-111111111111'},'test:42',expect.any(AbortSignal))
 await mounted.dispose()
})

it.each([
  ['arkme_world_publish_text', { text: 'hello world' }, 'publishWorldTextForConversation'],
  ['arkme_bot_create', { name: 'helper', provider: 'webhook' }, 'createBot'],
  ['arkme_group_bot_add', { group_source_ref: 'g1', bot_ref: 'b1' }, 'addGroupBot'],
  ['arkme_group_bot_remove', { group_source_ref: 'g1', bot_ref: 'b1' }, 'removeGroupBot'],
  ['arkme_call_start', { source_ref: 'p1', media_type: 'audio' }, 'requestOutgoingCall'],
  ['arkme_direct_text_send', { recipient_arkme_id: 'alice', text: 'hi' }, 'sendDirectText'],
  ['arkme_ai_video', { action: 'create', recording_uid: 'rec1', utterances: [{ start_offset_ms: 0, end_offset_ms: 1000, text: 'hi' }] }, 'aiVideoCreate'],
  ['arkme_text_ai_video', { action: 'create', texts: ['hello'] }, 'textAiVideoCreate'],
  ['arkme_copy_link_extend', { sid: '0123456789abcdef', text: 'comment' }, 'extendMessageCopyLink'],
] as const)('requires conversational confirmation for high-risk write tool %s', async (toolName, args, portMethod) => {
  const ctx = await setup()
  const spy = vi.fn(async () => ({}))
  const mounted = await mountArkmeTools(ctx, 'business', { ...ports, [portMethod]: spy } as unknown as ArkmeToolPorts)
  const events = sessionEvents()
  const agent = { id: SessionId(`confirm-${toolName}`), session: { events } } as unknown as Agent
  const result = await ctx.tools.execute({
    callId: CallId(`call-${toolName}`),
    name: toolName,
    arguments: args as Record<string, unknown>,
    agent,
    signal: new AbortController().signal,
  })
  expect(JSON.stringify(result)).toContain('confirmation_required')
  expect(spy).not.toHaveBeenCalled()
  await mounted.dispose()
})

it('blocks arkme_world_publish_text on missing prompt, question reply, or 确认放弃, and executes once on full prompt + explicit approval', async () => {
  const ctx = await setup({ presentConfirmation: false })
  const publishWorldTextForConversation = vi.fn(async () => ({ ok: true }))
  const mounted = await mountArkmeTools(ctx, 'business', { ...ports, publishWorldTextForConversation } as unknown as ArkmeToolPorts)
  const events = sessionEvents()
  const agent = { id: SessionId('world-publish-strict'), session: { events } } as unknown as Agent
  const args = { text: 'public post' }
  const run = (id: string) => ctx.tools.execute({
    callId: CallId(id), name: 'arkme_world_publish_text', arguments: args, agent, signal: new AbortController().signal,
  })
  const parseQuestion = (res: { isError: boolean; value?: unknown }) =>
    (JSON.parse(String(res.value)) as { question: string }).question

  // 1. Missing assistant prompt blocks execution.
  const q1 = parseQuestion(await run('w-prep-1'))
  events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发布' }] } })
  const missingPrompt = await run('w-missing')
  expect(missingPrompt.isError).toBe(true)
  expect(String(missingPrompt.content?.[0] && 'text' in missingPrompt.content[0] ? missingPrompt.content[0].text : '')).toContain('确认问题')
  expect(publishWorldTextForConversation).not.toHaveBeenCalled()

  // 2. Question reply ("这会发给谁") stays pending.
  const q2 = parseQuestion(await run('w-prep-2'))
  events.push({ type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: q2 }] } } })
  events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这会发给谁' }] } })
  expect(JSON.stringify(await run('w-question'))).toContain('confirmation_required')
  expect(publishWorldTextForConversation).not.toHaveBeenCalled()

  // 3. "确认放弃" rejects instead of publishing.
  events.push({ type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: q1 }] } } })
  events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认放弃' }] } })
  expect((await run('w-discard')).isError).toBe(true)
  expect(publishWorldTextForConversation).not.toHaveBeenCalled()

  // 4. Full prompt + explicit approval executes exactly once.
  const q4 = parseQuestion(await run('w-prep-4'))
  events.push({ type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: q4 }] } } })
  events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认发布' }] } })
  expect((await run('w-approve')).isError).toBe(false)
  expect(publishWorldTextForConversation).toHaveBeenCalledOnce()
  await mounted.dispose()
})

it('keeps read-only actions on arkme_ai_video and arkme_text_ai_video unblocked without confirmation', async () => {
  const ctx = await setup()
  const aiVideoList = vi.fn(async () => ({ items: [], hasMore: false }))
  const aiVideoStatus = vi.fn(async () => ({ jobId: 'j1', status: 'running', createdAtMillis: 1, updatedAtMillis: 1 }))
  const mounted = await mountArkmeTools(ctx, 'business', { ...ports, aiVideoList, aiVideoStatus } as unknown as ArkmeToolPorts)
  const agent = { id: SessionId('video-reads'), session: { events: sessionEvents() } } as unknown as Agent
  const listRes = await ctx.tools.execute({ callId: CallId('vl'), name: 'arkme_ai_video', arguments: { action: 'list' }, agent, signal: new AbortController().signal })
  expect(listRes.isError).toBe(false)
  expect(aiVideoList).toHaveBeenCalledOnce()
  const statusRes = await ctx.tools.execute({ callId: CallId('vs'), name: 'arkme_text_ai_video', arguments: { action: 'status', job_id: 'j1' }, agent, signal: new AbortController().signal })
  expect(statusRes.isError).toBe(false)
  expect(aiVideoStatus).toHaveBeenCalledOnce()
  await mounted.dispose()
})

it('enforces exact branch-specific allowedActions across opposing branches and avoids substring collisions (R5-001)', async () => {
  const ctx = await setup()
  const recallTeamMessage = vi.fn(async () => ({ recalled: true }))
  const accountModels = vi.fn(async () => ({
    accountScope: 'test:42', revision: 3, enabled: true,
    models: [{ uid: 'm-1' }], connectors: [], scenes: [],
    preferences: { default_route: '', scenes: {}, points_fallback: false },
  }))
  const disableAccountModel = vi.fn(async () => ({
    accountScope: 'test:42', revision: 4, enabled: true,
    models: [{ uid: 'm-1', disabled: false }], connectors: [], scenes: [],
    preferences: { default_route: '', scenes: {}, points_fallback: false },
  }))
  const publicSocialWrite = vi.fn(async () => ({ operation: 'group', enabled: true }))
  const setArchiveState = vi.fn(async () => ({ selfArchived: false, revision: 2 }))
  const requestOutgoingCall = vi.fn(async () => ({ callId: 'call-1' }))
  const mounted = await mountArkmeTools(ctx, 'business', {
    ...ports,
    recallTeamMessage,
    accountModels,
    disableAccountModel,
    publicSocialWrite,
    setArchiveState,
    requestOutgoingCall,
  } as unknown as ArkmeToolPorts)

  const cases = [
    {
      name: 'arkme_team_message_recall',
      args: { conversation_ref: 'conv-1', message_ref: 'msg-1' },
      blockedReply: '确认通话',
      matchingReply: '确认撤回',
      spy: recallTeamMessage,
    },
    {
      name: 'arkme_call_start',
      args: { source_ref: 'p-1', media_type: 'audio' },
      blockedReply: '确认删除',
      matchingReply: '确认通话',
      spy: requestOutgoingCall,
    },
    {
      name: 'arkme_account_model_disable',
      args: { uid: 'm-1', disabled: false },
      blockedReply: '确认停用',
      matchingReply: '确认启用',
      spy: disableAccountModel,
    },
    {
      name: 'arkme_social_write',
      args: { operation: 'group', account_scope: 'test:42', reference: 'grp-1', enabled: true },
      blockedReply: '确认关闭',
      matchingReply: '确认公开',
      spy: publicSocialWrite,
    },
    {
      name: 'arkme_archive_set',
      args: { source_ref: 'topic-1', self_archived: false, expected_revision: 1 },
      blockedReply: '确认归档',
      matchingReply: '确认取消归档',
      spy: setArchiveState,
    },
  ] as const

  for (const [index, item] of cases.entries()) {
    const events = sessionEvents()
    const agent = { id: SessionId(`r5-001-${index}`), session: { events } } as unknown as Agent
    const run = (id: string) => ctx.tools.execute({
      callId: CallId(id),
      name: item.name,
      arguments: item.args as Record<string, unknown>,
      agent,
      signal: new AbortController().signal,
    })
    expect(JSON.stringify(await run(`prep-${index}`))).toContain('confirmation_required')
    expect(item.spy).not.toHaveBeenCalled()

    // Mismatched / opposing-branch / substring-colliding action verb must NOT execute.
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: item.blockedReply }] } })
    expect(JSON.stringify(await run(`blocked-${index}`)), `${item.name} / ${item.blockedReply}`).toContain('confirmation_required')
    expect(item.spy).not.toHaveBeenCalled()

    // Exact declared verb for the active branch executes once.
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: item.matchingReply }] } })
    expect((await run(`ok-${index}`)).isError, `${item.name} / ${item.matchingReply}`).toBe(false)
    expect(item.spy).toHaveBeenCalledOnce()
  }
  await mounted.dispose()
})

it('sanitizes arkme_team_self_nickname_set confirmation prompts and blocks control-char-only clears', async () => {
  const ctx = await setup()
  const setMyTeamNickname = vi.fn(async () => ({
    teamRef: 'team-1', teamNickname: '小明 研发', arkmeNickname: '张三', displayName: '小明 研发', updatedAtMillis: 1,
  }))
  const mounted = await mountArkmeTools(ctx, 'business', { ...ports, setMyTeamNickname } as unknown as ArkmeToolPorts)

  const ctrlEvents = sessionEvents()
  const ctrlAgent = { id: SessionId('nick-ctrl'), session: { events: ctrlEvents } } as unknown as Agent
  const ctrlPrep = await ctx.tools.execute({
    callId: CallId('nick-ctrl-1'),
    name: 'arkme_team_self_nickname_set',
    arguments: { team_ref: 'team-1', nickname: '\u0000\u007f' },
    agent: ctrlAgent,
    signal: new AbortController().signal,
  })
  const ctrlQuestion = JSON.stringify(ctrlPrep.value)
  expect(ctrlQuestion).toContain('无效控制字符')
  expect(ctrlQuestion).not.toContain('清空')
  ctrlEvents.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认清空' }] } })
  const ctrlBlocked = await ctx.tools.execute({
    callId: CallId('nick-ctrl-2'),
    name: 'arkme_team_self_nickname_set',
    arguments: { team_ref: 'team-1', nickname: '\u0000\u007f' },
    agent: ctrlAgent,
    signal: new AbortController().signal,
  })
  expect(JSON.stringify(ctrlBlocked.value)).toContain('confirmation_required')
  expect(setMyTeamNickname).not.toHaveBeenCalled()

  const setEvents = sessionEvents()
  const setAgent = { id: SessionId('nick-set'), session: { events: setEvents } } as unknown as Agent
  const setPrep = await ctx.tools.execute({
    callId: CallId('nick-set-1'),
    name: 'arkme_team_self_nickname_set',
    arguments: { team_ref: 'team-1', nickname: '  小明\t研发\u0000  ' },
    agent: setAgent,
    signal: new AbortController().signal,
  })
  expect(JSON.stringify(setPrep.value)).toContain('修改为“小明 研发”')
  setEvents.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认修改' }] } })
  const setOk = await ctx.tools.execute({
    callId: CallId('nick-set-2'),
    name: 'arkme_team_self_nickname_set',
    arguments: { team_ref: 'team-1', nickname: '  小明\t研发\u0000  ' },
    agent: setAgent,
    signal: new AbortController().signal,
  })
  expect(setOk.isError).toBe(false)
  expect(setMyTeamNickname).toHaveBeenCalledWith('team-1', '  小明\t研发\u0000  ', expect.any(AbortSignal))

  const nelEvents = sessionEvents()
  const nelAgent = { id: SessionId('nick-nel'), session: { events: nelEvents } } as unknown as Agent
  const nelPrep = await ctx.tools.execute({
    callId: CallId('nick-nel-1'),
    name: 'arkme_team_self_nickname_set',
    arguments: { team_ref: 'team-1', nickname: '\u0085' },
    agent: nelAgent,
    signal: new AbortController().signal,
  })
  expect(JSON.stringify(nelPrep.value)).toContain('清空')

  const bomEvents = sessionEvents()
  const bomAgent = { id: SessionId('nick-bom'), session: { events: bomEvents } } as unknown as Agent
  const bomPrep = await ctx.tools.execute({
    callId: CallId('nick-bom-1'),
    name: 'arkme_team_self_nickname_set',
    arguments: { team_ref: 'team-1', nickname: '\ufeff' },
    agent: bomAgent,
    signal: new AbortController().signal,
  })
  const bomText = JSON.stringify(bomPrep.value)
  expect(bomText).toContain('修改为“⟨BOM⟩”')
  expect(bomText).not.toContain('清空')

  await mounted.dispose()
})

it('enforces rich conversational confirmation and argument binding for team invite & hardware write tools', async () => {
  const ctx = await setup()
  const manageTeamExternalInvite = vi.fn(async () => ({ invite: null }))
  const getTeamHardwareAccessStatus = vi.fn(async () => ({
    isAdmin: true,
    webFaceEnrollUrl: 'https://jiwo.cc/team/face-enroll?team_id=24',
    devices: [{
      deviceId: 'hw_d11s',
      name: '海康考勤机',
      location: '门口',
      online: true,
      bindingEpoch: 1,
      capabilitiesVersion: 'v2:e1:abc',
      supportsSelfEnroll: true,
      supportsSelfDelete: true,
      supportsDoorOpen: true,
      doorOpenRequiresDoorNo: true,
      canOpenDoor: true,
      doorOpenPolicy: 'admin_only' as const,
      faceStatus: 'not_enrolled' as const,
      displayName: '',
      enrolledAt: 0,
      lastErrorCode: '',
      lastErrorMessage: '',
    }],
  }))
  const openTeamHardwareDoor = vi.fn(async () => ({
    job: { jobId: 'hwj_1', deviceId: 'hw_d11s', action: 'door.open', status: 'queued', errorCode: '', errorMessage: '', deadlineAt: 0, createdAt: 0, updatedAt: 0 },
  }))
  const setTeamHardwareDoorPolicy = vi.fn(async () => ({
    deviceId: 'hw_d11s', doorOpenPolicy: 'whitelist', doorOpenAllowedUserIds: [11, 22],
  }))
  const getTeamProfileByRef = vi.fn(async () => ({ name: '森果云', jotmoId: 'senguoyun' }))
  const mounted = await mountArkmeTools(ctx, 'business', {
    ...ports,
    getTeamProfileByRef,
    manageTeamExternalInvite,
    getTeamHardwareAccessStatus,
    openTeamHardwareDoor,
    setTeamHardwareDoorPolicy,
  } as unknown as ArkmeToolPorts)

  const sig = new AbortController().signal

  // 1. arkme_team_invite_manage: rejects expires_days > 30 before confirmation; binds team + limits in prompt
  const invEvents = sessionEvents()
  const invAgent = { id: SessionId('inv-1'), session: { events: invEvents } } as unknown as Agent
  const badInv = await ctx.tools.execute({
    callId: CallId('inv-bad'),
    name: 'arkme_team_invite_manage',
    arguments: { team_ref: 'team-24', action: 'update', expires_days: 90 },
    agent: invAgent,
    signal: sig,
  })
  expect(badInv.isError).toBe(true)
  expect(manageTeamExternalInvite).not.toHaveBeenCalled()

  const invPrep = await ctx.tools.execute({
    callId: CallId('inv-p1'),
    name: 'arkme_team_invite_manage',
    arguments: { team_ref: 'team-24', action: 'update', expires_days: 14, max_uses: 500 },
    agent: invAgent,
    signal: sig,
  })
  const invPrompt = JSON.stringify(invPrep.value)
  expect(invPrompt).toContain('森果云')
  expect(invPrompt).toContain('有效期 14 天')
  expect(invPrompt).toContain('人数上限 500 人')
  invEvents.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认更新' }] } })
  // Argument change invalidates confirmation
  const invChanged = await ctx.tools.execute({
    callId: CallId('inv-c2'),
    name: 'arkme_team_invite_manage',
    arguments: { team_ref: 'team-24', action: 'update', expires_days: 30, max_uses: 500 },
    agent: invAgent,
    signal: sig,
  })
  expect(JSON.stringify(invChanged.value)).toContain('confirmation_required')
  expect(manageTeamExternalInvite).not.toHaveBeenCalled()
  invEvents.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认更新' }] } })
  const invExec = await ctx.tools.execute({
    callId: CallId('inv-c3'),
    name: 'arkme_team_invite_manage',
    arguments: { team_ref: 'team-24', action: 'update', expires_days: 30, max_uses: 500 },
    agent: invAgent,
    signal: sig,
  })
  expect(invExec.isError).toBe(false)
  expect(manageTeamExternalInvite).toHaveBeenCalledWith(
    { teamRef: 'team-24', action: 'update', expiresDays: 30, maxUses: 500 },
    expect.any(AbortSignal),
  )

  // 2. arkme_team_hardware_door_open: rejects invalid door_no & missing required door_no; shows team + device + door_no
  const doorEvents = sessionEvents()
  const doorAgent = { id: SessionId('door-1'), session: { events: doorEvents } } as unknown as Agent
  const badDoor = await ctx.tools.execute({
    callId: CallId('door-bad'),
    name: 'arkme_team_hardware_door_open',
    arguments: { team_ref: 'team-24', device_id: 'hw_d11s', expected_capabilities_version: 'v2:e1:abc', door_no: 0 },
    agent: doorAgent,
    signal: sig,
  })
  expect(badDoor.isError).toBe(true)
  const missingDoorNo = await ctx.tools.execute({
    callId: CallId('door-miss'),
    name: 'arkme_team_hardware_door_open',
    arguments: { team_ref: 'team-24', device_id: 'hw_d11s', expected_capabilities_version: 'v2:e1:abc' },
    agent: doorAgent,
    signal: sig,
  })
  expect(missingDoorNo.isError).toBe(true)

  // Unknown device_id & status-lookup failures fail closed before confirmation
  const unknownDevice = await ctx.tools.execute({
    callId: CallId('door-unknown'),
    name: 'arkme_team_hardware_door_open',
    arguments: { team_ref: 'team-24', device_id: 'hw_nonexistent', expected_capabilities_version: 'v2:e1:abc' },
    agent: doorAgent,
    signal: sig,
  })
  expect(unknownDevice.isError).toBe(true)
  getTeamHardwareAccessStatus.mockRejectedValueOnce(new Error('upstream status unavailable'))
  const statusFailed = await ctx.tools.execute({
    callId: CallId('door-status-err'),
    name: 'arkme_team_hardware_door_open',
    arguments: { team_ref: 'team-24', device_id: 'hw_d11s', expected_capabilities_version: 'v2:e1:abc', door_no: 2 },
    agent: doorAgent,
    signal: sig,
  })
  expect(statusFailed.isError).toBe(true)

  const doorPrep = await ctx.tools.execute({
    callId: CallId('door-p1'),
    name: 'arkme_team_hardware_door_open',
    arguments: { team_ref: 'team-24', device_id: 'hw_d11s', expected_capabilities_version: 'v2:e1:abc', door_no: 2 },
    agent: doorAgent,
    signal: sig,
  })
  const doorPrompt = JSON.stringify(doorPrep.value)
  expect(doorPrompt).toContain('森果云')
  expect(doorPrompt).toContain('海康考勤机')
  expect(doorPrompt).toContain('第 2 号门')
  doorEvents.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认开门' }] } })
  const doorExec = await ctx.tools.execute({
    callId: CallId('door-c2'),
    name: 'arkme_team_hardware_door_open',
    arguments: { team_ref: 'team-24', device_id: 'hw_d11s', expected_capabilities_version: 'v2:e1:abc', door_no: 2 },
    agent: doorAgent,
    signal: sig,
  })
  expect(doorExec.isError).toBe(false)
  expect(openTeamHardwareDoor).toHaveBeenCalledWith(
    expect.objectContaining({ teamRef: 'team-24', deviceId: 'hw_d11s', expectedCapabilitiesVersion: 'v2:e1:abc', doorNo: 2 }),
    expect.any(AbortSignal),
  )

  // 3. arkme_team_hardware_door_policy: includes team, device, and explicit whitelist user IDs
  const polEvents = sessionEvents()
  const polAgent = { id: SessionId('pol-1'), session: { events: polEvents } } as unknown as Agent
  const polPrep = await ctx.tools.execute({
    callId: CallId('pol-p1'),
    name: 'arkme_team_hardware_door_policy',
    arguments: {
      team_ref: 'team-24',
      device_id: 'hw_d11s',
      expected_binding_epoch: 1,
      expected_capabilities_version: 'v2:e1:abc',
      policy: 'whitelist',
      allowed_user_ids: [11, 22],
    },
    agent: polAgent,
    signal: sig,
  })
  const polPrompt = JSON.stringify(polPrep.value)
  expect(polPrompt).toContain('森果云')
  expect(polPrompt).toContain('海康考勤机')
  expect(polPrompt).toContain('[11, 22]')
  polEvents.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '确认修改' }] } })
  const polExec = await ctx.tools.execute({
    callId: CallId('pol-c2'),
    name: 'arkme_team_hardware_door_policy',
    arguments: {
      team_ref: 'team-24',
      device_id: 'hw_d11s',
      expected_binding_epoch: 1,
      expected_capabilities_version: 'v2:e1:abc',
      policy: 'whitelist',
      allowed_user_ids: [11, 22],
    },
    agent: polAgent,
    signal: sig,
  })
  expect(polExec.isError).toBe(false)
  expect(setTeamHardwareDoorPolicy).toHaveBeenCalledWith(
    expect.objectContaining({
      teamRef: 'team-24',
      deviceId: 'hw_d11s',
      expectedBindingEpoch: 1,
      expectedCapabilitiesVersion: 'v2:e1:abc',
      policy: 'whitelist',
      allowedUserIds: [11, 22],
    }),
    expect.any(AbortSignal),
  )

  await mounted.dispose()
})
