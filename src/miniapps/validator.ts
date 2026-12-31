// PARITY_SPEC: docs/feature-parity/miniapp-custom-topbar.md (跨端对齐必读：display.scroll_policy 校验与下拉刷新告警豁免)
// PARITY_SPEC: docs/feature-parity/miniapp-native-ui.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import semver from 'semver'
import {
  ARKME_MINIAPP_AI_SLOTS,
  ARKME_MINIAPP_ALLOWED_EXTENSIONS,
  ARKME_MINIAPP_FORMAT,
  ARKME_MINIAPP_LIMITS,
  ARKME_MINIAPP_PIPELINE_STEP_KINDS,
  isMiniAppPullToRefreshEffective,
  isValidMiniAppGrantRangeForScope,
  type MiniAppManifestV0,
  type MiniAppPermissionScope,
} from './types.js'

export interface MiniAppValidationIssue {
  severity: 'error' | 'warning'
  code: string
  path?: string
  message: string
}

export interface MiniAppVerificationReport {
  ok: boolean
  errors: MiniAppValidationIssue[]
  warnings: MiniAppValidationIssue[]
  stats: {
    fileCount: number
    extractedBytes: number
    archiveBytes?: number
    detectedScopes: MiniAppPermissionScope[]
  }
}

const VALID_SCOPES = new Set<MiniAppPermissionScope>([
  'arrangement:read',
  'arrangement:write',
  'arrangement:delete',
  'storage:private',
  'storage:team',
  'media:pick',
  'media:camera',
  'media:microphone',
  'ai:complete',
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
  'pipeline:run',
  'topic:read',
  'record:read',
  'record:write',
  'tag:manage',
  'quick_note:read',
  'quick_note:write',
  'person:read',
  'location:attest',
  'event:read',
  'event:write',
  'event:manage',
  'anniversary:read',
  'anniversary:write',
  'anniversary:manage',
  'day_review:read',
  'day_review:write',
  'entity:read',
  'entity:write',
  'entity:manage',
  'team_agent:read',
  'team_agent:write',
  'team_agent:manage',
  'team_intake:read',
  'team_intake:write',
  'team_intake:manage',
  'dingtalk_archive:bind',
  'dingtalk_archive:bound_read',
  'recording:read',
  'call:read',
  'chat:read',
  'chat:common_groups.read',
  'room:session',
  'room:state',
  'conversation:mount',
  'conversation:state',
  'notification:send',
  'activity:write',
  'wechat_import:read',
  'wechat_import:manage',
  'dingtalk_archive:read',
  'dingtalk_archive:manage',
])

const STRICT_ISOLATED_FORBIDDEN_SCOPES = new Set<string>([
  'activity:write',
  'ai:complete',
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
  'pipeline:run',
  'notification:send',
  'room:session',
  'room:state',
  'conversation:mount',
  'conversation:state',
  'chat:common_groups.read',
  'tag:manage',
  'location:attest',
  'storage:team',
  'hardware:team',
  'hardware:control',
  'team_agent:read',
  'team_agent:write',
  'team_agent:manage',
  'team_intake:read',
  'team_intake:write',
  'team_intake:manage',
])

const SYSTEM_ONLY_SCOPES = new Set<MiniAppPermissionScope>([
  'system:contacts',
  'system:mail',
  'system:docs',
  'system:hardware.devices',
])

