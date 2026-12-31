import type { MiniAppLaunchTeamHint } from '../miniapp-deeplink.js'
import type { ArkmeAuthSnapshot } from '../types.js'
import type { ArkmeAuthStoreSnapshot } from './auth-store.js'
import { isMiniAppArtifact } from './extension-market-model.js'
import {
	extensionShareIntentFromHash,
	type ArkmeExtensionShareAction,
	type ArkmeExtensionShareIntent,
} from './extension-share-deeplink.js'
import {
	resolveExtensionShareForDeepLink,
	type ExtensionShareDeepLinkTarget,
	type ExtensionSharePresentation,
} from './extension-share-presentation.js'
import {
	TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
	TEAM_AI_MINIAPP_TEST_EXTENSION_ID,
} from './team-ai-miniapp-config.js'
import type { ArkmeMiniAppOpenRequest, ArkmeUiState } from './ui-controller.js'

export const ARKME_DEEPLINK_ERROR_EVENT = 'arkme:deeplink-error'
export const ARKME_MINIAPP_HASH_PREFIX = '#/arkme/miniapp?'
export const ARKME_MINIAPP_HASH_MAX_LEN = 1024
export const ARKME_MINIAPP_HASH_MAX_FIELD_LEN = 256
export const ARKME_MINIAPP_HASH_MAX_PAGE_LEN = 128

const MINIAPP_EXTENSION_ID_RE = /^(?:mp-[0-9a-f]{32}|sys-[a-z0-9-]{1,124})$/
const DESKTOP_SYSTEM_MINIAPP_SLUGS: Readonly<Record<string, string>> = {
	'sys-account-devices': 'account-devices',
	'sys-mail': 'mail',
}
const SHARE_REF_RE = /^extshare_[0-9a-f]{32}$/
const MINIAPP_PAGE_RE = /^[a-zA-Z0-9/_-]{1,128}$/
const TEAM_JOTMO_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/
const POSITIVE_INT_RE = /^[1-9][0-9]{0,14}$/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const SAFE_ROUTE_VALUE_RE = /^[a-zA-Z0-9._:@-]+$/
const FORBIDDEN_RAW_RE = /\\|%25|%2f|%5c|%2e/i
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const PROTO_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const ALLOWED_ROUTE_KEYS = new Set([
	'team_ref',
	'team_jotmo_id',
	'ticket_uid',
	'user_id',
	'task_id',
	'turn_id',
	'conversation_id',
	'tab',
	'subtab',
	'date',
	'source_kind',
])

const ALLOWED_ALERT_SOURCE_KINDS = new Set(['all', 'prompt_input', 'sop_doc'])

const ALLOWED_QUERY_KEYS = new Set([
	'extensionid',
	'shareref',
	'page',
	...ALLOWED_ROUTE_KEYS,
])

const DEFAULT_DEDUPE_WINDOW_MS = 1_500

type DeepLinkEventTarget = Pick<Window, 'addEventListener' | 'removeEventListener'>

export interface ArkmeMiniAppHashIntent {
	kind: 'miniapp-open'
	extensionId: string
	page?: string
	shareRef?: string
	launchParams?: Record<string, string>
	launchTeamHint?: MiniAppLaunchTeamHint
}

export type ArkmeHashDeepLinkIntent =
	| ({ kind: 'extension-share' } & ArkmeExtensionShareIntent)
	| ArkmeMiniAppHashIntent

function isValidIsoCalendarDate(value: string): boolean {
	if (!ISO_DATE_RE.test(value)) return false
	const year = Number(value.slice(0, 4))
	const month = Number(value.slice(5, 7))
	const day = Number(value.slice(8, 10))
	if (month < 1 || month > 12 || day < 1 || day > 31) return false
	const date = new Date(Date.UTC(year, month - 1, day))
	return date.getUTCFullYear() === year
		&& date.getUTCMonth() + 1 === month
		&& date.getUTCDate() === day
}

function decodeStrictComponent(raw: string): string | undefined {
	if (raw.length > ARKME_MINIAPP_HASH_MAX_FIELD_LEN) return undefined
	if (FORBIDDEN_RAW_RE.test(raw) || CONTROL_CHAR_RE.test(raw)) return undefined
	try {
		const decoded = decodeURIComponent(raw)
		if (decoded.length > ARKME_MINIAPP_HASH_MAX_FIELD_LEN) return undefined
		if (CONTROL_CHAR_RE.test(decoded) || decoded.includes('\\')) return undefined
		return decoded
	} catch {
		return undefined
	}
}

