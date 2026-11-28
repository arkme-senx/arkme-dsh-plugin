import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import semver from 'semver'
import {
  ARKME_MINIAPP_ALLOWED_EXTENSIONS,
  ARKME_MINIAPP_FORMAT,
  ARKME_MINIAPP_FORMAT_VERSION,
  ARKME_MINIAPP_LIMITS,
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
  'media:pick',
  'media:camera',
  'media:microphone',
  'ai:complete',
  'topic:read',
  'record:read',
  'record:write',
  'quick_note:read',
  'quick_note:write',
  'person:read',
  'room:session',
  'room:state',
  'notification:send',
])

const VALID_RANGES = new Set(['created_by_app', 'topics', 'all', 'room'])
const ROOM_SCOPES = new Set<string>(['room:session', 'room:state'])
const ROOM_ALLOWED_COEXISTENCE_SCOPES = new Set<string>(['room:session', 'room:state', 'storage:private', 'ai:complete'])
const ROOM_TEMPLATE_KEY_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/
const ROOM_PLACEHOLDER_RE = /\{([^{}]+)\}/g
const ROOM_STAT_KEY_RE = /^[a-z0-9_]{1,24}$/
const RFC1123_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export function isValidMiniAppExtensionID(extensionId: string): boolean {
  return extensionId.length >= 2 && extensionId.length <= 63 && RFC1123_LABEL_RE.test(extensionId)
}

