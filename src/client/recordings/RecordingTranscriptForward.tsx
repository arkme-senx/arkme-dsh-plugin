// PARITY_SPEC: docs/feature-parity/unified-forward-target-directory.md (跨端对齐必读：统一转发目标目录、个人 Bot 规则与防漂移红线)
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { tr, useArkmeLocale } from '../locale.js'
import { arkmeTheme as colors } from '../arkme-theme.js'
import { callArkme } from '../api.js'
import { arkmeAuthStore } from '../auth-store.js'
import { UnifiedForwardDialog, type UnifiedForwardAttempt } from '../UnifiedForwardDialog.js'
import { forwardTargetKey } from '../unified-forward-targets.js'
import { recordingForwardTargetKey, type RecordingForwardAttempt } from './recording-forward-attempt.js'
import { RecordingDesktopIcon } from './RecordingDesktopIcon.js'
import { RecordingTranscriptButton } from './RecordingTranscriptButton.js'

function unifiedKeyToRecordingKey(key: string): string {
  if (key === 'self') return 'send_to_self'
  const colon = key.indexOf(':')
  return colon >= 0 ? key.slice(colon + 1) : key
}

export function RecordingTranscriptForward({ attempt, onClose, onComplete, maxCommentLength = 20_000 }: {
  attempt: RecordingForwardAttempt; onClose(): void; onComplete(message: string): void; maxCommentLength?: number
}) {
  useArkmeLocale()
  const accountKey = useSyncExternalStore(arkmeAuthStore.subscribe, () => {
    const auth = arkmeAuthStore.getSnapshot().auth
    return auth?.status === 'authenticated' && auth.userId !== undefined
      ? `${auth.environment}:${String(auth.userId)}`
      : ''
  })
  const [capability, setCapability] = useState<{ supported: boolean } | { error: string }>()
  const capabilityController = useRef<AbortController>()
  const warningsRef = useRef<Map<string, string>>(new Map())
  const recordSupported = capability !== undefined && 'supported' in capability && capability.supported

  const checkCapability = async () => {
    capabilityController.current?.abort()
    const request = new AbortController()
    capabilityController.current = request
    setCapability(undefined)
    try {
      const value = await callArkme<{ recordTargetsSupported: boolean }>('recordings.forward.capabilities', {}, request.signal)
      if (!request.signal.aborted) setCapability({ supported: value.recordTargetsSupported })
    } catch {
      if (!request.signal.aborted) setCapability({ error: '未能确认自己和主题的转发能力，联系人和群聊仍可使用' })
    }
  }

  useEffect(() => {
    void checkCapability()
    return () => { capabilityController.current?.abort() }
  }, [])

  const delivery = useMemo<UnifiedForwardAttempt>(() => {
    const attempted = new Set<string>()
    return {
      get commentText() { return attempt.commentText },
      hasAttempt: key => {
        const recKey = unifiedKeyToRecordingKey(key)
        return attempted.has(key) || (recKey !== '' && attempt.hasSent(recKey))
      },
      hasSent: key => {
        const recKey = unifiedKeyToRecordingKey(key)
        return recKey !== '' && attempt.hasSent(recKey)
      },
      async send(target, comment, signal) {
        if (target.kind !== 'source') throw new Error('录音暂不支持转发到团队会话')
        const unifiedKey = forwardTargetKey(target)
        const recKey = recordingForwardTargetKey(target.source)
        if (recKey === '') throw new Error('该转发对象缺少稳定标识，请刷新列表后重试')
        attempted.add(unifiedKey)
        let lastMessage = ''
        const summary = await attempt.send([target.source], comment, signal, (_key, message) => {
          lastMessage = message
        })
        if (!attempt.hasSent(recKey)) {
          throw new Error(lastMessage || '转发结果未确认，请重试确认')
        }
        if (summary !== undefined && summary !== '' && summary !== '转发成功') {
          warningsRef.current.set(recKey, summary)
        }
        return {
          sourceRef: target.source.sourceRef,
          itemUid: recKey || target.source.sourceRef,
          status: 1,
          localState: 'synced',
        }
      },
    }
  }, [attempt])

  const capabilities = useMemo(() => ({
    allowSelfAndTopics: recordSupported,
    allowTeamConversations: false,
  }), [recordSupported])

  const headerNotice = capability === undefined
    ? <small role="status" style={{ margin: '0 18px 8px', color: colors.secondary }}>{tr('正在检查自己和主题转发能力…')}</small>
    : 'error' in capability
      ? <small role="alert" style={{ margin: '0 18px 8px', color: colors.danger }}>{capability.error}<RecordingTranscriptButton aria-label={tr('重新检查转发能力')} onClick={() => { void checkCapability() }}>{tr('重试')}</RecordingTranscriptButton></small>
      : !capability.supported
        ? <small role="status" style={{ margin: '0 18px 8px', color: colors.secondary }}>{tr('服务端暂不支持向自己或主题转发录音')}</small>
        : undefined

  const firstItem = attempt.items[0]
  const previewTitle = `${tr('录音片段（')}${attempt.items.length}）`
  const previewSubtitle = firstItem ? `${firstItem.speakerProvisional === true ? tr('待识别') : firstItem.speakerLabel}：${firstItem.text}` : ''
  const previewContent = <div aria-label={tr('录音转发预览')} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 34, fontSize: 12 }}>
    <RecordingDesktopIcon name="forward" size={18} />
    <div style={{ minWidth: 0, flex: 1 }}>
      <div>{previewTitle}</div>
      <div style={{ color: colors.tertiary, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{previewSubtitle}</div>
    </div>
  </div>

  if (accountKey === '') return null

  return <UnifiedForwardDialog
    fixed
    accountKey={accountKey}
    attempt={delivery}
    capabilities={capabilities}
    preflightSelection={false}
    previewTitle={previewTitle}
    previewSubtitle={previewSubtitle}
    previewContent={previewContent}
    headerNotice={headerNotice}
    maxCommentLength={maxCommentLength}
    submitLabel="发送录音"
    busySubmitLabel="正在转发"
    onClose={onClose}
    onComplete={targets => {
      const warnings = targets.flatMap(target => {
        if (target.kind !== 'source') return []
        const warning = warningsRef.current.get(recordingForwardTargetKey(target.source))
        return warning ? [warning] : []
      })
      onComplete(warnings.join('；') || '转发成功')
    }}
  />
}
