import { enrichRecordingUploadAddress } from './recordings/recording-upload-address.js'
import { RecordingSnapshotOutbox, captureRecordingUploadLocation } from './recordings/recording-snapshot-outbox.js'
import { groupInteractionTrace } from '../group-interaction-diagnostics.js'
export { connectRealtimeDictation } from '../realtime-dictation-client.js'
import type { RecordingImportBatch } from '../recording-workflow-contract.js'
import { arkmeAuthStore } from './auth-store.js'
import { ArkmeClientError } from '../sdk/index.js'
import type { TeamAppOperation } from '../team-app-contract.js'
import type { RecordAppOperation } from '../record-app-contract.js'
import { conversationWindowBridge, conversationWindowRequested } from './conversation-window.js'
import { callArkme as callProvider } from '../sdk/index.js'
import type { PublicRecordingImportCurrentItem, PublicRecordingImportJob } from '../recording-import-shared.js'
import type { ArkmePluginOperation, ArkmePluginResponse, ArkmeTimelineCursor } from '../types.js'
import { backgroundUiReads, supportsBackgroundRead } from './background-read.js'
import { socialWriteAction } from './social-write-policy.js'

export { ArkmeClientError } from '../sdk/index.js'

export type RecordingImportSnapshot = PublicRecordingImportCurrentItem

export interface RecordingImportUploadProgress {
  uploadedBytes: number
  totalBytes: number
}

export interface RecordingImportUploadOptions {
  recordingDevice?: import('../recording-snapshot.js').RecordingDevice
  clientTaskId?: string
  batch?: RecordingImportBatch
  timeZone?: string
  signal?: AbortSignal
  onProgress?: (progress: RecordingImportUploadProgress) => void
  /** Retained only for retrying queue entries created by older clients. */
  strategy?: import('../recording-strategy-contract.js').RecordingStrategy
  /** Manual microphone capture is 1; ordinary file/directory import defaults to 3. */
  recordingKind?: 1 | 3
  /** Optional short source note for manually imported audio (max 40 chars). */
  sourceTag?: string
}

function recordingImportMime(file: File): string {
  if (file.type !== '') return file.type
  const extension = file.name.toLowerCase().split('.').at(-1)
  return extension === 'wav' ? 'audio/wav' : extension === 'mp3' ? 'audio/mpeg' : extension === 'm4a' ? 'audio/mp4' : ''
}

export async function uploadArkmeRecording(
  importPath: string,
  file: File,
  startAtMillis: number,
  belongUserId: number,
  options: RecordingImportUploadOptions = {},
): Promise<PublicRecordingImportJob> {
  return await new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    let settled = false
    const cleanup = () => { options.signal?.removeEventListener('abort', abort) }
    const finish = (operation: () => void) => {
      if (settled) return
      settled = true
      cleanup()
      operation()
    }
    const abort = () => {
      request.abort()
      const error = new Error('录音导入已取消')
      error.name = 'AbortError'
      finish(() => { reject(error) })
    }
    if (options.signal?.aborted === true) {
      abort()
      return
    }
    request.open('POST', importPath)
    request.setRequestHeader('Content-Type', recordingImportMime(file))
    request.setRequestHeader('X-Arkme-File-Name', encodeURIComponent(file.name))
    request.setRequestHeader('X-Arkme-Start-At', String(startAtMillis))
    request.setRequestHeader('X-Arkme-Belong-User', String(belongUserId))
    request.setRequestHeader('X-Arkme-Recording-Kind', String(options.recordingKind ?? 3))
    if (options.strategy) request.setRequestHeader('X-Arkme-Recording-Strategy', options.strategy)
    if (options.clientTaskId) request.setRequestHeader('X-Arkme-Import-Task', options.clientTaskId)
    if (options.batch || options.timeZone) request.setRequestHeader('X-Arkme-Import-Batch', encodeURIComponent(JSON.stringify(options.batch ?? { kind: 'archive-time-zone-v1', timeZone: options.timeZone })))
    if (options.sourceTag) request.setRequestHeader('X-Arkme-Source-Tag', encodeURIComponent(options.sourceTag))
    request.upload.onprogress = event => {
      options.onProgress?.({
        uploadedBytes: Math.max(0, Math.min(file.size, Math.trunc(event.loaded))),
        totalBytes: file.size,
      })
    }
    request.onerror = () => { finish(() => { reject(new Error('录音导入失败')) }) }
    request.onabort = () => {
      const error = new Error('录音导入已取消')
      error.name = 'AbortError'
      finish(() => { reject(error) })
    }
    request.onload = () => {
      let payload: { ok: boolean; value?: PublicRecordingImportJob; error?: { message?: string } }
      try {
        payload = JSON.parse(request.responseText) as typeof payload
      } catch {
        finish(() => { reject(new Error('录音导入失败')) })
        return
      }
      if (request.status < 200 || request.status >= 300 || !payload.ok || payload.value === undefined) {
        finish(() => { reject(new Error(payload.error?.message || '录音导入失败')) })
        return
      }
      options.onProgress?.({ uploadedBytes: file.size, totalBytes: file.size })
      finish(() => { resolve(payload.value!) })
    }
    options.signal?.addEventListener('abort', abort, { once: true })
    options.onProgress?.({ uploadedBytes: 0, totalBytes: file.size })
    const auth = arkmeAuthStore.getSnapshot().auth
    const accountKey = auth?.status === 'authenticated' && (belongUserId === 0 || auth.userId === belongUserId) ? `${auth.environment}:${auth.userId}` : undefined
    const snapshotKey = options.clientTaskId ?? `${file.name}:${file.size}:${startAtMillis}`
    const outbox = accountKey ? recordingSnapshotOutbox() : undefined
    if (accountKey) outbox?.begin(snapshotKey, accountKey, options.recordingDevice)
    const originalLoad = request.onload
    request.onload = event => {
      originalLoad?.call(request, event)
      if (accountKey && request.status >= 200 && request.status < 300) {
        try { const payload = JSON.parse(request.responseText); if (payload.ok && payload.value?.importRef) outbox?.accepted(snapshotKey, accountKey, payload.value.importRef) } catch { /* Audio response owns its errors. */ }
      }
    }
    request.send(file)
  })
}

