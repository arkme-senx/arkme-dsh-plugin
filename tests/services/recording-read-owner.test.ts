import { describe, expect, it, vi } from 'vitest'
import { RecordingReadOwner, type RecordingReadSource } from '../../src/services/recording-read-owner.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, type ServiceRuntime } from '../../src/services/service.js'

const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
const start = 1_780_000_000_000
const window = { startAt: start, endAt: start + 86_400_000 }
const coverage = { ready_count: 1, processing_count: 0, failed_count: 0, silent_count: 0, candidate_count: 0 }
const objectId = (value: number) => value.toString(16).padStart(24, '0')
interface Row { body: string; offset: number; child: number; ordinal: number; reference?: string }
function fixture(rows: Row[][]) {
  let sid = 42
  const versions = rows.map(() => 'a'.repeat(64))
  const captureStates: unknown[] = rows.map(() => undefined)
  const requests: Array<{ path: string; body: Record<string, unknown> }> = []
  let mutate: ((value: Record<string, unknown>, request: Record<string, unknown>) => void) | undefined
  const runtime = {
    requireSession: vi.fn(async () => ({ ...session, userId: sid })),
    authenticatedAudioPost: vi.fn(async (path: string, body: Record<string, unknown>, _session: unknown, signal?: AbortSignal) => {
      signal?.throwIfAborted()
      requests.push({ path, body })
      if (path.endsWith('/recordings/query')) {
        const offset = Number(body.page_cursor ?? 0)
        return { items: rows.slice(offset, offset + 50).map((_, i) => ({ status: 'available', capture_state: captureStates[offset + i], recording_uid: objectId(offset + i + 1), start_at: start, end_at: start + 10_000, duration_ms: 10_000, owner_version: 1 })), has_more: offset + 50 < rows.length, ...(offset + 50 < rows.length ? { next_page_cursor: String(offset + 50) } : {}) }
      }
      if (!path.endsWith('/transcript/query')) throw new Error(`Unexpected owner route: ${path}`)
      const index = parseInt(String(body.recording_uid), 16) - 1
      const fragments = rows[index]!.flatMap((row, ordinal) => {
        const chars = Array.from(row.body)
        return Array.from({ length: Math.ceil(chars.length / 4_000) }, (_, part) => ({
          clip_locator: { child_id: objectId(row.child), source: body.source, ordinal: row.ordinal },
          start_offset_ms: row.offset, end_offset_ms: row.offset + 1_000, speaker_index: ordinal,
          text: chars.slice(part * 4_000, (part + 1) * 4_000).join(''), utterance_index: ordinal,
          text_start_offset: part * 4_000, text_end_offset: Math.min((part + 1) * 4_000, chars.length), text_total_length: chars.length,
          ...(chars.length > 4_000 ? { text_truncated: true } : {}),
        }))
      })
      const offset = Number(body.page_cursor ?? 0)
      const selected = [] as typeof fragments
      let budget = 20_000
      for (const item of fragments.slice(offset, offset + Number(body.limit))) {
        const length = Array.from(item.text).length
        if (length > budget) break
        selected.push(item); budget -= length
      }
      // The real owner compacts speakers to the current page, not global indices.
      const speakers = selected.map(item => ({ reference: rows[index]![item.speaker_index]!.reference ?? 'speaker:bbbbbbbbbbbbbbbb', label: '同名', kind: 'named' }))
      const value: Record<string, unknown> = { status: 'available', recording_uid: body.recording_uid, start_at: start, revision: versions[index], coverage,
        speakers, utterances: selected.map((item, i) => ({ ...item, speaker_index: i })), has_more: offset + selected.length < fragments.length,
        ...(offset + selected.length < fragments.length ? { next_page_cursor: String(offset + selected.length) } : {}),
      }
      mutate?.(value, body)
      return value
    }),
  } as unknown as Pick<ServiceRuntime, 'requireSession' | 'authenticatedAudioPost'>
  return { owner: new RecordingReadOwner(runtime), runtime, requests, versions, captureStates, setSid(value: number) { sid = value }, mutate(fn: typeof mutate) { mutate = fn } }
}

