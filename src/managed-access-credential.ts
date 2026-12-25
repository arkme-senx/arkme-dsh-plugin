import { createHash } from 'node:crypto'
import type { ArkmeSessionCredentials } from './keychain-store.js'
import { SecretValue } from './secret-value.js'

const MAX_JWT_PAYLOAD_CHARS = 16 * 1024

export interface ManagedAccessSessionCredential {
  readonly credential: SecretValue
  /** Opaque immutable login-session key so 401/403 renewal can never cross accounts or logins. */
  readonly sessionKey: string
}

export interface ManagedAccessCredentialProvider {
  resolveManagedAccessCredential(): Promise<SecretValue>
  resolveManagedAccessSessionCredential?(): Promise<ManagedAccessSessionCredential>
  refreshManagedAccessSessionCredential?(
    sessionKey: string,
    staleBearer: string,
    signal?: AbortSignal,
  ): Promise<SecretValue | undefined>
}

export interface ManagedAccessCredentialRuntime {
  requireSession(): Promise<ArkmeSessionCredentials>
  refreshAccessToken(session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeSessionCredentials>
}

export function managedAccessSessionKey(environment: string, session: ArkmeSessionCredentials): string {
  const refreshDigest = createHash('sha256').update(session.refreshToken).digest('hex')
  return `${environment}:${session.userId}:${refreshDigest}`
}

/** Resolve a current Host-owned Access credential without exposing refresh credentials to consumers. */
export async function resolveManagedAccessCredential(
  runtime: ManagedAccessCredentialRuntime,
  refreshWindowMillis = 60_000,
): Promise<SecretValue> {
  let session = await runtime.requireSession()
  if (managedAccessTokenExpiresWithin(session.accessToken, refreshWindowMillis)) {
    session = await runtime.refreshAccessToken(session)
  }
  return new SecretValue(session.accessToken)
}

/** Resolve both the Access credential and its immutable login-session binding. */
export async function resolveManagedAccessSessionCredential(
  runtime: ManagedAccessCredentialRuntime,
  environment: string,
  refreshWindowMillis = 60_000,
): Promise<ManagedAccessSessionCredential> {
  let session = await runtime.requireSession()
  const sessionKey = managedAccessSessionKey(environment, session)
  if (managedAccessTokenExpiresWithin(session.accessToken, refreshWindowMillis)) {
    const refreshed = await runtime.refreshAccessToken(session)
    const after = await runtime.requireSession()
    if (managedAccessSessionKey(environment, after) !== sessionKey) {
      throw Object.assign(new Error('登录账号已变化，请重试'), { code: 'login-context-changed', httpStatus: 409 })
    }
    session = refreshed
  }
  return { credential: new SecretValue(session.accessToken), sessionKey }
}

/** Treat a parseable JWT expiry as a refresh hint; opaque Access credentials remain usable. */
export function managedAccessTokenExpiresWithin(
  accessToken: string,
  windowMillis: number,
  nowMillis = Date.now(),
): boolean {
  const payload = accessToken.split('.')[1]
  if (payload === undefined || payload === '' || payload.length > MAX_JWT_PAYLOAD_CHARS) return false
  try {
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: unknown }
    return typeof value.exp === 'number'
      && Number.isSafeInteger(value.exp)
      && value.exp > 0
      && value.exp * 1000 - nowMillis < windowMillis
  } catch {
    return false
  }
}
