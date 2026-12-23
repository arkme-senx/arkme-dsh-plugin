import { createServer } from 'node:http'
import { chmod, mkdtemp, mkdir, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createArkmeHostApi } from '../src/host-api.js'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import {
  classifyRecordManifestUserReply,
  deriveManifestRecordUid,
  parseManifestItemLine,
  parseManifestSendAtMillis,
} from '../src/record-manifest-import-contract.js'
import { createArkmeSdk } from '../src/sdk/index.js'
import { RecordManifestImportOwner } from '../src/services/record-manifest-import.js'
import type { PersonalRecordWriteReceipt } from '../src/services/record-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, type ServiceRuntime } from '../src/services/service.js'
import { SourceService, type ArkmeSourceRefPayload } from '../src/services/source-service.js'
import { startArkmeStandaloneCore } from '../src/standalone-core.js'
import { registerArkmeTools, type ArkmeToolPorts } from '../src/tools/index.js'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

function createMemorySessionStore(initial?: ArkmeSessionCredentials): ArkmeSessionStore {
  let stored: ArkmeSessionCredentials | undefined = initial ? { ...initial } : undefined
  return {
    async read() { return stored },
    async write(creds) { stored = { ...creds } },
    async delete() { stored = undefined },
  }
}

function makeSession(userId = 10001): ArkmeSessionCredentials {
  return {
    userId,
    accessToken: `tok-${String(userId)}`,
    refreshToken: `ref-${String(userId)}`,
    expiresAt: Date.now() + 3600_000,
    environment: 'test',
  }
}

function makeFakeAgent(cwd: string, id = 'agent-manifest-1') {
  const events: Array<Record<string, unknown>> = []
  let seq = 0
  const agent = {
    id,
    session: {
      id,
      header: { cwd },
      snapshotEvents: () => events,
    },
  } as unknown as Agent
  const push = (event: Record<string, unknown>) => {
    seq += 1
    events.push({ seq, ...event })
    return seq
  }
  return { agent, events, push }
}

function createRegisteredManifestTool(owner: RecordManifestImportOwner) {
  const registered = new Map<string, ToolDefinition>()
  const eventHandlers = new Map<string, Array<(...args: unknown[]) => void>>()
  const ctx = {
    get: () => undefined,
    effect: () => () => {},
    on: (name: string, fn: (...args: unknown[]) => void) => {
      const list = eventHandlers.get(name) ?? []
      list.push(fn)
      eventHandlers.set(name, list)
      return () => {}
    },
    inject: () => {},
    systemPrompt: { section: () => () => {} },
    tools: {
      register: (def: ToolDefinition) => {
        registered.set(def.name, def)
        return () => { registered.delete(def.name) }
      },
    },
  } as unknown as Context

  const ports = {
    recordManifestImportCapabilities: () => owner.capabilities(),
    prepareRecordManifestImportFromStream: owner.prepareFromStream.bind(owner),
    runPreparedRecordManifestImport: owner.runPrepared.bind(owner),
    recordManifestImportStatus: owner.status.bind(owner),
    cancelRecordManifestImport: owner.cancel.bind(owner),
    discardRecordManifestImportPlan: owner.discardPlan.bind(owner),
  } as unknown as ArkmeToolPorts

  registerArkmeTools(ctx, ports, 'business')
  const tool = registered.get('arkme_records_import_manifest')
  if (tool === undefined) throw new Error('arkme_records_import_manifest was not registered')
  const emitSessionEvent = (session: unknown, event: Record<string, unknown>) => {
    for (const handler of eventHandlers.get('session/event') ?? []) {
      handler(session, event)
    }
  }
  return { tool, emitSessionEvent }
}

