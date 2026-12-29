import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  ArkmeArkoContextQuery,
  ArkmeArkoContextWindow,
  ArkmeArkoExport,
  ArkmeArkoExportProgress,
  ArkmeArkoHistoryQuery,
  ArkmeArkoMessagePage,
  ArkmeArkoSearchPage,
  ArkmeArkoSearchQuery,
} from '../arko-history-contract.js'
import type { ArkmeArkoLifecycleCommand } from '../arko-lifecycle-contract.js'
import {
  buildDesktopClientContext,
  type ArkmeDesktopClientContext,
  type ArkmeProductGuideQuery,
} from '../arko-product-guide-contract.js'
import type { ArkmeArkoPendingTurn } from '../arko-turn-contract.js'
import { EncryptedReferenceCodec } from '../encrypted-reference.js'
import { GeneratedArtifacts } from '../generated-artifacts.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { readInstalledPluginVersion } from '../plugin-update.js'
import type {
  ArkmeArkoAskResult,
  ArkmeArkoCancelResult,
  ArkmeArkoConversationPage,
  ArkmeArkoHistoryItem,
  ArkmeArkoHistoryPage,
  ArkmeArkoModelCatalog,
  ArkmeArkoPersona,
  ArkmeArkoProfile,
  ArkmeArkoRunStatus,
  ArkmeArkoSession,
  ArkmeArkoThinkingMode,
  ArkmeTimelineItem,
} from '../types.js'
import { ArkoLifecycle } from './arko-lifecycle.js'
import { ArkoLocalMarks } from './arko-local-marks.js'
import { MessageActionService } from './message-action-service.js'
import { ProfileService } from './profile-service.js'
import { ArkmePluginError, ServiceRuntime } from './service.js'
import * as conversationsAndHistory from './arko-service/conversations-and-history.js'
import * as sseStream from './arko-service/sse-stream.js'
import * as taskProtocol from './arko-service/task-protocol.js'
import * as turnExecution from './arko-service/turn-execution.js'
import {
  ARKO_HISTORY_PAGE_LIMIT,
  optionalRecord,
  type ArkoImagePorts,
  type ArkoServiceHost,
} from './arko-service/shared.js'

export {
  arkoModelCatalogFromData,
  arkoProfileFromData,
  sanitizeDesktopCompanionScreenContext,
  type ArkoImagePorts,
} from './arko-service/shared.js'

const ARKO_SERVICE_HOSTS = new WeakMap<object, ArkoServiceHost>()

export class ArkoService {
  private readonly historyCodec: EncryptedReferenceCodec
  private readonly generated: GeneratedArtifacts
  readonly lifecycle: ArkoLifecycle
  readonly localMarks: ArkoLocalMarks
  private readonly arkoProfileDisplayNameCache = new Map<number, { displayName: string; expiresAtMillis: number }>()
  private readonly delegatedSessions = new Map<string, number>()
  private cachedPluginVersion: string | null | undefined = undefined

