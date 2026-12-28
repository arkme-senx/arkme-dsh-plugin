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
const ICON_NATURAL_ZH_RE = /^(?:(?:嗯|好(?:的|吧|呀)?|行(?:的|吧)?|可以(?:的|吧)?|没问题|不要紧|是(?:的)?|对(?:的)?|请|那就|就)[，,、\s]*)?(?:(?:确认|同意|批准|允许|直接|继续)?(?:替换|更换|更新|设置|换)(?:一下)?(?:头像|图标|它)?|(?:就)?(?:拿|用)(?:这张|它)(?:当|做|作为|来当|来替换|替换)?(?:头像|图标)?|就用(?:这张|它))(?:[，,、\s]*(?:吧|呀|啊|啦|了|谢谢))?$/u
const ICON_NATURAL_EN_RE = /^(?:(?:yes|yep|yeah|ok|okay|sure|please|alright|all\s+right|no\s+problem)[,\s]+)?(?:(?:go\s+ahead(?:\s+and)?|please|confirm(?:ed)?\s+to)\s+)?(?:(?:replace|update|set)(?:\s+(?:the\s+)?(?:icon|avatar|it))?|use\s+(?:this|that|it)(?:\s+image)?\s+as\s+(?:the\s+)?(?:icon|avatar))(?:[,\s]+(?:please|now|thanks|thank\s+you))*$/iu
const PREVIEW_NATURAL_ZH_RE = /^(?:(?:嗯|好(?:的|吧|呀)?|行(?:的|吧)?|可以(?:的|吧)?|没问题|不要紧|是(?:的)?|对(?:的)?|请|那就|就)[，,、\s]*)?(?:(?:确认|同意|批准|允许|直接|继续|全部|都)?(?:添加|追加|加上|加进去|上传)(?:这(?:[几些]|[一二两三四五六七八九十\d]+)?张|那(?:[几些]|[一二两三四五六七八九十\d]+)?张|这俩|它们|预览图|截图)?|(?:把)?(?:这(?:[几些]|[一二两三四五六七八九十\d]+)?张|那(?:[几些]|[一二两三四五六七八九十\d]+)?张|这俩|它们)(?:都|全部)?(?:添加|追加|加上|加进去|上传)(?:进去|为预览图)?)(?:[，,、\s]*(?:吧|呀|啊|啦|了|谢谢))?$/u
const PREVIEW_NATURAL_EN_RE = /^(?:(?:yes|yep|yeah|ok|okay|sure|please|alright|all\s+right|no\s+problem)[,\s]+)?(?:(?:go\s+ahead(?:\s+and)?|please|confirm(?:ed)?\s+to)\s+)?(?:add|append|upload)(?:\s+(?:it|them|these|those|both|all(?:\s+of\s+them)?|(?:the|these|those|all)\s+(?:(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+)?(?:preview\s+)?(?:image|images|screenshot|screenshots|pics?)))(?:[,\s]+(?:please|now|thanks|thank\s+you))*$/iu

function imageNaturalApprovalPatterns(allowedActions: readonly string[]): readonly RegExp[] {
  const patterns: RegExp[] = []
  const forIcon = allowedActions.some(action => action === '替换' || action === '更新' || action === '设置')
  const forPreview = allowedActions.some(action => action === '添加' || action === '追加' || action === '上传')
  if (forIcon || !forPreview) patterns.push(ICON_NATURAL_ZH_RE, ICON_NATURAL_EN_RE)
  if (forPreview || !forIcon) patterns.push(PREVIEW_NATURAL_ZH_RE, PREVIEW_NATURAL_EN_RE)
  return patterns
}

interface PreparedImageMeta<Draft> {
  draft: Draft
  fingerprint: string
  itemCount: number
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
  preflight(agent: Agent, draft: Draft, signal?: AbortSignal): Promise<{ fingerprint: string; prepared: Prepared; itemCount?: number }>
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
      verifyUserReply: (messages, preparedMeta) => verifyExtensionNaturalConfirmationReply(
        messages,
        this.allowedActions,
        imageNaturalApprovalPatterns(this.allowedActions),
        preparedMeta?.itemCount ?? 1,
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
        const rawCount = checked.itemCount ?? (Array.isArray(checked.prepared) ? checked.prepared.length : 1)
        const itemCount = Math.max(1, Math.trunc(rawCount))
        return { draft, fingerprint: checked.fingerprint, itemCount }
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
