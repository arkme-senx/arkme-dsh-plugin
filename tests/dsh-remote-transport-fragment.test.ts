import { expect, it, vi } from 'vitest'
import { DshRemoteFragmentReader, dshRemoteOutboundPayloads } from '../src/dsh-remote/transport-fragment.js'

it('keeps empty arrays distinct from objects through legacy Redis JSON relays', () => {
  const envelope = { operation: 'session.history', body: { entries: [
    { event: { type: 'agent/inbox/spliced', seq: 31, data: { inserted: [], metadata: {} } } },
  ] } }
  const frames = dshRemoteOutboundPayloads(envelope, 'event-31')
  expect(frames).toHaveLength(2)
  const values = frames.map(frame => frame.value as Record<string, unknown>)
  expect(values[0]).toMatchObject({ protocol: 'dsh.remote-fragment', fragment_count: 2 })
  // Redis cjson changes empty arrays anywhere in an object payload into {}.
  const relayed = JSON.parse(JSON.stringify(values, (_key, value: unknown) =>
    Array.isArray(value) && value.length === 0 ? {} : value)) as typeof values
  expect(JSON.parse(Buffer.concat(relayed.map(frame => Buffer.from(String(frame.chunk), 'base64url'))).toString())).toEqual(envelope)
  const ordinary = { body: { text: 'reply', metadata: {} } }
  expect(dshRemoteOutboundPayloads(ordinary, 'ordinary')).toEqual([{ value: ordinary }])
})

it('retains controller fragmented uploads up to 120s while keeping readResponse failover reservations at 45s', () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const reader = new DshRemoteFragmentReader()
  try {
    const upload = {
      kind: 'session.request',
      runtimeRef: 'rt-1',
      sessionRef: 'sess-1',
      requestRef: 'req-image-1',
      expiresAt: now + 120_000,
      body: {
        mode: 'call',
        endpoint: 'session/prompt',
        payload: {
          args: {
            request: {
              sessionId: 'sess-1',
              mode: 'steer',
              requestId: 'rpc-image-1',
              content: [{ type: 'image', mimeType: 'image/jpeg', data: 'a'.repeat(40_000) }],
            },
          },
        },
      },
    }
    const uploadFrames = dshRemoteOutboundPayloads(upload, 'slow-upload')
    expect(uploadFrames.length).toBeGreaterThanOrEqual(2)
    const uploadRef = String((uploadFrames[0]!.value as Record<string, unknown>).transfer_ref)
    expect(reader.accept(uploadFrames[0]!.value as Record<string, unknown>)).toBeUndefined()

    const correlation = { runtimeRef: 'rt-1', requestRef: 'read-1', sessionRef: 'sess-1', operation: 'session.history' }
    const readFrames = dshRemoteOutboundPayloads({ entries: [] }, 'read-standby').map(frame => ({
      ...(frame.value as Record<string, unknown>),
      readResponse: correlation,
    }))
    const readRef = String(readFrames[0]!.transfer_ref)
    expect(reader.accept(readFrames[0]!)).toBeUndefined()

    clock.mockReturnValue(now + 45_001)
    expect(reader.hasTransfer(readRef)).toBe(false)
    expect(reader.hasTransfer(uploadRef)).toBe(true)

    clock.mockReturnValue(now + 119_000)
    expect(reader.hasTransfer(uploadRef)).toBe(true)
    let reassembled: Record<string, unknown> | undefined
    for (let i = 1; i < uploadFrames.length; i++) {
      reassembled = reader.accept(uploadFrames[i]!.value as Record<string, unknown>)
    }
    expect(reassembled).toEqual(upload)

    // A stalled upload still expires once it exceeds the 120s transfer window.
    clock.mockReturnValue(now + 120_000)
    const stalledFrames = dshRemoteOutboundPayloads(upload, 'stalled-upload')
    const stalledRef = String((stalledFrames[0]!.value as Record<string, unknown>).transfer_ref)
    expect(reader.accept(stalledFrames[0]!.value as Record<string, unknown>)).toBeUndefined()
    clock.mockReturnValue(now + 240_001)
    expect(reader.hasTransfer(stalledRef)).toBe(false)
  } finally {
    clock.mockRestore()
  }
})