function sanitizeMiniAppPage(rawValue: string): string | undefined {
	const cleaned = rawValue.replace(/^\/+/, '')
	if (
		cleaned === ''
		|| cleaned.length > ARKME_MINIAPP_HASH_MAX_PAGE_LEN
		|| cleaned.includes('..')
		|| cleaned.includes('://')
		|| !MINIAPP_PAGE_RE.test(cleaned)
	) return undefined
	return cleaned
}

function canOmitZeroUserId(page: string | undefined, hasTaskLocator: boolean): boolean {
	const lowerPage = page?.toLowerCase()
	return lowerPage === 'alerts' || ((lowerPage === 'task' || !lowerPage) && hasTaskLocator)
}

function resolveMiniAppOpenTarget(
	extensionId: string,
): { extensionId: string } | { systemSlug: string } | undefined {
	if (!extensionId.startsWith('sys-')) return { extensionId }
	const systemSlug = DESKTOP_SYSTEM_MINIAPP_SLUGS[extensionId]
	return systemSlug === undefined ? undefined : { systemSlug }
}

function isValidRouteParam(key: string, value: string): boolean {
	if (value === '' || value.length > 128 || value.includes('..') || value.includes('://')) return false
	if (key === 'team_ref' || key === 'user_id') return POSITIVE_INT_RE.test(value)
	if (key === 'source_kind') return ALLOWED_ALERT_SOURCE_KINDS.has(value)
	if (key === 'team_jotmo_id') return TEAM_JOTMO_ID_RE.test(value)
	if (key === 'date') return isValidIsoCalendarDate(value)
	if (key === 'tab' || key === 'subtab') return value.length <= 64 && SAFE_ROUTE_VALUE_RE.test(value)
	return SAFE_ROUTE_VALUE_RE.test(value)
}

function authAccountScope(auth: ArkmeAuthSnapshot | undefined): string | undefined {
	if (auth?.status !== 'authenticated' || auth.userId === undefined) return undefined
	return `${auth.environment}:${String(auth.userId)}`
}

function expectedEnvForExtensionId(extensionId: string): 'prod' | 'test' | undefined {
	if (extensionId === TEAM_AI_MINIAPP_PROD_EXTENSION_ID) return 'prod'
	if (extensionId === TEAM_AI_MINIAPP_TEST_EXTENSION_ID) return 'test'
	return undefined
}

function environmentFromAccountScope(accountScope: string | undefined): 'prod' | 'test' | undefined {
	if (!accountScope) return undefined
	if (accountScope.startsWith('prod:')) return 'prod'
	if (accountScope.startsWith('test:')) return 'test'
	return undefined
}

/**
 * Parse and strictly validate `#/arkme/miniapp?...` independently on the plugin side
 * so manually typed or tampered hashes cannot bypass Electron shell validation.
 */
