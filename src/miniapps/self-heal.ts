// PARITY_SPEC: docs/feature-parity/miniapp-native-ui.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { readFileSync, writeFileSync, lstatSync, realpathSync } from 'node:fs'
import path from 'node:path'
import {
  verifyMiniAppDirectory,
  type MiniAppValidationIssue,
  type MiniAppVerificationReport,
} from './validator.js'
import {
  defaultMiniAppGrantRangeForScope,
  isValidMiniAppGrantRangeForScope,
  type MiniAppPermissionScope,
} from './types.js'

export interface MiniAppHealAction {
  code: string
  path?: string
  autoFixable: boolean
  instruction: string
}

/** Only deterministic, non-business viewport repairs. Never rewrite author layout or grants. */
export function applyMobileViewportFixes(root: string, report: MiniAppVerificationReport): string[] {
  const changed: string[] = [], realRoot = realpathSync(root)
  for (const issue of report.warnings) {
    if (!['mobile_viewport_missing', 'mobile_viewport_fit_cover'].includes(issue.code) || !issue.path) continue
    const file = path.resolve(root, issue.path)
    const relative = path.relative(realRoot, realpathSync(file))
    if (relative.startsWith('..') || path.isAbsolute(relative) || lstatSync(file).isSymbolicLink()) continue
    const html = readFileSync(file, 'utf8')
    let next = html
    // Keep offsets while excluding commented-out tags from deterministic edits.
    const visible = html.replace(/<!--[\s\S]*?-->/g, (comment) => ' '.repeat(comment.length))
    const viewport = /<meta\b[^>]*\bname\s*=\s*["']viewport["'][^>]*>/i.exec(visible)
    if (!viewport) {
      const head = /<head\b[^>]*>/i.exec(visible)
      if (head) { const end = head.index + head[0].length; next = html.slice(0, end) + '\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' + html.slice(end) }
    } else {
      const tag = html.slice(viewport.index, viewport.index + viewport[0].length)
      if (!/viewport-fit\s*=\s*cover/i.test(tag)) {
        const content = /\bcontent\s*=\s*(["'])(.*?)\1/i
        const patched = content.test(tag) ? tag.replace(content, (_all, quote: string, value: string) => {
          const updated = /viewport-fit\s*=/i.test(value) ? value.replace(/viewport-fit\s*=\s*[^,\s]+/ig, 'viewport-fit=cover') : `${value}, viewport-fit=cover`
          return `content=${quote}${updated}${quote}`
        }) : tag.replace(/\/?>(\s*)$/, ' content="width=device-width, initial-scale=1, viewport-fit=cover">$1')
        next = html.slice(0, viewport.index) + patched + html.slice(viewport.index + tag.length)
      }
    }
    if (next !== html) { writeFileSync(file, next); changed.push(`${issue.code}:${issue.path}`) }
  }
  return changed
}

export interface MiniAppSelfHealAttempt {
  attempt: number
  report: MiniAppVerificationReport
  autoFixedCodes: string[]
  repairedByAgent: boolean
}

export interface MiniAppSelfHealResult {
  ok: boolean
  attempts: MiniAppSelfHealAttempt[]
  finalReport: MiniAppVerificationReport
}

/** High-risk scopes must NEVER be silently auto-added to manifest.json without explicit author/agent confirmation. */
const HIGH_RISK_SCOPES = new Set<MiniAppPermissionScope>([
  'arrangement:delete',
  'event:manage',
  'entity:manage',
  'team_agent:manage',
  'team_intake:manage',
  'dingtalk_archive:bind',
  'dingtalk_archive:bound_read',
  'ai:complete',
  'ai:multimodal',
  'ai:media_gen',
  'pipeline:run',
  'recording:read',
  'call:read',
  'chat:read',
])

const DEFAULT_PERMISSION_REASONS: Record<MiniAppPermissionScope, string> = {
  'arrangement:read': '展示您的个人安排列表与详情',
  'arrangement:write': '创建或修改您的个人安排',
  'arrangement:delete': '删除您确认移除的安排',
  'storage:private': '保存小程序的本地视图与偏好设置',
  'storage:team': '在授权团队内读写共享集合数据',
  'media:pick': '从系统相册选择图片或短视频用于界面展示',
  'media:camera': '使用原生相机拍照或扫码',
  'media:microphone': '使用原生录音面板录制音频',
  'ai:complete': '调用即我托管 AI 助手',
  'ai:embed': '为小程序集合数据生成语义检索向量',
  'ai:multimodal': '调用多模态 AI 分析图片或音视频内容',
  'ai:media_gen': '调用受控 AI 媒体生成能力',
  'pipeline:run': '运行小程序声明的后台分析管线',
  'topic:read': '读取您的个人主题列表',
  'record:read': '读取已授权范围内的快记内容',
  'tag:manage': '手动隐藏或恢复个人标签（绝不修改原记录与聊天正文）',
  'record:write': '向已授权范围写入新的快记内容',
  'quick_note:read': '读取已授权主题下的快记内容',
  'quick_note:write': '向已授权主题写入快记内容',
  'person:read': '读取关联联系人展示名称',
  'location:attest': '在需要外勤定位打卡时提供单次前台位置证明（可选，桌面端暂不支持）',
  'event:read': '读取您的事件广场、事件流与事件详情记录',
  'event:write': '管理事件订阅、记录反馈、手动记一笔与自定义事件规则',
  'event:manage': '管理事件识别数据渠道、分析模型与重新校准任务（高敏）',
  'anniversary:read': '读取纪念日与关联原文证据',
  'anniversary:write': '确认、新增或删除纪念日条目',
  'anniversary:manage': '管理纪念日分析模型与重跑分析任务',
  'day_review:read': '读取每日全数据日回顾、时间轴与原文依据',
  'day_review:write': '触发或续跑每日全数据日回顾生成任务',
  'entity:read': '读取已识别的人物、组织、地点、项目等实体目录、AI 总结、别名及关联快记',
  'entity:write': '编辑实体名称、分类、一句话说明、别名热词以及删除或拉黑实体',
  'entity:manage': '启动历史实体体检、执行可撤销整理、撤销整理批次及不可撤销归并（高敏）',
  'team_agent:read': '读取团队 AI 作战看板数据',
  'team_agent:write': '处置团队安全告警、修改团队昵称与设备启停',
  'team_agent:manage': '管理团队 AI 规范策略、邀请与费用校准（高敏）',
  'team_intake:read': '读取团队需求与知识库',
  'team_intake:write': '协作处理团队需求',
  'team_intake:manage': '管理团队需求项目与知识库',
  'dingtalk_archive:bind': '识别并关联钉钉联系人到即我私聊与手动说话人（高敏）',
  'dingtalk_archive:bound_read': '只读查阅已关联的钉钉历史聊天记录与管理可见性',
  'recording:read': '只读查询已授权范围内的录音与转写',
  'call:read': '只读查询已授权范围内的通话与转写',
  'chat:read': '只读查询已授权范围内的聊天记录与统计',
  'chat:common_groups.read': '读取当前对话双方的共同群聊列表（不读取聊天消息）',
  'room:session': '加入多人房间、管理座位与房主控制',
  'room:state': '在多人房间内同步对局与协作状态',
  'conversation:mount': '在所选对话中挂载小程序入口与协作空间',
  'conversation:state': '在当前对话协作空间内读写同步共享记录',
  'notification:send': '向即我「通知」对话发送提醒与系统推送',
  'activity:write': '记录你在小程序内的操作过程与结果（仅本人与私密 Arko 可见）',
  'system:contacts': '管理联系人、群聊、团队与说话人目录',
  'system:mail': '收发即我邮箱、管理邮箱身份与团队邮箱权限',
  'system:docs': '访问官方在线版即我文档与电子表格工作区',
  'system:hardware.devices': '连接并管理本人绑定的即我充电盒与录音吊坠硬件设备',
  'wechat_import:read': '浏览与检索本账号已导入的微信聊天记录',
  'wechat_import:manage': '在电脑端导入与管理微信聊天记录批次',
  'dingtalk_archive:read': '只读浏览本账号已导入的钉钉聊天记录档案',
  'dingtalk_archive:manage': '在电脑端导入、核对与撤回钉钉聊天记录批次',
}

function withOptionalPath(issue: MiniAppValidationIssue): { path?: string } {
  return issue.path !== undefined ? { path: issue.path } : {}
}

/**
 * Translates a `verifyMiniAppDirectory` report into structured repair instructions
 * suitable for both deterministic auto-patching and Arko AI self-healing (`T-P1-14`).
 */
export function diagnoseMiniAppIssues(report: MiniAppVerificationReport): MiniAppHealAction[] {
  return report.errors.map((issue) => diagnoseSingleIssue(issue))
}

function diagnoseSingleIssue(issue: MiniAppValidationIssue): MiniAppHealAction {
  const pathField = withOptionalPath(issue)
  switch (issue.code) {
    case 'manifest_forbids_self_id':
      return {
        code: issue.code,
        ...pathField,
        autoFixable: true,
        instruction: 'Remove "id" and "extension_id" from manifest.json; authoritative ID is server-allocated.',
      }
    case 'manifest_external_urls_forbidden':
      return {
        code: issue.code,
        ...pathField,
        autoFixable: true,
        instruction: 'Set "allowed_external_urls": [] in manifest.json.',
      }
    case 'undeclared_permission': {
      const matchedScope = (Object.keys(DEFAULT_PERMISSION_REASONS) as MiniAppPermissionScope[]).find((scope) =>
        issue.message.includes(scope),
      )
      const isHighRisk = matchedScope ? HIGH_RISK_SCOPES.has(matchedScope) : false
      const isOptionalAllScope = matchedScope === 'notification:send' || matchedScope === 'activity:write'
      const defaultRange = matchedScope ? defaultMiniAppGrantRangeForScope(matchedScope) : 'created_by_app'
      return {
        code: issue.code,
        ...pathField,
        autoFixable: !isHighRisk,
        instruction: isHighRisk
          ? `High-risk permission requires explicit confirmation before declaring in manifest.json#permissions: ${issue.message}`
          : isOptionalAllScope
            ? `Declare ${matchedScope} in manifest.json#permissions with required=false and default_range="all": ${issue.message}`
            : `Declare the missing permission in manifest.json#permissions with default_range="${defaultRange}": ${issue.message}`,
      }
    }
    case 'manifest_permission_required': {
      const isOptionalOnlyScope = issue.message.includes('notification:send') || issue.message.includes('activity:write')
      const scopeName = issue.message.includes('activity:write') ? 'activity:write' : 'notification:send'
      return {
        code: issue.code,
        ...pathField,
        autoFixable: isOptionalOnlyScope,
        instruction: isOptionalOnlyScope
          ? `Set required=false on the ${scopeName} entry in manifest.json#permissions.`
          : issue.message,
      }
    }
    case 'manifest_team_intake_permission_missing':
      return {
        code: issue.code,
        ...pathField,
        autoFixable: true,
        instruction: 'Declare team_intake:read alongside team_intake:write / team_intake:manage (with required=true whenever write/manage is required=true).',
      }
    case 'manifest_permission_range': {
      const matchedScope = (Object.keys(DEFAULT_PERMISSION_REASONS) as MiniAppPermissionScope[]).find((scope) =>
        issue.message.includes(scope),
      )
      const expectedRange = matchedScope ? defaultMiniAppGrantRangeForScope(matchedScope) : undefined
      return {
        code: issue.code,
        ...pathField,
        autoFixable: Boolean(expectedRange),
        instruction: expectedRange
          ? `Set default_range="${expectedRange}" on the ${matchedScope} entry in manifest.json#permissions.`
          : issue.message,
      }
    }
    case 'html_inline_script_forbidden':
      return {
        code: issue.code,
        ...pathField,
        autoFixable: false,
        instruction: 'Move all inline <script> logic into external bundled JS modules referenced via <script type="module" src="./assets/..."></script>.',
      }
    case 'html_inline_handler_forbidden':
      return {
        code: issue.code,
        ...pathField,
        autoFixable: false,
        instruction: 'Remove inline HTML event attributes (onclick/onload/etc.) and attach listeners in JS/Preact.',
      }
    case 'html_external_resource_forbidden':
    case 'css_external_url_forbidden':
    case 'js_external_fetch_forbidden':
    case 'js_network_api_forbidden':
      return {
        code: issue.code,
        ...pathField,
        autoFixable: false,
        instruction: 'Remove all external http(s)/ws(s) URLs and network APIs; bundle static assets locally or use window.mp.* bridge APIs.',
      }
    case 'js_eval_forbidden':
      return {
        code: issue.code,
        ...pathField,
        autoFixable: false,
        instruction: 'Eliminate eval() and new Function() calls to comply with strict CSP.',
      }
    case 'archive_disallowed_extension':
      return {
        code: issue.code,
        ...pathField,
        autoFixable: false,
        instruction: 'Remove disallowed file types (e.g. .woff/.ttf/.wasm) and use system fonts only.',
      }
    default:
      return {
        code: issue.code,
        ...pathField,
        autoFixable: false,
        instruction: issue.message,
      }
  }
}

/**
 * Applies safe, deterministic manifest repairs directly to `manifestPath`
 * (e.g., `public/manifest.json` or `dist/manifest.json`) without weakening security.
 * High-risk scopes (`arrangement:delete`, `ai:complete`) are deliberately never auto-added.
 */
export function applyDeterministicManifestFixes(
  manifestPath: string,
  report: MiniAppVerificationReport,
): string[] {
  const rawText = readFileSync(manifestPath, 'utf8')
  const parsed = JSON.parse(rawText) as Record<string, unknown>
  const fixedCodes: string[] = []

  const forbiddenIdKeys = Object.keys(parsed).filter((k) => {
    const lower = k.toLowerCase()
    return lower === 'id' || lower === 'extension_id'
  })
  if (forbiddenIdKeys.length > 0) {
    for (const k of forbiddenIdKeys) delete parsed[k]
    fixedCodes.push('manifest_forbids_self_id')
  }

  if (!Array.isArray(parsed.allowed_external_urls) || parsed.allowed_external_urls.length > 0) {
    parsed.allowed_external_urls = []
    fixedCodes.push('manifest_external_urls_forbidden')
  }

  const existingPermissions = Array.isArray(parsed.permissions)
    ? (parsed.permissions as Array<Record<string, unknown>>)
    : []
  let fixedPermissionRange = false
  let fixedNotificationRequired = false
  for (const perm of existingPermissions) {
    if (!perm || typeof perm !== 'object') continue
    const scope = typeof perm.scope === 'string' && perm.scope in DEFAULT_PERMISSION_REASONS
      ? (perm.scope as MiniAppPermissionScope)
      : undefined
    if (!scope) continue
    if ((scope === 'notification:send' || scope === 'activity:write') && perm.required !== false) {
      perm.required = false
      fixedNotificationRequired = true
    }
    const defaultRange = defaultMiniAppGrantRangeForScope(scope)
    if (
      (scope === 'person:read' || scope === 'event:read' || scope === 'event:write' || scope === 'event:manage' || scope === 'anniversary:read' || scope === 'anniversary:write' || scope === 'anniversary:manage' || scope === 'day_review:read' || scope === 'day_review:write' || scope === 'entity:read' || scope === 'entity:write' || scope === 'entity:manage' || scope === 'recording:read' || scope === 'call:read' || scope === 'notification:send' || scope === 'activity:write' || scope === 'room:session' || scope === 'room:state' || scope === 'conversation:mount' || scope === 'conversation:state') &&
      perm.default_range !== defaultRange
    ) {
      perm.default_range = defaultRange
      fixedPermissionRange = true
    } else if (
      perm.default_range !== undefined &&
      (typeof perm.default_range !== 'string' || !isValidMiniAppGrantRangeForScope(scope, perm.default_range))
    ) {
      perm.default_range = defaultRange
      fixedPermissionRange = true
    }
  }
  if (fixedPermissionRange) {
    parsed.permissions = existingPermissions
    fixedCodes.push('manifest_permission_range')
  }
  if (fixedNotificationRequired) {
    parsed.permissions = existingPermissions
    fixedCodes.push('manifest_permission_required')
  }

  if (report.stats.detectedScopes.length > 0) {
    const existing = existingPermissions
    const declaredSet = new Set(existing.map((p) => String(p?.scope ?? '')))
    let added = false
    for (const scope of report.stats.detectedScopes) {
      if (HIGH_RISK_SCOPES.has(scope)) continue
      if (!declaredSet.has(scope)) {
        existing.push({
          scope,
          required: scope === 'notification:send' || scope === 'activity:write' ? false : true,
          default_range: defaultMiniAppGrantRangeForScope(scope),
          reason: DEFAULT_PERMISSION_REASONS[scope] ?? `使用 ${scope} 能力`,
        })
        declaredSet.add(scope)
        added = true
      }
    }
    if (added) {
      parsed.permissions = existing
      fixedCodes.push('undeclared_permission')
    }
  }

  // Ensure any already-declared (or newly-added) team_intake:write / team_intake:manage has a compatible
  // team_intake:read companion without ever auto-adding high-risk team_intake:manage itself.
  const declaredIntakeWriteOrManage = existingPermissions.filter(
    (p) => p && typeof p === 'object' && (p.scope === 'team_intake:write' || p.scope === 'team_intake:manage'),
  )
  if (declaredIntakeWriteOrManage.length > 0) {
    const needsRequiredRead = declaredIntakeWriteOrManage.some((p) => p.required === true)
    const existingIntakeRead = existingPermissions.find(
      (p) => p && typeof p === 'object' && p.scope === 'team_intake:read',
    )
    if (!existingIntakeRead) {
      existingPermissions.push({
        scope: 'team_intake:read',
        required: needsRequiredRead,
        default_range: defaultMiniAppGrantRangeForScope('team_intake:read'),
        reason: DEFAULT_PERMISSION_REASONS['team_intake:read'],
      })
      parsed.permissions = existingPermissions
      fixedCodes.push('manifest_team_intake_permission_missing')
    } else if (needsRequiredRead && existingIntakeRead.required !== true) {
      existingIntakeRead.required = true
      parsed.permissions = existingPermissions
      fixedCodes.push('manifest_team_intake_permission_missing')
    }
  }

  if (fixedCodes.length > 0) {
    writeFileSync(manifestPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
  }
  return fixedCodes
}

/**
 * Orchestrates the automated build → verify-bundle → deterministic-fix / Arko-repair
 * self-healing loop (`T-P1-14`) up to `maxAttempts` iterations.
 */
export async function runMiniAppSelfHealLoop(options: {
  projectDir: string
  distDir?: string
  manifestSourcePath?: string
  maxAttempts?: number
  build: () => Promise<void> | void
  agentRepair?: (prompt: string, report: MiniAppVerificationReport, actions: MiniAppHealAction[]) => Promise<boolean> | boolean
}): Promise<MiniAppSelfHealResult> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3)
  const distDir = options.distDir ?? path.join(options.projectDir, 'dist')
  const manifestSourcePath = options.manifestSourcePath ?? path.join(options.projectDir, 'public', 'manifest.json')
  const attempts: MiniAppSelfHealAttempt[] = []
  let lastReport: MiniAppVerificationReport = {
    ok: false,
    errors: [],
    warnings: [],
    stats: { fileCount: 0, extractedBytes: 0, detectedScopes: [] },
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await options.build()
    const report = verifyMiniAppDirectory(distDir)
    lastReport = report
    if (report.ok) {
      attempts.push({ attempt, report, autoFixedCodes: [], repairedByAgent: false })
      return { ok: true, attempts, finalReport: report }
    }

    let autoFixedCodes: string[] = []
    try {
      autoFixedCodes = applyDeterministicManifestFixes(manifestSourcePath, report)
    } catch {
      // Source manifest may not exist yet; delegate to agentRepair.
    }

    let repairedByAgent = false
    const remainingNonAuto = diagnoseMiniAppIssues(report).filter(
      (a) => !a.autoFixable || !autoFixedCodes.includes(a.code),
    )
    if (remainingNonAuto.length > 0 && attempt < maxAttempts && options.agentRepair) {
      const prompt = [
        `verify-bundle failed on attempt ${attempt}/${maxAttempts} with ${remainingNonAuto.length} error(s):`,
        ...remainingNonAuto.map((a, i) => `${i + 1}. [${a.code}] ${a.path ?? '(bundle)'}: ${a.instruction}`),
        'Fix the source files so the next build passes verify-bundle with zero errors.',
      ].join('\n')
      repairedByAgent = await options.agentRepair(prompt, report, remainingNonAuto)
    }

    attempts.push({ attempt, report, autoFixedCodes, repairedByAgent })

    if (autoFixedCodes.length === 0 && !repairedByAgent) {
      break
    }
  }

  return { ok: lastReport.ok, attempts, finalReport: lastReport }
}
