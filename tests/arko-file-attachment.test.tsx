// @vitest-environment jsdom
import { StrictMode, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ARKO_INPUT_FILE_ACCEPT, ArkoMessageImages, useArkoImageDraft } from '../src/client/ArkoImageAttachments.js'
import { ArkmeArkoSurface } from '../src/client/ArkmeArkoSurface.js'
import { isImageTurnDraft } from '../src/client/arko/arko-surface-helpers.js'
import { arkoModelCache } from '../src/client/arko-model-cache.js'
import { arkmeArkoProfileStore } from '../src/client/arko-profile-store.js'
import { arkoTimelineMemory } from '../src/client/arko-timeline-memory.js'
import { arkoWorkroomsStore } from '../src/client/arko-workrooms-store.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from '../src/client/composer-draft-store.js'
import { prepareComposerAttachments } from '../src/client/attachment-preparation.js'
import { callArkme, ArkmeClientError } from '../src/client/api.js'
import { arkoExecutionPreferencesStore } from '../src/client/arko-execution-preferences.js'
import type { ArkmeArkoPendingTurn } from '../src/arko-turn-contract.js'
import type { ArkmeArkoAskResult, ArkmeArkoModelCatalog } from '../src/types.js'

vi.mock('../src/client/attachment-preparation.js', async original => ({
  ...await original<typeof import('../src/client/attachment-preparation.js')>(),
  prepareComposerAttachments: vi.fn(),
}))

vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: vi.fn(),
}))

vi.mock('../src/client/ArkmeMessageTextSelection.js', async original => ({
  ...await original<typeof import('../src/client/ArkmeMessageTextSelection.js')>(),
  ArkmeMessageTextSelectionToolbar: () => null,
}))

vi.mock('../src/client/ArkmeMessageUnderlines.js', () => ({
  useMessageUnderlines: () => ({ mark: undefined, getMarks: undefined, remove: undefined, layer: null }),
}))

const mockPrepare = vi.mocked(prepareComposerAttachments)
const mockCallArkme = vi.mocked(callArkme)

