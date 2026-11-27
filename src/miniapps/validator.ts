// PARITY_SPEC: docs/feature-parity/miniapp-ai-pipelines-v2.md (跨端对齐必读：Stage 4 SDK、静态校验与桌面预览授权契约)
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import semver from 'semver'
import {
  ARKME_MINIAPP_AI_SLOTS,
  ARKME_MINIAPP_ALLOWED_EXTENSIONS,
  ARKME_MINIAPP_FORMAT,
  ARKME_MINIAPP_LIMITS,
  ARKME_MINIAPP_PIPELINE_STEP_KINDS,
  ARKME_MINIAPP_SUPPORTED_FORMAT_VERSIONS,
  type MiniAppAISlot,
  type MiniAppManifestV0,
  type MiniAppPermissionScope,
  type MiniAppPipelineStepKind,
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
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
  'pipeline:run',
  'topic:read',
  'record:read',
  'record:write',
  'quick_note:read',
  'quick_note:write',
  'person:read',
  'recording:read',
  'call:read',
  'chat:read',
])

const VALID_STANDARD_RANGES = new Set(['created_by_app', 'topics', 'all'])
const VALID_CHAT_RANGES = new Set(['selected_chats', 'direct_only', 'group_only', 'all'])
const ALL_ONLY_SCOPES = new Set<MiniAppPermissionScope>([
  'person:read',
  'recording:read',
  'call:read',
  'ai:embed',
  'ai:multimodal',
  'ai:media_gen',
  'pipeline:run',
])
const VALID_AI_SLOTS = new Set<string>(ARKME_MINIAPP_AI_SLOTS)
const VALID_PIPELINE_TRIGGER_TYPES = new Set(['manual_backfill', 'on_data_change', 'schedule'])
const VALID_PIPELINE_STEP_KINDS = new Set<string>(ARKME_MINIAPP_PIPELINE_STEP_KINDS)
const VALID_FORMAT_VERSIONS = new Set<number>(ARKME_MINIAPP_SUPPORTED_FORMAT_VERSIONS)
const RFC1123_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const PIPELINE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/
const PIPELINE_STEP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/
const COLLECTION_NAME_RE = /^[a-zA-Z0-9_-]{1,48}$/

const PIPELINE_SOURCE_TO_READ_SCOPE: Record<string, MiniAppPermissionScope> = {
  record: 'record:read',
  'record:read': 'record:read',
  recording: 'recording:read',
  'recording:read': 'recording:read',
  call: 'call:read',
  'call:read': 'call:read',
  chat: 'chat:read',
  'chat:read': 'chat:read',
  arrangement: 'arrangement:read',
  'arrangement:read': 'arrangement:read',
  quick_note: 'quick_note:read',
  'quick_note:read': 'quick_note:read',
  topic: 'topic:read',
  'topic:read': 'topic:read',
  person: 'person:read',
  'person:read': 'person:read',
}

const SEMANTIC_SOURCE_TO_READ_SCOPE: Record<string, MiniAppPermissionScope> = {
  record: 'record:read',
  'record:read': 'record:read',
  recording: 'recording:read',
  'recording:read': 'recording:read',
  chat: 'chat:read',
  'chat:read': 'chat:read',
}

const SEMANTIC_READ_SCOPES: readonly MiniAppPermissionScope[] = ['record:read', 'recording:read', 'chat:read']

const CRON_WEEKDAY_TOKEN_RE = /^(?:[0-7]|SUN|MON|TUE|WED|THU|FRI|SAT)(?:-(?:[0-7]|SUN|MON|TUE|WED|THU|FRI|SAT))?$/i

export function isValidMiniAppExtensionID(extensionId: string): boolean {
  return extensionId.length >= 2 && extensionId.length <= 63 && RFC1123_LABEL_RE.test(extensionId)
}

/**
 * Validates that a schedule trigger cron expression runs at most once per day (daily/weekly).
 * Rejects every-minute, every-N-minutes, every-hour, every-N-hours, or multi-hour expressions.
 */
export function isValidDailyOrWeeklyCron(rawCron: string): boolean {
  const cron = rawCron.trim()
  if (!cron) return false
  if (cron.startsWith('@')) {
    const lower = cron.toLowerCase()
    return lower === '@daily' || lower === '@weekly' || lower === '@midnight'
  }
  const fields = cron.split(/\s+/)
  if (fields.length !== 5) return false
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string]

  // Minute and hour must each be a single fixed integer (no *, /, comma, or range).
  if (!/^\d{1,2}$/.test(minute) || !/^\d{1,2}$/.test(hour)) return false
  const minVal = Number(minute)
  const hourVal = Number(hour)
  if (!Number.isInteger(minVal) || minVal < 0 || minVal > 59) return false
  if (!Number.isInteger(hourVal) || hourVal < 0 || hourVal > 23) return false

  // Month must be '*' or a valid fixed month 1..12.
  if (month !== '*') {
    if (!/^\d{1,2}$/.test(month)) return false
    const monthVal = Number(month)
    if (!Number.isInteger(monthVal) || monthVal < 1 || monthVal > 12) return false
  }

  // Daily: dom='*' & dow='*'
  if (dom === '*' && dow === '*') return true

  // Weekly (or selected weekdays once per day): dom='*', dow='1' | '1,3,5' | '1-5' | 'SUN'
  if (dom === '*' && dow !== '*') {
    if (dow.includes('*') || dow.includes('/')) return false
    const parts = dow.split(',')
    return parts.length > 0 && parts.every((part) => CRON_WEEKDAY_TOKEN_RE.test(part))
  }

  // Fixed day-of-month (monthly/yearly, slower than daily): dom='1..31', dow='*'
  if (dow === '*' && /^\d{1,2}$/.test(dom)) {
    const domVal = Number(dom)
    return Number.isInteger(domVal) && domVal >= 1 && domVal <= 31
  }

  return false
}

