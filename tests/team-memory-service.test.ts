// PARITY_SPEC: docs/feature-parity/team-memory-phase2a.md
import { describe, expect, it, vi } from 'vitest'
import type { RecordOwnerId } from '../src/record-owner-id.js'
import { TeamMemoryService } from '../src/services/team-memory-service.js'
import type { ServiceRuntime } from '../src/services/service.js'

function buildService() {
  const memoryPost = vi.fn()
  const chatPost = vi.fn()
  const audioPost = vi.fn()
  const runtime = {
    config: { environment: 'test' },
    requireSession: vi.fn().mockResolvedValue({ userId: 11, accessToken: 'tok' }),
    authenticatedMemoryCorePost: memoryPost,
    authenticatedChatPost: chatPost,
    authenticatedAudioPost: audioPost,
  } as unknown as ServiceRuntime
  const teamID = vi.fn().mockResolvedValue(42 as unknown as RecordOwnerId)
  const svc = new TeamMemoryService(runtime, { teamID })
  return { svc, memoryPost, chatPost, audioPost, teamID }
}

describe('TeamMemoryService (Phase 2A)', () => {
  it('rejects requests when accountKey mismatches active session', async () => {
    const { svc } = buildService()
    await expect(
      svc.execute({ accountKey: 'prod:11', action: 'list', teamRef: 'ref-42' }),
    ).rejects.toMatchObject({ code: 'team-memory-account-changed' })
  })

  it('unseals teamRef and lists public team memories', async () => {
    const { svc, memoryPost, teamID } = buildService()
    memoryPost.mockResolvedValue({
      team_name: '森果云',
      team_scene: 'company',
      compartment_id: 'team:42:all',
      role: 1,
      can_manage: true,
      can_confirm: true,
      membership_revision: 7,
      active_count: 1,
      pending_count: 2,
      total: 1,
      items: [
        {
          memory_id: 'tm_1',
          compartment_id: 'team:42:all',
          compartment_kind: 'public_all',
          dimension: 'decision',
          decision_grade: 'ratified',
          status: 'active',
          fact: '每周四 18:00 冻结发布',
          source_kind: 'docs',
          evidence_refs: [{ source_kind: 'docs', source_title: '发布规范', source_url: 'https://docs.jotmo.cc/d/1' }],
          version: 3,
          created_at: 1700000000000,
          updated_at: 1700000001000,
        },
      ],
    })
    const res = await svc.execute({
      accountKey: 'test:11',
      action: 'list',
      teamRef: 'ref-42',
      status: 'active',
      dimension: 'decision',
    })
    expect(teamID).toHaveBeenCalledWith('ref-42', 11)
    expect(memoryPost).toHaveBeenCalledWith(
      '/api/v1/team/memory/list',
      expect.objectContaining({ team_id: 42, status: 'active', dimension: 'decision' }),
      expect.anything(),
      undefined,
      false,
    )
    expect(res).toMatchObject({
      teamName: '森果云',
      canManage: true,
      activeCount: 1,
      pendingCount: 2,
      items: [{ memoryId: 'tm_1', decisionGrade: 'ratified', fact: '每周四 18:00 冻结发布' }],
    })
  })

  it('merges owner team groups when loading source config', async () => {
    const { svc, memoryPost, chatPost } = buildService()
    memoryPost.mockResolvedValue({
      team_scene: 'company',
      docs_auto_sync_enabled: true,
      opted_in_groups: [{ group_uid: 'grp_1', group_title: '全员群', enabled: true }],
    })
    chatPost.mockResolvedValue({
      items: [
        { chat_session_uid: 'grp_1', title: '森果云全员群', owner_kind: 'team', owner_team_id: '42', membership: { role: 'owner' } },
        { chat_session_uid: 'grp_ext', title: '客户对接群', owner_kind: 'user', owner_team_id: '', membership: { role: 'member' } },
      ],
    })
    const res = await svc.execute({
      accountKey: 'test:11',
      action: 'sources-get',
      teamRef: 'ref-42',
    })
    expect(res).toMatchObject({
      config: { teamScene: 'company', docsAutoSyncEnabled: true },
      candidateGroups: [{ groupUid: 'grp_1', title: '森果云全员群', isOwnerTeam: true }],
    })
  })

  it('calls audio team-memory preview and archive endpoints with redacted indices', async () => {
    const { svc, audioPost } = buildService()
    audioPost
      .mockResolvedValueOnce({
        session_id: 'sess_1',
        title: '周会',
        total_lines: 2,
        auto_redacted_count: 1,
        lines: [
          { index: 0, start_ms: 0, end_ms: 1000, speaker_label: '张三', text: '决定周五发布', auto_redacted: false, redact_reasons: [] },
          { index: 1, start_ms: 1000, end_ms: 2000, speaker_label: '张三', text: '我手机号 13800138000', auto_redacted: true, redact_reasons: ['phone'] },
        ],
      })
      .mockResolvedValueOnce({
        archive_uid: 'ta_1',
        compartment_id: 'team:42:all',
        kept_lines: 1,
        stripped_lines: 1,
      })

    const preview = await svc.execute({
      accountKey: 'test:11',
      action: 'audio-preview',
      sessionId: 'sess_1',
    })
    expect(preview).toMatchObject({ sessionId: 'sess_1', autoRedactedCount: 1 })

    const archived = await svc.execute({
      accountKey: 'test:11',
      action: 'audio-archive',
      teamRef: 'ref-42',
      sessionId: 'sess_1',
      previewHash: 'hash_abc',
      redactedIndices: [1],
      anonymizeSpeakers: true,
    })
    expect(archived).toMatchObject({ archiveUid: 'ta_1', keptLines: 1, strippedLines: 1 })
    expect(audioPost).toHaveBeenLastCalledWith(
      '/api/v1/audio/team-memory/archive',
      expect.objectContaining({
        team_id: 42,
        session_id: 'sess_1',
        preview_hash: 'hash_abc',
        redacted_indices: [1],
        anonymize_speakers: true,
      }),
      expect.anything(),
      undefined,
      expect.anything(),
    )
  })

  it('supports int64 string RecordOwnerId > 2^53, explicit empty redactedIndices [], write payloads, and rejects unknown actions', async () => {
    const { svc, memoryPost, audioPost, teamID } = buildService()
    const bigTeamId = '9007199254740993'
    teamID.mockResolvedValue(bigTeamId as unknown as RecordOwnerId)
    memoryPost.mockResolvedValue({
      item: {
        memory_id: 'tm_9',
        compartment_id: `team:${bigTeamId}:all`,
        compartment_kind: 'public_all',
        dimension: 'decision',
        decision_grade: 'ratified',
        status: 'active',
        fact: '保留原始大整型 ID',
        source_kind: 'manual',
        evidence_refs: [],
        version: 2,
        created_at: 1,
        updated_at: 2,
      },
    })

    await svc.execute({
      accountKey: 'test:11',
      action: 'confirm',
      teamRef: 'ref-big',
      memoryId: 'tm_9',
      ratify: true,
      expectedVersion: 1,
    })
    expect(memoryPost).toHaveBeenCalledWith(
      '/api/v1/team/memory/confirm',
      expect.objectContaining({ team_id: bigTeamId, memory_id: 'tm_9', ratify: true, expected_version: 1 }),
      expect.anything(),
      undefined,
      true,
    )

    audioPost.mockResolvedValue({
      archive_uid: 'ta_keep_all',
      compartment_id: `team:${bigTeamId}:all`,
      kept_lines: 3,
      stripped_lines: 0,
    })
    await svc.execute({
      accountKey: 'test:11',
      action: 'audio-archive',
      teamRef: 'ref-big',
      sessionId: 'sess_2',
      redactedIndices: [],
    })
    expect(audioPost).toHaveBeenCalledWith(
      '/api/v1/audio/team-memory/archive',
      expect.objectContaining({ team_id: bigTeamId, redacted_indices: [] }),
      expect.anything(),
      undefined,
      expect.anything(),
    )

    await expect(
      svc.execute({ accountKey: 'test:11', action: 'unknown-op', teamRef: 'ref-big' } as never),
    ).rejects.toMatchObject({ code: 'team-memory-invalid' })
  })
})
