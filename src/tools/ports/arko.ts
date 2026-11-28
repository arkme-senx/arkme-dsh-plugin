import type { ArkmeArkoTimelinePort } from '../../arko-timeline-contract.js'
import type { ArkmeArkoLifecyclePort } from '../../arko-lifecycle-contract.js'
import type { ArkmeArkoHistoryPort } from '../../arko-history-contract.js'
import type {
  ArkmeArkoAskResult,
  ArkmeArkoCancelResult,
  ArkmeArkoHistoryPage,
  ArkmeArkoProfile,
  ArkmeArkoRunStatus,
  ArkmeArkoSession,
} from '../../types.js'

export interface ArkmeArkoToolPort extends ArkmeArkoTimelinePort, ArkmeArkoHistoryPort, ArkmeArkoLifecyclePort {
 arkoModelCatalog(signal?:AbortSignal):Promise<import('../../types.js').ArkmeArkoModelCatalog>
 arkoProductGuide(
   query?: import('../../arko-product-guide-contract.js').ArkmeProductGuideQuery,
   signal?: AbortSignal,
 ): Promise<Record<string, unknown>>
 arkoPendingTurns():Promise<import('../../arko-turn-contract.js').ArkmeArkoPendingTurn[]>
  arkoProfile(signal?: AbortSignal): Promise<ArkmeArkoProfile>
  arkoEnsureSession(signal?: AbortSignal): Promise<ArkmeArkoSession>
  arkoAsk(
    text: string,
    options: {
      imageFileRefs?: readonly string[]
      sessionId?: number
      clientTurnUid?: string
      waitMillis?: number
      modelRouteKey?: string
      replyToRunUid?: string
      replyToAssistantMsgId?: number
      delegated?: {
        scope?: string
        name?: string
      }
      delegatedCreationSource?: import('../../creation-context.js').DelegatedCreationSource
      signal?: AbortSignal
    },
  ): Promise<ArkmeArkoAskResult>
  arkoRunStatus(sessionId: number, runUid: string, signal?: AbortSignal): Promise<ArkmeArkoRunStatus>
  arkoHistoryPage(limit?: number, offset?: number, signal?: AbortSignal, sessionId?: number): Promise<ArkmeArkoHistoryPage>
  arkoCancel(
    sessionId: number,
    assistantMsgId: number,
    runUid: string,
    signal?: AbortSignal,
  ): Promise<ArkmeArkoCancelResult>
}
