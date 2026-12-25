import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId as CallId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { ArkmePluginError } from '../../services/service.js'
import { publishFailure } from '../../extensions/publish-failure.js'
import type { ArkmeExtensionPublishResult, ArkmeExtensionVisibility } from '../../extensions/types.js'
import type {
  ArkmeExtensionPublishArtifactKind,
  ArkmeExtensionPublishRoute,
  ArkmeMyExtensionPublishInput,
  ArkmePreparedExtensionPublish,
} from '../../extensions/owned-types.js'
import {
  ArkmeConversationalConfirmation,
  defaultVerifyConfirmationUserReply,
  type ArkmeConfirmationReplyDecision,
  type ArkmeDirectUserMessage,
  type ConversationalConfirmationLifecycleTarget,
} from '../shared/conversational-confirmation.js'
import { normalizeGitHubRepositoryURL } from '../../extensions/source.js'

const DEFAULT_CONFIRMATION_TTL_MILLIS = 10 * 60_000
const MAX_PUBLISH_BATCH_SIZE = 10
const MAX_PENDING_CONVERSATIONS = 256
const PUBLISH_OPERATION_KEY = 'arkme_extension_publish'
const PUBLISH_ALLOWED_ACTIONS = ['发布', '上架', '更新'] as const
const EXTENSION_REJECT_REPLY_RE = /(?:取消|放弃|停止|终止|撤回|拒绝|算了|不要(?!紧)|别(?:发|删|执行|改|调|做|创建|加|移|播|打|弄|继续|上传|导入|提交|换|替换|更新|发布)?|不用了|不同意|不行|不可以|不对|不需要|先别|暂不|先不|暂时不|不发|不删|不换|不更新|不发布|不确认|改发|换成|改成|改为|另发|替换成|转给|改到|改去|换个|换一张|另一张|改用|no(?!\s+problem\b)|nope|nah|cancel|cancelled|canceled|abort|stop|don'?t|do\s+not|never|reject|deny|decline|skip|hold\s+off|never\s*mind)/iu
const EXTENSION_QUESTION_OR_CONDITION_RE = /[?？]|(?:发给谁|发到哪|发什么|哪个|哪种|哪条|谁啊|是谁|是什么|什么意思|为什么|怎么|多少|是否|会不会|能不能|确认一下|等一下|等等|稍等|我想想|考虑一下|先等等|先别急|如果|只要|前提|仅当|除非|但是|不过|要不|公开范围|私密|仅团队|仅自己|只给|换成|改一下|再看|吗|呢|么)$|(?:发给谁|发到哪|发给哪|给谁看|谁能看|谁会收到|什么意思|为什么|多少钱|会不会|能不能|确认一下|等一下|等等|稍等|我想想|先等等|先别急|如果|只要|前提|仅当|除非|但是|不过|仅限|改为公开|改为私密|公开可见|团队可见|私有发布|换一张|另一张)|\b(?:if|unless|only\s+if|provided|but|except|wait|hold\s+on|instead|different|another|change|private|public|visibility|why|how|what|which|who|when|where)\b/iu
const PUBLISH_NATURAL_ZH_RE = /^(?:(?:嗯|好(?:的|吧|呀)?|行(?:的|吧)?|可以(?:的|吧)?|没问题|是(?:的)?|对(?:的)?|请|那就|就)[，,、\s]*)?(?:(?:这[个批些一二两三四五六七八九十\d]+[个批项]?|它们|原扩展)?(?:都|全部|一起|一块)?(?:可以|能|直接|继续)?(?:确认|同意|批准|允许|继续|直接|按这个|就按这个|就按这[个套批])?(?:发布|发出去|发|上架|更新)(?:原扩展|这个扩展|这[个批些]?扩展|它们|吧|出去)?|(?:确认|同意|批准|允许)[，,、\s]*(?:发布|上架|更新|继续执行)|就(?:发|上架|更新))(?:[，,、\s]*(?:吧|呀|啊|啦|了|谢谢))?$/u
const PUBLISH_NATURAL_EN_RE = /^(?:(?:yes|yep|yeah|ok|okay|sure|please|alright|all\s+right)[,\s]+)?(?:(?:go\s+ahead(?:\s+and)?|please|confirm(?:ed)?\s+to|confirm(?:ed)?(?:\s+and)?)\s+)?(?:publish|release|update|ship|submit)(?:\s+(?:it|them|this|that|all(?:\s+of\s+them)?|the\s+extensions?|the\s+updates?|the\s+batch|now))?(?:[,\s]+(?:please|now|thanks|thank\s+you))*$/iu

/**
 * Shared verifier for extension publish and image mutations:
 * keeps strict rejection/redirection/condition/question blocking while allowing natural unambiguous
 * Chinese and English imperative/affirmative approvals scoped strictly to the target operation.
 */
export function verifyExtensionNaturalConfirmationReply(
  messages: readonly ArkmeDirectUserMessage[],
  allowedActions: readonly string[],
  naturalApprovalPatterns: readonly RegExp[],
): ArkmeConfirmationReplyDecision {
  for (const message of messages) {
    const trimmed = message.text.trim()
    if (trimmed !== '' && EXTENSION_REJECT_REPLY_RE.test(trimmed)) return 'rejected'
  }
  const baseDecision = defaultVerifyConfirmationUserReply(messages, allowedActions)
  if (baseDecision === 'approved') return 'approved'
  if (messages.length !== 1) return 'unrelated'
  const single = messages[0]!.text.trim()
  if (single === '' || single.length > 80 || /[\r\n]/u.test(single)) return 'unrelated'
  if (EXTENSION_QUESTION_OR_CONDITION_RE.test(single)) return 'unrelated'
  const stripped = single.replace(/^[\s"'`“”‘’【】[\]()（）!！。.,，~～]+|[\s"'`“”‘’【】[\]()（）!！。.,，~～]+$/gu, '')
  if (stripped === '') return 'unrelated'
  if (naturalApprovalPatterns.some(pattern => pattern.test(stripped))) return 'approved'
  return 'unrelated'
}

export type ArkmeExtensionPublishDraft = Omit<ArkmeMyExtensionPublishInput, 'clientMutationId'>

export interface ExtensionConfirmationCallContext {
  callId?: CallId
  rootCallId?: CallId
}

export interface ArkmeExtensionPublishBatchPreview {
  status: 'confirmation_required'
  count: number
  question: string
  items: Array<{
    ownedRef: string
    extensionId?: string
    name: string
    version: string
    visibility: ArkmeExtensionVisibility
    publishRoute: ArkmeExtensionPublishRoute
    artifactContractVersion: 2 | 3
    artifactKind: ArkmeExtensionPublishArtifactKind
    nativeCapabilities?: import('../../extensions/types.js').ArkmeNativeCapability[]
  }>
  expiresAtMillis: number
}

export interface ArkmeExtensionPublishBatchResult {
  status: 'published' | 'completed_with_failures'
  published: number
  failed: number
  items: Array<{
    ownedRef: string
    name: string
    version: string
    status: 'published' | 'failed'
    extensionId?: string
    message?: string
    publishSessionId?: string
    receipt?: ArkmeExtensionPublishResult
    publishRoute: ArkmeExtensionPublishRoute
    artifactContractVersion: 2 | 3
    artifactKind: ArkmeExtensionPublishArtifactKind
  }>
}

export interface ArkmeExtensionPublishConversationOptions {
  preflight(input: ArkmeMyExtensionPublishInput, signal?: AbortSignal): Promise<ArkmePreparedExtensionPublish>
  publish(input: ArkmeMyExtensionPublishInput, signal?: AbortSignal): Promise<ArkmeExtensionPublishResult>
  now?: () => number
  createMutationId?: () => string
  confirmationTtlMillis?: number
  maxPendingConversations?: number
}

/**
 * Thin adapter over `ArkmeConversationalConfirmation` so extension publication shares the single
 * Host confirmation pipeline (PTC anti-swallow, prompt-presentation check, reply semantics,
 * rejection/supersede tracking, TTL, capacity cap, and lifecycle disposal).
 */
export class ArkmeExtensionPublishConversation implements ConversationalConfirmationLifecycleTarget {
  private readonly confirmation: ArkmeConversationalConfirmation
  private readonly createMutationId: () => string
  private readonly confirmationTtlMillis: number

  constructor(private readonly options: ArkmeExtensionPublishConversationOptions) {
    this.createMutationId = options.createMutationId ?? randomUUID
    this.confirmationTtlMillis = options.confirmationTtlMillis ?? DEFAULT_CONFIRMATION_TTL_MILLIS
    const maxPending = Math.max(1, Math.trunc(options.maxPendingConversations ?? MAX_PENDING_CONVERSATIONS))
    this.confirmation = new ArkmeConversationalConfirmation({
      ...(options.now === undefined ? {} : { now: options.now }),
      confirmationTtlMillis: this.confirmationTtlMillis,
      maxPending,
      overflowPolicy: 'evict-oldest',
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
    drafts: ArkmeExtensionPublishDraft[],
    signal?: AbortSignal,
    callContext?: ExtensionConfirmationCallContext,
  ): Promise<ArkmeExtensionPublishBatchPreview> {
    if (this.confirmation.isRunning(agent, PUBLISH_OPERATION_KEY)) {
      throw new Error('扩展发布操作正在处理，请勿重复提交')
    }
    if (this.confirmation.hasActivePending(agent, PUBLISH_OPERATION_KEY)) {
      throw new Error('当前已有等待确认的扩展发布批次，请先在对话中处理该批次')
    }
    if (drafts.length <= 0 || drafts.length > MAX_PUBLISH_BATCH_SIZE) {
      throw new Error(`一次只能准备发布 1-${String(MAX_PUBLISH_BATCH_SIZE)} 个扩展`)
    }
    const inputs = drafts.map(draft => normalizeDraft(draft, this.createMutationId()))
    if (new Set(inputs.map(item => item.ownedRef)).size !== inputs.length) {
      throw new Error('同一批次不能重复发布同一个扩展')
    }
    const extensionIds = inputs.flatMap(item => item.extensionId === undefined ? [] : [item.extensionId])
    if (new Set(extensionIds).size !== extensionIds.length) {
      throw new Error('同一批次不能重复更新同一个已有扩展')
    }
    const callId = callContext?.callId ?? CallId(`ext-publish-prepare-${randomUUID()}`)
    const rootCallId = callContext?.rootCallId ?? callId
    let capturedItems: ArkmePreparedExtensionPublish[] = []
    const required = await this.confirmation.preparePending<ArkmePreparedExtensionPublish[]>({
      agent,
      callId,
      rootCallId,
      operationKey: PUBLISH_OPERATION_KEY,
      arguments: inputs.map(item => ({
        ownedRef: item.ownedRef,
        ...(item.extensionId === undefined ? {} : { extensionId: item.extensionId }),
        name: item.name,
        description: item.description,
        version: item.version,
        visibility: item.visibility,
        ...(item.changelog === undefined ? {} : { changelog: item.changelog }),
        ...(item.githubRepositoryUrl === undefined ? {} : { githubRepositoryUrl: item.githubRepositoryUrl }),
      })),
      forcePrepare: true,
      allowedActions: PUBLISH_ALLOWED_ACTIONS,
      verifyUserReply: messages => verifyExtensionNaturalConfirmationReply(
        messages, PUBLISH_ALLOWED_ACTIONS, [PUBLISH_NATURAL_ZH_RE, PUBLISH_NATURAL_EN_RE],
      ),
      busyMessage: '扩展发布操作正在处理，请勿重复提交',
      existingPendingMessage: '当前已有等待确认的扩展发布批次，请先在对话中处理该批次',
      prepare: async () => {
        const items: ArkmePreparedExtensionPublish[] = []
        for (const input of inputs) items.push(await this.options.preflight(input, signal))
        const preparedExtensionIds = items.flatMap(item => item.input.extensionId === undefined ? [] : [item.input.extensionId])
        if (new Set(preparedExtensionIds).size !== preparedExtensionIds.length) {
          throw new Error('同一批次不能重复更新同一个已有扩展')
        }
        capturedItems = items
        return items
      },
      question: items => `${publishQuestion(items ?? [])}（请在 ${String(Math.ceil(this.confirmationTtlMillis / 60_000))} 分钟内确认；过期后可重新准备。）`,
    })
    return {
      status: 'confirmation_required',
      count: capturedItems.length,
      question: required.question,
      items: capturedItems.map(prepared => {
        const item = prepared.input
        return {
          ownedRef: item.ownedRef,
          ...(item.extensionId === undefined ? {} : { extensionId: item.extensionId }),
          name: item.name,
          version: item.version,
          visibility: item.visibility,
          publishRoute: prepared.publishRoute,
          artifactContractVersion: prepared.artifactContractVersion,
          artifactKind: prepared.artifactKind,
          ...(prepared.nativeCapabilities === undefined ? {} : { nativeCapabilities: [...prepared.nativeCapabilities] }),
        }
      }),
      expiresAtMillis: required.expiresAtMillis,
    }
  }

  async confirm(
    agent: Agent,
    signal?: AbortSignal,
    callContext?: ExtensionConfirmationCallContext,
  ): Promise<ArkmeExtensionPublishBatchResult> {
    const callId = callContext?.callId ?? CallId(`ext-publish-confirm-${randomUUID()}`)
    const rootCallId = callContext?.rootCallId ?? callId
    return await this.confirmation.confirmPending<ArkmeExtensionPublishBatchResult, ArkmePreparedExtensionPublish[]>({
      agent,
      callId,
      rootCallId,
      operationKey: PUBLISH_OPERATION_KEY,
      missingMessage: '当前没有等待确认的扩展发布批次',
      expiredMessage: '扩展发布确认已过期，请重新准备发布',
      notConfirmedMessage: '需要用户在准备发布后的新消息中明确确认',
      busyMessage: '扩展发布操作正在处理，请勿重复提交',
      execute: async preparedItems => {
        const batch = preparedItems ?? []
        for (const prepared of batch) {
          const current = await this.options.preflight(prepared.input, signal)
          if (current.sourceFingerprint !== prepared.sourceFingerprint
            || current.input.extensionId !== prepared.input.extensionId) {
            throw new Error(`扩展“${prepared.input.name}”的源码或 Bundle 已变化，或发布目标已变化，请重新准备并确认发布`)
          }
        }
        const items: ArkmeExtensionPublishBatchResult['items'] = []
        for (const prepared of batch) {
          const input = prepared.input
          try {
            const result = await this.options.publish(input, signal)
            if (result.status !== 'published') {
              throw publishFailure(new Error(`扩展发布尚未完成，当前状态：${result.execution_state ?? result.status}`), result)
            }
            items.push({
              ownedRef: input.ownedRef,
              name: input.name,
              version: input.version,
              status: 'published',
              extensionId: result.extension_id,
              ...(result.publish_session_id === undefined ? {} : { publishSessionId: result.publish_session_id }),
              publishRoute: prepared.publishRoute,
              artifactContractVersion: prepared.artifactContractVersion,
              artifactKind: prepared.artifactKind,
            })
          } catch (error) {
            const receipt = error instanceof ArkmePluginError ? error.publishReceipt : undefined
            items.push({
              ownedRef: input.ownedRef,
              name: input.name,
              version: input.version,
              status: 'failed',
              message: error instanceof Error ? error.message : String(error),
              ...(receipt === undefined ? {} : {
                receipt,
                extensionId: receipt.extension_id,
                ...(receipt.publish_session_id === undefined ? {} : { publishSessionId: receipt.publish_session_id }),
              }),
              publishRoute: prepared.publishRoute,
              artifactContractVersion: prepared.artifactContractVersion,
              artifactKind: prepared.artifactKind,
            })
          }
        }
        const published = items.filter(item => item.status === 'published').length
        return {
          status: published === items.length ? 'published' : 'completed_with_failures',
          published,
          failed: items.length - published,
          items,
        }
      },
    })
  }
}

function normalizeDraft(draft: ArkmeExtensionPublishDraft, clientMutationId: string): ArkmeMyExtensionPublishInput {
  const ownedRef = draft.ownedRef.trim()
  const extensionId = draft.extensionId?.trim() ?? ''
  const name = draft.name.trim()
  const description = draft.description.trim()
  const version = draft.version.trim()
  if (ownedRef === '' || name === '' || version === '') throw new Error('发布扩展、名称和版本不能为空')
  if (extensionId !== '' && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(extensionId)) {
    throw new Error('已有扩展身份无效')
  }
  if (!['private', 'unlisted', 'public'].includes(draft.visibility)) throw new Error('扩展可见范围无效')
  const changelog = draft.changelog?.trim() ?? ''
  const githubRepositoryUrl = normalizeGitHubRepositoryURL(draft.githubRepositoryUrl)
  return {
    ownedRef,
    ...(extensionId === '' ? {} : { extensionId }),
    name,
    description,
    version,
    visibility: draft.visibility,
    ...(changelog === '' ? {} : { changelog }),
    ...(githubRepositoryUrl === undefined ? {} : { githubRepositoryUrl }),
    clientMutationId,
  }
}

function publishQuestion(items: ArkmePreparedExtensionPublish[]): string {
  if (items.length === 1) {
    const item = items[0]!
    return `是否确认发布“${item.input.name}” ${item.input.version}，可见范围为${visibilityLabel(item.input.visibility)}${sourceConfirmation(item)}？`
  }
  return `是否确认一次发布以下 ${String(items.length)} 个扩展？\n${items
    .map(item => `- ${item.input.name} ${item.input.version}，${visibilityLabel(item.input.visibility)}${sourceConfirmation(item)}`)
    .join('\n')}`
}

function sourceConfirmation(prepared: ArkmePreparedExtensionPublish): string {
  const input = prepared.input
  const contract = prepared.publishRoute === 'profile-native-v3'
    ? `，发布方式：V3 原生 DSH Package${(prepared.nativeCapabilities?.length ?? 0) === 0 ? '（未检测到额外原生能力）' : `（原生能力：${prepared.nativeCapabilities!.join('、')}）`}`
    : '，发布方式：V2 沙箱 Bundle（当前会话 Dynamic Cordis Package）'
  const github = input.githubRepositoryUrl === undefined
    ? ''
    : `，GitHub 来源：${input.githubRepositoryUrl}`
  return `${input.extensionId === undefined ? '' : `，更新已有扩展 ${input.extensionId}`}${contract}${github}`
}

function visibilityLabel(visibility: ArkmeExtensionVisibility): string {
  switch (visibility) {
    case 'private': return '仅自己'
    case 'unlisted': return '通过链接访问'
    case 'public': return '公开'
  }
}
