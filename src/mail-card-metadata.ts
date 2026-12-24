// PARITY_SPEC: docs/feature-parity/im-unified-email.md
import type { ArkmeMailCardMetadata } from './types.js'

function obj(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}

function str(v: unknown, maxLen: number): string {
  return typeof v === 'string' ? v.trim().slice(0, maxLen) : ''
}

function int(v: unknown, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0
  const n = Math.trunc(v)
  if (n < min) return min
  if (n > max) return max
  return n
}

/**
 * Parses frozen `template_extra.mail_card` metadata (`schema_version = 1`, `display_kind = 2`).
 * Never parses or forwards HTML bodies.
 */
export function parseArkmeMailCardMetadata(payload: Record<string, unknown> | undefined): ArkmeMailCardMetadata | undefined {
  if (!payload) return undefined
  const templateExtra = obj(payload.template_extra ?? payload.templateExtra ?? payload.extra)
  const raw = obj(templateExtra?.mail_card ?? templateExtra?.mailCard ?? payload.mail_card ?? payload.mailCard)
  if (!raw) return undefined
  const mailUid = str(raw.mail_uid ?? raw.mailUid, 160)
  if (!mailUid) return undefined
  const rawSchemaVersion = raw.schema_version ?? raw.schemaVersion
  if (rawSchemaVersion !== 1) return undefined
  const schemaVersion = 1
  const rawDir = str(raw.direction, 16).toLowerCase()
  const direction: 'inbound' | 'outbound' = rawDir === 'outbound' ? 'outbound' : 'inbound'
  const trustTier = str(raw.trust_tier ?? raw.trustTier, 64).toLowerCase() || 'external_unbound'
  const hasUnverifiedWarning = typeof (raw.has_unverified_warning ?? raw.hasUnverifiedWarning) === 'boolean'
    ? Boolean(raw.has_unverified_warning ?? raw.hasUnverifiedWarning)
    : trustTier === 'unverified_spoof_warning'
  return {
    schemaVersion,
    mailUid,
    direction,
    fromEmail: str(raw.from_email ?? raw.fromEmail, 254),
    fromName: str(raw.from_name ?? raw.fromName, 128),
    primaryToEmail: str(raw.primary_to_email ?? raw.primaryToEmail, 254),
    matchedAliasEmail: str(raw.matched_alias_email ?? raw.matchedAliasEmail, 254),
    toCount: int(raw.to_count ?? raw.toCount, 0, 500),
    ccCount: int(raw.cc_count ?? raw.ccCount, 0, 500),
    attachmentCount: int(raw.attachment_count ?? raw.attachmentCount, 0, 100),
    firstAttachmentName: str(raw.first_attachment_name ?? raw.firstAttachmentName, 160),
    trustTier,
    hasUnverifiedWarning,
    deliveryStatus: str(raw.delivery_status ?? raw.deliveryStatus, 32) || 'delivered',
    repliedByMemberName: str(raw.replied_by_member_name ?? raw.repliedByMemberName, 128),
  }
}