/** Check durable Host receipt before reading or re-uploading a restored source. */
export async function lookupArkmeRecordingImport(importPath: string, taskId: string, signal: AbortSignal): Promise<PublicRecordingImportJob | null> {
  const response = await fetch(importPath, { method: 'POST', signal, headers: {
    'X-Arkme-Import-Lookup': '1', 'X-Arkme-Import-Task': taskId,
  } })
  const result = await response.json() as { ok: boolean; value: PublicRecordingImportJob | null; error?: { message?: string } }
  if (!response.ok || !result.ok) throw new Error(result.error?.message ?? '导入状态核对失败，请重试')
  if (result.value?.importRef) {
    const auth = arkmeAuthStore.getSnapshot().auth
    if (auth?.status === 'authenticated') recordingSnapshotOutbox()?.accepted(taskId, `${auth.environment}:${auth.userId}`, result.value.importRef)
  }
  return result.value
}

type ArkmeUiOperation = ArkmePluginOperation | TeamAppOperation | RecordAppOperation
  | 'recordings.ai-deletion.settings'
  | 'dictation.transcribe'
  | 'emoji.recent.list'
  | 'conversation.viewport.read'
  | 'conversation.viewport.write'
  | 'emoji.recent.record'
  | 'topic.candidates'
  | 'source.members.presence'
  | 'provider.instance'
  | 'link.metadata'
  | 'share.preview'
  | 'docs.open'
  | 'docs.link.preview'
  | 'docs.notifications.summary'
  | 'docs.notifications.list'
  | 'docs.notifications.mark-read'
  | 'directory.list'
  | 'private-interaction.summary'
  | 'private-interaction.query'
  | 'directory.contact.profile'
  | 'directory.contact.remark.update'
  | 'directory.contact.world'
  | 'directory.contact.open-chat'
  | 'directory.group.open-chat'
  | 'directory.bot.open-chat'
  | 'bots.manage.profile'
  | 'bots.manage.update'
  | 'bots.manage.reveal-token'
  | 'bots.manage.delete'
  | 'bots.private-chat.notification.status'
  | 'bots.private-chat.notification.update'
  | 'unmarked-speakers.options'
  | 'unmarked-speakers.retry-inference'
  | 'unmarked-speakers.segments'
  | 'unmarked-speakers.mark'
  | 'voiceprint.status'
  | 'voiceprint.grants'
  | 'voiceprint.people'
  | 'voiceprint.person'
  | 'voiceprint.person.voiceprints'
  | 'voiceprint.person.invite'
  | 'voiceprint.invite'
  | 'voiceprint.revoke'
  | 'voiceprint.restore'
  | 'dsh-beta-community.entry-state'
  | 'dsh-beta-community.join'
  | 'calendar.buckets'
  | 'calendar.activity'
  | 'calendar.records'
  | 'recordings.history'
  | 'recordings.presence'
  | 'recordings.presence.capture'
  | 'recordings.calendar'
  | 'recordings.totals.index'
  | 'recordings.totals.bucket'
  | 'recordings.totals.day'
  | 'recordings.day.review'
  | 'recordings.day.overview'
  | 'recordings.day'
  | 'recordings.watch'
  | 'recordings.delivery.page'
  | 'recordings.cache.read'
  | 'recordings.cache.calendar'
  | 'recordings.cache.surface-state'
  | 'recordings.transcript.versions'
  | 'recordings.transcript.page'
  | 'recordings.transcript.seek'
  | 'recordings.transcript.locate'
  | 'recordings.transcript.context'
  | 'recordings.transcript.search'
  | 'recordings.compare'
  | 'recordings.compare.start'
  | 'recordings.strategies'
  | 'recordings.strategies.start'
  | 'recordings.strategies.preference.set'
  | 'recordings.forward.capabilities'
  | 'recordings.copy-link'
  | 'recordings.forward'
  | 'recordings.summary-model-config'
  | 'recordings.summary-model-config.set'
  | 'recordings.generate'
  | 'recordings.import.list'
  | 'recordings.import.history'
  | 'recordings.workflow'
  | 'recordings.import.preflight'
  | 'recordings.import.strategies.register'
  | 'recordings.import.source-tags.register'
  | 'recordings.import.tasks.register'
  | 'recordings.import.tasks.cancel'
  | 'recordings.import.tasks.fail'
  | 'recordings.import.status'
  | 'recordings.import.retry'
  | 'recordings.import.cancel'
  | 'recordings.import.session.update-start'
  | 'recordings.import.session.update-ownership'
  | 'recordings.import.session.delete'
  | 'recordings.import.transcription.retry'
  | 'recordings.playback.open'
  | 'recordings.speaker.options'
  | 'speaker-directory.summary'
  | 'speaker-directory.list'
  | 'speaker-directory.seen'
  | 'speaker-directory.open'
  | 'speaker-directory.avatars'
  | 'speaker-directory.similar'
  | 'speaker-directory.voice-samples'
  | 'speaker-directory.group-members'
  | 'speaker-directory.group-action'
  | 'speaker-directory.correction-items'
  | 'recordings.speaker.presence'
  | 'recordings.speaker.members'
  | 'recordings.speaker.cached-options'
  | 'recordings.speaker.recommendation'
  | 'recordings.speaker.evidence'
  | 'recordings.speaker.consistency'
  | 'recordings.speaker.assign-item'
  | 'recordings.speaker.unassign-item'
  | 'recordings.entities.feedback'
  | 'recordings.entities.feedback.undo'
  | 'recordings.speaker.correction.items'
  | 'recordings.speaker.correction.context'
  | 'recordings.speaker.correction.result'
  | 'recordings.speaker.correction.learning'
  | 'recordings.speaker.correction.learning.retry'
  | 'recordings.speaker.correction.apply'
  | 'recordings.speaker.correction.undo'
  | 'topic.create'
  | 'topic.rename'
  | 'topic.home-visibility'
  | 'topic.hidden-source'
  | 'topic.dissolve'
  | 'topic.dissolve.status'
  | 'topic.dissolve.active'
  | 'arko.profile'
  | 'arko.local-mark.capabilities'
  | 'arko.local-mark.list'
  | 'arko.local-mark.change'
  | 'arko.session'
  | 'arko.new-session'
  | 'arko.conversations.list'
  | 'arko.conversations.rename'
  | 'arko.conversations.delete'
  | 'arko.conversations.presence'
  | 'arko.conversations.mark-read'
  | 'arko.client-action.submit'
  | 'arko.call.start'
  | 'appearance.theme.share.create'
  | 'appearance.theme.share.resolve'
  | 'appearance.theme.market.query'
  | 'appearance.theme.market.publish'
  | 'appearance.theme.market.unpublish'
  | 'music-works.public.list'
  | 'music-works.mine.list'
  | 'music-works.detail'
  | 'music-works.publish'
  | 'music-works.unpublish'
  | 'remote.desktops.list'
  | 'arko.models'
  | 'arko.model.activate'
  | 'arko.history'
  | 'arko.pending.read'
  | 'arko.pending.prepare'
  | 'arko.pending.acknowledge'
  | 'arko.ask'
  | 'arko.companion.eligibility'
  | 'arko.task.session'
  | 'arko.run.status'
  | 'arko.cancel'
  | 'app.migration.status'
  | 'app.migration.check'
  | 'app.migration.download'
  | 'app.migration.cancel'
  | 'app.migration.install' | 'app.migration.reveal'
  | 'app.migration.dismiss'
  | 'plugin.update.status'
  | 'plugin.update.check'
  | 'plugin.update.acknowledge'
  | 'plugin.update.install'
  | 'plugin.update.install-status'
  | 'source.interwoven-moments'
  | 'source.interwoven-detail'
  | 'source.interwoven-read-receipts'
  | 'source.related-quick-notes.from-message'
  | 'source.related-quick-notes.from-moment'
  | 'source.related-quick-note.detail'
  | 'source.record-edit-history'
  | 'source.record-revision-snapshot'
  | 'source.message-copy-link'
  | 'source.message-copy-link.resolve'
  | 'source.message-copy-link.extend'
  | 'source.message-extension.summaries'
  | 'source.message-extension.context'
  | 'source.message-extension.capabilities'
  | 'source.message-thoughts.query'
  | 'source.message-thought-continuations.query'
  | 'source.message-thought-continuations.retry'
  | 'transcript.views.saved' | 'transcript.views.receipt' | 'transcript.views.capabilities'
  | 'transcript.views.read'
  | 'transcript.views.change'
  | 'transcript.views.import'
  | 'source.local-message-mark.capabilities'
  | 'source.local-message-mark.list'
  | 'source.local-message-mark.change'
  | 'source.message-anchor.capture'
  | 'source.message-underline.capabilities'
  | 'source.message-underline.list'
  | 'source.message-underline.change'
  | 'source.message-extension.parent'
  | 'source.message-extension.extend'
  | 'source.record-delete' | 'source.chat-message-action'
  | 'source.record-topic.assign'
  | 'source.forward-messages'
  | 'message-actions.copy-link'
  | 'message-actions.forward'
  | 'native-chat.forward'
  | 'native-chat.copy-link'
  | 'native-chat.annotations'
  | 'native-chat.local-mark.capabilities'
  | 'native-chat.local-mark.list'
  | 'native-chat.local-mark.change'
  | 'source.shared-recording-detail'
  | 'extensions.catalog.list'
  | 'extensions.classification.tree'
  | 'extensions.classification.items'
  | 'extensions.catalog.detail'
  | 'extensions.audit.check'
  | 'extensions.my-list'
  | 'miniapps.detail'
  | 'miniapps.team.list'
  | 'miniapps.team.manage-list'
  | 'miniapps.team.publish'
  | 'miniapps.visibility.publish'
  | 'miniapps.visibility.unpublish'
  | 'miniapps.trash'
  | 'miniapps.trash.list'
  | 'miniapps.trash.restore'
  | 'miniapps.trash.purge'
  | 'miniapps.metadata.update'
  | 'miniapps.icon.regenerate'
  | 'miniapps.recent.list'
  | 'miniapps.installers.list'
  | 'miniapps.recent.touch'
  | 'miniapps.desktop.open'
  | 'miniapps.desktop.open-system'
  | 'miniapps.compliance.get'
  | 'miniapps.desktop.destroy-session'
  | 'miniapps.desktop.resolve-conversation-locate'
  | 'miniapps.desktop.resolve-contacts-target'
  | 'miniapps.desktop.visit-open'
  | 'miniapps.desktop.update-launch-params'
  | 'miniapps.desktop.close'
  | 'miniapps.desktop.latest'
  | 'miniapps.desktop.grant'
  | 'miniapps.desktop.grant-teams'
  | 'miniapps.desktop.bridge'
  | 'miniapps.desktop.wait-changes'
  | 'miniapps.desktop.notification-decline'
  | 'miniapps.desktop.storage-summary'
  | 'miniapps.desktop.clear-cache'
  | 'miniapps.desktop.clear-bundle'
  | 'extensions.delete'
  | 'extensions.installed-list'
  | 'extensions.quarantine.status'
  | 'extensions.quarantine.dismiss'
  | 'extensions.quarantine.reenable'
  | 'extensions.updates'
  | 'extensions.install.preview'
  | 'extensions.install.start'
  | 'extensions.install.status'
  | 'extensions.install.pause'
  | 'extensions.install.resume'
  | 'extensions.uninstall'
  | 'extensions.restart'
  | 'extensions.persistent.client-state'
  | 'extensions.bundle.client-state'
  | 'extensions.persistent.invoke'
  | 'extensions.bundle.invoke'
  | 'search.history'
  | 'search.history.create'
  | 'search.records'
  | 'search.conversations'
  | 'search.locations'
  | 'search.conversation-locations'
  | 'search.scene'
  | 'search.recordings'
  | 'ai-video.list'
  | 'files.assets'
  | 'world.voiceprint.invite'
  | 'calls.outgoing.diag'
  | 'calls.presence.batch'

