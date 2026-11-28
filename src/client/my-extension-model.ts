// PARITY_SPEC: docs/feature-parity/desktop-dsh-login-path-and-miniapp-ux.md (跨端对齐必读：审核未通过/审核中/停用撤销等异常态直出与按钮门禁)
import type { ArkmeExtensionCatalogItem, ArkmeExtensionLatestPublish } from '../extensions/types.js'
import type { ArkmeMyExtensionItem, ArkmeMyExtensionState, ArkmeMyExtensionWarning } from '../extensions/owned-types.js'

const STATE_LABELS: Record<ArkmeMyExtensionState, string> = {
  cordis: 'Cordis 临时',
  persisted: '已持久化',
  published: '已发布',
}

export function myExtensionBadges(states: readonly ArkmeMyExtensionState[]): string[] {
  return states.map(state => STATE_LABELS[state])
}

export function myExtensionPrimaryAction(item: ArkmeMyExtensionItem):
  | { kind: 'publish'; label: '发布' }
  | { kind: 'edit'; label: '编辑' }
  | undefined {
  if (item.states.includes('published')) return { kind: 'edit', label: '编辑' }
  if (!item.publish.allowed) return undefined
  return { kind: 'publish', label: '发布' }
}

export function myExtensionWarningText(warnings: readonly ArkmeMyExtensionWarning[]): string {
  return warnings.length === 0 ? '' : '部分扩展状态暂不可用，本地可确认的扩展仍已显示。'
}

export interface ExtensionPublishMutation {
  key: string
  id: string
}

export function nextExtensionPublishMutation(
  current: ExtensionPublishMutation | undefined,
  ownedRef: string,
  version: string,
  mint: () => string,
): ExtensionPublishMutation {
  const key = `${ownedRef}\0${version.trim()}`
  return current?.key === key ? current : { key, id: mint() }
}

export type ExtensionPublishTone = 'neutral' | 'danger' | 'warning' | 'info'

export interface ExtensionPublishHealth {
  /** Whether the extension currently has a published, active version that can be opened/experienced. */
  hasUsableVersion: boolean
  /** Whether the Desktop MiniApp 「体验」 action should be offered. */
  canExperience: boolean
  /** Whether visibility can be switched to public (non-miniapp with a usable published version). */
  canMakePublic: boolean
  /** True when the latest publish attempt is still actively validating / awaiting review. */
  isPending: boolean
  /** True when the extension has no usable version due to rejection/failure/expiry/revocation. */
  isBlocked: boolean
  /** Replacement badge for the cloud 'published' state (e.g. '审核未通过' instead of misleading '已发布'). */
  statusBadge?: { label: string; tone: ExtensionPublishTone }
  /** Optional inline alert banner directly surfaced on the card and detail modal. */
  alert?: { tone: 'danger' | 'warning' | 'info'; text: string }
}

function firstText(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) return trimmed
  }
  return ''
}

function formatVersionPrefix(version: string | undefined): string {
  const normalized = version?.trim().replace(/^v/i, '') ?? ''
  return normalized === '' ? '' : `v${normalized}`
}