const ROOM_SCOPES = new Set<string>(['room:session', 'room:state'])
const ROOM_ALLOWED_COEXISTENCE_SCOPES = new Set<string>(['room:session', 'room:state', 'storage:private', 'ai:complete', 'activity:write'])
const CONVERSATION_SCOPES = new Set<string>(['conversation:mount', 'conversation:state'])
const CONVERSATION_ALLOWED_COEXISTENCE_SCOPES = new Set<string>(['conversation:mount', 'conversation:state', 'storage:private', 'ai:complete', 'activity:write'])
const CONVERSATION_PERSONAL_TOOL_ALLOWED_SCOPES = new Set<string>([
  'conversation:mount',
  'storage:private',
  'ai:complete',
  'activity:write',
  'chat:read',
  'chat:common_groups.read',
  'record:read',
  'tag:manage',
  'recording:read',
  'call:read',
  'topic:read',
  'person:read',
  'arrangement:read',
])
const CONVERSATION_KINDS = new Set<string>(['direct', 'group', 'quick_note', 'team_channel'])
const CONVERSATION_MOUNT_MODES = new Set<string>(['all', 'selected', 'none'])
const CONVERSATION_WRITE_POLICIES = new Set<string>(['', 'any_member', 'creator_or_group_owner'])
const CONVERSATION_DELETE_POLICIES = new Set<string>(['', 'any_member', 'creator_only', 'creator_or_group_owner'])
const TEAM_STORAGE_WRITE_POLICIES = new Set<string>(['', 'admin_only', 'creator_or_admin', 'any_member'])
const TEAM_STORAGE_DELETE_POLICIES = new Set<string>(['', 'admin_only', 'creator_only', 'creator_or_admin', 'any_member'])
const TEAM_DATA_MOUNT_MIN_BRIDGE_VERSION = '2.15.0'
const TEAM_DATA_MAX_MOUNTS = 8 // Matches PROD jotmo-extension-publish MiniAppTeamDataMaxMounts=8
const TEAM_DATA_MAX_MOUNT_COLS = 32
const TEAM_DATA_MAX_MOUNT_ACTIONS = 16
const TEAM_DATA_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/
const TEAM_DATA_ACCESS_FORMAT_RE = /^[a-z][a-z0-9_]{0,31}$/
const TEAM_DATA_ACTION_FORMAT_RE = /^[a-z][a-z0-9_:-]{0,63}$/
const TEAM_DATA_FORBIDDEN_COLLECTION_NAME = 'attendance_devices'
const TEAM_DATA_LIST_MOUNTS_CALL_RE = /\bmp\s*(?:(?:\?\.|\.)\s*team(?:Collection|\s*(?:\?\.|\.)\s*collection)|(?:\?\.\s*)?\[\s*['"]teamCollection['"]\s*\]|(?:\?\.\s*)?\[\s*['"]team['"]\s*\]\s*(?:\?\.\s*)?\[\s*['"]collection['"]\s*\])\s*(?:(?:\?\.|\.)\s*listMounts\b|(?:\?\.\s*)?\[\s*['"]listMounts['"]\s*\])|['"]mp\.team(?:Collection|\.collection)\.listMounts['"]/
const LOCATION_ATTEST_CALL_RE = /\bmp\s*(?:(?:\?\.|\.)\s*location|(?:\?\.\s*)?\[\s*['"]location['"]\s*\])\s*(?:(?:\?\.|\.)\s*(?:getPermissionStatus|requestPermission|attest)\b|(?:\?\.\s*)?\[\s*['"](?:getPermissionStatus|requestPermission|attest)['"]\s*\])|['"]mp\.location\.(?:getPermissionStatus|requestPermission|attest)['"]/
const CONVERSATION_SEARCH_KIND_RE = /^[a-z][a-z0-9_-]{0,31}$/
const ACTIVITY_KIND_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
const ACTIVITY_METRIC_KEY_RE = /^[a-zA-Z0-9_-]{1,64}$/
const ACTIVITY_METRIC_AGG_MODES = new Set(['delta_sum', 'count', 'max', 'last', 'none'])
const ACTIVITY_FORBIDDEN_METRIC_TERMS = [
  'password',
  'passwd',
  'pwd',
  'token',
  'secret',
  'authorization',
  'cookie',
  'apikey',
  'privatekey',
] as const

function isForbiddenActivityMetricKey(key: string): boolean {
  const lower = key.toLowerCase()
  const compact = lower.replace(/[_-]/g, '')
  return ACTIVITY_FORBIDDEN_METRIC_TERMS.some((term) => lower.includes(term) || compact.includes(term))
}

export function stripJSComments(source: string): string {
  let out = ''
  let chunkStart = 0
  let quote = ''
  let escaped = false
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    if (quote) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quote) {
        quote = ''
      }
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '/' && source[i + 1] === '/' && source[i - 1] !== '\\') {
      out += source.slice(chunkStart, i)
      const nl = source.indexOf('\n', i + 2)
      if (nl === -1) {
        chunkStart = source.length
        break
      }
      out += '\n'
      i = nl
      chunkStart = nl + 1
      continue
    }
    if (ch === '/' && source[i + 1] === '*' && source[i - 1] !== '\\') {
      out += source.slice(chunkStart, i)
      const end = source.indexOf('*/', i + 2)
      if (end === -1) {
        chunkStart = source.length
        break
      }
      out += ' '
      i = end + 1
      chunkStart = end + 2
    }
  }
  if (chunkStart < source.length) out += source.slice(chunkStart)
  return out
}

function extractForbiddenMetricKeysFromActivityCallArgs(callArgs: string): string[] {
  const found: string[] = []
  const metricsRe = /\bmetrics\s*:\s*\{/g
  let m: RegExpExecArray | null
  while ((m = metricsRe.exec(callArgs)) !== null) {
    const start = m.index + m[0].length
    let depth = 1
    let quote = ''
    let escaped = false
    let i = start
    let keyBuf = ''
    let expectKey = true
    const flushKey = (raw: string) => {
      const k = raw.trim().replace(/^['"`]|['"`]$/g, '')
      if (k !== '' && isForbiddenActivityMetricKey(k) && !found.includes(k)) {
        found.push(k)
      }
    }
    for (; i < callArgs.length && depth > 0; i++) {
      const ch = callArgs[i]!
      if (quote) {
        if (expectKey && depth === 1) keyBuf += ch
        if (escaped) { escaped = false } else if (ch === '\\') { escaped = true } else if (ch === quote) { quote = '' }
        continue
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch
        if (expectKey && depth === 1) keyBuf += ch
        continue
      }
      if (ch === '{') {
        depth++
        expectKey = false
      } else if (ch === '}') {
        if (depth === 1 && expectKey && keyBuf.trim() !== '') {
          flushKey(keyBuf)
          keyBuf = ''
        }
        depth--
      } else if (depth === 1) {
        if (ch === ':' && expectKey) {
          flushKey(keyBuf)
          keyBuf = ''
          expectKey = false
        } else if (ch === ',') {
          if (expectKey && keyBuf.trim() !== '') flushKey(keyBuf)
          keyBuf = ''
          expectKey = true
        } else if (expectKey) {
          keyBuf += ch
        }
      }
    }
  }
  return found
}

function extractJSStringLiterals(nonCommentSource: string): Set<string> {
  const literals = new Set<string>()
  for (let i = 0; i < nonCommentSource.length; i++) {
    const q = nonCommentSource[i]!
    if (q !== '"' && q !== "'" && q !== '`') continue
    let val = ''
    let escaped = false
    let dynamic = false
    let j = i + 1
    for (; j < nonCommentSource.length; j++) {
      const ch = nonCommentSource[j]!
      if (escaped) {
        val += ch
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (q === '`' && ch === '$' && nonCommentSource[j + 1] === '{') {
        dynamic = true
      }
      if (ch === q) {
        if (!dynamic && val !== '') literals.add(val)
        break
      }
      val += ch
    }
    i = j
  }
  return literals
}
const ROOM_TEMPLATE_KEY_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/
const ROOM_PLACEHOLDER_RE = /\{([^{}]+)\}/g
const ROOM_STAT_KEY_RE = /^[a-z0-9_]{1,24}$/
const VALID_AGE_RATINGS = new Set(['4+', '9+', '12+', '17+'])
const VALID_AI_SLOTS = new Set<string>(ARKME_MINIAPP_AI_SLOTS)
const VALID_PIPELINE_STEP_KINDS = new Set<string>(ARKME_MINIAPP_PIPELINE_STEP_KINDS)
const PIPELINE_SOURCE_SCOPE_MAP: Readonly<Record<string, MiniAppPermissionScope>> = {
  record: 'record:read',
  recording: 'recording:read',
  call: 'call:read',
  chat: 'chat:read',
  arrangement: 'arrangement:read',
}
const PIPELINE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/
const PIPELINE_STEP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/
const COLLECTION_NAME_RE = /^[a-zA-Z0-9_-]{1,48}$/
const RFC1123_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

function extractPipelineStepSources(st: Record<string, unknown>): string[] | undefined {
  if (Array.isArray(st.sources)) {
    return st.sources.filter((x): x is string => typeof x === 'string')
  }
  for (const bagKey of ['params', 'config'] as const) {
    const bag = st[bagKey]
    if (bag && typeof bag === 'object' && !Array.isArray(bag)) {
      const raw = (bag as Record<string, unknown>).sources
      if (Array.isArray(raw)) {
        return raw.filter((x): x is string => typeof x === 'string')
      }
    }
  }
  return undefined
}

export function isValidMiniAppExtensionID(extensionId: string): boolean {
  return extensionId.length >= 2 && extensionId.length <= 63 && RFC1123_LABEL_RE.test(extensionId)
}

export function validateMiniAppManifest(
  raw: unknown,
  options?: { allowSystemScopes?: boolean },
): { manifest?: MiniAppManifestV0; errors: MiniAppValidationIssue[] } {
  const errors: MiniAppValidationIssue[] = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: [{ severity: 'error', code: 'manifest_invalid', path: 'manifest.json', message: 'manifest.json 必须是 JSON 对象' }] }
  }
  const obj = raw as Record<string, unknown>

  // Hard security rule: authors MUST NOT self-assign `id` / `extension_id` (case-insensitive).
  if (Object.keys(obj).some((k) => { const l = k.toLowerCase(); return l === 'id' || l === 'extension_id' })) {
    errors.push({
      severity: 'error',
      code: 'manifest_forbids_self_id',
      path: 'manifest.json',
      message: 'manifest.json 禁止作者自填 id / extension_id，权威 ID 必须由发布服务分配',
    })
  }

  if (obj.format !== ARKME_MINIAPP_FORMAT) {
    errors.push({ severity: 'error', code: 'manifest_format', path: 'manifest.json', message: `format 必须为 "${ARKME_MINIAPP_FORMAT}"` })
  }
  if (obj.format_version !== 1 && obj.format_version !== 2) {
    errors.push({ severity: 'error', code: 'manifest_format_version', path: 'manifest.json', message: 'format_version 必须为 1 或 2' })
  }
  if (typeof obj.name !== 'string' || obj.name.trim().length < 1 || obj.name.length > 24) {
    errors.push({ severity: 'error', code: 'manifest_name', path: 'manifest.json', message: 'name 必须为 1..24 字符字符串' })
  }
  if (typeof obj.version !== 'string' || !semver.valid(obj.version) || semver.clean(obj.version) !== obj.version) {
    errors.push({ severity: 'error', code: 'manifest_version', path: 'manifest.json', message: 'version 必须为严格 SemVer (如 1.0.0)' })
  }
  if (typeof obj.min_bridge_version !== 'string' || !semver.valid(obj.min_bridge_version)) {
    errors.push({ severity: 'error', code: 'manifest_min_bridge', path: 'manifest.json', message: 'min_bridge_version 必须为合法 SemVer' })
  }
  if (typeof obj.description !== 'string' || obj.description.trim().length < 4 || obj.description.length > 160) {
    errors.push({ severity: 'error', code: 'manifest_description', path: 'manifest.json', message: 'description 必须为 4..160 字符字符串' })
  }
  if (obj.entry !== 'index.html') {
    errors.push({ severity: 'error', code: 'manifest_entry', path: 'manifest.json', message: 'entry 必须为 "index.html"' })
  }
  if (typeof obj.icon !== 'string' || !/^[a-zA-Z0-9._/-]+\.(png|webp)$/.test(obj.icon) || obj.icon.includes('..') || obj.icon.startsWith('/')) {
    errors.push({ severity: 'error', code: 'manifest_icon', path: 'manifest.json', message: 'icon 必须是相对路径的 .png 或 .webp 文件' })
  }

  if (!Array.isArray(obj.allowed_external_urls) || obj.allowed_external_urls.length !== 0) {
    errors.push({
      severity: 'error',
      code: 'manifest_external_urls_forbidden',
      path: 'manifest.json',
      message: 'MVP 阶段 allowed_external_urls 必须为空数组 []',
    })
  }

  if (obj.age_rating !== undefined && (typeof obj.age_rating !== 'string' || !VALID_AGE_RATINGS.has(obj.age_rating))) {
    errors.push({ severity: 'error', code: 'manifest_age_rating', path: 'manifest.json', message: 'age_rating 必须为 4+ / 9+ / 12+ / 17+' })
  }

  const declaredScopes = new Set<string>()
  const declaredScopeSet = declaredScopes
  if (!Array.isArray(obj.permissions) || obj.permissions.length > 24) {
    errors.push({ severity: 'error', code: 'manifest_permissions', path: 'manifest.json', message: 'permissions 必须为长度 ≤ 24 的数组' })
  } else {
    const seen = declaredScopes
    const requiredByScope = new Map<string, boolean>()
    for (let i = 0; i < obj.permissions.length; i++) {
      const p = obj.permissions[i] as Record<string, unknown> | undefined
      if (!p || typeof p !== 'object') {
        errors.push({ severity: 'error', code: 'manifest_permission_item', path: `manifest.json#permissions[${i}]`, message: '权限项必须为对象' })
        continue
      }
      const validScope = typeof p.scope === 'string' && (
        VALID_SCOPES.has(p.scope as MiniAppPermissionScope) ||
        (options?.allowSystemScopes === true && SYSTEM_ONLY_SCOPES.has(p.scope as MiniAppPermissionScope))
      )
      if (!validScope) {
        errors.push({ severity: 'error', code: 'manifest_permission_scope', path: `manifest.json#permissions[${i}]`, message: `未知权限 scope: ${String(p.scope)}` })
      } else if (declaredScopes.has(p.scope as string)) {
        errors.push({ severity: 'error', code: 'manifest_permission_duplicate', path: `manifest.json#permissions[${i}]`, message: `重复声明权限: ${p.scope as string}` })
      } else {
        declaredScopes.add(p.scope as string)
        if (typeof p.required === 'boolean') {
          requiredByScope.set(p.scope as string, p.required)
        }
      }
      if (typeof p.required !== 'boolean') {
        errors.push({ severity: 'error', code: 'manifest_permission_required', path: `manifest.json#permissions[${i}]`, message: 'required 必须为布尔值' })
      } else if (p.scope === 'notification:send' && p.required !== false) {
        errors.push({ severity: 'error', code: 'manifest_permission_required', path: `manifest.json#permissions[${i}]`, message: 'notification:send 权限必须声明为可选 (required: false)，禁止作为安装前置条件' })
      } else if (p.scope === 'activity:write' && p.required !== false) {
        errors.push({ severity: 'error', code: 'manifest_permission_required', path: `manifest.json#permissions[${i}]`, message: 'activity:write 权限必须声明为可选 (required: false)，禁止作为安装前置条件' })
      }
      if (validScope) {
        const scope = p.scope as MiniAppPermissionScope
        if (scope === 'person:read' && p.default_range !== 'all') {
          errors.push({ severity: 'error', code: 'manifest_permission_range', path: `manifest.json#permissions[${i}]`, message: 'person:read 权限仅支持显式声明 default_range="all"' })
        } else if (p.default_range !== undefined && (typeof p.default_range !== 'string' || !isValidMiniAppGrantRangeForScope(scope, p.default_range))) {
          errors.push({ severity: 'error', code: 'manifest_permission_range', path: `manifest.json#permissions[${i}]`, message: `权限 ${scope} 的 default_range 不合法: ${String(p.default_range)}` })
        }
      }
      if (typeof p.reason !== 'string' || p.reason.trim().length < 4 || p.reason.length > 80) {
        errors.push({ severity: 'error', code: 'manifest_permission_reason', path: `manifest.json#permissions[${i}]`, message: 'reason 必须为 4..80 字符用途说明' })
      }
    }

    if ((seen.has('team_intake:write') || seen.has('team_intake:manage')) && !seen.has('team_intake:read')) {
      errors.push({
        severity: 'error',
        code: 'manifest_team_intake_permission_missing',
        path: 'manifest.json#permissions',
        message: '声明 team_intake:write 或 team_intake:manage 权限时必须同时声明 team_intake:read',
      })
    } else if (
      (requiredByScope.get('team_intake:write') === true || requiredByScope.get('team_intake:manage') === true) &&
      requiredByScope.get('team_intake:read') !== true
    ) {
      errors.push({
        severity: 'error',
        code: 'manifest_team_intake_permission_missing',
        path: 'manifest.json#permissions',
        message: '当 team_intake:write 或 team_intake:manage 声明为必需（required: true）时，team_intake:read 也必须声明为必需（required: true）',
      })
    }

    const rawPrivacyTier = obj.privacy_tier
    if (obj.online_web !== undefined) {
      if (options?.allowSystemScopes !== true || !declaredScopes.has('system:docs')) {
        errors.push({
          severity: 'error',
          code: 'manifest_online_web_forbidden',
          path: 'manifest.json#online_web',
          message: 'online_web 仅限声明 system:docs 的官方第一方系统小程序使用',
        })
      } else if (obj.online_web === null || typeof obj.online_web !== 'object' || Array.isArray(obj.online_web)) {
        errors.push({
          severity: 'error',
          code: 'manifest_online_web_invalid',
          path: 'manifest.json#online_web',
          message: 'online_web 必须为合法对象',
        })
      } else {
        const ow = obj.online_web as Record<string, unknown>
        const entryRaw = typeof ow.entry_url === 'string' ? ow.entry_url.trim() : ''
        let entryOrigin = ''
        try {
          const parsed = new URL(entryRaw)
          if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || entryRaw.includes('?')) {
            throw new Error('invalid entry_url')
          }
          entryOrigin = parsed.origin.toLowerCase()
        } catch {
          errors.push({
            severity: 'error',
            code: 'manifest_online_web_entry_invalid',
            path: 'manifest.json#online_web.entry_url',
            message: 'online_web.entry_url 必须为不含 query/fragment/凭据的合法 HTTPS 地址',
          })
        }
        if (!Array.isArray(ow.trusted_origins) || ow.trusted_origins.length === 0 || ow.trusted_origins.length > 4) {
          errors.push({
            severity: 'error',
            code: 'manifest_online_web_origins_invalid',
            path: 'manifest.json#online_web.trusted_origins',
            message: 'online_web.trusted_origins 必须声明 1..4 个精确 HTTPS Origin',
          })
        } else {
          const normOrigins = new Set<string>()
          for (const rawOrigin of ow.trusted_origins) {
            if (typeof rawOrigin !== 'string') {
              errors.push({
                severity: 'error',
                code: 'manifest_online_web_origins_invalid',
                path: 'manifest.json#online_web.trusted_origins',
                message: 'online_web.trusted_origins 每一项必须为精确 HTTPS Origin 字符串',
              })
              break
            }
            const trimmedOrigin = rawOrigin.trim()
            try {
              const u = new URL(trimmedOrigin)
              if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || trimmedOrigin.includes('?') || (u.pathname !== '/' && u.pathname !== '') || trimmedOrigin.endsWith('/')) {
                throw new Error('invalid origin')
              }
              normOrigins.add(u.origin.toLowerCase())
            } catch {
              errors.push({
                severity: 'error',
                code: 'manifest_online_web_origins_invalid',
                path: 'manifest.json#online_web.trusted_origins',
                message: `online_web.trusted_origins 包含不合法 Origin: ${rawOrigin}`,
              })
              break
            }
          }
          if (entryOrigin && normOrigins.size > 0 && !normOrigins.has(entryOrigin)) {
            errors.push({
              severity: 'error',
              code: 'manifest_online_web_entry_not_in_trusted_origins',
              path: 'manifest.json#online_web.entry_url',
              message: 'online_web.entry_url 的 Origin 必须包含在 trusted_origins 中',
            })
          }
        }
        if (ow.hide_arko_companion !== undefined && typeof ow.hide_arko_companion !== 'boolean') {
          errors.push({
            severity: 'error',
            code: 'manifest_online_web_invalid',
            path: 'manifest.json#online_web.hide_arko_companion',
            message: 'online_web.hide_arko_companion 必须为布尔值',
          })
        }
      }
    }
    if (rawPrivacyTier !== undefined && rawPrivacyTier !== 'standard' && rawPrivacyTier !== 'strict_isolated') {
      errors.push({
        severity: 'error',
        code: 'manifest_privacy_tier_invalid',
        path: 'manifest.json#privacy_tier',
        message: 'privacy_tier 仅支持 standard 或 strict_isolated',
      })
    }
    const isStrictIsolated = rawPrivacyTier === 'strict_isolated'
    if (isStrictIsolated) {
      if (typeof obj.min_bridge_version !== 'string' || !semver.valid(obj.min_bridge_version) || semver.lt(obj.min_bridge_version, '2.5.0')) {
        errors.push({
          severity: 'error',
          code: 'manifest_strict_isolated_min_bridge_too_low',
          path: 'manifest.json#min_bridge_version',
          message: '声明 privacy_tier="strict_isolated" 的小程序要求 min_bridge_version >= 2.5.0',
        })
      }
      for (const s of seen) {
        if (STRICT_ISOLATED_FORBIDDEN_SCOPES.has(s)) {
          errors.push({
            severity: 'error',
            code: 'manifest_strict_isolated_scope_forbidden',
            path: 'manifest.json#permissions',
            message: `privacy_tier="strict_isolated" 禁止声明权限: ${s}`,
          })
        }
      }
      if (obj.activity_spec !== undefined || obj.ai !== undefined || obj.pipelines !== undefined || obj.room !== undefined || obj.conversation !== undefined || obj.team_storage !== undefined || obj.team_data_mounts !== undefined) {
        errors.push({
          severity: 'error',
          code: 'manifest_strict_isolated_decl_forbidden',
          path: 'manifest.json',
          message: 'privacy_tier="strict_isolated" 禁止配置 activity_spec、ai、pipelines、room、conversation、team_storage 或 team_data_mounts',
        })
      }
      if (obj.display && typeof obj.display === 'object' && !Array.isArray(obj.display) && (obj.display as Record<string, unknown>).boot_cache === 'swr') {
        errors.push({
          severity: 'error',
          code: 'manifest_strict_isolated_cache_forbidden',
          path: 'manifest.json#display.boot_cache',
          message: 'privacy_tier="strict_isolated" 禁止启用 display.boot_cache="swr" 持久化首屏缓存',
        })
      }
    }

    const hasWechatImport = seen.has('wechat_import:read') || seen.has('wechat_import:manage')
    const hasDingtalkArchive = seen.has('dingtalk_archive:read') || seen.has('dingtalk_archive:manage')
    if (hasWechatImport && hasDingtalkArchive) {
      errors.push({
        severity: 'error',
        code: 'manifest_chat_import_sources_mutually_exclusive',
        path: 'manifest.json#permissions',
        message: '单个小程序禁止同时声明 wechat_import:* 与 dingtalk_archive:* 权限',
      })
    }
    if (seen.has('wechat_import:manage') && !seen.has('wechat_import:read')) {
      errors.push({
        severity: 'error',
        code: 'manifest_chat_import_permission_missing',
        path: 'manifest.json#permissions',
        message: '声明 wechat_import:manage 权限时必须同时声明 wechat_import:read',
      })
    } else if (requiredByScope.get('wechat_import:manage') === true && requiredByScope.get('wechat_import:read') !== true) {
      errors.push({
        severity: 'error',
        code: 'manifest_chat_import_permission_missing',
        path: 'manifest.json#permissions',
        message: '当 wechat_import:manage 为必需权限时，wechat_import:read 也必须为必需权限',
      })
    }
    if (seen.has('dingtalk_archive:manage') && !seen.has('dingtalk_archive:read')) {
      errors.push({
        severity: 'error',
        code: 'manifest_chat_import_permission_missing',
        path: 'manifest.json#permissions',
        message: '声明 dingtalk_archive:manage 权限时必须同时声明 dingtalk_archive:read',
      })
    } else if (requiredByScope.get('dingtalk_archive:manage') === true && requiredByScope.get('dingtalk_archive:read') !== true) {
      errors.push({
        severity: 'error',
        code: 'manifest_chat_import_permission_missing',
        path: 'manifest.json#permissions',
        message: '当 dingtalk_archive:manage 为必需权限时，dingtalk_archive:read 也必须为必需权限',
      })
    }
    if (hasDingtalkArchive && !isStrictIsolated) {
      errors.push({
        severity: 'error',
        code: 'manifest_dingtalk_archive_requires_strict_isolated',
        path: 'manifest.json#privacy_tier',
        message: '声明 dingtalk_archive:* 权限的小程序必须同时声明 privacy_tier="strict_isolated"',
      })
    }
    if ((hasWechatImport || hasDingtalkArchive) && (typeof obj.min_bridge_version !== 'string' || !semver.valid(obj.min_bridge_version) || semver.lt(obj.min_bridge_version, '2.5.0'))) {
      errors.push({
        severity: 'error',
        code: 'manifest_chat_import_min_bridge_too_low',
        path: 'manifest.json#min_bridge_version',
        message: '声明微信或钉钉聊天记录导入权限的小程序要求 min_bridge_version >= 2.5.0',
      })
    }

    const hasRoomScope = [...seen].some((s) => ROOM_SCOPES.has(s))
    if (hasRoomScope) {
      if (seen.has('room:state') && !seen.has('room:session')) {
        errors.push({
          severity: 'error',
          code: 'manifest_room_permission_missing',
          path: 'manifest.json#permissions',
          message: '声明 room:state 权限时必须同时声明 room:session',
        })
      }
      const forbidden = [...seen].filter((s) => !ROOM_ALLOWED_COEXISTENCE_SCOPES.has(s))
      if (forbidden.length > 0) {
        errors.push({
          severity: 'error',
          code: 'manifest_room_personal_data_conflict',
          path: 'manifest.json#permissions',
          message: `一期安全策略：多人房间小程序（room:*）禁止与个人业务数据、团队共享存储（storage:team）/ 团队数据或媒体权限共存（冲突权限: ${forbidden.join(', ')}）`,
        })
      }
    }

    const hasConversationScope = [...seen].some((s) => CONVERSATION_SCOPES.has(s))
    if (hasConversationScope) {
      if (seen.has('conversation:state') && !seen.has('conversation:mount')) {
        errors.push({
          severity: 'error',
          code: 'manifest_conversation_permission_missing',
          path: 'manifest.json#permissions',
          message: '声明 conversation:state 权限时必须同时声明 conversation:mount',
        })
      }
      const allowlist = seen.has('conversation:state')
        ? CONVERSATION_ALLOWED_COEXISTENCE_SCOPES
        : CONVERSATION_PERSONAL_TOOL_ALLOWED_SCOPES
      const forbidden = [...seen].filter((s) => !allowlist.has(s))
      if (forbidden.length > 0) {
        errors.push({
          severity: 'error',
          code: 'manifest_conversation_personal_data_conflict',
          path: 'manifest.json#permissions',
          message: `对话协同小程序（conversation:*）禁止与冲突权限共存（冲突权限: ${forbidden.join(', ')}）`,
        })
      }
    }
    if (seen.has('chat:common_groups.read')) {
      if (!seen.has('conversation:mount')) {
        errors.push({
          severity: 'error',
          code: 'manifest_conversation_permission_missing',
          path: 'manifest.json#permissions',
          message: '声明 chat:common_groups.read 权限时必须同时声明 conversation:mount',
        })
      }
      if (typeof obj.min_bridge_version !== 'string' || !semver.valid(obj.min_bridge_version) || semver.lt(obj.min_bridge_version, '2.6.0')) {
        errors.push({
          severity: 'error',
          code: 'manifest_common_groups_min_bridge_too_low',
          path: 'manifest.json#min_bridge_version',
          message: '声明 chat:common_groups.read 权限的小程序要求 min_bridge_version >= 2.6.0',
        })
      }
    }
    if (seen.has('tag:manage')) {
      if (requiredByScope.get('tag:manage') === true) {
        errors.push({
          severity: 'error',
          code: 'manifest_tag_manage_must_be_optional',
          path: 'manifest.json#permissions',
          message: 'tag:manage 权限必须声明为可选（required: false），禁止强制索取标签整理权限',
        })
      }
      if (typeof obj.min_bridge_version !== 'string' || !semver.valid(obj.min_bridge_version) || semver.lt(obj.min_bridge_version, '2.11.0')) {
        errors.push({
          severity: 'error',
          code: 'manifest_tag_manage_min_bridge_too_low',
          path: 'manifest.json#min_bridge_version',
          message: '声明 tag:manage 权限的小程序要求 min_bridge_version >= 2.11.0',
        })
      }
    }
    if (seen.has('location:attest')) {
      if (requiredByScope.get('location:attest') === true) {
        errors.push({
          severity: 'error',
          code: 'manifest_location_attest_must_be_optional',
          path: 'manifest.json#permissions',
          message: 'location:attest 权限必须声明为可选（required: false），禁止强制索取前台定位证明权限',
        })
      }
      if (typeof obj.min_bridge_version !== 'string' || !semver.valid(obj.min_bridge_version) || semver.lt(obj.min_bridge_version, '2.12.0')) {
        errors.push({
          severity: 'error',
          code: 'manifest_location_attest_min_bridge_too_low',
          path: 'manifest.json#min_bridge_version',
          message: '声明 location:attest 权限的小程序要求 min_bridge_version >= 2.12.0',
        })
      }
    }
  }

  if (obj.conversation === undefined) {
    if (declaredScopeSet.has('conversation:mount')) {
      errors.push({
        severity: 'error',
        code: 'manifest_conversation_decl_missing',
        path: 'manifest.json#conversation',
        message: '声明 conversation:mount 权限时必须在 manifest.json 配置 conversation 块',
      })
    }
  } else {
    if (!declaredScopeSet.has('conversation:mount')) {
      errors.push({
        severity: 'error',
        code: 'manifest_conversation_permission_missing',
        path: 'manifest.json#conversation',
        message: 'manifest.json 配置了 conversation 块时必须在 permissions 中声明 conversation:mount',
      })
    }
    const conv = obj.conversation as Record<string, unknown>
    if (!conv || typeof conv !== 'object' || Array.isArray(conv)) {
      errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: 'manifest.json#conversation', message: 'conversation 必须为对象' })
    } else {
      const supportedKindSet = new Set<string>()
      if (!Array.isArray(conv.supported_kinds) || conv.supported_kinds.length < 1 || conv.supported_kinds.length > 4) {
        errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: 'manifest.json#conversation.supported_kinds', message: 'conversation.supported_kinds 必须声明 1..4 种支持的对话类型（direct/group/quick_note/team_channel）' })
      } else {
        for (let i = 0; i < conv.supported_kinds.length; i++) {
          const rawKind = conv.supported_kinds[i]
          const kind = typeof rawKind === 'string' ? rawKind.trim() : ''
          if (!CONVERSATION_KINDS.has(kind)) {
            errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `manifest.json#conversation.supported_kinds[${i}]`, message: `conversation.supported_kinds 仅支持 direct / group / quick_note / team_channel: ${String(rawKind)}` })
          } else if (supportedKindSet.has(kind)) {
            errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `manifest.json#conversation.supported_kinds[${i}]`, message: `conversation.supported_kinds 包含重复项: ${kind}` })
          } else {
            supportedKindSet.add(kind)
          }
        }
      }
      if (supportedKindSet.has('team_channel')) {
        if (declaredScopeSet.has('conversation:state')) {
          errors.push({
            severity: 'error',
            code: 'manifest_team_channel_state_forbidden',
            path: 'manifest.json#conversation.supported_kinds',
            message: 'team_channel 对话挂载仅支持个人对话工具，不支持 conversation:state 共享协同空间',
          })
        }
        if (typeof obj.min_bridge_version !== 'string' || !semver.valid(obj.min_bridge_version) || semver.lt(obj.min_bridge_version, '2.6.0')) {
          errors.push({
            severity: 'error',
            code: 'manifest_team_channel_min_bridge_too_low',
            path: 'manifest.json#min_bridge_version',
            message: 'conversation.supported_kinds 包含 team_channel 时要求 min_bridge_version >= 2.6.0',
          })
        }
      }
      if (conv.default_mount_mode !== undefined) {
        const mode = typeof conv.default_mount_mode === 'string' ? conv.default_mount_mode.trim() : ''
        if (!CONVERSATION_MOUNT_MODES.has(mode)) {
          errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: 'manifest.json#conversation.default_mount_mode', message: 'conversation.default_mount_mode 仅支持 all / selected / none' })
        }
      }
      if (conv.badge_collection !== undefined) {
        const bc = typeof conv.badge_collection === 'string' ? conv.badge_collection.trim() : ''
        if (bc !== '' && !COLLECTION_NAME_RE.test(bc)) {
          errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: 'manifest.json#conversation.badge_collection', message: 'conversation.badge_collection 集合名不合法' })
        }
      }
      if (conv.badge_filter_tag !== undefined) {
        const bft = typeof conv.badge_filter_tag === 'string' ? conv.badge_filter_tag.trim() : ''
        if (typeof conv.badge_filter_tag !== 'string' || [...bft].length > 32) {
          errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: 'manifest.json#conversation.badge_filter_tag', message: 'conversation.badge_filter_tag 必须为 ≤ 32 字字符串' })
        }
      }
      if (conv.collections !== undefined) {
        if (!conv.collections || typeof conv.collections !== 'object' || Array.isArray(conv.collections)) {
          errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: 'manifest.json#conversation.collections', message: 'conversation.collections 必须为键值对象' })
        } else {
          const entries = Object.entries(conv.collections as Record<string, unknown>)
          const hasPersonalContextBeyondShared = [...declaredScopeSet].some(
            (s) => !CONVERSATION_ALLOWED_COEXISTENCE_SCOPES.has(s) && CONVERSATION_PERSONAL_TOOL_ALLOWED_SCOPES.has(s),
          )
          if (entries.length > 0 && hasPersonalContextBeyondShared) {
            errors.push({
              severity: 'error',
              code: 'manifest_conversation_personal_data_conflict',
              path: 'manifest.json#conversation.collections',
              message: '声明个人只读数据权限（chat:read/record:read 等）的对话工具小程序禁止同时声明共享集合 conversation.collections',
            })
          }
          if (entries.length > 16) {
            errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: 'manifest.json#conversation.collections', message: 'conversation.collections 最多声明 16 个集合' })
          }
          for (const [colName, rawCol] of entries) {
            const colPath = `manifest.json#conversation.collections.${colName}`
            if (!COLLECTION_NAME_RE.test(colName)) {
              errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: colPath, message: `conversation.collections 集合名不合法: ${colName}` })
            }
            if (!rawCol || typeof rawCol !== 'object' || Array.isArray(rawCol)) {
              errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: colPath, message: 'conversation 集合配置必须为对象' })
              continue
            }
            const col = rawCol as Record<string, unknown>
            if (col.write_policy !== undefined && (typeof col.write_policy !== 'string' || !CONVERSATION_WRITE_POLICIES.has(col.write_policy.trim()))) {
              errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `${colPath}.write_policy`, message: `write_policy 不合法: ${String(col.write_policy)}` })
            }
            if (col.delete_policy !== undefined && (typeof col.delete_policy !== 'string' || !CONVERSATION_DELETE_POLICIES.has(col.delete_policy.trim()))) {
              errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `${colPath}.delete_policy`, message: `delete_policy 不合法: ${String(col.delete_policy)}` })
            }
            if (col.creator_owned_fields !== undefined) {
              if (!Array.isArray(col.creator_owned_fields) || col.creator_owned_fields.length > 16) {
                errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `${colPath}.creator_owned_fields`, message: 'creator_owned_fields 必须为长度 ≤ 16 的字符串数组' })
              } else {
                for (let fIdx = 0; fIdx < col.creator_owned_fields.length; fIdx++) {
                  const rawField = col.creator_owned_fields[fIdx]
                  const field = typeof rawField === 'string' ? rawField.trim() : ''
                  if (!field || field.length > 64) {
                    errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `${colPath}.creator_owned_fields[${fIdx}]`, message: 'creator_owned_fields 字段名必须为 1..64 字符' })
                  }
                }
              }
            }
            if (col.searchable !== undefined && typeof col.searchable !== 'boolean') {
              errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `${colPath}.searchable`, message: 'searchable 必须为布尔值' })
            }
            if (col.search_kind !== undefined) {
              const sk = typeof col.search_kind === 'string' ? col.search_kind.trim() : ''
              if (sk !== '' && !CONVERSATION_SEARCH_KIND_RE.test(sk)) {
                errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `${colPath}.search_kind`, message: `search_kind 不合法: ${String(col.search_kind)}` })
              }
            }
            if (col.emit_chat_cards !== undefined && typeof col.emit_chat_cards !== 'boolean') {
              errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `${colPath}.emit_chat_cards`, message: 'emit_chat_cards 必须为布尔值' })
            } else if (col.emit_chat_cards === true) {
              if (!declaredScopeSet.has('conversation:state')) {
                errors.push({ severity: 'error', code: 'manifest_conversation_permission_missing', path: `${colPath}.emit_chat_cards`, message: 'conversation.collections 启用 emit_chat_cards 时必须声明 conversation:state 权限' })
              }
              if (!supportedKindSet.has('direct') && !supportedKindSet.has('group')) {
                errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `${colPath}.emit_chat_cards`, message: 'conversation.collections 启用 emit_chat_cards 时 supported_kinds 必须包含 direct 或 group' })
              }
            }
            if (col.emit_member_notifications !== undefined && typeof col.emit_member_notifications !== 'boolean') {
              errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `${colPath}.emit_member_notifications`, message: 'emit_member_notifications 必须为布尔值' })
            } else if (col.emit_member_notifications === true) {
              if (!declaredScopeSet.has('conversation:state')) {
                errors.push({ severity: 'error', code: 'manifest_conversation_permission_missing', path: `${colPath}.emit_member_notifications`, message: 'conversation.collections 启用 emit_member_notifications 时必须声明 conversation:state 权限' })
              }
              if (!supportedKindSet.has('direct') && !supportedKindSet.has('group')) {
                errors.push({ severity: 'error', code: 'manifest_conversation_invalid', path: `${colPath}.emit_member_notifications`, message: 'conversation.collections 启用 emit_member_notifications 时 supported_kinds 必须包含 direct 或 group' })
              }
            }
          }
        }
      }
    }
  }

  if (obj.team_storage !== undefined) {
    if (!declaredScopeSet.has('storage:team')) {
      errors.push({
        severity: 'error',
        code: 'manifest_team_storage_permission_missing',
        path: 'manifest.json#team_storage',
        message: 'manifest.json 配置了 team_storage 块时必须在 permissions 中声明 storage:team',
      })
      if (declaredScopeSet.has('conversation:state') || declaredScopeSet.has('conversation:mount')) {
        errors.push({
          severity: 'error',
          code: 'manifest_conversation_personal_data_conflict',
          path: 'manifest.json#team_storage',
          message: 'team_storage 仅限团队共享存储（storage:team），禁止与对话协同权限（conversation:mount / conversation:state）共存',
        })
      }
      if (declaredScopeSet.has('room:session') || declaredScopeSet.has('room:state')) {
        errors.push({
          severity: 'error',
          code: 'manifest_room_personal_data_conflict',
          path: 'manifest.json#team_storage',
          message: 'team_storage 仅限团队共享存储（storage:team），禁止与多人房间权限（room:session / room:state）共存',
        })
      }
    }
    const ts = obj.team_storage as Record<string, unknown>
    if (!ts || typeof ts !== 'object' || Array.isArray(ts)) {
      errors.push({
        severity: 'error',
        code: 'manifest_team_storage_invalid',
        path: 'manifest.json#team_storage',
        message: 'team_storage 必须为对象',
      })
    } else if (ts.collections !== undefined) {
      if (!Array.isArray(ts.collections)) {
        errors.push({
          severity: 'error',
          code: 'manifest_team_storage_invalid',
          path: 'manifest.json#team_storage.collections',
          message: 'team_storage.collections 必须为数组',
        })
      } else {
        if (ts.collections.length > 16) {
          errors.push({
            severity: 'error',
            code: 'manifest_team_storage_invalid',
            path: 'manifest.json#team_storage.collections',
            message: 'team_storage.collections 最多声明 16 个集合',
          })
        }
        const seenNames = new Set<string>()
        for (let i = 0; i < ts.collections.length; i++) {
          const rawCol = ts.collections[i]
          const colPath = `manifest.json#team_storage.collections[${i}]`
          if (!rawCol || typeof rawCol !== 'object' || Array.isArray(rawCol)) {
            errors.push({
              severity: 'error',
              code: 'manifest_team_storage_invalid',
              path: colPath,
              message: 'team_storage 集合配置必须为对象',
            })
            continue
          }
          const col = rawCol as Record<string, unknown>
          const colName = typeof col.name === 'string' ? col.name.trim() : ''
          if (typeof col.name !== 'string' || !COLLECTION_NAME_RE.test(colName)) {
            errors.push({
              severity: 'error',
              code: 'manifest_team_storage_invalid',
              path: `${colPath}.name`,
              message: `team_storage.collections 集合名不合法: ${String(col.name)}`,
            })
          } else if (seenNames.has(colName)) {
            errors.push({
              severity: 'error',
              code: 'manifest_team_storage_invalid',
              path: `${colPath}.name`,
              message: `team_storage.collections 集合名重复: ${colName}`,
            })
          } else {
            seenNames.add(colName)
          }
          if (col.write_policy !== undefined && (typeof col.write_policy !== 'string' || !TEAM_STORAGE_WRITE_POLICIES.has(col.write_policy.trim()))) {
            errors.push({
              severity: 'error',
              code: 'manifest_team_storage_invalid',
              path: `${colPath}.write_policy`,
              message: `team_storage write_policy 不合法: ${String(col.write_policy)}（可选 admin_only / creator_or_admin / any_member）`,
            })
          }
          if (col.delete_policy !== undefined && (typeof col.delete_policy !== 'string' || !TEAM_STORAGE_DELETE_POLICIES.has(col.delete_policy.trim()))) {
            errors.push({
              severity: 'error',
              code: 'manifest_team_storage_invalid',
              path: `${colPath}.delete_policy`,
              message: `team_storage delete_policy 不合法: ${String(col.delete_policy)}（可选 admin_only / creator_only / creator_or_admin / any_member）`,
            })
          }
        }
      }
    }
  }

  if (obj.team_data_mounts !== undefined) {
    if (!Array.isArray(obj.team_data_mounts)) {
      errors.push({
        severity: 'error',
        code: 'manifest_team_data_mounts_invalid',
        path: 'manifest.json#team_data_mounts',
        message: 'team_data_mounts 必须为数组',
      })
    } else if (obj.team_data_mounts.length > 0) {
      if (!declaredScopeSet.has('storage:team')) {
        errors.push({
          severity: 'error',
          code: 'manifest_team_data_mount_permission_missing',
          path: 'manifest.json#team_data_mounts',
          message: 'manifest.json 配置了 team_data_mounts 块时必须在 permissions 中声明 storage:team',
        })
      }
      if (declaredScopeSet.has('conversation:state') || declaredScopeSet.has('room:session') || declaredScopeSet.has('room:state')) {
        errors.push({
          severity: 'error',
          code: 'manifest_team_data_mount_scope_conflict',
          path: 'manifest.json#team_data_mounts',
          message: 'team_data_mounts 禁止与 room:* 或 conversation:state 权限共存',
        })
      }
      if (typeof obj.min_bridge_version !== 'string' || !semver.valid(obj.min_bridge_version) || semver.lt(obj.min_bridge_version, TEAM_DATA_MOUNT_MIN_BRIDGE_VERSION)) {
        errors.push({
          severity: 'error',
          code: 'manifest_team_data_mount_min_bridge_too_low',
          path: 'manifest.json#min_bridge_version',
          message: `声明 team_data_mounts 挂载的小程序要求 min_bridge_version >= ${TEAM_DATA_MOUNT_MIN_BRIDGE_VERSION}`,
        })
      }
      if (obj.team_data_mounts.length > TEAM_DATA_MAX_MOUNTS) {
        errors.push({
          severity: 'error',
          code: 'manifest_team_data_mounts_invalid',
          path: 'manifest.json#team_data_mounts',
          message: `team_data_mounts 最多声明 ${TEAM_DATA_MAX_MOUNTS} 个数据空间挂载槽位`,
        })
      }
      const seenMountKeys = new Set<string>()
      for (let i = 0; i < obj.team_data_mounts.length; i++) {
        const rawMount = obj.team_data_mounts[i]
        const mountPath = `manifest.json#team_data_mounts[${i}]`
        if (!rawMount || typeof rawMount !== 'object' || Array.isArray(rawMount)) {
          errors.push({
            severity: 'error',
            code: 'manifest_team_data_mounts_invalid',
            path: mountPath,
            message: 'team_data_mounts 槽位配置必须为对象',
          })
          continue
        }
        const mount = rawMount as Record<string, unknown>
        const mountKey = typeof mount.mount_key === 'string' ? mount.mount_key.trim() : ''
        if (!TEAM_DATA_SLUG_RE.test(mountKey) || mountKey === 'default') {
          errors.push({
            severity: 'error',
            code: 'manifest_team_data_mounts_invalid',
            path: `${mountPath}.mount_key`,
            message: `team_data_mounts.mount_key 不合法（须为 2..48 位小写字母/数字/下划线/短横线且不可为保留名 default）: ${String(mount.mount_key)}`,
          })
        } else if (seenMountKeys.has(mountKey)) {
          errors.push({
            severity: 'error',
            code: 'manifest_team_data_mounts_invalid',
            path: `${mountPath}.mount_key`,
            message: `team_data_mounts.mount_key 重复: ${mountKey}`,
          })
        } else {
          seenMountKeys.add(mountKey)
        }
        const label = typeof mount.label === 'string' ? mount.label.trim() : ''
        const labelLen = [...label].length
        if (labelLen < 1 || labelLen > 64) {
          errors.push({
            severity: 'error',
            code: 'manifest_team_data_mounts_invalid',
            path: `${mountPath}.label`,
            message: 'team_data_mounts.label 长度必须为 1..64 个字符',
          })
        }
        if (mount.suggested_slug !== undefined && mount.suggested_slug !== null && String(mount.suggested_slug).trim() !== '') {
          const suggested = typeof mount.suggested_slug === 'string' ? mount.suggested_slug.trim() : ''
          if (!TEAM_DATA_SLUG_RE.test(suggested)) {
            errors.push({
              severity: 'error',
              code: 'manifest_team_data_mounts_invalid',
              path: `${mountPath}.suggested_slug`,
              message: `team_data_mounts.suggested_slug 不合法: ${String(mount.suggested_slug)}`,
            })
          }
        }
        if (!Array.isArray(mount.collections) || mount.collections.length === 0 || mount.collections.length > TEAM_DATA_MAX_MOUNT_COLS) {
          errors.push({
            severity: 'error',
            code: 'manifest_team_data_mounts_invalid',
            path: `${mountPath}.collections`,
            message: `team_data_mounts.collections 数量必须在 1..${TEAM_DATA_MAX_MOUNT_COLS} 之间`,
          })
        } else {
          const seenCols = new Set<string>()
          for (let ci = 0; ci < mount.collections.length; ci++) {
            const rawCol = mount.collections[ci]
            const colPath = `${mountPath}.collections[${ci}]`
            if (!rawCol || typeof rawCol !== 'object' || Array.isArray(rawCol)) {
              errors.push({
                severity: 'error',
                code: 'manifest_team_data_mounts_invalid',
                path: colPath,
                message: 'team_data_mounts.collections 项必须为对象',
              })
              continue
            }
            const col = rawCol as Record<string, unknown>
            const colName = typeof col.name === 'string' ? col.name.trim() : ''
            if (!COLLECTION_NAME_RE.test(colName) || colName === TEAM_DATA_FORBIDDEN_COLLECTION_NAME) {
              errors.push({
                severity: 'error',
                code: 'manifest_team_data_mounts_invalid',
                path: `${colPath}.name`,
                message: `team_data_mounts 集合名不合法或不允许外部挂载: ${String(col.name)}`,
              })
            } else if (seenCols.has(colName)) {
              errors.push({
                severity: 'error',
                code: 'manifest_team_data_mounts_invalid',
                path: `${colPath}.name`,
                message: `team_data_mounts 集合名重复: ${colName}`,
              })
            } else {
              seenCols.add(colName)
            }
            const access = typeof col.access === 'string' ? col.access.trim() : ''
            if (!TEAM_DATA_ACCESS_FORMAT_RE.test(access)) {
              errors.push({
                severity: 'error',
                code: 'manifest_team_data_mounts_invalid',
                path: `${colPath}.access`,
                message: `team_data_mounts.collections.access 格式无效（需为小写字母开头的标识符，如 read / write / read_write）: ${String(col.access)}`,
              })
            }
            if (col.delete !== undefined && typeof col.delete !== 'boolean') {
              errors.push({
                severity: 'error',
                code: 'manifest_team_data_mounts_invalid',
                path: `${colPath}.delete`,
                message: 'team_data_mounts.collections.delete 必须为布尔值',
              })
            }
            if (col.actions !== undefined) {
              if (!Array.isArray(col.actions) || col.actions.length > TEAM_DATA_MAX_MOUNT_ACTIONS) {
                errors.push({
                  severity: 'error',
                  code: 'manifest_team_data_mounts_invalid',
                  path: `${colPath}.actions`,
                  message: `team_data_mounts.collections.actions 必须为长度 ≤ ${TEAM_DATA_MAX_MOUNT_ACTIONS} 的字符串数组`,
                })
              } else {
                for (let ai = 0; ai < col.actions.length; ai++) {
                  const rawAction = col.actions[ai]
                  const action = typeof rawAction === 'string' ? rawAction.trim() : ''
                  if (!TEAM_DATA_ACTION_FORMAT_RE.test(action)) {
                    errors.push({
                      severity: 'error',
                      code: 'manifest_team_data_mounts_invalid',
                      path: `${colPath}.actions[${ai}]`,
                      message: `team_data_mounts.collections.actions 格式无效: ${String(rawAction)}`,
                    })
                  }
                }
              }
            }
            if (col.create_if_absent !== undefined && typeof col.create_if_absent !== 'boolean') {
              errors.push({
                severity: 'error',
                code: 'manifest_team_data_mounts_invalid',
                path: `${colPath}.create_if_absent`,
                message: 'team_data_mounts.collections.create_if_absent 必须为布尔值',
              })
            }
            if (col.initial_policy !== undefined && (!col.initial_policy || typeof col.initial_policy !== 'object' || Array.isArray(col.initial_policy))) {
              errors.push({
                severity: 'error',
                code: 'manifest_team_data_mounts_invalid',
                path: `${colPath}.initial_policy`,
                message: 'team_data_mounts.collections.initial_policy 必须为对象',
              })
            }
          }
        }
      }
    }
  }

  if (obj.miniapp_kind !== undefined) {
    if (obj.miniapp_kind !== 'app' && obj.miniapp_kind !== 'game') {
      errors.push({
        severity: 'error',
        code: 'manifest_miniapp_kind_invalid',
        path: 'manifest.json#miniapp_kind',
        message: 'miniapp_kind 仅支持 "app" 或 "game"',
      })
    } else if (obj.miniapp_kind === 'app' && obj.room !== undefined) {
      errors.push({
        severity: 'error',
        code: 'manifest_miniapp_kind_room_conflict',
        path: 'manifest.json#miniapp_kind',
        message: '声明了多人房间（room）的小程序不能将 miniapp_kind 设为 "app"',
      })
    }
  }

  if (obj.room !== undefined) {
    if (!declaredScopeSet.has('room:session')) {
      errors.push({
        severity: 'error',
        code: 'manifest_room_permission_missing',
        path: 'manifest.json#room',
        message: 'manifest.json 声明 room 配置块时必须在 permissions 中声明 room:session',
      })
    }
    const rm = obj.room as Record<string, unknown>
    if (!rm || typeof rm !== 'object' || Array.isArray(rm)) {
      errors.push({ severity: 'error', code: 'manifest_room_invalid', path: 'manifest.json#room', message: 'room 必须为对象' })
    } else {
      const minSeats = rm.min_seats === undefined ? 2 : rm.min_seats
      const maxSeats = rm.max_seats === undefined ? (typeof minSeats === 'number' ? minSeats : 2) : rm.max_seats
      if (typeof minSeats !== 'number' || !Number.isInteger(minSeats) || minSeats < 2 || minSeats > 12) {
        errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: 'manifest.json#room', message: 'room.min_seats 必须为 2..12 的整数' })
      }
      if (typeof maxSeats !== 'number' || !Number.isInteger(maxSeats) || maxSeats < (typeof minSeats === 'number' ? minSeats : 2) || maxSeats > 12) {
        errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: 'manifest.json#room', message: 'room.max_seats 必须为 min_seats..12 的整数' })
      }
      if (rm.allow_spectators !== undefined && typeof rm.allow_spectators !== 'boolean') {
        errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: 'manifest.json#room.allow_spectators', message: 'room.allow_spectators 必须为布尔值' })
      }
      if (rm.allow_open_invite !== undefined && typeof rm.allow_open_invite !== 'boolean') {
        errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: 'manifest.json#room.allow_open_invite', message: 'room.allow_open_invite 必须为布尔值' })
      }
      if (rm.realtime !== undefined && typeof rm.realtime !== 'boolean') {
        errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: 'manifest.json#room.realtime', message: 'room.realtime 必须为布尔值' })
      }
      if (rm.default_seat_labels !== undefined) {
        if (!Array.isArray(rm.default_seat_labels) || rm.default_seat_labels.length > (typeof maxSeats === 'number' ? maxSeats : 12)) {
          errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: 'manifest.json#room', message: 'room.default_seat_labels 数量不能超过 max_seats' })
        } else {
          for (let i = 0; i < rm.default_seat_labels.length; i++) {
            const rawLabel = rm.default_seat_labels[i]
            if (typeof rawLabel !== 'string') {
              errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: `manifest.json#room.default_seat_labels[${i}]`, message: '座位标签必须为字符串' })
              continue
            }
            const trimmed = rawLabel.trim()
            const runeLen = [...trimmed].length
            if (runeLen < 1 || runeLen > 16 || /[<>]/.test(trimmed) || /https?:\/\//i.test(trimmed)) {
              errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: `manifest.json#room.default_seat_labels[${i}]`, message: '座位标签必须为 1..16 个字符且不能包含外链或 HTML' })
            }
          }
        }
      }
      if (rm.milestone_templates !== undefined) {
        if (!rm.milestone_templates || typeof rm.milestone_templates !== 'object' || Array.isArray(rm.milestone_templates)) {
          errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: 'manifest.json#room', message: 'room.milestone_templates 必须为键值对象' })
        } else {
          const entries = Object.entries(rm.milestone_templates as Record<string, unknown>)
          if (entries.length > 8) {
            errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: 'manifest.json#room', message: 'room.milestone_templates 最多声明 8 条模板' })
          }
          for (const [k, v] of entries) {
            const trimmedVal = typeof v === 'string' ? v.trim() : ''
            const runeLen = [...trimmedVal].length
            if (!ROOM_TEMPLATE_KEY_RE.test(k) || typeof v !== 'string' || runeLen < 4 || runeLen > 120) {
              errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: `manifest.json#room.milestone_templates.${k}`, message: `里程碑模板 ${k} 键名或长度不合法` })
              continue
            }
            if (/[<>]/.test(v) || /https?:\/\//i.test(v)) {
              errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: `manifest.json#room.milestone_templates.${k}`, message: `里程碑模板 ${k} 禁止包含 HTML 标签或外链` })
            }
            for (const match of v.matchAll(ROOM_PLACEHOLDER_RE)) {
              const rawPh = match[1]
              if (rawPh === undefined) continue
              const ph = rawPh.trim()
              if (ph === 'winner' || ph === 'seat_label' || ph === 'players') continue
              if (ph.startsWith('stat:') && ROOM_STAT_KEY_RE.test(ph.slice(5))) continue
              errors.push({ severity: 'error', code: 'manifest_room_config_invalid', path: `manifest.json#room.milestone_templates.${k}`, message: `里程碑模板包含不支持的占位符 {${ph}}` })
            }
          }
        }
      }
    }
  }

  if (obj.ai !== undefined) {
    if (!obj.ai || typeof obj.ai !== 'object' || Array.isArray(obj.ai)) {
      errors.push({ severity: 'error', code: 'manifest_ai_invalid', path: 'manifest.json#ai', message: 'ai 必须为对象' })
    } else {
      const aiObj = obj.ai as Record<string, unknown>
      const seenSlots = new Set<string>()
      for (const field of ['required_slots', 'optional_slots'] as const) {
        const list = aiObj[field]
        if (list === undefined) continue
        if (!Array.isArray(list)) {
          errors.push({ severity: 'error', code: 'manifest_ai_slot_invalid', path: `manifest.json#ai.${field}`, message: `ai.${field} 必须为字符串数组` })
          continue
        }
        for (const rawSlot of list) {
          const slot = typeof rawSlot === 'string' ? rawSlot.trim() : ''
          if (!VALID_AI_SLOTS.has(slot)) {
            errors.push({ severity: 'error', code: 'manifest_ai_slot_invalid', path: `manifest.json#ai.${field}`, message: `manifest.json ai.${field} 包含不支持的能力槽位: ${String(rawSlot)}` })
          } else if (seenSlots.has(slot)) {
            errors.push({ severity: 'error', code: 'manifest_ai_slot_invalid', path: `manifest.json#ai.${field}`, message: `manifest.json ai 槽位重复声明: ${slot}` })
          } else {
            seenSlots.add(slot)
          }
        }
      }
    }
  }

  if (obj.pipelines !== undefined) {
    if (!Array.isArray(obj.pipelines) || obj.pipelines.length > 4) {
      errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: 'manifest.json#pipelines', message: 'pipelines 必须为长度 ≤ 4 的数组' })
    } else if (obj.pipelines.length > 0) {
      if (!declaredScopes.has('pipeline:run')) {
        errors.push({ severity: 'error', code: 'manifest_pipeline_permission_missing', path: 'manifest.json#pipelines', message: '声明 pipelines 时必须在 permissions 中声明 pipeline:run' })
      }
      if (!declaredScopes.has('storage:private')) {
        errors.push({ severity: 'error', code: 'manifest_pipeline_permission_missing', path: 'manifest.json#pipelines', message: '声明 pipelines 时必须在 permissions 中声明 storage:private' })
      }
      const seenPipelineIds = new Set<string>()
      for (let i = 0; i < obj.pipelines.length; i++) {
        const pipe = obj.pipelines[i] as Record<string, unknown> | undefined
        if (!pipe || typeof pipe !== 'object') {
          errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: `manifest.json#pipelines[${i}]`, message: 'pipeline 项必须为对象' })
          continue
        }
        const pid = typeof pipe.id === 'string' ? pipe.id.trim() : ''
        if (!PIPELINE_ID_RE.test(pid)) {
          errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: `manifest.json#pipelines[${i}]`, message: `pipeline.id 必须匹配 ^[a-z0-9][a-z0-9_-]{1,47}$: ${pid}` })
        } else if (seenPipelineIds.has(pid)) {
          errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: `manifest.json#pipelines[${i}]`, message: `pipeline.id 重复: ${pid}` })
        } else {
          seenPipelineIds.add(pid)
        }
        const pname = typeof pipe.name === 'string' ? pipe.name.trim() : ''
        if (pname.length < 2 || pname.length > 40) {
          errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: `manifest.json#pipelines[${i}]`, message: `pipeline.name 必须为 2..40 个字符: ${pid}` })
        }
        if (!Array.isArray(pipe.triggers) || pipe.triggers.length < 1 || pipe.triggers.length > 3) {
          errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: `manifest.json#pipelines[${i}].triggers`, message: `pipeline.triggers 数量必须为 1..3 项: ${pid}` })
        } else {
          for (let j = 0; j < pipe.triggers.length; j++) {
            const tr = pipe.triggers[j] as Record<string, unknown> | undefined
            const ttype = typeof tr?.type === 'string' ? tr.type.trim() : ''
            if (ttype !== 'manual_backfill' && ttype !== 'on_data_change' && ttype !== 'schedule') {
              errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: `manifest.json#pipelines[${i}].triggers[${j}]`, message: `不支持的 pipeline trigger 类型: ${ttype || '(empty)'}` })
            }
          }
        }
        if (!Array.isArray(pipe.steps) || pipe.steps.length < 1 || pipe.steps.length > 8) {
          errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: `manifest.json#pipelines[${i}].steps`, message: `pipeline.steps 数量必须为 1..8 步: ${pid}` })
        } else {
          const seenStepIds = new Set<string>()
          for (let j = 0; j < pipe.steps.length; j++) {
            const st = pipe.steps[j] as Record<string, unknown> | undefined
            const stepPath = `manifest.json#pipelines[${i}].steps[${j}]`
            if (!st || typeof st !== 'object' || Array.isArray(st)) {
              errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: stepPath, message: `pipeline.steps[${j}] 必须为对象: ${pid}` })
              continue
            }
            const sid = typeof st.id === 'string' ? st.id.trim() : ''
            if (!PIPELINE_STEP_ID_RE.test(sid)) {
              errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: `${stepPath}.id`, message: `pipeline ${pid} 步骤 id 不合法: ${sid || '(empty)'}` })
            } else if (seenStepIds.has(sid)) {
              errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: `${stepPath}.id`, message: `pipeline ${pid} 步骤 id 重复: ${sid}` })
            } else {
              seenStepIds.add(sid)
            }
            const kind = typeof st.kind === 'string' ? st.kind.trim() : ''
            if (!VALID_PIPELINE_STEP_KINDS.has(kind)) {
              errors.push({
                severity: 'error',
                code: 'manifest_pipeline_invalid',
                path: `${stepPath}.kind`,
                message: `pipeline ${pid} 步骤 ${sid || j} 使用了不支持的 kind（合法值：${ARKME_MINIAPP_PIPELINE_STEP_KINDS.join(', ')}）: ${kind || '(empty)'}`,
              })
            }
            if (st.slot !== undefined) {
              const stepSlot = typeof st.slot === 'string' ? st.slot.trim() : ''
              if (!VALID_AI_SLOTS.has(stepSlot)) {
                errors.push({
                  severity: 'error',
                  code: 'manifest_ai_slot_invalid',
                  path: `${stepPath}.slot`,
                  message: `pipeline ${pid} 步骤 ${sid || j} 指定了不支持的 AI 槽位: ${String(st.slot)}`,
                })
              }
            }
            if (kind === 'fetch_source' || kind === 'semantic_recall') {
              const sources = extractPipelineStepSources(st)
              if (kind === 'fetch_source' && (!sources || sources.length === 0)) {
                errors.push({
                  severity: 'error',
                  code: 'manifest_pipeline_invalid',
                  path: `${stepPath}.sources`,
                  message: `pipeline ${pid} 步骤 ${sid || j} (fetch_source) 缺少 sources`,
                })
              } else if (sources && sources.length > 0) {
                for (const rawSrc of sources) {
                  const src = rawSrc.trim()
                  const reqScope = PIPELINE_SOURCE_SCOPE_MAP[src]
                  if (!reqScope) {
                    errors.push({
                      severity: 'error',
                      code: 'manifest_pipeline_source_invalid',
                      path: `${stepPath}.sources`,
                      message: `pipeline ${pid} 步骤 ${sid || j} 包含不支持的数据源: ${src}`,
                    })
                  } else if (!declaredScopes.has(reqScope)) {
                    errors.push({
                      severity: 'error',
                      code: 'manifest_pipeline_permission_missing',
                      path: `${stepPath}.sources`,
                      message: `pipeline ${pid} 步骤 ${sid || j} 使用数据源 ${src} 必须声明权限 ${reqScope}`,
                    })
                  }
                }
              }
            }
            if (kind === 'collection_write' && typeof st.collection === 'string' && st.collection.trim() !== '') {
              if (!COLLECTION_NAME_RE.test(st.collection.trim())) {
                errors.push({
                  severity: 'error',
                  code: 'manifest_pipeline_invalid',
                  path: `${stepPath}.collection`,
                  message: `pipeline ${pid} 步骤 ${sid || j} 集合名称不合法: ${st.collection}`,
                })
              }
            }
          }
        }
      }
    }
  }

  if (obj.display !== undefined) {
    const disp = obj.display as Record<string, unknown>
    if (!disp || typeof disp !== 'object' || Array.isArray(disp)) {
      errors.push({ severity: 'error', code: 'manifest_display_invalid', path: 'manifest.json#display', message: 'display 必须为对象' })
    } else {
      if (disp.theme !== undefined && disp.theme !== 'auto' && disp.theme !== 'light' && disp.theme !== 'dark') {
        errors.push({ severity: 'error', code: 'manifest_display_invalid', path: 'manifest.json#display.theme', message: 'display.theme 仅支持 auto / light / dark' })
      }
      if (disp.orientation !== undefined && disp.orientation !== 'portrait' && disp.orientation !== 'landscape' && disp.orientation !== 'auto') {
        errors.push({ severity: 'error', code: 'manifest_display_invalid', path: 'manifest.json#display.orientation', message: 'display.orientation 仅支持 portrait / landscape / auto' })
      }
      if (disp.navigation_title !== undefined && (typeof disp.navigation_title !== 'string' || [...disp.navigation_title.trim()].length > 32)) {
        errors.push({ severity: 'error', code: 'manifest_display_invalid', path: 'manifest.json#display.navigation_title', message: 'display.navigation_title 必须为 ≤ 32 字字符串' })
      }
      if (disp.ui_kit !== undefined && disp.ui_kit !== 'none' && disp.ui_kit !== 'arkme-v1') {
        errors.push({ severity: 'error', code: 'manifest_display_invalid', path: 'manifest.json#display.ui_kit', message: 'display.ui_kit 仅支持 none / arkme-v1' })
      }
      if (disp.presentation !== undefined && disp.presentation !== 'fullscreen' && disp.presentation !== 'sheet') {
        errors.push({ severity: 'error', code: 'manifest_display_invalid', path: 'manifest.json#display.presentation', message: 'display.presentation 仅支持 fullscreen / sheet' })
      }
      if (disp.presentation === 'sheet' && disp.immersive === true) {
        errors.push({ severity: 'error', code: 'manifest_display_invalid', path: 'manifest.json#display.presentation', message: 'display.presentation 为 sheet 时不能同时开启 immersive' })
      }
      if (disp.layout !== undefined && disp.layout !== 'compact' && disp.layout !== 'responsive') {
        errors.push({ severity: 'error', code: 'manifest_display_invalid', path: 'manifest.json#display.layout', message: 'display.layout 仅支持 compact / responsive' })
      }
      if (disp.scroll_policy !== undefined && disp.scroll_policy !== 'explicit') {
        errors.push({ severity: 'error', code: 'manifest_display_invalid', path: 'manifest.json#display.scroll_policy', message: 'display.scroll_policy 仅支持 explicit' })
      }
      for (const boolKey of ['immersive', 'disable_bounce', 'disable_selection', 'allow_zoom', 'horizontal_scroll', 'allow_selection', 'pull_to_refresh', 'sheet_expandable'] as const) {
        if (disp[boolKey] !== undefined && typeof disp[boolKey] !== 'boolean') {
          errors.push({ severity: 'error', code: 'manifest_display_invalid', path: `manifest.json#display.${boolKey}`, message: `display.${boolKey} 必须为布尔值` })
        }
      }
    }
  }

  if (obj.storage !== undefined) {
    const st = obj.storage as Record<string, unknown>
    if (!st || typeof st !== 'object' || typeof st.schema_version !== 'number' || !Number.isInteger(st.schema_version) || st.schema_version < 1) {
      errors.push({ severity: 'error', code: 'manifest_storage_schema', path: 'manifest.json', message: 'storage.schema_version 必须为正整数' })
    }
  }

  if (obj.activity_spec !== undefined) {
    const spec = obj.activity_spec as Record<string, unknown>
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: 'manifest.json#activity_spec', message: 'activity_spec 必须为对象' })
    } else {
      if (spec.spec_version !== 1) {
        errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: 'manifest.json#activity_spec.spec_version', message: 'activity_spec.spec_version 必须为 1' })
      }
      const mode = typeof spec.mode === 'string' ? spec.mode.trim() : ''
      if (mode !== 'semantic' && mode !== 'lifecycle_only') {
        errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: 'manifest.json#activity_spec.mode', message: 'activity_spec.mode 仅支持 "semantic" 或 "lifecycle_only"' })
      }
      if (mode === 'semantic' && !declaredScopes.has('activity:write')) {
        errors.push({
          severity: 'error',
          code: 'manifest_activity_spec_permission_missing',
          path: 'manifest.json#activity_spec',
          message: 'activity_spec.mode="semantic" 必须在 permissions 中声明可选权限 activity:write (required: false)',
        })
      }

      const validateMetricKeyList = (rawKeys: unknown, keyPath: string) => {
        if (rawKeys === undefined) return
        if (!Array.isArray(rawKeys) || rawKeys.length > 32) {
          errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: keyPath, message: '指标键列表必须为长度 ≤ 32 的数组' })
          return
        }
        for (let kIdx = 0; kIdx < rawKeys.length; kIdx++) {
          const rawKey = rawKeys[kIdx]
          const isObjMetric = Boolean(rawKey && typeof rawKey === 'object' && !Array.isArray(rawKey))
          const key = typeof rawKey === 'string'
            ? rawKey.trim()
            : isObjMetric && typeof (rawKey as Record<string, unknown>).key === 'string'
              ? String((rawKey as Record<string, unknown>).key).trim()
              : ''
          if (!ACTIVITY_METRIC_KEY_RE.test(key)) {
            const desc = isObjMetric ? JSON.stringify(rawKey) : String(rawKey)
            errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `${keyPath}[${kIdx}]`, message: `非法的活动指标键名: ${desc}` })
          } else if (isForbiddenActivityMetricKey(key)) {
            errors.push({ severity: 'error', code: 'activity_secret_metric_key', path: `${keyPath}[${kIdx}]`, message: `activity_spec 禁止声明敏感指标键: ${key}` })
          }
          if (isObjMetric) {
            const agg = (rawKey as Record<string, unknown>).agg
            if (agg !== undefined && (typeof agg !== 'string' || !ACTIVITY_METRIC_AGG_MODES.has(agg.trim()))) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `${keyPath}[${kIdx}].agg`, message: `非法的活动指标聚合模式: ${String(agg)}` })
            }
          }
        }
      }

      const declaredActivityKinds = new Set<string>()
      const declaredActionKinds = new Set<string>()

      if (spec.activities !== undefined) {
        if (!Array.isArray(spec.activities) || spec.activities.length > 32) {
          errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: 'manifest.json#activity_spec.activities', message: 'activity_spec.activities 必须为长度 ≤ 32 的数组' })
        } else {
          for (let i = 0; i < spec.activities.length; i++) {
            const entry = spec.activities[i] as Record<string, unknown> | undefined
            const entryPath = `manifest.json#activity_spec.activities[${i}]`
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: entryPath, message: 'activities 项必须为对象' })
              continue
            }
            const kind = typeof entry.kind === 'string' ? entry.kind.trim() : ''
            if (!ACTIVITY_KIND_RE.test(kind)) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `${entryPath}.kind`, message: `activity kind 格式不合法: ${kind || '(empty)'}` })
            } else if (declaredActivityKinds.has(kind)) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `${entryPath}.kind`, message: `重复声明 activity kind: ${kind}` })
            } else {
              declaredActivityKinds.add(kind)
            }
            const label = typeof entry.label === 'string' ? entry.label.trim() : ''
            const labelLen = [...label].length
            if (labelLen < 1 || labelLen > 40 || /[<>]/.test(label) || /https?:\/\//i.test(label)) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `${entryPath}.label`, message: 'activity label 必须为 1..40 字且不含 HTML 或外链' })
            }
            validateMetricKeyList(entry.metrics, `${entryPath}.metrics`)
            validateMetricKeyList(entry.metric_keys, `${entryPath}.metric_keys`)
          }
        }
      }

      if (spec.actions !== undefined) {
        if (!Array.isArray(spec.actions) || spec.actions.length > 64) {
          errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: 'manifest.json#activity_spec.actions', message: 'activity_spec.actions 必须为长度 ≤ 64 的数组' })
        } else {
          for (let i = 0; i < spec.actions.length; i++) {
            const entry = spec.actions[i] as Record<string, unknown> | undefined
            const entryPath = `manifest.json#activity_spec.actions[${i}]`
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: entryPath, message: 'actions 项必须为对象' })
              continue
            }
            const kind = typeof entry.kind === 'string' ? entry.kind.trim() : ''
            if (!ACTIVITY_KIND_RE.test(kind)) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `${entryPath}.kind`, message: `action kind 格式不合法: ${kind || '(empty)'}` })
            } else if (declaredActionKinds.has(kind)) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `${entryPath}.kind`, message: `重复声明 action kind: ${kind}` })
            } else {
              declaredActionKinds.add(kind)
            }
            const label = typeof entry.label === 'string' ? entry.label.trim() : ''
            const labelLen = [...label].length
            if (labelLen < 1 || labelLen > 40 || /[<>]/.test(label) || /https?:\/\//i.test(label)) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `${entryPath}.label`, message: 'action label 必须为 1..40 字且不含 HTML 或外链' })
            }
            if (entry.activity_kind !== undefined) {
              const parentKind = typeof entry.activity_kind === 'string' ? entry.activity_kind.trim() : ''
              if (!ACTIVITY_KIND_RE.test(parentKind)) {
                errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `${entryPath}.activity_kind`, message: `action activity_kind 格式不合法: ${String(entry.activity_kind)}` })
              } else if (declaredActivityKinds.size > 0 && !declaredActivityKinds.has(parentKind)) {
                errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `${entryPath}.activity_kind`, message: `action activity_kind 引用了未声明的 activity: ${parentKind}` })
              }
            }
            validateMetricKeyList(entry.metrics, `${entryPath}.metrics`)
            validateMetricKeyList(entry.metric_keys, `${entryPath}.metric_keys`)
          }
        }
      }

      if (mode === 'semantic' && declaredActivityKinds.size === 0 && declaredActionKinds.size === 0) {
        errors.push({
          severity: 'error',
          code: 'manifest_activity_spec_invalid',
          path: 'manifest.json#activity_spec',
          message: 'activity_spec.mode="semantic" 至少需声明 1 个 activities 或 actions 语义类型',
        })
      }

      if (spec.metric_agg !== undefined) {
        if (!spec.metric_agg || typeof spec.metric_agg !== 'object' || Array.isArray(spec.metric_agg)) {
          errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: 'manifest.json#activity_spec.metric_agg', message: 'activity_spec.metric_agg 必须为键值对象' })
        } else {
          for (const [rawKey, rawAgg] of Object.entries(spec.metric_agg as Record<string, unknown>)) {
            const key = rawKey.trim()
            if (!ACTIVITY_METRIC_KEY_RE.test(key)) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `manifest.json#activity_spec.metric_agg.${rawKey}`, message: `metric_agg 键名不合法: ${rawKey}` })
            } else if (isForbiddenActivityMetricKey(key)) {
              errors.push({ severity: 'error', code: 'activity_secret_metric_key', path: `manifest.json#activity_spec.metric_agg.${rawKey}`, message: `activity_spec.metric_agg 禁止声明敏感指标键: ${key}` })
            }
            if (typeof rawAgg !== 'string' || !ACTIVITY_METRIC_AGG_MODES.has(rawAgg)) {
              errors.push({ severity: 'error', code: 'manifest_activity_spec_invalid', path: `manifest.json#activity_spec.metric_agg.${rawKey}`, message: `metric_agg 聚合模式不合法: ${String(rawAgg)}` })
            }
          }
        }
      }
    }
  }

  if (errors.length > 0) return { errors }
  return { manifest: obj as unknown as MiniAppManifestV0, errors: [] }
}