/** Built-in UI bridge. UI-only operations intentionally stay out of the public Consumer SDK. */
export async function callArkme<T>(
  operation: ArkmeUiOperation,
  params?: Record<string, unknown>,
  signal?: AbortSignal,
  options?: {
    priority?: 'background'
    avatarDownload?: true
    traceId?: string
    historyTrace?: import('../sdk/index.js').ArkmeSdkTransportOptions['historyTrace']
    transportLifecycle?: import('../sdk/index.js').ArkmeSdkTransportOptions['transportLifecycle']
  },
): Promise<T> {
  options?.transportLifecycle?.onQueueEnter?.()
  if (conversationWindowRequested() && !await conversationWindowBridge()?.active()) throw new Error('会话窗口已失效，请关闭后重新打开')
  const auth = arkmeAuthStore.getSnapshot().auth
  const accountKey = (
    operation.startsWith('team.app.')
    || operation === 'contacts.team-join'
    || operation.startsWith('recorders.local.')
    || operation.startsWith('devices.')
  ) && auth?.status === 'authenticated'
    ? `${auth.environment}:${auth.userId}` : undefined
  // A retained view can still hold the previous account's refs during teardown.
  // Reject it locally instead of replacing its scope with the latest login.
  if (accountKey !== undefined && params?.expectedAccountKey !== undefined && params.expectedAccountKey !== accountKey) {
    throw new ArkmeClientError({
      code: operation.startsWith('recorders.local.') || operation.startsWith('devices.') ? 'device-account-changed' : 'team-account-changed',
      message: operation.startsWith('recorders.local.') || operation.startsWith('devices.') ? '登录账号已变化，请重新打开设备页' : '登录账号已变化，请重新打开团队消息',
      retryable: false,
    })
  }
  const socialAction = socialWriteAction(operation, params)
  if (socialAction !== undefined) {
    const { requirePhoneForSocialAction } = await import('./social-action-guard.js')
    const before = arkmeAuthStore.getSnapshot().auth
    if (auth?.status === 'authenticated' && (before?.status !== 'authenticated' || before.environment !== auth.environment || before.userId !== auth.userId)) {
      throw new ArkmeClientError({ code: 'social-account-changed', message: '登录账号已变化，请重新操作', retryable: false })
    }
    await requirePhoneForSocialAction(socialAction, signal)
    const current = arkmeAuthStore.getSnapshot().auth
    if (auth?.status === 'authenticated' && (current?.status !== 'authenticated' || current.environment !== auth.environment || current.userId !== auth.userId)) {
      throw new ArkmeClientError({ code: 'social-account-changed', message: '登录账号已变化，请重新操作', retryable: false })
    }
  }
  let cleanupBackground: (() => void) | undefined
  try {
    const parameters = accountKey === undefined ? params : { ...params, expectedAccountKey: params?.expectedAccountKey ?? accountKey }
    const background = options?.priority === 'background' && supportsBackgroundRead(operation, params)
    const foregroundTimeline = (operation === 'source.timeline' || operation === 'source.timeline-around') && params?.background !== true
      || operation === 'reactions' && params?.action === 'query' && params.readPriority === 'interactive'
    // Continuation pages retain the Host's admission and directory trace.
    const hostScheduledContinuation = operation === 'private-interaction.directory'
      && typeof params?.cursor === 'string' && params.cursor.length > 0
      && typeof params.expectedVersion === 'string' && /^[a-f0-9]{64}$/.test(params.expectedVersion)
    // Host priority starts after loopback delivery. Do not let Chromium defer an admitted continuation
    // or local SQLite recording cache reads / interactive timeline seeks behind slower upstream calls.
    const highPriorityRecordingRead = operation === 'recordings.cache.read'
      || operation === 'recordings.cache.calendar'
      || operation === 'recordings.cache.surface-state'
      || operation === 'recordings.transcript.seek'
    const fetchPriority = hostScheduledContinuation ? 'high' : background ? 'low'
      : foregroundTimeline || highPriorityRecordingRead || operation === 'team.app.timeline' || operation === 'team.app.preflight' ? 'high' : undefined
    const scope = auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : undefined
    const currentScope = () => {
      const current = arkmeAuthStore.getSnapshot().auth
      return current?.status === 'authenticated' ? `${current.environment}:${current.userId}` : undefined
    }
    const changedAccount = () => new ArkmeClientError({
      code: 'read-account-changed', message: '登录账号已变化，请重新读取', retryable: false,
    })
    let backgroundSignal: AbortSignal | undefined
    if (background) {
      // Avatar reads have no component AbortSignal. Account changes must still
      // cancel their fetches so old work cannot occupy the new account's budget.
      const controller = new AbortController()
      const abort = () => controller.abort(signal?.reason)
      if (signal?.aborted) abort()
      else signal?.addEventListener('abort', abort, { once: true })
      const unsubscribe = arkmeAuthStore.subscribe(() => {
        if (currentScope() !== scope) controller.abort(changedAccount())
      })
      cleanupBackground = () => { unsubscribe(); signal?.removeEventListener('abort', abort) }
      backgroundSignal = controller.signal
    }
    const dispatch = async (requestSignal?: AbortSignal): Promise<T> => {
      if (background && currentScope() !== scope) throw changedAccount()
      const query = operation === 'source.timeline' ? (parameters?.cursor as ArkmeTimelineCursor | undefined)?.unified : undefined
      const localRead = typeof window === 'undefined' ? undefined : (window as Window & {
        arkmeDesktop?: { localChatRead?: (account: string, input: unknown) => Promise<ArkmePluginResponse<T>> }
      }).arkmeDesktop?.localChatRead
      const localInput = operation === 'conversation.viewport.read' && parameters?.accountKey === scope
        ? { kind: 'viewport', surface: parameters?.surface }
        : query?.mode === 'initial' && query.cacheOnly === true && !query.cursor
          ? { kind: 'timeline', sourceRef: parameters?.sourceRef, limit: parameters?.limit ?? 30, anchorId: query.anchorId }
          : undefined
      if (localRead && scope && localInput) {
        requestSignal?.throwIfAborted()
        const result = await localRead(scope, localInput)
        requestSignal?.throwIfAborted()
        if (currentScope() !== scope) throw changedAccount()
        if (result.ok) return result.value
        if (result.error.code !== 'chat-desktop-local-unsupported') throw new ArkmeClientError(result.error)
      }
      const traceId = operation === 'private-interaction.directory' ? options?.traceId : undefined
      if (traceId) groupInteractionTrace('directory-bridge-dispatch', { traceId, priority: fetchPriority })
      const value = fetchPriority === undefined && !options?.historyTrace && !options?.transportLifecycle && traceId === undefined && !background
        ? await callProvider<T>(operation as ArkmePluginOperation, parameters, requestSignal)
        : await callProvider<T>(operation as ArkmePluginOperation, parameters, requestSignal, {
          ...(fetchPriority === undefined ? {} : { priority: fetchPriority }),
          ...(background ? { readPriority: 'background' as const } : {}),
          ...(traceId ? { directoryTraceId: traceId } : {}),
          ...(options?.historyTrace ? { historyTrace: options.historyTrace } : {}),
          ...(options?.transportLifecycle ? { transportLifecycle: options.transportLifecycle } : {}),
        })
      if (background) {
        requestSignal?.throwIfAborted()
        if (currentScope() !== scope) throw changedAccount()
      }
      return value
    }
    // Limit background loopback occupancy, independently of the Host upstream budgets.
    const imageService = operation === 'team.app.image' ? 'team'
      : operation === 'image.read' && options?.avatarDownload ? 'chat' : undefined
    const value = background && !hostScheduledContinuation ? await backgroundUiReads.run({
      scope: scope ?? 'anonymous', lane: imageService !== undefined || operation === 'image.read' ? 'image' : 'background-read',
      service: imageService ?? 'other', ...(backgroundSignal === undefined ? {} : { signal: backgroundSignal }),
      operation: dispatch,
    }) : await dispatch(backgroundSignal ?? signal)
    if (background) {
      // Account changes can arrive while the coordinator unwinds after dispatch.
      backgroundSignal?.throwIfAborted()
      if (currentScope() !== scope) throw changedAccount()
    }
    const current = arkmeAuthStore.getSnapshot().auth
    if (accountKey !== undefined && (current?.status !== 'authenticated' || `${current.environment}:${current.userId}` !== accountKey)) {
      throw new ArkmeClientError({ code: 'team-account-changed', message: '登录账号已变化，请重新打开团队消息', retryable: false })
    }
    return value
  } catch (error) {
    if ((error as { body?: { code?: string } })?.body?.code === 'team-account-changed') {
      void arkmeAuthStore.refresh().catch(() => undefined)
    }
    if (operation === 'auth.logout' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arkme:logout-failed', {
        detail: error instanceof Error ? error.message : String(error),
      }))
    }
    throw error
  } finally {
    cleanupBackground?.()
  }
}