function validateMiniAppAIBlock(rawAI: unknown, errors: MiniAppValidationIssue[]): void {
  if (!rawAI || typeof rawAI !== 'object' || Array.isArray(rawAI)) {
    errors.push({ severity: 'error', code: 'manifest_ai_invalid', path: 'manifest.json#ai', message: 'ai 声明块必须为 JSON 对象' })
    return
  }
  const ai = rawAI as Record<string, unknown>
  const seenRequired = new Set<string>()
  const seenOptional = new Set<string>()

  const checkSlotList = (key: 'required_slots' | 'optional_slots', targetSet: Set<string>) => {
    const val = ai[key]
    if (val === undefined) return
    if (!Array.isArray(val)) {
      errors.push({ severity: 'error', code: 'manifest_ai_slot_invalid', path: `manifest.json#ai.${key}`, message: `ai.${key} 必须为字符串数组` })
      return
    }
    for (let i = 0; i < val.length; i++) {
      const slot = val[i]
      if (typeof slot !== 'string' || !VALID_AI_SLOTS.has(slot)) {
        errors.push({
          severity: 'error',
          code: 'manifest_ai_slot_invalid',
          path: `manifest.json#ai.${key}[${i}]`,
          message: `未知 AI 能力槽位: ${String(slot)}`,
        })
        continue
      }
      if (targetSet.has(slot)) {
        errors.push({
          severity: 'error',
          code: 'manifest_ai_slot_duplicate',
          path: `manifest.json#ai.${key}[${i}]`,
          message: `ai.${key} 重复声明槽位: ${slot}`,
        })
        continue
      }
      targetSet.add(slot)
    }
  }

  checkSlotList('required_slots', seenRequired)
  checkSlotList('optional_slots', seenOptional)

  for (const slot of seenOptional) {
    if (seenRequired.has(slot)) {
      errors.push({
        severity: 'error',
        code: 'manifest_ai_slot_overlap',
        path: 'manifest.json#ai',
        message: `AI 槽位 ${slot} 不能同时出现在 required_slots 与 optional_slots`,
      })
    }
  }
}