const rows = (count: number, phase = 0): Row[] => Array.from({ length: count }, (_, i) => ({ body: `原文-${phase}-${i}`, offset: 2 * i + phase, child: phase + 100, ordinal: i }))

function enableMetadata(f: ReturnType<typeof fixture>, stagger = false) {
  const post = vi.mocked(f.runtime.authenticatedAudioPost), original = post.getMockImplementation()!
  const adjust = (value: unknown, body: Record<string, unknown>) => {
    const raw = value as Record<string, unknown>
    if (stagger && body.recording_uid) raw.start_at = start + (parseInt(String(body.recording_uid), 16) - 1) * 10_000
    return raw
  }
  post.mockImplementation(async (path, body, ...rest) => {
    if (path.endsWith('/transcript/metadata')) {
      const items = await Promise.all((body.recording_uids as string[]).map(async recording_uid => {
        const raw = adjust(await original('/api/v1/audio/recordings/transcript/query', { ...body, recording_uid, limit: 1 }, ...rest), { recording_uid })
        delete raw.next_page_cursor
        return { ...raw, speakers: [], utterances: [], has_more: false }
      }))
      return { items }
    }
    const raw = adjust(await original(path, body, ...rest), body)
    if (path.endsWith('/recordings/query')) {
      raw.transcript_metadata_batch = true
      if (stagger) for (const [index, item] of (raw.items as Record<string, unknown>[]).entries()) {
        item.start_at = start + index * 10_000; item.end_at = start + (index + 1) * 10_000
      }
    }
    return raw
  })
  return post
}

