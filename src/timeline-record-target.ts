import { recordOwnerId, type RecordOwnerId } from './record-owner-id.js'

export interface ConversationRecordTarget {
  sequence?: number | undefined
  itemUid: string
  recordOwnerUserId?: RecordOwnerId | undefined
}

export function matchesConversationRecord(item: { itemUid?: unknown; recordOwnerUserId?: unknown; sequence?: unknown }, target: ConversationRecordTarget): boolean {
  const owner = recordOwnerId(target.recordOwnerUserId)
  return item.itemUid === target.itemUid && (owner === 0 || recordOwnerId(item.recordOwnerUserId) === owner)
    && (target.sequence === undefined || Number(item.sequence) === target.sequence)
}

/** Explicit owner and sequence identify an occurrence. Older rows lacking a field only match when unambiguous. */
export function findConversationRecord<T>(
  rows: readonly T[], target: ConversationRecordTarget,
  identity: (row: T) => { itemUid?: unknown; recordOwnerUserId?: unknown; sequence?: unknown } | undefined,
): T | undefined {
  const owner = recordOwnerId(target.recordOwnerUserId)
  let legacy: T | undefined
  let candidates = 0
  for (const row of rows) {
    const item = identity(row)
    if (!item || item.itemUid !== target.itemUid) continue
    candidates++
    const candidateOwner = recordOwnerId(item.recordOwnerUserId)
    const sequence = Number(item.sequence) || undefined
    if (owner && candidateOwner && candidateOwner !== owner) continue
    if (target.sequence && sequence && sequence !== target.sequence) continue
    if ((!owner || candidateOwner) && (!target.sequence || sequence)) return row
    legacy = row
  }
  return candidates === 1 ? legacy : undefined
}