  private static hostOf(self: ArkoService): ArkoServiceHost {
    const cached = ARKO_SERVICE_HOSTS.get(self)
    if (cached !== undefined) return cached
    const adapter: ArkoServiceHost = {
      get runtime() { return self.runtime },
      get messageActions() { return self.messageActions },
      get images() { return self.images },
      get historyCodec() { return self.historyCodec },
      get generated() { return self.generated },
      get lifecycle() { return self.lifecycle },
      get localMarks() { return self.localMarks },
      get arkoProfileDisplayNameCache() { return self.arkoProfileDisplayNameCache },
      get delegatedSessions() { return self.delegatedSessions },
      projectClientAction: (action, userId) => self.projectClientAction(action, userId),
      historyFacts: (rawItems, session, strict, maxItems) => conversationsAndHistory.historyFacts(adapter, rawItems, session, strict, maxItems),
      projectHistory: (rawItems, session, strict) => conversationsAndHistory.projectHistory(adapter, rawItems, session, strict),
      messageRef: (userId, sessionId, messageId) => self.messageRef(userId, sessionId, messageId),
      arkoEnsureSession: signal => self.arkoEnsureSession(signal),
      arkoCreateSession: (signal, options) => self.arkoCreateSession(signal, options),
      arkoModelCatalog: signal => self.arkoModelCatalog(signal),
      arkoRunStatus: (sessionId, runUid, signal) => self.arkoRunStatus(sessionId, runUid, signal),
      desktopClientContext: runtimeContext => self.desktopClientContext(runtimeContext),
      cacheArkoProfileDisplayName: (userId, profile) => conversationsAndHistory.cacheArkoProfileDisplayName(adapter, userId, profile),
      authenticatedIntelligentSseEvents: (path, query, waitMillis, initialSession, signal) =>
        self.authenticatedIntelligentSseEvents(path, query, waitMillis, initialSession, signal),
      projectArkoStreamEvents: input => sseStream.projectArkoStreamEvents({ ...input, images: self.images }),
    }
    ARKO_SERVICE_HOSTS.set(self, adapter)
    return adapter
  }

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly profile: ProfileService,
    private readonly messageActions?: MessageActionService,
    private readonly images?: ArkoImagePorts,
    private readonly chatDirectorySourceKey?: (userId: number, chatSessionUid: string) => Promise<string>,
  ) {
    this.localMarks = new ArkoLocalMarks(runtime)
    this.historyCodec = new EncryptedReferenceCodec(
      () => runtime.stateStore.uniqueCode(),
      () => new ArkmePluginError('arko-message-unavailable', '消息已不可查看，请重新搜索', false, 404),
    )
    this.lifecycle = new ArkoLifecycle(runtime, this.historyCodec, (user, session, message) => this.messageRef(user, session, message), async (raw, user) => {
      const session = await runtime.requireSession()
      if (session.userId !== user) throw new ArkmePluginError('arko-account-changed', '账号已切换', false, 409)
      const facts = conversationsAndHistory.historyFacts(ArkoService.hostOf(this), raw, session, true, 100)
      return await Promise.all(facts.map(async item => {
        if (!item.clientAction) return item
        const mapped = await this.projectClientAction(item.clientAction, session.userId)
        return mapped ? { ...item, clientAction: mapped } : item
      }))
    })
    this.generated = new GeneratedArtifacts(
      join(runtime.config.fileStateDirectory ?? join(homedir(), '.arkme'), 'generated-downloads'),
      () => runtime.stateStore.uniqueCode(),
      async () => (await runtime.requireSession()).userId,
      async signal => (await this.lifecycle.query([], signal)).revision,
    )
  }

  /**
   * Maps raw backend `chat_uid` inside appearance theme client actions to the
   * account-scoped stable `sourceKey` (`arkme-chat-source-v1.<HMAC>`) used by
   * the desktop client UI, so single-chat theme overrides match the active chat.
   */
  private async projectClientAction(
    action: Record<string, unknown> | undefined,
    userId: number,
  ): Promise<Record<string, unknown> | undefined> {
    if (!action || !this.chatDirectorySourceKey) return action
    const payload = optionalRecord(action.payload)
    const targetPolicy = optionalRecord(payload?.policy) ?? optionalRecord(action.policy)
    if (!targetPolicy) return action
    const rawChatUid = typeof targetPolicy.chat_uid === 'string' ? targetPolicy.chat_uid.trim() : ''
    if (!rawChatUid || rawChatUid.startsWith('arkme-chat-source-v1.')) return action
    const sourceKey = await this.chatDirectorySourceKey(userId, rawChatUid)
    const nextPolicy = { ...targetPolicy, chat_uid: sourceKey }
    if (payload && optionalRecord(payload.policy)) {
      return { ...action, payload: { ...payload, policy: nextPolicy } }
    }
    return { ...action, policy: nextPolicy }
  }

  private async messageRef(userId: number, sessionId: number, messageId: number): Promise<string> {
    return this.historyCodec.seal('arkme-arko-message-v1', {
      environment: this.runtime.config.environment,
      userId,
      sessionId,
      messageId,
      expiresAtMillis: Date.now() + 24 * 60 * 60_000,
    })
  }

  dispose(): void {
    this.arkoProfileDisplayNameCache.clear()
    this.delegatedSessions.clear()
  }

  async arkoProfile(signal?: AbortSignal): Promise<ArkmeArkoProfile> {
    return conversationsAndHistory.arkoProfile(ArkoService.hostOf(this), signal)
  }

  async arkoUpdateThinkingMode(thinkingMode: ArkmeArkoThinkingMode, signal?: AbortSignal): Promise<ArkmeArkoProfile> {
    return conversationsAndHistory.arkoUpdateThinkingMode(ArkoService.hostOf(this), thinkingMode, signal)
  }

  /** The profile with the identity and preferences text the cloud renders for this computer. */
  async arkoPersona(signal?: AbortSignal): Promise<ArkmeArkoPersona> {
    return conversationsAndHistory.arkoPersona(ArkoService.hostOf(this), signal)
  }

  async arkoEnsureSession(signal?: AbortSignal): Promise<ArkmeArkoSession> {
    return conversationsAndHistory.arkoEnsureSession(ArkoService.hostOf(this), signal)
  }

  async arkoCreateSession(signal?: AbortSignal, options?: { thread?: boolean }): Promise<ArkmeArkoSession> {
    return conversationsAndHistory.arkoCreateSession(ArkoService.hostOf(this), signal, options)
  }

  async arkoConversationsList(offset = 0, limit = 30, signal?: AbortSignal): Promise<ArkmeArkoConversationPage> {
    return conversationsAndHistory.arkoConversationsList(ArkoService.hostOf(this), offset, limit, signal)
  }

  async arkoConversationRename(sessionId: number, title: string, signal?: AbortSignal): Promise<{ sessionId: number; title: string }> {
    return conversationsAndHistory.arkoConversationRename(ArkoService.hostOf(this), sessionId, title, signal)
  }

  async arkoConversationDelete(sessionId: number, signal?: AbortSignal): Promise<{ sessionId: number; deleted: true }> {
    return conversationsAndHistory.arkoConversationDelete(ArkoService.hostOf(this), sessionId, signal)
  }

  async arkoConversationPresence(sessionId: number, viewing: boolean, signal?: AbortSignal): Promise<{ ok: true }> {
    return conversationsAndHistory.arkoConversationPresence(ArkoService.hostOf(this), sessionId, viewing, signal)
  }

  async arkoConversationsMarkRead(sessionIds: readonly number[], signal?: AbortSignal): Promise<{ sessionIds: number[] }> {
    return conversationsAndHistory.arkoConversationsMarkRead(ArkoService.hostOf(this), sessionIds, signal)
  }

  async arkoModelCatalog(signal?: AbortSignal): Promise<ArkmeArkoModelCatalog> {
    return conversationsAndHistory.arkoModelCatalog(ArkoService.hostOf(this), signal)
  }

  async arkoActivateModel(routeKey: string, signal?: AbortSignal): Promise<ArkmeArkoModelCatalog> {
    return conversationsAndHistory.arkoActivateModel(ArkoService.hostOf(this), routeKey, signal)
  }

  async arkoHistoryPage(limit = ARKO_HISTORY_PAGE_LIMIT, offset = 0, signal?: AbortSignal, sessionId?: number): Promise<ArkmeArkoHistoryPage> {
    return conversationsAndHistory.arkoHistoryPage(ArkoService.hostOf(this), limit, offset, signal, sessionId)
  }

  async arkoLifecycle(refs: readonly string[] = [], signal?: AbortSignal) { return this.lifecycle.query(refs, signal) }
  async arkoChangeLifecycle(command: ArkmeArkoLifecycleCommand, signal?: AbortSignal) { return this.lifecycle.change(command, signal) }
  async arkoRecentlyDeleted(cursor?: string, signal?: AbortSignal) { return this.lifecycle.recent(cursor, signal) }

  async arkoMessages(query: ArkmeArkoHistoryQuery = {}, signal?: AbortSignal): Promise<ArkmeArkoMessagePage> {
    return this.runtime.runCompositeOwnerRead('arko.messages', { ...query }, scoped =>
      conversationsAndHistory.readMessages(ArkoService.hostOf(this), query, scoped), signal, query.cursor ? 'background-read' : 'interactive-read')
  }

  async arkoSearch(query: ArkmeArkoSearchQuery, signal?: AbortSignal): Promise<ArkmeArkoSearchPage> {
    return this.runtime.runCompositeOwnerRead('arko.search', { ...query }, scoped =>
      conversationsAndHistory.readSearch(ArkoService.hostOf(this), query, scoped), signal, query.cursor ? 'background-read' : 'interactive-read')
  }

  async arkoContext(query: ArkmeArkoContextQuery, signal?: AbortSignal): Promise<ArkmeArkoContextWindow> {
    return this.runtime.runCompositeOwnerRead('arko.context', { ...query }, scoped =>
      conversationsAndHistory.readContext(ArkoService.hostOf(this), query, scoped), signal)
  }

  async arkoExport(signal?: AbortSignal, onProgress?: (progress: ArkmeArkoExportProgress) => void): Promise<ArkmeArkoExport> {
    return conversationsAndHistory.arkoExport(ArkoService.hostOf(this), signal, onProgress)
  }

  async actionMessages(anchors: readonly { sessionId: number; messageId: number }[], userId: number, signal?: AbortSignal): Promise<ArkmeArkoHistoryItem[]> {
    return conversationsAndHistory.actionMessages(ArkoService.hostOf(this), anchors, userId, signal)
  }

  async readGeneratedFile(ref: string) { return this.generated.read(ref) }

  async arkoAsk(text: string, options: turnExecution.ArkoAskOptions = {}): Promise<ArkmeArkoAskResult> {
    return turnExecution.arkoAsk(ArkoService.hostOf(this), text, options)
  }

  async arkoPendingTurns(expectedUserId?: number): Promise<ArkmeArkoPendingTurn[]> {
    return turnExecution.arkoPendingTurns(ArkoService.hostOf(this), expectedUserId)
  }

  async arkoPrepareTurn(turn: ArkmeArkoPendingTurn): Promise<void> {
    return turnExecution.arkoPrepareTurn(ArkoService.hostOf(this), turn)
  }

  async arkoAcknowledgeTurn(uid: string, expectedUserId?: number): Promise<void> {
    return turnExecution.arkoAcknowledgeTurn(ArkoService.hostOf(this), uid, expectedUserId)
  }

  desktopClientContext(runtimeContext?: {
    selfRuntimeRef?: string | undefined
    localEngineState?: string | undefined
  }): ArkmeDesktopClientContext | undefined {
    if (this.cachedPluginVersion === undefined) {
      try {
        this.cachedPluginVersion = readInstalledPluginVersion()
      } catch {
        this.cachedPluginVersion = null
      }
    }
    return buildDesktopClientContext({
      platform: process.platform,
      pluginVersion: this.cachedPluginVersion ?? undefined,
      hostVersion: this.runtime.config.appVersion,
      environment: this.runtime.config.environment,
      selfRuntimeRef: runtimeContext?.selfRuntimeRef,
      localEngineState: runtimeContext?.localEngineState,
    })
  }

  async arkoProductGuide(query: ArkmeProductGuideQuery = {}, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return turnExecution.arkoProductGuide(ArkoService.hostOf(this), query, signal)
  }

  async arkoRunStatus(sessionId: number, runUid: string, signal?: AbortSignal): Promise<ArkmeArkoRunStatus> {
    return turnExecution.arkoRunStatus(ArkoService.hostOf(this), sessionId, runUid, signal)
  }

  async arkoCancel(sessionId: number, assistantMsgId: number, runUid: string, signal?: AbortSignal): Promise<ArkmeArkoCancelResult> {
    return turnExecution.arkoCancel(ArkoService.hostOf(this), sessionId, assistantMsgId, runUid, signal)
  }

  async arkoCompanionEligibility(domain: 'desktop' | 'web' = 'desktop', signal?: AbortSignal): Promise<{ eligible: boolean; killSwitch: boolean }> {
    return turnExecution.arkoCompanionEligibility(ArkoService.hostOf(this), domain, signal)
  }

  async arkoSubmitClientAction(input: {
    sessionId: number
    assistantMsgId: number
    runUid: string
    actionUid: string
    resultUid?: string
    toolCallId: string
    toolName: string
    clientActionKind: string
    clientResult: Record<string, unknown>
  }, signal?: AbortSignal): Promise<{ ok: true }> {
    return turnExecution.arkoSubmitClientAction(ArkoService.hostOf(this), input, signal)
  }

  async arkoTaskSession(input: taskProtocol.ArkoTaskSessionInput, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return taskProtocol.arkoTaskSession(ArkoService.hostOf(this), input, signal)
  }

  currentUserAgentSourceFallback(
    userId: number,
    source: ArkmeTimelineItem['agentSource'] | undefined,
  ): ArkmeTimelineItem['agentSource'] | undefined {
    return conversationsAndHistory.currentUserAgentSourceFallback(ArkoService.hostOf(this), userId, source)
  }

  private async authenticatedIntelligentSseEvents(
    path: string,
    query: Record<string, string | number>,
    waitMillis: number,
    initialSession?: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ events: string[]; timedOut: boolean }> {
    return sseStream.authenticatedIntelligentSseEvents(ArkoService.hostOf(this), path, query, waitMillis, initialSession, signal)
  }

  private async readIntelligentSseEvents(
    path: string,
    query: Record<string, string | number>,
    bearer: string | undefined,
    waitMillis: number,
    signal?: AbortSignal,
  ): Promise<{ events: string[]; timedOut: boolean }> {
    return sseStream.readIntelligentSseEvents(ArkoService.hostOf(this), path, query, bearer, waitMillis, signal)
  }

  async agentSourceDisplayName(session: ArkmeSessionCredentials): Promise<string> {
    return conversationsAndHistory.agentSourceDisplayName(ArkoService.hostOf(this), session)
  }
}