describe('RecordingReadOwner', () => {
  it.each([404, 405, 501])('keeps text readable if a rolling deployment advertises metadata but the next node returns %s', async status => {
    const f = fixture([rows(250), rows(250, 1)]), post = enableMetadata(f)
    const original = post.getMockImplementation()!
    post.mockImplementation(async (path, ...rest) => {
      if (path.endsWith('/transcript/metadata')) throw new ArkmePluginError('arkme-http-error', 'route unavailable', true, 502, { upstreamStatus: status })
      return await original(path, ...rest)
    })
    const page = await f.owner.dayPage(window, 'primary', session)
    expect(page.items).toHaveLength(100)
    expect(page.items[0]!.startAt).toBe(start)
  })

  it.each([400, 401, 403, 409, 429, 500])('does not hide metadata authority, version or service errors (%s)', async status => {
    const f = fixture([rows(250)]), post = enableMetadata(f), original = post.getMockImplementation()!
    const error = new ArkmeUpstreamResponseError('arkme-http-error', 'failure', true, 502, {}, { upstreamStatus: status })
    post.mockImplementation(async (path, ...rest) => {
      if (path.endsWith('/transcript/metadata')) throw error
      return await original(path, ...rest)
    })
    await expect(f.owner.dayPage(window, 'primary', session)).rejects.toBe(error)
    expect(post.mock.calls.some(([path]) => path.endsWith('/transcript/query'))).toBe(false)
  })

  it('preserves continuation across a backend rollback and still rejects a changed recording', async () => {
    const f = fixture([rows(250), rows(250, 1)]), post = enableMetadata(f), original = post.getMockImplementation()!
    const first = await f.owner.dayPage(window, 'primary', session)
    post.mockImplementation(async (path, ...rest) => {
      if (path.endsWith('/transcript/metadata')) throw new ArkmePluginError('arkme-http-error', 'missing route', true, 502, { upstreamStatus: 404 })
      return await original(path, ...rest)
    })
    const second = await f.owner.dayPage(window, 'primary', session, first.next)
    expect(second.items).toHaveLength(100)
    expect([...first.items, ...second.items].map(item => item.startAt)).toEqual(Array.from({length:200},(_,i)=>start+i))
    f.versions[1] = 'b'.repeat(64)
    await expect(f.owner.dayPage(window, 'primary', session, second.next)).rejects.toMatchObject({code:'recording-view-changed'})
  })

  it('does not scan bodies solely for metrics when an advertised route is missing', async () => {
    const f = fixture([rows(250)]), post = enableMetadata(f), original = post.getMockImplementation()!
    post.mockImplementation(async (path, ...rest) => {
      if (path.endsWith('/transcript/metadata')) throw new ArkmePluginError('arkme-http-error', 'missing route', true, 502, { upstreamStatus: 404 })
      return await original(path, ...rest)
    })
    expect(await f.owner.dayMetrics(window, session)).toBeUndefined()
    expect(post.mock.calls.map(([path])=>path.split('/').at(-1))).toEqual(['query','metadata'])
  })

  it('uses legacy revision checks if the route disappears during a complete overview', async () => {
    const f = fixture([rows(250), rows(250, 1)]), post = enableMetadata(f), original = post.getMockImplementation()!
    const first = await f.owner.dayPage(window, 'primary', session)
    post.mockImplementation(async (path, ...rest) => {
      if (path.endsWith('/transcript/metadata')) throw new ArkmePluginError('arkme-http-error', 'missing route', true, 502, { upstreamStatus: 404 })
      return await original(path, ...rest)
    })
    const overview = await f.owner.dayOverview(window,'primary',session,first.next!)
    expect(overview.items).toHaveLength(500)
    expect(overview.items.map(item=>item.startAt)).toEqual(Array.from({length:500},(_,i)=>start+i))
  })

  it('reads metrics without any text-page request when supported, and does not scan bodies on an older owner', async () => {
    const f = fixture([rows(300), rows(300, 1)]), post = enableMetadata(f)
    expect(await f.owner.dayMetrics(window, session)).toMatchObject({ textCount: 0 })
    expect(post.mock.calls.map(([path]) => path.split('/').at(-1))).toEqual(['query', 'metadata'])
    const old = fixture([rows(300)])
    expect(await old.owner.dayMetrics(window, session)).toBeUndefined()
    expect(old.requests).toHaveLength(1)
  })
  it('uses three upstream reads for a 17-recording first page and two for continuation when batch metadata is supported', async () => {
    const f = fixture(Array.from({ length: 17 }, (_, i) => rows(300, i))), post = enableMetadata(f, true)
    const first = await f.owner.dayPage(window, 'primary', session)
    expect(first.items).toHaveLength(100)
    expect(post.mock.calls.map(([path]) => path.split('/').at(-1))).toEqual(['query', 'metadata', 'query'])
    post.mockClear()
    const second = await f.owner.dayPage(window, 'primary', session, first.next)
    expect(second.items).toHaveLength(100)
    expect(second.items[0]!.index).toBe(100)
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1]![1]).toMatchObject({ page_cursor: '100' })
  })

  it('keeps overlapping recordings in exact order with batch metadata and rejects an unloaded recording revision change', async () => {
    const f = fixture([rows(250), rows(250, 1)])
    enableMetadata(f)
    const first = await f.owner.dayPage(window, 'primary', session)
    expect(vi.mocked(f.runtime.authenticatedAudioPost).mock.calls.filter(([path]) => path.endsWith('/transcript/query')).slice(0, 2).map(([, body]) => body.limit)).toEqual([1, 1])
    const all = [...first.items]
    let cursor = first.next
    while (cursor) { const next = await f.owner.dayPage(window, 'primary', session, cursor); all.push(...next.items); cursor = next.next }
    expect(all.map(item => item.startAt)).toEqual(Array.from({ length: 500 }, (_, i) => start + i))
    f.versions[1] = 'b'.repeat(64)
    await expect(f.owner.dayPage(window, 'primary', session, first.next)).rejects.toMatchObject({ code: 'recording-view-changed' })
  })

  it('preserves long Unicode fragments and whitespace on the batch metadata path', async () => {
    const body = `  ${'汉🎙'.repeat(15000)} 尾部\n`, f = fixture([[{ body, offset: 1, child: 100, ordinal: 7 }]])
    enableMetadata(f)
    const complete = await f.owner.completeDay(window, 'primary', session)
    expect(complete.items).toHaveLength(1); expect(complete.items[0]!.text).toBe(body)
  })
  it('builds a compact complete overview in linear reads instead of rechecking all recordings on every merged page', async () => {
    const f = fixture([rows(250), rows(250, 1)])
    const first = await f.owner.dayPage(window, 'primary', session)
    f.requests.length = 0
    const value = await f.owner.dayOverview(window, 'primary', session, first.next!)
    expect(value.items).toHaveLength(500)
    expect(value.items.every(item => !('text' in item) && item.textPreview.length <= 80)).toBe(true)
    expect(f.requests.filter(request => request.path.endsWith('/transcript/query'))).toHaveLength(8)
    expect(f.requests.filter(request => request.path.endsWith('/recordings/query'))).toHaveLength(1)
    expect(value.views).toEqual(first.views)
  })

  it('rejects revision changes during the final overview verification', async () => {
    const f = fixture([rows(250)])
    const first = await f.owner.dayPage(window, 'primary', session)
    f.mutate((value, request) => { if (request.limit === 1) value.revision = 'b'.repeat(64) })
    await expect(f.owner.dayOverview(window, 'primary', session, first.next!)).rejects.toMatchObject({ code: 'recording-view-changed' })
  })

  it('rejects a newly added recording instead of publishing an incomplete day overview', async () => {
    const recordings = [rows(250)], f = fixture(recordings)
    const first = await f.owner.dayPage(window, 'primary', session)
    recordings.push(rows(2, 1))
    await expect(f.owner.dayOverview(window, 'primary', session, first.next!)).rejects.toMatchObject({ code: 'recording-view-changed' })
  })

  it('coalesces long Unicode fragments in the overview without retaining the full body', async () => {
    const body = '汉🎙'.repeat(15000), f = fixture([[{body,offset:1,child:100,ordinal:7}]])
    const first = await f.owner.dayPage(window, 'primary', session)
    const value = await f.owner.dayOverview(window, 'primary', session, first.next!)
    expect(value.items).toHaveLength(1)
    expect(value.items[0]).toMatchObject({ textCount: 30000, textPreview: '汉🎙'.repeat(40), textStart: 0, textEnd: 30000 })
    expect(value.items[0]).not.toHaveProperty('text')
  })

  it('preserves the owner search version when a long utterance is split across pages', async () => {
    const f = fixture([[{body:'原'.repeat(24_000),offset:1,child:100,ordinal:7}]])
    f.mutate(value => {
      for (const item of value.utterances as Array<Record<string, unknown>>) item.search_version = 'b'.repeat(64)
    })
    const first = await f.owner.transcript(objectId(1), 'primary', window, session)
    const second = await f.owner.transcript(objectId(1), 'primary', window, session, {cursor:first.nextCursor})
    expect(first.nextCursor).not.toBe('')
    expect([...first.items,...second.items].every(item=>item.searchVersion==='b'.repeat(64))).toBe(true)
    expect(first.items[0]!.textTotal).toBe(24_000)
    expect(second.nextCursor).toBe('')
  })
  it('maps only the Audio owner revision marker to recoverable read expiration', async () => {
    const f = fixture([rows(2)])
    const expired = new ArkmeUpstreamResponseError('arkme-code-1001', '参数错误', false, 502, { error_code: 'recording_view_changed' })
    vi.mocked(f.runtime.authenticatedAudioPost).mockRejectedValueOnce(expired)
    await expect(f.owner.transcript(objectId(1), 'primary', window, session, { cursor: 'old' })).rejects.toMatchObject({ code: 'recording-view-changed' })
    const malformed = new ArkmeUpstreamResponseError('arkme-code-1001', '参数错误', false, 502, {})
    vi.mocked(f.runtime.authenticatedAudioPost).mockRejectedValueOnce(malformed)
    await expect(f.owner.transcript(objectId(1), 'primary', window, session, { cursor: 'bad' })).rejects.toBe(malformed)
  })
  it('keeps receiving and incomplete captures separate from transcript work throughout pagination', async () => {
    const f = fixture([rows(101), rows(101, 1)])
    f.captureStates[0] = 'receiving'; f.captureStates[1] = 'interrupted'
    const first = await f.owner.dayPage(window, 'primary', session)
    expect(first.captureCoverage).toEqual({ receiving: 1, interrupted: 1 })
    expect(first.coverage.processing_count).toBe(0)
    const next = await f.owner.dayPage(window, 'primary', session, first.next)
    expect(next.captureCoverage).toEqual(first.captureCoverage)
    for (const state of ['done', false, 1]) {
      f.captureStates[0] = state
      await expect(f.owner.recordings(window, session)).rejects.toMatchObject({ code: 'recording-owner-response-invalid' })
    }
  })
  it('continues bounded metadata scans through empty pages and rejects a repeated scan cursor', async () => {
    const f = fixture([])
    const post = vi.mocked(f.runtime.authenticatedAudioPost)
    post.mockResolvedValueOnce({ items: [], has_more: true, next_page_cursor: 'scan-next' })
      .mockResolvedValueOnce({ items: [{ status: 'available', recording_uid: objectId(1), start_at: start,
        end_at: start + 1000, duration_ms: 1000, owner_version: 1 }], has_more: false })
    expect(await f.owner.recordings(window, session)).toHaveLength(1)
    expect(post.mock.calls[1]![1]).toMatchObject({ page_cursor: 'scan-next' })
    post.mockResolvedValue({ items: [], has_more: true, next_page_cursor: 'repeat' })
    await expect(f.owner.recordings(window, session)).rejects.toMatchObject({ code: 'recording-owner-response-invalid' })
    expect(post).toHaveBeenCalledTimes(4)
  })
  it('merges overlapping recordings chronologically with bounded lookahead and preserves all ordinals', async () => {
    const f = fixture([rows(250, 0), rows(250, 1)])
    const first = await f.owner.dayPage(window, 'primary', session)
    expect(first.items).toHaveLength(100)
    expect(first.items.map(item => item.startAt)).toEqual(Array.from({ length: 100 }, (_, i) => start + i))
    expect(first.next).toBeDefined()
    expect(JSON.stringify(first.next)).not.toContain('原文')
    expect(f.requests.filter(row => row.path.endsWith('/transcript/query')).map(row => row.body.limit)).toEqual([1, 1, 100, 100])
    expect(f.requests.every(row => !row.path.includes('one-day-trans'))).toBe(true)
    const all = [...first.items]
    let next = first.next
    while (next !== undefined) {
      const page = await f.owner.dayPage(window, 'primary', session, next)
      all.push(...page.items); next = page.next
    }
    expect(all).toHaveLength(500)
    expect(all.map(item => item.startAt)).toEqual(Array.from({ length: 500 }, (_, i) => start + i))
    expect(new Set(all.map(item => `${item.recordingId}/${item.locator.ordinal}`)).size).toBe(500)
    expect(first.views).toEqual([1, 2].map(i => ({ recording_uid: objectId(i), source: 'primary', revision: 'a'.repeat(64) })))
  })

  it('full consumers exhaust pages and join unicode fragments without losing whitespace or trailing text', async () => {
    const original = `  ${'汉🎙'.repeat(15_000)} 尾部\n`
    const f = fixture([[{ body: original, offset: 1, child: 100, ordinal: 7 }, { body: '最后一句', offset: 2, child: 100, ordinal: 11 }]])
    const complete = await f.owner.completeDay(window, 'enhanced', session)
    expect(complete.next).toBeUndefined()
    expect(complete.items.map(item => item.text)).toEqual([original, '最后一句'])
    expect(complete.items.map(item => item.locator.ordinal)).toEqual([7, 11])
    expect(complete.items.every(item => item.locator.source === 'enhanced')).toBe(true)
    expect(f.requests.filter(row => row.path.endsWith('/transcript/query')).every(row => row.body.text_mode === 'full')).toBe(true)
  })

  it('metadata pagination does not truncate a day at the first 50 recordings', async () => {
    const f = fixture(Array.from({ length: 51 }, () => []))
    const page = await f.owner.dayPage(window, 'primary', session)
    expect(page.items).toEqual([])
    expect(page.views).toHaveLength(51)
    expect(page.next).toBeUndefined()
    expect(f.requests.filter(row => row.path.endsWith('/recordings/query'))).toHaveLength(2)
  })

  it('validates even completed recordings on a later page and rejects revision mixing', async () => {
    const f = fixture([rows(1, 0), rows(250, 1)])
    const first = await f.owner.dayPage(window, 'primary', session)
    expect(first.next!.positions[0]!.done).toBe(true)
    f.versions[0] = 'c'.repeat(64)
    await expect(f.owner.dayPage(window, 'primary', session, first.next)).rejects.toMatchObject({ code: 'recording-view-changed' })
  })

  it.each(['ordinal', 'source', 'offset', 'speaker', 'cursor', 'tail', 'time', 'number'] as const)('rejects malformed owner %s without legacy fallback', async field => {
    const f = fixture([rows(2)])
    f.mutate(value => {
      const item = (value.utterances as Array<Record<string, unknown>>)[0]!
      if (field === 'ordinal') (item.clip_locator as Record<string, unknown>).ordinal = -1
      if (field === 'source') (item.clip_locator as Record<string, unknown>).source = 'enhanced'
      if (field === 'offset') item.text_end_offset = 1
      if (field === 'speaker') item.speaker_index = 99
      if (field === 'cursor') { value.has_more = true; delete value.next_page_cursor }
      if (field === 'tail') { item.text_total_length = 99; item.text_truncated = true; value.has_more = false; delete value.next_page_cursor }
      if (field === 'time') item.end_offset_ms = 0
      if (field === 'number') item.utterance_index = 0.1
    })
    await expect(f.owner.transcript(objectId(1), 'primary', window, session, { limit: 1 })).rejects.toMatchObject({ code: 'recording-owner-response-invalid' })
    expect(f.requests).toHaveLength(1)
  })

  it('rechecks the account after the response and forwards abort without starting another read', async () => {
    const f = fixture([rows(250)])
    f.mutate(() => { f.setSid(43) })
    await expect(f.owner.transcript(objectId(1), 'primary', window, session)).rejects.toMatchObject({ code: 'recording-view-changed' })
    expect(f.requests).toHaveLength(1)
    f.setSid(42)
    const controller = new AbortController(); controller.abort()
    await expect(f.owner.transcript(objectId(1), 'primary', window, session, {}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(f.requests).toHaveLength(1)
  })

  it('does not reuse a continuation for another date or source', async () => {
    const f = fixture([rows(250)])
    const first = await f.owner.dayPage(window, 'primary', session)
    for (const source of ['enhanced'] as RecordingReadSource[]) await expect(f.owner.dayPage(window, source, session, first.next)).rejects.toMatchObject({ code: 'recording-view-changed' })
    await expect(f.owner.dayPage({ ...window, endAt: window.endAt + 1 }, 'primary', session, first.next)).rejects.toMatchObject({ code: 'recording-view-changed' })
  })
})

