import { describe, expect, it, vi } from 'vitest'
import type { ArkmeOpenPrivateChatResult, ArkmeSourceItem } from '../src/types.js'
import { ArkmeAuthStore } from '../src/client/auth-store.js'
import {
	bindPrivateChatDeepLinks,
	formatPrivateChatDeepLinkError,
	privateChatIntentFromHash,
} from '../src/client/private-chat-deeplink.js'
import { ArkmeUiController } from '../src/client/ui-controller.js'

function makePrivateSource(peerUserId: number, displayName = `成员 ${peerUserId}`): ArkmeSourceItem {
	return {
		sourceRef: `source_ref_${peerUserId}`,
		sourceKey: `private_chat:${peerUserId}`,
		peerUserId,
		kind: 'private_chat',
		displayName,
		activeAtMillis: 1700000000000,
		unreadCount: 0,
	}
}

function createFakeLocationHistory(initialHash: string, pathname = '/', search = '') {
	const location = { hash: initialHash, pathname, search } as Location
	const replaceState = vi.fn((_state: unknown, _unused: string, _url?: string | URL | null) => {
		location.hash = ''
	})
	const history = { state: { from: 'team-ai-activity' }, replaceState } as unknown as History
	return { location, history, replaceState }
}

describe('private chat web deep link', () => {
	it('parses only exact positive safe-integer user fragments', () => {
		expect(privateChatIntentFromHash('#/arkme/chat/user/22')).toEqual({ peerUserId: 22 })
		expect(privateChatIntentFromHash('#/arkme/chat/user/1')).toEqual({ peerUserId: 1 })
		expect(privateChatIntentFromHash('#/arkme/chat/user/0')).toBeUndefined()
		expect(privateChatIntentFromHash('#/arkme/chat/user/012')).toBeUndefined()
		expect(privateChatIntentFromHash('#/arkme/chat/user/-5')).toBeUndefined()
		expect(privateChatIntentFromHash('#/arkme/chat/user/22?name=foo')).toBeUndefined()
		expect(privateChatIntentFromHash('#/arkme/chat/user/22/extra')).toBeUndefined()
		expect(privateChatIntentFromHash('#/arkme/chat/user/9007199254740993')).toBeUndefined()
		expect(privateChatIntentFromHash('#/arkme/extensions/share/extshare_0123456789abcdef0123456789abcdef')).toBeUndefined()
	})

	it('keeps hash intact across login and until open succeeds, deduplicates subscriptions, and focuses composer', async () => {
		const target = new EventTarget()
		const { location, history, replaceState } = createFakeLocationHistory('#/arkme/chat/user/22', '/', '?from=board')
		const authStore = new ArkmeAuthStore()
		const ui = new ArkmeUiController()
		const upsert = vi.fn()
		const targetSource = makePrivateSource(22, '神经蛙')
		let resolveOpen!: (value: ArkmeOpenPrivateChatResult) => void
		const openPrivateChat = vi.fn(() => new Promise<ArkmeOpenPrivateChatResult>(resolve => { resolveOpen = resolve }))

		const dispose = bindPrivateChatDeepLinks({
			location,
			history,
			target,
			authStore,
			ui,
			chatDirectory: { upsert },
			openPrivateChat,
		})

		// Unauthenticated: hash must remain intact for post-login handoff.
		expect(location.hash).toBe('#/arkme/chat/user/22')
		expect(openPrivateChat).not.toHaveBeenCalled()

		// Authenticated, but UI is still in initial `login` mode before workspace authChanged runs.
		authStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 11 })
		expect(location.hash).toBe('#/arkme/chat/user/22')
		expect(openPrivateChat).not.toHaveBeenCalled()

		// Workspace completes initial authChanged -> starts openPrivateChat, keeps hash until success.
		ui.authChanged(true, true)
		expect(openPrivateChat).toHaveBeenCalledTimes(1)
		expect(openPrivateChat).toHaveBeenCalledWith(22, expect.any(AbortSignal))
		expect(location.hash).toBe('#/arkme/chat/user/22')
		expect(replaceState).not.toHaveBeenCalled()

		// Repeated UI/auth updates while in flight must NOT fire a duplicate RPC.
		ui.chatChanged()
		expect(openPrivateChat).toHaveBeenCalledTimes(1)

		resolveOpen({ source: targetSource })
		await Promise.resolve()
		await Promise.resolve()

		expect(replaceState).toHaveBeenCalledWith(history.state, '', '/?from=board')
		expect(location.hash).toBe('')
		expect(upsert).toHaveBeenCalledWith(targetSource, undefined, { restoreRemoved: true })
		expect(ui.getSnapshot().mode).toBe('source')
		expect(ui.getSnapshot().selectedSource).toEqual(targetSource)
		expect(ui.getSnapshot().notificationActivationRevision).toBe(1)
		expect(ui.getSnapshot().composerFocusRevision).toBe(1)

		dispose()
	})

	it('atomically clears competing overlays and bumps notificationActivationRevision on private-chat deep link', async () => {
		const target = new EventTarget()
		const { location, history } = createFakeLocationHistory('#/arkme/chat/user/22')
		const authStore = new ArkmeAuthStore()
		authStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 11 })
		const ui = new ArkmeUiController()
		ui.authChanged(true, true)
		ui.openExtensionShare('share-ref', 'author-chat')
		ui.openWebLoginDialog()
		ui.showCalendar()
		const upsert = vi.fn()
		const targetSource = makePrivateSource(22, '神经蛙')
		const openPrivateChat = vi.fn(async (): Promise<ArkmeOpenPrivateChatResult> => ({ source: targetSource }))

		const dispose = bindPrivateChatDeepLinks({
			location, history, target, authStore, ui, chatDirectory: { upsert }, openPrivateChat,
		})
		await Promise.resolve()
		await Promise.resolve()

		expect(upsert).toHaveBeenCalledWith(targetSource, undefined, { restoreRemoved: true })
		expect(ui.getSnapshot()).toMatchObject({
			mode: 'source',
			selectedSource: targetSource,
			notificationActivationRevision: 1,
			composerFocusRevision: 1,
		})
		expect(ui.getSnapshot()).not.toHaveProperty('calendarOpen')
		expect(ui.getSnapshot()).not.toHaveProperty('extensionShareRef')
		expect(ui.getSnapshot()).not.toHaveProperty('webLoginDialogOpen')
		expect(ui.getSnapshot()).not.toHaveProperty('productMode')

		dispose()
	})

	it('preserves hash across unmount/remount while in-flight so StrictMode or gate remounts recover seamlessly', async () => {
		const target = new EventTarget()
		const { location, history } = createFakeLocationHistory('#/arkme/chat/user/22')
		const authStore = new ArkmeAuthStore()
		authStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 11 })
		const ui = new ArkmeUiController()
		ui.authChanged(true, true)
		const upsert = vi.fn()
		const signals: AbortSignal[] = []
		const targetSource = makePrivateSource(22)

		const firstOpen = vi.fn((_peer: number, signal: AbortSignal) => {
			signals.push(signal)
			return new Promise<ArkmeOpenPrivateChatResult>(() => {})
		})
		const disposeFirst = bindPrivateChatDeepLinks({
			location, history, target, authStore, ui, chatDirectory: { upsert }, openPrivateChat: firstOpen,
		})

		// Unmount while request is in flight -> aborts request but leaves hash intact.
		disposeFirst()
		expect(signals[0]?.aborted).toBe(true)
		expect(location.hash).toBe('#/arkme/chat/user/22')

		// Remount immediately picks up the preserved hash and succeeds.
		const secondOpen = vi.fn(async (): Promise<ArkmeOpenPrivateChatResult> => ({ source: targetSource }))
		const disposeSecond = bindPrivateChatDeepLinks({
			location, history, target, authStore, ui, chatDirectory: { upsert }, openPrivateChat: secondOpen,
		})
		await Promise.resolve()
		await Promise.resolve()

		expect(secondOpen).toHaveBeenCalledTimes(1)
		expect(location.hash).toBe('')
		expect(upsert).toHaveBeenCalledWith(targetSource, undefined, { restoreRemoved: true })
		disposeSecond()
	})

	it('focuses send-to-self and clears hash when peerUserId matches the signed-in user', () => {
		const target = new EventTarget()
		const { location, history, replaceState } = createFakeLocationHistory('#/arkme/chat/user/11')
		const authStore = new ArkmeAuthStore()
		authStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 11 })
		const ui = new ArkmeUiController()
		ui.authChanged(true, true)
		const upsert = vi.fn()
		const openPrivateChat = vi.fn()

		const dispose = bindPrivateChatDeepLinks({
			location,
			history,
			target,
			authStore,
			ui,
			chatDirectory: { upsert },
			openPrivateChat,
		})

		expect(openPrivateChat).not.toHaveBeenCalled()
		expect(upsert).not.toHaveBeenCalled()
		expect(replaceState).toHaveBeenCalledTimes(1)
		expect(location.hash).toBe('')
		expect(ui.getSnapshot().mode).toBe('source')
		expect(ui.getSnapshot().selectedSource).toBeUndefined()
		expect(ui.getSnapshot().composerFocusRevision).toBe(1)
		expect(ui.getChatRevision()).toBe(1)

		dispose()
	})

	it('aborts on cross-environment same-userId switch and supersedes on newer hashchange', async () => {
		const target = new EventTarget()
		const { location, history } = createFakeLocationHistory('#/arkme/chat/user/22')
		const authStore = new ArkmeAuthStore()
		authStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 11 })
		const ui = new ArkmeUiController()
		ui.authChanged(true, true)
		const upsert = vi.fn()

		const signals: AbortSignal[] = []
		let resolveFirst!: (value: ArkmeOpenPrivateChatResult) => void
		let resolveSecond!: (value: ArkmeOpenPrivateChatResult) => void
		let callCount = 0
		const openPrivateChat = vi.fn((peerUserId: number, signal: AbortSignal) => {
			signals.push(signal)
			callCount += 1
			if (callCount === 1) return new Promise<ArkmeOpenPrivateChatResult>(resolve => { resolveFirst = resolve })
			if (callCount === 2) return new Promise<ArkmeOpenPrivateChatResult>(resolve => { resolveSecond = resolve })
			return Promise.resolve({ source: makePrivateSource(peerUserId) })
		})

		const dispose = bindPrivateChatDeepLinks({
			location, history, target, authStore, ui, chatDirectory: { upsert }, openPrivateChat,
		})

		// Supersede first request with a second hashchange before first resolves.
		location.hash = '#/arkme/chat/user/33'
		target.dispatchEvent(new Event('hashchange'))
		expect(signals[0]?.aborted).toBe(true)
		expect(signals[1]?.aborted).toBe(false)

		resolveFirst({ source: makePrivateSource(22) })
		await Promise.resolve()
		expect(upsert).not.toHaveBeenCalled()

		// Switch environment with SAME userId (prod:11 -> test:11): must abort #2 and re-trigger #3 in new env.
		authStore.setAuth({ status: 'authenticated', environment: 'test', userId: 11 })
		expect(signals[1]?.aborted).toBe(true)
		resolveSecond({ source: makePrivateSource(33, 'stale-prod') })
		await Promise.resolve()
		await Promise.resolve()

		expect(openPrivateChat).toHaveBeenCalledTimes(3)
		expect(upsert).toHaveBeenCalledTimes(1)
		expect(upsert).toHaveBeenCalledWith(makePrivateSource(33), undefined, { restoreRemoved: true })
		expect(location.hash).toBe('')

		dispose()
	})

	it('preserves hash on error without spin-looping, reports error, and retries cleanly on hashchange', async () => {
		const target = new EventTarget()
		const { location, history } = createFakeLocationHistory('#/arkme/chat/user/44')
		const authStore = new ArkmeAuthStore()
		authStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 11 })
		const ui = new ArkmeUiController()
		ui.authChanged(true, true)
		const upsert = vi.fn()
		const onError = vi.fn()

		let shouldFail = true
		const openPrivateChat = vi.fn(async (peerUserId: number): Promise<ArkmeOpenPrivateChatResult> => {
			if (shouldFail) throw new Error('network timeout')
			return { source: makePrivateSource(peerUserId) }
		})

		const dispose = bindPrivateChatDeepLinks({
			location, history, target, authStore, ui, chatDirectory: { upsert }, openPrivateChat, onError,
		})
		await Promise.resolve()
		await Promise.resolve()

		expect(onError).toHaveBeenCalledTimes(1)
		expect(formatPrivateChatDeepLinkError(new Error('network timeout'))).toBe('无法打开私聊：network timeout')
		expect(formatPrivateChatDeepLinkError(null)).toBe('无法打开与该用户的私聊，请刷新页面重试')
		// Hash stays preserved so a reload can retry.
		expect(location.hash).toBe('#/arkme/chat/user/44')
		// Subsequent unrelated UI updates must not spin-loop failing RPCs.
		ui.chatChanged()
		expect(openPrivateChat).toHaveBeenCalledTimes(1)

		// User retries via hashchange -> succeeds and clears hash.
		shouldFail = false
		target.dispatchEvent(new Event('hashchange'))
		await Promise.resolve()
		await Promise.resolve()

		expect(openPrivateChat).toHaveBeenCalledTimes(2)
		expect(upsert).toHaveBeenCalledWith(makePrivateSource(44), undefined, { restoreRemoved: true })
		expect(location.hash).toBe('')

		dispose()
	})
})