export function validateMiniAppArchiveEntry(params: {
  rawPath: string
  isDirectory: boolean
  isSymlink: boolean
  uncompressedBytes: number
  runningBytes: number
  runningFiles: number
}): MiniAppValidationIssue | null {
  const { rawPath, isDirectory, isSymlink, uncompressedBytes, runningBytes, runningFiles } = params
  if (isSymlink) {
    return { severity: 'error', code: 'archive_symlink_forbidden', path: rawPath, message: '压缩包禁止包含符号链接' }
  }
  const lower = rawPath.toLowerCase()
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\') || rawPath.startsWith('/') || lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) {
    return { severity: 'error', code: 'archive_path_traversal', path: rawPath, message: '压缩包路径非法或存在路径穿越风险' }
  }
  const normalized = rawPath.replace(/^\/+|\/+$/g, '')
  const segments = normalized.split('/')
  if (segments.length === 0 || segments.some((s) => s === '' || s === '.' || s === '..' || s.startsWith('.'))) {
    return { severity: 'error', code: 'archive_path_traversal', path: rawPath, message: '压缩包禁止包含 .. 或隐藏文件路径' }
  }
  if (isDirectory) return null
  if (runningFiles + 1 > ARKME_MINIAPP_LIMITS.maxExtractedFiles) {
    return { severity: 'error', code: 'archive_file_count_exceeded', path: rawPath, message: `解压文件数超出上限 (${ARKME_MINIAPP_LIMITS.maxExtractedFiles})` }
  }
  if (uncompressedBytes < 0 || runningBytes + uncompressedBytes > ARKME_MINIAPP_LIMITS.maxExtractedBytes) {
    return { severity: 'error', code: 'archive_extracted_size_exceeded', path: rawPath, message: `解压总大小超出上限 (${ARKME_MINIAPP_LIMITS.maxExtractedBytes} bytes)` }
  }
  const ext = path.extname(normalized).slice(1).toLowerCase()
  if (!ARKME_MINIAPP_ALLOWED_EXTENSIONS.has(ext)) {
    return { severity: 'error', code: 'archive_disallowed_extension', path: rawPath, message: `不允许的文件扩展名: .${ext || '(none)'}` }
  }
  return null
}