it('counts whole recordings only on their start day using bounded background reads and uploader ownership', async () => {
  const calls: Array<{ path: string; body: Record<string, unknown>; lane?: string }> = []
  const runtime = {
    requireSession: async () => session,
    authenticatedAudioPost: async (path: string, body: Record<string, unknown>, _session: unknown, _signal: unknown, options: { lane?: string }) => {
      calls.push({ path, body, lane: options.lane })
      if (path.endsWith('/recordings/query')) return { items: [
        { recording_uid: objectId(1), start_at: start, end_at: window.endAt + 10000, uploader_user_id: 42, memory_owner_user_id: 0, owner_version: 1, status: 'available' },
        { recording_uid: objectId(2), start_at: start, end_at: start + 10000, uploader_user_id: 7, memory_owner_user_id: 42, owner_version: 1, status: 'available' },
        { recording_uid: objectId(3), start_at: start - 10000, end_at: start + 10000, uploader_user_id: 42, owner_version: 1, status: 'available' },
      ], has_more: false }
      expect(body).toMatchObject({ recording_uid: objectId(1), start_at: 0, end_at: Number.MAX_SAFE_INTEGER, limit: 1 })
      return { status: 'available', recording_uid: objectId(1), revision: 'a'.repeat(64), start_at: start, coverage, speakers: [], utterances: [], has_more: false,
        storage: { bytes: 421, archive_bytes: 321, clip_bytes: 100, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
        asr_input: { duration_ms: 3000, confirmed_count: 1, pending_count: 0, unknown_count: 0, estimated_count: 0 } }
    },
  } as unknown as Pick<ServiceRuntime, 'requireSession' | 'authenticatedAudioPost'>
  const result = await new RecordingReadOwner(runtime, 'background-read').startDayMetrics(window, session)
  expect(result).toMatchObject({ sessionCount: 1, storage: { bytes: 421 }, asrInput: { duration_ms: 3000 } })
  expect(calls).toHaveLength(2)
  expect(calls.every(call => call.lane === 'background-read')).toBe(true)
  expect(calls.some(call => call.path.includes('one-day-trans'))).toBe(false)
})

it('retains selected recording continuation after midnight for entity evidence using bounded owner pages', async () => {
  const f = fixture([[{ body: 'before midnight', offset: 86_399_000, child: 100, ordinal: 0 }, { body: 'after midnight', offset: 86_401_000, child: 100, ordinal: 1 }]])
  const result = await f.owner.completeSelectedRecordings(window, 'primary', session)
  expect(result.items.map(row => row.text)).toEqual(['before midnight', 'after midnight'])
  expect(f.requests.filter(row => row.path.endsWith('/recordings/query'))).toHaveLength(1)
  expect(f.requests.filter(row => row.path.endsWith('/transcript/query')).every(row => row.body.limit as number <= 100)).toBe(true)
})

it.each([false, true])('uses daily windows for monthly numbers, with metadata capability=%s and no cursor follow-up', async metadata => {
  const f = fixture([rows(200), rows(200, 1), rows(200, 2)])
  f.mutate(value => {
    value.storage = { bytes: 421, archive_bytes: 321, clip_bytes: 100, confirmed_count: 1, pending_count: 0, unknown_count: 0 }
    value.asr_input = { duration_ms: 3000, confirmed_count: 1, pending_count: 0, unknown_count: 0, estimated_count: 0 }
  })
  if (metadata) enableMetadata(f)
  const result = await f.owner.calendarDayMetrics(window, session)
  expect(result).toMatchObject({ storage: { bytes: 1263, archiveBytes: 963, clipBytes: 300 }, asrInputDurationMillis: 9000 })
  const calls = vi.mocked(f.runtime.authenticatedAudioPost).mock.calls
  const bodies = calls.filter(([path]) => path.endsWith('/transcript/query'))
  expect(bodies).toHaveLength(metadata ? 0 : 3)
  for (const [, body] of bodies) expect(body).toMatchObject({ start_at: window.startAt, end_at: window.endAt, limit: 1 })
  expect(bodies.every(([, body]) => !body.page_cursor)).toBe(true)
  expect(calls.some(([path]) => /playback|clips\//.test(path))).toBe(false)
})

it('limits old-server metric reads to two and rejects a changed account without partial totals', async () => {
  const f = fixture([rows(10), rows(10), rows(10), rows(10)])
  const post = vi.mocked(f.runtime.authenticatedAudioPost), original = post.getMockImplementation()!
  let active = 0, peak = 0
  post.mockImplementation(async (path, ...args) => {
    if (!path.endsWith('/transcript/query')) return await original(path, ...args)
    peak = Math.max(peak, ++active)
    await new Promise(r => setTimeout(r, 5))
    try { return await original(path, ...args) } finally { active-- }
  })
  await f.owner.calendarDayMetrics(window, session)
  expect(peak).toBe(2)
  f.setSid(7)
  await expect(f.owner.calendarDayMetrics(window, session)).rejects.toMatchObject({ code: 'recording-view-changed' })
})

it.each([404, 405, 501])('reads monthly day metrics through old nodes when the advertised metadata route is missing (%s)', async status => {
  const f = fixture([rows(250)]), post = enableMetadata(f), original = post.getMockImplementation()!
  post.mockImplementation(async (path, ...args) => {
    if (path.endsWith('/transcript/metadata')) throw new ArkmePluginError('arkme-http-error', 'missing', true, 502, { upstreamStatus: status })
    return await original(path, ...args)
  })
  await f.owner.calendarDayMetrics(window, session)
  const reads = post.mock.calls.filter(([path]) => path.endsWith('/transcript/query'))
  expect(reads).toHaveLength(1); expect(reads[0]![1].limit).toBe(1)
})

it.each([400, 401, 403, 409, 429, 500])('does not downgrade monthly metric authority/version/service errors (%s)', async status => {
  const f = fixture([rows(10)]), post = enableMetadata(f), original = post.getMockImplementation()!
  const error = new ArkmeUpstreamResponseError('arkme-http-error', 'failed', true, 502, {}, { upstreamStatus: status })
  post.mockImplementation(async (path, ...args) => { if (path.endsWith('/transcript/metadata')) throw error; return await original(path, ...args) })
  await expect(f.owner.calendarDayMetrics(window, session)).rejects.toBe(error)
  expect(post.mock.calls.some(([path]) => path.endsWith('/transcript/query'))).toBe(false)
})

it.each([
  ['case_wifi', 'mobile_ble'] as const,
  ['mobile_ble', 'case_wifi'] as const,
])('normalizes day-level pendant origin upload_channel to unknown when same pendant uses %s and %s on one day', async (firstChannel, secondChannel) => {
  const f = fixture([rows(2), rows(2, 1)])
  const post = vi.mocked(f.runtime.authenticatedAudioPost), original = post.getMockImplementation()!
  post.mockImplementation(async (path, body, ...rest) => {
    const raw = await original(path, body, ...rest) as Record<string, unknown>
    if (path.endsWith('/recordings/query')) {
      const items = raw.items as Array<Record<string, unknown>>
      items[0]!.origin = {
        origin_key: 'pendant:4B7578E2542101B4',
        origin_kind: 'pendant',
        display_name: '吊坠 01B4',
        upload_channel: firstChannel,
        provenance: 'verified_hardware',
      }
      items[1]!.origin = {
        origin_key: 'pendant:4B7578E2542101B4',
        origin_kind: 'pendant',
        display_name: '吊坠 01B4',
        upload_channel: secondChannel,
        provenance: 'verified_hardware',
      }
    }
    return raw
  })
  const page = await f.owner.dayPage(window, 'primary', session)
  expect(page.origins).toHaveLength(1)
  expect(page.origins![0]).toMatchObject({
    origin_key: 'pendant:4B7578E2542101B4',
    origin_kind: 'pendant',
    upload_channel: 'unknown',
    session_count: 2,
  })
})