export function parseMiniAppHashDeepLink(
	hash: string,
	accountScope?: string,
): ArkmeMiniAppHashIntent | undefined {
	if (hash.length === 0 || hash.length > ARKME_MINIAPP_HASH_MAX_LEN) return undefined
	if (!hash.startsWith(ARKME_MINIAPP_HASH_PREFIX)) return undefined
	if (CONTROL_CHAR_RE.test(hash) || hash.includes('\\')) return undefined
	const rawQuery = hash.slice(ARKME_MINIAPP_HASH_PREFIX.length)
	if (rawQuery === '' || rawQuery.includes('#')) return undefined

	const seenLower = new Set<string>()
	let extensionId: string | undefined
	let shareRef: string | undefined
	let page: string | undefined
	let teamId: number | undefined
	let teamJotmoId: string | undefined
	let rawUserId: string | undefined
	const launchParams: Record<string, string> = {}
	let launchParamCount = 0

	for (const segment of rawQuery.split('&')) {
		if (segment === '') return undefined
		const eqIdx = segment.indexOf('=')
		if (eqIdx <= 0) return undefined
		const key = decodeStrictComponent(segment.slice(0, eqIdx))
		const value = decodeStrictComponent(segment.slice(eqIdx + 1))
		if (key === undefined || value === undefined || key === '') return undefined
		const lowerKey = key.toLowerCase()
		if (PROTO_POLLUTION_KEYS.has(lowerKey) || seenLower.has(lowerKey)) return undefined
		if (!ALLOWED_QUERY_KEYS.has(lowerKey)) return undefined
		seenLower.add(lowerKey)

		if (lowerKey === 'extensionid') {
			if (key !== 'extensionId' || !MINIAPP_EXTENSION_ID_RE.test(value)) return undefined
			extensionId = value
			continue
		}
		if (lowerKey === 'shareref') {
			if (key !== 'shareRef' || !SHARE_REF_RE.test(value)) return undefined
			shareRef = value
			continue
		}
		if (lowerKey === 'page') {
			if (key !== 'page') return undefined
			const safePage = sanitizeMiniAppPage(value)
			if (safePage === undefined) return undefined
			page = safePage
			continue
		}
		if (key === 'user_id') {
			rawUserId = value
			continue
		}
		if (key !== lowerKey || !ALLOWED_ROUTE_KEYS.has(key) || !isValidRouteParam(key, value)) {
			return undefined
		}
		if (key === 'team_ref') {
			const parsedTeamId = Number(value)
			if (!Number.isSafeInteger(parsedTeamId) || parsedTeamId <= 0) return undefined
			teamId = parsedTeamId
			continue
		}
		if (key === 'team_jotmo_id') {
			teamJotmoId = value
			continue
		}
		launchParams[key] = value
		launchParamCount += 1
	}

	if (rawUserId !== undefined) {
		const hasTaskLocator = Boolean(launchParams.ticket_uid || launchParams.task_id || launchParams.conversation_id)
		if (rawUserId === '0' && canOmitZeroUserId(page, hasTaskLocator)) {
			// Contract: explicit user_id=0 means all-team alerts or server-resolved task owner; omit it.
		} else if (!isValidRouteParam('user_id', rawUserId)) {
			return undefined
		} else {
			launchParams.user_id = rawUserId
			launchParamCount += 1
		}
	}

	if (extensionId === undefined) return undefined
	const expectedEnv = expectedEnvForExtensionId(extensionId)
	const currentEnv = environmentFromAccountScope(accountScope)
	if (expectedEnv !== undefined && currentEnv !== undefined && expectedEnv !== currentEnv) {
		return undefined
	}

	if (page !== undefined) {
		launchParams.page = page
		launchParamCount += 1
	}
	const launchTeamHint: MiniAppLaunchTeamHint | undefined = teamId === undefined && teamJotmoId === undefined
		? undefined
		: {
				...(teamId === undefined ? {} : { teamId }),
				...(teamJotmoId === undefined ? {} : { teamJotmoId }),
				...(currentEnv === undefined ? {} : { expectedEnvironment: currentEnv }),
			}

	return {
		kind: 'miniapp-open',
		extensionId,
		...(page === undefined ? {} : { page }),
		...(shareRef === undefined ? {} : { shareRef }),
		...(launchParamCount === 0 ? {} : { launchParams }),
		...(launchTeamHint === undefined ? {} : { launchTeamHint }),
	}
}

export function parseArkmeHashDeepLink(
	hash: string,
	accountScope?: string,
): ArkmeHashDeepLinkIntent | undefined {
	const shareIntent = extensionShareIntentFromHash(hash)
	if (shareIntent !== undefined) {
		return { kind: 'extension-share', ...shareIntent }
	}
	return parseMiniAppHashDeepLink(hash, accountScope)
}

function canonicalIntentKey(intent: ArkmeHashDeepLinkIntent): string {
	if (intent.kind === 'extension-share') {
		return `share:${intent.shareRef}:${intent.action ?? ''}`
	}
	const lpKeys = intent.launchParams === undefined ? [] : Object.keys(intent.launchParams).sort()
	const lp = lpKeys.map(key => `${key}=${intent.launchParams?.[key] ?? ''}`).join('&')
	const team = `${intent.launchTeamHint?.teamId ?? ''}:${intent.launchTeamHint?.teamJotmoId ?? ''}`
	return `miniapp:${intent.extensionId}:${intent.shareRef ?? ''}:${intent.page ?? ''}:${team}:${lp}`
}

function clearHashIfMatching(location: Location, history: History, expectedHash: string): void {
	if (location.hash !== expectedHash) return
	history.replaceState(history.state, '', `${location.pathname}${location.search}`)
}

export function formatArkmeDeepLinkError(error: unknown): string {
	const detail = error instanceof Error ? error.message.trim() : typeof error === 'string' ? error.trim() : ''
	return detail ? `无法打开链接：${detail}` : '无法打开该链接，请稍后重试'
}

export function emitArkmeDeepLinkError(error: unknown): void {
	if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return
	window.dispatchEvent(new CustomEvent<string>(ARKME_DEEPLINK_ERROR_EVENT, {
		detail: formatArkmeDeepLinkError(error),
	}))
}

