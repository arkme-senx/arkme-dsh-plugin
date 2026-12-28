import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { callArkme } from '../api.js'
import {
  extractDesktopTaskFormLinks,
  isValidDesktopTaskShareCode,
  type DesktopTaskFormLinkExtraction,
} from '../arko-task-link.js'
import { tr } from '../locale.js'
import type {
  DesktopPendingTaskLinkPreview,
  DesktopTaskConfirmationCard,
  DesktopTaskMeta,
  DesktopTaskSessionState,
  DesktopTaskSubmitResponse,
  FloatingChatTurn,
} from './floating-companion-helpers.js'

export interface UseDesktopTaskSessionOptions {
  accountKeyRef: MutableRefObject<string | undefined>
  draft: string
  setDraft: (next: string) => void
  isAuthenticated: boolean
  userId: number | undefined
  suppressed: boolean
  eligible: boolean
  pendingTaskMount?: { shareCode: string; nonce: number; fallbackUrl?: string } | undefined
  onTaskMountResult?: ((nonce: number, mounted: boolean, fallbackUrl?: string, reason?: string) => void) | undefined
  onMounted: () => void
  onFocusInput: () => void
}

export function useDesktopTaskSession({
  accountKeyRef,
  draft,
  setDraft,
  isAuthenticated,
  userId,
  suppressed,
  eligible,
  pendingTaskMount,
  onTaskMountResult,
  onMounted,
  onFocusInput,
}: UseDesktopTaskSessionOptions) {
  const [taskPhase, setTaskPhase] = useState<'unmounted' | 'loading' | 'mounted' | 'exiting' | 'error'>('unmounted')
  const [taskState, setTaskState] = useState<DesktopTaskSessionState | null>(null)
  const [taskTurns, setTaskTurns] = useState<FloatingChatTurn[]>([])
  const [taskSending, setTaskSending] = useState(false)
  const [taskError, setTaskError] = useState<string | null>(null)
  const [taskExpanded, setTaskExpanded] = useState(false)
  const [taskTogglingPrivacy, setTaskTogglingPrivacy] = useState(false)
  const [taskPreparingConfirm, setTaskPreparingConfirm] = useState(false)
  const [taskSubmitting, setTaskSubmitting] = useState(false)
  const [taskSaveToMemory, setTaskSaveToMemory] = useState(false)
  const [taskSubmitResult, setTaskSubmitResult] = useState<DesktopTaskSubmitResponse | null>(null)
  const [pendingLinkPreview, setPendingLinkPreview] = useState<DesktopPendingTaskLinkPreview | null>(null)
  const [taskNotice, setTaskNotice] = useState<string | null>(null)

  const mountEpochRef = useRef(0)
  const previewSeqRef = useRef(0)
  const taskTurnSeqRef = useRef(0)
  const taskSendingRef = useRef(false)
  const lastHandledMountNonceRef = useRef(0)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const desktopTaskAbortRef = useRef<AbortController | null>(null)
  const previewAbortRef = useRef<AbortController | null>(null)

  const abortActiveTask = useCallback(() => {
    desktopTaskAbortRef.current?.abort()
    desktopTaskAbortRef.current = null
    previewAbortRef.current?.abort()
    previewAbortRef.current = null
  }, [])

  const resetTaskState = useCallback(() => {
    abortActiveTask()
    mountEpochRef.current += 1
    previewSeqRef.current += 1
    taskSendingRef.current = false
    setTaskPhase('unmounted')
    setTaskState(null)
    setTaskTurns([])
    setTaskSending(false)
    setTaskError(null)
    setTaskExpanded(false)
    setTaskTogglingPrivacy(false)
    setTaskPreparingConfirm(false)
    setTaskSubmitting(false)
    setTaskSubmitResult(null)
    setPendingLinkPreview(null)
  }, [abortActiveTask])

  useEffect(() => {
    return () => {
      abortActiveTask()
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
      }
    }
  }, [abortActiveTask])

  const showDesktopTaskNotice = useCallback((msg: string) => {
    setTaskNotice(msg)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => {
      setTaskNotice(null)
      noticeTimerRef.current = null
    }, 3200)
  }, [])

  const loadDesktopPreviewMeta = useCallback(async (code: string, seq: number) => {
    const owner = accountKeyRef.current
    previewAbortRef.current?.abort()
    const controller = new AbortController()
    previewAbortRef.current = controller
    try {
      const meta = await callArkme<DesktopTaskMeta>('arko.task.session', {
        action: 'meta',
        shareCode: code,
        ...(userId ? { expectedUserId: userId } : {}),
      }, controller.signal)
      if (previewSeqRef.current !== seq || accountKeyRef.current !== owner || controller.signal.aborted) return
      setPendingLinkPreview(prev => prev && prev.selectedCode === code ? { ...prev, meta, loadingMeta: false, metaError: undefined } : prev)
    } catch (error) {
      if (previewSeqRef.current !== seq || accountKeyRef.current !== owner || controller.signal.aborted) return
      setPendingLinkPreview(prev => prev && prev.selectedCode === code ? {
        ...prev,
        meta: null,
        loadingMeta: false,
        metaError: error instanceof Error ? error.message : tr('未找到该表单或已暂停访问'),
      } : prev)
    } finally {
      if (previewAbortRef.current === controller) previewAbortRef.current = null
    }
  }, [accountKeyRef, userId])

  const openDesktopLinkPreview = useCallback((extracted: DesktopTaskFormLinkExtraction, rawDraft: string) => {
    if (extracted.links.length === 0) return
    const first = extracted.links[0]!.code
    const seq = ++previewSeqRef.current
    setPendingLinkPreview({
      links: extracted.links,
      selectedCode: first,
      hasExtraText: extracted.hasExtraText,
      rawDraft,
      meta: null,
      loadingMeta: true,
    })
    void loadDesktopPreviewMeta(first, seq)
  }, [loadDesktopPreviewMeta])

  const mountDesktopTaskByCode = useCallback(async (
    code: string,
    forceRestart = false,
    hostMount?: { nonce: number; fallbackUrl?: string },
  ) => {
    const trimmed = code.trim()
    if (!isValidDesktopTaskShareCode(trimmed) || !isAuthenticated) {
      if (hostMount) onTaskMountResult?.(hostMount.nonce, false, hostMount.fallbackUrl, '当前无法在浮窗中加载该表单')
      return
    }
    const owner = accountKeyRef.current
    const prev = taskState
    const prevShouldDefer = Boolean(
      prev &&
      (prev.instance.status === 'COLLECTING' || prev.instance.status === 'AWAITING_CONFIRM') &&
      (forceRestart || (prev.definition.share_code || '').trim() !== trimmed),
    )

    const epoch = ++mountEpochRef.current
    taskSendingRef.current = false
    setTaskSending(false)
    setTaskTogglingPrivacy(false)
    setTaskPreparingConfirm(false)
    setTaskSubmitting(false)
    setTaskPhase('loading')
    setTaskError(null)
    setTaskSubmitResult(null)
    setTaskExpanded(false)
    setPendingLinkPreview(null)
    onMounted()

    try {
      let state = await callArkme<DesktopTaskSessionState>('arko.task.session', {
        action: 'startByCode',
        shareCode: trimmed,
        ...(forceRestart ? { forceRestart: true } : {}),
        ...(userId ? { expectedUserId: userId } : {}),
      })
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) {
        if (hostMount) onTaskMountResult?.(hostMount.nonce, false, hostMount.fallbackUrl, '挂载已取消')
        return
      }
      if (state.resumed && (!state.messages || state.messages.length === 0)) {
        const detailed = await callArkme<DesktopTaskSessionState>('arko.task.session', {
          action: 'detail',
          instanceUid: state.instance.instance_uid,
          includeMessages: true,
          ...(userId ? { expectedUserId: userId } : {}),
        }).catch(() => state)
        if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) {
          if (hostMount) onTaskMountResult?.(hostMount.nonce, false, hostMount.fallbackUrl, '挂载已取消')
          return
        }
        state = { ...detailed, messages: detailed.messages && detailed.messages.length > 0 ? detailed.messages : state.messages }
      }
      if (prevShouldDefer && prev && prev.instance.instance_uid !== state.instance.instance_uid) {
        void (async () => {
          try {
            await callArkme('arko.task.session', {
              action: 'defer',
              instanceUid: prev.instance.instance_uid,
              expectedVersion: prev.instance.version,
              ...(userId ? { expectedUserId: userId } : {}),
            })
          } catch {
            try {
              const latestPrev = await callArkme<DesktopTaskSessionState>('arko.task.session', {
                action: 'detail',
                instanceUid: prev.instance.instance_uid,
                includeMessages: false,
                ...(userId ? { expectedUserId: userId } : {}),
              })
              if (latestPrev.instance.status === 'COLLECTING' || latestPrev.instance.status === 'AWAITING_CONFIRM') {
                await callArkme('arko.task.session', {
                  action: 'defer',
                  instanceUid: latestPrev.instance.instance_uid,
                  expectedVersion: latestPrev.instance.version,
                  ...(userId ? { expectedUserId: userId } : {}),
                })
              }
            } catch {
              if (accountKeyRef.current === owner) {
                showDesktopTaskNotice(tr('上一份表单草稿暂存未确认，可稍后通过原链接继续'))
              }
            }
          }
        })()
      }
      setTaskState(state)
      setTaskTurns((state.messages || []).map((m, idx) => ({
        id: m.message_id || `dt-${idx}-${m.role}`,
        role: m.role,
        content: m.content,
        status: 'completed',
      })))
      setTaskSaveToMemory(!state.definition.disable_memory_save && state.privacy_bar.respondent_mode !== 'host_isolated')
      setTaskPhase('mounted')
      setDraft('')
      if (hostMount) onTaskMountResult?.(hostMount.nonce, true, hostMount.fallbackUrl)
      onFocusInput()
    } catch (error) {
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) {
        if (hostMount) onTaskMountResult?.(hostMount.nonce, false, hostMount.fallbackUrl, '挂载已取消')
        return
      }
      const errMsg = error instanceof Error ? error.message : tr('加载任务表单失败，请稍后重试')
      setTaskPhase('error')
      setTaskError(errMsg)
      if (hostMount) onTaskMountResult?.(hostMount.nonce, false, hostMount.fallbackUrl, errMsg)
    }
  }, [accountKeyRef, isAuthenticated, onFocusInput, onMounted, onTaskMountResult, setDraft, showDesktopTaskNotice, taskState, userId])

  useEffect(() => {
    if (!pendingTaskMount?.shareCode || pendingTaskMount.nonce === lastHandledMountNonceRef.current) return
    lastHandledMountNonceRef.current = pendingTaskMount.nonce
    if (
      !isAuthenticated ||
      suppressed ||
      !eligible ||
      taskPhase === 'exiting' ||
      !isValidDesktopTaskShareCode(pendingTaskMount.shareCode)
    ) {
      onTaskMountResult?.(pendingTaskMount.nonce, false, pendingTaskMount.fallbackUrl, '当前浮窗不可挂载')
      return
    }
    void mountDesktopTaskByCode(pendingTaskMount.shareCode, false, {
      nonce: pendingTaskMount.nonce,
      ...(pendingTaskMount.fallbackUrl ? { fallbackUrl: pendingTaskMount.fallbackUrl } : {}),
    })
  }, [eligible, isAuthenticated, mountDesktopTaskByCode, onTaskMountResult, pendingTaskMount, suppressed, taskPhase])

  const handleExitDesktopTask = useCallback(async () => {
    const cur = taskState
    const isActiveDraft = Boolean(cur && (cur.instance.status === 'COLLECTING' || cur.instance.status === 'AWAITING_CONFIRM'))
    const exitEpoch = ++mountEpochRef.current
    const exitOwner = accountKeyRef.current
    desktopTaskAbortRef.current?.abort()
    desktopTaskAbortRef.current = null
    setTaskPhase('exiting')
    previewSeqRef.current += 1
    setPendingLinkPreview(null)
    taskSendingRef.current = false
    setTaskSending(false)
    setTaskTogglingPrivacy(false)
    setTaskPreparingConfirm(false)
    setTaskSubmitting(false)

    let deferSucceeded = true
    if (isActiveDraft && cur) {
      try {
        await callArkme('arko.task.session', {
          action: 'defer',
          instanceUid: cur.instance.instance_uid,
          expectedVersion: cur.instance.version,
          ...(userId ? { expectedUserId: userId } : {}),
        })
      } catch {
        try {
          const latest = await callArkme<DesktopTaskSessionState>('arko.task.session', {
            action: 'detail',
            instanceUid: cur.instance.instance_uid,
            includeMessages: false,
            ...(userId ? { expectedUserId: userId } : {}),
          })
          if (latest.instance.status === 'COLLECTING' || latest.instance.status === 'AWAITING_CONFIRM') {
            await callArkme('arko.task.session', {
              action: 'defer',
              instanceUid: latest.instance.instance_uid,
              expectedVersion: latest.instance.version,
              ...(userId ? { expectedUserId: userId } : {}),
            })
          }
        } catch {
          deferSucceeded = false
        }
      }
    }

    if (mountEpochRef.current !== exitEpoch || accountKeyRef.current !== exitOwner) return

    setTaskState(null)
    setTaskTurns([])
    setTaskError(null)
    setTaskExpanded(false)
    setTaskSubmitResult(null)
    setTaskPhase('unmounted')
    showDesktopTaskNotice(
      isActiveDraft
        ? deferSucceeded
          ? tr('已暂存草稿，恢复普通 Arko 对话')
          : tr('已返回普通 Arko 对话（草稿同步稍有延迟，可通过原链接恢复）')
        : tr('已退出表单模式，恢复普通 Arko 对话'),
    )
  }, [accountKeyRef, showDesktopTaskNotice, taskState, userId])

  const handleSendDesktopTaskTurn = useCallback(async (overrideText?: string) => {
    if (!taskState || taskPhase !== 'mounted') return
    if (
      taskSubmitResult ||
      ['COMPLETED', 'PENDING_REVIEW', 'REJECTED', 'ABORTED', 'EXPIRED'].includes(taskState.instance.status)
    ) {
      return
    }
    const content = (overrideText ?? draft).trim()
    if (!content || taskSendingRef.current) return

    const extracted = extractDesktopTaskFormLinks(content)
    const currentCode = (taskState.definition.share_code || '').trim()
    if (extracted.links.length > 0 && extracted.links.some(l => l.code !== currentCode)) {
      openDesktopLinkPreview(extracted, content)
      return
    }

    const epoch = mountEpochRef.current
    const owner = accountKeyRef.current
    const seq = ++taskTurnSeqRef.current
    const uId = `dtu-${Date.now()}-${seq}`
    const aId = `dta-${Date.now()}-${seq}`
    const controller = new AbortController()
    desktopTaskAbortRef.current = controller
    setDraft('')
    setTaskError(null)
    taskSendingRef.current = true
    setTaskSending(true)
    setTaskTurns(prev => [
      ...prev,
      { id: uId, role: 'user', content, status: 'completed' },
      { id: aId, role: 'assistant', content: '', status: 'streaming' },
    ])

    try {
      const res = await callArkme<{ text?: string; status?: string; errorMessage?: string }>('arko.task.session', {
        action: 'message',
        instanceUid: taskState.instance.instance_uid,
        text: content,
        waitMillis: 55_000,
        ...(userId ? { expectedUserId: userId } : {}),
      }, controller.signal)
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
      const needRecoverMessages = res.status === 'stream_timeout' || (res.status !== 'failed' && !(res.text || '').trim())
      const refreshed = await callArkme<DesktopTaskSessionState>('arko.task.session', {
        action: 'detail',
        instanceUid: taskState.instance.instance_uid,
        includeMessages: needRecoverMessages,
        ...(userId ? { expectedUserId: userId } : {}),
      }, controller.signal).catch(() => null)
      if (controller.signal.aborted) {
        if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
        setTaskTurns(prev => prev.map(item => item.id === aId ? {
          ...item,
          content: item.content || tr('已停止本次等待，可继续发送消息或返回普通对话。'),
          status: 'completed',
        } : item))
        return
      }
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
      if (refreshed) {
        setTaskState(prev => prev ? { ...refreshed, messages: refreshed.messages?.length ? refreshed.messages : prev.messages } : refreshed)
      }
      let resolvedText = (res.text || '').trim()
      if (!resolvedText && needRecoverMessages && refreshed?.messages?.length) {
        const lastMsg = refreshed.messages[refreshed.messages.length - 1]
        if (lastMsg && lastMsg.role === 'assistant' && lastMsg.content.trim()) {
          resolvedText = lastMsg.content.trim()
        }
      }
      const turnFailed = res.status === 'failed' || !resolvedText
      setTaskTurns(prev => prev.map(item => item.id === aId ? {
        ...item,
        content: resolvedText || item.content,
        status: turnFailed ? 'failed' : 'completed',
        errorMessage: turnFailed
          ? (res.errorMessage || tr('回复生成超时或中断，请稍后重试'))
          : res.errorMessage,
      } : item))
    } catch (error) {
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        setTaskTurns(prev => prev.map(item => item.id === aId ? {
          ...item,
          content: item.content || tr('已停止本次等待，可继续发送消息或返回普通对话。'),
          status: 'completed',
        } : item))
        return
      }
      setTaskTurns(prev => prev.map(item => item.id === aId ? {
        ...item,
        status: 'failed',
        errorMessage: error instanceof Error ? error.message : tr('发送失败，请稍后重试'),
      } : item))
    } finally {
      if (desktopTaskAbortRef.current === controller) {
        desktopTaskAbortRef.current = null
      }
      if (mountEpochRef.current === epoch && accountKeyRef.current === owner) {
        taskSendingRef.current = false
        setTaskSending(false)
      }
    }
  }, [accountKeyRef, draft, openDesktopLinkPreview, setDraft, taskPhase, taskState, taskSubmitResult, userId])

  const handleToggleDesktopPrivacy = useCallback(async () => {
    if (!taskState || taskTogglingPrivacy) return
    const epoch = mountEpochRef.current
    const owner = accountKeyRef.current
    const nextIsolate = taskState.privacy_bar.respondent_mode !== 'host_isolated'
    setTaskTogglingPrivacy(true)
    try {
      const updated = await callArkme<DesktopTaskSessionState>('arko.task.session', {
        action: 'privacyIsolate',
        instanceUid: taskState.instance.instance_uid,
        expectedVersion: taskState.instance.version,
        isolate: nextIsolate,
        ...(userId ? { expectedUserId: userId } : {}),
      })
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
      setTaskState(prev => prev ? { ...updated, messages: prev.messages } : updated)
      if (nextIsolate) setTaskSaveToMemory(false)
    } catch (error) {
      if (mountEpochRef.current === epoch && accountKeyRef.current === owner) {
        setTaskError(error instanceof Error ? error.message : tr('切换隐私模式失败'))
      }
    } finally {
      if (mountEpochRef.current === epoch && accountKeyRef.current === owner) setTaskTogglingPrivacy(false)
    }
  }, [accountKeyRef, taskState, taskTogglingPrivacy, userId])

  const handlePrepareDesktopConfirm = useCallback(async () => {
    if (!taskState || taskPreparingConfirm) return
    const epoch = mountEpochRef.current
    const owner = accountKeyRef.current
    setTaskPreparingConfirm(true)
    setTaskError(null)
    try {
      const res = await callArkme<{ state?: DesktopTaskSessionState; confirmation_card?: DesktopTaskConfirmationCard }>('arko.task.session', {
        action: 'confirmPrepare',
        instanceUid: taskState.instance.instance_uid,
        expectedVersion: taskState.instance.version,
        ...(userId ? { expectedUserId: userId } : {}),
      })
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
      const nextState = res.state || taskState
      const card = res.confirmation_card || nextState.pending_confirmation
      setTaskState(prev => ({
        ...nextState,
        messages: prev?.messages,
        pending_confirmation: card,
      }))
      setTaskSaveToMemory(!nextState.definition.disable_memory_save && nextState.privacy_bar.respondent_mode !== 'host_isolated')
    } catch (error) {
      if (mountEpochRef.current === epoch && accountKeyRef.current === owner) {
        setTaskError(error instanceof Error ? error.message : tr('生成确认卡失败，请先补齐必填信息'))
      }
    } finally {
      if (mountEpochRef.current === epoch && accountKeyRef.current === owner) setTaskPreparingConfirm(false)
    }
  }, [accountKeyRef, taskPreparingConfirm, taskState, userId])

  const handleSubmitDesktopConfirm = useCallback(async () => {
    if (!taskState?.pending_confirmation || taskSubmitting) return
    const epoch = mountEpochRef.current
    const owner = accountKeyRef.current
    const allowMem = !taskState.definition.disable_memory_save && taskState.privacy_bar.respondent_mode !== 'host_isolated' && taskSaveToMemory
    setTaskSubmitting(true)
    setTaskError(null)
    try {
      const res = await callArkme<DesktopTaskSubmitResponse>('arko.task.session', {
        action: 'confirmSubmit',
        instanceUid: taskState.instance.instance_uid,
        expectedVersion: taskState.instance.version,
        confirmHash: taskState.pending_confirmation.confirm_hash,
        saveToMemory: allowMem,
        ...(userId ? { expectedUserId: userId } : {}),
      })
      if (mountEpochRef.current !== epoch || accountKeyRef.current !== owner) return
      setTaskSubmitResult(res)
      setTaskState(prev => prev ? { ...prev, instance: res.instance, progress: res.progress, pending_confirmation: undefined } : prev)
    } catch (error) {
      if (mountEpochRef.current === epoch && accountKeyRef.current === owner) {
        setTaskError(error instanceof Error ? error.message : tr('提交失败，请重试'))
      }
    } finally {
      if (mountEpochRef.current === epoch && accountKeyRef.current === owner) setTaskSubmitting(false)
    }
  }, [accountKeyRef, taskSaveToMemory, taskState, taskSubmitting, userId])

  return {
    taskPhase,
    setTaskPhase,
    taskState,
    setTaskState,
    taskTurns,
    taskSending,
    taskError,
    setTaskError,
    taskExpanded,
    setTaskExpanded,
    taskTogglingPrivacy,
    taskPreparingConfirm,
    taskSubmitting,
    taskSaveToMemory,
    setTaskSaveToMemory,
    taskSubmitResult,
    pendingLinkPreview,
    setPendingLinkPreview,
    taskNotice,
    setTaskNotice,
    previewSeqRef,
    desktopTaskAbortRef,
    resetTaskState,
    abortActiveTask,
    loadDesktopPreviewMeta,
    openDesktopLinkPreview,
    mountDesktopTaskByCode,
    handleExitDesktopTask,
    handleSendDesktopTaskTurn,
    handleToggleDesktopPrivacy,
    handlePrepareDesktopConfirm,
    handleSubmitDesktopConfirm,
  }
}