const SNAPSHOT_OUTBOX_POLL_INTERVAL_MS = 30_000
const SNAPSHOT_OUTBOX_PREFIXES = ['arkme.recording-snapshot.v2:', 'arkme.recording-snapshot-attempt.v2:'] as const

let snapshotOutbox: RecordingSnapshotOutbox | undefined
let snapshotOutboxInterval: ReturnType<typeof setInterval> | undefined
let snapshotOutboxBootTimer: ReturnType<typeof setTimeout> | undefined
let snapshotOutboxAuthUnsubscribe: (() => void) | undefined
let snapshotOutboxStorageListening = false
let snapshotOutboxStorageFlushScheduled = false

function currentSnapshotAccountKey(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : undefined
}

function isSnapshotOutboxStorageKey(key: string | null): boolean {
  return key === null || SNAPSHOT_OUTBOX_PREFIXES.some(prefix => key.startsWith(prefix))
}

function isSettledSnapshotStorageValue(newValue: string | null): boolean {
  if (typeof newValue !== 'string' || newValue === '') return false
  try {
    const parsed = JSON.parse(newValue) as { sent?: unknown }
    return parsed?.sent === true
  } catch {
    return false
  }
}

function hasStoredSnapshotOutboxEntries(storage: Storage): boolean {
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i)
    if (key !== null && SNAPSHOT_OUTBOX_PREFIXES.some(prefix => key.startsWith(prefix))) {
      return true
    }
  }
  return false
}