export interface BindArkmeDeepLinksOptions {
	location: Location
	history: History
	target: DeepLinkEventTarget
	authStore: {
		getSnapshot(): ArkmeAuthStoreSnapshot
		subscribe(listener: () => void): () => void
	}
	ui: {
		getSnapshot(): ArkmeUiState
		subscribe(listener: () => void): () => void
		openExtensionShare(
			shareRef: string,
			action?: ArkmeExtensionShareAction,
			preloadedPresentation?: ExtensionSharePresentation,
		): void
		openMiniApp(request: ArkmeMiniAppOpenRequest): void
	}
	resolveSharePresentation?(shareRef: string, signal?: AbortSignal): Promise<ExtensionShareDeepLinkTarget>
	now?(): number
	dedupeWindowMs?: number
	onError?(error: unknown, intent: ArkmeHashDeepLinkIntent): void
}

/**
 * Single unified consumer for both `#/arkme/extensions/share/<shareRef>[/action]`
 * and `#/arkme/miniapp?...` desktop deep links.
 *
 * Guarantees:
 * - Waits until the account is authenticated and UI has left `login` mode.
 * - Keeps only the newest pending intent and aborts superseded async resolutions.
 * - Clears only the exact hash it successfully delivered (never wipes a newer hash).
 * - Invalidates and clears any hash claimed by a previous account on logout or switch.
 * - Deduplicates repeated identical intents within the same account session window.
 * - Discards stale async results after account switch, logout, or newer hash writes.
 */
