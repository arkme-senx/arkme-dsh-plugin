// PARITY_SPEC: docs/feature-parity/team-channel-avatar-cache.md (跨端对齐必读：团队消息通道头像域名白名单、手机号默认头像与后台 SWR 策略)
import type { ArkmeEnvironment, ArkmeGroupAvatarFallback } from '../types.js'
import { ArkmePluginError } from './service.js'

const WECHAT_AVATAR_CDN_HOSTS: ReadonlySet<string> = new Set([
  'wx.qlogo.cn',
  'thirdwx.qlogo.cn',
])

export const TEAM_OSS_AVATAR_REVALIDATE_MS = 24 * 60 * 60_000
export const TEAM_WECHAT_AVATAR_REVALIDATE_MS = 6 * 60 * 60_000

export function allowedCdnMediaHost(environment: ArkmeEnvironment, hostname: string): boolean {
  const allowed = environment === 'prod' ? ['media.jotmo.cc'] : ['jotmo-media.senguo.me']
  return allowed.includes(hostname.toLowerCase())
}

export function allowedSignedImageHost(environment: ArkmeEnvironment, hostname: string): boolean {
  const allowed = environment === 'prod'
    ? ['jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com', 'userfiles.jotmo.cc', 'media.jotmo.cc']
    : ['jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com', 'jotmo-userfiles.senguo.me', 'jotmo-media.senguo.me']
  return allowed.includes(hostname.toLowerCase())
}

export function allowedExternalAvatarCdnHost(hostname: string): boolean {
  return WECHAT_AVATAR_CDN_HOSTS.has(hostname.toLowerCase())
}

export function avatarBackgroundRevalidateIntervalMs(url: URL): number {
  return allowedExternalAvatarCdnHost(url.hostname)
    ? TEAM_WECHAT_AVATAR_REVALIDATE_MS
    : TEAM_OSS_AVATAR_REVALIDATE_MS
}

/**
 * Validates an avatar download URL against strict HTTPS + host allowlist rules.
 * Storage/CDN hosts require OSS signature or CDN auth_key when `requireStorageSignature` is true;
 * official WeChat avatar CDN hosts (`wx.qlogo.cn`, `thirdwx.qlogo.cn`) are unsigned HTTPS URLs
 * with non-empty paths and strict no-credential / no-port / no-hash constraints.
 */
export function trustedAvatarImageUrl(
  environment: ArkmeEnvironment,
  raw: string,
  options?: {
    requireStorageSignature?: boolean
    invalidUrlError?: (cause: unknown) => Error
    rejectError?: () => Error
  },
): URL {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch (error) {
    throw options?.invalidUrlError?.(error)
      ?? new ArkmePluginError('image-ref-invalid', 'Arkme头像授权地址无效', false, 400, { cause: error })
  }
  const reject = () => options?.rejectError?.()
    ?? new ArkmePluginError('image-sign-target-rejected', 'Arkme头像授权目标不受信任', false, 502)

  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== ''
    || parsed.port !== '' || parsed.hash !== '' || parsed.pathname.replace(/^\/+/, '') === '') {
    throw reject()
  }

  if (allowedExternalAvatarCdnHost(parsed.hostname)) {
    return parsed
  }

  if (!allowedSignedImageHost(environment, parsed.hostname)) {
    throw reject()
  }

  if (options?.requireStorageSignature !== false) {
    const signature = parsed.searchParams.get('x-oss-signature')?.trim() ?? ''
    const cdnAuthKey = allowedCdnMediaHost(environment, parsed.hostname)
      ? (parsed.searchParams.get('auth_key')?.trim() ?? '')
      : ''
    if (signature === '' && cdnAuthKey === '') {
      throw reject()
    }
  }

  return parsed
}

/**
 * Parses `phone_avatar://v1/<colorIndex>/<label>` into a local `phone_default` fallback descriptor.
 * Strictly requires both a numeric color index and a non-empty label segment so legacy placeholders
 * like `phone_avatar://v1/default` stay undefined rather than rendering a bogus `--` badge.
 */
export function parseTeamPhoneAvatarFallback(raw: string): ArkmeGroupAvatarFallback | undefined {
  const prefix = 'phone_avatar://v1/'
  const normalized = raw.trim()
  if (!normalized.startsWith(prefix)) return undefined
  const rest = normalized.slice(prefix.length)
  const parts = rest.split('/')
  if (parts.length !== 2) return undefined
  const colorRaw = parts[0]?.trim() ?? ''
  if (!/^\d+$/.test(colorRaw)) return undefined
  const parsedColorIndex = Number(colorRaw)
  if (!Number.isSafeInteger(parsedColorIndex)) return undefined
  const label = [...(parts[1]?.trim() ?? '')].slice(0, 4).join('')
  if (label === '') return undefined
  return {
    kind: 'phone_default',
    colorIndex: Math.abs(Math.trunc(parsedColorIndex)) % 12,
    label,
  }
}