describe('record manifest import contract helpers', () => {
  it('derives collision-free RFC 4122 UUIDv5 record_uid values', () => {
    const uid1 = deriveManifestRecordUid(10001, 'batch-a', 'item-1')
    const uid2 = deriveManifestRecordUid(10001, 'batch-a', 'item-1')
    const uidOtherUser = deriveManifestRecordUid(10002, 'batch-a', 'item-1')
    const uidDelimA = deriveManifestRecordUid(10001, 'a:b', 'c')
    const uidDelimB = deriveManifestRecordUid(10001, 'a', 'b:c')

    expect(uid1).toBe(uid2)
    expect(uid1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(uid1).not.toBe(uidOtherUser)
    expect(uidDelimA).not.toBe(uidDelimB)
  })

  it('validates historical timestamps and rejects naive or far-future dates', () => {
    const now = Date.UTC(2026, 11, 23, 8, 0, 0)
    expect(parseManifestSendAtMillis(1_700_000_000_000, now)).toBe(1_700_000_000_000)
    expect(parseManifestSendAtMillis('2025-03-15T14:20:00+08:00', now)).toBe(Date.parse('2025-03-15T06:20:00Z'))
    expect(() => parseManifestSendAtMillis('2025-03-15T14:20:00', now)).toThrow(/时区/)
    expect(() => parseManifestSendAtMillis(now + 10 * 60_000, now)).toThrow(/5 分钟/)
    expect(() => parseManifestSendAtMillis(0, now)).toThrow()
  })

  it('gates markdown, rejects unsupported attachments in PR-A1, and enforces confirmation reply rules', () => {
    const now = Date.UTC(2026, 11, 23, 8, 0, 0)
    const mdBlocked = parseManifestItemLine(
      JSON.stringify({ item_key: 'k1', send_at: 1_700_000_000_000, text: '# hi', text_format: 'markdown' }),
      1,
      { maxTextLength: 20_000, markdownEnabled: false, nowMillis: now },
    )
    expect(mdBlocked).toEqual({ ok: false, code: 'markdown-send-disabled', itemKey: 'k1', lineNumber: 1 })

    const attBlocked = parseManifestItemLine(
      JSON.stringify({ item_key: 'k2', send_at: 1_700_000_000_000, text: 'hello', attachments: ['img/1.png'] }),
      2,
      { maxTextLength: 20_000, markdownEnabled: true, nowMillis: now },
    )
    expect(attBlocked).toEqual({ ok: false, code: 'record-manifest-attachments-unsupported', itemKey: 'k2', lineNumber: 2 })

    expect(classifyRecordManifestUserReply([{ text: '是的' }])).toBe('unrelated')
    expect(classifyRecordManifestUserReply([{ text: '好' }])).toBe('unrelated')
    expect(classifyRecordManifestUserReply([{ text: '确认导入吗？' }])).toBe('unrelated')
    expect(classifyRecordManifestUserReply([{ text: '取消导入' }])).toBe('rejected')
    expect(classifyRecordManifestUserReply([{ text: '确认导入', hasAttachments: true }])).toBe('superseded')
    expect(classifyRecordManifestUserReply([{ text: '好的，确认批量导入吧' }])).toBe('approved')
    expect(classifyRecordManifestUserReply([{ text: 'Yes, confirm import' }])).toBe('approved')
  })
})

describe('RecordManifestImportOwner & arkme_records_import_manifest', () => {
  it('streams 1,300 records (plain + markdown + topics) with concurrency<=4, single projection refresh, and <2KB output', async () => {
    const stateDir = await makeTempDir('arkme-manifest-state ')
    const workspaceDir = await makeTempDir('arkme-manifest-ws ')
    const diarySecretMarker = 'PRIVATE_DIARY_BODY_NEVER_ECHO_18811'
    const topicSourceRef = 'arkme-source-v1.topic-diary'

    const lines: string[] = []
    for (let index = 0; index < 1_300; index += 1) {
      const isTopic = index % 3 === 0
      const isMd = index % 5 === 0
      lines.push(JSON.stringify({
        item_key: `diary-${String(index + 1).padStart(4, '0')}`,
        title: `2025 日记 #${String(index + 1)}`,
        text: `${isMd ? '## 标题\n' : ''}${diarySecretMarker} 条目 ${String(index + 1)} 🌞 #日记`,
        ...(isMd ? { text_format: 'markdown' } : {}),
        send_at: 1_700_000_000_000 + index * 60_000,
        ...(isTopic ? { target_source_ref: topicSourceRef } : {}),
      }))
    }
    const manifestRel = 'imports/diary-1300.jsonl'
    await mkdir(join(workspaceDir, 'imports'), { recursive: true })
    await writeFile(join(workspaceDir, manifestRel), lines.join('\n') + '\n', 'utf8')

    let activeWrites = 0
    let maxConcurrentWrites = 0
    const createdByUid = new Map<string, { path: string; body: Record<string, unknown> }>()
    const senderSnapshotSpy = vi.fn(async () => ({ nickname: 'RinKu' }))
    const invalidateSpy = vi.fn(async () => {})
    const syncTagsSpy = vi.fn(async () => {})

    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => makeSession(18811),
      openSourceRef: async (ref, userId) => {
        expect(userId).toBe(18811)
        if (ref === topicSourceRef) {
          return { version: 1, userId, kind: 'topic', ownerRef: 'topic-uid-diary', displayName: '历史日记' } as ArkmeSourceRefPayload
        }
        throw new ArkmePluginError('source-ref-invalid', '无效来源', false, 400)
      },
      verifyWritableTopics: async topicUids => {
        const result = new Map<string, { displayName: string }>()
        if (topicUids.has('topic-uid-diary')) result.set('topic-uid-diary', { displayName: '历史日记' })
        return result
      },
      currentSenderSnapshot: senderSnapshotSpy,
      createPersonalRecord: async (path, body, _session, _signal, options) => {
        expect(options?.omitSelfRoleSnapshot).toBe(true)
        expect(options?.trackWriteOutcome).toBe(true)
        activeWrites += 1
        maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites)
        await new Promise(resolve => setTimeout(resolve, 1))
        activeWrites -= 1
        const uid = String(body.record_uid)
        createdByUid.set(uid, { path, body })
        return { record_uid: uid, status: 1 } as never
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      syncCreatedRecordTags: syncTagsSpy,
      invalidateRecordProjection: invalidateSpy,
      sleep: async () => {},
    })

    const { tool } = createRegisteredManifestTool(owner)
    const fake = makeFakeAgent(workspaceDir)

    const prepRaw = await tool.execute({
      action: 'prepare',
      import_batch_id: 'rinku-diary-2025',
      manifest_path: manifestRel,
    }, { agent: fake.agent, callId: 'call-prep-1', rootCallId: 'call-prep-1' } as never)
    const prepParsed = JSON.parse(String(prepRaw)) as { status: string; question: string; expiresAtMillis: number }
    expect(prepParsed.status).toBe('confirmation_required')
    expect(prepParsed.question).toContain('共 1300 条')
    expect(prepParsed.question).toContain('主题「历史日记」')
    expect(prepParsed.question).not.toContain(diarySecretMarker)
    expect(prepParsed.question).not.toContain(workspaceDir)

    // Record tool result + verbatim assistant message + explicit human confirmation in session events.
    fake.push({
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        message: {
          role: 'tool',
          toolCallId: 'call-prep-1',
          source: { callId: 'call-prep-1' },
          content: [{ type: 'text', text: JSON.stringify(prepParsed) }],
          isError: false,
        },
      },
    })
    fake.push({
      type: 'assistant/message',
      surfaceOp: 'append',
      data: { message: { role: 'assistant', content: [{ type: 'text', text: prepParsed.question }] } },
    })
    fake.push({
      type: 'user/message',
      data: { id: 'u-confirm-1', source: { kind: 'user' }, content: [{ type: 'text', text: '确认导入' }] },
    })

    const runRaw = String(await tool.execute({
      action: 'import',
      import_batch_id: 'rinku-diary-2025',
      manifest_path: manifestRel,
    }, { agent: fake.agent, callId: 'call-run-1', rootCallId: 'call-run-1' } as never))

    expect(Buffer.byteLength(runRaw, 'utf8')).toBeLessThan(2048)
    expect(runRaw).not.toContain(diarySecretMarker)
    expect(runRaw).not.toContain(workspaceDir)
    expect(runRaw).toContain('"synced": 1300')
    expect(runRaw).toContain('"status": "completed"')

    expect(createdByUid.size).toBe(1_300)
    expect(maxConcurrentWrites).toBeGreaterThan(1)
    expect(maxConcurrentWrites).toBeLessThanOrEqual(4)
    expect(senderSnapshotSpy).toHaveBeenCalledTimes(1)
    expect(invalidateSpy).toHaveBeenCalledTimes(1)
    expect(syncTagsSpy).toHaveBeenCalledTimes(1_300)

    const firstTopicUid = deriveManifestRecordUid(18811, 'rinku-diary-2025', 'diary-0001')
    const firstTopicWrite = createdByUid.get(firstTopicUid)!
    expect(firstTopicWrite.path).toBe('/api/v1/topics/records/create')
    expect(firstTopicWrite.body.topic_uid).toBe('topic-uid-diary')
    expect(firstTopicWrite.body.send_at).toBe(1_700_000_000_000)
    expect((firstTopicWrite.body.content_payload as Record<string, unknown>).text_format).toBe('markdown')

    // Re-running prepare on the exact same batch sees all 1,300 already synced and asks no confirmation.
    const repeatPrepRaw = String(await tool.execute({
      action: 'prepare',
      import_batch_id: 'rinku-diary-2025',
      manifest_path: manifestRel,
    }, { agent: fake.agent, callId: 'call-prep-2', rootCallId: 'call-prep-2' } as never))
    expect(repeatPrepRaw).toContain('"already_complete": true')
    expect(repeatPrepRaw).toContain('"already_synced_count": 1300')
    expect(repeatPrepRaw).toContain('"pending_import_count": 0')

    // Frozen snapshot directory must have no leftover .jsonl.snap files after completion.
    const leftSnaps = await readdir(join(stateDir, 'test', '18811', 'plans')).catch(() => [])
    expect(leftSnaps).toEqual([])
    owner.dispose()
  })

  it('recovers from 429/timeout via receipt reconciliation, resumes with zero duplicates, and rejects item_key content conflict', async () => {
    const stateDir = await makeTempDir('arkme-manifest-resume-')
    const jsonl = [
      JSON.stringify({ item_key: 'a1', send_at: 1_700_000_001_000, text: 'Day 1' }),
      JSON.stringify({ item_key: 'a2', send_at: 1_700_000_002_000, text: 'Day 2 (429 retry)' }),
      JSON.stringify({ item_key: 'a3', send_at: 1_700_000_003_000, text: 'Day 3 (timeout -> receipt accepted)' }),
      JSON.stringify({ item_key: 'a4', send_at: 1_700_000_004_000, text: 'Day 4 (fails run 1, succeeds run 2)' }),
      JSON.stringify({ item_key: 'a5', send_at: 1_700_000_005_000, text: 'Day 5 (remote 40001 conflict)' }),
    ].join('\n') + '\n'

    const attempts = new Map<string, number>()
    let runPhase = 1
    const uidOf = (key: string) => deriveManifestRecordUid(10001, 'resume-batch', key)

    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => makeSession(10001),
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body) => {
        const uid = String(body.record_uid)
        const count = (attempts.get(uid) ?? 0) + 1
        attempts.set(uid, count)
        if (uid === uidOf('a2') && count === 1) {
          throw new ArkmeUpstreamResponseError('rate-limited', '429', true, 429)
        }
        if (uid === uidOf('a3')) {
          throw new ArkmePluginError('request-timeout', 'timeout', true, 504, { writeOutcomeUnknown: true })
        }
        if (uid === uidOf('a4') && runPhase === 1) {
          throw new ArkmeUpstreamResponseError('temp-down', '503', true, 503)
        }
        if (uid === uidOf('a5')) {
          throw new ArkmeUpstreamResponseError('arkme-code-40001', 'record already exists with different payload', false, 409)
        }
        return { record_uid: uid, status: 1 } as never
      },
      readWriteReceipt: async (_session, recordUid): Promise<PersonalRecordWriteReceipt> => {
        if (recordUid === uidOf('a3')) {
          return { state: 'accepted', acceptedAt: 1_700_000_003_000, completionStatus: 'completed', recordStatus: 1, currentVersion: 1 }
        }
        return { state: 'not_accepted' }
      },
      sleep: async () => {},
      maxItemRetries: 1,
    })

    const plan1 = await owner.prepareFromText({ importBatchId: 'resume-batch', manifestJsonl: jsonl })
    expect(plan1.ready).toBe(true)
    const run1 = await owner.runPrepared({ planRef: plan1.planRef, expectedUserId: 10001 })
    expect(run1.status).toBe('completed_with_errors')
    expect(run1.counts).toEqual({
      synced: 3, // a1, a2 (retried), a3 (reconciled via receipt!)
      alreadySynced: 0,
      failed: 1, // a4
      conflict: 1, // a5 (40001)
      uncertain: 0,
      pending: 0,
      cancelled: 0,
    })

    // Run 2: resume with same items (dropping a5 remote-conflict so batch can finish a4 cleanly)
    runPhase = 2
    const jsonlResume = [
      JSON.stringify({ item_key: 'a1', send_at: 1_700_000_001_000, text: 'Day 1' }),
      JSON.stringify({ item_key: 'a2', send_at: 1_700_000_002_000, text: 'Day 2 (429 retry)' }),
      JSON.stringify({ item_key: 'a3', send_at: 1_700_000_003_000, text: 'Day 3 (timeout -> receipt accepted)' }),
      JSON.stringify({ item_key: 'a4', send_at: 1_700_000_004_000, text: 'Day 4 (fails run 1, succeeds run 2)' }),
    ].join('\n') + '\n'
    const a1AttemptsBefore = attempts.get(uidOf('a1'))!
    const a2AttemptsBefore = attempts.get(uidOf('a2'))!
    const a3AttemptsBefore = attempts.get(uidOf('a3'))!

    const plan2 = await owner.prepareFromText({ importBatchId: 'resume-batch', manifestJsonl: jsonlResume })
    expect(plan2.ready).toBe(true)
    expect(plan2.alreadySyncedCount).toBe(3)
    expect(plan2.pendingImportCount).toBe(1)

    const run2 = await owner.runPrepared({ planRef: plan2.planRef, expectedUserId: 10001 })
    expect(run2.status).toBe('completed')
    expect(run2.counts.synced).toBe(1)
    expect(run2.counts.alreadySynced).toBe(3)
    // Already-synced items must NEVER hit the server again.
    expect(attempts.get(uidOf('a1'))).toBe(a1AttemptsBefore)
    expect(attempts.get(uidOf('a2'))).toBe(a2AttemptsBefore)
    expect(attempts.get(uidOf('a3'))).toBe(a3AttemptsBefore)

    // Mutating content of already-synced item_key 'a1' MUST produce a conflict (never silently overwrite).
    const mutatedJsonl = JSON.stringify({ item_key: 'a1', send_at: 1_700_000_001_000, text: 'Day 1 TAMPERED' }) + '\n'
    const planConflict = await owner.prepareFromText({ importBatchId: 'resume-batch', manifestJsonl: mutatedJsonl })
    expect(planConflict.ready).toBe(false)
    expect(planConflict.conflictCount).toBe(1)
    expect(planConflict.errorCodeCounts['record-manifest-item-conflict']).toBe(1)
    owner.dispose()
  })

  it('blocks TOCTOU modification after prepare, symlink/traversal paths, account switch mid-run, and supports graceful cancel', async () => {
    const stateDir = await makeTempDir('arkme-manifest-sec-')
    const workspaceDir = await makeTempDir('arkme-manifest-sec-ws-')
    const outsideFile = join(await makeTempDir('arkme-manifest-outside-'), 'secret.jsonl')
    await writeFile(outsideFile, JSON.stringify({ item_key: 'x', send_at: 1_700_000_000_000, text: 'secret' }) + '\n')
    await symlink(outsideFile, join(workspaceDir, 'link.jsonl'))
    await writeFile(join(workspaceDir, '.env'), 'SECRET=1\n')
    await writeFile(
      join(workspaceDir, 'ok.jsonl'),
      JSON.stringify({ item_key: 'k1', send_at: 1_700_000_000_000, text: 'Original' }) + '\n',
    )

    let currentUserId = 10001
    const writeSpy = vi.fn(async (_path: string, body: Record<string, unknown>) => ({
      record_uid: String(body.record_uid),
      status: 1,
    }))

    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => makeSession(currentUserId),
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: writeSpy as never,
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      sleep: async () => {},
    })
    const { tool } = createRegisteredManifestTool(owner)
    const fake = makeFakeAgent(workspaceDir)

    // 1. Reject traversal, absolute path, symlink, and sensitive credential file.
    await expect(tool.execute(
      { action: 'prepare', import_batch_id: 'sec-1', manifest_path: '../outside.jsonl' },
      { agent: fake.agent, callId: 'c1', rootCallId: 'c1' } as never,
    )).rejects.toThrow()
    await expect(tool.execute(
      { action: 'prepare', import_batch_id: 'sec-1', manifest_path: outsideFile },
      { agent: fake.agent, callId: 'c2', rootCallId: 'c2' } as never,
    )).rejects.toThrow()
    await expect(tool.execute(
      { action: 'prepare', import_batch_id: 'sec-1', manifest_path: 'link.jsonl' },
      { agent: fake.agent, callId: 'c3', rootCallId: 'c3' } as never,
    )).rejects.toThrow(/符号链接/)
    await expect(tool.execute(
      { action: 'prepare', import_batch_id: 'sec-1', manifest_path: '.env' },
      { agent: fake.agent, callId: 'c4', rootCallId: 'c4' } as never,
    )).rejects.toThrow(/敏感/)

    // 2. TOCTOU: mutate ok.jsonl after prepare & user confirmation before import executes.
    const prepRaw = await tool.execute(
      { action: 'prepare', import_batch_id: 'toctou-batch', manifest_path: 'ok.jsonl' },
      { agent: fake.agent, callId: 'c-toctou-1', rootCallId: 'c-toctou-1' } as never,
    )
    const prepParsed = JSON.parse(String(prepRaw)) as { status: string; question: string; expiresAtMillis: number }
    fake.push({
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        message: {
          role: 'tool',
          toolCallId: 'c-toctou-1',
          source: { callId: 'c-toctou-1' },
          content: [{ type: 'text', text: JSON.stringify(prepParsed) }],
          isError: false,
        },
      },
    })
    fake.push({
      type: 'assistant/message',
      surfaceOp: 'append',
      data: { message: { role: 'assistant', content: [{ type: 'text', text: prepParsed.question }] } },
    })
    fake.push({
      type: 'user/message',
      data: { id: 'u-toctou', source: { kind: 'user' }, content: [{ type: 'text', text: '确认导入' }] },
    })

    // Attacker modifies manifest AFTER confirmation!
    await writeFile(
      join(workspaceDir, 'ok.jsonl'),
      JSON.stringify({ item_key: 'k1', send_at: 1_700_000_000_000, text: 'INJECTED AFTER CONFIRM' }) + '\n',
    )
    await expect(tool.execute(
      { action: 'import', import_batch_id: 'toctou-batch', manifest_path: 'ok.jsonl' },
      { agent: fake.agent, callId: 'c-toctou-2', rootCallId: 'c-toctou-2' } as never,
    )).rejects.toThrow(/修改|变化/)
    expect(writeSpy).toHaveBeenCalledTimes(0)

    // 3. Mid-batch account switch immediately halts writes without writing to the new account.
    let writtenCount = 0
    const accountOwner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => makeSession(currentUserId),
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body, sess) => {
        expect(sess.userId).toBe(10001)
        writtenCount += 1
        if (writtenCount === 2) currentUserId = 20002
        return { record_uid: String(body.record_uid), status: 1 } as never
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 1,
      sleep: async () => {},
    })
    const batchLines = Array.from({ length: 6 }, (_, i) =>
      JSON.stringify({ item_key: `acc-${String(i)}`, send_at: 1_700_000_000_000 + i * 1000, text: `item ${String(i)}` }),
    ).join('\n') + '\n'
    const accPlan = await accountOwner.prepareFromText({ importBatchId: 'acct-switch-batch', manifestJsonl: batchLines })
    const accRes = await accountOwner.runPrepared({ planRef: accPlan.planRef, expectedUserId: 10001 })
    expect(accRes.status).toBe('stopped_account_changed')
    expect(accRes.stopped).toBe('account_changed')
    expect(accRes.counts.synced).toBe(2)
    expect(accRes.counts.pending).toBe(4)

    // User 20002 cannot read user 10001's batch status.
    const crossUserStatus = await accountOwner.status('acct-switch-batch')
    expect(crossUserStatus.found).toBe(false)

    // 4. Graceful cancel stops dispatching new items while letting in-flight settle cleanly.
    currentUserId = 10001
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
    let inFlightStarted!: () => void
    const startedPromise = new Promise<void>(resolve => { inFlightStarted = resolve })
    let cancelWrites = 0

    const cancelOwner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => makeSession(10001),
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body) => {
        cancelWrites += 1
        if (cancelWrites === 1) {
          inFlightStarted()
          await firstGate
        }
        return { record_uid: String(body.record_uid), status: 1 } as never
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 1,
      sleep: async () => {},
    })
    const cancelPlan = await cancelOwner.prepareFromText({ importBatchId: 'cancel-batch', manifestJsonl: batchLines })
    const runPromise = cancelOwner.runPrepared({ planRef: cancelPlan.planRef, expectedUserId: 10001 })
    await startedPromise
    const cancelPromise = cancelOwner.cancel('cancel-batch')
    releaseFirst()
    const [runOut, cancelOut] = await Promise.all([runPromise, cancelPromise])
    expect(runOut.status).toBe('cancelled')
    expect(runOut.stopped).toBe('cancelled')
    expect(runOut.counts.synced).toBe(1)
    expect(runOut.counts.cancelled).toBe(5)
    expect(cancelOut.cancelledActiveRun).toBe(true)
    expect(cancelOut.status).toBe('cancelled')

    owner.dispose()
    accountOwner.dispose()
    cancelOwner.dispose()
  })

  it('exposes identical Host owner semantics through public SDK & Host API and handles unsupported Hosts cleanly', async () => {
    const stateDir = await makeTempDir('arkme-manifest-sdk ')
    const created: Array<{ uid: string; title: string; text: string; sendAt: number }> = []
    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => makeSession(30003),
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body) => {
        created.push({
          uid: String(body.record_uid),
          title: String(body.title),
          text: String(body.text_content),
          sendAt: Number(body.send_at),
        })
        return { record_uid: String(body.record_uid), status: 1 } as never
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      sleep: async () => {},
    })

    const fakeService = {
      providerCapabilities: () => ({
        contractVersion: 1 as const,
        provider: '@senguoyun/dsh-arkme' as const,
        sdk: '@senguoyun/dsh-arkme/sdk' as const,
        environment: 'test' as const,
        features: {
          authStatus: true as const,
          cachedSnapshot: true as const,
          remoteRefresh: true as const,
          search: true as const,
          createText: true as const,
          retryOutbox: true as const,
          revisionPolling: true as const,
          userProfile: true as const,
          imageRead: true as const,
          recordCalendar: true as const,
          sourceDirectory: true as const,
          sourceTimeline: true as const,
          sourceTextSend: true as const,
          outgoingCall: true as const,
          callHistory: true as const,
          richContentRead: true,
          richContentSend: true,
          fileUpload: true,
          groupMembers: true as const,
          userCard: true as const,
          openPrivateChat: true as const,
          groupSettings: true as const,
          recordManifestImport: owner.capabilities(),
        },
        limits: { maxTextLength: 20_000, maxSearchResults: 30, maxSyncPages: 20, maxImageBytes: 2_097_152 },
      }),
      providerState: async () => ({
        contractVersion: 1 as const,
        provider: '@senguoyun/dsh-arkme' as const,
        environment: 'test' as const,
        authStatus: 'authenticated' as const,
        userId: 30003,
        revision: 1,
      }),
      prepareRecordManifestImportText: owner.prepareFromText.bind(owner),
      runPreparedRecordManifestImport: owner.runPrepared.bind(owner),
      recordManifestImportStatus: owner.status.bind(owner),
      cancelRecordManifestImport: owner.cancel.bind(owner),
      discardRecordManifestImportPlan: owner.discardPlan.bind(owner),
    }

    let handler!: ReturnType<typeof createArkmeHostApi>
    const server = createServer((req, res) => { void handler(req, res) })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    handler = createArkmeHostApi(fakeService as never, { allowNonLoopback: true, expectedPort: addr.port })
    const origin = `http://127.0.0.1:${String(addr.port)}`
    const localFetch: typeof fetch = (input, init) => {
      const url = typeof input === 'string' && input.startsWith('/') ? `${origin}${input}` : input
      return fetch(url, init)
    }

    try {
      const sdk = createArkmeSdk({ route: '/arkme-self/api', fetchImpl: localFetch })
      const caps = await sdk.recordManifestImportCapabilities()
      expect(caps).toEqual({
        version: 1,
        maxItems: 5_000,
        maxLineBytes: 128 * 1024,
        maxManifestBytes: 32 * 1024 * 1024,
        maxHttpRequestBytes: 16 * 1024 * 1024,
        maxAttachmentsPerItem: 9,
        supportsAttachments: false,
        supportsWorkspaceAttachments: false,
      })

      const plan = await sdk.prepareRecordManifestImport({
        importBatchId: 'sdk-batch-1',
        expectedAccountScope: 'test:30003',
        items: [
          { item_key: 's1', title: 'SDK 导入 1', text: '第一条记录', send_at: '2025-01-01T08:00:00+08:00' },
          { item_key: 's2', title: 'SDK 导入 2', text: '**第二条**', text_format: 'markdown', send_at: 1_735_776_000_000 },
        ],
      })
      expect(plan.ready).toBe(true)
      expect(plan.pendingImportCount).toBe(2)

      const runResult = await sdk.runRecordManifestImport({
        planRef: plan.planRef,
        expectedAccountScope: plan.expectedAccountScope,
        confirmed: true,
      })
      expect(runResult.status).toBe('completed')
      expect(runResult.counts.synced).toBe(2)
      expect(created).toHaveLength(2)
      expect(created[0]!.uid).toBe(deriveManifestRecordUid(30003, 'sdk-batch-1', 's1'))

      // R1-005: SDK re-running an already-synced batch settles idempotently with zero remote writes.
      const replayPlan = await sdk.prepareRecordManifestImport({
        importBatchId: 'sdk-batch-1',
        expectedAccountScope: 'test:30003',
        items: [
          { item_key: 's1', title: 'SDK 导入 1', text: '第一条记录', send_at: '2025-01-01T08:00:00+08:00' },
          { item_key: 's2', title: 'SDK 导入 2', text: '**第二条**', text_format: 'markdown', send_at: 1_735_776_000_000 },
        ],
      })
      expect(replayPlan.ready).toBe(true)
      expect(replayPlan.alreadySyncedCount).toBe(2)
      const replayRun = await sdk.runRecordManifestImport({
        planRef: replayPlan.planRef,
        expectedAccountScope: replayPlan.expectedAccountScope,
        confirmed: true,
      })
      expect(replayRun.status).toBe('completed')
      expect(replayRun.counts.synced).toBe(0)
      expect(replayRun.counts.alreadySynced).toBe(2)
      expect(created).toHaveLength(2)

      // R1-004: SDK enforces maxHttpRequestBytes before sending an oversized HTTP request body.
      const hugeText = 'x'.repeat(17 * 1024 * 1024)
      await expect(sdk.prepareRecordManifestImport({
        importBatchId: 'sdk-oversize',
        expectedAccountScope: 'test:30003',
        manifestJsonl: hugeText,
      })).rejects.toMatchObject({ body: { code: 'record-manifest-http-request-too-large' } })

      const status = await sdk.recordManifestImportStatus('sdk-batch-1')
      expect(status.found).toBe(true)
      expect(status.status).toBe('completed')
      expect(status.counts?.synced).toBe(2)

      // Test explicit graceful error when talking to an older Host without recordManifestImport capability.
      const legacySdk = createArkmeSdk({
        route: '/arkme-self/api',
        fetchImpl: async () => new Response(JSON.stringify({
          ok: true,
          value: { ...fakeService.providerCapabilities(), features: { createText: true } },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      })
      expect(await legacySdk.recordManifestImportCapabilities()).toBeNull()
      await expect(legacySdk.prepareRecordManifestImport({
        importBatchId: 'legacy-1',
        items: [{ item_key: 'x', text: 'hi', send_at: 1_700_000_000_000 }],
      })).rejects.toThrow(/不支持批量清单导入/)
    } finally {
      server.close()
      owner.dispose()
    }
  })

  it('R1-001: enforces atomic account-level admission against concurrent runPrepared calls', async () => {
    const stateDir = await makeTempDir('arkme-manifest-race-')
    const session = makeSession(40001)
    let enteredWrites = 0
    let releaseWrite!: () => void
    const writeBarrier = new Promise<void>(resolve => { releaseWrite = resolve })
    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body) => {
        enteredWrites += 1
        await writeBarrier
        return { record_uid: body.record_uid, status: 1 }
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      sleep: async () => {},
    })
    try {
      const planA = await owner.prepareFromText({
        importBatchId: 'race-batch-a',
        items: [{ item_key: 'a1', text: 'A', send_at: 1_700_000_000_000 }],
      })
      const planB = await owner.prepareFromText({
        importBatchId: 'race-batch-b',
        items: [{ item_key: 'b1', text: 'B', send_at: 1_700_000_000_000 }],
      })

      const runA = owner.runPrepared({ planRef: planA.planRef, expectedUserId: session.userId })
      const runB = owner.runPrepared({ planRef: planB.planRef, expectedUserId: session.userId })

      await expect(runB).rejects.toMatchObject({ code: 'record-manifest-batch-already-running' })
      releaseWrite()
      const resA = await runA
      expect(resA.status).toBe('completed')
      expect(enteredWrites).toBe(1)
    } finally {
      owner.dispose()
    }
  })

  it('R1-002/R1-008: settles only completed receipts, tracks 50001/prior unknown outcomes, and survives crash via WAL', async () => {
    const stateDir = await makeTempDir('arkme-manifest-wal-')
    const session = makeSession(40002)
    let receiptStage: 'pending_v1' | 'pending_edited' | 'completed' = 'pending_v1'
    let attemptsFor50001 = 0
    let attemptsForMixed = 0

    const owner1 = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body) => {
        const uid = String(body.record_uid)
        if (uid === deriveManifestRecordUid(40002, 'wal-batch', 'k-50001')) {
          attemptsFor50001 += 1
          throw new ArkmeUpstreamResponseError('arkme-code-50001', 'server busy after primary write', true, 502, null)
        }
        if (uid === deriveManifestRecordUid(40002, 'wal-batch', 'k-mixed')) {
          attemptsForMixed += 1
          if (attemptsForMixed === 1) {
            throw new ArkmePluginError('arkme-timeout', 'timeout', true, 504, { writeOutcomeUnknown: true })
          }
          // Non-unknown 429 later must NOT erase the earlier unknown write outcome!
          throw new ArkmePluginError('arkme-rate-limited', 'rate limit', true, 429, { writeOutcomeUnknown: false })
        }
        return { record_uid: uid, status: 1 }
      },
      readWriteReceipt: async (_sess, uid): Promise<PersonalRecordWriteReceipt> => {
        if (uid === deriveManifestRecordUid(40002, 'wal-batch', 'k-50001')) {
          if (receiptStage === 'pending_v1') {
            return { state: 'accepted', acceptedAt: 1_700_000_000_000, recordStatus: 1, currentVersion: 1, completionStatus: 'pending' }
          }
          if (receiptStage === 'pending_edited') {
            return { state: 'accepted', acceptedAt: 1_700_000_000_000, recordStatus: 1, currentVersion: 2, completionStatus: 'pending' }
          }
          return { state: 'accepted', acceptedAt: 1_700_000_000_000, recordStatus: 1, currentVersion: 1, completionStatus: 'completed' }
        }
        return { state: 'accepted', acceptedAt: 1_700_000_000_000, recordStatus: 1, currentVersion: 1, completionStatus: 'completed' }
      },
      concurrency: 1,
      maxItemRetries: 1,
      sleep: async () => {},
    })

    const items = [
      { item_key: 'k-50001', text: '50001 待完成项', send_at: 1_700_000_000_000 },
      { item_key: 'k-mixed', text: '先超时后429', send_at: 1_700_000_001_000 },
    ]
    const p1 = await owner1.prepareFromText({ importBatchId: 'wal-batch', items })
    const r1 = await owner1.runPrepared({ planRef: p1.planRef, expectedUserId: session.userId })
    // k-50001 stays uncertain because receipt completionStatus is pending; k-mixed reconciled to completed!
    expect(r1.status).toBe('completed_with_errors')
    expect(r1.counts.uncertain).toBe(1)
    expect(r1.counts.synced).toBe(1)
    expect(r1.errorCodeCounts['record-manifest-completion-pending']).toBe(1)
    expect(attemptsFor50001).toBe(2)
    owner1.dispose()

    // Resume on a brand-new owner while edited record is still pending: must NOT replay create!
    receiptStage = 'pending_edited'
    const replaySpy = vi.fn(async () => ({ record_uid: 'should-not-run', status: 1 }))
    const owner2 = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: replaySpy,
      readWriteReceipt: async (): Promise<PersonalRecordWriteReceipt> => ({
        state: 'accepted', acceptedAt: 1_700_000_000_000, recordStatus: 1, currentVersion: 2, completionStatus: 'pending',
      }),
      sleep: async () => {},
    })
    const p2 = await owner2.prepareFromText({ importBatchId: 'wal-batch', items })
    expect(p2.uncertainCount).toBe(1)
    expect(p2.alreadySyncedCount).toBe(1)
    const r2 = await owner2.runPrepared({ planRef: p2.planRef, expectedUserId: session.userId })
    expect(r2.counts.uncertain).toBe(1)
    expect(replaySpy).not.toHaveBeenCalled()
    owner2.dispose()

    // Once receipt transitions to completed, new owner settles to synced without replaying create.
    const owner3 = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: replaySpy,
      readWriteReceipt: async (): Promise<PersonalRecordWriteReceipt> => ({
        state: 'accepted', acceptedAt: 1_700_000_000_000, recordStatus: 1, currentVersion: 2, completionStatus: 'completed',
      }),
      sleep: async () => {},
    })
    // Also verify tampered content on previously WAL-persisted item is rejected as conflict!
    const tampered = await owner3.prepareFromText({
      importBatchId: 'wal-batch',
      items: [{ item_key: 'k-50001', text: '被篡改的正文', send_at: 1_700_000_000_000 }],
    })
    expect(tampered.ready).toBe(false)
    expect(tampered.conflictCount).toBe(1)

    const p3 = await owner3.prepareFromText({ importBatchId: 'wal-batch', items })
    const r3 = await owner3.runPrepared({ planRef: p3.planRef, expectedUserId: session.userId })
    expect(r3.status).toBe('completed')
    expect(r3.counts.synced).toBe(1)
    expect(r3.counts.alreadySynced).toBe(1)
    expect(replaySpy).not.toHaveBeenCalled()
    owner3.dispose()
  })

  it('R1-006/R1-010/R1-013/R1-015: handles Object prototype item keys, scopes status/cancel to current manifest, and scavenges orphan snapshots', async () => {
    const stateDir = await makeTempDir('arkme-manifest-proto-')
    const session = makeSession(40003)

    // Plant an expired orphan plan snapshot file from a prior crash (older than plan TTL).
    const plansDir = join(stateDir, 'test', String(session.userId), 'plans')
    await mkdir(plansDir, { recursive: true })
    const orphanSnap = join(plansDir, 'arkme-manifest-plan-v1.orphan.jsonl.snap')
    await writeFile(orphanSnap, '{"item_key":"stale"}\n', 'utf8')
    const expiredAt = new Date(Date.now() - 20 * 60_000)
    await utimes(orphanSnap, expiredAt, expiredAt)

    let failBadItem = true
    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body) => {
        if (failBadItem && String(body.text_content) === 'bad-row') {
          throw new ArkmePluginError('record-invalid', 'bad', false, 400)
        }
        return { record_uid: body.record_uid, status: 1 }
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      sleep: async () => {},
    })

    try {
      // R1-006: Object.prototype property names as valid item_key must succeed without false conflicts.
      const protoPlan = await owner.prepareFromText({
        importBatchId: 'proto-batch',
        items: [
          { item_key: 'constructor', text: 'ok-1', send_at: 1_700_000_000_000 },
          { item_key: 'toString', text: 'ok-2', send_at: 1_700_000_001_000 },
          { item_key: 'hasOwnProperty', text: 'ok-3', send_at: 1_700_000_002_000 },
          { item_key: '__proto__', text: 'ok-4', send_at: 1_700_000_003_000 },
          { item_key: 'drop-me', text: 'bad-row', send_at: 1_700_000_004_000 },
        ],
      })
      expect(protoPlan.ready).toBe(true)
      expect(protoPlan.conflictCount).toBe(0)
      // R1-015: orphan snapshot was scavenged during prepare.
      const remainingSnaps = await readdir(plansDir)
      expect(remainingSnaps).not.toContain('arkme-manifest-plan-v1.orphan.jsonl.snap')

      const run1 = await owner.runPrepared({ planRef: protoPlan.planRef, expectedUserId: session.userId })
      expect(run1.counts.synced).toBe(4)
      expect(run1.counts.failed).toBe(1)

      // R1-010/R1-013: remove the failed item and re-run same batch; status() must reflect ONLY current 4 items.
      failBadItem = false
      const resumePlan = await owner.prepareFromText({
        importBatchId: 'proto-batch',
        items: [
          { item_key: 'constructor', text: 'ok-1', send_at: 1_700_000_000_000 },
          { item_key: 'toString', text: 'ok-2', send_at: 1_700_000_001_000 },
          { item_key: 'hasOwnProperty', text: 'ok-3', send_at: 1_700_000_002_000 },
          { item_key: '__proto__', text: 'ok-4', send_at: 1_700_000_003_000 },
        ],
      })
      const run2 = await owner.runPrepared({ planRef: resumePlan.planRef, expectedUserId: session.userId })
      expect(run2.status).toBe('completed')
      const status = await owner.status('proto-batch')
      expect(status.totalItems).toBe(4)
      expect(status.counts?.synced).toBe(4)
      expect(status.counts?.failed).toBe(0)
      expect(status.errorSamples).toEqual([])
    } finally {
      owner.dispose()
    }
  })

  it('R1-003/R1-009: decouples checkpoint persistence failure from remote create and waits for all workers to settle', async () => {
    const stateDir = await makeTempDir('arkme-manifest-persist-fail-')
    const session = makeSession(40004)
    const batchesDir = join(stateDir, 'test', String(session.userId), 'batches')
    let createCalls = 0
    let secondInFlightResolved = false
    let releaseFirst!: () => void
    let releaseSecond!: () => void
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
    const secondGate = new Promise<void>(resolve => { releaseSecond = resolve })
    let bothDispatched!: () => void
    const bothDispatchedPromise = new Promise<void>(resolve => { bothDispatched = resolve })

    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body) => {
        createCalls += 1
        if (createCalls === 2) bothDispatched()
        if (String(body.text_content) === 'first') {
          await firstGate
          // Make batches dir AND existing .wal.jsonl read-only AFTER both workers passed WAL and entered createPersonalRecord!
          for (const file of await readdir(batchesDir)) {
            if (file.endsWith('.wal.jsonl')) await chmod(join(batchesDir, file), 0o400)
          }
          await chmod(batchesDir, 0o500)
          return { record_uid: body.record_uid, status: 1 }
        }
        await secondGate
        secondInFlightResolved = true
        return { record_uid: body.record_uid, status: 1 }
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 2,
      maxItemRetries: 2,
      sleep: async () => {},
    })

    try {
      const plan = await owner.prepareFromText({
        importBatchId: 'persist-fail-batch',
        items: [
          { item_key: 'i1', text: 'first', send_at: 1_700_000_000_000 },
          { item_key: 'i2', text: 'second', send_at: 1_700_000_001_000 },
          { item_key: 'i3', text: 'third', send_at: 1_700_000_002_000 },
        ],
      })
      const runPromise = owner.runPrepared({ planRef: plan.planRef, expectedUserId: session.userId })
      // Prevent premature unhandled rejection if runPromise settles before await below.
      runPromise.catch(() => {})
      await bothDispatchedPromise
      releaseFirst()
      // Give first worker time to trigger post-success persistence failure while second worker is still in flight.
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(secondInFlightResolved).toBe(false)
      // Release second in-flight worker so all workers can converge.
      releaseSecond()
      await expect(runPromise).rejects.toMatchObject({ code: 'record-manifest-checkpoint-write-failed' })
      expect(secondInFlightResolved).toBe(true)
      // Must NOT replay the already-succeeded first create and must NOT dispatch third item!
      expect(createCalls).toBe(2)
    } finally {
      await chmod(batchesDir, 0o700).catch(() => {})
      for (const file of await readdir(batchesDir).catch(() => [] as string[])) {
        if (file.endsWith('.wal.jsonl')) await chmod(join(batchesDir, file), 0o600).catch(() => {})
      }
      owner.dispose()
    }
  })

  it('R1-011/R1-012/R1-014: uses lightweight topic metadata verification and re-verifies writability at run time', async () => {
    const calledPaths: string[] = []
    let topicLocked = false
    const runtime = {
      authenticatedPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        calledPaths.push(path)
        if (path === '/api/v1/topics/display/metadata') {
          const uid = String(body.topic_uid)
          return {
            topic_core: {
              topic_uid: uid,
              kind: 1,
              status: 1,
              privacy_state: topicLocked ? 2 : 1,
              show_in_home: true,
              title: '深分页主题',
            },
          }
        }
        throw new Error(`unexpected path: ${path}`)
      }),
    } as unknown as ServiceRuntime
    const sourceService = new SourceService(runtime)
    const session = makeSession(40005)
    const verified = await sourceService.verifyWritableTopicUids(new Set(['topic-deep-1']), session)
    expect(verified.get('topic-deep-1')?.displayName).toBe('深分页主题')
    expect(calledPaths).toEqual(['/api/v1/topics/display/metadata'])

    const stateDir = await makeTempDir('arkme-manifest-topic-lock-')
    const createSpy = vi.fn(async () => ({ record_uid: 'r', status: 1 }))
    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => ({
        version: 1,
        userId: session.userId,
        kind: 'topic',
        ownerRef: 'topic-deep-1',
        displayName: '深分页主题',
      }),
      verifyWritableTopics: (uids, sess, sig) => sourceService.verifyWritableTopicUids(uids, sess, sig),
      createPersonalRecord: createSpy,
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      sleep: async () => {},
    })
    try {
      const plan = await owner.prepareFromText({
        importBatchId: 'topic-lock-batch',
        defaultTargetSourceRef: 'topic-ref-1',
        items: [{ item_key: 't1', text: '公开主题写入', send_at: 1_700_000_000_000 }],
      })
      expect(plan.ready).toBe(true)

      // Topic becomes privacy-locked AFTER prepare and BEFORE execution!
      topicLocked = true
      const res = await owner.runPrepared({ planRef: plan.planRef, expectedUserId: session.userId })
      expect(res.status).toBe('completed_with_errors')
      expect(res.counts.failed).toBe(1)
      expect(res.errorCodeCounts['record-manifest-topic-unavailable']).toBe(1)
      expect(createSpy).not.toHaveBeenCalled()
    } finally {
      owner.dispose()
    }
  })

  it('R2-001: preserves permanent compact identity ledger after pruning verbose completed batch checkpoints', async () => {
    const stateDir = await makeTempDir('arkme-manifest-prune-id-')
    const session = makeSession(50001)
    let createCalls = 0
    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body) => {
        createCalls += 1
        return { record_uid: body.record_uid, status: 1 }
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      maxRetainedBatches: 2,
      sleep: async () => {},
    })

    try {
      for (const batchId of ['b-1', 'b-2', 'b-3', 'b-4']) {
        const plan = await owner.prepareFromText({
          importBatchId: batchId,
          items: [{ item_key: 'k1', text: `content-${batchId}`, send_at: 1_700_000_000_000 }],
        })
        const res = await owner.runPrepared({ planRef: plan.planRef, expectedUserId: session.userId })
        expect(res.status).toBe('completed')
      }
      expect(createCalls).toBe(4)

      const batchesDir = join(stateDir, 'test', String(session.userId), 'batches')
      const identityDir = join(stateDir, 'test', String(session.userId), 'identity')
      const remainingBatchFiles = (await readdir(batchesDir)).filter(f => f.endsWith('.json'))
      const identityFiles = (await readdir(identityDir)).filter(f => f.endsWith('.json'))
      expect(remainingBatchFiles.length).toBeLessThanOrEqual(2)
      expect(identityFiles.length).toBeGreaterThanOrEqual(2)

      // Replay pruned batch b-1 with identical content -> zero remote writes, alreadySynced!
      const replaySame = await owner.prepareFromText({
        importBatchId: 'b-1',
        items: [{ item_key: 'k1', text: 'content-b-1', send_at: 1_700_000_000_000 }],
      })
      expect(replaySame.ready).toBe(true)
      expect(replaySame.alreadySyncedCount).toBe(1)
      expect(replaySame.pendingImportCount).toBe(0)
      const replayRes = await owner.runPrepared({ planRef: replaySame.planRef, expectedUserId: session.userId })
      expect(replayRes.status).toBe('completed')
      expect(replayRes.counts.alreadySynced).toBe(1)
      expect(replayRes.counts.synced).toBe(0)
      expect(createCalls).toBe(4)

      // Replay pruned batch b-1 with modified content -> deterministic conflict rejection!
      const replayTampered = await owner.prepareFromText({
        importBatchId: 'b-1',
        items: [{ item_key: 'k1', text: 'tampered-b-1', send_at: 1_700_000_000_000 }],
      })
      expect(replayTampered.ready).toBe(false)
      expect(replayTampered.conflictCount).toBe(1)
    } finally {
      owner.dispose()
    }
  })

  it('R2-003: preserves uncertain state across topic lock and reconciles via receipt once unlocked without re-creating', async () => {
    const stateDir = await makeTempDir('arkme-manifest-uncertain-lock-')
    const session = makeSession(50002)
    let topicWritable = true
    let receiptState: PersonalRecordWriteReceipt = { state: 'unavailable' }
    let createCalls = 0
    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => ({
        version: 1,
        userId: session.userId,
        kind: 'topic',
        ownerRef: 'topic-uncertain-1',
        displayName: '易锁主题',
      }),
      verifyWritableTopics: async (uids) => {
        const map = new Map<string, { displayName: string }>()
        if (topicWritable) {
          for (const uid of uids) map.set(uid, { displayName: '易锁主题' })
        }
        return map
      },
      createPersonalRecord: async () => {
        createCalls += 1
        throw new ArkmePluginError('arkme-timeout', 'timeout', true, 504, { writeOutcomeUnknown: true })
      },
      readWriteReceipt: async () => receiptState,
      maxItemRetries: 0,
      sleep: async () => {},
    })

    try {
      const items = [{ item_key: 'u1', text: '首轮未知结果', send_at: 1_700_000_000_000 }]
      const p1 = await owner.prepareFromText({
        importBatchId: 'uncertain-lock-batch',
        defaultTargetSourceRef: 'topic-ref-u1',
        items,
      })
      const r1 = await owner.runPrepared({ planRef: p1.planRef, expectedUserId: session.userId })
      expect(r1.counts.uncertain).toBe(1)
      expect(createCalls).toBe(1)

      // Prepare while topic is still writable, then lock topic BEFORE execution while receipt is still unavailable.
      const p2 = await owner.prepareFromText({
        importBatchId: 'uncertain-lock-batch',
        defaultTargetSourceRef: 'topic-ref-u1',
        items,
      })
      expect(p2.uncertainCount).toBe(1)
      topicWritable = false
      const r2 = await owner.runPrepared({ planRef: p2.planRef, expectedUserId: session.userId })
      // Must preserve uncertain state instead of downgrading to failed!
      expect(r2.counts.uncertain).toBe(1)
      expect(r2.counts.failed).toBe(0)
      expect(createCalls).toBe(1)

      // Unlock topic & receipt settles completed (edited v2): next run must settle synced with zero create calls!
      topicWritable = true
      receiptState = { state: 'accepted', acceptedAt: 1_700_000_000_000, recordStatus: 1, currentVersion: 2, completionStatus: 'completed' }
      const p3 = await owner.prepareFromText({
        importBatchId: 'uncertain-lock-batch',
        defaultTargetSourceRef: 'topic-ref-u1',
        items,
      })
      expect(p3.uncertainCount).toBe(1)
      const r3 = await owner.runPrepared({ planRef: p3.planRef, expectedUserId: session.userId })
      expect(r3.status).toBe('completed')
      expect(r3.counts.synced).toBe(1)
      expect(createCalls).toBe(1)
    } finally {
      owner.dispose()
    }
  })

  it('R2-004/R2-006: enforces post-WAL pre-dispatch cancel/account fence and cleans append-only WAL on compaction', async () => {
    const stateDir = await makeTempDir('arkme-manifest-wal-fence-')
    let activeUserId = 50003
    let walEntered!: () => void
    const walEnteredPromise = new Promise<void>(resolve => { walEntered = resolve })
    let releaseWal!: () => void
    const walGate = new Promise<void>(resolve => { releaseWal = resolve })
    let gatedOnce = false
    const createSpy = vi.fn(async (_path: string, body: Record<string, unknown>) => ({ record_uid: body.record_uid, status: 1 }))

    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => makeSession(activeUserId),
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: createSpy,
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      beforeWalAppend: async () => {
        if (!gatedOnce) {
          gatedOnce = true
          walEntered()
          await walGate
        }
      },
      concurrency: 1,
      sleep: async () => {},
    })

    try {
      // Case 1: account switches while worker is blocked on WAL append -> zero remote create dispatched!
      const p1 = await owner.prepareFromText({
        importBatchId: 'wal-fence-switch',
        items: [{ item_key: 'w1', text: '被切号拦截', send_at: 1_700_000_000_000 }],
      })
      const run1 = owner.runPrepared({ planRef: p1.planRef, expectedUserId: 50003 })
      await walEnteredPromise
      activeUserId = 59999
      releaseWal()
      const res1 = await run1
      expect(res1.status).toBe('stopped_account_changed')
      expect(res1.stopped).toBe('account_changed')
      expect(createSpy).not.toHaveBeenCalled()

      // Case 2: normal completion appends WAL and cleans .wal.jsonl after final atomic compaction.
      activeUserId = 50003
      const p2 = await owner.prepareFromText({
        importBatchId: 'wal-compact-ok',
        items: [
          { item_key: 'c1', text: '记录1', send_at: 1_700_000_000_000 },
          { item_key: 'c2', text: '记录2', send_at: 1_700_000_001_000 },
        ],
      })
      const res2 = await owner.runPrepared({ planRef: p2.planRef, expectedUserId: 50003 })
      expect(res2.status).toBe('completed')
      expect(res2.counts.synced).toBe(2)
      const batchFiles = await readdir(join(stateDir, 'test', '50003', 'batches'))
      expect(batchFiles.some(f => f.endsWith('.wal.jsonl'))).toBe(false)
    } finally {
      owner.dispose()
    }
  })

  it('R2-005: SourceService.verifyWritableTopicUids skips per-topic arkme-code-2001 NotFound while rethrowing transient 50001', async () => {
    const runtime = {
      authenticatedPost: vi.fn(async (_path: string, body: Record<string, unknown>) => {
        const uid = String(body.topic_uid)
        if (uid === 'topic-ok') {
          return { topic_core: { topic_uid: uid, kind: 1, status: 1, privacy_state: 1, show_in_home: true, title: '正常主题' } }
        }
        if (uid === 'topic-deleted') {
          throw new ArkmeUpstreamResponseError('arkme-code-2001', 'record not found', true, 502, null)
        }
        throw new ArkmeUpstreamResponseError('arkme-code-50001', 'server busy', true, 502, null)
      }),
    } as unknown as ServiceRuntime
    const sourceService = new SourceService(runtime)
    const session = makeSession(50005)

    const partial = await sourceService.verifyWritableTopicUids(new Set(['topic-ok', 'topic-deleted']), session)
    expect(partial.has('topic-ok')).toBe(true)
    expect(partial.has('topic-deleted')).toBe(false)

    await expect(
      sourceService.verifyWritableTopicUids(new Set(['topic-ok', 'topic-busy']), session),
    ).rejects.toMatchObject({ code: 'arkme-code-50001' })
  })

  it('R4-001/R4-003/R4-004: enforces single DSH owner in Desktop Standalone Core (503 before connect, forwarded after) and disables manifest import in Web mode (501)', async () => {
    const tmpRoot = await makeTempDir('arkme-manifest-single-owner-')
    const controlToken = 'test-control-token-manifest'
    const session = makeSession(60001)
    const sessionStore = createMemorySessionStore()
    await sessionStore.write(session)

    // 1. Start mock DSH Host holding the single authoritative RecordManifestImportOwner.
    const dshStateDir = join(tmpRoot, 'dsh-state')
    let enteredFirst!: () => void
    const enteredFirstPromise = new Promise<void>(resolve => { enteredFirst = resolve })
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
    let createCalls = 0
    const dshOwner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: dshStateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body) => {
        createCalls += 1
        if (createCalls === 1) {
          enteredFirst()
          await firstGate
        }
        return { record_uid: body.record_uid, status: 1 }
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 1,
      sleep: async () => {},
    })
    const fakeDshService = {
      providerCapabilities: () => ({
        contractVersion: 1 as const,
        provider: '@senguoyun/dsh-arkme' as const,
        sdk: '@senguoyun/dsh-arkme/sdk' as const,
        environment: 'test' as const,
        features: { recordManifestImport: dshOwner.capabilities() },
        limits: { maxTextLength: 20_000, maxSearchResults: 30, maxSyncPages: 20, maxImageBytes: 2_097_152 },
      }),
      providerState: async () => ({
        contractVersion: 1 as const,
        provider: '@senguoyun/dsh-arkme' as const,
        environment: 'test' as const,
        authStatus: 'authenticated' as const,
        userId: session.userId,
        revision: 1,
      }),
      recordManifestImportCapabilities: () => dshOwner.capabilities(),
      prepareRecordManifestImportText: dshOwner.prepareFromText.bind(dshOwner),
      runPreparedRecordManifestImport: dshOwner.runPrepared.bind(dshOwner),
      recordManifestImportStatus: dshOwner.status.bind(dshOwner),
      cancelRecordManifestImport: dshOwner.cancel.bind(dshOwner),
      discardRecordManifestImportPlan: dshOwner.discardPlan.bind(dshOwner),
    }
    let dshHandler!: ReturnType<typeof createArkmeHostApi>
    const dshServer = createServer((req, res) => { void dshHandler(req, res) })
    await new Promise<void>(resolve => dshServer.listen(0, '127.0.0.1', () => resolve()))
    const dshAddr = dshServer.address() as { port: number }
    dshHandler = createArkmeHostApi(fakeDshService as never, { allowNonLoopback: true, expectedPort: dshAddr.port })
    const dshOrigin = `http://127.0.0.1:${String(dshAddr.port)}`

    // 2. Start Desktop Standalone Core WITHOUT DSH target connected yet.
    const desktopCore = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpRoot,
      stateDirectory: join(tmpRoot, 'desktop-core-state'),
      controlToken,
      sessionStore,
      pendingSessionStore: createMemorySessionStore(),
    })

    // 3. Start Web Standalone Core (stateless multi-replica mode).
    const webCore = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpRoot,
      stateDirectory: join(tmpRoot, 'web-core-state'),
      webMode: true,
      cookieSecret: 'test-web-cookie-secret-manifest-0123456789',
    })

    try {
      const desktopOrigin = desktopCore.url.replace(/\/+$/, '')
      const desktopFetch: typeof fetch = (input, init) => {
        const url = typeof input === 'string' && input.startsWith('/') ? `${desktopOrigin}${input}` : input
        const headers = new Headers(init?.headers)
        headers.set('origin', desktopOrigin)
        return fetch(url, { ...init, headers })
      }
      const desktopSdk = createArkmeSdk({ route: '/arkme-self/api', fetchImpl: desktopFetch })

      // Before DSH connects: NEVER falls back to local Standalone Core; returns 503 dsh-engine-not-ready!
      for (const operation of [
        'records.import-manifest.capabilities',
        'records.import-manifest.prepare',
        'records.import-manifest.run',
        'records.import-manifest.status',
        'records.import-manifest.cancel',
        'records.import-manifest.discard',
      ]) {
        const res = await desktopFetch('/arkme-self/api', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ operation, params: {} }),
        })
        expect(res.status).toBe(503)
        const json = await res.json() as { ok: boolean; error: { code: string } }
        expect(json.ok).toBe(false)
        expect(json.error.code).toBe('dsh-engine-not-ready')
      }
      await expect(desktopSdk.recordManifestImportCapabilities()).rejects.toMatchObject({
        body: { code: 'dsh-engine-not-ready' },
      })

      // Connect DSH target dynamically: ALL manifest-import operations route consistently to DSH owner!
      const bindRes = await fetch(`${desktopOrigin}/_arkme-core/engine-target`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': controlToken,
        },
        body: JSON.stringify({ origin: dshOrigin }),
      })
      expect(bindRes.status).toBe(200)

      const caps = await desktopSdk.recordManifestImportCapabilities()
      expect(caps?.version).toBe(1)

      const plan = await desktopSdk.prepareRecordManifestImport({
        importBatchId: 'desktop-routed-batch',
        expectedAccountScope: `test:${String(session.userId)}`,
        items: [
          { item_key: 'd1', text: '桌面转发第 1 条', send_at: 1_700_000_000_000 },
          { item_key: 'd2', text: '桌面转发第 2 条', send_at: 1_700_000_001_000 },
        ],
      })
      expect(plan.ready).toBe(true)

      const runPromise = desktopSdk.runRecordManifestImport({
        planRef: plan.planRef,
        expectedAccountScope: plan.expectedAccountScope,
        confirmed: true,
      })
      await enteredFirstPromise
      const liveStatus = await desktopSdk.recordManifestImportStatus('desktop-routed-batch')
      expect(liveStatus.active).toBe(true)

      // Cancel via Standalone Core routes cleanly to the SAME DSH owner and stops item d2 from dispatching.
      const cancelPromise = desktopSdk.cancelRecordManifestImport('desktop-routed-batch')
      releaseFirst()
      const [cancelRes, runRes] = await Promise.all([cancelPromise, runPromise])
      expect(cancelRes.cancelledActiveRun).toBe(true)
      expect(runRes.status).toBe('cancelled')
      expect(runRes.counts.synced).toBe(1)
      expect(runRes.counts.cancelled).toBe(1)
      expect(createCalls).toBe(1)

      // Web stateless mode: capability is NOT exposed and direct calls return 501 record-manifest-import-unsupported!
      const webOrigin = webCore.url.replace(/\/+$/, '')
      const webFetch: typeof fetch = (input, init) => {
        const url = typeof input === 'string' && input.startsWith('/') ? `${webOrigin}${input}` : input
        const headers = new Headers(init?.headers)
        headers.set('origin', webOrigin)
        return fetch(url, { ...init, headers })
      }
      const webSdk = createArkmeSdk({ route: '/arkme-self/api', fetchImpl: webFetch })
      const webProviderCaps = await webSdk.capabilities()
      expect(webProviderCaps.features.recordManifestImport).toBeUndefined()
      expect(await webSdk.recordManifestImportCapabilities()).toBeNull()
      await expect(webSdk.prepareRecordManifestImport({
        importBatchId: 'web-disabled-batch',
        items: [{ item_key: 'w1', text: 'web 不支持', send_at: 1_700_000_000_000 }],
      })).rejects.toMatchObject({ body: { code: 'record-manifest-import-unsupported' } })

      const directWebPrepare = await webFetch('/arkme-self/api', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          operation: 'records.import-manifest.prepare',
          params: { importBatchId: 'web-direct', items: [{ item_key: 'w1', text: 'hi', send_at: 1_700_000_000_000 }] },
        }),
      })
      expect(directWebPrepare.status).toBe(501)
      const directWebJson = await directWebPrepare.json() as { ok: boolean; error: { code: string } }
      expect(directWebJson.error.code).toBe('record-manifest-import-unsupported')
    } finally {
      await desktopCore.close()
      await webCore.close()
      dshServer.close()
      dshOwner.dispose()
    }
  })

  it('R4-005: pure uncertain receipt recovery makes ZERO topic metadata calls (survives metadata 50001 outage), while not_accepted fallback re-verifies topic writability on demand', async () => {
    const stateDir = await makeTempDir('arkme-manifest-r4-005-')
    const session = makeSession(60005)
    let topicMetadataOutage = false
    let topicMetadataCalls = 0
    let topicExists = true
    let receipt: PersonalRecordWriteReceipt = { state: 'unavailable' }
    let createCalls = 0

    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => ({
        version: 1,
        userId: session.userId,
        kind: 'topic',
        ownerRef: 'topic-r4-005',
        displayName: '回执解耦主题',
      }),
      verifyWritableTopics: async (uids) => {
        topicMetadataCalls += 1
        if (topicMetadataOutage) {
          throw new ArkmeUpstreamResponseError('arkme-code-50001', 'topic metadata outage', true, 502, null)
        }
        const map = new Map<string, { displayName: string }>()
        if (topicExists) {
          for (const uid of uids) map.set(uid, { displayName: '回执解耦主题' })
        }
        return map
      },
      createPersonalRecord: async (_path, body) => {
        createCalls += 1
        if (createCalls === 1) {
          throw new ArkmePluginError('arkme-timeout', 'timeout', true, 504, { writeOutcomeUnknown: true })
        }
        return { record_uid: body.record_uid, status: 1 }
      },
      readWriteReceipt: async () => receipt,
      maxItemRetries: 0,
      sleep: async () => {},
    })

    try {
      const items = [{ item_key: 'u1', text: '仅需回执核对的记录', send_at: 1_700_000_000_000 }]
      const p1 = await owner.prepareFromText({
        importBatchId: 'r4-005-completed',
        defaultTargetSourceRef: 'topic-ref-r4',
        items,
      })
      const r1 = await owner.runPrepared({ planRef: p1.planRef, expectedUserId: session.userId })
      expect(r1.counts.uncertain).toBe(1)
      expect(createCalls).toBe(1)

      // Topic metadata endpoint is now completely down (50001), while receipt reports completed!
      topicMetadataOutage = true
      topicMetadataCalls = 0
      receipt = { state: 'accepted', acceptedAt: 1_700_000_000_000, recordStatus: 1, currentVersion: 2, completionStatus: 'completed' }

      const p2 = await owner.prepareFromText({
        importBatchId: 'r4-005-completed',
        defaultTargetSourceRef: 'topic-ref-r4',
        items,
      })
      expect(p2.ready).toBe(true)
      expect(p2.uncertainCount).toBe(1)
      expect(topicMetadataCalls).toBe(0)

      const r2 = await owner.runPrepared({ planRef: p2.planRef, expectedUserId: session.userId })
      expect(r2.status).toBe('completed')
      expect(r2.counts.synced).toBe(1)
      expect(createCalls).toBe(1)
      expect(topicMetadataCalls).toBe(0)

      // Second scenario: an uncertain item whose authoritative receipt proves not_accepted MUST
      // re-verify topic writability on demand before re-sending create (blocks if deleted, succeeds if writable).
      topicMetadataOutage = false
      topicExists = true
      receipt = { state: 'unavailable' }
      createCalls = 0
      const p3 = await owner.prepareFromText({
        importBatchId: 'r4-005-not-accepted',
        defaultTargetSourceRef: 'topic-ref-r4',
        items,
      })
      const r3 = await owner.runPrepared({ planRef: p3.planRef, expectedUserId: session.userId })
      expect(r3.counts.uncertain).toBe(1)

      topicExists = false
      topicMetadataCalls = 0
      receipt = { state: 'not_accepted' }
      const p4 = await owner.prepareFromText({
        importBatchId: 'r4-005-not-accepted',
        defaultTargetSourceRef: 'topic-ref-r4',
        items,
      })
      expect(p4.ready).toBe(true)
      expect(topicMetadataCalls).toBe(0)
      const r4 = await owner.runPrepared({ planRef: p4.planRef, expectedUserId: session.userId })
      expect(topicMetadataCalls).toBe(1)
      expect(r4.counts.failed).toBe(1)
      expect(r4.errorCodeCounts['record-manifest-topic-unavailable']).toBe(1)
      expect(createCalls).toBe(1)
    } finally {
      owner.dispose()
    }
  })

  it('R3-003: reconciles accepted records even after topic is permanently deleted, and never replays create when receipt is unavailable', async () => {
    const stateDir = await makeTempDir('arkme-manifest-r3-003-')
    const session = makeSession(60003)
    let topicExists = true
    let receipt: PersonalRecordWriteReceipt = { state: 'unavailable' }
    let createCalls = 0
    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => ({
        version: 1,
        userId: session.userId,
        kind: 'topic',
        ownerRef: 'topic-perm-deleted',
        displayName: '将被删除的主题',
      }),
      verifyWritableTopics: async (uids) => {
        const map = new Map<string, { displayName: string }>()
        if (topicExists) {
          for (const uid of uids) map.set(uid, { displayName: '将被删除的主题' })
        }
        return map
      },
      createPersonalRecord: async () => {
        createCalls += 1
        throw new ArkmePluginError('arkme-timeout', 'timeout', true, 504, { writeOutcomeUnknown: true })
      },
      readWriteReceipt: async () => receipt,
      maxItemRetries: 3,
      sleep: async () => {},
    })

    try {
      const items = [{ item_key: 'k1', text: '被移出并删主题的记录', send_at: 1_700_000_000_000 }]
      const p1 = await owner.prepareFromText({
        importBatchId: 'r3-003-batch',
        defaultTargetSourceRef: 'topic-ref-perm',
        items,
      })
      const r1 = await owner.runPrepared({ planRef: p1.planRef, expectedUserId: session.userId })
      // Because receipt is unavailable after an unknown write outcome, MUST NOT blindly replay createPersonalRecord!
      expect(createCalls).toBe(1)
      expect(r1.counts.uncertain).toBe(1)

      // Topic is now PERMANENTLY DELETED, while receipt later becomes available and shows completed!
      topicExists = false
      receipt = { state: 'accepted', acceptedAt: 1_700_000_000_000, recordStatus: 1, currentVersion: 2, completionStatus: 'completed' }

      // Prepare MUST remain ready: true for uncertain recovery items even though topic no longer exists!
      const p2 = await owner.prepareFromText({
        importBatchId: 'r3-003-batch',
        defaultTargetSourceRef: 'topic-ref-perm',
        items,
      })
      expect(p2.ready).toBe(true)
      expect(p2.invalidCount).toBe(0)
      expect(p2.uncertainCount).toBe(1)

      // Re-running settles the record to synced via authoritative receipt with ZERO create replays!
      const r2 = await owner.runPrepared({ planRef: p2.planRef, expectedUserId: session.userId })
      expect(r2.status).toBe('completed')
      expect(r2.counts.synced).toBe(1)
      expect(createCalls).toBe(1)

      // Adding a brand-new item to the permanently deleted topic MUST STILL be rejected as invalid!
      const p3 = await owner.prepareFromText({
        importBatchId: 'r3-003-batch',
        defaultTargetSourceRef: 'topic-ref-perm',
        items: [
          ...items,
          { item_key: 'k2-new', text: '新增项禁止写入已删主题', send_at: 1_700_000_001_000 },
        ],
      })
      expect(p3.ready).toBe(false)
      expect(p3.invalidCount).toBe(1)
      expect(p3.alreadySyncedCount).toBe(1)
    } finally {
      owner.dispose()
    }
  })

  it('R3-004: preserves manifestSha256, totalItems, and currentItemKeys across compact identity archival/pruning', async () => {
    const stateDir = await makeTempDir('arkme-manifest-r3-004-')
    const session = makeSession(60004)
    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      createPersonalRecord: async (_path, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      maxRetainedBatches: 1,
      sleep: async () => {},
    })

    try {
      // 1. Sync 2 items in target-batch.
      const p1 = await owner.prepareFromText({
        importBatchId: 'target-batch',
        items: [
          { item_key: 'k1', text: '第一条', send_at: 1_700_000_000_000 },
          { item_key: 'k2', text: '第二条', send_at: 1_700_000_001_000 },
        ],
      })
      await owner.runPrepared({ planRef: p1.planRef, expectedUserId: session.userId })

      // 2. Re-settle target-batch with a 1-item subset manifest (noopCompleted updates currentItemKeys & totalItems = 1).
      const pSubset = await owner.prepareFromText({
        importBatchId: 'target-batch',
        items: [{ item_key: 'k1', text: '第一条', send_at: 1_700_000_000_000 }],
      })
      await owner.runPrepared({ planRef: pSubset.planRef, expectedUserId: session.userId })
      const statusBeforePrune = await owner.status('target-batch')
      expect(statusBeforePrune.totalItems).toBe(1)
      expect(statusBeforePrune.counts?.synced).toBe(1)

      // 3. Complete 2 newer batches to trigger pruning of target-batch into compact identity ledger.
      for (const id of ['newer-1', 'newer-2']) {
        const p = await owner.prepareFromText({
          importBatchId: id,
          items: [{ item_key: 'x', text: id, send_at: 1_700_000_002_000 }],
        })
        await owner.runPrepared({ planRef: p.planRef, expectedUserId: session.userId })
      }

      // 4. Status read back from compact identity ledger must match pre-prune SHA, totalItems=1, counts.synced=1,
      // while historical k2 is STILL protected against content tampering!
      const statusAfterPrune = await owner.status('target-batch')
      expect(statusAfterPrune.manifestSha256).toBe(statusBeforePrune.manifestSha256)
      expect(statusAfterPrune.totalItems).toBe(1)
      expect(statusAfterPrune.counts?.synced).toBe(1)

      const tamperK2 = await owner.prepareFromText({
        importBatchId: 'target-batch',
        items: [{ item_key: 'k2', text: '被篡改的第二条', send_at: 1_700_000_001_000 }],
      })
      expect(tamperK2.ready).toBe(false)
      expect(tamperK2.conflictCount).toBe(1)
    } finally {
      owner.dispose()
    }
  })

  it('PR-A2: imports workspace media attachments with SHA-256 single-flight dedupe, upload concurrency <= 3, quota preflight, TOCTOU guard, checkpoint reuse, and template_kind=2', async () => {
    const workspace = await makeTempDir('arkme-manifest-media-ws-')
    const stateDir = await makeTempDir('arkme-manifest-media-state-')
    const session = makeSession(70001)
    // Valid PNG (1x1 transparent) & PDF magic bytes
    const png1 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
    ])
    const png2 = Buffer.concat([png1, Buffer.from('img-2')])
    const png3 = Buffer.concat([png1, Buffer.from('img-3')])
    const png4 = Buffer.concat([png1, Buffer.from('img-4')])
    const pdf1 = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8')
    await mkdir(join(workspace, 'media'), { recursive: true })
    await writeFile(join(workspace, 'media', 'shared-a.png'), png1)
    await writeFile(join(workspace, 'media', 'shared-copy.png'), png1)
    await writeFile(join(workspace, 'media', 'img2.png'), png2)
    await writeFile(join(workspace, 'media', 'img3.png'), png3)
    await writeFile(join(workspace, 'media', 'img4.png'), png4)
    await writeFile(join(workspace, 'media', 'doc.pdf'), pdf1)
    await writeFile(join(workspace, 'media', 'fake.png'), 'not really a png', 'utf8')
    await writeFile(join(workspace, 'media', 'xss.svg'), '<svg><script>alert(1)</script></svg>', 'utf8')
    await writeFile(join(workspace, 'media', 'empty.txt'), '', 'utf8')
    await writeFile(join(workspace, '.env'), 'SECRET=1', 'utf8')

    let activeUploads = 0
    let maxConcurrentUploads = 0
    const uploadedShas: string[] = []
    let failSecondRecordOnce = true
    const createdPayloads: Array<Record<string, unknown>> = []
    let storageLimit = { usedBytes: 0, totalBytes: 100 * 1024 * 1024 }

    const makeMediaOwner = () => new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      richMediaSendEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      checkStorageUsage: async () => storageLimit,
      uploadLocalFile: async (_filePath, metadata) => {
        activeUploads += 1
        maxConcurrentUploads = Math.max(maxConcurrentUploads, activeUploads)
        await new Promise(resolve => setTimeout(resolve, 15))
        activeUploads -= 1
        uploadedShas.push(metadata.sha256)
        return {
          fileAssetUid: `asset_${metadata.sha256.slice(0, 12)}`,
          fileName: metadata.fileName,
          mimeType: metadata.mimeType,
          size: metadata.size,
          fileKind: metadata.fileKind,
        }
      },
      createPersonalRecord: async (_path, body) => {
        if (body.record_uid === deriveManifestRecordUid(session.userId, 'media-batch-1', 'm2') && failSecondRecordOnce) {
          failSecondRecordOnce = false
          throw new ArkmePluginError('record-write-rejected', 'transient non-retryable rejection', false, 400)
        }
        createdPayloads.push(body)
        return { record_uid: body.record_uid, status: 1 }
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 4,
      uploadConcurrency: 3,
      maxItemRetries: 0,
      sleep: async () => {},
    })

    const owner1 = makeMediaOwner()
    expect(owner1.capabilities().supportsAttachments).toBe(false)
    expect(owner1.capabilities().supportsWorkspaceAttachments).toBe(true)

    const manifestPath = 'media-batch.jsonl'
    const lines = [
      // m1 & m2 share identical PNG bytes under two different filenames -> must upload ONLY ONCE!
      JSON.stringify({ item_key: 'm1', text: '带图和文档', send_at: 1_700_000_000_000, attachments: ['media/shared-a.png', 'media/doc.pdf'] }),
      JSON.stringify({ item_key: 'm2', text: '', send_at: 1_700_000_001_000, attachments: ['media/shared-copy.png', 'media/img2.png'] }),
      JSON.stringify({ item_key: 'm3', text: '**md + 图**', text_format: 'markdown', send_at: 1_700_000_002_000, attachments: ['media/img3.png'] }),
      JSON.stringify({ item_key: 'm4', text: '第 4 张图', send_at: 1_700_000_003_000, attachments: ['media/img4.png'] }),
    ]
    await writeFile(join(workspace, manifestPath), `${lines.join('\n')}\n`, 'utf8')

    const ctx = new Context()
    const registered = new Map<string, ToolDefinition>()
    ;(ctx as unknown as Record<string, unknown>).tools = {
      register: (def: ToolDefinition) => { registered.set(def.name, def); return () => {} },
    }
    ;(ctx as unknown as Record<string, unknown>).systemPrompt = { section: () => () => {} }
    const ports = {
      recordManifestImportCapabilities: () => owner1.capabilities(),
      prepareRecordManifestImportFromStream: owner1.prepareFromStream.bind(owner1),
      runPreparedRecordManifestImport: owner1.runPrepared.bind(owner1),
      recordManifestImportStatus: owner1.status.bind(owner1),
      cancelRecordManifestImport: owner1.cancel.bind(owner1),
      discardRecordManifestImportPlan: owner1.discardPlan.bind(owner1),
    } as unknown as ArkmeToolPorts
    registerArkmeTools(ctx, ports, 'business')
    const tool = registered.get('arkme_records_import_manifest')!
    const fakeAgent = makeFakeAgent(workspace, 'agent-media-1')

    try {
      // 1. Storage quota exceeded blocks prepare with ready=false!
      storageLimit = { usedBytes: 100, totalBytes: 110 }
      const quotaBlocked = await tool.execute(
        { action: 'prepare', import_batch_id: 'media-batch-1', manifest_path: manifestPath },
        { agent: fakeAgent.agent, callId: 'm-quota', signal: new AbortController().signal } as never,
      )
      expect(String(quotaBlocked)).toContain('record-manifest-storage-quota-exceeded')
      expect(String(quotaBlocked)).toContain('"ready": false')

      const pushConfirmedTurn = (
        targetAgent: ReturnType<typeof makeFakeAgent>,
        callId: string,
        prepParsed: { question: string },
      ) => {
        targetAgent.push({
          type: 'tool/result',
          surfaceOp: 'append',
          data: {
            message: {
              role: 'tool',
              toolCallId: callId,
              source: { callId },
              content: [{ type: 'text', text: JSON.stringify(prepParsed) }],
              isError: false,
            },
          },
        })
        targetAgent.push({
          type: 'assistant/message',
          surfaceOp: 'append',
          data: { message: { role: 'assistant', content: [{ type: 'text', text: prepParsed.question }] } },
        })
        targetAgent.push({
          type: 'user/message',
          data: { id: `u-${callId}`, source: { kind: 'user' }, content: [{ type: 'text', text: '确认导入' }] },
        })
      }

      // 2. Restore ample quota -> prepare returns confirmation question with attachment count & dedup bytes!
      storageLimit = { usedBytes: 0, totalBytes: 100 * 1024 * 1024 }
      const prepRaw1 = await tool.execute(
        { action: 'prepare', import_batch_id: 'media-batch-1', manifest_path: manifestPath },
        { agent: fakeAgent.agent, callId: 'm-prep', rootCallId: 'm-prep', signal: new AbortController().signal } as never,
      )
      const prep1 = JSON.parse(String(prepRaw1)) as { status: string; question: string }
      expect(prep1.status).toBe('confirmation_required')
      expect(prep1.question).toContain('媒体附件：共引用 6 次，去重文件 5 个')

      // Approve and run: m2 fails create once AFTER uploading its assets; m1/m3/m4 succeed!
      pushConfirmedTurn(fakeAgent, 'm-prep', prep1)
      const run1 = String(await tool.execute(
        { action: 'import', import_batch_id: 'media-batch-1', manifest_path: manifestPath },
        { agent: fakeAgent.agent, callId: 'm-run1', rootCallId: 'm-run1', signal: new AbortController().signal } as never,
      ))
      expect(run1).toContain('"synced": 3')
      expect(run1).toContain('"failed": 1')
      // Shared PNG uploaded ONLY ONCE across m1 & m2 (5 unique files total, not 6)!
      expect(uploadedShas).toHaveLength(5)
      expect(new Set(uploadedShas).size).toBe(5)
      expect(maxConcurrentUploads).toBeLessThanOrEqual(3)

      // Verify template_kind=2 and media_refs ordering on m1!
      const m1Body = createdPayloads.find(b => b.record_uid === deriveManifestRecordUid(session.userId, 'media-batch-1', 'm1'))!
      expect(m1Body.template_kind).toBe(2)
      const m1Payload = m1Body.content_payload as { payload_kind: number; media_refs: Array<{ file_asset_uid: string; file_name: string; sort_order: number }> }
      expect(m1Payload.payload_kind).toBe(2)
      expect(m1Payload.media_refs.map(r => [r.file_name, r.sort_order])).toEqual([
        ['shared-a.png', 0],
        ['doc.pdf', 1],
      ])
    } finally {
      owner1.dispose()
    }

    // 3. Restart a brand-new owner to resume m2: assets MUST be reused from checkpoint with ZERO re-uploads!
    const owner2 = makeMediaOwner()
    const ctx2 = new Context()
    const registered2 = new Map<string, ToolDefinition>()
    ;(ctx2 as unknown as Record<string, unknown>).tools = {
      register: (def: ToolDefinition) => { registered2.set(def.name, def); return () => {} },
    }
    ;(ctx2 as unknown as Record<string, unknown>).systemPrompt = { section: () => () => {} }
    registerArkmeTools(ctx2, {
      recordManifestImportCapabilities: () => owner2.capabilities(),
      prepareRecordManifestImportFromStream: owner2.prepareFromStream.bind(owner2),
      runPreparedRecordManifestImport: owner2.runPrepared.bind(owner2),
      recordManifestImportStatus: owner2.status.bind(owner2),
      cancelRecordManifestImport: owner2.cancel.bind(owner2),
      discardRecordManifestImportPlan: owner2.discardPlan.bind(owner2),
    } as unknown as ArkmeToolPorts, 'business')
    const tool2 = registered2.get('arkme_records_import_manifest')!
    const fakeAgent2 = makeFakeAgent(workspace, 'agent-media-2')

    const pushConfirmedTurn2 = (
      targetAgent: ReturnType<typeof makeFakeAgent>,
      callId: string,
      prepParsed: { question: string },
    ) => {
      targetAgent.push({
        type: 'tool/result',
        surfaceOp: 'append',
        data: {
          message: {
            role: 'tool',
            toolCallId: callId,
            source: { callId },
            content: [{ type: 'text', text: JSON.stringify(prepParsed) }],
            isError: false,
          },
        },
      })
      targetAgent.push({
        type: 'assistant/message',
        surfaceOp: 'append',
        data: { message: { role: 'assistant', content: [{ type: 'text', text: prepParsed.question }] } },
      })
      targetAgent.push({
        type: 'user/message',
        data: { id: `u-${callId}`, source: { kind: 'user' }, content: [{ type: 'text', text: '确认导入' }] },
      })
    }

    try {
      const prepRaw2 = await tool2.execute(
        { action: 'prepare', import_batch_id: 'media-batch-1', manifest_path: manifestPath },
        { agent: fakeAgent2.agent, callId: 'm-prep2', rootCallId: 'm-prep2', signal: new AbortController().signal } as never,
      )
      const prep2 = JSON.parse(String(prepRaw2)) as { status: string; question: string }
      expect(prep2.status).toBe('confirmation_required')
      expect(prep2.question).toContain('本次待上传 0 B')
      pushConfirmedTurn2(fakeAgent2, 'm-prep2', prep2)
      const run2 = String(await tool2.execute(
        { action: 'import', import_batch_id: 'media-batch-1', manifest_path: manifestPath },
        { agent: fakeAgent2.agent, callId: 'm-run2', rootCallId: 'm-run2', signal: new AbortController().signal } as never,
      ))
      expect(run2).toContain('"synced": 1')
      expect(run2).toContain('"already_synced": 3')
      // ZERO new uploads on resume!
      expect(uploadedShas).toHaveLength(5)
      const m2Body = createdPayloads.find(b => b.record_uid === deriveManifestRecordUid(session.userId, 'media-batch-1', 'm2'))!
      expect(m2Body.template_kind).toBe(2)
      const m2Payload = m2Body.content_payload as { text_state: number; media_refs: Array<{ file_asset_uid: string; file_name: string }> }
      expect(m2Payload.text_state).toBe(3)
      // Preserves m2's own filename while reusing shared PNG's fileAssetUid!
      expect(m2Payload.media_refs[0]!.file_name).toBe('shared-copy.png')

      // 4. Modifying a synced attachment triggers contentHash conflict!
      await writeFile(join(workspace, 'media', 'img4.png'), Buffer.concat([png4, Buffer.from('mutated')]))
      const conflictPrep = String(await tool2.execute(
        { action: 'prepare', import_batch_id: 'media-batch-1', manifest_path: manifestPath },
        { agent: fakeAgent2.agent, callId: 'm-conflict', rootCallId: 'm-conflict', signal: new AbortController().signal } as never,
      ))
      expect(conflictPrep).toContain('"conflict_count": 1')
      expect(conflictPrep).toContain('record-manifest-item-conflict')

      // 5. TOCTOU guard: modifying an attachment AFTER prepare and BEFORE import blocks upload!
      const toctouManifest = 'toctou-media.jsonl'
      await writeFile(join(workspace, toctouManifest), `${JSON.stringify({
        item_key: 't1',
        text: 'TOCTOU 测试',
        send_at: 1_700_000_004_000,
        attachments: ['media/img4.png'],
      })}\n`, 'utf8')
      const toctouAgent = makeFakeAgent(workspace, 'agent-media-toctou')
      const toctouPrepRaw = await tool2.execute(
        { action: 'prepare', import_batch_id: 'media-toctou-batch', manifest_path: toctouManifest },
        { agent: toctouAgent.agent, callId: 't-prep', rootCallId: 't-prep', signal: new AbortController().signal } as never,
      )
      const toctouPrep = JSON.parse(String(toctouPrepRaw)) as { status: string; question: string }
      expect(toctouPrep.status).toBe('confirmation_required')
      expect(toctouPrep.question).toContain('media-toctou-batch')
      // Tamper with attachment AFTER prepare!
      await writeFile(join(workspace, 'media', 'img4.png'), Buffer.concat([png4, Buffer.from('tampered-after-prepare')]))
      pushConfirmedTurn2(toctouAgent, 't-prep', toctouPrep)
      const uploadsBeforeToctou = uploadedShas.length
      const toctouRun = String(await tool2.execute(
        { action: 'import', import_batch_id: 'media-toctou-batch', manifest_path: toctouManifest },
        { agent: toctouAgent.agent, callId: 't-run', rootCallId: 't-run', signal: new AbortController().signal } as never,
      ))
      expect(toctouRun).toContain('record-manifest-attachment-changed')
      expect(toctouRun).toContain('"failed": 1')
      expect(uploadedShas.length).toBe(uploadsBeforeToctou)

      // 6. Security checks: fake PNG MIME mismatch, unsafe SVG, sensitive .env, traversal .., empty file!
      const unsafeManifest = 'unsafe-media.jsonl'
      await writeFile(join(workspace, unsafeManifest), [
        JSON.stringify({ item_key: 'u1', text: 'a', send_at: 1_700_000_005_000, attachments: ['media/fake.png'] }),
        JSON.stringify({ item_key: 'u2', text: 'b', send_at: 1_700_000_005_000, attachments: ['media/xss.svg'] }),
        JSON.stringify({ item_key: 'u3', text: 'c', send_at: 1_700_000_005_000, attachments: ['.env'] }),
        JSON.stringify({ item_key: 'u4', text: 'd', send_at: 1_700_000_005_000, attachments: ['../outside.png'] }),
        JSON.stringify({ item_key: 'u5', text: 'e', send_at: 1_700_000_005_000, attachments: ['media/empty.txt'] }),
      ].join('\n') + '\n', 'utf8')
      const unsafePrep = String(await tool2.execute(
        { action: 'prepare', import_batch_id: 'media-unsafe-batch', manifest_path: unsafeManifest },
        { agent: fakeAgent2.agent, callId: 'u-prep', signal: new AbortController().signal } as never,
      ))
      expect(unsafePrep).toContain('"ready": false')
      expect(unsafePrep).toContain('"invalid_count": 5')
      expect(unsafePrep).toContain('file-stage-mime-mismatch')
      expect(unsafePrep).toContain('file-stage-unsafe-svg')
      expect(unsafePrep).toContain('file-stage-path-forbidden')
      expect(unsafePrep).toContain('file-stage-path-invalid')
      expect(unsafePrep).toContain('file-stage-file-empty')
    } finally {
      owner2.dispose()
    }
  })

  it('R5-003/R5-004: SDK treats legacy Host 404 operation-unknown as unsupported (null), and topic metadata outage enters bounded failure cooldown', async () => {
    // R5-003: Real legacy Host returns 404 operation-unknown for records.import-manifest.capabilities.
    const legacySdk = createArkmeSdk({
      route: '/arkme-self/api',
      fetchImpl: async (_url, init) => {
        const parsed = JSON.parse(String(init?.body)) as { operation: string }
        if (parsed.operation === 'provider.capabilities') {
          return new Response(JSON.stringify({
            ok: true,
            value: {
              contractVersion: 1,
              provider: '@senguoyun/dsh-arkme',
              sdk: '@senguoyun/dsh-arkme/sdk',
              environment: 'test',
              features: { createText: true },
              limits: { maxTextLength: 20_000, maxSearchResults: 30, maxSyncPages: 20, maxImageBytes: 2_097_152 },
            },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response(JSON.stringify({
          ok: false,
          error: { code: 'operation-unknown', message: '不支持的Arkme 插件操作', retryable: false },
        }), { status: 404, headers: { 'Content-Type': 'application/json' } })
      },
    })
    expect(await legacySdk.recordManifestImportCapabilities()).toBeNull()

    // R5-004: Sustained topic metadata outage across 10 items is throttled to 1 call within cooldown window!
    const stateDir = await makeTempDir('arkme-manifest-r5-004-')
    const session = makeSession(70004)
    let failTopicMeta = false
    let metaCalls = 0
    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => ({
        version: 1,
        userId: session.userId,
        kind: 'topic',
        ownerRef: 'topic-cooldown',
        displayName: '易抖动主题',
      }),
      verifyWritableTopics: async (uids) => {
        metaCalls += 1
        if (failTopicMeta) {
          throw new ArkmeUpstreamResponseError('arkme-code-50001', 'busy', true, 502, null)
        }
        const map = new Map<string, { displayName: string }>()
        for (const uid of uids) map.set(uid, { displayName: '易抖动主题' })
        return map
      },
      createPersonalRecord: async (_path, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 1,
      topicFailureCooldownMs: 60_000,
      sleep: async () => {},
    })
    try {
      const items = Array.from({ length: 10 }, (_, idx) => ({
        item_key: `cd-${String(idx)}`,
        text: `记录 ${String(idx)}`,
        send_at: 1_700_000_000_000 + idx * 1000,
      }))
      const plan = await owner.prepareFromText({
        importBatchId: 'r5-004-cooldown',
        defaultTargetSourceRef: 'topic-ref-cd',
        items,
      })
      expect(plan.ready).toBe(true)

      failTopicMeta = true
      metaCalls = 0
      const res = await owner.runPrepared({ planRef: plan.planRef, expectedUserId: session.userId })
      expect(res.counts.failed).toBe(10)
      expect(res.errorCodeCounts['record-manifest-topic-unavailable']).toBe(10)
      // Cooldown prevents N=10 storm: strictly 1 metadata lookup for the entire failure window!
      expect(metaCalls).toBe(1)
    } finally {
      owner.dispose()
    }
  })

  it('PR-A2 R1-001/R1-009: completionRecovery persists upload_session_uid in WAL before complete-upload and survives lost response + asset WAL write failure', async () => {
    const stateDir = await makeTempDir('arkme-manifest-r1-001-')
    const session = makeSession(71001)
    const fakeSha = 'a'.repeat(64)
    let prepareCalls = 0
    let completeCalls = 0
    let failCompleteOnce = true
    let failAssetWalOnce = false
    let walWrites = 0
    const recordedSessionUids: string[] = []
    let storageUsed = 0
    const storageTotal = 1000

    const fakeSource: import('../src/record-manifest-import-contract.js').RecordManifestAttachmentSource = {
      async inspect(relativePath) {
        return {
          relativePath,
          fileName: 'receipt.png',
          mimeType: 'image/png',
          size: 800,
          sha256: fakeSha,
          fileKind: 1,
        }
      },
      async withVerifiedUploadFile(_att, run) {
        return await run('/virtual/receipt.png')
      },
    }

    const makeOwner = () => new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      checkStorageUsage: async () => ({ usedBytes: storageUsed, totalBytes: storageTotal }),
      beforeWalAppend: () => {
        walWrites += 1
        if (failAssetWalOnce) {
          failAssetWalOnce = false
          throw new Error('ENOSPC simulated on asset WAL append')
        }
      },
      uploadLocalFile: async (_filePath, metadata, options) => {
        const recovered = options.completionRecovery?.read()
        let sessionUid: string
        if (recovered !== undefined) {
          sessionUid = recovered.upload_session_uid
        } else {
          prepareCalls += 1
          sessionUid = `upload-session-${String(prepareCalls)}`
          // Simulate jotmo-record quota ledger reserving 800 bytes on prepare-upload!
          storageUsed += metadata.size
          await options.completionRecovery?.save({
            upload_session_uid: sessionUid,
            uploaded_size: metadata.size,
            storage_etag: '"etag-1"',
            multipart_parts: [],
          })
        }
        completeCalls += 1
        recordedSessionUids.push(sessionUid)
        if (failCompleteOnce) {
          failCompleteOnce = false
          throw new ArkmePluginError('upload-complete-timeout', 'complete-upload response lost', true, 504)
        }
        return {
          fileAssetUid: `asset-for-${sessionUid}`,
          fileName: metadata.fileName,
          mimeType: metadata.mimeType,
          size: metadata.size,
          fileKind: metadata.fileKind,
        }
      },
      createPersonalRecord: async (_path, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 1,
      maxItemRetries: 0,
      sleep: async () => {},
    })

    const manifestLine = `${JSON.stringify({ item_key: 'r1', text: '恢复测试', send_at: 1_700_000_000_000, attachments: ['receipt.png'] })}\n`
    const toStream = () => (async function* () { yield Buffer.from(manifestLine, 'utf8') })()

    // Run 1: prepare-upload reserves 800/1000 bytes, saves completion to WAL, then complete-upload times out!
    const owner1 = makeOwner()
    try {
      const p1 = await owner1.prepareFromStream({
        importBatchId: 'r1-001-batch',
        stream: toStream(),
        manifestLabel: 'm.jsonl',
        attachmentSource: fakeSource,
      })
      expect(p1.ready).toBe(true)
      expect(p1.pendingUploadBytes).toBe(800)
      const r1 = await owner1.runPrepared({ planRef: p1.planRef, expectedUserId: session.userId, attachmentSource: fakeSource })
      expect(r1.counts.failed).toBe(1)
      expect(prepareCalls).toBe(1)
      expect(completeCalls).toBe(1)
      expect(storageUsed).toBe(800)
    } finally {
      owner1.dispose()
    }

    // Run 2 (new owner): quota ledger still has 800/1000 used; pending completion MUST NOT double-count quota!
    // Also inject failure on asset WAL write right after complete-upload succeeds!
    const owner2 = makeOwner()
    try {
      const p2 = await owner2.prepareFromStream({
        importBatchId: 'r1-001-batch',
        stream: toStream(),
        manifestLabel: 'm.jsonl',
        attachmentSource: fakeSource,
      })
      expect(p2.ready).toBe(true)
      expect(p2.pendingUploadBytes).toBe(0)
      // Fail the FIRST WAL append during run2, which is appendAssetWal (since pendingCompletion is already in checkpoint!)
      failAssetWalOnce = true
      await expect(
        owner2.runPrepared({ planRef: p2.planRef, expectedUserId: session.userId, attachmentSource: fakeSource }),
      ).rejects.toThrow(/断点|checkpoint/u)
      expect(prepareCalls).toBe(1)
      expect(completeCalls).toBe(2)
      expect(recordedSessionUids).toEqual(['upload-session-1', 'upload-session-1'])
    } finally {
      owner2.dispose()
    }

    // Run 3 (new owner): pending completion STILL preserved on disk -> replays complete-upload with SAME sessionUid, finishes cleanly!
    const owner3 = makeOwner()
    try {
      const p3 = await owner3.prepareFromStream({
        importBatchId: 'r1-001-batch',
        stream: toStream(),
        manifestLabel: 'm.jsonl',
        attachmentSource: fakeSource,
      })
      expect(p3.ready).toBe(true)
      expect(p3.pendingUploadBytes).toBe(0)
      const r3 = await owner3.runPrepared({ planRef: p3.planRef, expectedUserId: session.userId, attachmentSource: fakeSource })
      expect(r3.status).toBe('completed')
      expect(r3.counts.synced).toBe(1)
      expect(prepareCalls).toBe(1)
      expect(completeCalls).toBe(3)
      expect(recordedSessionUids).toEqual(['upload-session-1', 'upload-session-1', 'upload-session-1'])
      expect(walWrites).toBeGreaterThan(0)
    } finally {
      owner3.dispose()
    }
  })

  it('PR-A2 R1-002/R1-004/R1-006/R1-013: shared upload failure cooldown, local per-path failure isolation, compact identity archive asset reuse, and unified (sha256,fileKind) identity + filename conflict', async () => {
    const stateDir = await makeTempDir('arkme-manifest-r1-002-')
    const session = makeSession(71002)
    const shaShared = 'b'.repeat(64)
    const shaAlt = 'c'.repeat(64)
    let uploadCalls = 0
    let failRemote = true
    let tamperPathA = false
    const localReads = new Map<string, number>()

    const fakeSource: import('../src/record-manifest-import-contract.js').RecordManifestAttachmentSource = {
      async inspect(relativePath) {
        if (relativePath === 'same.bin') {
          return { relativePath, fileName: 'same.bin', mimeType: 'application/octet-stream', size: 120, sha256: shaShared, fileKind: 4 }
        }
        const sha = relativePath.startsWith('alt') ? shaAlt : shaShared
        const fileName = relativePath.split('/').pop() ?? relativePath
        return { relativePath, fileName, mimeType: 'image/png', size: 120, sha256: sha, fileKind: 1 }
      },
      async withVerifiedUploadFile(att, run) {
        localReads.set(att.relativePath, (localReads.get(att.relativePath) ?? 0) + 1)
        if (att.relativePath === 'a.png' && tamperPathA) {
          throw recordManifestError('record-manifest-attachment-changed', 'a.png modified', false, 409)
        }
        return await run(`/virtual/${att.relativePath}`)
      },
    }

    const uploadedCallsLog: Array<{ sha256: string; fileKind: number }> = []
    const makeOwner = () => new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      uploadLocalFile: async (_p, metadata) => {
        uploadCalls += 1
        uploadedCallsLog.push({ sha256: metadata.sha256, fileKind: metadata.fileKind })
        if (failRemote) {
          throw new ArkmePluginError('upload-upstream-503', 'temporary upload outage', true, 503)
        }
        return {
          fileAssetUid: `asset-${metadata.sha256.slice(0, 6)}-k${String(metadata.fileKind)}-${String(uploadCalls)}`,
          fileName: metadata.fileName,
          mimeType: metadata.mimeType,
          size: metadata.size,
          fileKind: metadata.fileKind,
        }
      },
      createPersonalRecord: async (_path, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 1,
      uploadFailureCooldownMs: 60_000,
      maxUploadFailuresPerAsset: 2,
      maxRetainedBatches: 1,
      maxItemRetries: 0,
      sleep: async () => {},
    })

    const owner = makeOwner()
    try {
      // 1. R1-002: 30 items referencing same failing attachment -> cooldown caps uploads to 1!
      const manyLines = Array.from({ length: 30 }, (_, i) =>
        JSON.stringify({ item_key: `f-${String(i)}`, text: `n${String(i)}`, send_at: 1_700_000_000_000 + i * 1000, attachments: ['b.png'] }),
      ).join('\n') + '\n'
      const pFail = await owner.prepareFromStream({
        importBatchId: 'r1-002-cooldown',
        stream: (async function* () { yield Buffer.from(manyLines, 'utf8') })(),
        manifestLabel: 'cooldown.jsonl',
        attachmentSource: fakeSource,
      })
      const rFail = await owner.runPrepared({ planRef: pFail.planRef, expectedUserId: session.userId, attachmentSource: fakeSource })
      expect(rFail.counts.failed).toBe(30)
      expect(uploadCalls).toBe(1)

      // 2. Service recovers + a.png tampered locally while b.png (same sha256) intact!
      failRemote = false
      tamperPathA = true
      localReads.clear()
      uploadCalls = 0
      const mixedLocalLines = [
        JSON.stringify({ item_key: 'la1', text: 'bad path 1', send_at: 1_700_000_000_000, attachments: ['a.png'] }),
        JSON.stringify({ item_key: 'la2', text: 'bad path 2', send_at: 1_700_000_001_000, attachments: ['a.png'] }),
        JSON.stringify({ item_key: 'lb1', text: 'good path', send_at: 1_700_000_002_000, attachments: ['b.png'] }),
      ].join('\n') + '\n'
      const pMixed = await owner.prepareFromStream({
        importBatchId: 'r1-002-local-isolation',
        stream: (async function* () { yield Buffer.from(mixedLocalLines, 'utf8') })(),
        manifestLabel: 'local.jsonl',
        attachmentSource: fakeSource,
      })
      const rMixed = await owner.runPrepared({ planRef: pMixed.planRef, expectedUserId: session.userId, attachmentSource: fakeSource })
      // a.png read ONCE (cached for la2), while b.png STILL uploads & succeeds!
      expect(localReads.get('a.png')).toBe(1)
      expect(rMixed.counts.failed).toBe(2)
      expect(rMixed.counts.synced).toBe(1)

      // 3. R1-006 + R1-013: same bytes as image (fileKind=1) vs generic bin (fileKind=4) -> 2 distinct uploads, consistent pendingUploadBytes!
      uploadedCallsLog.length = 0
      const kindLines = [
        JSON.stringify({ item_key: 'k1', text: 'as png', send_at: 1_700_000_000_000, attachments: ['b.png'] }),
        JSON.stringify({ item_key: 'k2', text: 'as bin', send_at: 1_700_000_001_000, attachments: ['same.bin'] }),
      ].join('\n') + '\n'
      const pKind = await owner.prepareFromStream({
        importBatchId: 'r1-006-kind',
        stream: (async function* () { yield Buffer.from(kindLines, 'utf8') })(),
        manifestLabel: 'kind.jsonl',
        attachmentSource: fakeSource,
      })
      expect(pKind.uniqueAttachmentCount).toBe(2)
      expect(pKind.pendingUploadBytes).toBe(240)
      const rKind = await owner.runPrepared({ planRef: pKind.planRef, expectedUserId: session.userId, attachmentSource: fakeSource })
      expect(rKind.status).toBe('completed')
      expect(uploadedCallsLog.map(c => c.fileKind).sort()).toEqual([1, 4])

      // R1-013: renaming synced attachment b.png -> renamed.png (same bytes & fileKind) triggers conflict!
      const renameLines = [
        JSON.stringify({ item_key: 'k1', text: 'as png', send_at: 1_700_000_000_000, attachments: ['renamed.png'] }),
      ].join('\n') + '\n'
      const pRename = await owner.prepareFromStream({
        importBatchId: 'r1-006-kind',
        stream: (async function* () { yield Buffer.from(renameLines, 'utf8') })(),
        manifestLabel: 'rename.jsonl',
        attachmentSource: fakeSource,
      })
      expect(pRename.conflictCount).toBe(1)
      expect(pRename.ready).toBe(false)

      // 4. R1-004: Complete another batch so r1-006-kind is pruned into compact identity archive (maxRetainedBatches=1),
      // then append a NEW item to r1-006-kind referencing b.png -> archived uploadedAssets reused with ZERO re-uploads!
      const pOther = await owner.prepareFromStream({
        importBatchId: 'r1-004-evictor',
        stream: (async function* () {
          yield Buffer.from(`${JSON.stringify({ item_key: 'o1', text: 'evict', send_at: 1_700_000_000_000, attachments: ['alt.png'] })}\n`, 'utf8')
        })(),
        manifestLabel: 'other.jsonl',
        attachmentSource: fakeSource,
      })
      await owner.runPrepared({ planRef: pOther.planRef, expectedUserId: session.userId, attachmentSource: fakeSource })

      uploadedCallsLog.length = 0
      const appendAfterArchive = [
        JSON.stringify({ item_key: 'k1', text: 'as png', send_at: 1_700_000_000_000, attachments: ['b.png'] }),
        JSON.stringify({ item_key: 'k3', text: 'appended after archive', send_at: 1_700_000_002_000, attachments: ['b.png'] }),
      ].join('\n') + '\n'
      const pAfterArchive = await owner.prepareFromStream({
        importBatchId: 'r1-006-kind',
        stream: (async function* () { yield Buffer.from(appendAfterArchive, 'utf8') })(),
        manifestLabel: 'append.jsonl',
        attachmentSource: fakeSource,
      })
      expect(pAfterArchive.ready).toBe(true)
      expect(pAfterArchive.alreadySyncedCount).toBe(1)
      expect(pAfterArchive.pendingImportCount).toBe(1)
      expect(pAfterArchive.pendingUploadBytes).toBe(0)
      const rAfterArchive = await owner.runPrepared({ planRef: pAfterArchive.planRef, expectedUserId: session.userId, attachmentSource: fakeSource })
      expect(rAfterArchive.counts.synced).toBe(1)
      expect(uploadedCallsLog).toHaveLength(0)
    } finally {
      owner.dispose()
    }
  })

  it('PR-A2 R1-003/R1-007/R1-008/R1-010/R1-012: early size rejection before hashing, cancel during local copy stops upload, Record quota ledger fails closed, and post-upload topic lock blocks create', async () => {
    const workspace = await makeTempDir('arkme-manifest-r1-003-ws-')
    const stateDir = await makeTempDir('arkme-manifest-r1-003-st-')
    const session = makeSession(71003)

    // Create a 2048-byte file while maxUploadBytes is configured to 512 bytes.
    await writeFile(join(workspace, 'huge.bin'), Buffer.alloc(2048, 0x41))
    const hugeManifest = `${JSON.stringify({ item_key: 'h1', text: 'too big', send_at: 1_700_000_000_000, attachments: ['huge.bin'] })}\n`
    await writeFile(join(workspace, 'huge.jsonl'), hugeManifest, 'utf8')

    // 1. R1-003: Tool inspect rejects oversized file immediately using configured maxUploadBytes!
    const smallLimitOwner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      maxUploadBytes: () => 512,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      uploadLocalFile: async () => { throw new Error('should not upload') },
      createPersonalRecord: async (_p, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
    })
    const ctx = new Context()
    const registered = new Map<string, ToolDefinition>()
    ;(ctx as unknown as Record<string, unknown>).tools = {
      register: (def: ToolDefinition) => { registered.set(def.name, def); return () => {} },
    }
    ;(ctx as unknown as Record<string, unknown>).systemPrompt = { section: () => () => {} }
    registerArkmeTools(ctx, {
      recordManifestImportCapabilities: () => smallLimitOwner.capabilities(),
      prepareRecordManifestImportFromStream: smallLimitOwner.prepareFromStream.bind(smallLimitOwner),
      runPreparedRecordManifestImport: smallLimitOwner.runPrepared.bind(smallLimitOwner),
      recordManifestImportStatus: smallLimitOwner.status.bind(smallLimitOwner),
      cancelRecordManifestImport: smallLimitOwner.cancel.bind(smallLimitOwner),
      discardRecordManifestImportPlan: smallLimitOwner.discardPlan.bind(smallLimitOwner),
    } as unknown as ArkmeToolPorts, 'business')
    const tool = registered.get('arkme_records_import_manifest')!
    const fakeAgent = makeFakeAgent(workspace, 'agent-r1-003')
    try {
      const prepOut = String(await tool.execute(
        { action: 'prepare', import_batch_id: 'r1-003-oversize', manifest_path: 'huge.jsonl' },
        { agent: fakeAgent.agent, callId: 'c-huge', signal: new AbortController().signal } as never,
      ))
      expect(prepOut).toContain('"ready": false')
      expect(prepOut).toContain('record-manifest-attachment-too-large')
    } finally {
      smallLimitOwner.dispose()
    }

    // 2. R1-007: Cancel while local copy is blocked MUST prevent remote uploader call!
    let copyStartedResolve!: () => void
    const copyStarted = new Promise<void>(r => { copyStartedResolve = r })
    let releaseCopy!: () => void
    const copyGate = new Promise<void>(r => { releaseCopy = r })
    let remoteUploadInvocations = 0
    const cancelSource: import('../src/record-manifest-import-contract.js').RecordManifestAttachmentSource = {
      async inspect(relativePath) {
        return { relativePath, fileName: 'pic.png', mimeType: 'image/png', size: 100, sha256: 'd'.repeat(64), fileKind: 1 }
      },
      async withVerifiedUploadFile(_att, run, _signal) {
        copyStartedResolve()
        await copyGate
        // Even if an adapter ignores signal during local copy, the upload callback re-checks shouldStopDispatch()!
        return await run('/virtual/pic.png')
      },
    }
    const cancelOwner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      uploadLocalFile: async () => {
        remoteUploadInvocations += 1
        return { fileAssetUid: 'should-not-happen', fileName: 'pic.png', mimeType: 'image/png', size: 100, fileKind: 1 }
      },
      createPersonalRecord: async (_p, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 1,
    })
    try {
      const pCancel = await cancelOwner.prepareFromStream({
        importBatchId: 'r1-007-cancel-copy',
        stream: (async function* () {
          yield Buffer.from(`${JSON.stringify({ item_key: 'c1', text: 'cancel copy', send_at: 1_700_000_000_000, attachments: ['pic.png'] })}\n`, 'utf8')
        })(),
        manifestLabel: 'cancel.jsonl',
        attachmentSource: cancelSource,
      })
      const runPromise = cancelOwner.runPrepared({ planRef: pCancel.planRef, expectedUserId: session.userId, attachmentSource: cancelSource })
      await copyStarted
      const cancelPromise = cancelOwner.cancel('r1-007-cancel-copy')
      releaseCopy()
      const [runRes, cancelRes] = await Promise.all([runPromise, cancelPromise])
      expect(cancelRes.cancelledActiveRun).toBe(true)
      expect(runRes.status).toBe('cancelled')
      expect(remoteUploadInvocations).toBe(0)
    } finally {
      cancelOwner.dispose()
    }

    // 3. R1-008/R1-012: Quota unavailable fails closed; exact boundary fits!
    let quotaMode: 'error' | 'exact' = 'error'
    const quotaOwner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      uploadLocalFile: async () => ({ fileAssetUid: 'a1', fileName: 'pic.png', mimeType: 'image/png', size: 100, fileKind: 1 }),
      checkStorageUsage: async () => {
        if (quotaMode === 'error') throw new ArkmePluginError('upstream-503', 'quota down', true, 503)
        return { usedBytes: 900, totalBytes: 1000 }
      },
      createPersonalRecord: async (_p, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
    })
    try {
      const pUnavail = await quotaOwner.prepareFromStream({
        importBatchId: 'r1-008-unavail',
        stream: (async function* () {
          yield Buffer.from(`${JSON.stringify({ item_key: 'q1', text: 'quota', send_at: 1_700_000_000_000, attachments: ['pic.png'] })}\n`, 'utf8')
        })(),
        manifestLabel: 'q.jsonl',
        attachmentSource: cancelSource,
      })
      expect(pUnavail.ready).toBe(false)
      expect(pUnavail.errorCodeCounts['record-manifest-storage-quota-unavailable']).toBe(1)

      quotaMode = 'exact'
      const pExact = await quotaOwner.prepareFromStream({
        importBatchId: 'r1-008-exact',
        stream: (async function* () {
          yield Buffer.from(`${JSON.stringify({ item_key: 'q1', text: 'quota', send_at: 1_700_000_000_000, attachments: ['pic.png'] })}\n`, 'utf8')
        })(),
        manifestLabel: 'q.jsonl',
        attachmentSource: cancelSource,
      })
      expect(pExact.ready).toBe(true)
    } finally {
      quotaOwner.dispose()
    }

    // 4. R1-010: Topic locked during long media upload (exceeding topicReverifyTtlMs) -> createPersonalRecord called 0 times!
    let fakeNow = 1_700_000_100_000
    let topicWritable = true
    let createCallsAfterLock = 0
    const topicLockSource: import('../src/record-manifest-import-contract.js').RecordManifestAttachmentSource = {
      async inspect(relativePath) {
        return { relativePath, fileName: 'slow.png', mimeType: 'image/png', size: 100, sha256: 'e'.repeat(64), fileKind: 1 }
      },
      async withVerifiedUploadFile(_att, run) {
        return await run('/virtual/slow.png')
      },
    }
    const topicLockOwner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      now: () => fakeNow,
      topicReverifyTtlMs: 5_000,
      requireSession: async () => session,
      openSourceRef: async () => ({
        version: 1,
        userId: session.userId,
        kind: 'topic',
        ownerRef: 'topic-lock-1',
        displayName: '会锁定主题',
      }),
      verifyWritableTopics: async (uids) => {
        const map = new Map<string, { displayName: string }>()
        if (topicWritable) {
          for (const uid of uids) map.set(uid, { displayName: '会锁定主题' })
        }
        return map
      },
      uploadLocalFile: async (_p, metadata) => {
        // Simulate a 10-second upload during which the topic becomes locked!
        fakeNow += 10_000
        topicWritable = false
        return { fileAssetUid: 'slow-asset-1', fileName: metadata.fileName, mimeType: metadata.mimeType, size: metadata.size, fileKind: metadata.fileKind }
      },
      createPersonalRecord: async (_p, body) => {
        createCallsAfterLock += 1
        return { record_uid: body.record_uid, status: 1 }
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 1,
      maxItemRetries: 0,
    })
    try {
      const pTopic = await topicLockOwner.prepareFromStream({
        importBatchId: 'r1-010-topic-lock',
        defaultTargetSourceRef: 'topic-ref-lock',
        stream: (async function* () {
          yield Buffer.from(`${JSON.stringify({ item_key: 'tl1', text: 'post-upload lock', send_at: 1_700_000_000_000, attachments: ['slow.png'] })}\n`, 'utf8')
        })(),
        manifestLabel: 'topic-lock.jsonl',
        attachmentSource: topicLockSource,
      })
      expect(pTopic.ready).toBe(true)
      const rTopic = await topicLockOwner.runPrepared({ planRef: pTopic.planRef, expectedUserId: session.userId, attachmentSource: topicLockSource })
      expect(createCallsAfterLock).toBe(0)
      expect(rTopic.counts.failed).toBe(1)
      expect(rTopic.errorCodeCounts['record-manifest-topic-unavailable']).toBe(1)
    } finally {
      topicLockOwner.dispose()
    }
  })

  it('PR-A2 R1-005/R1-008: Host API / SDK capabilities honestly report supportsAttachments=false while DSH supportsWorkspaceAttachments=true, and AccountUsageService.recordUploadQuota reads /api/v1/files/quota/usage', async () => {
    const stateDir = await makeTempDir('arkme-manifest-r1-005-')
    const session = makeSession(71005)
    const owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      uploadLocalFile: async () => ({ fileAssetUid: 'a1', fileName: 'x.png', mimeType: 'image/png', size: 10, fileKind: 1 }),
      createPersonalRecord: async (_p, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
    })
    try {
      const caps = owner.capabilities()
      expect(caps.supportsAttachments).toBe(false)
      expect(caps.supportsWorkspaceAttachments).toBe(true)
      // HTTP/SDK text prepare rejects attachments consistently with supportsAttachments=false!
      const textPlan = await owner.prepareFromText({
        importBatchId: 'r1-005-sdk-text',
        items: [{ item_key: 's1', text: 'with att', send_at: 1_700_000_000_000, attachments: ['a.png'] }],
      })
      expect(textPlan.ready).toBe(false)
      expect(textPlan.errorCodeCounts['record-manifest-attachments-unsupported']).toBe(1)
    } finally {
      owner.dispose()
    }

    // R1-008/R1-012: AccountUsageService.recordUploadQuota reads /api/v1/premium/get/member + /api/v1/files/quota/usage (NOT /api/v1/premium/get/used-size).
    const { AccountUsageService } = await import('../src/services/account-usage-service.js')
    const calledPaths: string[] = []
    const usageService = new AccountUsageService({
      config: { environment: 'test' },
      requireSession: async () => session,
      authenticatedAuthReadPost: async (path: string) => {
        calledPaths.push(path)
        return { file_size: 10_000 }
      },
      authenticatedPost: async (path: string) => {
        calledPaths.push(path)
        return { used_bytes: 9_500 }
      },
    } as never)
    const quota = await usageService.recordUploadQuota(`test:${String(session.userId)}`)
    expect(quota).toEqual({ usedBytes: 9_500, totalBytes: 10_000 })
    expect(calledPaths.sort()).toEqual(['/api/v1/files/quota/usage', '/api/v1/premium/get/member'])
  })

  it('PR-A2 R2-001/R2-003/R2-004/R2-005: expired upload session clears dead completion via WAL and recovers with fresh upload, 3+ concurrent bad paths never poison intact path, retry cancel stops after topic verify, and extensionless oversized image fails after header sniff', async () => {
    const stateDir = await makeTempDir('arkme-manifest-r2-001-')
    const workspace = await makeTempDir('arkme-manifest-r2-005-ws-')
    const session = makeSession(72001)

    // 1. R2-001/R3-001/R3-002: Authoritative `releaseUploadSession` (`POST /api/v1/files/abort-upload` CAS):
    // - Accepted session hitting 40001 "uploaded object is not found" or "confirm mismatch" -> abort-upload returns released=false ->
    //   MUST preserve sess-1 (ZERO new upload session, ZERO double quota!), then completes idempotently on next attempt!
    // - Unaccepted expired session hitting 40001 "upload session is expired" -> abort-upload returns released=true ->
    //   clears dead sess-1 via WAL, re-checks quota, and recovers cleanly with fresh sess-2!
    const fakeSha = 'f'.repeat(64)
    let prepareCalls = 0
    let completeCalls = 0
    let abortChecks = 0
    let storageUsed = 0
    const storageTotal = 1000
    let completeBehavior: 'timeout' | 'object_not_found_accepted' | 'confirm_mismatch_accepted' | 'complete_pending' | 'expired_unaccepted' | 'ok' = 'timeout'
    const completedSessionUids: string[] = []

    const singleSource: import('../src/record-manifest-import-contract.js').RecordManifestAttachmentSource = {
      async inspect(relativePath) {
        return { relativePath, fileName: 'photo.png', mimeType: 'image/png', size: 700, sha256: fakeSha, fileKind: 1 }
      },
      async withVerifiedUploadFile(_att, run) {
        return await run('/virtual/photo.png')
      },
    }

    const makeR2Owner = () => new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      checkStorageUsage: async () => ({ usedBytes: storageUsed, totalBytes: storageTotal }),
      releaseUploadSession: async () => {
        abortChecks += 1
        // Accepted sessions (`object_not_found_accepted` / `confirm_mismatch_accepted`) CANNOT be aborted!
        if (completeBehavior === 'object_not_found_accepted' || completeBehavior === 'confirm_mismatch_accepted') {
          return { released: false }
        }
        // Unaccepted expired session: abort-upload atomically transitions to aborted & releases quota!
        storageUsed = 0
        completeBehavior = 'ok'
        return { released: true }
      },
      uploadLocalFile: async (_filePath, metadata, options) => {
        const recovered = options.completionRecovery?.read()
        let sessionUid: string
        if (recovered !== undefined) {
          sessionUid = recovered.upload_session_uid
        } else {
          prepareCalls += 1
          sessionUid = `sess-${String(prepareCalls)}`
          storageUsed += metadata.size
          await options.completionRecovery?.save({
            upload_session_uid: sessionUid,
            uploaded_size: metadata.size,
            storage_etag: '"etag-r2"',
            multipart_parts: [],
          })
        }
        completeCalls += 1
        completedSessionUids.push(sessionUid)
        if (completeBehavior === 'timeout') {
          throw new ArkmePluginError('upload-complete-timeout', 'complete timeout', true, 504)
        }
        if (completeBehavior === 'complete_pending') {
          throw new ArkmeUpstreamResponseError('arkme-code-50001', 'upload session complete facts are pending', true, 502, null)
        }
        if (completeBehavior === 'object_not_found_accepted') {
          throw new ArkmeUpstreamResponseError('arkme-code-40001', 'uploaded object is not found', true, 502, null)
        }
        if (completeBehavior === 'confirm_mismatch_accepted') {
          throw new ArkmeUpstreamResponseError('arkme-code-40001', 'upload session confirm result mismatch', true, 502, null)
        }
        if (completeBehavior === 'expired_unaccepted') {
          throw new ArkmeUpstreamResponseError('arkme-code-40001', 'upload session is expired', true, 502, null)
        }
        return {
          fileAssetUid: `asset-${sessionUid}`,
          fileName: metadata.fileName,
          mimeType: metadata.mimeType,
          size: metadata.size,
          fileKind: metadata.fileKind,
        }
      },
      createPersonalRecord: async (_path, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 1,
      maxItemRetries: 0,
      sleep: async () => {},
    })

    const line = `${JSON.stringify({ item_key: 'exp-1', text: 'expired recovery', send_at: 1_700_000_000_000, attachments: ['photo.png'] })}\n`
    const toStream = () => (async function* () { yield Buffer.from(line, 'utf8') })()

    // Step A: Run 1 creates sess-1, persists completion in WAL, complete times out.
    const o1 = makeR2Owner()
    try {
      const p1 = await o1.prepareFromStream({ importBatchId: 'r2-001-exp', stream: toStream(), manifestLabel: 'e.jsonl', attachmentSource: singleSource })
      await o1.runPrepared({ planRef: p1.planRef, expectedUserId: session.userId, attachmentSource: singleSource })
      expect(prepareCalls).toBe(1)
    } finally { o1.dispose() }

    // Step B (R3-001/R3-002): Accepted session hits 40001 object_not_found & confirm_mismatch ->
    // abort-upload CAS returns released=false -> MUST preserve sess-1 and NEVER create sess-2!
    for (const acceptedErr of ['object_not_found_accepted', 'confirm_mismatch_accepted', 'complete_pending'] as const) {
      completeBehavior = acceptedErr
      const oKeep = makeR2Owner()
      try {
        const pk = await oKeep.prepareFromStream({ importBatchId: 'r2-001-exp', stream: toStream(), manifestLabel: 'e.jsonl', attachmentSource: singleSource })
        expect(pk.pendingUploadBytes).toBe(0)
        await oKeep.runPrepared({ planRef: pk.planRef, expectedUserId: session.userId, attachmentSource: singleSource })
        expect(prepareCalls).toBe(1)
      } finally { oKeep.dispose() }
    }
    expect(abortChecks).toBe(2)
    expect(completedSessionUids).toEqual(['sess-1', 'sess-1', 'sess-1', 'sess-1'])

    // Step C (R2-001): Unaccepted expired session hits 40001 "upload session is expired" ->
    // abort-upload CAS confirms released=true (quota released!), clears dead sess-1 via WAL, creates fresh sess-2, completes!
    completeBehavior = 'expired_unaccepted'
    const o3 = makeR2Owner()
    try {
      const p3 = await o3.prepareFromStream({ importBatchId: 'r2-001-exp', stream: toStream(), manifestLabel: 'e.jsonl', attachmentSource: singleSource })
      const r3 = await o3.runPrepared({ planRef: p3.planRef, expectedUserId: session.userId, attachmentSource: singleSource })
      expect(r3.status).toBe('completed')
      expect(r3.counts.synced).toBe(1)
      expect(prepareCalls).toBe(2)
      expect(abortChecks).toBe(3)
      expect(completedSessionUids).toEqual(['sess-1', 'sess-1', 'sess-1', 'sess-1', 'sess-1', 'sess-2'])
    } finally { o3.dispose() }

    // 2. R2-003: 3 concurrent workers referencing same sha256 via 3 distinct paths where first 2 paths fail local check
    // -> 3rd valid path STILL succeeds (never poisoned by 2 consecutive failed flights)!
    let bad1Release!: () => void
    const bad1Gate = new Promise<void>(r => { bad1Release = r })
    let bad1Entered!: () => void
    const bad1Started = new Promise<void>(r => { bad1Entered = r })
    const multiPathSource: import('../src/record-manifest-import-contract.js').RecordManifestAttachmentSource = {
      async inspect(relativePath) {
        return { relativePath, fileName: relativePath, mimeType: 'image/png', size: 100, sha256: '1'.repeat(64), fileKind: 1 }
      },
      async withVerifiedUploadFile(att, run) {
        if (att.relativePath === 'bad1.png') {
          bad1Entered()
          await bad1Gate
          throw recordManifestError('record-manifest-attachment-changed', 'bad1 tampered', false, 409)
        }
        if (att.relativePath === 'bad2.png') {
          throw recordManifestError('record-manifest-attachment-changed', 'bad2 tampered', false, 409)
        }
        return await run(`/virtual/${att.relativePath}`)
      },
    }
    const multiOwner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      uploadLocalFile: async (_p, m) => ({ fileAssetUid: 'ok-good3', fileName: m.fileName, mimeType: m.mimeType, size: m.size, fileKind: m.fileKind }),
      createPersonalRecord: async (_p, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 3,
      uploadConcurrency: 3,
      maxItemRetries: 0,
    })
    try {
      const lines3 = [
        JSON.stringify({ item_key: 'm1', text: '1', send_at: 1_700_000_000_000, attachments: ['bad1.png'] }),
        JSON.stringify({ item_key: 'm2', text: '2', send_at: 1_700_000_001_000, attachments: ['bad2.png'] }),
        JSON.stringify({ item_key: 'm3', text: '3', send_at: 1_700_000_002_000, attachments: ['good3.png'] }),
      ].join('\n') + '\n'
      const pm = await multiOwner.prepareFromStream({
        importBatchId: 'r2-003-3paths',
        stream: (async function* () { yield Buffer.from(lines3, 'utf8') })(),
        manifestLabel: '3p.jsonl',
        attachmentSource: multiPathSource,
      })
      const runP = multiOwner.runPrepared({ planRef: pm.planRef, expectedUserId: session.userId, attachmentSource: multiPathSource })
      await bad1Started
      bad1Release()
      const rm = await runP
      expect(rm.counts.failed).toBe(2)
      expect(rm.counts.synced).toBe(1)
    } finally { multiOwner.dispose() }

    // 3. R2-004: Cancel arriving while retry-stage topic re-verify is in flight MUST stop dispatch (0 extra creates)!
    let fakeNow = 1_700_000_000_000
    let verifyAttempt = 0
    let retryVerifyEntered!: () => void
    const retryVerifyStarted = new Promise<void>(r => { retryVerifyEntered = r })
    let releaseRetryVerify!: () => void
    const retryVerifyGate = new Promise<void>(r => { releaseRetryVerify = r })
    let createCallsR2004 = 0
    const r2004Owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      now: () => fakeNow,
      topicReverifyTtlMs: 1_000,
      requireSession: async () => session,
      openSourceRef: async () => ({ version: 1, userId: session.userId, kind: 'topic', ownerRef: 'topic-r2004', displayName: 'T' }),
      verifyWritableTopics: async (uids) => {
        verifyAttempt += 1
        if (verifyAttempt === 3) {
          // 1=prepare, 2=initial attempt, 3=retry attempt after TTL expiry
          retryVerifyEntered()
          await retryVerifyGate
        }
        const map = new Map<string, { displayName: string }>()
        for (const uid of uids) map.set(uid, { displayName: 'T' })
        return map
      },
      createPersonalRecord: async (_p, body) => {
        createCallsR2004 += 1
        if (createCallsR2004 === 1) {
          fakeNow += 10_000 // expire topic TTL before retry!
          throw new ArkmePluginError('arkme-rate-limited', 'retryable 429', true, 429)
        }
        return { record_uid: body.record_uid, status: 1 }
      },
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
      concurrency: 1,
      maxItemRetries: 2,
      sleep: async () => {},
    })
    try {
      const p4 = await r2004Owner.prepareFromText({
        importBatchId: 'r2-004-cancel-topic-retry',
        defaultTargetSourceRef: 'topic-ref-r2004',
        items: [{ item_key: 't1', text: 'retry cancel', send_at: 1_700_000_000_000 }],
      })
      const runP = r2004Owner.runPrepared({ planRef: p4.planRef, expectedUserId: session.userId })
      await retryVerifyStarted
      const cancelP = r2004Owner.cancel('r2-004-cancel-topic-retry')
      releaseRetryVerify()
      const [runRes] = await Promise.all([runP, cancelP])
      expect(runRes.status).toBe('cancelled')
      // Only the initial failed create happened; ZERO retry creates dispatched after cancel!
      expect(createCallsR2004).toBe(1)
    } finally { r2004Owner.dispose() }

    // 4. R2-005/R2-006: Genuine early header-sniff test: maxUploadBytes=64 KiB, maxImageAttachmentBytes=8 KiB;
    // BOTH 16 KiB extensionless files pass the initial opened.size <= maxUploadBytes check, then the PNG-header
    // blob is rejected after reading the 4 KiB header while the same-size plain text/binary blob passes!
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const bigExtensionlessImg = Buffer.concat([pngHeader, Buffer.alloc(16 * 1024, 0x22)])
    const sameSizePlainBlob = Buffer.alloc(16 * 1024, 0x61) // ASCII 'a' -> text/plain (fileKind=4)
    await writeFile(join(workspace, 'mystery_blob'), bigExtensionlessImg)
    await writeFile(join(workspace, 'plain_blob'), sameSizePlainBlob)
    await writeFile(join(workspace, 'mystery.jsonl'), `${JSON.stringify({ item_key: 'img1', text: 'extless', send_at: 1_700_000_000_000, attachments: ['mystery_blob'] })}\n`, 'utf8')
    await writeFile(join(workspace, 'plain.jsonl'), `${JSON.stringify({ item_key: 'bin1', text: 'extless-ok', send_at: 1_700_000_000_000, attachments: ['plain_blob'] })}\n`, 'utf8')
    const r2005Owner = new RecordManifestImportOwner({
      environment: 'test',
      stateDirectory: stateDir,
      maxTextLength: 20_000,
      markdownQuickNotesEnabled: () => true,
      maxUploadBytes: () => 64 * 1024,
      maxImageAttachmentBytes: () => 8 * 1024,
      requireSession: async () => session,
      openSourceRef: async () => { throw new Error('unused') },
      verifyWritableTopics: async () => new Map(),
      uploadLocalFile: async () => { throw new Error('unused') },
      createPersonalRecord: async (_p, body) => ({ record_uid: body.record_uid, status: 1 }),
      readWriteReceipt: async () => ({ state: 'not_accepted' }),
    })
    const ctx5 = new Context()
    const reg5 = new Map<string, ToolDefinition>()
    ;(ctx5 as unknown as Record<string, unknown>).tools = { register: (d: ToolDefinition) => { reg5.set(d.name, d); return () => {} } }
    ;(ctx5 as unknown as Record<string, unknown>).systemPrompt = { section: () => () => {} }
    registerArkmeTools(ctx5, {
      recordManifestImportCapabilities: () => r2005Owner.capabilities(),
      prepareRecordManifestImportFromStream: r2005Owner.prepareFromStream.bind(r2005Owner),
      runPreparedRecordManifestImport: r2005Owner.runPrepared.bind(r2005Owner),
      recordManifestImportStatus: r2005Owner.status.bind(r2005Owner),
      cancelRecordManifestImport: r2005Owner.cancel.bind(r2005Owner),
      discardRecordManifestImportPlan: r2005Owner.discardPlan.bind(r2005Owner),
    } as unknown as ArkmeToolPorts, 'business')
    const tool5 = reg5.get('arkme_records_import_manifest')!
    const agent5 = makeFakeAgent(workspace, 'agent-r2-005')
    try {
      const outImg = String(await tool5.execute(
        { action: 'prepare', import_batch_id: 'r2-005-extless-img', manifest_path: 'mystery.jsonl' },
        { agent: agent5.agent, callId: 'c-extless-img', signal: new AbortController().signal } as never,
      ))
      expect(outImg).toContain('"ready": false')
      expect(outImg).toContain('record-manifest-attachment-too-large')

      const outPlain = String(await tool5.execute(
        { action: 'prepare', import_batch_id: 'r2-005-extless-plain', manifest_path: 'plain.jsonl' },
        { agent: agent5.agent, callId: 'c-extless-plain', rootCallId: 'c-extless-plain', signal: new AbortController().signal } as never,
      ))
      expect((JSON.parse(outPlain) as { status?: string }).status).toBe('confirmation_required')
    } finally { r2005Owner.dispose() }

    // 5. Direct MediaService.releaseUploadSession contract test against jotmo-record abort-upload responses.
    const { MediaService } = await import('../src/services/media-service.js')
    let abortBehavior: 'aborted' | 'expired' | 'not_found' | 'complete_pending' | 'already_completed' | 'conflict' | 'server_500' = 'aborted'
    const mediaSvc = new MediaService({
      config: { environment: 'test', maxUploadBytes: 500 * 1024 * 1024 },
      authenticatedPost: async (path: string) => {
        expect(path).toBe('/api/v1/files/abort-upload')
        if (abortBehavior === 'aborted') return { status: 3, quota_released: 700 }
        if (abortBehavior === 'expired') return { status: 4, quota_released: 0 }
        if (abortBehavior === 'not_found') throw new ArkmeUpstreamResponseError('arkme-code-40001', 'upload session is not found', true, 502, null)
        if (abortBehavior === 'complete_pending') throw new ArkmeUpstreamResponseError('arkme-code-50001', 'upload session complete facts are pending', true, 502, null)
        if (abortBehavior === 'already_completed') throw new ArkmeUpstreamResponseError('arkme-code-40001', 'upload session is already completed', true, 502, null)
        if (abortBehavior === 'conflict') throw new ArkmeUpstreamResponseError('arkme-code-50001', 'upload session has conflict', true, 502, null)
        throw new ArkmePluginError('upstream-500', 'boom', true, 500)
      },
    } as never, undefined)
    for (const expectedTrue of ['aborted', 'expired', 'not_found'] as const) {
      abortBehavior = expectedTrue
      expect(await mediaSvc.releaseUploadSession('u-1', session)).toEqual({ released: true })
    }
    for (const expectedFalse of ['complete_pending', 'already_completed', 'conflict', 'server_500'] as const) {
      abortBehavior = expectedFalse
      expect(await mediaSvc.releaseUploadSession('u-1', session)).toEqual({ released: false })
    }
  })
})
