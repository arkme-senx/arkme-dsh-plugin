import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeExtensionCatalogItem, ArkmeSharedExtensionDetail } from '../../src/extensions/types.js'
import type { ArkmeAuthStoreSnapshot } from '../../src/client/auth-store.js'
import {
	bindArkmeDeepLinks,
	parseArkmeHashDeepLink,
	parseMiniAppHashDeepLink,
} from '../../src/client/arkme-deeplink-consumer.js'
import {
	TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
	TEAM_AI_MINIAPP_TEST_EXTENSION_ID,
} from '../../src/client/team-ai-miniapp-config.js'
import { ArkmeUiController } from '../../src/client/ui-controller.js'
import type {
	ExtensionShareDeepLinkTarget,
} from '../../src/client/extension-share-presentation.js'
import { buildMiniAppWindowKey, openMiniAppInWindowOrFallback } from '../../src/client/miniapp-window.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import * as apiModule from '../../src/client/api.js'

const SHARE_REF = 'extshare_0123456789abcdef0123456789abcdef'
const OTHER_SHARE_REF = 'extshare_fedcba9876543210fedcba9876543210'
const MINIAPP_ID = 'mp-0123456789abcdef0123456789abcdef'

function createDeferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (reason?: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

function createFakeAuthStore(initial: ArkmeAuthStoreSnapshot['auth']) {
	let snapshot: ArkmeAuthStoreSnapshot = { auth: initial, ready: true, loading: false } as ArkmeAuthStoreSnapshot
	const listeners = new Set<() => void>()
	return {
		getSnapshot: () => snapshot,
		subscribe: (listener: () => void) => {
			listeners.add(listener)
			return () => { listeners.delete(listener) }
		},
		setAuth: (next: ArkmeAuthStoreSnapshot['auth']) => {
			snapshot = { ...snapshot, auth: next }
			for (const listener of listeners) listener()
		},
	}
}

function createFakeLocationHistory(initialHash: string) {
	const location = {
		hash: initialHash,
		pathname: '/',
		search: '?profile=desktop',
	} as Location
	const replaceState = vi.fn((_state: unknown, _unused: string, url?: string | URL | null) => {
		const next = typeof url === 'string' ? url : ''
		const hashIdx = next.indexOf('#')
		location.hash = hashIdx >= 0 ? next.slice(hashIdx) : ''
	})
	const history = { state: { from: 'desktop' }, replaceState } as unknown as History
	return { location, history, replaceState }
}

function catalogMiniApp(extensionId = MINIAPP_ID): ArkmeExtensionCatalogItem {
	return {
		extension_id: extensionId,
		name: '测试小程序',
		description: 'desc',
		visibility: 'private',
		artifact_kind: 'arkme-miniapp',
		rating_summary: { average: 0, count: 0, histogram: [0, 0, 0, 0, 0] },
	}
}

function catalogDesktopExtension(): ArkmeExtensionCatalogItem {
	return {
		extension_id: 'ext-desktop-1',
		name: '桌面插件',
		description: 'desc',
		visibility: 'public',
		artifact_kind: 'dsh-bundle-tgz',
		rating_summary: { average: 0, count: 0, histogram: [0, 0, 0, 0, 0] },
	}
}

function readonlyDetail(): ArkmeSharedExtensionDetail {
	return {
		name: '只读分享',
		description: 'desc',
		visibility: 'private',
		share_scope: 'link_readonly',
		latest_stable_version: '1.0.0',
		preview_images: [],
		rating_summary: { average: 0, count: 0, histogram: [0, 0, 0, 0, 0] },
	}
}

afterEach(() => {
	vi.restoreAllMocks()
	delete (globalThis as { arkmeMiniApp?: unknown }).arkmeMiniApp
})

describe('parseMiniAppHashDeepLink', () => {
	it('parses valid miniapp hash routes and isolates team hints', () => {
		const hash = `#/arkme/miniapp?extensionId=${MINIAPP_ID}&shareRef=${SHARE_REF}&page=reports/daily&team_ref=42&team_jotmo_id=team_alpha&ticket_uid=t-9&date=2026-12-29`
		expect(parseMiniAppHashDeepLink(hash, 'prod:100')).toEqual({
			kind: 'miniapp-open',
			extensionId: MINIAPP_ID,
			shareRef: SHARE_REF,
			page: 'reports/daily',
			launchParams: {
				page: 'reports/daily',
				ticket_uid: 't-9',
				date: '2026-12-29',
			},
			launchTeamHint: {
				teamId: 42,
				teamJotmoId: 'team_alpha',
				expectedEnvironment: 'prod',
			},
		})
	})

	it('rejects tampered, unknown, duplicate, double-encoded, oversized, and cross-env hashes', () => {
		const oversized = `#/arkme/miniapp?extensionId=${MINIAPP_ID}&ticket_uid=${'x'.repeat(1024)}`
		for (const invalid of [
			`#/arkme/miniapp?`,
			`#/arkme/miniapp?extensionId=bad`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&shareRef=bad`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&extensionId=${MINIAPP_ID}`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&extensionid=${MINIAPP_ID}`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&launchParams=evil`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&team_id=1`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&url=https://evil.com`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&__proto__=x`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=..%2Fsecret`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=../secret`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=a%252fb`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=reports%2Fdaily`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&ticket_uid=%ZZ`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&ticket_uid=a\\b`,
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&date=2026-02-31`,
			oversized,
		]) {
			expect(parseMiniAppHashDeepLink(invalid, 'prod:1'), invalid).toBeUndefined()
		}
		expect(parseMiniAppHashDeepLink(`#/arkme/miniapp?extensionId=${TEAM_AI_MINIAPP_PROD_EXTENSION_ID}`, 'test:1')).toBeUndefined()
		expect(parseMiniAppHashDeepLink(`#/arkme/miniapp?extensionId=${TEAM_AI_MINIAPP_TEST_EXTENSION_ID}`, 'prod:1')).toBeUndefined()
		expect(parseArkmeHashDeepLink(`#/arkme/extensions/share/${SHARE_REF}`)).toEqual({
			kind: 'extension-share',
			shareRef: SHARE_REF,
		})
	})
})

describe('bindArkmeDeepLinks unified consumer', () => {
	it('waits for auth & login exit, then resolves arkme-miniapp shareRef and forwards shareRef to openMiniApp', async () => {
		const target = new EventTarget()
		const { location, history, replaceState } = createFakeLocationHistory(`#/arkme/extensions/share/${SHARE_REF}`)
		const authStore = createFakeAuthStore({ status: 'signed_out' } as ArkmeAuthStoreSnapshot['auth'])
		const ui = new ArkmeUiController()
		const resolveSharePresentation = vi.fn<() => Promise<ExtensionSharePresentation>>(async () => ({
			kind: 'catalog',
			detail: catalogMiniApp(),
		}))
		const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')

		const dispose = bindArkmeDeepLinks({
			location,
			history,
			target,
			authStore,
			ui,
			resolveSharePresentation,
		})
		try {
			expect(resolveSharePresentation).not.toHaveBeenCalled()
			expect(location.hash).toBe(`#/arkme/extensions/share/${SHARE_REF}`)

			authStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
			expect(resolveSharePresentation).not.toHaveBeenCalled()

			ui.authChanged(true, true)
			await vi.waitFor(() => {
				expect(openMiniAppSpy).toHaveBeenCalledTimes(1)
			})
			expect(openMiniAppSpy).toHaveBeenCalledWith({
				extensionId: MINIAPP_ID,
				shareRef: SHARE_REF,
				launchSource: 'share',
				accountKey: 'prod:7',
			})
			expect(replaceState).toHaveBeenCalledWith(history.state, '', '/?profile=desktop')
			expect(location.hash).toBe('')
		} finally {
			dispose()
		}
	})

	it('falls back to openExtensionShare for normal desktop extensions and read-only shares', async () => {
		const target = new EventTarget()
		const { location, history } = createFakeLocationHistory(`#/arkme/extensions/share/${SHARE_REF}`)
		const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
		const ui = new ArkmeUiController()
		ui.authChanged(true, true)
		const openShareSpy = vi.spyOn(ui, 'openExtensionShare')
		const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')
		let mode: 'desktop' | 'readonly' = 'desktop'
		const resolveSharePresentation = vi.fn(async (): Promise<ExtensionSharePresentation> => (
			mode === 'desktop'
				? { kind: 'catalog', detail: catalogDesktopExtension() }
				: { kind: 'readonly', detail: readonlyDetail() }
		))

		const dispose = bindArkmeDeepLinks({
			location,
			history,
			target,
			authStore,
			ui,
			resolveSharePresentation,
		})
		try {
			await vi.waitFor(() => {
				expect(openShareSpy).toHaveBeenCalledWith(SHARE_REF, undefined, {
					kind: 'catalog',
					detail: expect.objectContaining({ extension_id: 'ext-desktop-1' }),
				})
			})
			expect(openMiniAppSpy).not.toHaveBeenCalled()

			mode = 'readonly'
			location.hash = `#/arkme/extensions/share/${OTHER_SHARE_REF}`
			target.dispatchEvent(new Event('hashchange'))
			await vi.waitFor(() => {
				expect(openShareSpy).toHaveBeenCalledWith(OTHER_SHARE_REF, undefined, {
					kind: 'readonly',
					detail: expect.objectContaining({ name: '只读分享', share_scope: 'link_readonly' }),
				})
			})
		} finally {
			dispose()
		}
	})

	it('aborts superseded share resolve and never clears a newer hash', async () => {
		const first = createDeferred<ExtensionSharePresentation>()
		const second = createDeferred<ExtensionSharePresentation>()
		const signals: AbortSignal[] = []
		const resolveSharePresentation = vi.fn((shareRef: string, signal?: AbortSignal) => {
			if (signal) signals.push(signal)
			return shareRef === SHARE_REF ? first.promise : second.promise
		})

		const target = new EventTarget()
		const { location, history } = createFakeLocationHistory(`#/arkme/extensions/share/${SHARE_REF}`)
		const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
		const ui = new ArkmeUiController()
		ui.authChanged(true, true)
		const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')

		const dispose = bindArkmeDeepLinks({
			location,
			history,
			target,
			authStore,
			ui,
			resolveSharePresentation,
		})
		try {
			location.hash = `#/arkme/extensions/share/${OTHER_SHARE_REF}`
			target.dispatchEvent(new Event('hashchange'))
			expect(signals[0]?.aborted).toBe(true)

			first.resolve({ kind: 'catalog', detail: catalogMiniApp('mp-11111111111111111111111111111111') })
			await Promise.resolve()
			await Promise.resolve()
			expect(openMiniAppSpy).not.toHaveBeenCalled()
			expect(location.hash).toBe(`#/arkme/extensions/share/${OTHER_SHARE_REF}`)

			second.resolve({ kind: 'catalog', detail: catalogMiniApp('mp-22222222222222222222222222222222') })
			await vi.waitFor(() => {
				expect(openMiniAppSpy).toHaveBeenCalledTimes(1)
			})
			expect(openMiniAppSpy).toHaveBeenCalledWith({
				extensionId: 'mp-22222222222222222222222222222222',
				shareRef: OTHER_SHARE_REF,
				launchSource: 'share',
				accountKey: 'prod:7',
			})
			expect(location.hash).toBe('')
		} finally {
			dispose()
		}
	})

	it('invalidates and clears claimed share hash on logout, account switch, unmount-after-logout, and newer hash race', async () => {
		// Case 1: A logs out while pending, then B logs in -> hash cleared, B does NOT replay A's link.
		{
			const pending = createDeferred<ExtensionShareDeepLinkTarget>()
			let signalSeen: AbortSignal | undefined
			const target = new EventTarget()
			const { location, history } = createFakeLocationHistory(`#/arkme/extensions/share/${SHARE_REF}`)
			const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
			const ui = new ArkmeUiController()
			ui.authChanged(true, true)
			const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')

			const dispose = bindArkmeDeepLinks({
				location,
				history,
				target,
				authStore,
				ui,
				resolveSharePresentation: (_ref, signal) => {
					signalSeen = signal
					return pending.promise
				},
			})
			try {
				authStore.setAuth({ status: 'signed_out' } as ArkmeAuthStoreSnapshot['auth'])
				expect(signalSeen?.aborted).toBe(true)
				expect(location.hash).toBe('')
				authStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 8 } as ArkmeAuthStoreSnapshot['auth'])
				pending.resolve({ kind: 'miniapp', extensionId: MINIAPP_ID, artifactKind: 'arkme-miniapp' })
				await Promise.resolve()
				await Promise.resolve()
				expect(openMiniAppSpy).not.toHaveBeenCalled()
			} finally {
				dispose()
			}
		}

		// Case 2: A switches directly to B while pending -> hash cleared, B does NOT replay A's link.
		{
			const pending = createDeferred<ExtensionShareDeepLinkTarget>()
			const target = new EventTarget()
			const { location, history } = createFakeLocationHistory(`#/arkme/extensions/share/${SHARE_REF}`)
			const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
			const ui = new ArkmeUiController()
			ui.authChanged(true, true)
			const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')

			const dispose = bindArkmeDeepLinks({
				location,
				history,
				target,
				authStore,
				ui,
				resolveSharePresentation: () => pending.promise,
			})
			try {
				authStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 8 } as ArkmeAuthStoreSnapshot['auth'])
				expect(location.hash).toBe('')
				pending.resolve({ kind: 'miniapp', extensionId: MINIAPP_ID, artifactKind: 'arkme-miniapp' })
				await Promise.resolve()
				await Promise.resolve()
				expect(openMiniAppSpy).not.toHaveBeenCalled()
			} finally {
				dispose()
			}
		}

		// Case 3: Browser wrote a new hash before hashchange dispatched -> old async result must be dropped and new hash kept.
		{
			const pending = createDeferred<ExtensionShareDeepLinkTarget>()
			const target = new EventTarget()
			const { location, history } = createFakeLocationHistory(`#/arkme/extensions/share/${SHARE_REF}`)
			const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
			const ui = new ArkmeUiController()
			ui.authChanged(true, true)
			const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')

			const dispose = bindArkmeDeepLinks({
				location,
				history,
				target,
				authStore,
				ui,
				resolveSharePresentation: () => pending.promise,
			})
			try {
				location.hash = `#/arkme/extensions/share/${OTHER_SHARE_REF}`
				pending.resolve({ kind: 'miniapp', extensionId: MINIAPP_ID, artifactKind: 'arkme-miniapp' })
				await Promise.resolve()
				await Promise.resolve()
				expect(openMiniAppSpy).not.toHaveBeenCalled()
				expect(location.hash).toBe(`#/arkme/extensions/share/${OTHER_SHARE_REF}`)
			} finally {
				dispose()
			}
		}

		// Case 4: Private MiniApp share resolved via target (no public catalog detail needed) opens directly with shareRef.
		{
			const target = new EventTarget()
			const { location, history } = createFakeLocationHistory(`#/arkme/extensions/share/${SHARE_REF}`)
			const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
			const ui = new ArkmeUiController()
			ui.authChanged(true, true)
			const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')

			const dispose = bindArkmeDeepLinks({
				location,
				history,
				target,
				authStore,
				ui,
				resolveSharePresentation: async () => ({
					kind: 'miniapp',
					extensionId: MINIAPP_ID,
					artifactKind: 'arkme-miniapp',
				}),
			})
			try {
				await vi.waitFor(() => {
					expect(openMiniAppSpy).toHaveBeenCalledWith({
						extensionId: MINIAPP_ID,
						shareRef: SHARE_REF,
						launchSource: 'share',
						accountKey: 'prod:7',
					})
				})
				expect(location.hash).toBe('')
			} finally {
				dispose()
			}
		}
	})

	it('preserves team alerts source_kind and normalizes user_id=0 only on alerts', () => {
		expect(parseMiniAppHashDeepLink(
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=alerts&user_id=0&source_kind=prompt_input`,
			'prod:7',
		)).toEqual({
			kind: 'miniapp-open',
			extensionId: MINIAPP_ID,
			page: 'alerts',
			launchParams: { page: 'alerts', source_kind: 'prompt_input' },
		})
		expect(parseMiniAppHashDeepLink(
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=member&user_id=0`,
			'prod:7',
		)).toBeUndefined()
		expect(parseMiniAppHashDeepLink(
			`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=alerts&source_kind=bad`,
			'prod:7',
		)).toBeUndefined()
	})

	it('deduplicates repeated intents inside window and allows reopening after window', () => {
		let clock = 10_000
		const target = new EventTarget()
		const { location, history } = createFakeLocationHistory(`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=home`)
		const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
		const ui = new ArkmeUiController()
		ui.authChanged(true, true)
		const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')

		const dispose = bindArkmeDeepLinks({
			location,
			history,
			target,
			authStore,
			ui,
			now: () => clock,
			dedupeWindowMs: 1_500,
		})
		try {
			expect(openMiniAppSpy).toHaveBeenCalledTimes(1)
			expect(location.hash).toBe('')

			clock += 500
			location.hash = `#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=home`
			target.dispatchEvent(new Event('hashchange'))
			expect(openMiniAppSpy).toHaveBeenCalledTimes(1)
			expect(location.hash).toBe('')

			clock += 2_000
			location.hash = `#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=home`
			target.dispatchEvent(new Event('hashchange'))
			expect(openMiniAppSpy).toHaveBeenCalledTimes(2)
		} finally {
			dispose()
		}
	})

	it('preserves hash and reports error on transient share resolution failure', async () => {
		const target = new EventTarget()
		const { location, history } = createFakeLocationHistory(`#/arkme/extensions/share/${SHARE_REF}`)
		const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
		const ui = new ArkmeUiController()
		ui.authChanged(true, true)
		const onError = vi.fn()

		const dispose = bindArkmeDeepLinks({
			location,
			history,
			target,
			authStore,
			ui,
			resolveSharePresentation: async () => {
				throw new Error('network down')
			},
			onError,
		})
		try {
			await vi.waitFor(() => {
				expect(onError).toHaveBeenCalledTimes(1)
			})
			expect(location.hash).toBe(`#/arkme/extensions/share/${SHARE_REF}`)
		} finally {
			dispose()
		}
	})
})