function validateMiniAppPipelinesBlock(
  rawPipelines: unknown,
  declaredScopes: Set<MiniAppPermissionScope>,
  errors: MiniAppValidationIssue[],
): void {
  if (!Array.isArray(rawPipelines)) {
    errors.push({ severity: 'error', code: 'manifest_pipelines_invalid', path: 'manifest.json#pipelines', message: 'pipelines 必须为数组' })
    return
  }
  if (rawPipelines.length === 0) return

  if (rawPipelines.length > ARKME_MINIAPP_LIMITS.maxPipelines) {
    errors.push({
      severity: 'error',
      code: 'manifest_pipelines_limit',
      path: 'manifest.json#pipelines',
      message: `pipelines 数量超过上限 (${ARKME_MINIAPP_LIMITS.maxPipelines})`,
    })
  }

  if (!declaredScopes.has('pipeline:run')) {
    errors.push({
      severity: 'error',
      code: 'manifest_pipeline_missing_permission',
      path: 'manifest.json#permissions',
      message: '声明 pipelines[] 时必须在 permissions 中同时声明 pipeline:run',
    })
  }
  if (!declaredScopes.has('storage:private')) {
    errors.push({
      severity: 'error',
      code: 'manifest_pipeline_missing_permission',
      path: 'manifest.json#permissions',
      message: '声明 pipelines[] 时必须在 permissions 中同时声明 storage:private',
    })
  }

  const seenPipelineIds = new Set<string>()
  for (let pIdx = 0; pIdx < rawPipelines.length; pIdx++) {
    const pPath = `manifest.json#pipelines[${pIdx}]`
    const rawPipeline = rawPipelines[pIdx]
    if (!rawPipeline || typeof rawPipeline !== 'object' || Array.isArray(rawPipeline)) {
      errors.push({ severity: 'error', code: 'manifest_pipeline_invalid', path: pPath, message: '管线项必须为对象' })
      continue
    }
    const p = rawPipeline as Record<string, unknown>

    if (typeof p.id !== 'string' || !PIPELINE_ID_RE.test(p.id)) {
      errors.push({
        severity: 'error',
        code: 'manifest_pipeline_id',
        path: `${pPath}.id`,
        message: `管线 id 非法（需匹配 ^[a-z0-9][a-z0-9_-]{1,47}$）: ${String(p.id)}`,
      })
    } else if (seenPipelineIds.has(p.id)) {
      errors.push({
        severity: 'error',
        code: 'manifest_pipeline_duplicate_id',
        path: `${pPath}.id`,
        message: `重复的管线 id: ${p.id}`,
      })
    } else {
      seenPipelineIds.add(p.id)
    }

    const nameTrimmed = typeof p.name === 'string' ? p.name.trim() : ''
    const nameLen = Array.from(nameTrimmed).length
    if (typeof p.name !== 'string' || nameLen < 2 || nameLen > 40) {
      errors.push({
        severity: 'error',
        code: 'manifest_pipeline_name',
        path: `${pPath}.name`,
        message: '管线 name 必须为 2..40 个字符',
      })
    }

    if (p.description !== undefined) {
      if (typeof p.description !== 'string' || Array.from(p.description.trim()).length > 120) {
        errors.push({
          severity: 'error',
          code: 'manifest_pipeline_description',
          path: `${pPath}.description`,
          message: '管线 description 不能超过 120 个字符',
        })
      }
    }

    // Validate triggers (1..3)
    if (!Array.isArray(p.triggers) || p.triggers.length < 1 || p.triggers.length > ARKME_MINIAPP_LIMITS.maxPipelineTriggers) {
      errors.push({
        severity: 'error',
        code: 'manifest_pipeline_triggers',
        path: `${pPath}.triggers`,
        message: `管线 triggers 必须包含 1..${ARKME_MINIAPP_LIMITS.maxPipelineTriggers} 项`,
      })
    } else {
      for (let tIdx = 0; tIdx < p.triggers.length; tIdx++) {
        const tPath = `${pPath}.triggers[${tIdx}]`
        const trig = p.triggers[tIdx] as Record<string, unknown> | undefined
        if (!trig || typeof trig !== 'object' || Array.isArray(trig)) {
          errors.push({ severity: 'error', code: 'manifest_pipeline_trigger_invalid', path: tPath, message: 'trigger 必须为对象' })
          continue
        }
        if (typeof trig.type !== 'string' || !VALID_PIPELINE_TRIGGER_TYPES.has(trig.type)) {
          errors.push({
            severity: 'error',
            code: 'manifest_pipeline_trigger_type',
            path: `${tPath}.type`,
            message: `未知管线触发器类型: ${String(trig.type)}`,
          })
          continue
        }
        if (trig.sources !== undefined && trig.type !== 'on_data_change') {
          errors.push({
            severity: 'error',
            code: 'manifest_pipeline_source_invalid',
            path: `${tPath}.sources`,
            message: `${trig.type} 触发器不支持声明 sources 字段（仅 on_data_change 支持）`,
          })
        }
        if (trig.type === 'on_data_change') {
          if (trig.debounce_minutes !== undefined) {
            if (
              typeof trig.debounce_minutes !== 'number' ||
              !Number.isInteger(trig.debounce_minutes) ||
              trig.debounce_minutes < ARKME_MINIAPP_LIMITS.minPipelineDebounceMinutes ||
              trig.debounce_minutes > ARKME_MINIAPP_LIMITS.maxPipelineDebounceMinutes
            ) {
              errors.push({
                severity: 'error',
                code: 'manifest_pipeline_debounce_invalid',
                path: `${tPath}.debounce_minutes`,
                message: `on_data_change.debounce_minutes 必须为 ${ARKME_MINIAPP_LIMITS.minPipelineDebounceMinutes}..${ARKME_MINIAPP_LIMITS.maxPipelineDebounceMinutes} 的整数`,
              })
            }
          }
          if (trig.sources !== undefined) {
            if (!Array.isArray(trig.sources) || trig.sources.length === 0) {
              errors.push({
                severity: 'error',
                code: 'manifest_pipeline_source_invalid',
                path: `${tPath}.sources`,
                message: 'on_data_change.sources 必须为非空数组',
              })
            } else {
              for (const src of trig.sources) {
                const requiredScope = typeof src === 'string' ? PIPELINE_SOURCE_TO_READ_SCOPE[src.trim()] : undefined
                if (!requiredScope) {
                  errors.push({
                    severity: 'error',
                    code: 'manifest_pipeline_source_invalid',
                    path: `${tPath}.sources`,
                    message: `未知数据源: ${String(src)}`,
                  })
                } else if (!declaredScopes.has(requiredScope)) {
                  errors.push({
                    severity: 'error',
                    code: 'manifest_pipeline_source_undeclared',
                    path: `${tPath}.sources`,
                    message: `触发器数据源 "${String(src)}" 需要在 manifest.permissions 声明 ${requiredScope}`,
                  })
                }
              }
            }
          }
        } else if (trig.type === 'schedule') {
          const scheduleObj = trig.schedule && typeof trig.schedule === 'object' && !Array.isArray(trig.schedule)
            ? (trig.schedule as Record<string, unknown>)
            : undefined
          const cronStr = typeof trig.cron === 'string'
            ? trig.cron
            : (typeof scheduleObj?.cron === 'string' ? scheduleObj.cron : '')
          if (!isValidDailyOrWeeklyCron(cronStr)) {
            errors.push({
              severity: 'error',
              code: 'manifest_pipeline_schedule_cron',
              path: `${tPath}.cron`,
              message: `schedule 仅支持每天/每周级频率（禁止每分钟/每小时高频 cron），非法表达式: "${cronStr}"`,
            })
          }
        } else if (trig.type === 'manual_backfill') {
          const defDays = trig.default_lookback_days ?? trig.default_range_days
          const defDaysField = trig.default_lookback_days !== undefined ? 'default_lookback_days' : 'default_range_days'
          const maxDays = trig.max_lookback_days
          if (defDays !== undefined && (typeof defDays !== 'number' || !Number.isInteger(defDays) || defDays < 1 || defDays > 3660)) {
            errors.push({ severity: 'error', code: 'manifest_pipeline_trigger_invalid', path: `${tPath}.${defDaysField}`, message: `${defDaysField} 必须为 1..3660 整数` })
          }
          if (maxDays !== undefined && (typeof maxDays !== 'number' || !Number.isInteger(maxDays) || maxDays < 1 || maxDays > 3660)) {
            errors.push({ severity: 'error', code: 'manifest_pipeline_trigger_invalid', path: `${tPath}.max_lookback_days`, message: 'max_lookback_days 必须为 1..3660 整数' })
          }
          if (typeof defDays === 'number' && typeof maxDays === 'number' && defDays > maxDays) {
            errors.push({ severity: 'error', code: 'manifest_pipeline_trigger_invalid', path: tPath, message: `${defDaysField} 不能大于 max_lookback_days` })
          }
        }
      }
    }

    // Validate steps (1..8) and DAG acyclicity
    if (!Array.isArray(p.steps) || p.steps.length < 1 || p.steps.length > ARKME_MINIAPP_LIMITS.maxPipelineSteps) {
      errors.push({
        severity: 'error',
        code: 'manifest_pipeline_steps',
        path: `${pPath}.steps`,
        message: `管线 steps 必须包含 1..${ARKME_MINIAPP_LIMITS.maxPipelineSteps} 步`,
      })
      continue
    }

    const stepIds = new Set<string>()
    const stepEntries: Array<{ id: string; dependsOn: string[]; path: string }> = []

    for (let sIdx = 0; sIdx < p.steps.length; sIdx++) {
      const sPath = `${pPath}.steps[${sIdx}]`
      const step = p.steps[sIdx] as Record<string, unknown> | undefined
      if (!step || typeof step !== 'object' || Array.isArray(step)) {
        errors.push({ severity: 'error', code: 'manifest_pipeline_step_invalid', path: sPath, message: 'step 必须为对象' })
        continue
      }

      const sid = typeof step.id === 'string' ? step.id : ''
      if (!PIPELINE_STEP_ID_RE.test(sid)) {
        errors.push({ severity: 'error', code: 'manifest_pipeline_step_id', path: `${sPath}.id`, message: `step.id 非法: ${String(step.id)}` })
      } else if (stepIds.has(sid)) {
        errors.push({ severity: 'error', code: 'manifest_pipeline_step_duplicate_id', path: `${sPath}.id`, message: `管线内重复的 step.id: ${sid}` })
      } else {
        stepIds.add(sid)
      }

      const kind = typeof step.kind === 'string' ? step.kind : ''
      if (!VALID_PIPELINE_STEP_KINDS.has(kind)) {
        errors.push({
          severity: 'error',
          code: 'manifest_pipeline_step_kind',
          path: `${sPath}.kind`,
          message: `不支持的管线 step.kind: ${String(step.kind)}`,
        })
      }

      if (step.slot !== undefined && (typeof step.slot !== 'string' || !VALID_AI_SLOTS.has(step.slot))) {
        errors.push({
          severity: 'error',
          code: 'manifest_ai_slot_invalid',
          path: `${sPath}.slot`,
          message: `step.slot 不是合法 AI 槽位: ${String(step.slot)}`,
        })
      }

      for (const promptField of ['system_prompt', 'user_prompt_template'] as const) {
        const promptVal = step[promptField]
        if (promptVal !== undefined) {
          if (typeof promptVal !== 'string') {
            errors.push({
              severity: 'error',
              code: 'manifest_pipeline_prompt_invalid',
              path: `${sPath}.${promptField}`,
              message: `${promptField} 必须为字符串`,
            })
          } else if (Array.from(promptVal).length > ARKME_MINIAPP_LIMITS.maxPipelinePromptChars) {
            errors.push({
              severity: 'error',
              code: 'manifest_pipeline_prompt_too_long',
              path: `${sPath}.${promptField}`,
              message: `${promptField} 超过 ${ARKME_MINIAPP_LIMITS.maxPipelinePromptChars} 字符上限`,
            })
          }
        }
      }

      if (kind === 'fetch_source') {
        if (!Array.isArray(step.sources) || step.sources.length === 0) {
          errors.push({
            severity: 'error',
            code: 'manifest_pipeline_source_invalid',
            path: `${sPath}.sources`,
            message: 'fetch_source 必须声明非空 sources 数组',
          })
        } else {
          for (const src of step.sources) {
            const requiredScope = typeof src === 'string' ? PIPELINE_SOURCE_TO_READ_SCOPE[src.trim()] : undefined
            if (!requiredScope) {
              errors.push({
                severity: 'error',
                code: 'manifest_pipeline_source_invalid',
                path: `${sPath}.sources`,
                message: `fetch_source 包含未知数据源: ${String(src)}`,
              })
            } else if (!declaredScopes.has(requiredScope)) {
              errors.push({
                severity: 'error',
                code: 'manifest_pipeline_source_undeclared',
                path: `${sPath}.sources`,
                message: `fetch_source.sources 中的 "${String(src)}" 必须在 manifest.permissions 声明 ${requiredScope}`,
              })
            }
          }
        }
      } else if (kind === 'semantic_recall' && step.sources !== undefined) {
        if (!Array.isArray(step.sources) || step.sources.length === 0) {
          errors.push({
            severity: 'error',
            code: 'manifest_pipeline_source_invalid',
            path: `${sPath}.sources`,
            message: 'semantic_recall.sources 必须为非空数组',
          })
        } else {
          for (const src of step.sources) {
            const requiredScope = typeof src === 'string' ? SEMANTIC_SOURCE_TO_READ_SCOPE[src.trim()] : undefined
            if (!requiredScope) {
              errors.push({
                severity: 'error',
                code: 'manifest_pipeline_source_invalid',
                path: `${sPath}.sources`,
                message: `semantic_recall 仅支持 record/recording/chat 数据源，收到: ${String(src)}`,
              })
            } else if (!declaredScopes.has(requiredScope)) {
              errors.push({
                severity: 'error',
                code: 'manifest_pipeline_source_undeclared',
                path: `${sPath}.sources`,
                message: `semantic_recall.sources 中的 "${String(src)}" 必须在 manifest.permissions 声明 ${requiredScope}`,
              })
            }
          }
        }
      } else if (kind === 'collection_write') {
        if (typeof step.collection !== 'string' || !COLLECTION_NAME_RE.test(step.collection)) {
          errors.push({
            severity: 'error',
            code: 'manifest_pipeline_collection_invalid',
            path: `${sPath}.collection`,
            message: 'collection_write 必须指定合法 collection 名称（^[a-zA-Z0-9_-]{1,48}$）',
          })
        }
      }

      const deps: string[] = []
      if (step.depends_on !== undefined) {
        if (!Array.isArray(step.depends_on)) {
          errors.push({ severity: 'error', code: 'manifest_pipeline_depends_on', path: `${sPath}.depends_on`, message: 'depends_on 必须为字符串数组' })
        } else {
          for (const dep of step.depends_on) {
            if (typeof dep !== 'string' || dep.trim() === '') {
              errors.push({ severity: 'error', code: 'manifest_pipeline_depends_on', path: `${sPath}.depends_on`, message: 'depends_on 元素必须为非空字符串' })
            } else {
              deps.push(dep)
            }
          }
        }
      }
      if (sid) {
        stepEntries.push({ id: sid, dependsOn: deps, path: sPath })
      }
    }

    // Validate depends_on references and check for DAG cycles using Kahn's algorithm
    const inDegree = new Map<string, number>()
    const dependents = new Map<string, string[]>()
    for (const entry of stepEntries) {
      inDegree.set(entry.id, 0)
      dependents.set(entry.id, [])
    }

    let hasSelfLoop = false
    for (const entry of stepEntries) {
      const uniqueDeps = new Set(entry.dependsOn)
      for (const dep of uniqueDeps) {
        if (dep === entry.id) {
          hasSelfLoop = true
          errors.push({
            severity: 'error',
            code: 'manifest_pipeline_cycle',
            path: `${entry.path}.depends_on`,
            message: `步骤 ${entry.id} 不能依赖自身（存在环）`,
          })
          continue
        }
        if (!stepIds.has(dep)) {
          errors.push({
            severity: 'error',
            code: 'manifest_pipeline_unknown_dep',
            path: `${entry.path}.depends_on`,
            message: `步骤 ${entry.id} 引用了不存在的前置步骤: ${dep}`,
          })
          continue
        }
        dependents.get(dep)!.push(entry.id)
        inDegree.set(entry.id, (inDegree.get(entry.id) ?? 0) + 1)
      }
    }

    if (!hasSelfLoop) {
      const queue: string[] = []
      for (const [id, deg] of inDegree.entries()) {
        if (deg === 0) queue.push(id)
      }
      let visited = 0
      while (queue.length > 0) {
        const cur = queue.shift()!
        visited += 1
        for (const next of dependents.get(cur) ?? []) {
          const nextDeg = (inDegree.get(next) ?? 0) - 1
          inDegree.set(next, nextDeg)
          if (nextDeg === 0) queue.push(next)
        }
      }
      if (visited < stepEntries.length) {
        errors.push({
          severity: 'error',
          code: 'manifest_pipeline_cycle',
          path: `${pPath}.steps`,
          message: `管线 ${String(p.id ?? pIdx)} 的 steps 存在循环依赖（必须为无环 DAG）`,
        })
      }
    }
  }
}