function stopSnapshotOutboxInterval(): void {
  if (snapshotOutboxInterval !== undefined) {
    clearInterval(snapshotOutboxInterval)
    snapshotOutboxInterval = undefined
  }
}

function syncSnapshotOutboxInterval(knownHasPending?: boolean): boolean {
  const accountKey = currentSnapshotAccountKey()
  const hasPending = Boolean(
    snapshotOutbox
    && accountKey
    && (knownHasPending ?? snapshotOutbox.hasPendingWork(accountKey)),
  )
  if (!hasPending) {
    stopSnapshotOutboxInterval()
    return false
  }
  if (snapshotOutboxInterval === undefined) {
    snapshotOutboxInterval = setInterval(() => {
      void flushAndSyncSnapshotOutbox()
    }, SNAPSHOT_OUTBOX_POLL_INTERVAL_MS)
    ;(snapshotOutboxInterval as unknown as { unref?: () => void }).unref?.()
  }
  return true
}

async function flushAndSyncSnapshotOutbox(): Promise<void> {
  if (!snapshotOutbox) {
    stopSnapshotOutboxInterval()
    return
  }
  try {
    await snapshotOutbox.flush()
  } finally {
    syncSnapshotOutboxInterval()
  }
}

function handleSnapshotOutboxStorageEvent(event: StorageEvent): void {
  if (!isSnapshotOutboxStorageKey(event.key)) return
  if (currentSnapshotAccountKey() === undefined) {
    stopSnapshotOutboxInterval()
    try {
      if (!isSettledSnapshotStorageValue(event.newValue) && hasStoredSnapshotOutboxEntries(localStorage)) {
        ensureSnapshotOutboxAuthListener()
      }
    } catch { /* Storage may be disabled. */ }
    return
  }
  const settledOnly = isSettledSnapshotStorageValue(event.newValue)
  if (settledOnly) {
    if (snapshotOutbox && snapshotOutboxInterval !== undefined) {
      syncSnapshotOutboxInterval()
    }
    return
  }
  if (snapshotOutboxStorageFlushScheduled) return
  snapshotOutboxStorageFlushScheduled = true
  queueMicrotask(() => {
    snapshotOutboxStorageFlushScheduled = false
    if (currentSnapshotAccountKey() === undefined) {
      stopSnapshotOutboxInterval()
      return
    }
    try {
      if (!snapshotOutbox) {
        if (hasStoredSnapshotOutboxEntries(localStorage)) {
          recordingSnapshotOutbox()
        }
        return
      }
      if (syncSnapshotOutboxInterval()) {
        void flushAndSyncSnapshotOutbox()
      }
    } catch { /* Storage may be disabled. */ }
  })
}

