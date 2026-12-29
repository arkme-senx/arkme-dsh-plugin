import type { ArkmeExtensionCatalogItem, ArkmeSharedExtensionDetail } from '../extensions/types.js'
import { callArkme } from './api.js'
import { isMiniAppArtifact } from './extension-market-model.js'

type ExtensionShareCaller = <T>(
	operation: 'extensions.share.resolve' | 'extensions.share.detail' | 'extensions.share.resolve-target' | 'extensions.catalog.detail',
	params: Record<string, unknown>,
	signal?: AbortSignal,
) => Promise<T>

export type ExtensionSharePresentation =
	| { kind: 'catalog'; detail: ArkmeExtensionCatalogItem }
	| { kind: 'readonly'; detail: ArkmeSharedExtensionDetail }

export type ExtensionShareDeepLinkTarget =
	| { kind: 'miniapp'; extensionId: string; artifactKind?: string }
	| ExtensionSharePresentation

/**
 * Prefer the authenticated marketplace identity so Arkme can reuse its normal detail modal.
 * The public read-only projection remains a compatibility fallback for private shares and old services.
 */
export async function resolveExtensionSharePresentation(
	shareRef: string,
	signal?: AbortSignal,
	caller: ExtensionShareCaller = callArkme,
): Promise<ExtensionSharePresentation> {
	try {
		return {
			kind: 'catalog',
			detail: await caller<ArkmeExtensionCatalogItem>('extensions.share.resolve', { shareRef }, signal),
		}
	} catch (caught) {
		if (signal?.aborted === true || (caught as Error).name === 'AbortError') throw caught
		return {
			kind: 'readonly',
			detail: await caller<ArkmeSharedExtensionDetail>('extensions.share.detail', { shareRef }, signal),
		}
	}
}

/**
 * Resolve an incoming desktop share link without losing authorized private MiniApp targets
 * to the public catalog lookup, and without forcing a duplicate share resolution in the marketplace UI.
 */
export async function resolveExtensionShareForDeepLink(
	shareRef: string,
	signal?: AbortSignal,
	caller: ExtensionShareCaller = callArkme,
): Promise<ExtensionShareDeepLinkTarget> {
	try {
		const target = await caller<{ extension_id: string; artifact_kind?: string }>(
			'extensions.share.resolve-target',
			{ shareRef },
			signal,
		)
		if (isMiniAppArtifact(target)) {
			const artifactKind = typeof target.artifact_kind === 'string' && target.artifact_kind.trim() !== ''
				? target.artifact_kind.trim()
				: undefined
			return {
				kind: 'miniapp',
				extensionId: target.extension_id,
				...(artifactKind === undefined ? {} : { artifactKind }),
			}
		}
		try {
			return {
				kind: 'catalog',
				detail: await caller<ArkmeExtensionCatalogItem>(
					'extensions.catalog.detail',
					{ extensionId: target.extension_id },
					signal,
				),
			}
		} catch (detailError) {
			if (signal?.aborted === true || (detailError as Error).name === 'AbortError') throw detailError
			return {
				kind: 'readonly',
				detail: await caller<ArkmeSharedExtensionDetail>('extensions.share.detail', { shareRef }, signal),
			}
		}
	} catch (caught) {
		if (signal?.aborted === true || (caught as Error).name === 'AbortError') throw caught
		return {
			kind: 'readonly',
			detail: await caller<ArkmeSharedExtensionDetail>('extensions.share.detail', { shareRef }, signal),
		}
	}
}