function collectPipelineReferencedScopes(manifest: MiniAppManifestV0): Set<MiniAppPermissionScope> {
  const scopes = new Set<MiniAppPermissionScope>()
  if (manifest.ai) {
    const allSlots: MiniAppAISlot[] = [
      ...(manifest.ai.required_slots ?? []),
      ...(manifest.ai.optional_slots ?? []),
    ]
    for (const slot of allSlots) {
      if (slot === 'text.fast' || slot === 'text.balanced' || slot === 'text.reasoning') scopes.add('ai:complete')
      if (slot === 'embedding') scopes.add('ai:embed')
      if (slot === 'multimodal.understand') scopes.add('ai:multimodal')
      if (slot === 'image.gen' || slot === 'speech.tts' || slot === 'music.gen' || slot === 'video.gen') scopes.add('ai:media_gen')
    }
  }
  if (!manifest.pipelines || manifest.pipelines.length === 0) return scopes
  scopes.add('pipeline:run')
  scopes.add('storage:private')
  for (const pipeline of manifest.pipelines) {
    if (!pipeline || typeof pipeline !== 'object') continue
    if (Array.isArray(pipeline.triggers)) {
      for (const trig of pipeline.triggers) {
        if (!trig || typeof trig !== 'object' || !Array.isArray(trig.sources)) continue
        for (const src of trig.sources) {
          if (typeof src !== 'string') continue
          const mapped = PIPELINE_SOURCE_TO_READ_SCOPE[src.trim()]
          if (mapped) scopes.add(mapped)
        }
      }
    }
    if (Array.isArray(pipeline.steps)) {
      for (const step of pipeline.steps) {
        if (!step || typeof step !== 'object') continue
        const kind: MiniAppPipelineStepKind = step.kind
        if (kind === 'fetch_source' && Array.isArray(step.sources)) {
          for (const src of step.sources) {
            if (typeof src !== 'string') continue
            const mapped = PIPELINE_SOURCE_TO_READ_SCOPE[src.trim()]
            if (mapped) scopes.add(mapped)
          }
        } else if (kind === 'semantic_recall' && Array.isArray(step.sources)) {
          for (const src of step.sources) {
            if (typeof src !== 'string') continue
            const mapped = SEMANTIC_SOURCE_TO_READ_SCOPE[src.trim()]
            if (mapped) scopes.add(mapped)
          }
        } else if (kind === 'llm_extract' || kind === 'llm_reduce') {
          if (step.slot === 'multimodal.understand') scopes.add('ai:multimodal')
          else scopes.add('ai:complete')
        }
      }
    }
  }
  return scopes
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
  if (typeof obj.format_version !== 'number' || !VALID_FORMAT_VERSIONS.has(obj.format_version)) {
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

  const declaredScopes = new Set<MiniAppPermissionScope>()
  if (!Array.isArray(obj.permissions) || obj.permissions.length > ARKME_MINIAPP_LIMITS.maxPermissions) {
    errors.push({
      severity: 'error',
      code: 'manifest_permissions',
      path: 'manifest.json',
      message: `permissions 必须为长度 ≤ ${ARKME_MINIAPP_LIMITS.maxPermissions} 的数组`,
    })
  } else {
    for (let i = 0; i < obj.permissions.length; i++) {
      const p = obj.permissions[i] as Record<string, unknown> | undefined
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        errors.push({ severity: 'error', code: 'manifest_permission_item', path: `manifest.json#permissions[${i}]`, message: '权限项必须为对象' })
        continue
      }
      const validScope = typeof p.scope === 'string' && VALID_SCOPES.has(p.scope as MiniAppPermissionScope)
      if (!validScope) {
        errors.push({ severity: 'error', code: 'manifest_permission_scope', path: `manifest.json#permissions[${i}]`, message: `未知权限 scope: ${String(p.scope)}` })
      } else if (declaredScopes.has(p.scope as MiniAppPermissionScope)) {
        errors.push({ severity: 'error', code: 'manifest_permission_duplicate', path: `manifest.json#permissions[${i}]`, message: `重复声明权限: ${p.scope}` })
      } else {
        declaredScopes.add(p.scope as MiniAppPermissionScope)
      }
      if (typeof p.required !== 'boolean') {
        errors.push({ severity: 'error', code: 'manifest_permission_required', path: `manifest.json#permissions[${i}]`, message: 'required 必须为布尔值' })
      }
      if (validScope) {
        const scope = p.scope as MiniAppPermissionScope
        if (scope === 'person:read') {
          if (p.default_range !== 'all') {
            errors.push({ severity: 'error', code: 'manifest_permission_range', path: `manifest.json#permissions[${i}]`, message: 'person:read 权限仅支持显式声明 default_range="all"' })
          }
        } else if (scope === 'chat:read') {
          if (p.default_range !== undefined && (typeof p.default_range !== 'string' || !VALID_CHAT_RANGES.has(p.default_range))) {
            errors.push({
              severity: 'error',
              code: 'manifest_permission_range',
              path: `manifest.json#permissions[${i}]`,
              message: `chat:read 的 default_range 仅支持 selected_chats/direct_only/group_only/all，收到: ${String(p.default_range)}`,
            })
          }
        } else if (ALL_ONLY_SCOPES.has(scope)) {
          if (p.default_range !== undefined && p.default_range !== 'all') {
            errors.push({
              severity: 'error',
              code: 'manifest_permission_range',
              path: `manifest.json#permissions[${i}]`,
              message: `${scope} 权限仅支持 default_range="all"`,
            })
          }
        } else if (scope === 'ai:complete') {
          if (p.default_range !== undefined && p.default_range !== 'all' && p.default_range !== 'created_by_app') {
            errors.push({
              severity: 'error',
              code: 'manifest_permission_range',
              path: `manifest.json#permissions[${i}]`,
              message: `ai:complete 的 default_range 仅支持 all 或 created_by_app，收到: ${String(p.default_range)}`,
            })
          }
        } else if (p.default_range !== undefined && (typeof p.default_range !== 'string' || !VALID_STANDARD_RANGES.has(p.default_range))) {
          errors.push({ severity: 'error', code: 'manifest_permission_range', path: `manifest.json#permissions[${i}]`, message: `非法 default_range: ${String(p.default_range)}` })
        }
      }
      if (typeof p.reason !== 'string' || p.reason.trim().length < 4 || p.reason.length > 80) {
        errors.push({ severity: 'error', code: 'manifest_permission_reason', path: `manifest.json#permissions[${i}]`, message: 'reason 必须为 4..80 字符用途说明' })
      }
    }
  }

  if (obj.storage !== undefined) {
    const st = obj.storage as Record<string, unknown>
    if (!st || typeof st !== 'object' || typeof st.schema_version !== 'number' || !Number.isInteger(st.schema_version) || st.schema_version < 1) {
      errors.push({ severity: 'error', code: 'manifest_storage_schema', path: 'manifest.json', message: 'storage.schema_version 必须为正整数' })
    }
  }

  if (obj.ai !== undefined) {
    validateMiniAppAIBlock(obj.ai, errors)
  }

  if (obj.pipelines !== undefined) {
    validateMiniAppPipelinesBlock(obj.pipelines, declaredScopes, errors)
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

const DOT_ACCESS = String.raw`(?:\?\.)|\.`
const SEMANTIC_SEARCH_CALL_RE = new RegExp(
  String.raw`\bmp(?:${DOT_ACCESS})data(?:${DOT_ACCESS})semantic(?:${DOT_ACCESS})search\b|['"]mp\.data\.semantic\.search['"]`,
)
const SEMANTIC_SEARCH_INLINE_SOURCES_RE = new RegExp(
  String.raw`(?:\bmp(?:${DOT_ACCESS})data(?:${DOT_ACCESS})semantic(?:${DOT_ACCESS})search|['"]mp\.data\.semantic\.search['"])[\s\S]{0,240}?\bsources\s*:\s*\[([^\]]*)\]`,
  'g',
)

const AI_COMPLETE_MEMBER_RE = new RegExp(String.raw`\bmp(?:${DOT_ACCESS})ai(?:${DOT_ACCESS})complete\b`, 'g')
const AI_COMPLETE_LITERAL_RE = /['"]mp\.ai\.complete['"]/g
const ALLOWED_GLOBAL_MP_HOSTS = new Set(['window', 'globalThis', 'self'])

function skipWhitespaceAndComments(source: string, startIdx: number): number {
  let i = startIdx
  while (i < source.length) {
    const ch = source[i]!
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2
      while (i < source.length && source[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1
      i = Math.min(source.length, i + 2)
      continue
    }
    break
  }
  return i
}

function skipStringLiteral(source: string, openIdx: number): number {
  const quote = source[openIdx]!
  let i = openIdx + 1
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2
      continue
    }
    if (source[i] === quote) {
      return i + 1
    }
    i += 1
  }
  return source.length
}

/**
 * Checks whether a matched `mp.ai.complete` at `matchIndex` is either a standalone
 * `mp` identifier or a property on a global root (`window.mp`, `globalThis.mp`,
 * `self.mp`, including optional chaining `?.`), while rejecting string literals
 * and unrelated receiver objects such as `otherObj.mp`.
 */
function isAllowedMpMemberPrefix(source: string, matchIndex: number): boolean {
  if (matchIndex <= 0) return true
  const immediatePrev = source[matchIndex - 1]!
  if (immediatePrev === "'" || immediatePrev === '"' || immediatePrev === '`') return false

  let p = matchIndex - 1
  while (p >= 0 && /\s/.test(source[p]!)) p -= 1
  if (p < 0 || source[p] !== '.') return true

  // Step over `.` (and optional `?.`)
  p -= 1
  if (p >= 0 && source[p] === '?') p -= 1
  while (p >= 0 && /\s/.test(source[p]!)) p -= 1
  const identEnd = p + 1
  while (p >= 0 && /[A-Za-z0-9_$]/.test(source[p]!)) p -= 1
  const ident = source.slice(p + 1, identEnd)
  if (!ALLOWED_GLOBAL_MP_HOSTS.has(ident)) return false

  // Reject chained receivers like `fake.window.mp`
  while (p >= 0 && /\s/.test(source[p]!)) p -= 1
  if (p >= 0 && source[p] === '.') return false
  return true
}

/**
 * Depth-aware, non-backtracking O(n) scanner for `mp.ai.complete(...)` argument slices:
 * inspects ONLY top-level property keys (`braceDepth === 1 && bracketDepth === 0 && parenDepth === 0`)
 * of the first options object argument, returning true iff it declares
 * `slot: 'multimodal.understand'` or a non-empty `attachments` value (explicitly
 * excluding `[]`, `[   ]`, `undefined`, `null`, and `false`).
 * Nested JSON Schema objects (e.g. `response_schema.properties.attachments`),
 * string literal contents, and comments are skipped so they never trigger false positives.
 */
function isMultimodalAICompleteArgs(argSlice: string): boolean {
  let i = 0
  if (argSlice[0] === '(') {
    i = skipWhitespaceAndComments(argSlice, 1)
  }
  if (argSlice[i] !== '{') return false

  let braceDepth = 0
  let bracketDepth = 0
  let parenDepth = 0

  while (i < argSlice.length) {
    const ch = argSlice[i]!
    if (/\s/.test(ch) || (ch === '/' && (argSlice[i + 1] === '/' || argSlice[i + 1] === '*'))) {
      i = skipWhitespaceAndComments(argSlice, i)
      continue
    }

    if (ch === '{') {
      braceDepth += 1
      i += 1
      continue
    }
    if (ch === '}') {
      braceDepth -= 1
      i += 1
      if (braceDepth <= 0) break
      continue
    }
    if (ch === '[') {
      bracketDepth += 1
      i += 1
      continue
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
      i += 1
      continue
    }
    if (ch === '(') {
      parenDepth += 1
      i += 1
      continue
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1)
      i += 1
      continue
    }

    const atTopLevel = braceDepth === 1 && bracketDepth === 0 && parenDepth === 0
    let propName = ''
    let afterKey = i

    if (ch === "'" || ch === '"' || ch === '`') {
      const end = skipStringLiteral(argSlice, i)
      if (atTopLevel && (ch === "'" || ch === '"')) {
        const inner = argSlice.slice(i + 1, Math.max(i + 1, end - 1))
        if (inner === 'slot' || inner === 'attachments') {
          propName = inner
          afterKey = end
        }
      }
      if (!propName) {
        i = end
        continue
      }
    } else if (/[A-Za-z_$]/.test(ch)) {
      const prev = i > 0 ? argSlice[i - 1]! : ''
      let end = i + 1
      while (end < argSlice.length && /[A-Za-z0-9_$]/.test(argSlice[end]!)) end += 1
      const ident = argSlice.slice(i, end)
      if (atTopLevel && prev !== '.' && (ident === 'slot' || ident === 'attachments')) {
        propName = ident
        afterKey = end
      } else {
        i = end
        continue
      }
    } else {
      i += 1
      continue
    }

    const colonPos = skipWhitespaceAndComments(argSlice, afterKey)
    if (argSlice[colonPos] !== ':') {
      i = afterKey
      continue
    }

    const valPos = skipWhitespaceAndComments(argSlice, colonPos + 1)
    if (propName === 'slot') {
      const quote = argSlice[valPos]
      if (quote === "'" || quote === '"' || quote === '`') {
        const valEnd = skipStringLiteral(argSlice, valPos)
        const valInner = argSlice.slice(valPos + 1, Math.max(valPos + 1, valEnd - 1))
        if (valInner === 'multimodal.understand') return true
        i = valEnd
        continue
      }
      i = valPos
      continue
    }

    // propName === 'attachments' at top level of options object
    const rest = argSlice.slice(valPos)
    if (/^\[\s*\]/.test(rest) || /^(?:undefined|null|false)\b/.test(rest)) {
      i = valPos
      continue
    }
    if (rest.length > 0 && rest[0] !== '}' && rest[0] !== ',' && rest[0] !== ')') {
      return true
    }
    i = valPos
  }
  return false
}

function extractBalancedGroup(
  source: string,
  openIdx: number,
  openChar: string,
  closeChar: string,
): string {
  if (source[openIdx] !== openChar) return ''
  let depth = 0
  let i = openIdx
  while (i < source.length) {
    const ch = source[i]!
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipStringLiteral(source, i)
      continue
    }
    if (ch === '/' && (source[i + 1] === '/' || source[i + 1] === '*')) {
      i = skipWhitespaceAndComments(source, i)
      continue
    }
    if (ch === openChar) depth += 1
    else if (ch === closeChar) {
      depth -= 1
      if (depth === 0) return source.slice(openIdx, i + 1)
    }
    i += 1
  }
  return ''
}

