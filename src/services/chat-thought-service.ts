// PARITY_SPEC: docs/feature-parity/arko-companion-thought.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type { ArkmeRecordThought, ArkmeRecordThoughts } from '../record-thought-contract.js'
import { ArkmePluginError, objectValue, type ServiceRuntime } from './service.js'

type Target = { kind: 'owned' | 'chat'; viewerUserId: number; recordUid: string; chatSessionUid?: string; relationUid?: string; chatAccessRef?: string }
type Resolve = (sourceRef: string, actionRef: string) => Promise<Target>
const text = (value: unknown, max = 16_384): string => typeof value === 'string' ? value.slice(0, max).trim() : ''

/** Signed message references bind both the viewer and the conversation. The owner API revalidates current visibility/version. */
export async function readChatThoughts(runtime: ServiceRuntime, expectedScope: string, sourceRef: string, input: unknown, resolve: Resolve, signal?: AbortSignal): Promise<ArkmeRecordThoughts> {
  const session = await runtime.requireSession(), scope = `${runtime.config.environment}:${session.userId}`
  const changed = () => new ArkmePluginError('chat-thought-account-changed', '账号已切换，请重新读取想法', false, 409)
  if (expectedScope !== scope) throw changed()
  if (!sourceRef || !Array.isArray(input) || input.length > 50 || input.some(ref => typeof ref !== 'string' || !ref || ref.length > 262_144))
    throw new ArkmePluginError('chat-thought-query-invalid', '想法查询的消息范围无效', false, 400)
  const targets = await Promise.all([...new Set(input as string[])].map(ref => resolve(sourceRef, ref)))
  signal?.throwIfAborted()
  if (!targets.length) return { accountScope: scope, items: [] }
  const chatSessionUid = targets[0]?.chatSessionUid, chatAccessRef = targets[0]?.chatAccessRef
  if (!chatSessionUid || targets.some(target => target.kind !== 'chat' || target.viewerUserId !== session.userId || target.chatSessionUid !== chatSessionUid || target.chatAccessRef !== chatAccessRef || !target.relationUid || !target.recordUid))
    throw new ArkmePluginError('chat-thought-query-invalid', '想法查询的消息范围无效', false, 403)
  if (`${runtime.config.environment}:${(await runtime.requireSession()).userId}` !== scope) throw changed()
  const relations = new Map(targets.map(target => [target.relationUid!, target.recordUid]))
  const result = await runtime.authenticatedIntelligentPost<Record<string, unknown>>('/api/v1/chat-thought/list',
    { chat_session_uid: chatSessionUid, rel_uids: [...relations.keys()] }, session, signal, { lane: 'background-read', publishServiceCooldown: false, ...(chatAccessRef ? {chatAccessRef,cacheMs:0,bypassCache:true} : {}) })
  signal?.throwIfAborted()
  if (`${runtime.config.environment}:${(await runtime.requireSession()).userId}` !== scope) throw changed()
  if (!Array.isArray(result.items)) throw new ArkmePluginError('chat-thought-response-invalid', '想法暂时无法读取，请稍后重试', true)
  const items = new Map<string, ArkmeRecordThought>()
  for (const raw of result.items) {
    const row = objectValue(raw), recordUid = relations.get(text(row.rel_uid, 256)), scene = row.scene, status = row.status, generation = row.generation
    if (row.chat_session_uid !== chatSessionUid || !recordUid || ![1, 2, 3, 4, 5].includes(scene as number)
      || ![1, 2, 3, 4].includes(status as number) || !Number.isSafeInteger(generation) || (generation as number) < 1
      || row.visibility !== (scene === 2 ? 2 : 1)) continue
    // Zero-noise & suggestion retirement guard: automatic companion thoughts (scene 4/5)
    // never expose generating/failed noise or legacy structured reply-suggestion cards.
    if (scene === 4 || scene === 5) {
      if (status === 1 || status === 3) continue
      if (scene === 5 && row.display !== undefined && row.display !== null) continue
    }
    const id = `${recordUid}:${String(scene)}`, previous = items.get(id)
    if (previous && previous.generation! >= (generation as number)) continue
    const content = text(row.content, 131_072)
    if ((scene === 4 || scene === 5) && status === 2 && !content) continue
    const speechMood = text(row.speech_mood, 64), speechLead = text(row.speech_lead, 200)
    items.set(id, { id, recordUid, biz: (scene as number) <= 3 ? 2 : 1, scene: scene as 1 | 2 | 3 | 4 | 5,
      visibility: scene === 2 ? 'members' : 'user', status: (['generating', 'ready', 'failed', 'invalidated'] as const)[(status as number) - 1]!,
      ...(typeof row.reply_target_ref === 'string' && row.reply_target_ref.length <= 4096 && row.reply_target_ref ? { replyTargetRef: row.reply_target_ref } : {}),
      generation: generation as number, content,
      ...(speechMood ? { speechMood } : {}), ...(speechLead ? { speechLead } : {}) })
  }
  return { accountScope: scope, items: [...items.values()] }
}
