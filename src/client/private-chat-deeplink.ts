import type { ArkmeAuthSnapshot, ArkmeOpenPrivateChatResult, ArkmeSourceItem } from '../types.js'
import type { ArkmeAuthStoreSnapshot } from './auth-store.js'
import type { ArkmeUiState } from './ui-controller.js'

const PRIVATE_CHAT_USER_HASH = /^#\/arkme\/chat\/user\/([1-9]\d*)$/

export const PRIVATE_CHAT_DEEPLINK_ERROR_EVENT = 'arkme:private-chat-deeplink-error'

type PrivateChatDeepLinkTarget = Pick<Window, 'addEventListener' | 'removeEventListener'>

export interface ArkmePrivateChatDeepLinkIntent {
	peerUserId: number
}

/** Parse one exact, fragment-only Arkme private-chat deep-link intent. */
export function privateChatIntentFromHash(hash: string): ArkmePrivateChatDeepLinkIntent | undefined {
	const match = PRIVATE_CHAT_USER_HASH.exec(hash)
	if (match?.[1] === undefined) return undefined
	const peerUserId = Number(match[1])
	if (!Number.isSafeInteger(peerUserId) || peerUserId <= 0) return undefined
	return { peerUserId }
}

function authAccountScope(auth: ArkmeAuthSnapshot | undefined): string | undefined {
	if (auth?.status !== 'authenticated') return undefined
	return `${auth.environment ?? ''}:${auth.userId ?? ''}`
}

function clearHashIfMatching(location: Location, history: History, expectedHash: string): void {
	if (location.hash !== expectedHash) return
	history.replaceState(history.state, '', `${location.pathname}${location.search}`)
}

export function formatPrivateChatDeepLinkError(error: unknown): string {
	const detail = error instanceof Error ? error.message.trim() : typeof error === 'string' ? error.trim() : ''
	return detail ? `无法打开私聊：${detail}` : '无法打开与该用户的私聊，请刷新页面重试'
}

export function emitPrivateChatDeepLinkError(error: unknown): void {
	if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return
	window.dispatchEvent(new CustomEvent<string>(PRIVATE_CHAT_DEEPLINK_ERROR_EVENT, {
		detail: formatPrivateChatDeepLinkError(error),
	}))
}

export interface BindPrivateChatDeepLinksOptions {
	location: Location
	history: History
	target: PrivateChatDeepLinkTarget
	authStore: {
		getSnapshot(): ArkmeAuthStoreSnapshot
		subscribe(listener: () => void): () => void
	}
	ui: {
		getSnapshot(): ArkmeUiState
		subscribe(listener: () => void): () => void
		focusSendToSelf(focusComposer?: boolean): void
		activateNotificationSource(source: ArkmeSourceItem, options?: { focusComposer?: boolean }): void
		chatChanged(): void
	}
	chatDirectory: {
		upsert(source: ArkmeSourceItem, sourceKey?: string, options?: { restoreRemoved?: boolean }): void
	}
	openPrivateChat(peerUserId: number, signal: AbortSignal): Promise<ArkmeOpenPrivateChatResult>
	onError?: (error: unknown, intent: ArkmePrivateChatDeepLinkIntent) => void
}

/**
 * Resolve `#/arkme/chat/user/<peerUserId>` deep links only after the workspace is
 * authenticated and has left the initial `login` mode.
 *
 * The URL hash is only cleared once opening succeeds, so login flows, StrictMode /
 * gate remounts, and transient network failures preserve the intent for retry.
 */
export function bindPrivateChatDeepLinks(options: BindPrivateChatDeepLinksOptions): () => void {
	let disposed = false
	let inFlight: { controller: AbortController; accountScope: string; hash: string } | undefined
	let failedAttempt: { accountScope: string; hash: string } | undefined

	const abortInFlight = () => {
		if (inFlight === undefined) return
		const current = inFlight
		inFlight = undefined
		current.controller.abort()
	}

	const tryConsume = () => {
		if (disposed) return
		const auth = options.authStore.getSnapshot().auth
		const accountScope = authAccountScope(auth)
		if (accountScope === undefined || auth === undefined) {
			abortInFlight()
			failedAttempt = undefined
			return
		}
		if (inFlight !== undefined && inFlight.accountScope !== accountScope) {
			abortInFlight()
		}
		if (failedAttempt !== undefined && failedAttempt.accountScope !== accountScope) {
			failedAttempt = undefined
		}
		if (options.ui.getSnapshot().mode === 'login') return

		const currentHash = options.location.hash
		const intent = privateChatIntentFromHash(currentHash)
		if (intent === undefined) {
			abortInFlight()
			failedAttempt = undefined
			return
		}

		if (inFlight !== undefined && inFlight.hash === currentHash && inFlight.accountScope === accountScope) {
			return
		}
		if (failedAttempt !== undefined && failedAttempt.hash === currentHash && failedAttempt.accountScope === accountScope) {
			return
		}

		abortInFlight()
		if (auth.userId !== undefined && auth.userId === intent.peerUserId) {
			clearHashIfMatching(options.location, options.history, currentHash)
			options.ui.focusSendToSelf(true)
			options.ui.chatChanged()
			return
		}

		const controller = new AbortController()
		inFlight = { controller, accountScope, hash: currentHash }
		void options.openPrivateChat(intent.peerUserId, controller.signal)
			.then(result => {
				if (disposed || inFlight?.controller !== controller || controller.signal.aborted) return
				const latestScope = authAccountScope(options.authStore.getSnapshot().auth)
				if (latestScope !== accountScope) {
					inFlight = undefined
					return
				}
				inFlight = undefined
				failedAttempt = undefined
				clearHashIfMatching(options.location, options.history, currentHash)
				options.chatDirectory.upsert(result.source, undefined, { restoreRemoved: true })
				options.ui.activateNotificationSource(result.source, { focusComposer: true })
				options.ui.chatChanged()
			})
			.catch(error => {
				if (disposed || inFlight?.controller !== controller || controller.signal.aborted) return
				inFlight = undefined
				failedAttempt = { accountScope, hash: currentHash }
				if (options.onError !== undefined) {
					options.onError(error, intent)
				} else {
					emitPrivateChatDeepLinkError(error)
					console.warn('[arkme] private chat deep link failed:', error)
				}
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
		abortInFlight()
		options.target.removeEventListener('hashchange', onHashChange)
		stopAuth()
		stopUi()
	}
}