const AI_COMPLETE_HELPER_DEF_RE = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\{[^}]{0,220}['"]mp\.ai\.complete['"]\s*,\s*\2\b[^}]{0,120}\}/g

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function classifyAICompleteCalls(source: string, scopes: Set<MiniAppPermissionScope>): void {
  AI_COMPLETE_MEMBER_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = AI_COMPLETE_MEMBER_RE.exec(source)) !== null) {
    if (!isAllowedMpMemberPrefix(source, match.index)) continue
    let pos = match.index + match[0].length
    while (pos < source.length && /\s/.test(source[pos]!)) pos += 1
    if (source.slice(pos, pos + 2) === '?.') {
      pos += 2
      while (pos < source.length && /\s/.test(source[pos]!)) pos += 1
    }
    const callArgs = source[pos] === '(' ? extractBalancedGroup(source, pos, '(', ')') : ''
    if (callArgs && isMultimodalAICompleteArgs(callArgs)) {
      scopes.add('ai:multimodal')
    } else {
      scopes.add('ai:complete')
    }
  }

  // Locate any bundled `function <name>(p) { return ...('mp.ai.complete', p, ...) }` wrapper ranges
  // (works for both unminified `aiComplete` and Vite/esbuild-minified helper identifiers).
  const wrappers: Array<{ name: string; start: number; end: number }> = []
  AI_COMPLETE_HELPER_DEF_RE.lastIndex = 0
  while ((match = AI_COMPLETE_HELPER_DEF_RE.exec(source)) !== null) {
    const fnName = match[1]
    if (fnName) {
      wrappers.push({ name: fnName, start: match.index, end: match.index + match[0].length })
    }
  }

  const classifiedWrapperNames = new Set<string>()
  const uniqueWrapperNames = new Set(wrappers.map((w) => w.name))
  for (const fnName of uniqueWrapperNames) {
    const callRe = new RegExp(`\\b${escapeRegexLiteral(fnName)}\\s*\\(`, 'g')
    while ((match = callRe.exec(source)) !== null) {
      const idx = match.index
      const inDef = wrappers.some((w) => idx >= w.start && idx < w.end)
      if (inDef) continue
      const before = source.slice(Math.max(0, idx - 12), idx)
      if (/(?:\bfunction\s+|\.)$/.test(before)) continue
      const parenPos = idx + match[0].length - 1
      const callArgs = extractBalancedGroup(source, parenPos, '(', ')')
      classifiedWrapperNames.add(fnName)
      if (callArgs && isMultimodalAICompleteArgs(callArgs)) {
        scopes.add('ai:multimodal')
      } else {
        scopes.add('ai:complete')
      }
    }
  }

  AI_COMPLETE_LITERAL_RE.lastIndex = 0
  while ((match = AI_COMPLETE_LITERAL_RE.exec(source)) !== null) {
    const idx = match.index
    if (wrappers.some((w) => classifiedWrapperNames.has(w.name) && idx >= w.start && idx < w.end)) {
      continue
    }
    let pos = idx + match[0].length
    while (pos < source.length && /\s/.test(source[pos]!)) pos += 1
    let argSlice = ''
    if (source[pos] === ',') {
      pos += 1
      while (pos < source.length && /\s/.test(source[pos]!)) pos += 1
      if (source[pos] === '{') {
        argSlice = extractBalancedGroup(source, pos, '{', '}')
      }
    }
    if (argSlice && isMultimodalAICompleteArgs(argSlice)) {
      scopes.add('ai:multimodal')
    } else {
      scopes.add('ai:complete')
    }
  }
}

