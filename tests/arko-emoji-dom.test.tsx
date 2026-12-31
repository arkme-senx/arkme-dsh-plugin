// @vitest-environment jsdom
import { arkoTimelineMemory } from '../src/client/arko-timeline-memory.js'
import { arkoModelCache } from '../src/client/arko-model-cache.js'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeArkoSurface } from '../src/client/ArkmeArkoSurface.js'
import { ArkmeClientError, callArkme } from '../src/client/api.js'
import { connectArkmeLocale } from '../src/client/locale.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeArkoProfileStore } from '../src/client/arko-profile-store.js'
import { arkmeDefaultEmojis } from '../src/client/arkme-emoji.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore, arkmeSourceComposerDraftKey, serializeArkmeComposerDraft } from '../src/client/composer-draft-store.js'
import { readArkoPendingTurn } from '../src/client/arko-pending-turn-store.js'
import type { ArkmeArkoHistoryItem } from '../src/types.js'
import type { Editor } from '@tiptap/core'
import { ArkmeSdk } from '../src/sdk/index.js'

vi.mock('../src/client/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/api.js')>(), callArkme: vi.fn(),
}))

const emoji = arkmeDefaultEmojis[0]!
const draftKey = arkmeArkoComposerDraftKey(10001)
const result = { sessionId: 88, userMsgId: 1, assistantMsgId: 2, status: 'completed', text: '收到', reasoning: '', createdRecordUids: [] }
let root: Root
let host: HTMLDivElement
let ask: ReturnType<typeof vi.fn>
let history: ArkmeArkoHistoryItem[]

function editor(): HTMLElement { return host.querySelector('[role="textbox"]')! }
function documentEditor(): Editor { return (editor() as HTMLElement & { editor: Editor }).editor }
function button(label: string): HTMLButtonElement {
  return document.querySelector(`button[aria-label="${label}"]`)!
}
async function click(node: HTMLElement) {
  expect(node).not.toBeNull()
  await act(async () => { node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); node.click() })
}
async function mount() { await act(async () => { root.render(<ArkmeArkoSurface />) }) }
function serialized() { return serializeArkmeComposerDraft(arkmeComposerDraftStore.get(draftKey)).text }
function select(start: number, end = start) {
  editor().focus()
  const text = document.createTreeWalker(editor(), NodeFilter.SHOW_TEXT).nextNode() ?? editor()
  const range = document.createRange()
  range.setStart(text, start)
  range.setEnd(text, end)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}
