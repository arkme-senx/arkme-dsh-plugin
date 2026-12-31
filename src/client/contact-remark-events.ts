// PARITY_SPEC: docs/feature-parity/contact-remark-unified.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

export interface ContactRemarkInvalidationEvent {
  accountScope?: string
  /** Optional hint when a local write knows the exact saved remark. */
  targetUserId?: number
  remark?: string
  revision?: number
  sourceRef?: string
  contactRef?: string
  teamConversationKey?: string
  personKey?: string
  origin: 'local' | 'realtime'
}

type ContactRemarkInvalidationListener = (event: ContactRemarkInvalidationEvent) => void

const listeners = new Set<ContactRemarkInvalidationListener>()

export function notifyContactRemarksInvalidated(event: ContactRemarkInvalidationEvent): void {
  for (const listener of listeners) {
    listener(event)
  }
}

export function subscribeContactRemarksInvalidated(listener: ContactRemarkInvalidationListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
