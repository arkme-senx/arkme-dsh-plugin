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

const EXTENSION_QUESTION_ZH_RE = /(?:有什么区别|什么区别|区别(?:在|是)?(?:哪|什么)|什么意思|什么是|为啥|为什么|怎么(?:样|办|弄|发|换|加|设|算|会)?|多少(?:钱|张|个)?|是否|会不会|能不能|可不可以|行不行|对不对|是不是|发给谁|发到哪|发给哪|给谁看|谁能看|谁会收到|哪个|哪种|哪条|哪张|谁啊|是谁|是什么|(?:吗|呢|么)[。！!.\s]*$)/u
const EXTENSION_QUESTION_EN_RE = /^(?:what|why|how|which|who|when|where|is\s+(?:it|this|that|there)|are\s+(?:these|those|they)|can\s+(?:i|you|we)|could\s+(?:i|you|we)|will\s+(?:it|this|that|they)|would\s+(?:i|you|we|it|this|that)|should\s+(?:i|we)|does\s+(?:it|this|that)|do\s+(?:i|we|you|they))\b/iu
const EXTENSION_REJECT_ZH_RE = /(?:取消|放弃|停止|终止|撤回|拒绝|算了|不要(?!紧)|不用了|不同意|不行|不可以|不对|不需要|先别|暂不|先不|暂时不|(?<![区特分个告离送道辨识判类])别(?:发|删|执行|改|调|做|创建|加|移|播|打|弄|继续|上传|导入|提交|换|替换|更新|发布|上架|传|设|放)|(?<![\u4e00-\u9fa5])别(?=$|[，,。.！!])|不(?:发|删|换|更新|发布|上架|添加|追加|上传|替换|设置|确认|加)|改发|换成|改成|改为|另发|替换成|转给|改到|改去|换个|换一张|另一张|改用)/u
const EXTENSION_REJECT_EN_RE = /\b(?:no(?!\s+problem\b)|nope|nah|cancel|cancelled|canceled|abort|stop|don'?t|do\s+not|not\s+(?:now|yet|this|that)|never|reject|deny|decline|skip|hold\s+off|never\s*mind)\b/iu
const EXTENSION_CONDITION_OR_SUBSET_RE = /(?:发给谁|发到哪|发给哪|给谁看|谁能看|谁会收到|确认一下|等一下|等等|稍等|我想想|考虑一下|先等等|先别急|如果|只要|前提|仅当|除非|但是|不过|仅限|改为公开|改为私密|公开可见|团队可见|私有发布|换一张|另一张|改一下|再看|要不|只(?:发|上架|更新|添加|追加|上传|传|选|要)|除了|去掉|剔除|排除|跳过|先(?:发|上架|更新|添加|追加|上传)(?:第|前|这[一二两三四五六七八九十\d])|第[一二两三四五六七八九十\d]+(?:个|张|批|项|件|款|份|条)|前[一二两三四五六七八九十\d]+(?:个|张|批|项|件|款|份|条)|后[一二两三四五六七八九十\d]+(?:个|张|批|项|件|款|份|条))|\b(?:if|unless|only(?:\s+if)?|just|except|but|provided|wait|hold\s+on|instead|different|another|change|private|public|visibility|first|last|second|third|exclude|without|subset)\b/iu
const GENERIC_APPROVE_ZH_RE = /^(?:(?:嗯|好(?:的|吧|呀)?|行(?:的|吧)?|可以(?:的|吧)?|没问题|不要紧|是(?:的)?|对(?:的)?|请)[，,、\s]*)?(?:确认(?:执行)?|同意(?:执行)?|批准|允许|继续|就按这个来|按这个来|没问题|好(?:的|吧)?|行(?:的|吧)?|可以(?:的|吧)?|执行)(?:[，,、\s]*(?:吧|呀|啊|啦|了|谢谢))?$/u
const GENERIC_APPROVE_EN_RE = /^(?:(?:yes|yep|yeah|ok|okay|sure|please|alright|all\s+right|no\s+problem)[,\s]+)?(?:confirm(?:ed)?|approve[d]?|allow|proceed|go\s+ahead|yes|yep|yeah|ok|okay|sure|no\s+problem)(?:[,\s]+(?:please|now|thanks|thank\s+you|go\s+ahead|proceed|do\s+it|it|this|that))*$/iu
const GENERIC_EXACT_ACTION_APPROVE_ZH_RE = /^(?:(?:嗯|好(?:的|吧|呀)?|行(?:的|吧)?|可以(?:的|吧)?|没问题|不要紧|是(?:的)?|对(?:的)?|请)[，,、\s]*)?(?:确认|同意|批准|允许)[，,、\s]*([\u4e00-\u9fa5]{1,8})(?:[，,、\s]*(?:吧|呀|啊|啦|了|谢谢))?$/u
const PUBLISH_NATURAL_ZH_RE = /^(?:(?:嗯|好(?:的|吧|呀)?|行(?:的|吧)?|可以(?:的|吧)?|没问题|不要紧|是(?:的)?|对(?:的)?|请|那就|就)[，,、\s]*)?(?:(?:把)?(?:(?:这|那)(?:[批些]|俩|[一二两三四五六七八九十\d]+[个批项件款份]?|个)?|它们|原扩展)?(?:都|全部|一起|一块)?(?:可以|能|直接|继续)?(?:确认|同意|批准|允许|继续|直接|按这个|就按这个|就按这[个套批])?(?:发布|发出去|发|上架|更新)(?:这[个批些]?原?扩展|原扩展|它们|吧|出去)?|(?:确认|同意|批准|允许)[，,、\s]*(?:发布|上架|更新|继续执行)|就(?:发|上架|更新))(?:[，,、\s]*(?:吧|呀|啊|啦|了|谢谢))?$/u
const PUBLISH_NATURAL_EN_RE = /^(?:(?:yes|yep|yeah|ok|okay|sure|please|alright|all\s+right|no\s+problem)[,\s]+)?(?:(?:go\s+ahead(?:\s+and)?|please|confirm(?:ed)?\s+to|confirm(?:ed)?(?:\s+and)?)\s+)?(?:publish|release|update|ship|submit)(?:\s+(?:it|them|this|that|both|all(?:\s+of\s+them)?|(?:these|those|the|all)\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:extensions?|updates?|items?)?|the\s+extensions?|the\s+updates?|the\s+batch))?(?:[,\s]+(?:please|now|thanks|thank\s+you))*$/iu

