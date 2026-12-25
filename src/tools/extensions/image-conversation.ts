import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId as CallId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  ArkmeConversationalConfirmation,
  type ConversationalConfirmationLifecycleTarget,
} from '../shared/conversational-confirmation.js'
import {
  verifyExtensionNaturalConfirmationReply,
  type ExtensionConfirmationCallContext,
} from './publish-conversation.js'

const DEFAULT_CONFIRMATION_TTL_MILLIS = 10 * 60_000
const MAX_PENDING_CONFIRMATIONS = 1024
const IMAGE_MUTATION_OPERATION_KEY = 'arkme_image_mutation'
const IMAGE_NATURAL_TARGET_RE = /(?:替换|头像|设置|添加|加上|加进去|追加|上传|执行|就用它|就这么做|这[几一二两三四五六七八九十\d]+张|都)/u

interface PreparedImageMeta<Draft> {
  draft: Draft
  fingerprint: string
}

export interface ImageMutationConfirmation {
  status: 'confirmation_required'
  question: string
  expiresAtMillis: number
}

export interface ArkmeImageMutationConversationOptions<Draft, Prepared, Result> {
  operationKey?: string
  allowedActions?: readonly string[]
  question(draft: Draft): string
  preflight(agent: Agent, draft: Draft, signal?: AbortSignal): Promise<{ fingerprint: string; prepared: Prepared }>
  apply(draft: Draft, prepared: Prepared, signal?: AbortSignal): Promise<Result>
  now?: () => number
  confirmationTtlMillis?: number
  maxPending?: number
}

/**
 * Thin adapter over `ArkmeConversationalConfirmation` so icon and preview image mutations share
 * the single Host confirmation pipeline (PTC anti-swallow, prompt-presentation check, reply
 * semantics, rejection/supersede tracking, TTL, capacity cap, concurrent preflight mutex, and
 * lifecycle disposal). Raw image bytes are never cloned into confirmation state; `confirm()`
 * re-runs preflight and verifies the content fingerprint before applying.
 */
export class ArkmeImageMutationConversation<Draft, Prepared, Result>
implements ConversationalConfirmationLifecycleTarget {
  private readonly confirmation: ArkmeConversationalConfirmation
  private readonly operationKey: string
  private readonly allowedActions: readonly string[]

  constructor(private readonly options: ArkmeImageMutationConversationOptions<Draft, Prepared, Result>) {
    this.operationKey = options.operationKey?.trim() || IMAGE_MUTATION_OPERATION_KEY
    this.allowedActions = options.allowedActions ?? []
    this.confirmation = new ArkmeConversationalConfirmation({
      ...(options.now === undefined ? {} : { now: options.now }),
      confirmationTtlMillis: options.confirmationTtlMillis ?? DEFAULT_CONFIRMATION_TTL_MILLIS,
      maxPending: options.maxPending ?? MAX_PENDING_CONFIRMATIONS,
    })
  }

  observeSessionEvent(
    session: { id?: unknown; snapshotEvents?: () => readonly SessionEvent[]; events?: readonly SessionEvent[] },
    event: SessionEvent,
  ): void {
    this.confirmation.observeSessionEvent(session, event)
  }

  discardAgent(agentId: string): void {
    this.confirmation.discardAgent(agentId)
  }

  dispose(): void {
    this.confirmation.dispose()
  }

  async prepare(
    agent: Agent,
    draft: Draft,
    signal?: AbortSignal,
    callContext?: ExtensionConfirmationCallContext,
  ): Promise<ImageMutationConfirmation> {
    const callId = callContext?.callId ?? CallId(`img-prepare-${randomUUID()}`)
    const rootCallId = callContext?.rootCallId ?? callId
    // Pass draft as forcePrepare=true into preparePending so preflight runs strictly INSIDE the
    // `running` mutex and generation/disposal fence — concurrent prepares never fan out duplicate
    // reads or resurrect pending state after `discardAgent()` / `dispose()`.
    return await this.confirmation.preparePending<PreparedImageMeta<Draft>>({
      agent,
      callId,
      rootCallId,
      operationKey: this.operationKey,
      arguments: { kind: 'pending-image-draft' },
      forcePrepare: true,
      allowedActions: this.allowedActions,
      verifyUserReply: messages => verifyExtensionNaturalConfirmationReply(
        messages, this.allowedActions, IMAGE_NATURAL_TARGET_RE,
      ),
      busyMessage: '图片操作正在处理，请勿重复提交',
      existingPendingMessage: '当前已有等待确认的图片操作，请先在对话中处理该操作',
      reuseExistingWhen: (preparedContext, existingContext) => (
        preparedContext?.fingerprint !== undefined
        && existingContext !== null
        && typeof existingContext === 'object'
        && (existingContext as { fingerprint?: unknown }).fingerprint === preparedContext.fingerprint
      ),
      prepare: async () => {
        const checked = await this.options.preflight(agent, draft, signal)
        if (checked.fingerprint.trim() === '') throw new Error('图片操作预检没有生成有效内容指纹')
        return { draft, fingerprint: checked.fingerprint }
      },
      question: meta => this.options.question(meta?.draft ?? draft),
    })
  }

  async confirm(
    agent: Agent,
    signal?: AbortSignal,
    callContext?: ExtensionConfirmationCallContext,
  ): Promise<Result> {
    const callId = callContext?.callId ?? CallId(`img-confirm-${randomUUID()}`)
    const rootCallId = callContext?.rootCallId ?? callId
    return await this.confirmation.confirmPending<Result, PreparedImageMeta<Draft>>({
      agent,
      callId,
      rootCallId,
      operationKey: this.operationKey,
      missingMessage: '当前没有等待确认的图片操作',
      expiredMessage: '图片操作确认已过期，请重新准备',
      notConfirmedMessage: '需要用户在准备操作后的新消息中明确确认',
      busyMessage: '图片操作正在处理，请勿重复提交',
      execute: async meta => {
        if (meta === undefined) throw new Error('当前没有等待确认的图片操作')
        const checked = await this.options.preflight(agent, meta.draft, signal)
        if (checked.fingerprint !== meta.fingerprint) {
          throw new Error('图片内容或目标扩展已变化，请重新准备并确认')
        }
        return await this.options.apply(meta.draft, checked.prepared, signal)
      },
    })
  }
}
