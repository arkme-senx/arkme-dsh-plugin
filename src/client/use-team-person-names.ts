// PARITY_SPEC: docs/feature-parity/contact-remark-unified.md (跨端对齐必读：统一联系人备注、墓碑防复活与隐私隔离)
import { useEffect, useRef, useState } from 'react'
import type { TeamConversation, TeamIdentity } from '../team-app-contract.js'
import { callArkme } from './api.js'
import { subscribeContactRemarksInvalidated } from './contact-remark-events.js'

/** Remarks are viewer-owned, optional enrichment; never delay the timeline on them. */
export function useTeamPersonNames(conversation: TeamConversation, accountKey: string, people: readonly TeamIdentity[]) {
  const scope = `${accountKey}:${conversation.key}`
  const [state, setState] = useState<{ scope: string; names: Record<string, string> }>({ scope, names: {} })
  const [refresh, setRefresh] = useState(0)
  const current = useRef({ conversation, people }); current.current = { conversation, people }
  const keys = [...new Set(people.filter(p => p.personRef && p.personKey).map(p => p.personKey!))].sort().join(',')
  useEffect(() => {
    const update = () => setRefresh(v => v + 1)
    window.addEventListener('focus', update)
    const unsubscribe = subscribeContactRemarksInvalidated(event => {
      if (event.accountScope !== undefined && event.accountScope !== accountKey) return
      if (event.origin === 'local' && event.personKey && event.remark !== undefined) {
        setState(old => ({
          scope,
          names: { ...(old.scope === scope ? old.names : {}), [event.personKey!]: event.remark!.trim() },
        }))
      } else {
        setState(old => (old.scope === scope ? { scope, names: {} } : old))
      }
      setRefresh(v => v + 1)
    })
    return () => {
      window.removeEventListener('focus', update)
      unsubscribe()
    }
  }, [accountKey, scope])
  useEffect(() => {
    if (conversation.side !== 'team' || !keys) return
    const abort = new AbortController()
    const refs = [...new Map(current.current.people.filter(p => p.personRef && p.personKey).map(p => [p.personKey!, p.personRef!])).values()]
    void (async () => {
      for (let i = 0; i < refs.length && !abort.signal.aborted; i += 50) {
        const result = await callArkme<{ items: Array<{ personKey: string; remark: string }> }>('team.app.people.remarks', {
          conversationRef: current.current.conversation.ref, expectedAccountKey: accountKey, personRefs: refs.slice(i, i + 50),
        }, abort.signal, { priority: 'background' })
        if (abort.signal.aborted) return
        setState(old => ({ scope, names: { ...(old.scope === scope ? old.names : {}),
          ...Object.fromEntries(result.items.map(item => [item.personKey, item.remark.trim()])) } }))
      }
    })().catch(() => { /* A remark lookup failure must not replace known names or reset reading. */ })
    return () => abort.abort()
  }, [scope, keys, refresh, conversation.side])
  return <T extends TeamIdentity>(identity: T): T => {
    // Privacy red line: never overlay or emit personal remarks on side === 'external'.
    if (conversation.side !== 'team') {
      if (identity.remark === undefined) return identity
      const { remark: _stripped, ...rest } = identity
      return rest as T
    }
    const hasResolved = state.scope === scope && identity.personKey !== undefined
      && Object.prototype.hasOwnProperty.call(state.names, identity.personKey)
    const remark = hasResolved ? state.names[identity.personKey!]! : (identity.remark?.trim() ?? '')
    const baseNickname = identity.publicNickname ?? identity.nickname
    const name = remark || baseNickname
    const nextRemark = remark
    if (name === identity.nickname && (identity.remark ?? '') === nextRemark) return identity
    return {
      ...identity,
      publicNickname: baseNickname,
      nickname: name,
      ...(nextRemark === '' ? { remark: undefined } : { remark: nextRemark }),
    }
  }
}
