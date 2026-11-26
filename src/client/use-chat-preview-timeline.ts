import { tr } from './locale.js'
import { ArkmeClientError } from './api.js'
import { MAX_ACTIVE_TIMELINE_EVENTS, MAX_ACTIVE_TIMELINE_TOKENS } from './unified-timeline-window.js'
import { mergeUnifiedTimelineWindow } from '../unified-chat-timeline.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArkmeTimelinePage } from '../types.js'
import { conversationTimelineReadPort, type ConversationTimelineReadPort } from './conversation-timeline-read-port.js'
import { readConversationTimelineWindow, readInitialConversationCache, isTimelineTransportFailure, invalidatesTimelineAccess } from './conversation-timeline-refresh.js'

type TimelineLoadKind = 'initial' | 'older' | 'refresh'

/** Mount per account + stable conversation identity. A rotated access ref refreshes the same read window. */
export function useChatPreviewTimeline(sourceRef: string, changeRevision: number, port: ConversationTimelineReadPort = conversationTimelineReadPort, restricted = false) {
  const [page, setPage] = useState<ArkmeTimelinePage>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false)
  const [reconnectRevision, setReconnectRevision] = useState(0)
  const appliedReconnect = useRef(0)
  const [loadedRevision, setLoadedRevision] = useState(changeRevision)
  const revision = useRef(changeRevision)
  revision.current = changeRevision
  const currentPage = useRef<ArkmeTimelinePage>()
  const request = useRef<AbortController>()
  const failedLoadKind = useRef<TimelineLoadKind>('initial')

  const load = useCallback(async (intent: TimelineLoadKind) => {
    if (restricted || request.current !== undefined && !request.current.signal.aborted) return
    let previous = currentPage.current
    if (intent === 'older' && (!previous?.hasMore || previous.nextCursor === undefined)) return
    const controller = new AbortController()
    request.current = controller
    failedLoadKind.current = intent
    const startedRevision = revision.current
    const disconnected = typeof navigator !== 'undefined' && navigator.onLine === false
    setLoading(true)
    setError('')
    const timer = setTimeout(() => {
      if (request.current !== controller) return
      controller.abort()
      setLoading(false)
      setError('消息加载超时，请重试')
    }, 15_000)
    controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    try {
      let deferredLocal = false
      if (intent === 'initial' && previous === undefined && port.readLocal) {
        try {
          const local = await readInitialConversationCache(signal => port.readLocal!(sourceRef, signal), controller.signal, disconnected)
          controller.signal.throwIfAborted()
          if (local?.unified) { previous = local; currentPage.current = local; setPage(local) }
          deferredLocal = local === undefined
        } catch (caught) {
          controller.signal.throwIfAborted()
          if (disconnected || invalidatesTimelineAccess(caught)) throw caught
        }
      }
      let cursor = intent === 'older' ? previous?.nextCursor : undefined
      if (disconnected) {
        if (!previous) throw new Error(tr('本机没有已保存的聊天记录，联网后重试'))
        if (intent !== 'older') { setLoadedRevision(startedRevision); return }
        if (!cursor?.unified) throw new Error(tr('本机没有已保存的更早消息，联网后重试'))
        cursor = { unified: { ...cursor.unified, cacheOnly: true } }
      }
      const refreshWindow = intent !== 'older' && previous !== undefined && (previous.unified !== undefined || previous.items.length > 0)
      const read = () => refreshWindow
        ? readConversationTimelineWindow(previous!,
          next => port.readPage(sourceRef, next, controller.signal), controller.signal)
        : port.readPage(sourceRef, cursor, controller.signal)
      let rebuilt = false
      let result: ArkmeTimelinePage
      try { result = await read() } catch (caught) {
        if (deferredLocal && port.readLocal && isTimelineTransportFailure(caught)) {
          result = await port.readLocal(sourceRef, controller.signal)
        } else {
          if (disconnected || !(caught instanceof ArkmeClientError) || caught.body.code !== 'chat-timeline-window-invalid') throw caught
          result = await port.readPage(sourceRef, undefined, controller.signal)
          rebuilt = true
        }
      }
      if (controller.signal.aborted || request.current !== controller) return
      if (!result.unified && !refreshWindow && result.hasMore && (result.nextCursor?.beforeSequence === undefined
        || result.nextCursor.beforeSequence <= 0
        || cursor?.beforeSequence !== undefined && result.nextCursor.beforeSequence >= cursor.beforeSequence)) {
        throw new Error('消息分页暂不可继续，请重试')
      }
      const items = new Map((intent === 'older' ? previous?.items ?? [] : []).map(item => [item.itemUid, item]))
      for (const item of result.items) items.set(item.itemUid, item)
      const next: ArkmeTimelinePage = {
        ...result,
        // Refresh replaces content in the loaded window; the older-page boundary is unchanged.
        ...(refreshWindow && !rebuilt && !result.unified ? { hasMore: previous!.hasMore, nextCursor: previous!.nextCursor } : {}),
        items: [...items.values()].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || a.sendAtMillis - b.sendAtMillis || a.itemUid.localeCompare(b.itemUid)),
      }
      if (result.unified) {
        next.unified = intent === 'older' && !rebuilt ? mergeUnifiedTimelineWindow(previous?.unified, result.unified, 'older') : result.unified
        if (next.unified.events.length > MAX_ACTIVE_TIMELINE_EVENTS || next.unified.windowTokens.length > MAX_ACTIVE_TIMELINE_TOKENS) throw new Error('已加载历史较多，请重新打开预览')
        next.items = next.unified.events.flatMap(event => event.kind === 'message' ? [event.item] : [])
      }
      currentPage.current = next
      setPage(next)
      if (intent !== 'older') setLoadedRevision(startedRevision)
    } catch (caught) {
      if (controller.signal.aborted || request.current !== controller) return
      if (invalidatesTimelineAccess(caught)) {
        currentPage.current = undefined
        setPage(undefined)
      }
      setError(disconnected && caught instanceof ArkmeClientError && caught.body.code === 'chat-timeline-cache-miss'
        ? tr(intent === 'older' ? '本机没有已保存的更早消息，联网后重试' : '本机没有已保存的聊天记录，联网后重试')
        : caught instanceof Error ? caught.message : '消息加载失败，请重试')
    } finally {
      clearTimeout(timer)
      if (request.current === controller) { request.current = undefined; setLoading(false) }
    }
  }, [port, sourceRef, restricted])

  useEffect(() => {
    if (restricted) {
      currentPage.current = undefined
      setPage(undefined)
      setLoading(false)
      return
    }
    void load(currentPage.current === undefined ? 'initial' : 'refresh')
    return () => { request.current?.abort(); request.current = undefined }
  }, [load, restricted])

  useEffect(() => {
    const onOffline = () => setOffline(true)
    const onOnline = () => { setOffline(false); setReconnectRevision(value => value + 1) }
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => { window.removeEventListener('offline', onOffline); window.removeEventListener('online', onOnline) }
  }, [])

  useEffect(() => {
    if (offline || restricted || loading || request.current) return
    const reconnected = reconnectRevision !== appliedReconnect.current
    if (!reconnected && (error !== '' || changeRevision === loadedRevision)) return
    appliedReconnect.current = reconnectRevision
    void load(currentPage.current ? 'refresh' : 'initial')
  }, [offline, restricted, loading, load, reconnectRevision, changeRevision, loadedRevision, error])

  return { page: restricted ? undefined : page, loading: !restricted && loading,
    error: restricted ? tr('你已无权查看此会话') : error, offline,
    loadMore: () => load('older'), retry: () => load(failedLoadKind.current) }
}
