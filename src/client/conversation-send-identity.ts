import type { ArkmeTimelineItem } from '../types.js'

type SendIdentity = Pick<ArkmeTimelineItem, 'itemUid' | 'timelineOrderTie' | 'isMe'>

/** Local sends and canonical rows can share a record UID across distinct occurrences. */
export function matchesConversationSend(local: SendIdentity, row: SendIdentity): boolean {
  return local.itemUid === row.itemUid && local.isMe === row.isMe
    && (!local.timelineOrderTie || !row.timelineOrderTie || local.timelineOrderTie === row.timelineOrderTie)
}

/** Index once per window. Old cached rows without a relation can still settle their own receipts. */
export function conversationSendIndex(rows: readonly SendIdentity[]) {
  const ids = new Map<string, Set<string>>()
  for (const row of rows) {
    if (!row.isMe) continue
    const ties = ids.get(row.itemUid) ?? new Set<string>()
    ties.add(row.timelineOrderTie ?? '')
    ids.set(row.itemUid, ties)
  }
  return (uid: string, relation?: string): boolean => {
    const ties = ids.get(uid)
    return ties !== undefined && (!relation || ties.has('') || ties.has(relation))
  }
}
