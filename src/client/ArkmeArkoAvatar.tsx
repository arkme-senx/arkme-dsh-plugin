// PARITY_SPEC: docs/feature-parity/arko-custom-avatar.md
import { useState, useSyncExternalStore, type CSSProperties } from 'react'
import { arkmeArkoProfileStore } from './arko-profile-store.js'
import { useArkmeAvatarImage } from './use-arkme-avatar-image.js'

const ARKO_PORCELAIN_BG = '#F6F8F7'

export function ArkmeArkoMark({
  size,
  dataSourceIcon,
}: {
  size: number
  dataSourceIcon?: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      {...(dataSourceIcon === undefined ? {} : { 'data-arkme-agent-source-icon': dataSourceIcon })}
    >
      <circle cx="32" cy="32" r="32" fill={ARKO_PORCELAIN_BG} />
      <circle cx="32" cy="32" r="31.1" stroke="#E5E9E7" strokeWidth="1.2" />
      <path d="M 19.6 44.4 V 31.2 C 19.6 24.0 25.1 18.4 32 18.4 C 38.9 18.4 44.4 24.0 44.4 31.2 V 44.4" stroke="#15181F" strokeWidth="6.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M 21.8 25.8 C 23.6 21.2 27.4 18.9 32 18.9 C 36.6 18.9 40.4 21.2 42.2 25.8" stroke="#303642" strokeWidth="1.2" strokeLinecap="round" opacity="0.6" />
      <path d="M 32 26.2 C 32.75 30.35 34.25 31.85 38.4 32.6 C 34.25 33.35 32.75 34.85 32 39.0 C 31.25 34.85 29.75 33.35 25.6 32.6 C 29.75 31.85 31.25 30.35 32 26.2 Z" fill="#04B560" />
      <path d="M 32 29.0 C 32.42 31.35 33.25 32.18 35.6 32.6 C 33.25 33.02 32.42 33.85 32 36.2 C 31.58 33.85 30.75 33.02 28.4 32.6 C 30.75 32.18 31.58 31.35 32 29.0 Z" fill="#3CEB93" opacity="0.72" />
    </svg>
  )
}

export function ArkmeArkoAvatar({
  size = 44,
  forceDefault = false,
  avatarRef: explicitAvatarRef,
}: {
  size?: number
  forceDefault?: boolean
  avatarRef?: string
}) {
  const profileSnap = useSyncExternalStore(
    arkmeArkoProfileStore.subscribe,
    arkmeArkoProfileStore.getSnapshot,
    arkmeArkoProfileStore.getSnapshot,
  )
  const effectiveAvatarRef = forceDefault
    ? undefined
    : (explicitAvatarRef !== undefined
        ? (explicitAvatarRef.trim() || undefined)
        : (profileSnap.userId !== undefined && profileSnap.profile?.avatarRef?.trim()
            ? profileSnap.profile.avatarRef.trim()
            : undefined))
  const imageUrl = useArkmeAvatarImage(effectiveAvatarRef)
  const [failedImageUrl, setFailedImageUrl] = useState<string | undefined>(undefined)
  const showCustomImage = imageUrl !== undefined && imageUrl !== '' && failedImageUrl !== imageUrl

  const surface: CSSProperties = {
    width: size,
    height: size,
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
    borderRadius: 999,
    overflow: 'hidden',
    background: ARKO_PORCELAIN_BG,
  }
  return <span data-arkme-avatar data-arkme-arko-avatar={showCustomImage ? 'custom' : 'default'} style={surface} aria-hidden>
    {showCustomImage
      ? <img
          src={imageUrl}
          alt=""
          draggable={false}
          onError={() => { setFailedImageUrl(imageUrl) }}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', borderRadius: 999 }}
        />
      : <ArkmeArkoMark size={size} />}
  </span>
}
