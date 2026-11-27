import { forwardRef, type ComponentPropsWithoutRef } from 'react'
import { arkmeConversationMessageLayout as layout } from './conversation-message-presentation.js'

export const ArkmeConversationMessageBubble = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<'div'> & {
  direction: 'self' | 'other' | 'self-role'
}>(function ArkmeConversationMessageBubble({ direction, className, style, ...props }, ref) {
  return <div {...props} ref={ref} data-arkme-message-direction={direction}
    className={className ? `arkme-timed-bubble ${className}` : 'arkme-timed-bubble'}
    style={{ ...layout.bubble, ...(direction === 'self' ? layout.bubbleMe : layout.bubbleOther), ...style }} />
})
