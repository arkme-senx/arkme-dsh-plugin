import { expect, it, vi } from 'vitest'
import { readChatThoughts } from '../../src/services/chat-thought-service.js'
import type { ServiceRuntime } from '../../src/services/service.js'
const scope = 'production:42'
function fixture() {
  const requireSession = vi.fn(async () => ({ userId: 42 }))
  const rows: unknown[] = [
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 2, visibility: 2, status: 2, generation: 1, content: '公开回应' },
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 3, visibility: 1, status: 2, generation: 2, content: '本人私密分析' },
    { chat_session_uid: 'other', rel_uid: 'rel', scene: 3, visibility: 1, status: 2, generation: 1, content: '越界结果' },
    { chat_session_uid: 'chat', rel_uid: 'foreign', scene: 3, visibility: 1, status: 2, generation: 1, content: '越界消息' },
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 3, visibility: 2, status: 2, generation: 9, content: '错误可见域' },
  ]
  const post = vi.fn(async () => ({ items: rows }))
  const resolve = vi.fn(async () => ({ kind: 'chat' as const, viewerUserId: 42, recordUid: 'record', chatSessionUid: 'chat', relationUid: 'rel' }))
  const runtime = { config: { environment: 'production' }, requireSession, authenticatedIntelligentPost: post } as unknown as ServiceRuntime
  return { runtime, requireSession, rows, post, resolve }
}
it('resolves signed references and returns separate public and user-only documents, never other scopes', async () => {
  const f = fixture(), signal = new AbortController().signal
  const result = await readChatThoughts(f.runtime, scope, 'source', ['signed', 'signed'], f.resolve, signal)
  expect(f.resolve).toHaveBeenCalledExactlyOnceWith('source', 'signed')
  expect(f.post).toHaveBeenCalledExactlyOnceWith('/api/v1/chat-thought/list', { chat_session_uid: 'chat', rel_uids: ['rel'] }, { userId: 42 }, signal, { lane: 'background-read', publishServiceCooldown: false })
  expect(result.items.map(item => [item.content, item.visibility, item.scene])).toEqual([['公开回应', 'members', 2], ['本人私密分析', 'user', 3]])
  expect(JSON.stringify(result)).not.toMatch(/chat_session_uid|rel_uid|越界|错误可见域/)
})
it('retains current lifecycle status and only the newest generation for each scene', async () => {
  const f = fixture(); f.rows.splice(0, f.rows.length,
    ...[2, 1].map(generation => ({ chat_session_uid: 'chat', rel_uid: 'rel', scene: 5, visibility: 1, status: generation === 2 ? 4 : 2, generation, content: '旧想法' })))
  expect((await readChatThoughts(f.runtime, scope, 'source', ['signed'], f.resolve)).items).toMatchObject([{ status: 'invalidated', generation: 2 }])
})
it('drops legacy display cards, zero-noise non-ready states, and prevents stale generation resurrection on scene 4/5', async () => {
  const f = fixture(); f.rows.splice(0, f.rows.length,
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 5, visibility: 1, status: 2, generation: 1, content: '旧版建议', display: { headline: '等待确认', suggestions: [{ style_title: '自然', items: ['收到'] }] } },
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 5, visibility: 1, status: 2, generation: 2, content: '直接想法正文', reply_target_ref: 'signed-reply-ref', speech_mood: 'warm_empathy', speech_lead: '刚才那句' },
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 4, visibility: 1, status: 2, generation: 1, content: '过时的群聊想法' },
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 4, visibility: 1, status: 1, generation: 2, content: '' },
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 1, visibility: 1, status: 1, generation: 1, content: '' },
  )
  const result = await readChatThoughts(f.runtime, scope, 'source', ['signed'], f.resolve)
  expect(result.items).toEqual([
    { id: 'record:5', recordUid: 'record', biz: 1, scene: 5, visibility: 'user', status: 'ready', generation: 2, content: '直接想法正文', replyTargetRef: 'signed-reply-ref', speechMood: 'warm_empathy', speechLead: '刚才那句' },
    { id: 'record:1', recordUid: 'record', biz: 2, scene: 1, visibility: 'user', status: 'generating', generation: 1, content: '' },
  ])
  // Reverse order: newer failed generation arrives before stale ready generation; stale row must not resurrect.
  f.rows.splice(0, f.rows.length,
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 5, visibility: 1, status: 3, generation: 3, content: '' },
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 5, visibility: 1, status: 2, generation: 2, content: '旧代正文' },
  )
  expect((await readChatThoughts(f.runtime, scope, 'source', ['signed'], f.resolve)).items).toEqual([])
  // Newer legacy display row also advances latest generation so an older ready row cannot resurrect.
  f.rows.splice(0, f.rows.length,
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 5, visibility: 1, status: 2, generation: 4, content: '旧版卡片', display: { headline: '旧建议' } },
    { chat_session_uid: 'chat', rel_uid: 'rel', scene: 5, visibility: 1, status: 2, generation: 3, content: '更早的纯文本' },
  )
  expect((await readChatThoughts(f.runtime, scope, 'source', ['signed'], f.resolve)).items).toEqual([])
})
it('rejects account switches, invalid input and references from another viewer before reading', async () => {
  const f = fixture()
  await expect(readChatThoughts(f.runtime, 'production:7', 'source', ['signed'], f.resolve)).rejects.toThrow('账号已切换')
  await expect(readChatThoughts(f.runtime, scope, 'source', Array(51).fill('signed'), f.resolve)).rejects.toThrow('范围无效')
  f.resolve.mockResolvedValueOnce({ kind: 'chat', viewerUserId: 7, recordUid: 'record', chatSessionUid: 'chat', relationUid: 'rel' })
  await expect(readChatThoughts(f.runtime, scope, 'source', ['signed'], f.resolve)).rejects.toThrow('范围无效')
  expect(f.post).not.toHaveBeenCalled()
  f.requireSession.mockResolvedValueOnce({ userId: 42 }).mockResolvedValue({ userId: 7 })
  await expect(readChatThoughts(f.runtime, scope, 'source', ['signed'], f.resolve)).rejects.toThrow('账号已切换')
})
