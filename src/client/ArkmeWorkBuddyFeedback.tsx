import { useEffect, useState } from 'react'
import { Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import { CheckCircle } from '@phosphor-icons/react/CheckCircle'
import {
  WORKBUDDY_AUTHORIZATION_STATUS, externalAiConnectedLabel, stopWatchingWorkBuddyAuthorization, workBuddyAccountScope,
  type ExternalAiWatchTarget, type WorkBuddyAuthorizationStatus,
} from './workbuddy-authorization.js'

export function ArkmeWorkBuddyFeedback() {
  const [notice, setNotice] = useState<{ id: string; target: ExternalAiWatchTarget }>()
  useEffect(() => {
    const handleStatus = (event: Event) => {
      const status = (event as CustomEvent<WorkBuddyAuthorizationStatus>).detail
      if (status.state !== 'connected' || status.accountScope !== workBuddyAccountScope()) return
      const target = status.target ?? 'workbuddy'
      console.info('dsh-arkme: external AI authorization confirmed', JSON.stringify({ target, foreground: status.foreground }))
      if (status.foreground && !document.querySelector('.arkme-external-ai-dialog[open]')) {
        setNotice({ id: status.grant.id, target })
      }
    }
    window.addEventListener(WORKBUDDY_AUTHORIZATION_STATUS, handleStatus)
    return () => {
      window.removeEventListener(WORKBUDDY_AUTHORIZATION_STATUS, handleStatus)
      stopWatchingWorkBuddyAuthorization()
    }
  }, [])
  return notice === undefined ? null : <Toast key={notice.id} text={externalAiConnectedLabel(notice.target)}
    anchor={document.body} icon={<CheckCircle size={18} />} onDone={() => setNotice(undefined)} />
}