const CHINESE_DIGIT_VALUES: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
}

const ENGLISH_COUNT_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, both: 2,
}

function parseReplyCount(raw: string): number | undefined {
  const normalized = raw.trim().toLowerCase()
  if (/^\d+$/u.test(normalized)) {
    const parsed = Number(normalized)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  if (normalized in ENGLISH_COUNT_WORDS) return ENGLISH_COUNT_WORDS[normalized]
  if (normalized in CHINESE_DIGIT_VALUES) return CHINESE_DIGIT_VALUES[normalized]
  if (normalized.startsWith('十') && normalized.length === 2 && normalized[1]! in CHINESE_DIGIT_VALUES) {
    return 10 + CHINESE_DIGIT_VALUES[normalized[1]!]!
  }
  if (normalized.endsWith('十') && normalized.length === 2 && normalized[0]! in CHINESE_DIGIT_VALUES) {
    return CHINESE_DIGIT_VALUES[normalized[0]!]! * 10
  }
  if (normalized.length === 3 && normalized[1] === '十' && normalized[0]! in CHINESE_DIGIT_VALUES && normalized[2]! in CHINESE_DIGIT_VALUES) {
    return CHINESE_DIGIT_VALUES[normalized[0]!]! * 10 + CHINESE_DIGIT_VALUES[normalized[2]!]!
  }
  return undefined
}

function isClarifyingQuestion(text: string): boolean {
  return /[?？]/u.test(text) || EXTENSION_QUESTION_ZH_RE.test(text) || EXTENSION_QUESTION_EN_RE.test(text)
}

function isExplicitExtensionRejection(text: string): boolean {
  return EXTENSION_REJECT_ZH_RE.test(text) || EXTENSION_REJECT_EN_RE.test(text)
}

function matchesExpectedBatchCount(stripped: string, expectedCount: number): boolean {
  const targetCount = Math.max(1, Math.trunc(expectedCount))
  const zhCountRe = /(?<![第前后\d.])(\d+|[一二两三四五六七八九十]+)\s*(?:个|张|批|项|件|款|份|条)/gu
  for (const match of stripped.matchAll(zhCountRe)) {
    const parsed = parseReplyCount(match[1]!)
    if (parsed !== undefined && parsed !== targetCount) return false
  }
  const zhPairRe = /(?:这|那)俩/u
  if (zhPairRe.test(stripped) && targetCount !== 2) return false
  if (targetCount > 1 && /(?<!按)(?:这|那)\s*(?:张|个)(?!\s*(?:批次|批量|组))/u.test(stripped)) {
    return false
  }
  if (/\bboth\b/iu.test(stripped) && targetCount !== 2) return false
  const enCountRe = /\b(?:these|those|the|all)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/giu
  for (const match of stripped.matchAll(enCountRe)) {
    const parsed = parseReplyCount(match[1]!)
    if (parsed !== undefined && parsed !== targetCount) return false
  }
  if (targetCount > 1 && /\b(?:this|that)\s+(?:extension|preview\s+image|image|screenshot|pic|one)\b/iu.test(stripped)) {
    return false
  }
  return true
}

/**
 * Single whole-sentence classifier shared by extension publish and image mutations:
 * 1) Clarifying questions (`?`/`？` or interrogative clauses) are always `unrelated` so words like
 *    `区别` or `cancellation` never falsely cancel a pending confirmation.
 * 2) Explicit rejections require word-boundary English or anchored Chinese negation semantics.
 * 3) Conditions/visibility redirects/positional subsets are never approved.
 * 4) Explicit batch counts (`这两个`, `这两张`, `both`, `these two`, etc.) must match `expectedCount`.
 */
export function verifyExtensionNaturalConfirmationReply(
  messages: readonly ArkmeDirectUserMessage[],
  allowedActions: readonly string[],
  naturalApprovalPatterns: readonly RegExp[],
  expectedCount = 1,
): ArkmeConfirmationReplyDecision {
  for (const message of messages) {
    const trimmed = message.text.trim()
    if (trimmed === '' || isClarifyingQuestion(trimmed)) continue
    if (isExplicitExtensionRejection(trimmed)) return 'rejected'
  }
  if (messages.length !== 1) return 'unrelated'
  const single = messages[0]!.text.trim()
  if (single === '' || single.length > 80 || /[\r\n]/u.test(single)) return 'unrelated'
  if (isClarifyingQuestion(single) || EXTENSION_CONDITION_OR_SUBSET_RE.test(single)) return 'unrelated'
  const stripped = single.replace(/^[\s"'`“”‘’【】[\]()（）!！。.,，~～]+|[\s"'`“”‘’【】[\]()（）!！。.,，~～]+$/gu, '')
  if (stripped === '') return 'unrelated'
  if (!matchesExpectedBatchCount(stripped, expectedCount)) return 'unrelated'
  const exactActionMatch = GENERIC_EXACT_ACTION_APPROVE_ZH_RE.exec(stripped)
  if (exactActionMatch !== null && allowedActions.includes(exactActionMatch[1]!)) return 'approved'
  if (GENERIC_APPROVE_ZH_RE.test(stripped) || GENERIC_APPROVE_EN_RE.test(stripped)) return 'approved'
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
      verifyUserReply: (messages, preparedItems) => verifyExtensionNaturalConfirmationReply(
        messages,
        PUBLISH_ALLOWED_ACTIONS,
        [PUBLISH_NATURAL_ZH_RE, PUBLISH_NATURAL_EN_RE],
        preparedItems?.length ?? inputs.length,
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
    case 'team': return '仅团队内部'
    case 'unlisted': return '通过链接访问'
    case 'public': return '公开'
  }
}