describe('Desktop cloud Arko file attachments', () => {
  const userId = 42
  const draftKey = arkmeArkoComposerDraftKey(userId)
  let container: HTMLDivElement

  beforeEach(() => {
    window.localStorage.clear()
    arkoTimelineMemory.clear()
    arkoWorkroomsStore.reset('')
    arkoModelCache.clear()
    arkmeArkoProfileStore.activateUser(undefined)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', () => 0)
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    container = document.createElement('div')
    document.body.appendChild(container)
    mockPrepare.mockReset()
    mockCallArkme.mockReset()
    arkmeComposerDraftStore.clear(draftKey)
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId })
  })

  afterEach(() => {
    arkmeComposerDraftStore.clear(draftKey)
    arkoTimelineMemory.clear()
    arkoModelCache.clear()
    container.remove()
    vi.unstubAllGlobals()
  })

  it('matches inputFile drafts in isImageTurnDraft', () => {
    const fileRef = 'arkme-file-v1.11111111-1111-4111-8111-111111111111'
    const turn: ArkmeArkoPendingTurn = {
      userId,
      sessionId: 10,
      clientTurnUid: '22222222-2222-4222-8222-222222222222',
      text: '总结一下',
      inputFile: { fileRef, fileName: 'report.pdf', mimeType: 'application/pdf', size: 1024, fileKind: 4 },
      createdAtMillis: 1_700_000_000_000,
      localUserMessageId: 'u1',
      localAssistantMessageId: 'a1',
    }
    expect(isImageTurnDraft({
      text: '总结一下',
      mentions: [],
      emojis: [],
      attachments: [{ localFile: turn.inputFile! }],
    }, turn)).toBe(true)
    expect(isImageTurnDraft({
      text: '已修改文案',
      mentions: [],
      emojis: [],
      attachments: [{ localFile: turn.inputFile! }],
    }, turn)).toBe(false)
  })

  it('enforces single-file validation, mutual exclusion with images, and releases replaced drafts', async () => {
    const errors: string[] = []
    let handle!: ReturnType<typeof useArkoImageDraft>
    function Harness() {
      handle = useArkoImageDraft(userId, draftKey, message => { errors.push(message) })
      return null
    }
    const root = createRoot(container)
    await act(async () => { root.render(<Harness />) })

    const cancelSpy = vi.fn()
    await act(async () => {
      arkmeComposerDraftStore.updateAttachments(draftKey, () => [{
        clientId: 'img-1',
        preparation: {
          id: 'img-1', fileName: 'old.png', mimeType: 'image/png', size: 128, fileKind: 1,
          state: 'preparing', retry: () => {}, cancel: cancelSpy,
        },
      }])
    })

    // 1. Unsupported file type is rejected without clearing existing draft.
    const badFile = new File([new Uint8Array(16)], 'payload.exe', { type: 'application/octet-stream' })
    await act(async () => { handle.addFiles([badFile]) })
    expect(errors.at(-1)).toContain('暂不支持该文件类型')
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(mockPrepare).not.toHaveBeenCalled()

    // 2. Selecting two valid PDFs picks the first, clears/cancels prior image, and calls prepareComposerAttachments with arkoInput: true.
    const pdf1 = new File([new Uint8Array(128)], 'doc1.pdf', { type: 'application/pdf' })
    const pdf2 = new File([new Uint8Array(128)], 'doc2.pdf', { type: '' })
    await act(async () => { handle.addFiles([pdf1, pdf2]) })
    expect(cancelSpy).toHaveBeenCalledOnce()
    expect(errors.at(-1)).toContain('最多附加 1 个文件')
    expect(mockPrepare).toHaveBeenCalledWith(draftKey, userId, [pdf1], { arkoInput: true })

    // 3. Invalid (zero-byte) image MUST NOT clear an existing valid PDF draft.
    const cancelFileSpy = vi.fn()
    await act(async () => {
      arkmeComposerDraftStore.updateAttachments(draftKey, () => [{
        clientId: 'file-1',
        preparation: {
          id: 'file-1', fileName: 'doc1.pdf', mimeType: 'application/pdf', size: 128, fileKind: 4,
          state: 'queued', retry: () => {}, cancel: cancelFileSpy,
        },
      }])
    })
    const emptyPng = new File([], 'empty.png', { type: 'image/png' })
    await act(async () => { handle.add([emptyPng]) })
    expect(cancelFileSpy).not.toHaveBeenCalled()
    expect(errors.at(-1)).toContain('20 MiB')
    expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)

    // 4. Valid mixed [image, pdf]: prioritizes image, notifies user, removes prior file.
    const png = new File([new Uint8Array(64)], 'shot.png', { type: 'image/png' })
    await act(async () => { handle.add([png, pdf2]) })
    expect(cancelFileSpy).toHaveBeenCalledOnce()
    expect(errors.at(-1)).toContain('已优先添加图片')
    expect(mockPrepare).toHaveBeenLastCalledWith(draftKey, userId, [png], { arkoInput: true })

    expect(ARKO_INPUT_FILE_ACCEPT).toContain('.pdf')
    expect(ARKO_INPUT_FILE_ACCEPT).toContain('.txt')
    await act(async () => { root.unmount() })
  })

  it('exposes 添加文件 in cloud Arko + menu and submits inputFileRef without vision-model gating', async () => {
    const askCalls: Array<Record<string, unknown>> = []
    mockCallArkme.mockImplementation(async (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>
      if (method === 'arko.timeline.cache') return undefined as never
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.models') {
        return {
          selectionSource: 'system_default',
          effectiveRouteKey: 'deepseek/text-only',
          executionModesSupported: true,
          options: [{ routeKey: 'deepseek/text-only', displayName: 'Text Only', available: true }],
        } satisfies ArkmeArkoModelCatalog as never
      }
      if (method === 'arko.messages') return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.pending.prepare') return undefined as never
      if (method === 'arko.interactions') return { accountScope: `test:${userId}`, items: [], removedKeys: [], hasMore: false } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: { userId, nickname: 'Tester' } } as never
      if (method === 'arko.conversations.list') return { items: [], hasMore: false } as never
      if (method === 'remote.sessions.list') return { items: [], hasMore: false } as never
      if (method === 'remote.desktops.list') return { items: [] } as never
      if (method === 'arko.ask') {
        askCalls.push(p)
        return {
          sessionId: 88,
          userMsgId: 501,
          assistantMsgId: 502,
          text: '已收到文件',
          reasoning: '',
          createdRecordUids: [],
          status: 'completed',
        } satisfies ArkmeArkoAskResult as never
      }
      return undefined as never
    })

    const root = createRoot(container)
    try {
      await act(async () => { root.render(<ArkmeArkoSurface />) })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })

      const addBtn = container.querySelector<HTMLButtonElement>('button[aria-label="添加内容"]')!
      expect(addBtn).not.toBeNull()
      await act(async () => { addBtn.click() })

      const menuItems = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map(el => el.textContent?.trim())
      expect(menuItems).toContain('添加图片')
      expect(menuItems).toContain('添加文件')

      const fileInput = container.querySelector<HTMLInputElement>('input[aria-label="添加 Arko 文件"]')!
      expect(fileInput).not.toBeNull()
      expect(fileInput.getAttribute('accept')).toBe(ARKO_INPUT_FILE_ACCEPT)

      // Stage a PDF file with empty text on a text-only model and click send.
      const fileRef = 'arkme-file-v1.33333333-3333-4333-8333-333333333333'
      await act(async () => {
        arkmeComposerDraftStore.updateAttachments(draftKey, () => [{
          clientId: 'staged-pdf',
          localFile: { fileRef, fileName: 'brief.pdf', mimeType: 'application/pdf', size: 2048, fileKind: 4 },
        }])
      })

      const sendBtn = container.querySelector<HTMLButtonElement>('[data-arkme-composer-send]')
        ?? [...container.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '发送')!
      expect(sendBtn.disabled).toBe(false)
      await act(async () => { sendBtn.click() })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })

      expect(askCalls).toHaveLength(1)
      expect(askCalls[0]).toMatchObject({
        text: '',
        sessionId: 88,
        inputFileRef: fileRef,
      })
      expect(askCalls[0]).not.toHaveProperty('imageFileRefs')
      // Draft cleared cleanly after backend acceptance.
      expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(0)
    } finally {
      await act(async () => { root.unmount() })
    }
  })

  it('blocks desktop-direct handoff when cloud attachments exist (preserving draft) and rolls back optimistic file bubble on definitive send failure', async () => {
    arkoExecutionPreferencesStore.clearMemoryForTests()
    let failAsk = true
    mockCallArkme.mockImplementation(async method => {
      if (method === 'arko.timeline.cache') return undefined as never
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.models') {
        return {
          selectionSource: 'system_default',
          effectiveRouteKey: 'deepseek/text-only',
          executionModesSupported: false,
          options: [{ routeKey: 'deepseek/text-only', displayName: 'Text Only', available: true }],
        } satisfies ArkmeArkoModelCatalog as never
      }
      if (method === 'arko.messages') return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.pending.prepare' || method === 'arko.pending.acknowledge') return undefined as never
      if (method === 'arko.interactions') return { accountScope: `test:${userId}`, items: [], removedKeys: [], hasMore: false } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: { userId, nickname: 'Tester' } } as never
      if (method === 'arko.conversations.list') return { items: [], hasMore: false } as never
      if (method === 'remote.sessions.list') return { items: [], hasMore: false } as never
      if (method === 'remote.desktops.list') return { items: [] } as never
      if (method === 'arko.ask' && failAsk) {
        throw new ArkmeClientError(400, { code: 'arko-file-invalid', message: '文件格式不受支持', retryable: false })
      }
      return undefined as never
    })

    const root = createRoot(container)
    try {
      await act(async () => { root.render(<ArkmeArkoSurface />) })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })

      const fileRef = 'arkme-file-v1.44444444-4444-4444-8444-444444444444'
      await act(async () => {
        arkmeComposerDraftStore.updateAttachments(draftKey, () => [{
          clientId: 'staged-pdf-2',
          localFile: { fileRef, fileName: 'reject.pdf', mimeType: 'application/pdf', size: 1024, fileKind: 4 },
        }])
      })

      // 1. Definitive arko.ask rejection removes optimistic file bubble AND preserves the composer file draft.
      const sendBtn = container.querySelector<HTMLButtonElement>('[data-arkme-composer-send]')
        ?? [...container.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '发送')!
      await act(async () => { sendBtn.click() })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      expect(container.querySelectorAll('[data-arkme-arko-file-card="true"]')).toHaveLength(0)
      expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)

      // 2. Switching to legacy local desktop-direct mode with staged file shows clear warning, disables send, and preserves draft.
      failAsk = false
      await act(async () => {
        arkoExecutionPreferencesStore.setMode(`test:${userId}`, 'local')
      })
      expect(container.querySelector('[data-arkme-desktop-attachment-notice="true"]')?.textContent).toContain('电脑直连模式暂不支持')
      const sendBtnLocal = container.querySelector<HTMLButtonElement>('[data-arkme-composer-send]')
        ?? [...container.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '发送')!
      expect(sendBtnLocal.disabled).toBe(true)
      expect(arkmeComposerDraftStore.get(draftKey).attachments).toHaveLength(1)
    } finally {
      arkoExecutionPreferencesStore.clearMemoryForTests()
      await act(async () => { root.unmount() })
    }
  })

  it('resolves on-demand history file cards cleanly under React StrictMode and supports retry on failure', async () => {
    let attempt = 0
    mockCallArkme.mockImplementation(async method => {
      if (method === 'files.asset.resolve') {
        attempt += 1
        if (attempt === 1) throw new Error('temporary network error')
        return {
          fileAssetUid: 'strict-uid-1',
          block: {
            kind: 'file',
            mediaRef: 'media-ref-strict-1',
            fileAssetUid: 'strict-uid-1',
            fileName: 'strict.pdf',
            mimeType: 'application/pdf',
            size: 1024,
            sortOrder: 0,
          },
        } as never
      }
      return undefined as never
    })
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          <StrictMode>
            <ArkoMessageImages blocks={[{
              kind: 'file',
              mediaRef: '',
              fileAssetUid: 'strict-uid-1',
              fileName: 'strict.pdf',
              mimeType: 'application/pdf',
              size: 1024,
              sortOrder: 0,
            }]} />
          </StrictMode>,
        )
      })
      const btn = container.querySelector<HTMLButtonElement>('[data-arkme-arko-file-card="true"]')!
      expect(btn).not.toBeNull()
      // First click fails -> clears resolving and displays retry hint (proves mountedRef was restored after StrictMode remount).
      await act(async () => { btn.click() })
      await act(async () => { await Promise.resolve() })
      expect(btn.disabled).toBe(false)
      expect(btn.textContent).toContain('文件加载失败，点击重试')

      // Second click succeeds -> resolves mediaRef and opens preview portal without getting stuck.
      await act(async () => { btn.click() })
      await act(async () => { await Promise.resolve() })
      expect(btn.disabled).toBe(false)
      expect(attempt).toBe(2)
      expect(document.body.textContent).toContain('strict.pdf')
    } finally {
      await act(async () => { root.unmount() })
    }
  })
})