function unescapeSVGEntities(text: string): string {
  return text
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    })
}

export function validateMiniAppSVG(svgText: string, filePath: string): MiniAppValidationIssue[] {
  const issues: MiniAppValidationIssue[] = []
  const decoded = unescapeSVGEntities(unescapeSVGEntities(svgText))
  const checks: Array<[string, RegExp, string]> = [
    ['svg_script_tag', /<\s*script\b/i, 'SVG 禁止包含 <script> 标签'],
    ['svg_foreign_object', /<\s*foreignObject\b/i, 'SVG 禁止包含 <foreignObject>'],
    ['svg_animate_tag', /<\s*(?:animate|set|animateTransform|animateMotion)\b/i, 'SVG 禁止包含 SMIL 动画标签'],
    ['svg_css_import', /@import\b/i, 'SVG 禁止包含 CSS @import'],
    ['svg_inline_event', /\bon[a-z]+\s*=/i, 'SVG 禁止包含内联事件属性 (on*=)'],
    ['svg_javascript_uri', /javascript\s*:/i, 'SVG 禁止包含 javascript: URI'],
    ['svg_external_href', /\b(?:xlink:)?href\s*=\s*["']\s*(?:https?:|\/\/|data:text\/html)/i, 'SVG 禁止引用外部 href'],
    ['svg_external_url', /url\s*\(\s*["']?\s*(?:https?:|\/\/)/i, 'SVG 禁止引用外部 CSS url()'],
  ]
  for (const [code, regex, message] of checks) {
    if (regex.test(svgText) || regex.test(decoded)) {
      issues.push({ severity: 'error', code, path: filePath, message })
    }
  }
  return issues
}

/**
 * Extracts referenced `mp.*` capabilities from built JS code for bidirectional
 * alignment with `manifest.json#permissions`.
 *
 * Uses strict `\b` word boundaries and requires `mp` namespace (or literal
 * `'mp....'` bridge method names) so identifiers like `openai.complete` or
 * `localStorage.get` never cause false positives.
 */
function extractCallArgSlice(source: string, openParenIdx: number): string {
  // openParenIdx points right after the opening '('
  let depth = 1
  let inQuote = ''
  let escaped = false
  for (let i = openParenIdx; i < source.length; i++) {
    const ch = source[i]!
    if (inQuote) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === inQuote) {
        inQuote = ''
      }
      continue
    }
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2)
      if (nl === -1) return ''
      i = nl
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      if (end === -1) return ''
      i = end + 1
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inQuote = ch
      continue
    }
    if (ch === '(') {
      depth++
    } else if (ch === ')') {
      depth--
      if (depth === 0) {
        return source.slice(openParenIdx, i)
      }
    }
  }
  return ''
}

function isMultimodalTopLevelProp(key: string, val: string): boolean {
  if (key === 'slot') {
    return val.startsWith('"multimodal.understand"') || val.startsWith("'multimodal.understand'")
  }
  if (key === 'attachments') {
    if (!val || val.startsWith('undefined') || val.startsWith('null') || val.startsWith('false')) {
      return false
    }
    if (val.startsWith('[')) {
      const inner = val.slice(1).trimStart()
      if (inner.startsWith(']')) return false
    }
    return true
  }
  return false
}

function isMultimodalAICompleteArgs(callArgs: string): boolean {
  let braceDepth = 0
  let bracketDepth = 0
  let parenDepth = 0
  let inQuote = ''
  let escaped = false
  for (let i = 0; i < callArgs.length; i++) {
    const ch = callArgs[i]!
    if (inQuote) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === inQuote) {
        inQuote = ''
      }
      continue
    }
    if (ch === '/' && callArgs[i + 1] === '/') {
      const nl = callArgs.indexOf('\n', i + 2)
      if (nl === -1) break
      i = nl
      continue
    }
    if (ch === '/' && callArgs[i + 1] === '*') {
      const end = callArgs.indexOf('*/', i + 2)
      if (end === -1) break
      i = end + 1
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inQuote = ch
      continue
    }
    if (ch === '{') {
      braceDepth++
    } else if (ch === '}') {
      if (braceDepth > 0) braceDepth--
    } else if (ch === '[') {
      bracketDepth++
    } else if (ch === ']') {
      if (bracketDepth > 0) bracketDepth--
    } else if (ch === '(') {
      parenDepth++
    } else if (ch === ')') {
      if (parenDepth > 0) parenDepth--
    } else if (braceDepth === 1 && bracketDepth === 0 && parenDepth === 0 && /[a-zA-Z_$]/.test(ch)) {
      let end = i + 1
      while (end < callArgs.length && /[a-zA-Z0-9_$]/.test(callArgs[end]!)) end++
      const key = callArgs.slice(i, end)
      const rest = callArgs.slice(end).trimStart()
      if (rest.startsWith(':')) {
        if (isMultimodalTopLevelProp(key, rest.slice(1).trimStart())) {
          return true
        }
      }
      i = end - 1
    }
  }
  return false
}