export function validateMiniAppManifest(raw: unknown): { manifest?: MiniAppManifestV0; errors: MiniAppValidationIssue[] } {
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
  if (obj.format_version !== ARKME_MINIAPP_FORMAT_VERSION) {
    errors.push({ severity: 'error', code: 'manifest_format_version', path: 'manifest.json', message: `format_version 必须为 ${ARKME_MINIAPP_FORMAT_VERSION}` })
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

  const declaredScopeSet = new Set<string>()
  if (!Array.isArray(obj.permissions) || obj.permissions.length > 16) {
    errors.push({ severity: 'error', code: 'manifest_permissions', path: 'manifest.json', message: 'permissions 必须为长度 ≤ 16 的数组' })
  } else {
    const seen = declaredScopeSet
    for (let i = 0; i < obj.permissions.length; i++) {
      const p = obj.permissions[i] as Record<string, unknown> | undefined
      if (!p || typeof p !== 'object') {
        errors.push({ severity: 'error', code: 'manifest_permission_item', path: `manifest.json#permissions[${i}]`, message: '权限项必须为对象' })
        continue
      }
      if (typeof p.scope !== 'string' || !VALID_SCOPES.has(p.scope as MiniAppPermissionScope)) {
        errors.push({ severity: 'error', code: 'manifest_permission_scope', path: `manifest.json#permissions[${i}]`, message: `未知权限 scope: ${String(p.scope)}` })
      } else if (seen.has(p.scope)) {
        errors.push({ severity: 'error', code: 'manifest_permission_duplicate', path: `manifest.json#permissions[${i}]`, message: `重复声明权限: ${p.scope}` })
      } else {
        seen.add(p.scope)
      }
      if (typeof p.required !== 'boolean') {
        errors.push({ severity: 'error', code: 'manifest_permission_required', path: `manifest.json#permissions[${i}]`, message: 'required 必须为布尔值' })
      } else if (p.scope === 'notification:send' && p.required !== false) {
        errors.push({ severity: 'error', code: 'manifest_permission_required', path: `manifest.json#permissions[${i}]`, message: 'notification:send 权限必须声明为可选 (required: false)，禁止作为安装前置条件' })
      }
      if (p.default_range !== undefined && (typeof p.default_range !== 'string' || !VALID_RANGES.has(p.default_range))) {
        errors.push({ severity: 'error', code: 'manifest_permission_range', path: `manifest.json#permissions[${i}]`, message: `非法 default_range: ${String(p.default_range)}` })
      } else if (p.scope === 'person:read' && p.default_range !== 'all') {
        errors.push({ severity: 'error', code: 'manifest_permission_range', path: `manifest.json#permissions[${i}]`, message: 'person:read 权限仅支持显式声明 default_range="all"' })
      } else if (typeof p.scope === 'string' && ROOM_SCOPES.has(p.scope) && p.default_range !== undefined && p.default_range !== 'room') {
        errors.push({ severity: 'error', code: 'manifest_permission_range', path: `manifest.json#permissions[${i}]`, message: `${p.scope} 权限仅支持 default_range="room"` })
      } else if (p.scope === 'notification:send' && p.default_range !== undefined && p.default_range !== 'all') {
        errors.push({ severity: 'error', code: 'manifest_permission_range', path: `manifest.json#permissions[${i}]`, message: 'notification:send 权限仅支持 default_range="all"（或不填默认 all）' })
      }
      if (typeof p.reason !== 'string' || p.reason.trim().length < 4 || p.reason.length > 80) {
        errors.push({ severity: 'error', code: 'manifest_permission_reason', path: `manifest.json#permissions[${i}]`, message: 'reason 必须为 4..80 字符用途说明' })
      }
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
          message: `一期安全策略：多人房间小程序（room:*）禁止与个人业务数据或媒体权限共存（冲突权限: ${forbidden.join(', ')}）`,
        })
      }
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

  if (obj.storage !== undefined) {
    const st = obj.storage as Record<string, unknown>
    if (!st || typeof st !== 'object' || typeof st.schema_version !== 'number' || !Number.isInteger(st.schema_version) || st.schema_version < 1) {
      errors.push({ severity: 'error', code: 'manifest_storage_schema', path: 'manifest.json', message: 'storage.schema_version 必须为正整数' })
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
export function extractMiniAppScopesFromCode(source: string): MiniAppPermissionScope[] {
  const scopes = new Set<MiniAppPermissionScope>()
  const dot = String.raw`(?:\?\.)|\.`
  const rules: Array<[RegExp, MiniAppPermissionScope]> = [
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})arrangement(?:${dot})(?:query|batchGet)\b|['"]mp\.data\.arrangement\.(?:query|batchGet)['"]`, 'g'), 'arrangement:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})arrangement(?:${dot})(?:create|update|transition)\b|['"]mp\.data\.arrangement\.(?:create|update|transition)['"]`, 'g'), 'arrangement:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})arrangement(?:${dot})delete\b|['"]mp\.data\.arrangement\.delete['"]`, 'g'), 'arrangement:delete'],
    [new RegExp(String.raw`\bmp(?:${dot})storage(?:${dot})(?:get|set|remove|listKeys|getMeta|commitMigration)\b|['"]mp\.storage\.(?:get|set|remove|listKeys|getMeta|commitMigration)['"]`, 'g'), 'storage:private'],
    [new RegExp(String.raw`\bmp(?:${dot})collection(?:${dot})(?:upsert|delete|query|sync|resync|beginMigration|commitMigration|abortMigration)\b|['"]mp\.collection\.(?:upsert|delete|query|sync|resync|beginMigration|commitMigration|abortMigration)['"]`, 'g'), 'storage:private'],
    [new RegExp(String.raw`\bmp(?:${dot})media(?:${dot})(?:pickImage|pickVideo)\b|['"]mp\.media\.(?:pickImage|pickVideo)['"]`, 'g'), 'media:pick'],
    [new RegExp(String.raw`\bmp(?:${dot})media(?:${dot})(?:takePhoto|scanCode)\b|['"]mp\.media\.(?:takePhoto|scanCode)['"]`, 'g'), 'media:camera'],
    [new RegExp(String.raw`\bmp(?:${dot})media(?:${dot})recordAudio\b|['"]mp\.media\.recordAudio['"]`, 'g'), 'media:microphone'],
    [new RegExp(String.raw`\bmp(?:${dot})ai(?:${dot})complete\b|['"]mp\.ai\.complete['"]`, 'g'), 'ai:complete'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})topic(?:${dot})(?:list|resolve)\b|['"]mp\.data\.topic\.(?:list|resolve)['"]`, 'g'), 'topic:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})record(?:${dot})(?:query|search|batchGet)\b|['"]mp\.data\.record\.(?:query|search|batchGet)['"]`, 'g'), 'record:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})record(?:${dot})create\b|['"]mp\.data\.record\.create['"]`, 'g'), 'record:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})quickNote(?:${dot})(?:query|batchGet|search)\b|['"]mp\.data\.quickNote\.(?:query|batchGet|search)['"]`, 'g'), 'quick_note:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})quickNote(?:${dot})(?:create|update|move)\b|['"]mp\.data\.quickNote\.(?:create|update|move)['"]`, 'g'), 'quick_note:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})person(?:${dot})resolve\b|['"]mp\.data\.person\.resolve['"]`, 'g'), 'person:read'],
    [new RegExp(String.raw`\bmp(?:${dot})room(?:${dot})(?:getContext|inviteToChat|createOpenRoom|getSnapshot|claimSeat|leaveSeat|setReady|updateStatus|emitMilestone|host(?:${dot})(?:kick|lock))\b|['"]mp\.room\.(?:getContext|inviteToChat|createOpenRoom|getSnapshot|claimSeat|leaveSeat|setReady|updateStatus|emitMilestone|host\.(?:kick|lock))['"]`, 'g'), 'room:session'],
    [new RegExp(String.raw`\bmp(?:${dot})room(?:${dot})state(?:${dot})(?:upsert|delete|query|sync)\b|['"]mp\.room\.state\.(?:upsert|delete|query|sync)['"]`, 'g'), 'room:state'],
    [new RegExp(String.raw`\bmp(?:${dot})notification(?:${dot})(?:send|requestPermission|history|schedule)\b|['"]mp\.notification\.(?:send|requestPermission|history|schedule(?:\.(?:upsert|list|delete))?)['"]`, 'g'), 'notification:send'],
  ]
  for (const [re, scope] of rules) {
    if (re.test(source)) scopes.add(scope)
  }
  return [...scopes].sort()
}

