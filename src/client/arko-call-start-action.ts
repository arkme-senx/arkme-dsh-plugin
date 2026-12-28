// PARITY_SPEC: docs/feature-parity/arko-call-and-call-hub-presence.md (跨端对齐必读：桌面云端 Arko 延迟通话动作执行与去重)
import { callArkme } from './api.js'
import { registerClientAccountReset } from './client-account-reset.js'

export const ARKO_CALL_START_CLIENT_ACTION_KIND = 'client.call.start.v1'

const MAX_REPORTED_ACTION_UIDS = 256
const inflightActionPromises = new Map<string, Promise<boolean>>()
const reportedActionUids = new Set<string>()

export function resetArkoCallStartActionTracking(): void {
  inflightActionPromises.clear()
  reportedActionUids.clear()
}

registerClientAccountReset(() => {
  resetArkoCallStartActionTracking()
})

function rememberReportedActionUid(actionUid: string): void {
  if (reportedActionUids.size >= MAX_REPORTED_ACTION_UIDS) {
    const oldest = reportedActionUids.values().next().value
    if (oldest !== undefined) reportedActionUids.delete(oldest)
  }
  reportedActionUids.add(actionUid)
}

export async function handleArkoCallStartClientAction(input: {
  sessionId: number
  assistantMsgId: number
  runUid: string
  clientAction: Record<string, unknown>
}): Promise<boolean> {
  const kind = typeof input.clientAction.kind === 'string' ? input.clientAction.kind.trim() : ''
  if (kind !== ARKO_CALL_START_CLIENT_ACTION_KIND) return false
  const actionUid = typeof input.clientAction.action_uid === 'string' ? input.clientAction.action_uid.trim() : ''
  const toolCallId = typeof input.clientAction.tool_call_id === 'string' ? input.clientAction.tool_call_id.trim() : ''
  const toolName = typeof input.clientAction.tool_name === 'string' && input.clientAction.tool_name.trim() !== ''
    ? input.clientAction.tool_name.trim()
    : 'start_call'
  if (actionUid === '' || toolCallId === '') return false
  if (reportedActionUids.has(actionUid)) return true
  const existing = inflightActionPromises.get(actionUid)
  if (existing !== undefined) return await existing

  let task!: Promise<boolean>
  task = (async (): Promise<boolean> => {
    try {
      const policy = input.clientAction.policy && typeof input.clientAction.policy === 'object'
        ? (input.clientAction.policy as Record<string, unknown>)
        : {}
      const res = await callArkme<{ ok: boolean; status: string }>('arko.call.start', {
        sessionId: input.sessionId,
        assistantMsgId: input.assistantMsgId,
        runUid: input.runUid,
        actionUid,
        toolCallId,
        toolName,
        clientActionKind: kind,
        policy,
      })
      if (res?.ok) rememberReportedActionUid(actionUid)
      return Boolean(res?.ok)
    } catch {
      return false
    } finally {
      if (inflightActionPromises.get(actionUid) === task) {
        inflightActionPromises.delete(actionUid)
      }
    }
  })()
  inflightActionPromises.set(actionUid, task)
  return await task
}