async function chooseEmoji() {
  if (button('选择表情').getAttribute('aria-expanded') !== 'true') await click(button('选择表情'))
  await click(document.querySelector(`[data-arkme-emoji-grid="default"] [data-arkme-emoji-id="${emoji.id}"]`)!)
}
async function capabilities() { await click(button('更多 Arko 操作')); await click([...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find(node => node.textContent === 'Arko 能干什么')!) }
async function send() { await click(host.querySelector('button[aria-label="发送"]')!) }

beforeEach(() => {
 arkoTimelineMemory.clear()
  arkoModelCache.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 16))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  // jsdom supplies DOM selection but has no layout implementation.
  Range.prototype.getBoundingClientRect = () => new DOMRect(20, 100, 1, 21)
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null }) as unknown as DOMRectList
  sessionStorage.clear()
  arkmeComposerDraftStore.clearAccount(10001)
  arkmeComposerDraftStore.clearAccount(20002)
  arkmeArkoProfileStore.activateUser(undefined)
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 10001 })
  ask = vi.fn().mockResolvedValue(result)
  history = []
  const pending=new Map<string,unknown>()
  vi.mocked(callArkme).mockImplementation(async (method, input) => {
    if(method==='arko.pending.read')return [...pending.values()].filter((turn:any)=>input?.expectedUserId===undefined || turn.userId===input.expectedUserId) as never
    if(method==='arko.pending.prepare'){const turn=input?.turn as any;pending.set(turn.clientTurnUid,structuredClone(turn));return {saved:true} as never}
    if(method==='arko.pending.acknowledge'){pending.delete(String(input?.clientTurnUid));return {saved:true} as never}

    if (method === 'arko.ask') { const result=await ask(input);pending.delete(String(input?.clientTurnUid));return result }
    if (method === 'arko.session') return { sessionId: 88 } as never
    if (method === 'arko.messages') return { items: history } as never
    if (method === 'arko.models') return { options: [{ routeKey: 'model-a', displayName: 'Model A', selected: true }, { routeKey: 'model-b', displayName: 'Model B', selected: false }], effectiveRouteKey: 'model-a' } as never
    if (method === 'arko.profile') return { displayName: 'Arko', version: 1 } as never
    if (method === 'user.profile') return { profile: {} } as never
    if (method === 'emoji.recent.list') return [] as never
    if (method === 'emoji.recent.record') return [emoji.id] as never
    throw new Error(`unexpected method: ${method}`)
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  arkmeComposerDraftStore.clearAccount(10001)
  arkmeComposerDraftStore.clearAccount(20002)
  arkmeArkoProfileStore.activateUser(undefined)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('Arko emoji input and send boundary', () => {
  const imageFile = { fileRef: 'arkme-file-v1.11111111-1111-4111-8111-111111111111', fileName: 'test.png', mimeType: 'image/png', size: 128, fileKind: 1 as const }
  async function imageDraft(supported = true) {
    await mount()
    await act(async () => {
      if (supported) {
        const catalog = arkoModelCache.get('test:10001')!
        arkoModelCache.set('test:10001', { ...catalog, options: catalog.options.map(option => ({ ...option,
          imageInput: { protocolVersion: 1, maxImages: 9, maxImageBytes: 1024, maxTotalBytes: 4096, mimeTypes: ['image/png'] } })) })
      }
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
  }

  it('pre-blocks image send on text-only models outside the scroll viewport and sends after switching to a vision model', async () => {
    const visionSpec = { protocolVersion: 1 as const, maxImages: 9, maxImageBytes: 1024, maxTotalBytes: 4096, mimeTypes: ['image/png'] }
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'model-a',
          effectiveRouteKey: 'model-a',
          selectionSource: 'default',
          options: [
            { routeKey: 'model-a', displayName: 'Model A', provider: 'dashscope', description: '', recommended: false, selected: true },
            { routeKey: 'model-b', displayName: 'Model B', provider: 'deepseek', description: '', recommended: true, selected: false, imageInput: visionSpec },
          ],
        } as never
      }
      if (method === 'arko.model.activate' && (input as { routeKey?: string })?.routeKey === 'model-b') {
        return {
          defaultRouteKey: 'model-a',
          effectiveRouteKey: 'model-b',
          selectionSource: 'personal',
          options: [
            { routeKey: 'model-a', displayName: 'Model A', provider: 'dashscope', description: '', recommended: false, selected: false },
            { routeKey: 'model-b', displayName: 'Model B', provider: 'deepseek', description: '', recommended: true, selected: true, imageInput: visionSpec },
          ],
        } as never
      }
      return original(method, input)
    })
    await mount()
    await act(async () => {
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
    const viewport = host.querySelector('[data-arko-message-viewport]')!
    const seat = host.querySelector('[data-arkme-arko-composer-seat]')!
    const errorBar = () => host.querySelector('[data-arkme-arko-error="true"]')
    expect(errorBar()).not.toBeNull()
    expect(viewport.contains(errorBar())).toBe(false)
    expect(seat.contains(errorBar())).toBe(true)
    expect(errorBar()!.compareDocumentPosition(host.querySelector('[data-arkme-arko-composer]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(errorBar()!.textContent).toContain('当前模型的图片能力尚未接通')
    expect(host.querySelector('[data-arkme-arko-switch-model="true"]')?.textContent).toContain('切换支持图片的模型')

    await click(button('关闭错误提示'))
    expect(errorBar()).toBeNull()

    await send()
    expect(ask).not.toHaveBeenCalled()
    expect(host.querySelector('[aria-label="消息图片"]')).toBeNull()
    expect(await readArkoPendingTurn(10001)).toBeUndefined()
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
    expect(errorBar()).not.toBeNull()
    expect(viewport.contains(errorBar())).toBe(false)

    await click(host.querySelector('[data-arkme-arko-switch-model="true"]')!)
    expect(document.querySelector('[data-arkme-model-vision="supported"]')?.textContent).toBe('支持图片')
    expect(document.querySelector('[data-arkme-model-vision="text-only"]')?.textContent).toBe('仅文本')
    await click([...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(node => node.textContent?.includes('Model B'))!)
    expect(errorBar()).toBeNull()
    expect(host.querySelector('[data-arkme-arko-notice="true"]')?.textContent).toContain('已切换到 Model B')
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)

    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: '', imageFileRefs: [imageFile.fileRef] }))
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(0)
  })

  it.each([
    { code: 'arko-images-unavailable', message: '当前模型的图片能力尚未接通', expected: '当前模型的图片能力尚未接通' },
    { code: 'arkme-code-1206', message: '当前模型暂不支持识图', expected: '当前模型暂不支持识图' },
    { code: 'arkme-code-1001', message: '参数错误', expected: '图片发送未通过校验' },
  ])('shows $code outside the scroll viewport with model switch action and lets user resend after switching', async ({ code, message, expected }) => {
    const visionSpec = { protocolVersion: 1 as const, maxImages: 9, maxImageBytes: 1024, maxTotalBytes: 4096, mimeTypes: ['image/png'] }
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'model-a',
          effectiveRouteKey: 'model-a',
          selectionSource: 'default',
          options: [
            { routeKey: 'model-a', displayName: 'Model A', provider: 'deepseek', description: '', recommended: false, selected: true, imageInput: visionSpec },
            { routeKey: 'model-b', displayName: 'Model B', provider: 'deepseek', description: '', recommended: true, selected: false, imageInput: visionSpec },
          ],
        } as never
      }
      if (method === 'arko.model.activate' && (input as { routeKey?: string })?.routeKey === 'model-b') {
        return {
          defaultRouteKey: 'model-a',
          effectiveRouteKey: 'model-b',
          selectionSource: 'personal',
          options: [
            { routeKey: 'model-a', displayName: 'Model A', provider: 'deepseek', description: '', recommended: false, selected: false, imageInput: visionSpec },
            { routeKey: 'model-b', displayName: 'Model B', provider: 'deepseek', description: '', recommended: true, selected: true, imageInput: visionSpec },
          ],
        } as never
      }
      return original(method, input)
    })
    await mount()
    await act(async () => {
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
    ask.mockRejectedValueOnce(new ArkmeClientError({ code, message, retryable: false }))
    await send()

    const viewport = host.querySelector('[data-arko-message-viewport]')!
    const errorBar = host.querySelector('[data-arkme-arko-error="true"]')!
    expect(ask).toHaveBeenCalledTimes(1)
    expect(errorBar).not.toBeNull()
    expect(viewport.contains(errorBar)).toBe(false)
    expect(errorBar.textContent).toContain(expected)
    expect(host.querySelector('[data-arkme-arko-switch-model="true"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="消息图片"]')).toBeNull()
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
    expect(await readArkoPendingTurn(10001)).toBeUndefined()

    await click(host.querySelector('[data-arkme-arko-switch-model="true"]')!)
    await click([...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(node => node.textContent?.includes('Model B'))!)
    expect(host.querySelector('[data-arkme-arko-error="true"]')).toBeNull()

    await send()
    expect(ask).toHaveBeenCalledTimes(2)
    expect(ask.mock.calls[1]![0]).toMatchObject({ text: '', imageFileRefs: [imageFile.fileRef] })
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(0)
  })

  it('delegates waiting_user continuation image sends to Host and hides model switch on continuation rejection', async () => {
    history = [{
      messageId: 11,
      sessionId: 88,
      role: 'assistant',
      text: '请上传截图',
      reasoning: '',
      status: 2,
      createdAtMillis: 1000,
      createdRecordUids: [],
      runUid: 'run-wait-1',
      runStatus: 'waiting_user',
    }]
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'model-a',
          effectiveRouteKey: 'model-a',
          selectionSource: 'default',
          options: [
            { routeKey: 'model-a', displayName: 'Text Model', provider: 'dashscope', description: '', recommended: false, selected: true },
          ],
        } as never
      }
      return original(method, input)
    })
    await mount()
    await act(async () => {
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
    // Continuation must NOT be pre-blocked or show the new-task model warning.
    expect(host.querySelector('[data-arkme-arko-error="true"]')).toBeNull()

    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({
      imageFileRefs: [imageFile.fileRef],
      replyToRunUid: 'run-wait-1',
      replyToAssistantMsgId: 11,
    }))

    // Now simulate continuation rejection (original run does not support images).
    await act(async () => { root.render(null) })
    arkoTimelineMemory.clear()
    await act(async () => {
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
    history = [{
      messageId: 12,
      sessionId: 88,
      role: 'assistant',
      text: '请补充说明',
      reasoning: '',
      status: 2,
      createdAtMillis: 2000,
      createdRecordUids: [],
      runUid: 'run-wait-2',
      runStatus: 'waiting_user',
    }]
    await mount()
    ask.mockRejectedValueOnce(new ArkmeClientError({
      code: 'arko-image-continuation-unavailable',
      message: '当前任务使用的模型不支持图片，图片已保留',
      retryable: false,
    }))
    await send()
    const errorBar = host.querySelector('[data-arkme-arko-error="true"]')!
    expect(errorBar).not.toBeNull()
    expect(errorBar.textContent).toContain('当前任务使用的模型不支持图片')
    expect(host.querySelector('[data-arkme-arko-switch-model="true"]')).toBeNull()
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
  })

  it('refreshes a stale text-only catalog on image send and proceeds when Host now supports images', async () => {
    const visionSpec = { protocolVersion: 1 as const, maxImages: 9, maxImageBytes: 1024, maxTotalBytes: 4096, mimeTypes: ['image/png'] }
    let modelCalls = 0
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.models') {
        modelCalls += 1
        return {
          defaultRouteKey: 'model-a',
          effectiveRouteKey: 'model-a',
          selectionSource: 'default',
          options: [
            modelCalls === 1
              ? { routeKey: 'model-a', displayName: 'Model A', provider: 'deepseek', description: '', recommended: true, selected: true }
              : { routeKey: 'model-a', displayName: 'Model A', provider: 'deepseek', description: '', recommended: true, selected: true, imageInput: visionSpec },
          ],
        } as never
      }
      return original(method, input)
    })
    await mount()
    await act(async () => {
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
    expect(host.querySelector('[data-arkme-arko-error="true"]')).not.toBeNull()

    await send()
    expect(modelCalls).toBeGreaterThanOrEqual(2)
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: '', imageFileRefs: [imageFile.fileRef] }))
    expect(host.querySelector('[data-arkme-arko-error="true"]')).toBeNull()
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(0)
  })

  it('awaits missing model catalog on cold start before creating pending turn or optimistic bubble', async () => {
    let resolveModels!: (value: unknown) => void
    const modelsPromise = new Promise(resolve => { resolveModels = resolve })
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.models') return modelsPromise as never
      return original(method, input)
    })
    await mount()
    await act(async () => {
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
    let sendPromise!: Promise<void>
    await act(async () => {
      const btn = host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!
      sendPromise = Promise.resolve().then(() => { btn.click() })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(ask).not.toHaveBeenCalled()
    expect(host.querySelector('[aria-label="消息图片"]')).toBeNull()
    expect(await readArkoPendingTurn(10001)).toBeUndefined()
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')?.disabled).toBe(true)

    await act(async () => {
      resolveModels({
        defaultRouteKey: 'model-a',
        effectiveRouteKey: 'model-a',
        selectionSource: 'default',
        options: [
          { routeKey: 'model-a', displayName: 'Text Only', provider: 'dashscope', description: '', recommended: true, selected: true },
        ],
      })
      await sendPromise
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(ask).not.toHaveBeenCalled()
    expect(host.querySelector('[aria-label="消息图片"]')).toBeNull()
    expect(await readArkoPendingTurn(10001)).toBeUndefined()
    expect(host.querySelector('[data-arkme-arko-error="true"]')?.textContent).toContain('当前模型的图片能力尚未接通')
  })

  it('cancels preflight image send on unmount so remounting and resending only submits once', async () => {
    const visionSpec = { protocolVersion: 1 as const, maxImages: 9, maxImageBytes: 1024, maxTotalBytes: 4096, mimeTypes: ['image/png'] }
    let resolveModels!: (value: unknown) => void
    const modelsPromise = new Promise(resolve => { resolveModels = resolve })
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.models') return modelsPromise as never
      return original(method, input)
    })
    await mount()
    await act(async () => {
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    // Leave Arko and reopen before the shared model catalog request settles.
    await act(async () => { root.render(null) })
    await mount()
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await act(async () => {
      resolveModels({
        defaultRouteKey: 'model-a',
        effectiveRouteKey: 'model-a',
        selectionSource: 'default',
        options: [
          { routeKey: 'model-a', displayName: 'Vision', provider: 'deepseek', description: '', recommended: true, selected: true, imageInput: visionSpec },
        ],
      })
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ imageFileRefs: [imageFile.fileRef] }))
  })

  it('does not submit an image send after unmounting while the model catalog is still loading', async () => {
    const visionSpec = { protocolVersion: 1 as const, maxImages: 9, maxImageBytes: 1024, maxTotalBytes: 4096, mimeTypes: ['image/png'] }
    let resolveModels!: (value: unknown) => void
    const modelsPromise = new Promise(resolve => { resolveModels = resolve })
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.models') return modelsPromise as never
      return original(method, input)
    })
    await mount()
    await act(async () => {
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await act(async () => { root.render(null) })
    await act(async () => {
      resolveModels({
        defaultRouteKey: 'model-a',
        effectiveRouteKey: 'model-a',
        selectionSource: 'default',
        options: [
          { routeKey: 'model-a', displayName: 'Vision', provider: 'deepseek', description: '', recommended: true, selected: true, imageInput: visionSpec },
        ],
      })
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(ask).not.toHaveBeenCalled()
    expect(await readArkoPendingTurn(10001)).toBeUndefined()
  })

  it('allows waiting_user continuation image sends when the new-task model is unavailable', async () => {
    history = [{
      messageId: 15,
      sessionId: 88,
      role: 'assistant',
      text: '请上传截图',
      reasoning: '',
      status: 2,
      createdAtMillis: 1000,
      createdRecordUids: [],
      runUid: 'run-wait-unavail',
      runStatus: 'waiting_user',
    }]
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'model-a',
          effectiveRouteKey: '',
          selectionSource: 'unavailable',
          options: [],
        } as never
      }
      return original(method, input)
    })
    await mount()
    await act(async () => {
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')?.disabled).toBe(false)
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({
      imageFileRefs: [imageFile.fileRef],
      replyToRunUid: 'run-wait-unavail',
      replyToAssistantMsgId: 15,
    }))

    // New task on the same unavailable catalog stays disabled.
    await act(async () => { root.render(null) })
    arkoTimelineMemory.clear()
    history = []
    await mount()
    await act(async () => {
      arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')?.disabled).toBe(true)
  })

  it('keeps a dismissed waiting_tool notice closed across identical polls and reopens on a new action_uid of the same kind', async () => {
    vi.useFakeTimers()
    try {
      let pollCount = 0
      history = [{
        messageId: 21,
        sessionId: 88,
        role: 'assistant',
        text: '',
        reasoning: '',
        status: 2,
        createdAtMillis: 1000,
        createdRecordUids: [],
        runUid: 'run-tool-1',
        runStatus: 'waiting_tool',
      }]
      const original = vi.mocked(callArkme).getMockImplementation()!
      vi.mocked(callArkme).mockImplementation(async (method, input) => {
        if (method === 'arko.run.status') {
          pollCount += 1
          return {
            runUid: 'run-tool-1',
            status: 'waiting_tool',
            surfaceAssistantMsgId: 21,
            clientAction: pollCount < 4
              ? { kind: 'client.unsupported.same', action_uid: 'act-1' }
              : { kind: 'client.unsupported.same', action_uid: 'act-2' },
          } as never
        }
        return original(method, input)
      })
      await mount()
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(host.querySelector('[data-arkme-arko-notice="true"]')).not.toBeNull()

      await click(button('关闭提示'))
      expect(host.querySelector('[data-arkme-arko-notice="true"]')).toBeNull()

      await act(async () => { await vi.advanceTimersByTimeAsync(2600) })
      expect(pollCount).toBeGreaterThanOrEqual(3)
      expect(host.querySelector('[data-arkme-arko-notice="true"]')).toBeNull()

      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(pollCount).toBeGreaterThanOrEqual(4)
      expect(host.querySelector('[data-arkme-arko-notice="true"]')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a dismissed call_start failure notice closed when the same failed action_uid repeats', async () => {
    vi.useFakeTimers()
    try {
      let pollCount = 0
      history = [{
        messageId: 22,
        sessionId: 88,
        role: 'assistant',
        text: '',
        reasoning: '',
        status: 2,
        createdAtMillis: 1000,
        createdRecordUids: [],
        runUid: 'run-call-1',
        runStatus: 'waiting_tool',
      }]
      const original = vi.mocked(callArkme).getMockImplementation()!
      vi.mocked(callArkme).mockImplementation(async (method, input) => {
        if (method === 'arko.run.status') {
          pollCount += 1
          return {
            runUid: 'run-call-1',
            status: 'waiting_tool',
            surfaceAssistantMsgId: 22,
            clientAction: {
              kind: 'client.call.start.v1',
              action_uid: 'call-act-1',
              tool_call_id: 'tc-1',
              tool_name: 'start_call',
              policy: {},
            },
          } as never
        }
        if (method === 'arko.call.start') return { ok: false, status: 'failed' } as never
        return original(method, input)
      })
      await mount()
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(host.querySelector('[data-arkme-arko-notice="true"]')?.textContent).toContain('发起通话未完成')

      await click(button('关闭提示'))
      expect(host.querySelector('[data-arkme-arko-notice="true"]')).toBeNull()

      await act(async () => { await vi.advanceTimersByTimeAsync(2600) })
      expect(pollCount).toBeGreaterThanOrEqual(3)
      expect(host.querySelector('[data-arkme-arko-notice="true"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders vision labels and dismiss/switch controls in English locale', async () => {
    const stopLocale = connectArkmeLocale({ getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    try {
      const visionSpec = { protocolVersion: 1 as const, maxImages: 9, maxImageBytes: 1024, maxTotalBytes: 4096, mimeTypes: ['image/png'] }
      const original = vi.mocked(callArkme).getMockImplementation()!
      vi.mocked(callArkme).mockImplementation(async (method, input) => {
        if (method === 'arko.models') {
          return {
            defaultRouteKey: 'model-a',
            effectiveRouteKey: 'model-a',
            selectionSource: 'default',
            options: [
              { routeKey: 'model-a', displayName: 'Model A', provider: 'dashscope', description: '', recommended: false, selected: true },
              { routeKey: 'model-b', displayName: 'Model B', provider: 'deepseek', description: '', recommended: true, selected: false, imageInput: visionSpec },
            ],
          } as never
        }
        return original(method, input)
      })
      await mount()
      await act(async () => {
        arkmeComposerDraftStore.appendAttachments(draftKey, [{ localFile: imageFile }])
      })
      expect(host.querySelector('[data-arkme-arko-switch-model="true"]')?.textContent).toBe('Switch to a vision model')
      expect(host.querySelector('[data-arkme-arko-error-dismiss="true"]')?.getAttribute('aria-label')).toBe('Dismiss error')
      await click(host.querySelector('[data-arkme-arko-switch-model="true"]')!)
      expect(document.querySelector('[data-arkme-model-vision="supported"]')?.textContent).toBe('Supports images')
      expect(document.querySelector('[data-arkme-model-vision="text-only"]')?.textContent).toBe('Text only')
    } finally {
      stopLocale()
      connectArkmeLocale({ getLocale: () => ({ active: 'zh' }), subscribe: () => () => {} })()
    }
  })

  it.each(['', '请看这张图'])('clears the visible image draft while awaiting acceptance, text: %s', async text => {
    await imageDraft()
    await act(async () => { arkmeComposerDraftStore.setText(draftKey, text) })
    let accept!: (value: unknown) => void
    ask.mockImplementation(() => new Promise(resolve => { accept = resolve }))
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text, imageFileRefs: [imageFile.fileRef], expectedUserId: 10001 }))
    // Preserve the recovery owner until acceptance without showing the sent content twice.
    expect(serialized()).toBe(text)
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
    expect(host.querySelector('footer [aria-label="待发送附件"]')).toBeNull()
    expect(editor().closest<HTMLElement>('[data-arkme-composer-editor-box]')?.style.display).toBe('none')
    expect(editor().textContent).toBe(text)
    expect(host.querySelector('[aria-label="消息图片"] img')?.getAttribute('alt')).toBe('test.png')
    await act(async () => { accept(result) })
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(0)
    expect(host.querySelector('[aria-label="消息图片"] img')).not.toBeNull()
  })

  it('keeps a newer draft visible and intact when an earlier image request completes', async () => {
    await imageDraft()
    let accept!: (value: unknown) => void
    ask.mockImplementation(() => new Promise(resolve => { accept = resolve }))
    await send()
    await act(async () => { arkmeComposerDraftStore.setText(draftKey, '下一条草稿') })
    expect(editor().textContent).toBe('下一条草稿')
    expect(host.querySelector('footer [aria-label="待发送附件"]')).not.toBeNull()
    await act(async () => { accept(result) })
    expect(serialized()).toBe('下一条草稿')
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
  })

  it('keeps the draft visible until pending persistence succeeds', async () => {
    await imageDraft()
    let persist!: () => void
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.pending.prepare') await new Promise<void>(resolve => { persist = resolve })
      return original(method, input)
    })
    let accept!: (value: unknown) => void
    ask.mockImplementation(() => new Promise(resolve => { accept = resolve }))
    await send()
    expect(ask).not.toHaveBeenCalled()
    expect(host.querySelector('footer [aria-label="待发送附件"]')).not.toBeNull()
    await act(async () => { persist() })
    expect(host.querySelector('footer [aria-label="待发送附件"]')).toBeNull()
    expect(host.querySelector('[aria-label="消息图片"] img')).not.toBeNull()
    await act(async () => { accept(result) })
  })

  it.each([false, true])('preserves text undo and redo after an image send fails, retryable: %s', async retryable => {
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    await imageDraft()
    await act(async () => { documentEditor().commands.insertContent('原始') })
    now += 1000
    await act(async () => { documentEditor().commands.insertContent('修改') })
    expect(serialized()).toBe('原始修改')
    now += 1000
    let reject!: (reason: unknown) => void
    ask.mockImplementation(() => new Promise((_, fail) => { reject = fail }))
    await send()
    now += 1000
    await act(async () => { reject(new ArkmeClientError({ code: 'rejected', message: '发送失败', retryable })) })
    expect(serialized()).toBe('原始修改')
    expect(editor().closest<HTMLElement>('[data-arkme-composer-editor-box]')?.style.display).not.toBe('none')
    await act(async () => { documentEditor().commands.undo() })
    expect(serialized()).toBe('原始')
    await act(async () => { documentEditor().commands.redo() })
    expect(serialized()).toBe('原始修改')
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
  })

  it('preserves an existing redo branch when an image send fails', async () => {
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    await imageDraft()
    await act(async () => { documentEditor().commands.insertContent('原始') })
    now += 1000
    await act(async () => { documentEditor().commands.insertContent('修改') })
    await act(async () => { documentEditor().commands.undo() })
    expect(serialized()).toBe('原始')
    now += 1000
    let reject!: (reason: unknown) => void
    ask.mockImplementation(() => new Promise((_, fail) => { reject = fail }))
    await send()
    now += 1000
    await act(async () => { reject(new ArkmeClientError({ code: 'rejected', message: '发送失败', retryable: false })) })
    await act(async () => { documentEditor().commands.redo() })
    expect(serialized()).toBe('原始修改')
  })

  it('preserves emoji identity and its undo sequence after an image send fails', async () => {
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    await imageDraft()
    await act(async () => { documentEditor().commands.insertContent('原始') })
    now += 1000
    await chooseEmoji()
    const wire = serialized()
    expect(wire).toContain(emoji.token)
    now += 1000
    let reject!: (reason: unknown) => void
    ask.mockImplementation(() => new Promise((_, fail) => { reject = fail }))
    await send()
    now += 1000
    await act(async () => { reject(new ArkmeClientError({ code: 'rejected', message: '发送失败', retryable: false })) })
    expect(serialized()).toBe(wire)
    expect(editor().querySelector('[data-arkme-editable-emoji]')).not.toBeNull()
    await act(async () => { documentEditor().commands.undo() })
    expect(serialized()).toBe('原始')
    expect(arkmeComposerDraftStore.get(draftKey).emojis).toHaveLength(0)
    await act(async () => { documentEditor().commands.redo() })
    expect(serialized()).toBe(wire)
    expect(arkmeComposerDraftStore.get(draftKey).emojis).toHaveLength(1)
  })

  it('retains images on a definitive rejection and removes the unsent optimistic bubble', async () => {
    await imageDraft()
    ask.mockRejectedValueOnce(new ArkmeClientError({ code: 'arko-images-unavailable', message: '图片暂不可用', retryable: false }))
    await send()
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
    expect(host.querySelector('[aria-label="消息图片"]')).toBeNull()
    expect(host.querySelector('footer [aria-label="待发送附件"]')).not.toBeNull()
    expect(await readArkoPendingTurn(10001)).toBeUndefined()
  })

  it('recovers image retry identity across a remount without losing the draft', async () => {
    await imageDraft()
    ask.mockRejectedValueOnce(new ArkmeClientError({ code: 'network', message: '超时', retryable: true }))
    await send()
    const first = ask.mock.calls[0]![0]
    expect((await readArkoPendingTurn(10001))?.images).toEqual([imageFile])
    expect(host.querySelector('footer [aria-label="待发送附件"]')).not.toBeNull()
    await act(async () => { root.render(null) })
    await mount()
    expect(host.querySelector('[aria-label="消息图片"] img')).not.toBeNull()
    await click([...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === '重试确认')!)
    expect(ask.mock.calls[1]![0]).toMatchObject({ clientTurnUid: first.clientTurnUid, imageFileRefs: first.imageFileRefs })
    expect(await readArkoPendingTurn(10001)).toBeUndefined()
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(0)
  })

  it('keeps restored pending-turn bubbles when disk timeline cache resolves after pending read', async () => {
    await imageDraft()
    await act(async () => { arkmeComposerDraftStore.setText(draftKey, '请看这张截图') })
    ask.mockRejectedValueOnce(new ArkmeClientError({ code: 'network', message: '超时', retryable: true }))
    await send()
    await act(async () => { root.render(null) })
    arkoTimelineMemory.clear()

    const original = vi.mocked(callArkme).getMockImplementation()!
    let resolveCache!: (value: unknown) => void
    const cachePromise = new Promise(resolve => { resolveCache = resolve })
    vi.mocked(callArkme).mockImplementation(async (method, input, signal) => {
      if (method === 'arko.timeline.cache' && !(input as { value?: unknown } | undefined)?.value) {
        return await cachePromise as never
      }
      return await original(method, input, signal)
    })

    await mount()
    expect(host.querySelector('[aria-label="消息图片"] img')).not.toBeNull()
    expect(host.textContent).toContain('请看这张截图')

    await act(async () => {
      resolveCache({
        schemaVersion: 1,
        savedAtMillis: Date.now(),
        session: { sessionId: 88 },
        interactions: [],
        messages: [{
          id: 'history:10',
          messageId: 10,
          sessionId: 88,
          role: 'assistant',
          text: '之前那条正常回复',
          status: 'done',
          createdAtMillis: 1_786_000_000_000,
        }],
      })
      await Promise.resolve()
    })

    expect(host.textContent).toContain('之前那条正常回复')
    expect(host.textContent).toContain('请看这张截图')
    expect(host.querySelector('[aria-label="消息图片"] img')).not.toBeNull()
  })

  it('allows discarding a stuck pending image turn to unlock the composer while preserving the draft', async () => {
    await imageDraft()
    await act(async () => { arkmeComposerDraftStore.setText(draftKey, '带图重发文本') })
    ask.mockRejectedValueOnce(new ArkmeClientError({ code: 'network', message: '超时', retryable: true }))
    await send()
    expect(editor().getAttribute('aria-disabled')).toBe('true')
    const discardButton = [...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === '放弃本次发送')!
    expect(discardButton).toBeDefined()
    await click(discardButton)
    expect(await readArkoPendingTurn(10001)).toBeUndefined()
    expect(editor().getAttribute('aria-disabled')).toBe('false')
    expect(host.querySelector('[aria-label="消息图片"]')).toBeNull()
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
    expect(serialized()).toBe('带图重发文本')
    await send()
    expect(ask).toHaveBeenCalledTimes(2)
    expect(ask.mock.calls[1]![0].clientTurnUid).not.toBe(ask.mock.calls[0]![0].clientTurnUid)
  })

  it('restores the text draft when discarding a pending text-only turn', async () => {
    ask.mockRejectedValueOnce(new Error('connection lost'))
    await mount()
    await act(async () => { arkmeComposerDraftStore.setText(draftKey, '待恢复纯文本') })
    await send()
    expect(serialized()).toBe('')
    expect(editor().getAttribute('aria-disabled')).toBe('true')
    const discardButton = [...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === '放弃本次发送')!
    await click(discardButton)
    expect(await readArkoPendingTurn(10001)).toBeUndefined()
    expect(editor().getAttribute('aria-disabled')).toBe('false')
    expect(serialized()).toBe('待恢复纯文本')
  })

  it('stages dropped images in order and reports unsupported files without submitting anything', async () => {
    vi.spyOn(ArkmeSdk.prototype, 'fileCapabilities').mockResolvedValue({ version: 1, maxAttachments: 9, maxImageBytes: 1024, maxFileBytes: 1024 })
    const second = { ...imageFile, fileRef: imageFile.fileRef.replace('11111111', '22222222'), fileName: 'second.png' }
    const stage = vi.spyOn(ArkmeSdk.prototype, 'stageFile').mockResolvedValueOnce(imageFile).mockResolvedValueOnce(second)
    await mount()
    await act(async () => {
      const event = new Event('drop', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [
        new File(['a'], 'test.png', { type: 'image/png' }),
        new File(['bin'], 'archive.bin', { type: 'application/octet-stream' }),
        new File(['b'], 'second.png', { type: 'image/png' }),
      ] } })
      host.querySelector('footer')!.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    })
    expect(stage).toHaveBeenCalledTimes(2)
    const attachments = arkmeComposerDraftStore.get(draftKey).attachments
    expect(attachments.map(item => item.localFile?.fileName)).toEqual(['test.png', undefined, 'second.png'])
    expect(attachments[1]?.preparation).toMatchObject({ state: 'failed', fileName: 'archive.bin' })
    expect(host.querySelector('[aria-label="archive.bin：准备失败，点击重试"]')).not.toBeNull()
    expect(ask).not.toHaveBeenCalled()
  })

  it('stages pasted screenshots locally without submitting the message', async () => {
    vi.spyOn(ArkmeSdk.prototype, 'fileCapabilities').mockResolvedValue({ version: 1, maxAttachments: 9, maxImageBytes: 1024, maxFileBytes: 1024 })
    const stage = vi.spyOn(ArkmeSdk.prototype, 'stageFile').mockResolvedValue(imageFile)
    await mount()
    const file = new File(['synthetic'], 'test.png', { type: 'image/png' })
    await act(async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: { files: [file] } })
      editor().dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    })
    expect(stage).toHaveBeenCalledWith(file, expect.objectContaining({ expectedUserId: 10001 }))
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
    expect(ask).not.toHaveBeenCalled()
  })

  it('does not attach a late staging response after the account changes', async () => {
    vi.spyOn(ArkmeSdk.prototype, 'fileCapabilities').mockResolvedValue({ version: 1, maxAttachments: 9, maxImageBytes: 1024, maxFileBytes: 1024 })
    let finish!: (value: typeof imageFile) => void
    vi.spyOn(ArkmeSdk.prototype, 'stageFile').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await mount()
    await act(async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: { files: [new File(['x'], 'test.png', { type: 'image/png' })] } })
      editor().dispatchEvent(event)
    })
    await act(async () => { arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 }) })
    await act(async () => { finish(imageFile) })
    expect(arkmeComposerDraftStore.get(arkmeArkoComposerDraftKey(20002)).attachments).toHaveLength(0)
    expect(arkmeComposerDraftStore.get(draftKey).attachments.every(item => !item.localFile)).toBe(true)
  })
  it('keeps the recipient row and card geometry stable while focus reveals the shared border', async () => {
    await mount()
    const card = host.querySelector<HTMLElement>('[data-arkme-arko-input-card]')!
    const row = host.querySelector<HTMLElement>('[data-arkme-composer-info-row]')!
    const hint = host.querySelector<HTMLElement>('[data-arkme-composer-destination-hint]')!
    expect(row.nextElementSibling).toBe(card)
    expect(card.classList.contains('arkme-conversation-composer-inner')).toBe(true)
    expect(card.getAttribute('data-arkme-primary-composer')).toBe('true')
    expect(row.style.minHeight).toBe('30px')
    expect(hint.textContent).toBe('💡正在给 Arko 发消息')
    expect(hint.getAttribute('aria-hidden')).toBe('true')
    expect(card.style.borderColor).toBe('transparent')

    await act(async () => { editor().focus() })
    expect(card.getAttribute('data-arkme-composer-focused')).toBe('true')
    expect(card.style.borderTopWidth).toBe('1px')
    expect(card.style.borderStyle).toBe('solid')
    expect(card.style.borderColor).not.toBe('transparent')
    expect(hint.getAttribute('aria-hidden')).toBe('false')
    expect(hint.style.opacity).toBe('1')
    expect(row.style.minHeight).toBe('30px')

    await act(async () => { editor().blur() })
    expect(card.getAttribute('data-arkme-composer-focused')).toBe('false')
    expect(card.style.borderTopWidth).toBe('1px')
    expect(card.style.borderColor).toBe('transparent')
    expect(hint.style.opacity).toBe('0')
    expect(row.style.minHeight).toBe('30px')
  })

  it('uses the current Arko name in the recipient hint and focuses from card padding', async () => {
    await mount()
    await act(async () => { arkmeArkoProfileStore.setProfile(10001, { displayName: '我的助手', version: 2 }) })
    await click(host.querySelector<HTMLElement>('[data-arkme-arko-input-card]')!)
    await vi.waitFor(() => expect(document.activeElement).toBe(editor()))
    expect(host.querySelector('[data-arkme-composer-destination-hint]')?.textContent).toBe('💡正在给 我的助手 发消息')
    expect(editor().getAttribute('aria-label')).toBe('发送给 我的助手')
    expect(ask).not.toHaveBeenCalled()
  })

  it('shows cached models immediately after reopening without another catalog request', async () => {
    await mount()
    expect(host.querySelector('footer [aria-label="选择模型"]')?.textContent).toBe('Model A')
    await act(async () => { root.render(null) })
    await act(async () => { root.render(<ArkmeArkoSurface />) })
    expect(host.querySelector('footer [aria-label="选择模型"]')?.textContent).toBe('Model A')
    expect(vi.mocked(callArkme).mock.calls.filter(([method]) => method === 'arko.models')).toHaveLength(1)
  })

  it('does not keep session initialization waiting for the model directory', async () => {
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation((method, input, signal) => method === 'arko.models'
      ? new Promise(() => {}) : original(method, input, signal))
    await mount()
    expect(host.textContent).not.toContain('正在恢复会话')
    expect(host.querySelector('[role="textbox"]')?.getAttribute('contenteditable')).toBe('true')
  })

  it('opens model selection from the composer and keeps sending disabled for an empty draft', async () => {
    await mount()
    const trigger = host.querySelector<HTMLButtonElement>('footer button[aria-label="选择模型"]')
    expect(trigger).not.toBeNull()
    expect(trigger!.disabled).toBe(false)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.disabled).toBe(true)
    expect(trigger!.textContent).toBe('Model A')
    await click(trigger!)
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('选择模型')
    const currentApi = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input, signal) => {
      if (method === 'arko.model.activate') return {
        options: [{ routeKey: 'model-a', displayName: 'Model A', selected: false }, { routeKey: 'model-b', displayName: 'Model B', selected: true }],
        effectiveRouteKey: 'model-b',
      } as never
      return currentApi(method, input, signal)
    })
    await click(Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(node => node.textContent?.includes('Model B'))!)
    expect(trigger!.textContent).toBe('Model B')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    ask.mockImplementation(() => new Promise(() => {}))
    act(() => documentEditor().commands.insertContent('test'))
    await send()
    expect(trigger!.disabled).toBe(true)
  })

  it('navigates the model popup and closes with Escape or an outside click', async () => {
    await mount()
    const trigger = host.querySelector<HTMLButtonElement>('footer button[aria-label="选择模型"]')!
    await click(trigger)
    const items = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'))
    expect(items).toHaveLength(2)
    expect(items[0]!.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(items[0])
    items[0]!.focus()
    await act(async () => { items[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(document.activeElement).toBe(items[1])
    await act(async () => { items[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await click(trigger)
    await act(async () => { document.querySelector('.arkme-unified-model-backdrop')!.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('keeps the model menu open and prior selection on activation failure', async () => {
    await mount()
    const currentApi = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input, signal) => {
      if (method === 'arko.model.activate') throw new Error('模型切换失败')
      return currentApi(method, input, signal)
    })
    const trigger = host.querySelector<HTMLButtonElement>('footer button[aria-label="选择模型"]')!
    await click(trigger)
    await click(document.querySelectorAll<HTMLButtonElement>('[role="option"]')[1]!)
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe('模型切换失败')
    expect(trigger.textContent).toBe('Model A')
    expect(document.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('Model A')
  })

  it('undoes and redoes text and rich emoji using the existing editor history', async () => {
    await mount()
    act(() => documentEditor().commands.insertContent('abc'))
    act(() => documentEditor().commands.undo())
    expect(serialized()).toBe('')
    act(() => documentEditor().commands.redo())
    expect(serialized()).toBe('abc')
    await chooseEmoji()
    const withEmoji = serialized()
    act(() => documentEditor().commands.undo())
    expect(arkmeComposerDraftStore.get(draftKey).emojis).toHaveLength(0)
    act(() => documentEditor().commands.redo())
    expect(serialized()).toBe(withEmoji)
    expect(editor().querySelector('[data-arkme-editable-emoji]')).not.toBeNull()
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: withEmoji }))
  })

  it('keeps distinct adjacent emoji identities when inserting before and replacing among them', async () => {
    await mount()
    await chooseEmoji()
    const second = arkmeDefaultEmojis[1]!
    act(() => documentEditor().commands.setTextSelection(1))
    await click(document.querySelector(`[data-arkme-emoji-grid="default"] [data-arkme-emoji-id="${second.id}"]`)!)
    expect(serialized()).toBe(second.token + emoji.token)
    expect(Array.from(editor().querySelectorAll('[data-arkme-editable-emoji]'), node => node.getAttribute('data-arkme-editable-emoji'))).toEqual([second.id, emoji.id])
    act(() => documentEditor().commands.setTextSelection({ from: 1, to: 2 }))
    await chooseEmoji()
    expect(serialized()).toBe(emoji.token + emoji.token)
    act(() => documentEditor().commands.undo())
    act(() => documentEditor().commands.redo())
    expect(serialized()).toBe(emoji.token + emoji.token)
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: emoji.token + emoji.token }))
  })

  it.each([[0, 0], [0, 1], [0, 2], [0, 3], [1, 1], [1, 2], [1, 3], [2, 2], [2, 3], [3, 3]])('keeps document and draft identical when replacing adjacent emoji range %i:%i', async (start, end) => {
    const choices = arkmeDefaultEmojis.slice(0, 3)
    arkmeComposerDraftStore.setRichText(draftKey, '\uFFFC'.repeat(3), choices.map((item, startIndex) => ({ emojiId: item.id, startIndex })))
    await mount()
    act(() => documentEditor().commands.setTextSelection({ from: start + 1, to: end + 1 }))
    await chooseEmoji()
    const expected = [...choices.slice(0, start), emoji, ...choices.slice(end)]
    expect(serialized()).toBe(expected.map(item => item.token).join(''))
    expect(Array.from(editor().querySelectorAll('[data-arkme-editable-emoji]'), node => node.getAttribute('data-arkme-editable-emoji'))).toEqual(expected.map(item => item.id))
  })

  it('uses the visible selection before keyboard handling when selectionchange is still pending', async () => {
    arkmeComposerDraftStore.setText(draftKey, '前替换后')
    await mount()
    act(() => documentEditor().commands.setTextSelection(5))
    select(1, 3)
    act(() => editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
    expect(documentEditor().state.selection.from).toBe(2)
    expect(documentEditor().state.selection.to).toBe(4)
  })

  it('pastes into the visible selection even before selectionchange is delivered', async () => {
    arkmeComposerDraftStore.setText(draftKey, '前替换后')
    await mount()
    act(() => documentEditor().commands.setTextSelection(5))
    select(1, 3)
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: (kind: string) => kind === 'text/plain' ? '粘贴' : '' } })
    act(() => editor().dispatchEvent(event))
    expect(serialized()).toBe('前粘贴后')
  })

  it.each(['copy', 'cut'])('uses the visible selection for a native %s event without a preceding shortcut', async kind => {
    arkmeComposerDraftStore.setText(draftKey, '前复制后')
    await mount()
    act(() => documentEditor().commands.setTextSelection(5))
    select(1, 3)
    const clipboard = new Map<string, string>()
    const event = new Event(kind, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: {
      clearData: () => clipboard.clear(), setData: (format: string, text: string) => clipboard.set(format, text),
    } })
    act(() => editor().dispatchEvent(event))
    expect(clipboard.get('text/plain')).toBe('复制')
    expect(serialized()).toBe(kind === 'cut' ? '前后' : '前复制后')
  })

  it('preserves a pending native selection when the Arko profile rerenders the composer', async () => {
    arkmeComposerDraftStore.setText(draftKey, '前替换后')
    await mount()
    act(() => documentEditor().commands.setTextSelection(5))
    select(1, 3)
    act(() => arkmeArkoProfileStore.setProfile(10001, { displayName: '新 Arko', version: 2 }))
    expect(document.getSelection()?.toString()).toBe('替换')
    await chooseEmoji()
    expect(serialized()).toBe('前' + emoji.token + '后')
  })

  it('copies editor emoji as readable text without leaking the draft placeholder', async () => {
    await mount()
    await chooseEmoji()
    act(() => documentEditor().commands.setTextSelection({ from: 1, to: 2 }))
    const copied = documentEditor().view.serializeForClipboard(documentEditor().state.selection.content())
    expect(copied.text).toBe(emoji.unicode)
  })

  it('copies a rendered message as readable Unicode instead of internal emoji tokens', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: 0, clipboard: { writeText } })
    history = [{ messageId: 3, sessionId: 88, role: 'user', text: `前${emoji.token}后`,
      reasoning: '', status: 1, createdAtMillis: 1, createdRecordUids: [],
      messageActionRef: 'message-ref', messageActionConversationRef: 'conversation-ref' }]
    await mount()
    act(() => host.querySelector('[data-arkme-rich-emoji]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 })))
    await click(button('复制'))
    expect(writeText).toHaveBeenCalledWith(`前${emoji.unicode}后`)
    expect(history[0]!.text).toBe(`前${emoji.token}后`)
  })

  it('pastes multiple literal lines without interpreting Markdown or creating chat metadata', async () => {
    await mount()
    const text = '# 标题\n**文字**\nhttps://example.com\n@某人'
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: (kind: string) => kind === 'text/plain' ? text : '' } })
    act(() => editor().dispatchEvent(event))
    expect(serialized()).toBe(text)
    expect(editor().querySelector('h1,strong,a,[data-arkme-mention],[data-arkme-editable-tag]')).toBeNull()
    expect(arkmeComposerDraftStore.get(draftKey)).toMatchObject({ mentions: [], emojis: [] })
    expect(arkmeComposerDraftStore.get(draftKey).markdown).toBeUndefined()
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text }))
  })

  it('replaces an existing emoji even when semantic text length stays unchanged and restores it on undo', async () => {
    await mount()
    await chooseEmoji()
    act(() => documentEditor().commands.setTextSelection({ from: 1, to: 2 }))
    await click(document.querySelector(`[data-arkme-emoji-grid="default"] [data-arkme-emoji-id="${arkmeDefaultEmojis[1]!.id}"]`)!)
    expect(serialized()).toBe(arkmeDefaultEmojis[1]!.token)
    expect(editor().querySelector('[data-arkme-editable-emoji]')?.getAttribute('data-arkme-editable-emoji')).toBe(arkmeDefaultEmojis[1]!.id)
    act(() => documentEditor().commands.undo())
    // Consecutive picker operations may form one history group; redo must restore the complete final projection.
    act(() => documentEditor().commands.redo())
    expect(serialized()).toBe(arkmeDefaultEmojis[1]!.token)
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: arkmeDefaultEmojis[1]!.token }))
  })

  it('replaces the selection, keeps the caret after consecutive emoji, and sends portable text', async () => {
    arkmeComposerDraftStore.setText(draftKey, '前替换后')
    await mount()
    expect(editor()).not.toBeNull()
    // This case exercises replacement and consecutive insertions. Keep the
    // ProseMirror fallback aligned with the visible range; the separate pending
    // selection cases cover native selectionchange arriving later.
    act(() => documentEditor().commands.setTextSelection({ from: 2, to: 4 }))
    select(1, 3)
    expect(document.getSelection()?.toString()).toBe('替换')
    await chooseEmoji()
    await chooseEmoji()
    expect(serialized()).toBe(`前${emoji.token}${emoji.token}后`)
    expect(editor().querySelectorAll('[data-arkme-editable-emoji]')).toHaveLength(2)
    await vi.waitFor(() => expect(document.activeElement).toBe(editor()))
    expect(button('收藏表情')).not.toBeNull()
    expect(document.querySelector('[data-arkme-sticker-market-trigger="true"]')).not.toBeNull()
    expect(vi.mocked(callArkme).mock.calls.some(([method]) => method.startsWith('favorite-stickers.'))).toBe(false)
    await send()
    expect(ask).toHaveBeenCalledOnce()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: `前${emoji.token}${emoji.token}后`, sessionId: 88 }))
    expect(serialized()).toBe('')
    expect(host.querySelectorAll('[data-arkme-rich-emoji]')).toHaveLength(2)
  })

  it('keeps a pending native selection after opening the emoji picker', async () => {
    arkmeComposerDraftStore.setText(draftKey, '前替换后')
    await mount()
    select(1, 3)
    expect(documentEditor().state.selection).toMatchObject({ from: 1, to: 1 })
    act(() => {
      button('选择表情').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      button('选择表情').click()
    })
    document.getSelection()!.removeAllRanges()
    await chooseEmoji()
    await chooseEmoji()
    expect(serialized()).toBe(`前${emoji.token}${emoji.token}后`)
  })

  it.each(['cleared', 'collapsed'])('keeps the visible selection when pointerdown leaves it %s before mousedown', async kind => {
    arkmeComposerDraftStore.setText(draftKey, '前替换后')
    await mount()
    select(1, 3)
    expect(document.getSelection()?.toString()).toBe('替换')
    const trigger = button('选择表情')
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
      if (kind === 'cleared') document.getSelection()!.removeAllRanges()
      else document.getSelection()!.collapse(document.createTreeWalker(editor(), NodeFilter.SHOW_TEXT).nextNode()!, 0)
      trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      trigger.click()
    })
    await click(document.querySelector(`[data-arkme-emoji-grid="default"] [data-arkme-emoji-id="${emoji.id}"]`)!)
    expect(serialized()).toBe(`前${emoji.token}后`)
  })

  it('uses a new caret position after returning to the editor from the picker', async () => {
    arkmeComposerDraftStore.setText(draftKey, '前替换后')
    await mount()
    select(1, 3)
    await click(button('选择表情'))
    await act(async () => {
      editor().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
      documentEditor().commands.setTextSelection(5)
    })
    await click(button('选择表情'))
    await click(document.querySelector(`[data-arkme-emoji-grid="default"] [data-arkme-emoji-id="${emoji.id}"]`)!)
    expect(serialized()).toBe(`前替换后${emoji.token}`)
  })

  it('discards a pending emoji selection after the draft changes', async () => {
    arkmeComposerDraftStore.setText(draftKey, '前替换后')
    await mount()
    select(3)
    expect(documentEditor().state.selection).toMatchObject({ from: 1, to: 1 })
    act(() => {
      button('选择表情').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      button('选择表情').click()
    })
    act(() => { documentEditor().commands.setContent('短', { emitUpdate: false }) })
    document.getSelection()!.removeAllRanges()
    await chooseEmoji()
    expect(serialized()).toBe(`短${emoji.token}`)
  })

  it('sends an emoji-only question and retains the existing shortcut draft behavior', async () => {
    await mount()
    await chooseEmoji()
    await capabilities()
    expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ text: '你能帮我干什么' }))
    expect(serialized()).toBe(emoji.token)
    await send()
    expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ text: emoji.token }))
  })

  it('restores rich draft on remount and closes the panel on account change', async () => {
    const sourceKey = arkmeSourceComposerDraftKey(10001, { kind: 'private_chat', sourceRef: 'private-chat' })
    arkmeComposerDraftStore.setText(sourceKey, '普通会话草稿')
    await mount()
    await chooseEmoji()
    await act(async () => root.render(null))
    await mount()
    expect(editor().querySelector('[data-arkme-editable-emoji]')).not.toBeNull()
    expect(editor().textContent).not.toContain('普通会话草稿')
    expect(arkmeComposerDraftStore.get(sourceKey).text).toBe('普通会话草稿')
    await click(button('选择表情'))
    await act(async () => { arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 20002 }) })
    expect(editor().textContent).toBe('')
    expect(document.querySelector('[data-arkme-emoji-panel]')).toBeNull()
    await chooseEmoji()
    expect(vi.mocked(callArkme)).toHaveBeenCalledWith('emoji.recent.record', { accountKey: 'test:20002', emojiId: emoji.id }, expect.any(AbortSignal))
  })

  it.each(['emoji.recent.list', 'emoji.recent.record'] as const)('keeps editing and sending usable when %s fails', async failedMethod => {
    const original = vi.mocked(callArkme).getMockImplementation()!
    vi.mocked(callArkme).mockImplementation(async (method, input, signal) => {
      if (method === failedMethod) throw new Error('recent unavailable')
      return original(method, input, signal)
    })
    await mount()
    await click(button('选择表情'))
    if (failedMethod === 'emoji.recent.list') expect(button('重试加载最近表情')).not.toBeNull()
    await chooseEmoji()
    if (failedMethod === 'emoji.recent.record') expect(button('重试保存最近表情')).not.toBeNull()
    expect(editor().getAttribute('aria-disabled')).toBe('false')
    act(() => documentEditor().commands.insertContent('继续输入'))
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: emoji.token + '继续输入' }))
  })

  it('renders emoji and literal tokens while enabling normal URL links', async () => {
    history = [{ messageId: 3, sessionId: 88, role: 'user', text: `${emoji.token} [jm_emoji:unknown] https://example.com @某人 #主题`,
      reasoning: '', status: 1, createdAtMillis: 1, createdRecordUids: [] }]
    await mount()
    expect(host.querySelector('[data-arkme-rich-emoji]')).not.toBeNull()
    expect(host.textContent).toContain('[jm_emoji:unknown] https://example.com @某人 #主题')
    expect(host.querySelector('a')?.getAttribute('href')).toBe('https://example.com')
    const image = host.querySelector('[data-arkme-rich-emoji]')!
    act(() => image.dispatchEvent(new Event('error')))
    expect(host.textContent).toContain(emoji.unicode)
  })

  it('keeps hash-prefixed question text plain instead of enabling chat tag presentation', async () => {
    arkmeComposerDraftStore.setText(draftKey, '#问题 @某人')
    await mount()
    expect(editor().textContent).toBe('#问题 @某人')
    expect(editor().querySelector('span')).toBeNull()
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: '#问题 @某人' }))
  })

  it('keeps a serialized pending turn on unknown failure and locks emoji editing', async () => {
    ask.mockRejectedValueOnce(new Error('network disconnected'))
    await mount()
    await chooseEmoji()
    await send()
    expect((await readArkoPendingTurn(10001))?.text).toBe(emoji.token)
    expect(button('选择表情').disabled).toBe(true)
    expect(editor().getAttribute('contenteditable')).toBe('false')
    expect(document.querySelector('[data-arkme-emoji-panel]')).toBeNull()
  })

  it('preserves the serialized failed message and unlocks after definitive failure', async () => {
    ask.mockRejectedValueOnce(new ArkmeClientError({ code: 'forbidden', message: '当前不可发送', retryable: false }))
    await mount()
    await chooseEmoji()
    await send()
    expect(await readArkoPendingTurn(10001)).toBeUndefined()
    expect(button('选择表情').disabled).toBe(false)
    expect(host.querySelector('[data-arkme-rich-emoji]')).not.toBeNull()
    expect(host.textContent).toContain('当前不可发送')
  })

  it('keeps IME confirmation and Shift Enter out of send, and sends on ordinary Enter', async () => {
    await mount()
    await chooseEmoji()
    await act(async () => {
      editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))
      editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(ask).not.toHaveBeenCalled()
    expect(serialized()).toBe(`${emoji.token}\n`)
    await act(async () => { editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: emoji.token }))
  })

  it('rejects insertion beyond the wire length without changing the draft', async () => {
    arkmeComposerDraftStore.setText(draftKey, 'x'.repeat(60 * 1024))
    await mount()
    select(60 * 1024)
    await chooseEmoji()
    expect(serialized()).toHaveLength(60 * 1024)
    expect(editor().querySelector('[data-arkme-editable-emoji]')).toBeNull()
    expect(host.textContent).toContain('长度')
    expect(vi.mocked(callArkme).mock.calls.some(([method]) => method === 'emoji.recent.record')).toBe(false)
  })

  it('does not clear a draft or send when serialized text exceeds the limit after typing', async () => {
    arkmeComposerDraftStore.insertEmoji(draftKey, emoji, 0)
    const draft = arkmeComposerDraftStore.get(draftKey)
    arkmeComposerDraftStore.setText(draftKey, draft.text + 'x'.repeat(60 * 1024 - 1))
    await mount()
    await send()
    expect(ask).not.toHaveBeenCalled()
    expect(serialized().length).toBeGreaterThan(60 * 1024)
    expect(host.textContent).toContain('长度')
  })

  it('allows incremental deletion from an oversized restored draft while rejecting further growth', async () => {
    arkmeComposerDraftStore.setRichText(draftKey, '\uFFFC' + 'x'.repeat(60 * 1024 - 1), [{ emojiId: emoji.id, startIndex: 0 }])
    await mount()
    const length = serialized().length
    act(() => documentEditor().commands.deleteRange({ from: 2, to: 3 }))
    expect(serialized()).toHaveLength(length - 1)
    act(() => documentEditor().commands.insertContent('more'))
    expect(serialized()).toHaveLength(length - 1)
    act(() => documentEditor().commands.deleteRange({ from: 1, to: 2 }))
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: 'x'.repeat(60 * 1024 - 2) }))
  })

  it('restores focus after the shortcut but respects focus moved outside during submission', async () => {
    await mount()
    button('更多 Arko 操作').focus()
    await capabilities()
    await vi.waitFor(() => expect(document.activeElement).toBe(editor()))
    let complete!: (value: unknown) => void
    ask.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    await capabilities()
    const external = document.createElement('button')
    document.body.append(external)
    external.focus()
    await act(async () => complete(result))
    expect(document.activeElement).toBe(external)
    external.remove()
  })

  it('pastes plain text after emoji and atomically removes an emoji without leaking metadata', async () => {
    await mount()
    await chooseEmoji()
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: (type: string) => type === 'text/plain' ? '<b>纯文本</b>' : '' } })
    act(() => editor().dispatchEvent(paste))
    expect(serialized()).toBe(`${emoji.token}<b>纯文本</b>`)
    expect(editor().querySelector('b')).toBeNull()
    await act(async () => {
      editor().querySelector('[data-arkme-editable-emoji]')!.remove()
      editor().dispatchEvent(new InputEvent('input', { inputType: 'deleteContentBackward', bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(arkmeComposerDraftStore.get(draftKey).emojis).toHaveLength(0)
    expect(serialized()).toBe('<b>纯文本</b>')
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: '<b>纯文本</b>' }))
  })

  it('preserves composed Chinese alongside emoji without submitting an IME confirmation', async () => {
    await mount()
    await chooseEmoji()
    await act(async () => {
      editor().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      editor().querySelector('p')!.append(document.createTextNode('中文'))
      editor().dispatchEvent(new InputEvent('input', { data: '中文', isComposing: true, bubbles: true }))
      editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))
      editor().dispatchEvent(new CompositionEvent('compositionend', { data: '中文', bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(ask).not.toHaveBeenCalled()
    expect(serialized()).toBe(`${emoji.token}中文`)
    await send()
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: `${emoji.token}中文` }))
  })

  it('retries the same serialized turn and idempotency key after an uncertain outcome', async () => {
    ask.mockRejectedValueOnce(new Error('connection lost'))
    await mount()
    await chooseEmoji()
    await send()
    const first = ask.mock.calls[0]![0]
    await click([...host.querySelectorAll('button')].find(node => node.textContent === '重试确认')!)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(ask.mock.calls[1]![0]).toEqual(first)
    expect(first.text).toBe(emoji.token)
    expect(await readArkoPendingTurn(10001)).toBeUndefined()
  })

  it('closes on Escape and keeps active-run stop control separate from emoji editing', async () => {
    const original = vi.mocked(callArkme).getMockImplementation()!
    let stopped = false
    vi.mocked(callArkme).mockImplementation(async (method, input, signal) => {
      if (method === 'arko.cancel') {
        stopped = true
        return { sessionId: 88, assistantMsgId: 2, runUid: 'run-1', status: 'cancelling' } as never
      }
      if (method === 'arko.run.status') return {
        sessionId: 88, runUid: 'run-1', status: stopped ? 'cancelled' : 'running',
        sequence: 1, surfaceAssistantMsgId: 2, retryable: false,
      } as never
      return original(method, input, signal)
    })
    await mount()
    await chooseEmoji()
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(document.querySelector('[data-arkme-emoji-panel]')).toBeNull()
    ask.mockResolvedValueOnce({ ...result, status: 'running', runUid: 'run-1' })
    await send()
    expect(button('选择表情').disabled).toBe(true)
    expect(button('停止当前 Arko 任务').disabled).toBe(false)
    expect(editor().getAttribute('aria-disabled')).toBe('true')
    await click(button('停止当前 Arko 任务'))
    expect(callArkme).toHaveBeenCalledWith('arko.cancel', { sessionId: 88, assistantMsgId: 2, runUid: 'run-1' })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_250)) })
    expect(editor().getAttribute('aria-disabled')).toBe('false')
    await chooseEmoji()
    await send()
    expect(ask).toHaveBeenCalledTimes(2)
    expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ text: emoji.token }))
  })
})

it('keeps emoji insertion selection when native focus restores an older caret', async () => {
  await mount()
  const view = documentEditor().view
  const focus = view.dom.focus.bind(view.dom)
  // Native focus can restore the pre-picker DOM caret. The editor's document
  // selection must remain authoritative after the insertion transaction.
  vi.spyOn(view.dom, 'focus').mockImplementation(options => {
    focus(options)
    const range = document.createRange()
    range.setStart(view.dom.firstChild!, 0); range.collapse(true)
    const selection = document.getSelection()!
    selection.removeAllRanges(); selection.addRange(range)
  })
  await chooseEmoji()
  const native = document.getSelection()!
  expect({ model: view.state.selection.head, native: view.posAtDOM(native.anchorNode!, native.anchorOffset) }).toEqual({ model: 2, native: 2 })
  await act(async () => { editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })) })
  expect(serialized()).toBe(`${emoji.token}\n`)
})