function ensureSnapshotOutboxStorageListener(): void {
  if (snapshotOutboxStorageListening || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  window.addEventListener('storage', handleSnapshotOutboxStorageEvent)
  snapshotOutboxStorageListening = true
}

function ensureSnapshotOutboxAuthListener(): void {
  if (snapshotOutboxAuthUnsubscribe !== undefined) return
  snapshotOutboxAuthUnsubscribe = arkmeAuthStore.subscribe(() => {
    const accountKey = currentSnapshotAccountKey()
    if (accountKey === undefined) {
      stopSnapshotOutboxInterval()
      return
    }
    if (!snapshotOutbox) {
      try {
        if (hasStoredSnapshotOutboxEntries(localStorage)) {
          recordingSnapshotOutbox()
        }
      } catch { /* Storage may be disabled. */ }
      return
    }
    if (syncSnapshotOutboxInterval()) {
      void flushAndSyncSnapshotOutbox()
    }
  })
}

function recordingSnapshotOutbox(): RecordingSnapshotOutbox | undefined {
  if (snapshotOutbox) return snapshotOutbox
  try {
    ensureSnapshotOutboxStorageListener()
    ensureSnapshotOutboxAuthListener()
    snapshotOutbox = new RecordingSnapshotOutbox({
      storage: localStorage,
      account: currentSnapshotAccountKey,
      capture: async checkpoint => {
        const observed = await captureRecordingUploadLocation()
        await checkpoint(observed)
        return enrichRecordingUploadAddress(observed, arkmeAuthStore.getSnapshot().config?.baiduMapBrowserAk ?? '')
      },
      send: value => callArkme('recordings.snapshot.save', value, AbortSignal.timeout(15_000)),
      onWorkChange: () => { syncSnapshotOutboxInterval() },
    })
    if (syncSnapshotOutboxInterval()) {
      void flushAndSyncSnapshotOutbox()
    }
  } catch { return undefined }
  return snapshotOutbox
}

export function stopRecordingSnapshotOutbox(): void {
  if (snapshotOutboxBootTimer !== undefined) {
    clearTimeout(snapshotOutboxBootTimer)
    snapshotOutboxBootTimer = undefined
  }
  if (snapshotOutboxStorageListening && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('storage', handleSnapshotOutboxStorageEvent)
  }
  snapshotOutboxStorageListening = false
  snapshotOutboxStorageFlushScheduled = false
  stopSnapshotOutboxInterval()
  snapshotOutboxAuthUnsubscribe?.()
  snapshotOutboxAuthUnsubscribe = undefined
  snapshotOutbox = undefined
}

// Restore pending metadata only when durable outbox entries already exist; avoid idle timers when signed out or empty.
if (typeof window !== 'undefined') {
  ensureSnapshotOutboxStorageListener()
  snapshotOutboxBootTimer = setTimeout(() => {
    snapshotOutboxBootTimer = undefined
    try {
      if (hasStoredSnapshotOutboxEntries(localStorage)) {
        recordingSnapshotOutbox()
      }
    } catch { /* Storage may be disabled. */ }
  }, 0)
  ;(snapshotOutboxBootTimer as unknown as { unref?: () => void }).unref?.()
}

export function localRecordingSnapshot(importRef: string, accountKey: string): import('../recording-snapshot.js').RecordingSnapshot | undefined {
  return recordingSnapshotOutbox()?.snapshot(importRef, accountKey)
}
