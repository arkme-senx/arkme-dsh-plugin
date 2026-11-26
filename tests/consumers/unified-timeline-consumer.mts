import { ArkmeClientError, createArkmeSdk, type ArkmeUnifiedTimelineQuery, type ArkmeUnifiedTimelineWindow } from '@senguoyun/dsh-arkme/sdk'
const lifecycle = new AbortController()
let supported = true
let readPending = true
const calls: string[] = []
const window: ArkmeUnifiedTimelineWindow = { protocolVersion: 2, events: [], sources: [], complete: false,
  windowTokens: ['opaque'], hasMore: false, olderHasMore: false, newerHasMore: false }
const sdk = createArkmeSdk({ fetchImpl: async (_url, init) => {
  init?.signal?.throwIfAborted()
  const { operation, params } = JSON.parse(String(init?.body))
  calls.push(operation)
  if (operation === 'source.timeline' && params.cursor.unified.mode !== 'refresh') throw new Error('query lost')
  if (operation === 'source.mark-read') {
    if (params.sourceRef !== 'source' || params.readSequence !== 7) throw new Error('Read intent changed')
    const value = { sourceRef: 'source', effectiveReadSequence: 7, latestSequence: 9, unreadCount: 2 }
    return Response.json(readPending
      ? { ok: false, error: { code: 'source-read-pending', message: 'Saved for reconnect', retryable: true } }
      : { ok: true, value }, { status: readPending ? 503 : 200 })
  }
  return new Response(JSON.stringify({ ok: true, value: operation === 'provider.capabilities'
    ? { contractVersion: 1, features: supported ? { unifiedChatTimeline: true, durableChatTimeline: true, durableChatReadCursor: true, worldRecordRead: true } : {} }
    : operation === 'world.record.read' ? { recordRef: params.recordRef, textContent: 'public note' } : { source: { sourceRef: 'source' }, items: [], unified: window, hasMore: false } }))
} })
const query: ArkmeUnifiedTimelineQuery = { mode: 'refresh', windowTokens: ['opaque'], reconcile: true }
const result = await sdk.readChatTimeline('source', query, lifecycle.signal)
if (result.unified?.protocolVersion !== 2 || result.unified.complete) throw new Error('partial window lost')
const detail = await sdk.readWorldRecord('opaque-world-ref')
if (detail.textContent !== 'public note') throw new Error('world detail lost')
try {
  await sdk.markSourceRead('source', 7, lifecycle.signal)
  throw new Error('Deferred intent returned a confirmed receipt')
} catch (error) {
  if (!(error instanceof ArkmeClientError) || error.body.code !== 'source-read-pending') throw error
}
readPending = false
const confirmed = await sdk.markSourceRead('source', 7, lifecycle.signal)
if (confirmed.effectiveReadSequence !== 7 || confirmed.unreadCount !== 2) throw new Error('Wrong read acknowledgement')
supported = false
try {
  await sdk.markSourceRead('source', 7, lifecycle.signal)
  throw new Error('Unsupported read cursor was submitted')
} catch (error) {
  if (!(error instanceof ArkmeClientError) || error.body.code !== 'CAPABILITY_UNSUPPORTED') throw error
}
if (calls.filter(call => call === 'source.mark-read').length !== 2) throw new Error('Unexpected read acknowledgement replay')
try { await sdk.readChatTimeline('source', query); throw new Error('unsupported accepted') }
catch (error) { if (!(error instanceof Error) || error.message === 'unsupported accepted') throw error }
if (calls.filter(call => call === 'source.timeline').length !== 1) throw new Error('unsupported host queried')
lifecycle.abort()
try { await sdk.readChatTimeline('source', query, lifecycle.signal); throw new Error('abort ignored') }
catch (error) { if (error instanceof Error && error.message === 'abort ignored') throw error }
console.log('external unified timeline SDK consumer: passed')
