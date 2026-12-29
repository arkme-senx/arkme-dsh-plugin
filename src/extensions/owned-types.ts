import type {
  ArkmeExtensionCatalogItem,
  ArkmeExtensionLatestPublish,
  ArkmeExtensionPreviewItem,
  ArkmeExtensionShare,
  ArkmeExtensionSource,
  ArkmeExtensionVisibility,
  ArkmeMiniAppTopInstallerPreview,
  MiniAppCatalogKind,
  MiniAppPendingCapabilityUpgradeSummary,
  MiniAppPlatformCapability,
  MiniAppRoomSummary,
} from './types.js'

export type ArkmeMyExtensionState = 'cordis' | 'persisted' | 'published'
export type ArkmeMyExtensionWarning = 'cloud-unavailable' | 'cordis-unavailable' | 'profile-entry-invalid'
export type ArkmeExtensionPublishRoute = 'dynamic-cordis-v2' | 'profile-native-v3'
export type ArkmeExtensionPublishArtifactKind = 'dsh-bundle-tgz' | 'dsh-native-package-tgz'

export type ArkmeMyExtensionPublishState =
  | {
      allowed: true
      mode: 'new' | 'version'
      route: ArkmeExtensionPublishRoute
      artifactContractVersion: 2 | 3
      artifactKind: ArkmeExtensionPublishArtifactKind
    }
  | { allowed: false; reason: string }

export interface ArkmeMyExtensionItem {
  ownedRef: string
  name: string
  description: string
  states: ArkmeMyExtensionState[]
  halves: { host: boolean; client: boolean }
  cordis?: { packageCount: number; active: boolean }
  persisted?: { packageName: string; version?: string; active: boolean; artifactContractVersion?: 2 | 3 }
  published?: {
    extensionId: string
    version?: string
    visibility: ArkmeExtensionVisibility
    status?: ArkmeExtensionCatalogItem['status']
    revocationReason?: string
    createdAt?: number
    updatedAt?: number
    latestPublish?: ArkmeExtensionLatestPublish
    artifactKind?: 'dsh-bundle-tgz' | 'dsh-native-package-tgz' | 'arkme-miniapp'
    miniappKind?: MiniAppCatalogKind
    miniappKindSource?: string
    roomSummary?: MiniAppRoomSummary
    iconRef?: string
    previewImages?: ArkmeExtensionPreviewItem[]
    previewRevision?: number
    platformCapabilities?: MiniAppPlatformCapability[]
    pendingCapabilityUpgrades?: string[]
    activeInstallerCount?: number
    topInstallers?: ArkmeMiniAppTopInstallerPreview[]
		source?: ArkmeExtensionSource
		share?: ArkmeExtensionShare
  }
  publish: ArkmeMyExtensionPublishState
}

export interface ArkmeMyExtensionPage {
  items: ArkmeMyExtensionItem[]
  warnings: ArkmeMyExtensionWarning[]
  pendingCapabilityUpgradeSummary?: MiniAppPendingCapabilityUpgradeSummary
}

export interface ArkmeMyExtensionPublishInput {
  ownedRef: string
  extensionId?: string
  name: string
  description: string
  version: string
  visibility: ArkmeExtensionVisibility
  changelog?: string
	githubRepositoryUrl?: string
  clientMutationId: string
}

export interface ArkmePreparedExtensionPublish {
  input: ArkmeMyExtensionPublishInput
  sourceFingerprint: string
  publishRoute: ArkmeExtensionPublishRoute
  artifactContractVersion: 2 | 3
  artifactKind: ArkmeExtensionPublishArtifactKind
  nativeCapabilities?: import('./types.js').ArkmeNativeCapability[]
}