export function detectsSemanticSearchCall(source: string): boolean {
  return SEMANTIC_SEARCH_CALL_RE.test(source)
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
  const dot = DOT_ACCESS
  const rules: Array<[RegExp, MiniAppPermissionScope]> = [
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})arrangement(?:${dot})(?:query|batchGet)\b|['"]mp\.data\.arrangement\.(?:query|batchGet)['"]`, 'g'), 'arrangement:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})arrangement(?:${dot})(?:create|update|transition)\b|['"]mp\.data\.arrangement\.(?:create|update|transition)['"]`, 'g'), 'arrangement:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})arrangement(?:${dot})delete\b|['"]mp\.data\.arrangement\.delete['"]`, 'g'), 'arrangement:delete'],
    [new RegExp(String.raw`\bmp(?:${dot})storage(?:${dot})(?:get|set|remove|listKeys|getMeta|commitMigration)\b|['"]mp\.storage\.(?:get|set|remove|listKeys|getMeta|commitMigration)['"]`, 'g'), 'storage:private'],
    [new RegExp(String.raw`\bmp(?:${dot})collection(?:${dot})(?:upsert|delete|query|sync|resync|vectorSearch|beginMigration|commitMigration|abortMigration)\b|['"]mp\.collection\.(?:upsert|delete|query|sync|resync|vectorSearch|beginMigration|commitMigration|abortMigration)['"]`, 'g'), 'storage:private'],
    [new RegExp(String.raw`\bmp(?:${dot})media(?:${dot})(?:pickImage|pickVideo)\b|['"]mp\.media\.(?:pickImage|pickVideo)['"]`, 'g'), 'media:pick'],
    [new RegExp(String.raw`\bmp(?:${dot})media(?:${dot})(?:takePhoto|scanCode)\b|['"]mp\.media\.(?:takePhoto|scanCode)['"]`, 'g'), 'media:camera'],
    [new RegExp(String.raw`\bmp(?:${dot})media(?:${dot})recordAudio\b|['"]mp\.media\.recordAudio['"]`, 'g'), 'media:microphone'],
    [new RegExp(String.raw`\bmp(?:${dot})ai(?:${dot})embed\b|['"]mp\.ai\.embed['"]`, 'g'), 'ai:embed'],
    [new RegExp(String.raw`\bmp(?:${dot})collection(?:${dot})vectorSearch\b|['"]mp\.collection\.vectorSearch['"]`, 'g'), 'ai:embed'],
    [new RegExp(String.raw`\bmp(?:${dot})ai(?:${dot})multimodalComplete\b|['"]mp\.ai\.multimodalComplete['"]`, 'g'), 'ai:multimodal'],
    [new RegExp(String.raw`\bmp(?:${dot})ai(?:${dot})(?:generateImage|textToSpeech|generateMusic|generateVideo|mediaGen)\b|['"]mp\.ai\.(?:generateImage|textToSpeech|generateMusic|generateVideo|mediaGen)['"]`, 'g'), 'ai:media_gen'],
    [new RegExp(String.raw`\bmp(?:${dot})pipeline(?:${dot})(?:list|trigger|cancel|getStatus)\b|['"]mp\.pipeline\.(?:list|trigger|cancel|getStatus)['"]`, 'g'), 'pipeline:run'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})topic(?:${dot})(?:list|resolve)\b|['"]mp\.data\.topic\.(?:list|resolve)['"]`, 'g'), 'topic:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})record(?:${dot})(?:query|search|batchGet)\b|['"]mp\.data\.record\.(?:query|search|batchGet)['"]`, 'g'), 'record:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})record(?:${dot})create\b|['"]mp\.data\.record\.create['"]`, 'g'), 'record:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})quickNote(?:${dot})(?:query|batchGet|search)\b|['"]mp\.data\.quickNote\.(?:query|batchGet|search)['"]`, 'g'), 'quick_note:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})quickNote(?:${dot})(?:create|update|move)\b|['"]mp\.data\.quickNote\.(?:create|update|move)['"]`, 'g'), 'quick_note:write'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})person(?:${dot})resolve\b|['"]mp\.data\.person\.resolve['"]`, 'g'), 'person:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})recording(?:${dot})(?:query|batchGet|transcript|summaries|summaryRead|resolveSpeakers)\b|['"]mp\.data\.recording\.(?:query|batchGet|transcript|summaries|summaryRead|resolveSpeakers)['"]`, 'g'), 'recording:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})call(?:${dot})(?:query|batchGet|transcript)\b|['"]mp\.data\.call\.(?:query|batchGet|transcript)['"]`, 'g'), 'call:read'],
    [new RegExp(String.raw`\bmp(?:${dot})data(?:${dot})chat(?:${dot})(?:listConversations|queryConversations|resolveConversations|queryMessages|searchMessages|batchGetMessages|readContext|listMembers|listMessageSources|readMessageChanges|readMessageContent)\b|['"]mp\.data\.chat\.(?:listConversations|queryConversations|resolveConversations|queryMessages|searchMessages|batchGetMessages|readContext|listMembers|listMessageSources|readMessageChanges|readMessageContent)['"]`, 'g'), 'chat:read'],
  ]
  for (const [re, scope] of rules) {
    if (re.test(source)) scopes.add(scope)
  }

  // Classify each mp.ai.complete call individually so pure multimodal apps only require ai:multimodal
  classifyAICompleteCalls(source, scopes)

  // Extract statically declared sources inside mp.data.semantic.search({ sources: [...] })
  SEMANTIC_SEARCH_INLINE_SOURCES_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SEMANTIC_SEARCH_INLINE_SOURCES_RE.exec(source)) !== null) {
    const inner = match[1] ?? ''
    if (/['"]record['"]/.test(inner)) scopes.add('record:read')
    if (/['"]recording['"]/.test(inner)) scopes.add('recording:read')
    if (/['"]chat['"]/.test(inner)) scopes.add('chat:read')
  }

  return [...scopes].sort()
}

export function verifyMiniAppDirectory(distDir: string, options?: { archiveBytes?: number }): MiniAppVerificationReport {
  const errors: MiniAppValidationIssue[] = []
  const warnings: MiniAppValidationIssue[] = []
  let fileCount = 0
  let extractedBytes = 0
  const detectedScopes = new Set<MiniAppPermissionScope>()
  let usesSemanticSearch = false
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
      if (detectsSemanticSearchCall(code)) {
        usesSemanticSearch = true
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
    const manifestReferenced = collectPipelineReferencedScopes(manifest)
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
    if (usesSemanticSearch && !SEMANTIC_READ_SCOPES.some((s) => declared.has(s))) {
      errors.push({
        severity: 'error',
        code: 'undeclared_permission',
        path: 'manifest.json',
        message: '代码调用了 mp.data.semantic.search，但 manifest.json 未声明 record:read、recording:read 或 chat:read 任一语义数据源权限',
      })
    }
    for (const decl of declared) {
      const usedBySemantic = usesSemanticSearch && SEMANTIC_READ_SCOPES.includes(decl)
      if (!detectedScopes.has(decl) && !manifestReferenced.has(decl) && !usedBySemantic) {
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
