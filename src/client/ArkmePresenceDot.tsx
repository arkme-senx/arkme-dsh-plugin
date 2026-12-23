// PARITY_SPEC: docs/feature-parity/online-presence.md
import { memo, type CSSProperties } from 'react'
import {
  ARKME_PRESENCE_DOT_COLORS,
  arkmePresenceDotLabel,
  isArkmePresenceDotVisible,
} from '../presence.js'
import type { ArkmeCounterpartPresence, ArkmeSourceItem } from '../types.js'
import { arkmeTheme } from './arkme-theme.js'
import { useGroupMemberPresenceDot } from './group-member-presence-store.js'
import { useTeamMemberPresenceDot } from './team-member-presence-store.js'
import { tr, useArkmeLocale } from './locale.js'

export interface ArkmePresenceDotProps {
  presence: ArkmeCounterpartPresence | null | undefined
  /** Outer diameter in px (includes 1.5px surface ring). Defaults to 10px. */
  size?: number
  /** Opaque surface color behind the avatar row so the cutout ring stays crisp in light/dark themes. */
  ringColor?: string
  style?: CSSProperties
}

export function ArkmePresenceDot({
  presence,
  size = 10,
  ringColor = arkmeTheme.base,
  style,
}: ArkmePresenceDotProps) {
  useArkmeLocale()
  if (!isArkmePresenceDotVisible(presence)) return null
  const label = arkmePresenceDotLabel(presence, tr)
  const fill = ARKME_PRESENCE_DOT_COLORS[presence.tier]
  return <span
    className="arkme-presence-dot"
    data-arkme-presence-dot={presence.tier}
    role="img"
    aria-label={label}
    title={label}
    style={{
      position: 'absolute',
      right: -1,
      bottom: -1,
      width: size,
      height: size,
      boxSizing: 'border-box',
      borderRadius: 999,
      background: fill,
      border: `1.5px solid ${ringColor}`,
      pointerEvents: 'auto',
      zIndex: 1,
      ...style,
    }}
  />
}

type GroupPresenceSource = Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey' | 'kind' | 'accessKind'>

/**
 * Fine-grained leaf subscription for one group member's online status dot.
 * Keeps WindowedTimelineRows / TimelineRowSlot React.memo completely isolated from presence ticks.
 */
export const ArkmeGroupMemberPresenceDot = memo(function ArkmeGroupMemberPresenceDot({
  account,
  source,
  memberRef,
  enabled = true,
  size = 9,
  ringColor = arkmeTheme.base,
  style,
}: {
  account: string | undefined
  source: GroupPresenceSource | undefined
  memberRef: string | undefined
  enabled?: boolean
  size?: number
  ringColor?: string
  style?: CSSProperties
}) {
  const presence = useGroupMemberPresenceDot(account, source, memberRef, enabled)
  return <ArkmePresenceDot presence={presence} size={size} ringColor={ringColor} {...(style === undefined ? {} : { style })} />
})

/**
 * Fine-grained leaf subscription for one internal team member's online status dot.
 * Always requires explicit enabled === true (side === 'team', non-self, non-visitor) so external views
 * can never read cached team presence.
 */
export const ArkmeTeamMemberPresenceDot = memo(function ArkmeTeamMemberPresenceDot({
  account,
  teamKey,
  personKey,
  enabled,
  size = 9,
  ringColor = arkmeTheme.base,
  style,
}: {
  account: string | undefined
  teamKey: string | undefined
  personKey: string | undefined
  enabled: boolean
  size?: number
  ringColor?: string
  style?: CSSProperties
}) {
  const presence = useTeamMemberPresenceDot(account, teamKey, personKey, enabled)
  return <ArkmePresenceDot presence={presence} size={size} ringColor={ringColor} {...(style === undefined ? {} : { style })} />
})