export function bindArkmeDeepLinks(options: BindArkmeDeepLinksOptions): () => void {
	const resolveShare = options.resolveSharePresentation ?? resolveExtensionShareForDeepLink
	const now = options.now ?? (() => Date.now())
	const dedupeWindowMs = options.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS

	let disposed = false
	let inFlight: { controller: AbortController; accountScope: string; hash: string; canonicalKey: string } | undefined
	let failedAttempt: { accountScope: string; hash: string } | undefined
	let lastConsumed: { accountScope: string; canonicalKey: string; atMs: number } | undefined

	const abortInFlight = (invalidateHash = false) => {
		if (inFlight === undefined) return
		const current = inFlight
		inFlight = undefined
		current.controller.abort()
		if (invalidateHash) {
			clearHashIfMatching(options.location, options.history, current.hash)
		}
	}

	const clearClaimedStateForScopeChange = (latestScope: string | undefined) => {
		if (inFlight !== undefined && inFlight.accountScope !== latestScope) {
			abortInFlight(true)
		}
		if (failedAttempt !== undefined && failedAttempt.accountScope !== latestScope) {
			const previousHash = failedAttempt.hash
			failedAttempt = undefined
			clearHashIfMatching(options.location, options.history, previousHash)
		}
		if (lastConsumed !== undefined && lastConsumed.accountScope !== latestScope) {
			lastConsumed = undefined
		}
	}

	const isDuplicate = (accountScope: string, canonicalKey: string): boolean => {
		if (lastConsumed === undefined) return false
		if (lastConsumed.accountScope !== accountScope || lastConsumed.canonicalKey !== canonicalKey) return false
		return now() - lastConsumed.atMs < dedupeWindowMs
	}

	const reportError = (error: unknown, intent: ArkmeHashDeepLinkIntent) => {
		if (options.onError !== undefined) {
			options.onError(error, intent)
		} else {
			emitArkmeDeepLinkError(error)
			console.warn('[arkme] deep link failed:', error)
		}
	}

	const tryConsume = () => {
		if (disposed) return
		const auth = options.authStore.getSnapshot().auth
		const accountScope = authAccountScope(auth)
		clearClaimedStateForScopeChange(accountScope)
		if (accountScope === undefined) {
			return
		}
		if (options.ui.getSnapshot().mode === 'login') return

		const currentHash = options.location.hash
		if (currentHash === '') {
			abortInFlight()
			failedAttempt = undefined
			return
		}
		const intent = parseArkmeHashDeepLink(currentHash, accountScope)
		if (intent === undefined) {
			abortInFlight()
			failedAttempt = undefined
			return
		}

		const canonicalKey = canonicalIntentKey(intent)
		if (inFlight !== undefined && inFlight.hash === currentHash && inFlight.accountScope === accountScope) {
			return
		}
		if (failedAttempt !== undefined && failedAttempt.hash === currentHash && failedAttempt.accountScope === accountScope) {
			return
		}

		abortInFlight()

		if (isDuplicate(accountScope, canonicalKey)) {
			clearHashIfMatching(options.location, options.history, currentHash)
			return
		}

		if (intent.kind === 'miniapp-open') {
			const openTarget = resolveMiniAppOpenTarget(intent.extensionId)
			if (openTarget === undefined) {
				failedAttempt = { accountScope, hash: currentHash }
				reportError(new Error('当前桌面端暂不支持打开该系统小程序'), intent)
				return
			}
			clearHashIfMatching(options.location, options.history, currentHash)
			lastConsumed = { accountScope, canonicalKey, atMs: now() }
			options.ui.openMiniApp({
				...openTarget,
				...(intent.shareRef === undefined ? {} : { shareRef: intent.shareRef }),
				launchSource: intent.shareRef === undefined ? 'miniapp_deeplink' : 'share',
				accountKey: accountScope,
				...(intent.launchParams === undefined ? {} : { launchParams: { ...intent.launchParams } }),
				...(intent.launchTeamHint === undefined ? {} : { launchTeamHint: { ...intent.launchTeamHint } }),
			})
			return
		}

		if (intent.action !== undefined) {
			clearHashIfMatching(options.location, options.history, currentHash)
			lastConsumed = { accountScope, canonicalKey, atMs: now() }
			options.ui.openExtensionShare(intent.shareRef, intent.action)
			return
		}

		const controller = new AbortController()
		inFlight = { controller, accountScope, hash: currentHash, canonicalKey }
		void resolveShare(intent.shareRef, controller.signal)
			.then(presentation => {
				if (disposed || inFlight?.controller !== controller || controller.signal.aborted) return
				const latestScope = authAccountScope(options.authStore.getSnapshot().auth)
				if (latestScope !== accountScope) {
					inFlight = undefined
					clearHashIfMatching(options.location, options.history, currentHash)
					return
				}
				if (options.location.hash !== currentHash || options.ui.getSnapshot().mode === 'login') {
					inFlight = undefined
					return
				}
				inFlight = undefined
				if (isDuplicate(accountScope, canonicalKey)) {
					clearHashIfMatching(options.location, options.history, currentHash)
					return
				}
				const miniAppExtensionId = presentation.kind === 'miniapp'
					? presentation.extensionId
					: presentation.kind === 'catalog' && isMiniAppArtifact(presentation.detail)
						? presentation.detail.extension_id
						: undefined
				if (miniAppExtensionId !== undefined) {
					const extEnv = expectedEnvForExtensionId(miniAppExtensionId)
					const currentEnv = environmentFromAccountScope(accountScope)
					if (extEnv !== undefined && currentEnv !== undefined && extEnv !== currentEnv) {
						failedAttempt = { accountScope, hash: currentHash }
						reportError(new Error('该小程序链接所属环境与当前登录账号不一致'), intent)
						return
					}
					const openTarget = resolveMiniAppOpenTarget(miniAppExtensionId)
					if (openTarget === undefined) {
						failedAttempt = { accountScope, hash: currentHash }
						reportError(new Error('当前桌面端暂不支持打开该系统小程序'), intent)
						return
					}
					failedAttempt = undefined
					clearHashIfMatching(options.location, options.history, currentHash)
					lastConsumed = { accountScope, canonicalKey, atMs: now() }
					options.ui.openMiniApp({
						...openTarget,
						shareRef: intent.shareRef,
						launchSource: 'share',
						accountKey: accountScope,
					})
					return
				}
				failedAttempt = undefined
				clearHashIfMatching(options.location, options.history, currentHash)
				lastConsumed = { accountScope, canonicalKey, atMs: now() }
				options.ui.openExtensionShare(
					intent.shareRef,
					undefined,
					presentation.kind === 'miniapp' ? undefined : presentation,
				)
			})
			.catch(error => {
				if (disposed || inFlight?.controller !== controller || controller.signal.aborted) return
				const latestScope = authAccountScope(options.authStore.getSnapshot().auth)
				inFlight = undefined
				if (latestScope !== accountScope) {
					clearHashIfMatching(options.location, options.history, currentHash)
					return
				}
				if (options.location.hash !== currentHash || options.ui.getSnapshot().mode === 'login') {
					return
				}
				failedAttempt = { accountScope, hash: currentHash }
				reportError(error, intent)
			})
	}

	const onHashChange = () => {
		failedAttempt = undefined
		tryConsume()
	}

	options.target.addEventListener('hashchange', onHashChange)
	const stopAuth = options.authStore.subscribe(tryConsume)
	const stopUi = options.ui.subscribe(tryConsume)
	tryConsume()

	return () => {
		disposed = true
		clearClaimedStateForScopeChange(authAccountScope(options.authStore.getSnapshot().auth))
		abortInFlight()
		options.target.removeEventListener('hashchange', onHashChange)
		stopAuth()
		stopUi()
	}
}
