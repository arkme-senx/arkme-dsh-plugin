import type {
  ArkmeCachedQueryResult, ArkmeConversationWriteResult, ArkmeIdMutationResult, ArkmeUserProfileSnapshot,
} from '../../types.js'

export const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** Neutralizes closing XML boundary tags (case/whitespace variants included) inside untrusted data payloads. */
export function escapeXmlBoundary(text: string, tagName: string): string {
  const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(
    new RegExp(`<\\s*/\\s*${escapedTag}(?=[\\s/>]|$)`, 'gi'),
    match => match.replace('/', '\\/'),
  )
}

export function wrapXmlBoundary(tagName: string, body: string, label?: string): string {
  const safeBody = escapeXmlBoundary(body, tagName)
  if (label === undefined) return `<${tagName}>\n${safeBody}\n</${tagName}>`
  return `${escapeXmlBoundary(label, tagName)}\n<${tagName}>\n${safeBody}\n</${tagName}>`
}

export function formatRecordResult(label: string, result: ArkmeCachedQueryResult): string {
  const bodyLines: string[] = []
  let characters = `${label}: count=${String(result.items.length)}, cache_complete=${String(result.cacheComplete)}, cached_at_millis=${String(result.cachedAtMillis)}\n<data_from_arkme>`.length
  let emitted = 0
  for (const item of result.items) {
    const raw = item.textContent || item.title || '[非文本快记]'
    const text = raw.length > 2_000 ? `${raw.slice(0, 2_000)}…[单条已截断]` : raw
    const state = item.localState === undefined ? '' : ` state=${item.localState}`
    const line = `- [${new Date(item.sendAtMillis).toISOString()}] uid=${item.recordUid}${state}\n${text}`
    if (characters + line.length > 20_000) break
    bodyLines.push(line)
    characters += line.length
    emitted += 1
  }
  if (emitted === 0) bodyLines.push('(无匹配记录)')
  if (emitted < result.items.length) bodyLines.push(`[输出已截断：返回 ${String(emitted)}/${String(result.items.length)} 条]`)
  const header = `${label}: count=${String(result.items.length)}, cache_complete=${String(result.cacheComplete)}, cached_at_millis=${String(result.cachedAtMillis)}`
  return wrapXmlBoundary('data_from_arkme', bodyLines.join('\n'), header)
}

export function taggedJSON(label: string, value: unknown): string {
  const json = JSON.stringify(value, undefined, 2)
  return wrapXmlBoundary('data_from_arkme', json, label)
}

export function formatWriteResult(result: ArkmeConversationWriteResult): string {
  return [
    'saved_to_arkme_default_category=true',
    `record_uid=${result.recordUid}`,
    `local_state=${result.localState}`,
    `remote_status=${String(result.status)}`,
    ...(result.error === undefined ? [] : [`remote_sync_error=${JSON.stringify(result.error)}`]),
  ].join('\n')
}

export function formatProfileResult(snapshot: ArkmeUserProfileSnapshot): string {
  const header = `Arkme 个人资料: cached_at_millis=${String(snapshot.cachedAtMillis)}, revision=${String(snapshot.revision)}`
  return wrapXmlBoundary('data_from_arkme_profile', JSON.stringify(snapshot.profile, undefined, 2), header)
}

export function formatArkmeIdMutationResult(result: ArkmeIdMutationResult): string {
  const header = `Arkme ID 设置: arkme_id_changed=${String(result.changed)}, can_update_again=${String(result.canUpdate)}, revision=${String(result.revision)}`
  return wrapXmlBoundary('data_from_arkme_profile', JSON.stringify({ arkmeId: result.arkmeId }, undefined, 2), header)
}
