import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArkmeRecordingDaySearchCandidate, ArkmeRecordingSearchIdentity, ArkmeRecordingTranscriptLocation, ArkmeRecordingWindow } from '../../types.js'
import { ArkmeClientError, callArkme } from '../api.js'
import { withArkmeReadDeadline } from '../read-deadline.js'
import { recordingSearchTargetHash } from './recording-search-target.js'
import { findRecordingTranscriptMatches } from './recording-transcript-search.js'

type LocationRequest = { dateStamp: number; startAtMillis: number; window?: ArkmeRecordingWindow } & (
  { target: ArkmeRecordingSearchIdentity } | { identityHash: string; query?: string }
)
type LocationState = { kind: 'loading' | 'missing' | 'unsupported' }
  | { kind: 'ready'; value: ArkmeRecordingTranscriptLocation }
  | { kind: 'error'; message: string }

export type RecordingLocationProbeOutcome =
  | { status: 'ready'; value: ArkmeRecordingTranscriptLocation; token: number }
  | { status: 'missing'; token: number }
  | { status: 'aborted' }
  | { status: 'error'; message: string }

export function useRecordingTranscriptLocation(scope: string) {
  const [result, setResult] = useState<{ scope: string; state: LocationState }>()
  const active = useRef<AbortController>()
  const lastRequest = useRef<LocationRequest>()
  const lastResolvedHash = useRef<{ request: LocationRequest; identityHash: string }>()
  const requestTokenRef = useRef(0)
  const currentScope = useRef(scope)
  currentScope.current = scope
  const clear = useCallback(() => {
    requestTokenRef.current += 1
    active.current?.abort()
    active.current = undefined
    lastRequest.current = undefined
    lastResolvedHash.current = undefined
    setResult(undefined)
  }, [])
  useEffect(() => () => {
    requestTokenRef.current += 1
    active.current?.abort()
  }, [scope])

  const locate = useCallback(async (request: LocationRequest) => {
    active.current?.abort()
    const controller = new AbortController()
    const requestScope = currentScope.current
    const token = ++requestTokenRef.current
    active.current = controller
    lastRequest.current = request
    const publish = (state: LocationState) => {
      if (!controller.signal.aborted && currentScope.current === requestScope && requestTokenRef.current === token) {
        setResult({ scope: requestScope, state })
      }
    }
    publish({ kind: 'loading' })
    try {
      const identityHash = 'target' in request ? await recordingSearchTargetHash(request.target) : request.identityHash
      if (lastRequest.current === request) {
        lastResolvedHash.current = { request, identityHash }
      }
      const version = 'target' in request ? request.target.transcriptVersion : undefined
      const { dateStamp, startAtMillis } = request
      const value = await withArkmeReadDeadline(signal => callArkme<ArkmeRecordingTranscriptLocation | null>('recordings.transcript.locate', {
        dateStamp, startAtMillis, identityHash, ...(version ? { version } : {}),
        ...(request.window ? { window: request.window } : {}),
      }, signal), controller.signal)
      const query = 'query' in request ? request.query : undefined
      const matches = !query || value && findRecordingTranscriptMatches(value.items.filter(item => item.itemId === value.focusItemId), query).length > 0
      publish(value && matches ? { kind: 'ready', value } : { kind: 'missing' })
    } catch (error) {
      if (error instanceof ArkmeClientError && error.body.code === 'operation-unknown') publish({ kind: 'unsupported' })
      else publish({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }, [])

  /**
   * Re-verifies the currently located sentence in the background without discarding the
   * displayed excerpt or mutating state on transient failures. Omits the prior search
   * version so updates/appends in the same session resolve cleanly while deleted/moved
   * rows explicitly report `{ status: 'missing' }`.
   */
  const probeCurrent = useCallback(async (signal?: AbortSignal): Promise<RecordingLocationProbeOutcome> => {
    const request = lastRequest.current
    const requestScope = currentScope.current
    const token = requestTokenRef.current
    if (!request || signal?.aborted) return { status: 'aborted' }
    try {
      const cachedHash = lastResolvedHash.current?.request === request ? lastResolvedHash.current.identityHash : undefined
      const identityHash = cachedHash ?? ('target' in request ? await recordingSearchTargetHash(request.target) : request.identityHash)
      if (!cachedHash && lastRequest.current === request) {
        lastResolvedHash.current = { request, identityHash }
      }
      if (signal?.aborted || currentScope.current !== requestScope || requestTokenRef.current !== token) {
        return { status: 'aborted' }
      }
      const { dateStamp, startAtMillis } = request
      const value = await withArkmeReadDeadline(readSignal => callArkme<ArkmeRecordingTranscriptLocation | null>('recordings.transcript.locate', {
        dateStamp, startAtMillis, identityHash,
        ...(request.window ? { window: request.window } : {}),
      }, readSignal), signal)
      if (signal?.aborted || currentScope.current !== requestScope || requestTokenRef.current !== token) {
        return { status: 'aborted' }
      }
      const query = 'query' in request ? request.query : undefined
      const matches = !query || value && findRecordingTranscriptMatches(value.items.filter(item => item.itemId === value.focusItemId), query).length > 0
      return value && matches ? { status: 'ready', value, token } : { status: 'missing', token }
    } catch (error) {
      if (signal?.aborted || currentScope.current !== requestScope || requestTokenRef.current !== token) {
        return { status: 'aborted' }
      }
      return { status: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  }, [])

  const commitRefresh = useCallback((
    token: number,
    state: { kind: 'ready'; value: ArkmeRecordingTranscriptLocation } | { kind: 'missing' },
    beforePublish?: () => void,
  ): boolean => {
    if (requestTokenRef.current !== token) return false
    if (state.kind === 'ready') beforePublish?.()
    setResult({ scope: currentScope.current, state })
    return true
  }, [])

  return { state: result?.scope === scope ? result.state : undefined, locate, probeCurrent, commitRefresh, clear,
    clearCandidate: () => { if (lastRequest.current && 'identityHash' in lastRequest.current) clear() },
    retry: () => { if (lastRequest.current) void locate(lastRequest.current) } }
}

const emptyCandidates: readonly ArkmeRecordingDaySearchCandidate[] = []
export function useRecordingDaySearchCandidates(scope: string, dateStamp: number, query: string, enabled: boolean) {
  const [result, setResult] = useState<{ scope: string; query: string; items: ArkmeRecordingDaySearchCandidate[] }>()
  useEffect(() => {
    if (!enabled || !query) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void withArkmeReadDeadline(signal => callArkme<ArkmeRecordingDaySearchCandidate[]>('recordings.transcript.search', { dateStamp, query }, signal), controller.signal)
        .then(items => { if (!controller.signal.aborted && Array.isArray(items)) setResult({ scope, query, items }) })
        .catch(() => { /* Continue matching the day document if the search service is unavailable. */ })
    }, 450)
    return () => { clearTimeout(timer); controller.abort() }
  }, [scope, dateStamp, query, enabled])
  return enabled && result?.scope === scope && result.query === query ? result.items : emptyCandidates
}
