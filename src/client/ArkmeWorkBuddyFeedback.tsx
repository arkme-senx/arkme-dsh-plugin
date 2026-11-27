import { useEffect, useState } from 'react'
import { Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import { CheckCircle } from '@phosphor-icons/react/CheckCircle'
import { tr } from './locale.js'
import {
  WORKBUDDY_AUTHORIZATION_STATUS, stopWatchingWorkBuddyAuthorization, workBuddyAccountScope,
  type WorkBuddyAuthorizationStatus,
} from './workbuddy-authorization.js'

export function ArkmeWorkBuddyFeedback() {
  const [notice, setNotice] = useState<string>()
  useEffect(() => {
    const handleStatus = (event: Event) => {
      const status = (event as CustomEvent<WorkBuddyAuthorizationStatus>).detail
      if (status.state !== 'connected' || status.accountScope !== workBuddyAccountScope()) return
      console.info('dsh-arkme: WorkBuddy authorization confirmed', JSON.stringify({ foreground: status.foreground }))
      if (status.foreground && !document.querySelector('.arkme-external-ai-dialog[open]')) setNotice(status.grant.id)
    }
    window.addEventListener(WORKBUDDY_AUTHORIZATION_STATUS, handleStatus)
    return () => {
      window.removeEventListener(WORKBUDDY_AUTHORIZATION_STATUS, handleStatus)
      stopWatchingWorkBuddyAuthorization()
    }
  }, [])
  return notice === undefined ? null : <Toast key={notice} text={tr('WorkBuddy 已连接')}
    anchor={document.body} icon={<CheckCircle size={18} />} onDone={() => setNotice(undefined)} />
}
