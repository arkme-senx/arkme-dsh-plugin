import { useEffect, useState } from 'react'
import { IconWarningOutlineMedium, Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import { ARKME_DEEPLINK_ERROR_EVENT } from './arkme-deeplink-consumer.js'
import { PRIVATE_CHAT_DEEPLINK_ERROR_EVENT } from './private-chat-deeplink.js'

/** Surface deep-link open failures as a non-blocking toast. */
export function ArkmePrivateChatDeepLinkFeedback() {
  const [notice, setNotice] = useState<{ id: number; message: string }>()
  useEffect(() => {
    let seq = 0
    const onError = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail
      if (typeof detail !== 'string' || detail.trim() === '') return
      seq += 1
      setNotice({ id: seq, message: detail })
    }
    window.addEventListener(PRIVATE_CHAT_DEEPLINK_ERROR_EVENT, onError)
    window.addEventListener(ARKME_DEEPLINK_ERROR_EVENT, onError)
    return () => {
      window.removeEventListener(PRIVATE_CHAT_DEEPLINK_ERROR_EVENT, onError)
      window.removeEventListener(ARKME_DEEPLINK_ERROR_EVENT, onError)
    }
  }, [])
  return notice === undefined ? null : <Toast key={notice.id} text={notice.message}
    anchor={document.body} icon={<IconWarningOutlineMedium />} onDone={() => { setNotice(undefined) }} />
}