describe('shareRef end-to-end forwarding', () => {
	it('preserves shareRef in ArkmeUiController.openMiniApp and openMiniAppInWindowOrFallback modal and window paths', async () => {
		const ui = new ArkmeUiController()
		ui.openMiniApp({ extensionId: MINIAPP_ID, shareRef: SHARE_REF, launchSource: 'share' })
		expect(ui.getSnapshot().miniAppLaunchRequest?.shareRef).toBe(SHARE_REF)

		const fakeSession = {
			sessionId: 'sess-1',
			sourceKind: 'cloud' as const,
			extensionId: MINIAPP_ID,
			name: '测试小程序',
			version: '1.0.0',
		}
		const callSpy = vi.spyOn(apiModule, 'callArkme').mockResolvedValue(fakeSession)

		// Modal fallback path (no window bridge)
		const modalResult = await openMiniAppInWindowOrFallback({
			extensionId: MINIAPP_ID,
			shareRef: SHARE_REF,
			launchSource: 'share',
			accountKey: 'prod:7',
		})
		expect(modalResult.mode).toBe('modal')
		expect(callSpy).toHaveBeenCalledWith('miniapps.desktop.open', expect.objectContaining({
			extensionId: MINIAPP_ID,
			shareRef: SHARE_REF,
			launchSource: 'share',
		}))

		// Window path: skips pre-open focusExisting when shareRef is present so server verifies shareRef,
		// then hands the verified new session into bridge.open for in-place window replacement (never discarding new shareRef).
		vi.spyOn(arkmeAuthStore, 'getSnapshot').mockReturnValue({
			auth: { status: 'authenticated', environment: 'prod', userId: 7 },
			ready: true,
			loading: false,
		} as ArkmeAuthStoreSnapshot)
		const focusExisting = vi.fn().mockResolvedValue(true)
		const openWindow = vi.fn().mockResolvedValue(true)
		let onClosedCb: ((payload: { accountKey?: string; sessionId?: string }) => void) | undefined
		;(globalThis as { arkmeMiniApp?: unknown }).arkmeMiniApp = {
			version: 1,
			account: vi.fn().mockResolvedValue(true),
			focusExisting,
			open: openWindow,
			context: vi.fn().mockResolvedValue(null),
			active: vi.fn().mockResolvedValue(true),
			visitStarted: vi.fn().mockResolvedValue(true),
			setTitle: vi.fn().mockResolvedValue(true),
			setBounds: vi.fn().mockResolvedValue(true),
			prefillArko: vi.fn().mockResolvedValue(true),
			close: vi.fn().mockResolvedValue(undefined),
			onContextChanged: () => () => {},
			onInvalidated: () => () => {},
			onPrefillArko: () => () => {},
			onClosed: (cb: (payload: { accountKey?: string; sessionId?: string }) => void) => {
				onClosedCb = cb
				return () => {}
			},
		}
		callSpy.mockClear()
		const windowResult = await openMiniAppInWindowOrFallback({
			extensionId: MINIAPP_ID,
			shareRef: SHARE_REF,
			launchSource: 'share',
			accountKey: 'prod:7',
		})
		expect(callSpy).toHaveBeenCalledWith('miniapps.desktop.open', expect.objectContaining({
			extensionId: MINIAPP_ID,
			shareRef: SHARE_REF,
		}))
		expect(focusExisting).not.toHaveBeenCalled()
		expect(openWindow).toHaveBeenCalledWith(expect.objectContaining({
			sessionId: 'sess-1',
			extensionId: MINIAPP_ID,
		}))
		expect(windowResult).toMatchObject({ mode: 'window', reused: false, session: fakeSession })
		expect(onClosedCb).toBeUndefined()
	})

	it('normalizes user_id=0 on task routes, maps sys-account-devices to systemSlug, and isolates/replaces shareRef windows on team completion', async () => {
		// R2-001: user_id=0 allowed/omitted on explicit or inferred task routes with locator; rejected on member or locator-less task.
		expect(
			parseMiniAppHashDeepLink(`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=task&user_id=0&conversation_id=conv-1`, 'prod:7'),
		).toMatchObject({
			extensionId: MINIAPP_ID,
			page: 'task',
			launchParams: { page: 'task', conversation_id: 'conv-1' },
		})
		expect(
			parseMiniAppHashDeepLink(`#/arkme/miniapp?extensionId=${MINIAPP_ID}&user_id=0&ticket_uid=t-9`, 'prod:7'),
		).toMatchObject({
			extensionId: MINIAPP_ID,
			launchParams: { ticket_uid: 't-9' },
		})
		expect(parseMiniAppHashDeepLink(`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=task&user_id=0`, 'prod:7')).toBeUndefined()
		expect(parseMiniAppHashDeepLink(`#/arkme/miniapp?extensionId=${MINIAPP_ID}&page=member&user_id=0`, 'prod:7')).toBeUndefined()

		// R2-003: sys-account-devices routes through systemSlug (both direct and share); unsupported sys-* reports error.
		{
			const target = new EventTarget()
			const { location, history } = createFakeLocationHistory('#/arkme/miniapp?extensionId=sys-account-devices&tab=devices')
			const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
			const ui = new ArkmeUiController()
			ui.authChanged(true, true)
			const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')
			const dispose = bindArkmeDeepLinks({ location, history, target, authStore, ui })
			try {
				expect(openMiniAppSpy).toHaveBeenCalledWith({
					systemSlug: 'account-devices',
					launchSource: 'miniapp_deeplink',
					accountKey: 'prod:7',
					launchParams: { tab: 'devices' },
				})
			} finally {
				dispose()
			}
		}
		{
			const target = new EventTarget()
			const { location, history } = createFakeLocationHistory(`#/arkme/extensions/share/${SHARE_REF}`)
			const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
			const ui = new ArkmeUiController()
			ui.authChanged(true, true)
			const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')
			const dispose = bindArkmeDeepLinks({
				location,
				history,
				target,
				authStore,
				ui,
				resolveSharePresentation: async () => ({ kind: 'miniapp', extensionId: 'sys-account-devices', artifactKind: 'arkme-miniapp' }),
			})
			try {
				await vi.waitFor(() => {
					expect(openMiniAppSpy).toHaveBeenCalledTimes(1)
				})
				expect(openMiniAppSpy).toHaveBeenCalledWith({
					systemSlug: 'account-devices',
					shareRef: SHARE_REF,
					launchSource: 'share',
					accountKey: 'prod:7',
				})
			} finally {
				dispose()
			}
		}
		{
			const target = new EventTarget()
			const { location, history } = createFakeLocationHistory('#/arkme/miniapp?extensionId=sys-unsupported')
			const authStore = createFakeAuthStore({ status: 'authenticated', environment: 'prod', userId: 7 } as ArkmeAuthStoreSnapshot['auth'])
			const ui = new ArkmeUiController()
			ui.authChanged(true, true)
			const openMiniAppSpy = vi.spyOn(ui, 'openMiniApp')
			const onError = vi.fn()
			const dispose = bindArkmeDeepLinks({ location, history, target, authStore, ui, onError })
			try {
				expect(openMiniAppSpy).not.toHaveBeenCalled()
				expect(onError).toHaveBeenCalledTimes(1)
			} finally {
				dispose()
			}
		}

		// R2-002 + R2-006: window keys isolate shareRef vs direct and rotated shareRef; team-enriched share session hands off to bridge.open without focusExisting discard.
		const directKey = buildMiniAppWindowKey('prod:7', { sourceKind: 'cloud', extensionId: MINIAPP_ID })
		const shareKeyA = buildMiniAppWindowKey('prod:7', { sourceKind: 'cloud', extensionId: MINIAPP_ID, shareRef: SHARE_REF })
		const shareKeyB = buildMiniAppWindowKey('prod:7', { sourceKind: 'cloud', extensionId: MINIAPP_ID, shareRef: OTHER_SHARE_REF })
		expect(shareKeyA).not.toBe(directKey)
		expect(shareKeyA).not.toBe(shareKeyB)

		const enrichedSession = {
			sessionId: 'sess-enriched',
			sourceKind: 'cloud' as const,
			extensionId: MINIAPP_ID,
			name: '团队分享小程序',
			version: '1.0.0',
			launchParams: { team_id: '42', team_jotmo_id: 'team_alpha' },
		}
		const callSpy = vi.spyOn(apiModule, 'callArkme').mockResolvedValue(enrichedSession)
		vi.spyOn(arkmeAuthStore, 'getSnapshot').mockReturnValue({
			auth: { status: 'authenticated', environment: 'prod', userId: 7 },
			ready: true,
			loading: false,
		} as ArkmeAuthStoreSnapshot)
		const focusExisting = vi.fn().mockResolvedValue(true)
		const openWindow = vi.fn().mockResolvedValue(true)
		;(globalThis as { arkmeMiniApp?: unknown }).arkmeMiniApp = {
			version: 1,
			account: vi.fn().mockResolvedValue(true),
			focusExisting,
			open: openWindow,
			context: vi.fn().mockResolvedValue(null),
			active: vi.fn().mockResolvedValue(true),
			visitStarted: vi.fn().mockResolvedValue(true),
			setTitle: vi.fn().mockResolvedValue(true),
			setBounds: vi.fn().mockResolvedValue(true),
			prefillArko: vi.fn().mockResolvedValue(true),
			close: vi.fn().mockResolvedValue(undefined),
			onContextChanged: () => () => {},
			onInvalidated: () => () => {},
			onPrefillArko: () => () => {},
			onClosed: () => () => {},
		}
		const res = await openMiniAppInWindowOrFallback({
			extensionId: MINIAPP_ID,
			shareRef: SHARE_REF,
			launchSource: 'share',
			launchTeamHint: { teamId: 42 },
			accountKey: 'prod:7',
		})
		expect(res).toMatchObject({ mode: 'window', reused: false, session: enrichedSession })
		expect(focusExisting).not.toHaveBeenCalled()
		expect(openWindow).toHaveBeenCalledWith(expect.objectContaining({
			sessionId: 'sess-enriched',
			windowKey: buildMiniAppWindowKey('prod:7', {
				sourceKind: 'cloud',
				extensionId: MINIAPP_ID,
				shareRef: SHARE_REF,
				launchParams: { team_id: '42', team_jotmo_id: 'team_alpha' },
				launchTeamHint: { teamId: 42 },
			}),
		}))
		expect(callSpy).toHaveBeenCalledWith('miniapps.desktop.open', expect.objectContaining({ shareRef: SHARE_REF }))
	})
})