export function resolveExtensionPublishHealth(input: {
  version?: string | undefined
  status?: ArkmeExtensionCatalogItem['status'] | undefined
  revocationReason?: string | undefined
  latestPublish?: ArkmeExtensionLatestPublish | undefined
  hasCloudRecord?: boolean | undefined
}): ExtensionPublishHealth {
  const liveVersion = input.version?.trim() ?? ''
  const extStatus = input.status ?? 'active'
  const lp = input.latestPublish
  const lpStatus = lp?.status
  const lpExec = lp?.execution_state
  const lpVersion = formatVersionPrefix(lp?.version)
  const liveVersionLabel = formatVersionPrefix(liveVersion)
  const auditReason = firstText(lp?.audit_reason, lp?.error_message)
  const validationReason = firstText(lp?.validation_error_message, lp?.error_message)
  const revocationReason = firstText(input.revocationReason, lp?.revocation_reason, lp?.error_message)
  const versionRevocationReason = firstText(lp?.revocation_reason, input.revocationReason, lp?.error_message)
  const interruptReason = firstText(lp?.error_message, lp?.validation_error_message)

  // 1. Extension-level suspension / revocation overrides usability even if a version exists.
  if (extStatus === 'suspended') {
    return {
      hasUsableVersion: false,
      canExperience: false,
      canMakePublic: false,
      isPending: false,
      isBlocked: true,
      statusBadge: { label: '已停用', tone: 'danger' },
      alert: {
        tone: 'danger',
        text: revocationReason ? `该扩展已停用或下架：${revocationReason}` : '该扩展已停用或下架，当前无法体验或安装。',
      },
    }
  }
  if (extStatus === 'revoked' || (liveVersion === '' && lpStatus === 'revoked')) {
    const revReason = extStatus === 'revoked' ? revocationReason : versionRevocationReason
    return {
      hasUsableVersion: false,
      canExperience: false,
      canMakePublic: false,
      isPending: false,
      isBlocked: true,
      statusBadge: { label: '已撤销', tone: 'danger' },
      alert: {
        tone: 'danger',
        text: revReason ? `该版本已被撤销：${revReason}` : '该版本已被撤销，当前无法体验或安装。',
      },
    }
  }

  // 2. No live published version yet (e.g. first publish rejected by audit, validating, uploading, expired).
  if (input.hasCloudRecord === true && liveVersion === '') {
    if (lpStatus === 'audit_rejected' || extStatus === 'audit_rejected') {
      const verTag = lpVersion ? `（${lpVersion}）` : ''
      return {
        hasUsableVersion: false,
        canExperience: false,
        canMakePublic: false,
        isPending: false,
        isBlocked: true,
        statusBadge: { label: '审核未通过', tone: 'danger' },
        alert: {
          tone: 'danger',
          text: auditReason
            ? `审核未通过${verTag}：${auditReason}`
            : `审核未通过${verTag}，请修改代码后重新发布或删除此记录。`,
        },
      }
    }
    if (lpStatus === 'rejected') {
      const verTag = lpVersion ? `（${lpVersion}）` : ''
      return {
        hasUsableVersion: false,
        canExperience: false,
        canMakePublic: false,
        isPending: false,
        isBlocked: true,
        statusBadge: { label: '校验失败', tone: 'danger' },
        alert: {
          tone: 'danger',
          text: validationReason
            ? `发布校验未通过${verTag}：${validationReason}`
            : `发布校验未通过${verTag}，请修复后重新发布或删除此记录。`,
        },
      }
    }
    if (lpStatus === 'expired' || lpExec === 'expired') {
      return {
        hasUsableVersion: false,
        canExperience: false,
        canMakePublic: false,
        isPending: false,
        isBlocked: true,
        statusBadge: { label: '发布已过期', tone: 'warning' },
        alert: {
          tone: 'warning',
          text: '上次发布会话已过期且无可用版本，请重新发布或删除。',
        },
      }
    }
    if (lpStatus === 'validating' || lpStatus === 'pending_review' || extStatus === 'pending_review') {
      const interrupted = lpExec === 'failed' || lpExec === 'interrupted'
      const verTag = lpVersion ? `（${lpVersion}）` : ''
      return {
        hasUsableVersion: false,
        canExperience: false,
        canMakePublic: false,
        isPending: !interrupted,
        isBlocked: true,
        statusBadge: interrupted
          ? { label: '发布中断', tone: 'warning' }
          : { label: '审核中', tone: 'info' },
        alert: {
          tone: interrupted ? 'warning' : 'info',
          text: interrupted
            ? (interruptReason ? `发布未完成${verTag}：${interruptReason}` : `上次发布未完成${verTag}，请打开「发布记录」恢复或重新发布。`)
            : `正在安全审核${verTag}，通过后即可体验与在手机端安装。`,
        },
      }
    }
    if (lpStatus === 'uploading') {
      return {
        hasUsableVersion: false,
        canExperience: false,
        canMakePublic: false,
        isPending: false,
        isBlocked: true,
        statusBadge: { label: '未上传完成', tone: 'warning' },
        alert: {
          tone: 'warning',
          text: '制品尚未上传完成，当前无可用版本，请重新发布或删除。',
        },
      }
    }
    return {
      hasUsableVersion: false,
      canExperience: false,
      canMakePublic: false,
      isPending: false,
      isBlocked: true,
      statusBadge: { label: '待发布', tone: 'warning' },
      alert: {
        tone: 'warning',
        text: '尚无已通过审核的可用版本，暂无法体验或安装。',
      },
    }
  }

  // 3. Live published version exists — check if a NEWER publish attempt failed, was revoked, or is still validating!
  if (liveVersion !== '' && lp !== undefined) {
    const isNewerAttempt = (lp.version?.trim() ?? '') !== '' && lp.version?.trim() !== liveVersion
    if (lpStatus === 'audit_rejected') {
      const target = isNewerAttempt ? `新版 ${lpVersion}` : (lpVersion || liveVersionLabel)
      return {
        hasUsableVersion: true,
        canExperience: true,
        canMakePublic: true,
        isPending: false,
        isBlocked: false,
        alert: {
          tone: 'danger',
          text: `${target} 审核未通过${auditReason ? `：${auditReason}` : ''}（当前仍可体验旧版 ${liveVersionLabel}）`,
        },
      }
    }
    if (lpStatus === 'rejected') {
      const target = isNewerAttempt ? `新版 ${lpVersion}` : (lpVersion || liveVersionLabel)
      return {
        hasUsableVersion: true,
        canExperience: true,
        canMakePublic: true,
        isPending: false,
        isBlocked: false,
        alert: {
          tone: 'danger',
          text: `${target} 发布校验未通过${validationReason ? `：${validationReason}` : ''}（当前仍可体验旧版 ${liveVersionLabel}）`,
        },
      }
    }
    if (lpStatus === 'revoked') {
      const target = isNewerAttempt ? `新版 ${lpVersion}` : (lpVersion || liveVersionLabel)
      return {
        hasUsableVersion: true,
        canExperience: true,
        canMakePublic: true,
        isPending: false,
        isBlocked: false,
        alert: {
          tone: 'warning',
          text: `${target} 已被撤销${versionRevocationReason ? `：${versionRevocationReason}` : ''}（当前仍可体验旧版 ${liveVersionLabel}）`,
        },
      }
    }
    if ((lpStatus === 'expired' || lpExec === 'expired') && isNewerAttempt) {
      return {
        hasUsableVersion: true,
        canExperience: true,
        canMakePublic: true,
        isPending: false,
        isBlocked: false,
        alert: {
          tone: 'warning',
          text: `新版 ${lpVersion} 发布会话已过期（当前仍可体验 ${liveVersionLabel}）`,
        },
      }
    }
    if ((lpStatus === 'validating' || lpStatus === 'pending_review') && isNewerAttempt) {
      const interrupted = lpExec === 'failed' || lpExec === 'interrupted'
      return {
        hasUsableVersion: true,
        canExperience: true,
        canMakePublic: true,
        isPending: !interrupted,
        isBlocked: false,
        alert: {
          tone: interrupted ? 'warning' : 'info',
          text: interrupted
            ? `新版 ${lpVersion} 发布未完成${interruptReason ? `：${interruptReason}` : ''}（当前线上版本仍为 ${liveVersionLabel}）`
            : `新版 ${lpVersion} 正在安全审核中（当前仍可体验 ${liveVersionLabel}）`,
        },
      }
    }
    if (lpStatus === 'uploading' && isNewerAttempt) {
      return {
        hasUsableVersion: true,
        canExperience: true,
        canMakePublic: true,
        isPending: false,
        isBlocked: false,
        alert: {
          tone: 'warning',
          text: `新版 ${lpVersion} 制品尚未上传完成（当前仍可体验 ${liveVersionLabel}）`,
        },
      }
    }
  }

  return {
    hasUsableVersion: liveVersion !== '' || input.hasCloudRecord !== true,
    canExperience: liveVersion !== '' || input.hasCloudRecord !== true,
    canMakePublic: liveVersion !== '',
    isPending: false,
    isBlocked: false,
  }
}

export function resolveMyExtensionPublishHealth(item: ArkmeMyExtensionItem): ExtensionPublishHealth {
  if (item.published === undefined) {
    return {
      hasUsableVersion: false,
      canExperience: false,
      canMakePublic: false,
      isPending: false,
      isBlocked: false,
    }
  }
  return resolveExtensionPublishHealth({
    version: item.published.version,
    status: item.published.status,
    revocationReason: item.published.revocationReason,
    latestPublish: item.published.latestPublish,
    hasCloudRecord: true,
  })
}
