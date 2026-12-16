import { useEffect, useRef, useState } from 'react'
import type { ArkmeTeam } from '../types.js'
import { PublishDialog } from './ArkmeWorldSurface.js'
import { arkmeUi } from './ui-controller.js'
import { registerWorldPublish, takeWorldPublishTeam, type WorldPublishRequest } from './world-publish-entry.js'

interface ActiveWorldPublishRequest {
  scope: string
  content: WorldPublishRequest
  team?: ArkmeTeam | undefined
  cleanup: () => void
}

export function useWorldPublishHost({ accountKey, navigationKey, actorName, actorAvatarRef, onPublished }: {
  accountKey: string | undefined; navigationKey: string; actorName?: string | undefined; actorAvatarRef?: string | undefined; onPublished(message: string): void
}) {
  const scope = `${accountKey}:${navigationKey}`
  const [request, setRequest] = useState<ActiveWorldPublishRequest>()
  const activeRef = useRef<ActiveWorldPublishRequest>()
  const replaceActive = (next: ActiveWorldPublishRequest | undefined) => {
    const previous = activeRef.current
    if (previous === next) return
    previous?.cleanup()
    activeRef.current = next
    setRequest(next)
  }
  useEffect(() => {
    replaceActive(undefined)
    let lastPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
    const offPrivacy = arkmeUi.subscribe(() => {
      const nextPrivacyRevision = arkmeUi.getSelfPrivacyRevision()
      if (nextPrivacyRevision === lastPrivacyRevision) return
      lastPrivacyRevision = nextPrivacyRevision
      // Read the synchronous active request so same-batch open/replacement + withdrawal never reads a stale render ref.
      if (activeRef.current?.content.privacyScope !== 'self') return
      replaceActive(undefined)
    })
    const off = registerWorldPublish((content, signal) => {
      signal?.throwIfAborted()
      if (!accountKey || accountKey !== content.accountKey) throw new Error('账号已变化，请重新打开发布窗口')
      const entry: ActiveWorldPublishRequest = {
        scope,
        content,
        team: takeWorldPublishTeam(accountKey),
        cleanup: () => { signal?.removeEventListener('abort', abort) },
      }
      const abort = () => {
        if (activeRef.current === entry) replaceActive(undefined)
      }
      signal?.addEventListener('abort', abort, { once: true })
      replaceActive(entry)
    })
    return () => { off(); offPrivacy(); replaceActive(undefined) }
  }, [accountKey, scope])
  return request?.scope === scope ? <PublishDialog key={`${scope}:${request.content.origin.sourceRef}:${request.content.origin.itemUid}`}
    origin={request.content.origin} initialTeam={request.team} actorName={actorName} actorAvatarRef={actorAvatarRef}
    onClose={() => { if (activeRef.current === request) replaceActive(undefined) }}
    onPublished={result => {
      if (activeRef.current === request) replaceActive(undefined)
      onPublished(result.visibility === 'pending_review' ? '已提交审核' : '已发布到世界')
    }} /> : null
}
