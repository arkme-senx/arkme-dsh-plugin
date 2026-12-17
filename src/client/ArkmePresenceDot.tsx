// PARITY_SPEC: docs/feature-parity/online-presence.md
import type { CSSProperties } from 'react'
import {
  ARKME_PRESENCE_DOT_COLORS,
  arkmePresenceDotLabel,
  isArkmePresenceDotVisible,
} from '../presence.js'
import type { ArkmeCounterpartPresence } from '../types.js'
import { arkmeTheme } from './arkme-theme.js'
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
