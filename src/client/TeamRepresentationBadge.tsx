import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { Users } from '@phosphor-icons/react/dist/icons/Users'
import type { TeamRepresentationSnapshot } from '../team-group-contract.js'
import { arkmeAuthStore } from './auth-store.js'
import { TeamPublicCardDialog } from './TeamPublicCardDialog.js'
import { teamIdentityBadgeStyle, teamIdentityLinkStyle } from './team-identity-presentation.js'
import { tr, useArkmeLocale } from './locale.js'

function safeTeamAvatarUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : undefined
  } catch {
    return undefined
  }
}

export function TeamRepresentationBadge({ value, compact = false, side = 'right' }: {
  value: Pick<TeamRepresentationSnapshot, 'name' | 'jotmoId' | 'avatarUrl'>
  compact?: boolean
  side?: 'left' | 'right'
}) {
  useArkmeLocale()
  const [open, setOpen] = useState(false)
  const [avatarFailed, setAvatarFailed] = useState(false)
  useEffect(() => { setAvatarFailed(false) }, [value.avatarUrl])
  const auth = arkmeAuthStore.getSnapshot().auth
  const accountKey = auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : undefined
  const avatarSrc = !avatarFailed ? safeTeamAvatarUrl(value.avatarUrl) : undefined
  const compactStyle: CSSProperties = side === 'left'
    ? { ...teamIdentityBadgeStyle, left: -2, right: 'auto', padding: 0, cursor: 'pointer' }
    : { ...teamIdentityBadgeStyle, padding: 0, cursor: 'pointer' }
  const avatarImgStyle: CSSProperties = compact
    ? { width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%', display: 'block' }
    : { width: 14, height: 14, objectFit: 'cover', borderRadius: '50%', display: 'inline-block', verticalAlign: 'middle', marginRight: 4 }
  return <><button type="button" data-arkme-team-representation={compact ? 'marker' : 'label'}
    title={tr('代表{v0}发言；查看团队资料', { v0: value.name })}
    aria-label={tr('查看{v0}团队资料', { v0: value.name })}
    onClick={event => { event.stopPropagation(); if (accountKey) setOpen(true) }}
    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation() }}
    style={compact ? compactStyle : teamIdentityLinkStyle}>
    {avatarSrc
      ? <img src={avatarSrc} alt="" draggable={false} loading="lazy" referrerPolicy="no-referrer" onError={() => setAvatarFailed(true)} style={avatarImgStyle} />
      : <Users size={compact ? 10 : 12} weight="fill" aria-hidden="true" />}{!compact && value.name}
  </button>
    {open && accountKey && <TeamPublicCardDialog accountKey={accountKey} jotmoId={value.jotmoId} onClose={() => setOpen(false)} />}
  </>
}

/** Reuse the personal avatar and the existing compact Team corner marker. */
export function TeamRepresentationAvatar({ value, side = 'right', children }: {
  value?: Pick<TeamRepresentationSnapshot, 'name' | 'jotmoId' | 'avatarUrl'> | undefined
  side?: 'left' | 'right'
  children: ReactNode
}) {
  return <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
    {children}{value && <TeamRepresentationBadge value={value} compact side={side} />}
  </span>
}