export function extractMiniAppScopesFromCode(source: string): MiniAppPermissionScope[] {
  const scopes = new Set<MiniAppPermissionScope>()
  const dot = String.raw`(?:\?\.)|\.`
  const rules: Array<[RegExp, MiniAppPermissionScope]> = [
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})arrangement(?:${dot})(?:query|batchGet)\b|['"]mp\.data\.arrangement\.(?:query|batchGet)['"]`, 'g'), 'arrangement:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})arrangement(?:${dot})(?:create|update|transition)\b|['"]mp\.data\.arrangement\.(?:create|update|transition)['"]`, 'g'), 'arrangement:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})arrangement(?:${dot})delete\b|['"]mp\.data\.arrangement\.delete['"]`, 'g'), 'arrangement:delete'],
    [new RegExp(String.raw`\bmp(?:${dot})storage(?:${dot})(?:get|set|remove|listKeys|getMeta|commitMigration)\b|['"]mp\.storage\.(?:get|set|remove|listKeys|getMeta|commitMigration)['"]`, 'g'), 'storage:private'],
    [new RegExp(String.raw`\bmp(?:${dot})collection(?:${dot})(?:upsert|delete|query|sync|resync|vectorSearch|beginMigration|commitMigration|abortMigration)\b|['"]mp\.collection\.(?:upsert|delete|query|sync|resync|vectorSearch|beginMigration|commitMigration|abortMigration)['"]`, 'g'), 'storage:private'],
    [new RegExp(TEAM_DATA_LIST_MOUNTS_CALL_RE.source, 'g'), 'storage:team'],
    [new RegExp(LOCATION_ATTEST_CALL_RE.source, 'g'), 'location:attest'],
    [new RegExp(String.raw`\bmp\s*(?:(?:\?\.|\.)\s*team(?:Collection|\s*(?:\?\.|\.)\s*collection)|(?:\?\.\s*)?\[\s*['"]teamCollection['"]\s*\]|(?:\?\.\s*)?\[\s*['"]team['"]\s*\]\s*(?:\?\.\s*)?\[\s*['"]collection['"]\s*\])\s*(?:(?:\?\.|\.)\s*(?:upsert|delete|query|sync|resync|listMounts|attendanceWifiCheck|attendancePunch|attendanceRemind)\b|(?:\?\.\s*)?\[\s*['"](?:upsert|delete|query|sync|resync|listMounts|attendanceWifiCheck|attendancePunch|attendanceRemind)['"]\s*\])|['"]mp\.team(?:Collection|\.collection)\.(?:upsert|delete|query|sync|resync|listMounts|attendanceWifiCheck|attendancePunch|attendanceRemind)['"]`, 'g'), 'storage:team'],
    [new RegExp(String.raw`\bmp(?:${dot})media(?:${dot})(?:pickImage|pickVideo)\b|['"]mp\.media\.(?:pickImage|pickVideo)['"]`, 'g'), 'media:pick'],
    [new RegExp(String.raw`\bmp(?:${dot})media(?:${dot})(?:takePhoto|scanCode)\b|['"]mp\.media\.(?:takePhoto|scanCode)['"]`, 'g'), 'media:camera'],
    [new RegExp(String.raw`\bmp(?:${dot})media(?:${dot})recordAudio\b|['"]mp\.media\.recordAudio['"]`, 'g'), 'media:microphone'],
    [/['"]mp\.ai\.complete['"]/g, 'ai:complete'],
    [new RegExp(String.raw`\bmp(?:${dot})(?:ai(?:${dot})embed|collection(?:${dot})vectorSearch)\b|['"]mp\.(?:ai\.embed|collection\.vectorSearch)['"]`, 'g'), 'ai:embed'],
    [new RegExp(String.raw`\bmp(?:${dot})ai(?:${dot})multimodalComplete\b|['"]mp\.ai\.multimodalComplete['"]`, 'g'), 'ai:multimodal'],
    [new RegExp(String.raw`\bmp(?:${dot})ai(?:${dot})media(?:${dot})(?:submit|getJob|cancelJob)\b|['"]mp\.ai\.media\.(?:submit|getJob|cancelJob)['"]`, 'g'), 'ai:media_gen'],
    [new RegExp(String.raw`\bmp(?:${dot})pipeline(?:${dot})(?:list|trigger|cancel|getStatus)\b|['"]mp\.pipeline\.(?:list|trigger|cancel|getStatus)['"]`, 'g'), 'pipeline:run'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})topic(?:${dot})(?:list|resolve)\b|['"]mp\.data\.topic\.(?:list|resolve)['"]`, 'g'), 'topic:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})(?:record(?:${dot})(?:query|search|batchGet)|stats(?:${dot})(?:summary|activeTime|longRecords|keywords|keywordRecords)|calendar(?:${dot})(?:buckets|heat|dayRecords|firstRecord)|location(?:${dot})query|tag(?:${dot})(?:tree|records|listSuppressed))\b|['"]mp\.data\.(?:record\.(?:query|search|batchGet)|stats\.(?:summary|activeTime|longRecords|keywords|keywordRecords)|calendar\.(?:buckets|heat|dayRecords|firstRecord)|location\.query|tag\.(?:tree|records|listSuppressed))['"]`, 'g'), 'record:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})record(?:${dot})create\b|['"]mp\.data\.record\.create['"]`, 'g'), 'record:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})tag(?:${dot})(?:suppress|restore)\b|['"]mp\.data\.tag\.(?:suppress|restore)['"]`, 'g'), 'tag:manage'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})quickNote(?:${dot})(?:query|batchGet|search)\b|['"]mp\.data\.quickNote\.(?:query|batchGet|search)['"]`, 'g'), 'quick_note:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})quickNote(?:${dot})(?:create|update|move)\b|['"]mp\.data\.quickNote\.(?:create|update|move)['"]`, 'g'), 'quick_note:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})person(?:${dot})resolve\b|['"]mp\.data\.person\.resolve['"]`, 'g'), 'person:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})event(?:${dot})(?:catalog(?:${dot})list|stream(?:${dot})query|detail(?:${dot})get)\b|['"]mp\.data\.event\.(?:catalog\.list|stream\.query|detail\.get)['"]`, 'g'), 'event:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})event(?:${dot})(?:note(?:${dot})create|record(?:${dot})feedback|subscription(?:${dot})set|rule(?:${dot})(?:draft|confirm|update|delete))\b|['"]mp\.data\.event\.(?:note\.create|record\.feedback|subscription\.set|rule\.(?:draft|confirm|update|delete))['"]`, 'g'), 'event:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})event(?:${dot})(?:settings(?:${dot})(?:getSourceScope|setSourceScope)|model(?:${dot})(?:list|mutate)|process(?:${dot})(?:trigger|recalibrate))\b|['"]mp\.data\.event\.(?:settings\.(?:getSourceScope|setSourceScope)|model\.(?:list|mutate)|process\.(?:trigger|recalibrate))['"]`, 'g'), 'event:manage'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})anniversary(?:${dot})(?:home(?:${dot})get|detail(?:${dot})get|evidence(?:${dot})open|models(?:${dot})get|progress(?:${dot})get)\b|['"]mp\.data\.anniversary\.(?:home\.get|detail\.get|evidence\.open|models\.get|progress\.get)['"]`, 'g'), 'anniversary:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})anniversary(?:${dot})(?:candidate(?:${dot})(?:confirm|dismiss)|item(?:${dot})(?:create|delete))\b|['"]mp\.data\.anniversary\.(?:candidate\.(?:confirm|dismiss)|item\.(?:create|delete))['"]`, 'g'), 'anniversary:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})anniversary(?:${dot})(?:analysis(?:${dot})(?:refresh|stop)|model(?:${dot})activate)\b|['"]mp\.data\.anniversary\.(?:analysis\.(?:refresh|stop)|model\.activate)['"]`, 'g'), 'anniversary:manage'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})dayReview(?:${dot})(?:capabilities|monthStatus|state|result|models|prompts|source|evidence)\b|['"]mp\.data\.dayReview\.(?:capabilities|monthStatus|state|result|models|prompts|source|evidence)['"]`, 'g'), 'day_review:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})dayReview(?:${dot})(?:create|resume)\b|['"]mp\.data\.dayReview\.(?:create|resume)['"]`, 'g'), 'day_review:write'],
    [new RegExp(String.raw`\bmp(?:${dot})(?:data(?:${dot})entity(?:${dot})(?:home(?:${dot})page|detail(?:${dot})get|records(?:${dot})list|cleanup(?:${dot})(?:overview|scanStatus|items))|ui(?:${dot})openRelationshipDossier)\b|['"]mp\.(?:data\.entity\.(?:home\.page|detail\.get|records\.list|cleanup\.(?:overview|scanStatus|items))|ui\.openRelationshipDossier)['"]`, 'g'), 'entity:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})entity(?:${dot})(?:update|delete)\b|['"]mp\.data\.entity\.(?:update|delete)['"]`, 'g'), 'entity:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})entity(?:${dot})cleanup(?:${dot})(?:scanStart|applyReversible|mergeDuplicates|rollback)\b|['"]mp\.data\.entity\.cleanup\.(?:scanStart|applyReversible|mergeDuplicates|rollback)['"]`, 'g'), 'entity:manage'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})teamAgent(?:${dot})query\b|['"]mp\.data\.teamAgent\.query['"]`, 'g'), 'team_agent:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})teamAgent(?:${dot})mutate\b|['"]mp\.data\.teamAgent\.mutate['"]`, 'g'), 'team_agent:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})teamAgent(?:${dot})manage\b|['"]mp\.data\.teamAgent\.manage['"]`, 'g'), 'team_agent:manage'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})teamIntake(?:${dot})query\b|['"]mp\.data\.teamIntake\.query['"]`, 'g'), 'team_intake:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})teamIntake(?:${dot})mutate\b|['"]mp\.data\.teamIntake\.mutate['"]`, 'g'), 'team_intake:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})teamIntake(?:${dot})manage\b|['"]mp\.data\.teamIntake\.manage['"]`, 'g'), 'team_intake:manage'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})contacts(?:${dot})(?:query|mutate)\b|['"]mp\.data\.contacts\.(?:query|mutate)['"]`, 'g'), 'system:contacts'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})mail(?:${dot})(?:query|mutate)\b|['"]mp\.data\.mail\.(?:query|mutate)['"]`, 'g'), 'system:mail'],
    [new RegExp(String.raw`\bmp(?:${dot})systemHardware(?:${dot})(?:getCapabilities|getSnapshot|invoke)\b|['"]mp\.systemHardware\.(?:getCapabilities|getSnapshot|invoke)['"]`, 'g'), 'system:hardware.devices'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})dingtalkArchive(?:${dot})(?:bindQuery|bindMutate)\b|['"]mp\.data\.dingtalkArchive\.(?:bindQuery|bindMutate)['"]`, 'g'), 'dingtalk_archive:bind'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})dingtalkArchive(?:${dot})(?:boundQuery|boundMutate)\b|['"]mp\.data\.dingtalkArchive\.(?:boundQuery|boundMutate)['"]`, 'g'), 'dingtalk_archive:bound_read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})wechatImport(?:${dot})query\b|['"]mp\.data\.wechatImport\.query['"]`, 'g'), 'wechat_import:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})wechatImport(?:${dot})manage\b|['"]mp\.data\.wechatImport\.manage['"]`, 'g'), 'wechat_import:manage'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})dingtalkArchive(?:${dot})query\b|['"]mp\.data\.dingtalkArchive\.query['"]`, 'g'), 'dingtalk_archive:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})dingtalkArchive(?:${dot})manage\b|['"]mp\.data\.dingtalkArchive\.manage['"]`, 'g'), 'dingtalk_archive:manage'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})recording(?:${dot})(?:query|batchGet|transcript|summaries|summaryRead|resolveSpeakers)\b|['"]mp\.data\.recording\.(?:query|batchGet|transcript|summaries|summaryRead|resolveSpeakers)['"]`, 'g'), 'recording:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})call(?:${dot})(?:query|batchGet|transcript)\b|['"]mp\.data\.call\.(?:query|batchGet|transcript)['"]`, 'g'), 'call:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})(?:chat(?:${dot})(?:listConversations|queryConversations|resolveConversations|queryMessages|searchMessages|batchGetMessages|readContext|listMembers|listMessageSources|readMessageChanges|readMessageContent|stats)|tag(?:${dot})conversationMessages)\b|['"]mp\.data\.(?:chat\.(?:listConversations|queryConversations|resolveConversations|queryMessages|searchMessages|batchGetMessages|readContext|listMembers|listMessageSources|readMessageChanges|readMessageContent|stats)|tag\.conversationMessages)['"]`, 'g'), 'chat:read'],
    [new RegExp(String.raw`\bmp(?:${dot})room(?:${dot})(?:getContext|getLaunchContext|inviteToChat|shareCurrentRoom|createOpenRoom|getSnapshot|claimSeat|leaveSeat|setReady|setStatus|updateStatus|emitMilestone|host(?:${dot})(?:kick|lock)|hostKick|hostLock|realtime(?:${dot})(?:connect|send|disconnect|getStatus))\b|['"]mp\.room\.(?:getContext|getLaunchContext|inviteToChat|shareCurrentRoom|createOpenRoom|getSnapshot|claimSeat|leaveSeat|setReady|setStatus|updateStatus|emitMilestone|host\.(?:kick|lock)|hostKick|hostLock|realtime\.(?:connect|send|disconnect|getStatus))['"]`, 'g'), 'room:session'],
    [new RegExp(String.raw`\bmp(?:${dot})room(?:${dot})state(?:${dot})(?:upsert|delete|query|sync)\b|['"]mp\.room\.state\.(?:upsert|delete|query|sync)['"]`, 'g'), 'room:state'],
    [new RegExp(String.raw`\bmp(?:${dot})conversation(?:${dot})(?:getContext|getMountSettings|openMountPicker|pickContext|listSpaces|listCommonGroups)\b|['"]mp\.conversation\.(?:getContext|getMountSettings|openMountPicker|pickContext|listSpaces|listCommonGroups)['"]`, 'g'), 'conversation:mount'],
    [new RegExp(String.raw`\bmp(?:${dot})conversation(?:${dot})listCommonGroups\b|['"]mp\.conversation\.listCommonGroups['"]|\bmp(?:${dot})data(?:${dot})chat(?:${dot})commonGroups\b|['"]mp\.data\.chat\.commonGroups['"]`, 'g'), 'chat:common_groups.read'],
    [new RegExp(String.raw`\bmp(?:${dot})conversation(?:${dot})(?:listMembers|collection(?:${dot})(?:upsert|delete|query|sync|resync))\b|['"]mp\.conversation\.(?:listMembers|collection\.(?:upsert|delete|query|sync|resync))['"]`, 'g'), 'conversation:state'],
    [new RegExp(String.raw`\bmp(?:${dot})notification(?:${dot})(?:send|requestPermission|history|schedule)\b|['"]mp\.notification\.(?:send|requestPermission|history|schedule(?:\.(?:upsert|list|delete))?)['"]`, 'g'), 'notification:send'],
  ]
  for (const [re, scope] of rules) {
    if (re.test(source)) scopes.add(scope)
  }

  // Only detect activity:write from non-comment mp.activity.{begin,emit,end} calls (capabilities() is permission-free).
  const nonCommentSource = stripJSComments(source)
  const activityWriteRe = new RegExp(String.raw`\bmp(?:${dot})activity(?:${dot})(?:begin|emit|end)\b|['"]mp\.activity\.(?:begin|emit|end)['"]`, 'g')
  if (activityWriteRe.test(nonCommentSource)) {
    scopes.add('activity:write')
  }

  // Match server extractMiniAppBridgePermissions: inspect mp.ai.complete(...) calls to distinguish
  // multimodal.understand / non-empty attachments (ai:multimodal) from text completion (ai:complete).
  const aiCompleteCallRe = new RegExp(String.raw`\bmp(?:${dot})ai(?:${dot})complete(?:\?\.)?\s*\(`, 'g')
  let match: RegExpExecArray | null
  let sawAiCompleteCall = false
  while ((match = aiCompleteCallRe.exec(source)) !== null) {
    sawAiCompleteCall = true
    const args = extractCallArgSlice(source, match.index + match[0].length)
    if (args && isMultimodalAICompleteArgs(args)) {
      scopes.add('ai:multimodal')
    } else {
      scopes.add('ai:complete')
    }
  }
  if (!sawAiCompleteCall && new RegExp(String.raw`\bmp(?:${dot})ai(?:${dot})complete\b`).test(source)) {
    scopes.add('ai:complete')
  }

  // Match server semantic.search source extraction (mp.data.semantic.search).
  const semanticSearchRe = new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})semantic(?:${dot})search(?:\?\.)?\s*\(`, 'g')
  while ((match = semanticSearchRe.exec(source)) !== null) {
    const args = extractCallArgSlice(source, match.index + match[0].length)
    const srcMatch = args.match(/\bsources\s*:\s*\[([^\]]*)\]/)
    if (srcMatch?.[1]) {
      const inner = srcMatch[1]
      if (inner.includes('"record"') || inner.includes("'record'")) scopes.add('record:read')
      if (inner.includes('"recording"') || inner.includes("'recording'")) scopes.add('recording:read')
      if (inner.includes('"chat"') || inner.includes("'chat'")) scopes.add('chat:read')
    }
  }

  return [...scopes].sort()
}

function findViewportMetaTag(html: string): string | null {
  const lower = html.toLowerCase()
  let pos = 0
  while (pos < lower.length) {
    const start = lower.indexOf('<meta', pos)
    if (start === -1) return null
    const after = lower[start + 5]
    if (after !== undefined && after !== ' ' && after !== '\t' && after !== '\n' && after !== '\r' && after !== '/' && after !== '>') {
      pos = start + 5
      continue
    }
    const end = lower.indexOf('>', start + 5)
    if (end === -1) return null
    const tag = html.slice(start, end + 1)
    if (/\bname\s*=\s*(?:["']\s*viewport\s*["']|viewport(?:\s|\/|>))/i.test(tag)) {
      return tag
    }
    pos = end + 1
  }
  return null
}

export function stripHTMLComments(html: string): string {
  let out = ''
  let pos = 0
  while (pos < html.length) {
    const start = html.indexOf('<!--', pos)
    if (start === -1) {
      out += html.slice(pos)
      break
    }
    out += html.slice(pos, start)
    const end = html.indexOf('-->', start + 4)
    if (end === -1) break
    pos = end + 3
  }
  return out
}

export function stripCSSComments(css: string): string {
  let out = ''
  let chunkStart = 0
  let quote = ''
  let escaped = false
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!
    if (quote) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quote) {
        quote = ''
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '/' && css[i + 1] === '*') {
      out += css.slice(chunkStart, i)
      const end = css.indexOf('*/', i + 2)
      if (end === -1) {
        chunkStart = css.length
        break
      }
      out += ' '
      i = end + 1
      chunkStart = end + 2
    }
  }
  if (chunkStart < css.length) out += css.slice(chunkStart)
  return out
}

function splitTopLevelCSV(input: string): string[] {
  const parts: string[] = []
  let start = 0
  let paren = 0
  let bracket = 0
  let quote = ''
  let escaped = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quote) {
      if (escaped) { escaped = false } else if (ch === '\\') { escaped = true } else if (ch === quote) { quote = '' }
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '(') { paren++; continue }
    if (ch === ')') { if (paren > 0) paren--; continue }
    if (ch === '[') { bracket++; continue }
    if (ch === ']') { if (bracket > 0) bracket--; continue }
    if (ch === ',' && paren === 0 && bracket === 0) {
      parts.push(input.slice(start, i))
      start = i + 1
    }
  }
  parts.push(input.slice(start))
  return parts
}

function extractSubjectCompoundSelector(selector: string): string {
  const trimmed = selector.trim()
  let lastSplit = -1
  let paren = 0
  let bracket = 0
  let quote = ''
  let escaped = false
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!
    if (quote) {
      if (escaped) { escaped = false } else if (ch === '\\') { escaped = true } else if (ch === quote) { quote = '' }
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '(') { paren++; continue }
    if (ch === ')') { if (paren > 0) paren--; continue }
    if (ch === '[') { bracket++; continue }
    if (ch === ']') { if (bracket > 0) bracket--; continue }
    if (paren === 0 && bracket === 0 && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '>' || ch === '+' || ch === '~')) {
      lastSplit = i
    }
  }
  return trimmed.slice(lastSplit + 1).trim()
}

const HARDCODED_BW_COLOR_RE = /^(?:#(?:fff|ffffff|000|000000)|white|black|rgb\(\s*(?:255\s*,\s*255\s*,\s*255|0\s*,\s*0\s*,\s*0)\s*\))(?:\s*!important)?$/i

function scanCSSMobileUXWarnings(
  css: string,
  options: { allowZoom: boolean; horizontalScroll: boolean; checkThemeColors?: boolean },
): { smallInputFont: boolean; fixedWideBody: boolean; hardcodedThemeColors: boolean; usesArkmeThemeToken: boolean } {
  const clean = stripCSSComments(css)
  const usesArkmeThemeToken = /--arkme-[a-z0-9-]+/i.test(clean)
  const checkThemeColors = options.checkThemeColors !== false && !usesArkmeThemeToken
  if (options.allowZoom && options.horizontalScroll && !checkThemeColors) {
    return { smallInputFont: false, fixedWideBody: false, hardcodedThemeColors: false, usesArkmeThemeToken }
  }
  let smallInputFont = false
  let fixedWideBody = false
  let hardcodedThemeColors = false

  type Frame =
    | { kind: 'at'; skip: boolean }
    | { kind: 'rule'; selector: string; declStart: number; skip: boolean }

  const stack: Frame[] = []
  let preludeStart = 0
  let quote = ''
  let escaped = false

  const inspectRule = (selectorList: string, declBlock: string): void => {
    let targetsInput = false
    let targetsRoot = false
    for (const rawSel of splitTopLevelCSV(selectorList)) {
      const subject = extractSubjectCompoundSelector(rawSel)
      if (!subject) continue
      if (!options.allowZoom && !smallInputFont && /^(?:input|textarea|select)(?:$|[.#:\[])/i.test(subject)) {
        targetsInput = true
      }
      if ((!options.horizontalScroll && !fixedWideBody) || (checkThemeColors && !hardcodedThemeColors)) {
        if (/^(?:html|body)(?:$|[.#:\[])/i.test(subject)) {
          targetsRoot = true
        }
      }
    }
    if (!targetsInput && !targetsRoot) return

    for (const rawDecl of declBlock.split(';')) {
      const colonIdx = rawDecl.indexOf(':')
      if (colonIdx === -1) continue
      const prop = rawDecl.slice(0, colonIdx).trim().toLowerCase()
      const val = rawDecl.slice(colonIdx + 1).trim()
      if (targetsInput && !smallInputFont && prop === 'font-size') {
        const m = /^(\d+(?:\.\d+)?)px(?:\s*!important)?$/i.exec(val)
        if (m) {
          const px = Number(m[1])
          if (px > 0 && px < 16) smallInputFont = true
        }
      } else if (targetsRoot && !options.horizontalScroll && !fixedWideBody && (prop === 'width' || prop === 'min-width')) {
        const m = /^(\d+(?:\.\d+)?)px(?:\s*!important)?$/i.exec(val)
        if (m) {
          const px = Number(m[1])
          if (px > 430) fixedWideBody = true
        }
      } else if (targetsRoot && checkThemeColors && !hardcodedThemeColors && (prop === 'background' || prop === 'background-color' || prop === 'color')) {
        if (!val.includes('var(') && HARDCODED_BW_COLOR_RE.test(val)) {
          hardcodedThemeColors = true
        }
      }
    }
  }

  for (let i = 0; i < clean.length; i++) {
    if ((options.allowZoom || smallInputFont) && (options.horizontalScroll || fixedWideBody) && (!checkThemeColors || hardcodedThemeColors)) break
    const ch = clean[i]!
    if (quote) {
      if (escaped) { escaped = false } else if (ch === '\\') { escaped = true } else if (ch === quote) { quote = '' }
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    const top = stack[stack.length - 1]
    if (ch === ';' && (!top || top.kind === 'at')) {
      preludeStart = i + 1
      continue
    }
    if (ch === '{') {
      const prelude = clean.slice(preludeStart, i).trim()
      const inheritedSkip = top ? top.skip : false
      if (prelude.startsWith('@')) {
        const lowerPrelude = prelude.toLowerCase()
        const isNonStyleAt = /^@(?:(?:-webkit-)?keyframes|font-face|page|property)\b/.test(lowerPrelude)
        let isDesktopMedia = false
        if (lowerPrelude.startsWith('@media')) {
          const minW = /\bmin-width\s*:\s*(\d+(?:\.\d+)?)px\b/.exec(lowerPrelude)
          if (minW && Number(minW[1]) >= 500) isDesktopMedia = true
        }
        stack.push({ kind: 'at', skip: inheritedSkip || isNonStyleAt || isDesktopMedia })
      } else {
        stack.push({ kind: 'rule', selector: prelude, declStart: i + 1, skip: inheritedSkip || (top?.kind === 'rule') })
      }
      preludeStart = i + 1
    } else if (ch === '}') {
      const popped = stack.pop()
      if (popped && popped.kind === 'rule' && !popped.skip) {
        inspectRule(popped.selector, clean.slice(popped.declStart, i))
      }
      preludeStart = i + 1
    }
  }

  return { smallInputFont, fixedWideBody, hardcodedThemeColors, usesArkmeThemeToken }
}

export function verifyMiniAppDirectory(
  distDir: string,
  options?: { archiveBytes?: number; allowSystemScopes?: boolean },
): MiniAppVerificationReport {
  const errors: MiniAppValidationIssue[] = []
  const warnings: MiniAppValidationIssue[] = []
  let fileCount = 0
  let extractedBytes = 0
  const detectedScopes = new Set<MiniAppPermissionScope>()
  const relativeFiles: string[] = []
  const seenLowerPaths = new Set<string>()
  const nonCommentJsSources: Array<{ path: string; code: string }> = []
  const nonCommentHtmlSources: Array<{ path: string; code: string }> = []
  const nonCommentCssSources: Array<{ path: string; code: string }> = []
  let hasHtmlCanvas = false
  let anyCssUsesArkmeToken = false
  const hardcodedThemeCssFiles: string[] = []

  if (options?.archiveBytes !== undefined && options.archiveBytes > ARKME_MINIAPP_LIMITS.maxArchiveBytes) {
    errors.push({
      severity: 'error',
      code: 'archive_too_large',
      message: `zip 包体积 (${options.archiveBytes} bytes) 超过上限 ${ARKME_MINIAPP_LIMITS.maxArchiveBytes} bytes (4 MiB)`,
    })
  }

  const walk = (dir: string, prefix: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = path.join(dir, entry.name)
      const stat = lstatSync(full)
      const isSymlink = stat.isSymbolicLink()
      const isDir = !isSymlink && stat.isDirectory()
      const issue = validateMiniAppArchiveEntry({
        rawPath: rel,
        isDirectory: isDir,
        isSymlink,
        uncompressedBytes: isDir ? 0 : stat.size,
        runningBytes: extractedBytes,
        runningFiles: fileCount,
      })
      if (issue) {
        errors.push(issue)
        continue
      }
      const folded = rel.normalize('NFC').toLowerCase()
      if (seenLowerPaths.has(folded)) {
        errors.push({
          severity: 'error',
          code: 'archive_duplicate_path',
          path: rel,
          message: `存在重名、仅大小写或 Unicode 规范化不同的文件路径（APFS 不兼容）: ${rel}`,
        })
        continue
      }
      seenLowerPaths.add(folded)
      if (isDir) {
        walk(full, rel)
      } else {
        fileCount += 1
        extractedBytes += stat.size
        relativeFiles.push(rel)
      }
    }
  }

  walk(distDir, '')

  let manifest: MiniAppManifestV0 | undefined
  if (!relativeFiles.includes('manifest.json')) {
    errors.push({ severity: 'error', code: 'missing_manifest', path: 'manifest.json', message: '缺少 manifest.json' })
  } else {
    try {
      const parsed = JSON.parse(readFileSync(path.join(distDir, 'manifest.json'), 'utf8'))
      const res = validateMiniAppManifest(parsed, options?.allowSystemScopes ? { allowSystemScopes: true } : undefined)
      errors.push(...res.errors)
      manifest = res.manifest
    } catch (err) {
      errors.push({ severity: 'error', code: 'manifest_parse_error', path: 'manifest.json', message: `manifest.json 解析失败: ${String(err)}` })
    }
  }

  if (!relativeFiles.includes('index.html')) {
    errors.push({ severity: 'error', code: 'missing_entry', path: 'index.html', message: '缺少入口文件 index.html' })
  }
  if (manifest && !relativeFiles.includes(manifest.icon)) {
    errors.push({ severity: 'error', code: 'missing_icon', path: manifest.icon, message: `manifest 指定的图标不存在: ${manifest.icon}` })
  }

  for (const rel of relativeFiles) {
    const ext = path.extname(rel).slice(1).toLowerCase()
    const full = path.join(distDir, rel)
    if (ext === 'html') {
      const html = readFileSync(full, 'utf8')
      const scriptTags = html.match(/<script\b[^>]*>/gi) ?? []
      for (const tag of scriptTags) {
        if (!/(?:^|\s)src\s*=/i.test(tag)) {
          errors.push({ severity: 'error', code: 'html_inline_script_forbidden', path: rel, message: 'index.html 禁止包含内联 <script>（严格 CSP 不允许 unsafe-inline）' })
        }
      }
      if (/\bon[a-z]+\s*=/i.test(html)) {
        errors.push({ severity: 'error', code: 'html_inline_handler_forbidden', path: rel, message: 'HTML 禁止包含内联事件属性 (on*=)' })
      }
      if (/\b(?:src|href)\s*=\s*["']\s*(?:https?:|\/\/)/i.test(html)) {
        errors.push({ severity: 'error', code: 'html_external_resource_forbidden', path: rel, message: 'HTML 禁止引用外部 http(s) 或协议相对资源' })
      }
      if (/rel\s*=\s*["']\s*(?:dns-prefetch|preconnect)/i.test(html)) {
        errors.push({ severity: 'error', code: 'html_dns_prefetch_forbidden', path: rel, message: 'HTML 禁止使用 dns-prefetch / preconnect' })
      }
      if (/<input\b[^>]*\btype\s*=\s*(?:["']\s*file\s*["']|file(?:\s|>|\/))/i.test(html)) {
        errors.push({ severity: 'error', code: 'miniapp_file_input_forbidden', path: rel, message: 'HTML 禁止 <input type="file">，请使用 window.mp.media.* 桥接接口' })
      }
      if (/<\s*iframe\b/i.test(html)) {
        errors.push({ severity: 'error', code: 'miniapp_iframe_forbidden', path: rel, message: 'HTML 禁止 <iframe>（CSP 拦截会导致白屏）' })
      }
      const htmlVisible = stripHTMLComments(html)
      nonCommentHtmlSources.push({ path: rel, code: htmlVisible })
      if (/<\s*canvas\b/i.test(htmlVisible)) {
        hasHtmlCanvas = true
      }
      const viewportTag = findViewportMetaTag(htmlVisible)
      if (!viewportTag) {
        warnings.push({ severity: 'warning', code: 'mobile_viewport_missing', path: rel, message: '建议在 <head> 中声明 <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"> 以保证手机端满屏与安全区适配' })
      } else if (!/viewport-fit\s*=\s*cover/i.test(viewportTag)) {
        warnings.push({ severity: 'warning', code: 'mobile_viewport_fit_cover', path: rel, message: '建议 viewport 增加 viewport-fit=cover 以正确适配 iPhone 刘海屏与底部安全区' })
      }
    } else if (ext === 'js' || ext === 'mjs') {
      const code = readFileSync(full, 'utf8')
      if (/\b(?:XMLHttpRequest|WebSocket|sendBeacon)\b/.test(code)) {
        errors.push({ severity: 'error', code: 'js_network_api_forbidden', path: rel, message: 'JS 质量检查：禁止使用 XMLHttpRequest / WebSocket / sendBeacon' })
      }
      if (/fetch\s*\(\s*["'`]\s*(?:https?:|\/\/)/i.test(code)) {
        errors.push({ severity: 'error', code: 'js_external_fetch_forbidden', path: rel, message: 'JS 质量检查：禁止 fetch 外部 URL（仅允许读取同包相对路径静态资源）' })
      }
      if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(code)) {
        errors.push({ severity: 'error', code: 'js_eval_forbidden', path: rel, message: 'JS 禁止使用 eval / new Function' })
      }
      if (/\bnew\s+(?:Shared)?Worker\s*\(|\bnavigator\s*\.\s*serviceWorker\b/.test(code)) {
        errors.push({ severity: 'error', code: 'miniapp_worker_forbidden', path: rel, message: 'JS 禁止使用 Worker / ServiceWorker（CSP 拦截）' })
      }
      if (/\.type\s*=\s*["']file["']|setAttribute\s*\(\s*["']type["']\s*,\s*["']file["']\s*\)|\.showPicker\s*\(/i.test(code)) {
        errors.push({ severity: 'error', code: 'miniapp_file_input_forbidden', path: rel, message: 'JS 禁止动态创建 file input 或调用 showPicker()，请使用 window.mp.media.*' })
      }
      if (/\(\?<[=!]/.test(code)) {
        errors.push({ severity: 'error', code: 'miniapp_js_ios15_unsupported', path: rel, message: 'JS 包含 iOS 15.5 不支持的正则后行断言 (?<= / (?<!（会导致白屏）' })
      }
      if (/\bwindow\s*\.\s*(?:alert|confirm|prompt)\s*\(/.test(code)) {
        warnings.push({ severity: 'warning', code: 'mobile_native_dialog_recommended', path: rel, message: '检测到浏览器阻塞式弹窗；建议使用 arkmeUI / mp.ui 原生面板并显式处理取消，保持跨宿主行为一致' })
      }
      for (const scope of extractMiniAppScopesFromCode(code)) {
        detectedScopes.add(scope)
      }
      const strippedCode = stripJSComments(code)
      nonCommentJsSources.push({ path: rel, code: strippedCode })
      if (/\b(?:localStorage|sessionStorage)\s*(?:\?\.|\.)\s*setItem\s*\(|\bdocument\s*\.\s*cookie\s*=/.test(strippedCode)) {
        warnings.push({
          severity: 'warning',
          code: 'storage_non_persistent_web_storage',
          path: rel,
          message: '检测到 localStorage / sessionStorage / document.cookie 写入；iOS 小程序容器使用非持久化沙箱，关闭后会清空数据，请改用 mp.storage 或 mp.collection',
        })
      }
      const activityCallRe = /\bmp(?:\?\.|\.)activity(?:\?\.|\.)(?:begin|emit|end)(?:\?\.)?\s*\(/g
      let actMatch: RegExpExecArray | null
      while ((actMatch = activityCallRe.exec(strippedCode)) !== null) {
        const args = extractCallArgSlice(strippedCode, actMatch.index + actMatch[0].length)
        for (const forbiddenKey of extractForbiddenMetricKeysFromActivityCallArgs(args)) {
          errors.push({
            severity: 'error',
            code: 'activity_secret_metric_key',
            path: rel,
            message: `mp.activity.* 指标禁止包含敏感键名: ${forbiddenKey}`,
          })
        }
      }
    } else if (ext === 'css') {
      const css = readFileSync(full, 'utf8')
      nonCommentCssSources.push({ path: rel, code: stripCSSComments(css) })
      if (/url\s*\(\s*["']?\s*(?:https?:|\/\/)/i.test(css) || /@import\s+(?:url\s*\()?\s*["']?\s*(?:https?:|\/\/)/i.test(css)) {
        errors.push({ severity: 'error', code: 'css_external_url_forbidden', path: rel, message: 'CSS 禁止引用外部 URL 或 @import 外链' })
      }
      if (/@scope\b|:has\s*\(|color-mix\s*\(/i.test(css)) {
        errors.push({ severity: 'error', code: 'miniapp_css_ios15_unsupported', path: rel, message: 'CSS 包含 iOS 15.5 不支持的语法（@scope / :has() / color-mix()）' })
      }
      const uxHints = scanCSSMobileUXWarnings(css, {
        allowZoom: manifest?.display?.allow_zoom === true,
        horizontalScroll: manifest?.display?.horizontal_scroll === true,
        checkThemeColors: manifest?.display?.theme !== 'light' && manifest?.display?.theme !== 'dark' && manifest?.display?.ui_kit !== 'arkme-v1',
      })
      if (uxHints.usesArkmeThemeToken) {
        anyCssUsesArkmeToken = true
      }
      if (uxHints.hardcodedThemeColors) {
        hardcodedThemeCssFiles.push(rel)
      }
      if (uxHints.smallInputFont) {
        warnings.push({ severity: 'warning', code: 'mobile_input_font_too_small', path: rel, message: '检测到 input/textarea/select 字号小于 16px，建议 ≥ 16px 以避免 iOS 输入聚焦视觉跳动' })
      }
      if (uxHints.fixedWideBody) {
        warnings.push({ severity: 'warning', code: 'mobile_fixed_wide_body', path: rel, message: '检测到 html/body 设置了大于 430px 的固定宽度，手机竖屏易出现裁剪或横向溢出（若确需宽画布请声明 display.horizontal_scroll=true）' })
      }
    } else if (ext === 'svg') {
      const svg = readFileSync(full, 'utf8')
      errors.push(...validateMiniAppSVG(svg, rel))
    }
  }

  if (!anyCssUsesArkmeToken && hardcodedThemeCssFiles.length > 0 && manifest?.display?.theme !== 'light' && manifest?.display?.theme !== 'dark' && manifest?.display?.ui_kit !== 'arkme-v1') {
    const listedFiles = hardcodedThemeCssFiles.slice(0, 3).join('、')
    const extraSuffix = hardcodedThemeCssFiles.length > 3 ? ` 等 ${hardcodedThemeCssFiles.length} 个文件` : ''
    warnings.push({
      severity: 'warning',
      code: 'mobile_hardcoded_theme_colors',
      path: hardcodedThemeCssFiles[0]!,
      message: `检测到 ${listedFiles}${extraSuffix} 对 html/body 硬编码纯白或纯黑颜色且未使用任何 --arkme-* 主题变量，深色模式下易发生反差错乱（建议使用 var(--arkme-page) / var(--arkme-primary-text)，或显式声明 display.theme）`,
    })
  }

  const combinedNonCommentJs = nonCommentJsSources.map((s) => s.code).join('\n')
  if (TEAM_DATA_LIST_MOUNTS_CALL_RE.test(combinedNonCommentJs)) {
    if (!manifest || typeof manifest.min_bridge_version !== 'string' || !semver.valid(manifest.min_bridge_version) || semver.lt(manifest.min_bridge_version, TEAM_DATA_MOUNT_MIN_BRIDGE_VERSION)) {
      errors.push({
        severity: 'error',
        code: 'manifest_team_data_mount_min_bridge_too_low',
        path: 'manifest.json#min_bridge_version',
        message: `调用 mp.teamCollection.listMounts 的小程序要求 min_bridge_version >= ${TEAM_DATA_MOUNT_MIN_BRIDGE_VERSION}`,
      })
    }
  }

  if (hasHtmlCanvas && /\b(?:getContext\s*\(|requestAnimationFrame\s*\()/.test(combinedNonCommentJs) && manifest?.display?.immersive !== true && manifest?.display?.disable_bounce !== true) {
    warnings.push({
      severity: 'warning',
      code: 'mobile_canvas_display_recommended',
      path: 'manifest.json#display',
      message: '检测到 Canvas 渲染或游戏循环但未声明 display.immersive / display.disable_bounce，建议显式开启以避免移动端橡皮筋回弹干扰手势操控',
    })
  }

  if (manifest?.display?.scroll_policy === 'explicit' && manifest?.display?.immersive !== true) {
    warnings.push({
      severity: 'warning',
      code: 'scroll_policy_redundant_without_immersive',
      path: 'manifest.json#display.scroll_policy',
      message: 'display.scroll_policy:"explicit" 仅在 display.immersive:true 自定义顶栏模式下起作用，非沉浸模式可省略',
    })
  }

  const pullRefreshIgnored = manifest?.display?.pull_to_refresh === true && !isMiniAppPullToRefreshEffective(manifest.display)
  if (pullRefreshIgnored) {
    warnings.push({ severity: 'warning', code: 'mobile_pull_refresh_ignored', path: 'manifest.json#display.pull_to_refresh', message: '未声明 scroll_policy:"explicit" 的沉浸页，或横屏/横滚/禁回弹页面不会接管下拉刷新手势；自定义顶栏如需保留原生下拉刷新与弹性滚动请同时声明 display.scroll_policy:"explicit"' })
  } else if (manifest?.display?.pull_to_refresh === true && nonCommentJsSources.length > 0 && !/\bstopPullRefresh\b/.test(combinedNonCommentJs)) {
    warnings.push({
      severity: 'warning',
      code: 'mobile_pull_refresh_missing_stop',
      path: 'manifest.json#display.pull_to_refresh',
      message: '已开启 display.pull_to_refresh，但代码中未检测到 mp.ui.stopPullRefresh() 调用，可能导致下拉刷新指示器长时间转圈直至 30 秒超时',
    })
  }

  if (/\bmp(?:\?\.|\.)ui(?:\?\.|\.)setBackButton\b|['"]mp\.ui\.setBackButton['"]/.test(combinedNonCommentJs) && !/['"`]nav\.back['"`]/.test(combinedNonCommentJs)) {
    warnings.push({
      severity: 'warning',
      code: 'mobile_back_button_missing_listener',
      message: '代码调用了 mp.ui.setBackButton，但未检测到对 nav.back 事件的监听，点击宿主返回键或右滑返回可能无响应',
    })
  }

  if (manifest?.display?.immersive !== true) {
    const isBundledArkmeUI = (relPath: string): boolean => /(?:^|\/)arkme-ui\.(?:js|css)$/i.test(relPath)
    const authorJs = nonCommentJsSources.filter((s) => !isBundledArkmeUI(s.path))
    const authorCss = nonCommentCssSources.filter((s) => !isBundledArkmeUI(s.path))
    const authorSources = [...nonCommentHtmlSources, ...authorJs]
    const authorMarkup = authorSources.map((s) => s.code).join('\n')
    const authorCssText = authorCss.map((s) => s.code).join('\n')
    const voidHtmlTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

    const extractMobileHiddenBreadcrumbClasses = (css: string): Set<string> => {
      const hidden = new Set<string>()
      if (!/breadcrumb/i.test(css)) return hidden
      // Keep only top-level CSS plus @media blocks that cover standard mobile viewports (max-width >= 430px, never print/min-width/narrow-only).
      const mobileApplicableCss = css.replace(
        /@media\s*([^{]+)\{((?:[^{}]|\{[^{}]*\})*)\}/gi,
        (_match, cond: string, body: string) => {
          if (/\bprint\b|\bmin-width\b/i.test(cond)) return ' '
          const maxW = /\bmax-width\s*:\s*(\d+(?:\.\d+)?)px/i.exec(cond)
          if (maxW && Number(maxW[1]) >= 430) return ` ${body} `
          return ' '
        },
      )
      // Match only rules where the breadcrumb class itself is the target of a selector (no descendant/child combinator after it) with display:none.
      const ruleBlockRe = /([^{}@]+)\{([^{}]*)\}/g
      let rb: RegExpExecArray | null
      while ((rb = ruleBlockRe.exec(mobileApplicableCss)) !== null) {
        const selectorList = rb[1] ?? ''
        const decls = rb[2] ?? ''
        if (!/\bdisplay\s*:\s*none\b/i.test(decls)) continue
        for (const rawSel of selectorList.split(',')) {
          const sel = rawSel.trim()
          const targetMatch = /\.([a-z0-9_-]*breadcrumb[a-z0-9_-]*)(?:\[[a-z0-9_-]+(?:=[^\]]*)?\]|:(?:not|is|where)\([^)]*\))*$/i.exec(sel)
          if (targetMatch?.[1]) hidden.add(targetMatch[1].toLowerCase())
        }
      }
      return hidden
    }
    const mobileHiddenBreadcrumbClasses = extractMobileHiddenBreadcrumbClasses(authorCssText)

    const stripBalancedElementsByOpenTag = (src: string, openTagRe: RegExp): string => {
      let out = src
      let guard = 0
      while (guard < 64) {
        guard += 1
        openTagRe.lastIndex = 0
        const m = openTagRe.exec(out)
        if (!m) break
        const tagName = m[1]!.toLowerCase()
        const startIdx = m.index
        const openEnd = startIdx + m[0].length
        let removeEnd = openEnd
        if (!/\/\s*>$/.test(m[0]) && !voidHtmlTags.has(tagName)) {
          const tokenRe = new RegExp(`<(\\/)?${tagName}\\b[^>]*>`, 'gi')
          tokenRe.lastIndex = openEnd
          let depth = 1
          let tm: RegExpExecArray | null
          while ((tm = tokenRe.exec(out)) !== null) {
            const isClose = tm[1] === '/'
            const isSelfClose = !isClose && /\/\s*>$/.test(tm[0])
            if (isClose) depth -= 1
            else if (!isSelfClose) depth += 1
            if (depth === 0) {
              removeEnd = tm.index + tm[0].length
              break
            }
          }
        }
        out = `${out.slice(0, startIdx)} ${out.slice(removeEnd)}`
      }
      return out
    }

    const stripOptedOutInlineBackRegions = (src: string, isJs: boolean): string => {
      let out = src
      // 1) Strip balanced HTML/JSX elements carrying data-arkme-allow-inline-back
      if (/data-arkme-allow-inline-back/i.test(out)) {
        out = stripBalancedElementsByOpenTag(
          out,
          /<([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*\bdata-arkme-allow-inline-back\b[^>]*>/gi,
        )
      }
      // 2) Strip local modal/dialog/sheet containers (including native <dialog>) matching runtime hasExemptBackAncestor exemptions
      if (/<dialog\b/i.test(out)) {
        out = stripBalancedElementsByOpenTag(out, /<(dialog)\b[^>]*>/gi)
      }
      if (/(?:role\s*=\s*["'](?:dialog|alertdialog)|aria-modal\s*=\s*["']true|(?:modal|dialog|sheet|drawer|overlay|backdrop|popup))/i.test(out)) {
        out = stripBalancedElementsByOpenTag(
          out,
          /<([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*(?:\brole\s*=\s*["'](?:dialog|alertdialog)["']|\baria-modal\s*=\s*["']true["']|\b(?:class|className|id)\s*=\s*["'](?:[^"']*[-_\s])?(?:modal|dialog|sheet|drawer|overlay|backdrop|popup)(?:[-_\s][^"']*)?["'])[^>]*>/gi,
        )
      }
      // 3) Strip provably desktop-only breadcrumb containers hidden on compact mobile via CSS
      if (mobileHiddenBreadcrumbClasses.size > 0 && /breadcrumb/i.test(out)) {
        const escapedClasses = [...mobileHiddenBreadcrumbClasses]
          .map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('|')
        out = stripBalancedElementsByOpenTag(
          out,
          new RegExp(`<([a-zA-Z][a-zA-Z0-9-]*)\\b[^>]*\\b(?:class|className)\\s*=\\s*["'](?:[^"']*\\s)?(?:${escapedClasses})(?:\\s[^"']*)?["'][^>]*>`, 'gi'),
        )
      }

      // 4) For imperative JS builders (e.g. nav.setAttribute('data-arkme-allow-inline-back', ...)),
      //    scope exemption strictly to the innermost enclosing { ... } block (<= 4000 chars).
      if (isJs && /data-arkme-allow-inline-back|arkmeAllowInlineBack/i.test(out)) {
        const jsOptRe = /(?:setAttribute\s*\(\s*['"`]data-arkme-allow-inline-back['"`]|dataset\s*\.\s*arkmeAllowInlineBack)/gi
        let jsGuard = 0
        while (jsGuard < 32) {
          jsGuard += 1
          jsOptRe.lastIndex = 0
          const jm = jsOptRe.exec(out)
          if (!jm) break
          let openBrace = -1
          let depth = 0
          for (let i = jm.index - 1; i >= 0; i -= 1) {
            const ch = out[i]
            if (ch === '}') depth += 1
            else if (ch === '{') {
              if (depth === 0) { openBrace = i; break }
              depth -= 1
            }
          }
          let closeBrace = -1
          if (openBrace >= 0) {
            depth = 0
            for (let i = jm.index + jm[0].length; i < out.length; i += 1) {
              const ch = out[i]
              if (ch === '{') depth += 1
              else if (ch === '}') {
                if (depth === 0) { closeBrace = i + 1; break }
                depth -= 1
              }
            }
          }
          if (openBrace >= 0 && closeBrace > openBrace && closeBrace - openBrace <= 4000) {
            out = `${out.slice(0, openBrace)}{ }${out.slice(closeBrace)}`
          } else {
            out = `${out.slice(0, jm.index)} ${out.slice(jm.index + jm[0].length)}`
          }
        }
      }
      // 5) Exclude return-to-top labels per-occurrence so they never false-positive while keeping real back buttons detectable
      out = out.replace(/(?:[‹←◀]\s*)?(?:返回顶部|回到顶部|back\s+to\s+top\b)/gi, ' ')
      return out
    }

    const callsHostBack = /\b(?:mp(?:\?\.|\.)ui(?:\?\.|\.)setBackButton|arkmeUI(?:\?\.|\.)setBackButton|uiSetBackButton)\b|['"]mp\.ui\.setBackButton['"]/.test(authorMarkup)
    const backBarNameRe = /\b(?:[a-z0-9_-]*[-_])?(?:subnav|back[-_]?bar|sub[-_]?header|detail[-_]?header|page[-_]?header|top[-_]?back|nav[-_]?bar)\b/i
    const backLabelRe = /(?:[‹←◀]\s*(?:返回(?:[\u4e00-\u9fa5A-Za-z0-9]{0,6})?(?=[\s"'`<]|$)|Back(?:\s+to\s+\w{1,12})?(?=[\s"'`<]|$)|上一页|上一步|列表|首页|主页|总览|全部[\u4e00-\u9fa5]{0,4})|['"`>]\s*(?:返回列表|返回上一页|返回首页|返回主页|返回总览|‹\s*返回|←\s*返回)\s*['"`<])/i
    const stickyTopBackBarCssRe = /\.[a-z0-9_-]*(?:subnav|back[-_]?bar|sub[-_]?header|detail[-_]?header|page[-_]?header|top[-_]?back|nav[-_]?bar)[a-z0-9_-]*[^{]*\{[^}]*position\s*:\s*(?:fixed|sticky)[^}]*top\s*:\s*0(?:\b|px)/i
    const stickyTopInlineStyleRe = /position\s*:\s*(?:fixed|sticky)[^"'`<>]{0,120}top\s*:\s*0(?:\b|px)/i
    const hasStickyCssRule = stickyTopBackBarCssRe.test(authorCssText)

    let hitFile: string | undefined
    for (const src of authorSources) {
      const isJs = /\.(?:m?js|cjs|tsx?|jsx)$/i.test(src.path)
      const cleaned = stripOptedOutInlineBackRegions(src.code, isJs)
      if (!backLabelRe.test(cleaned)) continue
      const hasSubnavMarkup = backBarNameRe.test(cleaned) || stickyTopInlineStyleRe.test(cleaned) || /<(?:header|nav)\b/i.test(cleaned)
      if ((callsHostBack && hasSubnavMarkup) || hasStickyCssRule) {
        hitFile = src.path
        break
      }
    }
    if (hitFile) {
      warnings.push({
        severity: 'warning',
        code: 'mobile_duplicate_back_bar',
        path: hitFile,
        message: '检测到二级页内容区疑似自绘重复返回栏（与宿主左上角返回键冲突并浪费首行高度）；请移除页内返回行并统一由 mp.ui.setBackButton({ visible: true }) + mp.ui.setTitle + nav.back 托管（若为用户明确要求，请在该元素添加 data-arkme-allow-inline-back 豁免）',
      })
    }
  }

  // Bidirectional mp.* permission alignment
  if (manifest) {
    const declared = new Set<MiniAppPermissionScope>(manifest.permissions.map((p) => p.scope))
    for (const used of detectedScopes) {
      if (!declared.has(used)) {
        errors.push({
          severity: 'error',
          code: 'undeclared_permission',
          path: 'manifest.json',
          message: `代码调用了 ${used} 相关桥方法，但 manifest.json 未声明该权限`,
        })
      }
    }
    for (const decl of declared) {
      if (!detectedScopes.has(decl)) {
        warnings.push({
          severity: 'warning',
          code: 'unused_permission',
          path: 'manifest.json',
          message: `manifest.json 声明了未使用的权限 ${decl}，建议按最小权限原则移除`,
        })
      }
    }

    if (manifest.activity_spec?.mode === 'semantic') {
      const combinedJs = nonCommentJsSources.map((s) => s.code).join('\n')
      const hasNonCommentActivityCall = /\bmp(?:\?\.|\.)activity(?:\?\.|\.)(?:begin|emit|end)\b|['"]mp\.activity\.(?:begin|emit|end)['"]/.test(combinedJs)
      if (!hasNonCommentActivityCall) {
        errors.push({
          severity: 'error',
          code: 'manifest_activity_spec_unwired',
          path: 'manifest.json#activity_spec',
          message: 'manifest.json 声明了 activity_spec.mode="semantic"，但未在非注释 JS 代码中检测到 mp.activity.{begin,emit,end} 调用',
        })
      } else {
        const declaredKinds = [
          ...(manifest.activity_spec.activities ?? []).map((a) => a.kind),
          ...(manifest.activity_spec.actions ?? []).map((a) => a.kind),
        ]
        if (declaredKinds.length > 0) {
          const literals = extractJSStringLiterals(combinedJs)
          const referencedAnyDeclaredKind = declaredKinds.some((k) => literals.has(k))
          if (!referencedAnyDeclaredKind) {
            errors.push({
              severity: 'error',
              code: 'manifest_activity_spec_kind_unreferenced',
              path: 'manifest.json#activity_spec',
              message: `非注释 JS 代码中的 mp.activity.* 调用未引用任何在 activity_spec 中声明的语义类型（${declaredKinds.join(', ')}）`,
            })
          }
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      fileCount,
      extractedBytes,
      ...(options?.archiveBytes !== undefined ? { archiveBytes: options.archiveBytes } : {}),
      detectedScopes: [...detectedScopes].sort(),
    },
  }
}
