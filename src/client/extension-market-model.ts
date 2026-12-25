import type {
  ArkmeExtensionCatalogItem,
  ArkmeExtensionInstallPreview,
  ArkmeExtensionInstallTaskSnapshot,
  ArkmeExtensionPreviewItem,
  ArkmeExtensionUpdateResolution,
  ArkmeInstalledExtensionView,
  MiniAppPlatformCapability,
} from '../extensions/types.js'
import { tr } from './locale.js'

export const ARKME_EXTENSION_BRAND_GREEN = '#8295E8'
export const ARKME_EXTENSION_DETAIL_MODAL_MAX_WIDTH = 920
export const ARKME_EXTENSION_DETAIL_MODAL_MAX_HEIGHT = 680
export const ARKME_EXTENSION_MARKETPLACE_PAGE_SIZE = 70
export const PENDING_EXTENSION_RESTART_KEY = 'arkme.extension.pending-restart'

export type MarketplaceAuthorFilter = {
  ownerUserId: number
  ownerName: string
}

export function mergeExtensionDiscoverItems(
  publicItems: readonly ArkmeExtensionCatalogItem[],
  _ownedItems: readonly ArkmeExtensionCatalogItem[],
): ArkmeExtensionCatalogItem[] {
  return publicItems.map(item => ({ ...item }))
}

export function appendExtensionDiscoverPage(
  currentItems: readonly ArkmeExtensionCatalogItem[],
  nextItems: readonly ArkmeExtensionCatalogItem[],
): ArkmeExtensionCatalogItem[] {
  const seen = new Set(currentItems.map(item => item.extension_id))
  return [
    ...currentItems.map(item => ({ ...item })),
    ...nextItems.filter(item => !seen.has(item.extension_id)).map(item => ({ ...item })),
  ]
}

export function extensionTabSelection(
  current: string,
  target: string,
  loadedTabs: ReadonlySet<string>,
): { changed: boolean; mode: 'initial' | 'refresh' } {
  return { changed: current !== target, mode: loadedTabs.has(target) ? 'refresh' : 'initial' }
}

export async function extensionRestartPageReady(
  href: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    return (await fetchImpl(new URL('/', href), {
      cache: 'no-store', credentials: 'same-origin',
    })).ok
  } catch {
    return false
  }
}

export function extensionTabLoadMode(loadedTabs: ReadonlySet<string>, target: string): 'initial' | 'refresh' {
  return loadedTabs.has(target) ? 'refresh' : 'initial'
}

export function sameExtensionInstallTaskSnapshot(
  current: ArkmeExtensionInstallTaskSnapshot | undefined,
  next: ArkmeExtensionInstallTaskSnapshot | undefined,
): boolean {
  if (current === next) return true
  if (current === undefined || next === undefined) return false
  return current.taskId === next.taskId
    && current.extensionId === next.extensionId
    && current.sessionId === next.sessionId
    && current.done === next.done
    && current.phase === next.phase
    && current.version === next.version
    && current.downloadedBytes === next.downloadedBytes
    && current.totalBytes === next.totalBytes
    && current.message === next.message
    && current.result?.installed === next.result?.installed
    && current.result?.active === next.result?.active
    && current.result?.approvalRequired === next.result?.approvalRequired
    && current.result?.restartRequired === next.result?.restartRequired
    && current.error?.code === next.error?.code
    && current.error?.message === next.error?.message
    && current.error?.retryable === next.error?.retryable
}

export function extensionDetailHasPreviews(
  previews: readonly Pick<ArkmeExtensionPreviewItem, 'preview_ref'>[] | undefined,
): boolean {
  return previews?.some(item => /^preview_v1_[a-f0-9]{64}$/.test(item.preview_ref)) === true
}

