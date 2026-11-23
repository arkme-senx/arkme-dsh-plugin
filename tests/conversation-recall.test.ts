import { describe, expect, it, vi } from 'vitest'
import { ConversationRecallOwner, recallChatCodec } from '../src/services/conversation-recall-service.js'
import { decodeArkmeTeamNotificationDataLine } from '../src/chat-realtime.js'

const scope = { kind: 'private_chat', uid: 'private-1' } as const
const viewer = 7
const codec = recallChatCodec('profile-secret', 'test', viewer, scope.uid)
const now = Date.now()
const proposal = { event_uid: 'private-1:request-1', chat_session_uid: 'private-1',
  request_uid: 'request-1', actor_user_id: 3, mode: '2m', version: 1, base_version: 1,
  created_at: now, status: 'pending' }

describe('conversation recall owner', () => {
  it('scopes private proposals and resolves a decision using the server version', async () => {
    const post = vi.fn().mockResolvedValueOnce({ mode: 'unread_or_10m', version: 1, events: [proposal] })
      .mockResolvedValueOnce({ ...proposal, version: 2, status: 'accepted' })
    const owner = new ConversationRecallOwner(scope, viewer, post, codec)
    const { events: [event] } = await owner.policy()
    expect(event).not.toHaveProperty('requestUid')
    const command = { action: 'accept', proposalRef: event!.proposalRef! } as const
    expect(command.proposalRef).not.toContain('request-1')
    const other = new ConversationRecallOwner(scope, 11, post, recallChatCodec('profile-secret', 'test', 11, scope.uid))
    await expect(other.change(command)).rejects.toMatchObject({ code: 'recall-request-invalid' })
    expect(post).toHaveBeenCalledTimes(1)
    await expect(owner.change(command)).resolves.toMatchObject({ status: 'accepted', version: 2 })
    expect(post).toHaveBeenLastCalledWith('recall-policy/change', {
      chat_session_uid: scope.uid, action: 'accept', mode: '2m', expected_version: 1, request_uid: 'request-1',
    }, false)
  })

  it('does not issue decisions for the requester, old versions or expired proposals', async () => {
    const post = vi.fn().mockResolvedValue({ mode: '2m', version: 2, events: [
      proposal, { ...proposal, actor_user_id: viewer, base_version: 2 }, { ...proposal, base_version: 2, created_at: now - 8 * 86400_000 },
    ] })
    const result = await new ConversationRecallOwner(scope, viewer, post, codec).policy()
    expect(result.events.every(event => event.proposalRef === undefined)).toBe(true)
  })

  it('keeps a failed write isolated and rejects group proposals', async () => {
    const post = vi.fn().mockResolvedValue({ ...proposal, status: 'pending' })
    const group = new ConversationRecallOwner({ kind: 'group_chat', uid: scope.uid }, viewer, post, codec)
    await expect(group.change({ action: 'propose', mode: '2m', expectedVersion: 0, requestUid: 'new' }))
      .rejects.toMatchObject({ code: 'recall-request-invalid' })
    expect(post).not.toHaveBeenCalled()
    const owner = new ConversationRecallOwner(scope, viewer, post, codec)
    await expect(owner.change({ action: 'propose', mode: 'disabled', expectedVersion: 0, requestUid: 'new' }))
      .rejects.toMatchObject({ code: 'recall-response-invalid' })
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('uses only frozen, allowlisted fields and binds Chat lookups to the conversation', async () => {
    const snapshot = { record_uid: 'record', version: 2, text_content: 'Frozen version',
      author_metadata_included: true, edit_capture_context: { client_name: 'Mac', electric: 72 },
      capture_context: { client_name: 'Old machine', network_name: 'old' },
      record_started_at: now - 8000, record_completed_at: now - 2000,
      engagement_snapshot: { view_times: 3, share_times: 0 }, media_display_items: [
        { content_file_role: 4, url: 'https://example.invalid/private', oss_key: 'owner path' },
      ] }
    const post = vi.fn().mockResolvedValue({ chat_session_uid: scope.uid, rel_uid: 'relation', sent_at: now - 1000,
      withdrawn_at: now, snapshot_available: true, snapshot })
    const ref = codec.seal('relation', 'snapshot')
    const owner = new ConversationRecallOwner(scope, viewer, post, codec)
    const result = await owner.snapshot(ref)
    expect(result.content).toMatchObject({ text: 'Frozen version', device: 'Mac', batteryPercent: 72, durationSeconds: 6,
      views: 3, shares: 0, backgroundRecorded: true })
    expect(result.content).not.toHaveProperty('network')
    expect(JSON.stringify(result)).not.toMatch(/private|oss_key|record_uid/)
    post.mockResolvedValueOnce({ chat_session_uid: 'different', rel_uid: 'relation', sent_at: now - 1000,
      withdrawn_at: now, snapshot_available: true, snapshot })
    await expect(owner.snapshot(ref)).rejects.toMatchObject({ code: 'recall-response-invalid' })
    await expect(owner.snapshot('relation')).rejects.toMatchObject({ code: 'recall-request-invalid' })
  })

  it('honors Team ownership, preserves stable request UIDs and accepts a missing historical revision', async () => {
    const post = vi.fn().mockResolvedValueOnce({ mode: '2m', version: 1, events: null, can_manage: true })
      .mockResolvedValueOnce({ conversation_uid: 'team-c', event_uid: 'team-c:op', actor_user_id: viewer, mode: 'disabled',
        version: 2, base_version: 1, created_at: now })
      .mockResolvedValueOnce({ message_uid: 'm1', sent_at: now-100, recalled_at: now, snapshot_available: false })
    const owner = new ConversationRecallOwner({ kind: 'team', uid: 'team-c', side: 'team' }, viewer, post)
    await expect(owner.policy()).resolves.toEqual({ mode: '2m', version: 1, events: [], canManage: true })
    await expect(owner.change({ action: 'set', mode: 'disabled', expectedVersion: 1, requestUid: 'op' }))
      .resolves.toMatchObject({ own: true, status: 'applied' })
    expect(post).toHaveBeenNthCalledWith(2, 'recall-policy/change', {
      conversation_uid: 'team-c', side: 'team', mode: 'disabled', expected_version: 1, request_uid: 'op',
    }, false)
    await expect(owner.snapshot('m1')).resolves.toEqual({ sentAtMillis: now - 100, recalledAtMillis: now })
    const guest = new ConversationRecallOwner({ kind: 'team', uid: 'team-c', side: 'external' }, viewer, post)
    await expect(guest.change({ action: 'set', mode: 'disabled', expectedVersion: 1, requestUid: 'op' }))
      .rejects.toMatchObject({ code: 'recall-request-invalid' })
    expect(post).toHaveBeenCalledTimes(3)
  })

  it.each([0, 12650])('reads the frozen record duration %dms without needing a start time', async duration => {
    const post = vi.fn().mockResolvedValue({ chat_session_uid: scope.uid, rel_uid: 'relation', sent_at: now - 1000,
      withdrawn_at: now, snapshot_available: true, snapshot: {
        record_uid: 'record', version: 2, text_content: 'Frozen', author_metadata_included: true,
        record_duration_millis: duration, edit_at: now - 1000,
      } })
    const snapshot = await new ConversationRecallOwner(scope, viewer, post, codec).snapshot(codec.seal('relation', 'snapshot'))
    expect(snapshot.content).toMatchObject({ durationSeconds: duration / 1000 })
    expect(snapshot.content).not.toHaveProperty('startedAtMillis')
  })

  it('displays durations only when the frozen edit reports a measured duration', async () => {
    const post = vi.fn()
    for (const known of [true, false]) post.mockResolvedValueOnce({
      chat_session_uid: scope.uid, rel_uid: 'relation', sent_at: now - 1000, withdrawn_at: now, snapshot_available: true,
      snapshot: { record_uid: 'record', version: 2, text_content: 'Edited', author_metadata_included: true,
        edit_duration_millis: 4125, edit_duration_known: known },
    })
    const owner = new ConversationRecallOwner(scope, viewer, post, codec)
    const ref = codec.seal('relation', 'snapshot')
    expect((await owner.snapshot(ref)).content).toHaveProperty('durationSeconds', 4.125)
    expect((await owner.snapshot(ref)).content).not.toHaveProperty('durationSeconds')
  })
})

it('decodes metadata-only realtime notices for the correct scope', () => {
  const line = (extra: object) => 'data: ' + JSON.stringify({ t: 28, event_uid: 'event', revision: 1, event_at: now, ...extra })
  expect(decodeArkmeTeamNotificationDataLine(line({ kind: 'chat.recall-policy.changed', chat_session_uid: 'chat-1' }))?.change)
    .toEqual({ kind: 'chat.recall-policy.changed', groupUid: 'chat-1' })
  expect(decodeArkmeTeamNotificationDataLine(line({ kind: 'team.recall-policy.changed', conversation_uid: 'team-1' }))?.change)
    .toEqual({ kind: 'team.recall-policy.changed', conversationUid: 'team-1' })
  expect(decodeArkmeTeamNotificationDataLine(line({ kind: 'chat.recall-policy.changed', chat_session_uid: 'chat-1', text_content: 'private' }))).toBeUndefined()
  expect(decodeArkmeTeamNotificationDataLine(line({ kind: 'team.recall-policy.changed' }))).toBeUndefined()
})
