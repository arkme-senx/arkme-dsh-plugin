// PARITY_SPEC: docs/feature-parity/arko-companion-thought.md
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
  const latest = new Map<string, { generation: number; item?: ArkmeRecordThought }>()
  for (const raw of result.items) {
    const row = objectValue(raw), recordUid = relations.get(text(row.rel_uid, 256)), scene = row.scene, status = row.status, generation = row.generation
    if (row.chat_session_uid !== chatSessionUid || !recordUid || ![1, 2, 3, 4, 5].includes(scene as number)
      || ![1, 2, 3, 4].includes(status as number) || !Number.isSafeInteger(generation) || (generation as number) < 1
      || row.visibility !== (scene === 2 ? 2 : 1)) continue
    const id = `${recordUid}:${String(scene)}`, previous = latest.get(id)
    if (previous && previous.generation >= (generation as number)) continue
    const content = text(row.content, 131_072)
    // Zero-noise & legacy retirement guard: automatic companion thoughts (scene 4/5) suppress
    // legacy structured display cards, non-ready generating/failed, and empty ready rows while
    // advancing latest generation so stale generations can never resurrect.
    if (scene === 4 || scene === 5) {
      if ((row.display !== undefined && row.display !== null) || status === 1 || status === 3 || (status === 2 && !content)) {
        latest.set(id, { generation: generation as number })
        continue
      }
    }
    const speechMood = text(row.speech_mood, 64), speechLead = text(row.speech_lead, 200)
    latest.set(id, { generation: generation as number, item: { id, recordUid, biz: (scene as number) <= 3 ? 2 : 1, scene: scene as 1 | 2 | 3 | 4 | 5,
      visibility: scene === 2 ? 'members' : 'user', status: (['generating', 'ready', 'failed', 'invalidated'] as const)[(status as number) - 1]!,
      ...(typeof row.reply_target_ref === 'string' && row.reply_target_ref.length <= 4096 && row.reply_target_ref ? { replyTargetRef: row.reply_target_ref } : {}),
      generation: generation as number, content: status === 4 ? '' : content,
      ...(speechMood ? { speechMood } : {}), ...(speechLead ? { speechLead } : {}) } })
  }
  return { accountScope: scope, items: [...latest.values()].flatMap(entry => entry.item ? [entry.item] : []) }
}