export function buildMiniAppCapabilityUpgradePrompt(
  app: { extensionId: string; name: string; version?: string },
  capabilities: readonly MiniAppPlatformCapability[],
  preferredCapabilityId?: string,
): string {
  const normalizedPref = preferredCapabilityId?.trim()
  const preferred = normalizedPref
    ? capabilities.find(cap => cap.capability_id === normalizedPref)
    : undefined
  if (preferred?.arko_upgrade_prompt?.trim()) {
    return preferred.arko_upgrade_prompt.trim()
  }
  const uniquePrompts: string[] = []
  for (const cap of capabilities) {
    const text = cap.arko_upgrade_prompt?.trim()
    if (text && !uniquePrompts.includes(text)) uniquePrompts.push(text)
  }
  if (uniquePrompts.length > 0) {
    return uniquePrompts.join('\n\n')
  }
  const capSummary = capabilities
    .map(cap => `${cap.title}（${cap.capability_id}）`)
    .join('、')
  const versionText = app.version?.trim()
    ? `，当前版本 v${app.version.trim().replace(/^v/i, '')}`
    : ''
  return `请帮我把即我小程序「${app.name}」（extension_id: ${app.extensionId}${versionText}）升级兼容平台新能力：${capSummary || '平台最新能力'}。请保留原有功能与数据，按最新小程序规范补充权限声明、接口接入并通过校验后发布新版本。`
}

export function isMiniAppArtifact(item: { artifact_kind?: string; extension_id?: string } | undefined): boolean {
  if (!item) return false
  return item.artifact_kind === 'arkme-miniapp' || (typeof item.extension_id === 'string' && item.extension_id.startsWith('mp-'))
}

export function extensionScopeLabel(item: { artifact_kind?: string; extension_id?: string } | undefined): '移动端小程序' | '桌面端插件' {
  return isMiniAppArtifact(item) ? '移动端小程序' : '桌面端插件'
}

export function extensionInstallPercent(task: Pick<ArkmeExtensionInstallTaskSnapshot, 'phase' | 'downloadedBytes' | 'totalBytes'>): number {
  switch (task.phase) {
    case 'resolving': return 4
    case 'downloading': {
      if (task.totalBytes === undefined || task.totalBytes <= 0) return task.downloadedBytes === 0 ? 8 : 24
      return Math.min(75, 8 + Math.round(67 * Math.min(1, (task.downloadedBytes ?? 0) / task.totalBytes)))
    }
    case 'verifying': return 80
    case 'persisting': return 87
    case 'registering': return 90
    case 'applying': return 94
    case 'paused': return 0
    case 'awaiting-approval':
    case 'installed':
    case 'active':
    case 'failed': return 100
  }
}