export function verifyMiniAppDirectory(distDir: string, options?: { archiveBytes?: number }): MiniAppVerificationReport {
  const errors: MiniAppValidationIssue[] = []
  const warnings: MiniAppValidationIssue[] = []
  let fileCount = 0
  let extractedBytes = 0
  const detectedScopes = new Set<MiniAppPermissionScope>()
  const relativeFiles: string[] = []
  const seenLowerPaths = new Set<string>()

  if (options?.archiveBytes !== undefined && options.archiveBytes > ARKME_MINIAPP_LIMITS.maxArchiveBytes) {
    errors.push({
      severity: 'error',
      code: 'archive_too_large',
      message: `zip 包体积 (${options.archiveBytes} bytes) 超过上限 ${ARKME_MINIAPP_LIMITS.maxArchiveBytes} bytes (2 MB)`,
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
      const res = validateMiniAppManifest(parsed)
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
      for (const scope of extractMiniAppScopesFromCode(code)) {
        detectedScopes.add(scope)
      }
    } else if (ext === 'css') {
      const css = readFileSync(full, 'utf8')
      if (/url\s*\(\s*["']?\s*(?:https?:|\/\/)/i.test(css) || /@import\s+(?:url\s*\()?\s*["']?\s*(?:https?:|\/\/)/i.test(css)) {
        errors.push({ severity: 'error', code: 'css_external_url_forbidden', path: rel, message: 'CSS 禁止引用外部 URL 或 @import 外链' })
      }
      if (/@scope\b|:has\s*\(|color-mix\s*\(/i.test(css)) {
        errors.push({ severity: 'error', code: 'miniapp_css_ios15_unsupported', path: rel, message: 'CSS 包含 iOS 15.5 不支持的语法（@scope / :has() / color-mix()）' })
      }
    } else if (ext === 'svg') {
      const svg = readFileSync(full, 'utf8')
      errors.push(...validateMiniAppSVG(svg, rel))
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