export function formatExtensionBytes(bytes: number): string {
  const safe = Math.max(0, bytes)
  if (safe < 1024) return `${String(safe)} B`
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`
  return `${(safe / (1024 * 1024)).toFixed(1)} MB`
}

export function extensionInstallFailureMessage(
  task: Pick<ArkmeExtensionInstallTaskSnapshot, 'done' | 'phase' | 'message' | 'error'> | undefined,
): string | undefined {
  if (task?.done !== true || task.phase !== 'failed') return undefined
  const message = task.error?.message.trim() || task.message?.trim() || ''
  return message === '' ? '扩展安装失败，请重试。' : message
}

export function extensionCatalogAction(
  item: Pick<ArkmeExtensionCatalogItem, 'latest_stable_version' | 'version'>,
  installedVersion?: string,
  owned = false,
): { label: '安装' | '更新' | '已安装' | '未发布'; disabled: boolean } {
  const latest = item.version ?? item.latest_stable_version
  if (owned && latest === undefined) return { label: '未发布', disabled: true }
  if (installedVersion === undefined) return { label: '安装', disabled: false }
  if (latest === undefined) return { label: '已安装', disabled: true }
  return installedVersion === latest
    ? { label: '已安装', disabled: true }
    : { label: '更新', disabled: false }
}

export function displayExtensionVersion(value: string | undefined): string {
  const normalized = value?.trim().replace(/^v/i, '') ?? ''
  return normalized === '' ? '' : `v${normalized}`
}

export function extensionVersionLabel(
  item: Pick<ArkmeExtensionCatalogItem, 'latest_stable_version' | 'version'>,
): string {
  return displayExtensionVersion(item.version ?? item.latest_stable_version)
}

export function extensionUpdateCardStatus(item: ArkmeExtensionUpdateResolution): string | undefined {
  if (!item.revoked) return undefined
  return item.revocation_reason?.trim() || '当前版本已撤销'
}

export function actionableExtensionUpdates(
  items: readonly ArkmeExtensionUpdateResolution[],
): ArkmeExtensionUpdateResolution[] {
  return items.filter(item => item.update_available && !item.revoked)
}

export function extensionDirectInstallTarget(
  item: Pick<ArkmeExtensionCatalogItem, 'extension_id' | 'latest_stable_version' | 'version'>,
): { extensionId: string; version?: string } {
  const version = item.version ?? item.latest_stable_version
  return {
    extensionId: item.extension_id,
    ...(version === undefined ? {} : { version }),
  }
}

export function extensionInstallOwnerId(
  currentSessionId: string | undefined,
  instanceId: string | undefined,
): string | undefined {
  const session = currentSessionId?.trim() ?? ''
  if (session !== '') return session
  const instance = instanceId?.trim() ?? ''
  return instance === '' ? undefined : `profile:${instance}`
}

export function extensionNativeInstallWarning(
  preview: Pick<ArkmeExtensionInstallPreview,
    'execution_model' | 'package_name' | 'artifact_contract_version' | 'native_capabilities'
    | 'audit_status' | 'audit_risk_level' | 'audit_reason'>,
): string | undefined {
  if (preview.execution_model !== 'dsh-native') return undefined
  const labels: Record<string, string> = {
    runtime_dependencies: '运行依赖', optional_dependencies: '可选依赖', bundled_dependencies: '捆绑依赖',
    peer_dependencies: '外部 Peer', lifecycle_scripts: '安装脚本', bin: '命令行程序', native_addon: '原生模块',
    profile_patch_override: '修改现有 Profile 配置', external_package_reference: '加载其他依赖包',
  }
  const capabilities = (preview.native_capabilities ?? []).map(item => labels[item] ?? item)
  const detail = capabilities.length === 0 ? '' : ` 检测到：${capabilities.join('、')}。`
  const contract = preview.artifact_contract_version === 3 ? 'V3 原生 DSH Package' : '原生 DSH Bundle'
  const auditWarning = preview.audit_status === 'warning'
    ? ` AI 风险审核提示（${preview.audit_risk_level ?? '未知等级'}）：${preview.audit_reason?.trim() || '该原生插件需要额外复核'}。`
    : ''
  return `扩展 ${preview.package_name ?? '（未知 package）'} 是${contract}，将以 DSH 插件进程权限运行。${detail}${auditWarning}确认继续安装吗？`
}

export function installedExtensionCatalogItem(item: ArkmeInstalledExtensionView, iconRef?: string): ArkmeExtensionCatalogItem {
  return {
    extension_id: item.extensionId,
    name: item.manifest.name,
    description: item.manifest.description,
    visibility: 'private',
    version: item.installedVersion,
    manifest: item.manifest,
    ...(iconRef === undefined ? {} : { icon_ref: iconRef }),
  }
}

export function mergeInstalledExtensionCatalogItem(
  item: ArkmeInstalledExtensionView,
  remote?: ArkmeExtensionCatalogItem,
  iconRef?: string,
): ArkmeExtensionCatalogItem {
  const local = installedExtensionCatalogItem(item, iconRef)
  if (remote === undefined) return local
  return {
    ...local,
    ...remote,
    extension_id: item.extensionId,
    name: remote.name.trim() === '' ? local.name : remote.name,
    description: remote.description.trim() === '' ? local.description : remote.description,
    version: item.installedVersion,
    manifest: item.manifest,
    ...(remote.icon_ref === undefined && iconRef !== undefined ? { icon_ref: iconRef } : {}),
  }
}

export function extensionEnabledLabel(item: ArkmeInstalledExtensionView): string {
  if (!item.enabled) return item.active || item.restartRequired ? '已关闭，重启后完全停用' : tr('已关闭')
  return item.active ? '已启用' : '已启用，尚未加载'
}

export function extensionEnableUnavailable(
  item: ArkmeInstalledExtensionView | undefined,
  enabled: boolean,
): boolean {
  return enabled && item?.unavailable !== undefined
}

export function normalizedInitialMarketplaceExtensionId(extensionId: string | undefined): string | undefined {
  const normalized = extensionId?.trim()
  return normalized === undefined || normalized === '' ? undefined : normalized
}
