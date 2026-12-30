import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeRecordingComparison, ArkmeRecordingDay, ArkmeRecordingWorkbenchItem, ArkmeSourceItem } from '../src/types.js'
const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  refresh: vi.fn(),
  forwardRows: [] as Array<{ kind: 'target'; target: { kind: 'source'; source: ArkmeSourceItem }; pinned: boolean; activeAtMillis: number }>,
  forwardError: '',
  authSnapshot: { auth: undefined as { status: 'authenticated'; environment: 'test'; userId: number } | undefined },
}))
vi.mock('../src/client/api.js', async original => ({ ...await original<typeof import('../src/client/api.js')>(), callArkme: mocks.call }))
vi.mock('../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    getSnapshot: () => mocks.authSnapshot,
    subscribe: () => () => {},
  },
}))
vi.mock('../src/client/direct-message-admission.js', () => ({ requireDirectMessageSendAllowed: vi.fn(async () => {}) }))
vi.mock('../src/client/unified-forward-directory.js', () => ({
  useUnifiedForwardDirectory: (_accountKey: string, capabilities?: { allowSelfAndTopics?: boolean }) => ({
    rows: capabilities?.allowSelfAndTopics === false
      ? mocks.forwardRows.filter(row => row.target.source.kind !== 'send_to_self' && row.target.source.kind !== 'default_category' && row.target.source.kind !== 'topic')
      : mocks.forwardRows,
    searchableHiddenRows: [],
    preferences: {},
    loading: false,
    hasMore: false,
    workspaceSupported: false,
    conversations: [],
    error: mocks.forwardError,
    refresh: mocks.refresh,
  }),
}))
vi.mock('../src/client/ArkmeAvatar.js', () => ({ ArkmeDirectorySourceAvatar: () => null, ArkmeUserAvatar: () => null }))
vi.mock('../src/client/ArkmeTeamAvatar.js', () => ({ ArkmeTeamChannelAvatar: () => null }))
vi.mock('../src/client/team-avatar-image-runtime.js', () => ({ teamAvatarImages: {} }))
vi.mock('react-dom',()=>({createPortal:(node:unknown)=>node}))
import { prepareRecordingTranscriptComparison } from '../src/client/recordings/prepare-recording-transcript-comparison.js'
import { RecordingTranscriptComparison } from '../src/client/recordings/RecordingTranscriptComparison.js'
import { RecordingTranscriptForward } from '../src/client/recordings/RecordingTranscriptForward.js'
import { createRecordingForwardAttempt } from '../src/client/recordings/recording-forward-client.js'
import { RecordingComparisonMenu } from '../src/client/recordings/RecordingComparisonMenu.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { ArkmeRecordingSurface } from '../src/client/ArkmeRecordingSurface.js'

const item = (id: string, sessionKey = 'session'): ArkmeRecordingWorkbenchItem => ({
  itemId: id, itemRef: `ref-${id}`, sessionKey, transcriptSource: 'system', startAtMillis: 1_000, endAtMillis: 5_000,
  speakerNumber: 1, speakerKey: 'speaker', speakerColorIndex: 0, speakerLabel: '说话人', canBindSpeaker: true, isSelf: false, isBackground: false, text: '😀你好你好',
})
const section = (items: ArkmeRecordingWorkbenchItem[]) => ({ items, dateStamp: 0, transcriptSource: items[0]?.transcriptSource ?? 'system', viewRef: `view-${items.map(item => item.itemId).join('-')}`, nextCursor: '', state: items.length > 0 ? 'ready' as const : 'empty' as const, message: '', totalDurationMillis: 4_000, processingCount: 0 })
const comparison = (): ArkmeRecordingComparison => ({ dateStamp: 0, system: section([item('system')]), doubao: section([]), candidateCount: 0, failedCount: 0, silentCount: 0 })
let renderer: ReactTestRenderer
beforeEach(() => {
  vi.useFakeTimers(); mocks.call.mockReset(); mocks.authSnapshot = { auth: undefined }; arkmeUi.showRecordings()
  vi.stubGlobal('document', { activeElement: null, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('HTMLElement', class {})
})
afterEach(async () => { await act(async () => { renderer?.unmount() }); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('transcript comparison lifecycle', () => {
  it('cancels a pending playback when the comparison closes and ignores late authorization', async () => {
    let resolveOpen!: (value: unknown) => void
    mocks.call.mockImplementation(async () => new Promise(resolve => { resolveOpen = resolve }))
    const Audio = vi.fn()
    vi.stubGlobal('Audio', Audio)
    await act(async () => { renderer = create(<RecordingTranscriptComparison dateStamp={0} mediaPath="/media"
      prepared={{ data: comparison(), pending: false, notice: '' }} onClose={() => {}} />) })
    await act(async () => { renderer.root.findByProps({ 'data-transcript-time': 1000 }).props.onDoubleClick() })
    const signal = mocks.call.mock.calls[0]![2] as AbortSignal
    expect(mocks.call.mock.calls[0]!.slice(0, 2)).toEqual(['recordings.playback.open', { itemRef: 'ref-system' }])
    await act(async () => { renderer.unmount() })
    expect(signal.aborted).toBe(true)
    await act(async () => { resolveOpen({ playbackRef: 'late', startOffsetMillis: 0, endOffsetMillis: 4000 }) })
    expect(Audio).not.toHaveBeenCalled()
  })

  it('opens existing Doubao results without starting additional work', async () => {
    const existing = comparison(); existing.candidateCount = 1; existing.doubao = section([item('doubao')])
    mocks.call.mockResolvedValue(existing)
    const prepared = await prepareRecordingTranscriptComparison(0, new AbortController().signal)
    await act(async () => { renderer = create(<RecordingTranscriptComparison dateStamp={0} mediaPath="/media" prepared={prepared} onClose={() => {}} />) })
    expect(mocks.call.mock.calls.map(([operation]) => operation)).toEqual(['recordings.compare'])
    expect(renderer.root.findByProps({ role: 'dialog' }).props.style.inset).toBe(0)
    const row = renderer.root.findAllByProps({ 'data-transcript-time': 1000 })[0]!
    expect(row.props.onClick).toBeUndefined()
    expect(row.props.onDoubleClick).toBeTypeOf('function')
  })

  it('plays and continues the exact enhanced source despite overlapping system recordings', async () => {
    const audios: Array<EventTarget & { currentTime: number; pause: ReturnType<typeof vi.fn> }> = []
    vi.stubGlobal('Audio', class extends EventTarget {
      currentTime = 0
      pause = vi.fn(() => { this.dispatchEvent(new Event('pause')) })
      async play() { this.dispatchEvent(new Event('play')) }
      constructor() { super(); audios.push(this) }
    })
    const initial = comparison()
    const selected = item('target', 'right-session')
    const next = { ...item('next', 'right-session'), startAtMillis: 6000, endAtMillis: 9000 }
    initial.system = section([item('a-wrong-session', 'wrong-session'), selected, next])
    initial.doubao = section([{ ...item('doubao', 'right-session'), transcriptSource: 'doubao', startAtMillis: 5500, endAtMillis: 5900 }, { ...next, itemRef: 'ref-enhanced-next', transcriptSource: 'doubao' }])
    mocks.call.mockResolvedValue({ playbackRef: 'media', startOffsetMillis: 0, endOffsetMillis: 4000 })
    await act(async () => { renderer = create(<RecordingTranscriptComparison dateStamp={0} mediaPath="/media" prepared={{ data: initial, pending: false, notice: '' }} onClose={() => {}} />) })
    const row = renderer.root.findByProps({ 'data-transcript-time': 5500 })
    expect(row.props.onClick).toBeUndefined()
    await act(async () => { row.props.onDoubleClick() })
    expect(mocks.call.mock.calls[0]?.[1]).toEqual({ itemRef: 'ref-doubao' })
    // Independent enhanced audio starts at its own beginning.
    expect(audios[0]?.currentTime).toBe(0)
    expect(renderer.root.findAllByProps({ 'aria-label': '暂停播放' }).length).toBeGreaterThan(0)
    await act(async () => { audios[0]!.dispatchEvent(new Event('ended')) })
    expect(mocks.call.mock.calls[1]?.[1]).toEqual({ itemRef: 'ref-enhanced-next' })
    await act(async () => { renderer.unmount() })
    expect(audios[1]?.pause).toHaveBeenCalled()
  })

  it('views without submitting, starts only on the explicit button, then polls until completion', async () => {
    const initial = comparison(); initial.candidateCount = 1
    const pending = comparison(); pending.doubao.processingCount = 1
    const complete = comparison(); complete.doubao = section([item('complete')])
    mocks.call.mockResolvedValueOnce(initial).mockResolvedValueOnce({ queuedCount: 1, inFlightCount: 0, missingAudioCount: 1 }).mockResolvedValueOnce(pending).mockResolvedValue(complete)
    const prepared = await prepareRecordingTranscriptComparison(0, new AbortController().signal)
    await act(async () => { renderer = create(<RecordingTranscriptComparison dateStamp={0} mediaPath="/media" prepared={prepared} onClose={() => {}} />) })
    expect(mocks.call).toHaveBeenCalledTimes(1)
    await act(async () => { renderer.root.findAllByType('button').find(button => button.children.includes('开始豆包转写'))!.props.onClick() })
    expect(JSON.stringify(renderer.toJSON())).toContain('部分录音没有可用于豆包转写的音频')
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    expect(mocks.call).toHaveBeenCalledTimes(4)
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(mocks.call).toHaveBeenCalledTimes(4)
  })

  it('does not resubmit on double click and cancels a pending explicit submission on close', async () => {
    const initial = comparison(); initial.candidateCount = 1
    mocks.call.mockResolvedValueOnce(initial)
    const prepared = await prepareRecordingTranscriptComparison(0, new AbortController().signal)
    let resolve!: (value: unknown) => void
    mocks.call.mockImplementationOnce(async () => new Promise(yes => { resolve = yes }))
    await act(async () => { renderer = create(<RecordingTranscriptComparison dateStamp={0} mediaPath="/media" prepared={prepared} onClose={() => {}} />) })
    const start = renderer.root.findAllByType('button').find(button => button.children.includes('开始豆包转写'))!
    await act(async () => { start.props.onClick(); start.props.onClick() })
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recordings.compare.start')).toHaveLength(1)
    const signal = mocks.call.mock.calls.at(-1)![2] as AbortSignal
    await act(async () => renderer.unmount())
    expect(signal.aborted).toBe(true)
    await act(async () => resolve({ queuedCount: 1, inFlightCount: 0, missingAudioCount: 0 }))
    expect(mocks.call).toHaveBeenCalledTimes(2)
  })

  it('keeps formal results visible on explicit submission failure and allows retry', async () => {
    const initial = comparison(); initial.candidateCount = 1
    mocks.call.mockResolvedValueOnce(initial)
    const prepared = await prepareRecordingTranscriptComparison(0, new AbortController().signal)
    mocks.call.mockRejectedValueOnce(new Error('提交暂时失败'))
    await act(async () => { renderer = create(<RecordingTranscriptComparison dateStamp={0} mediaPath="/media" prepared={prepared} onClose={() => {}} />) })
    await act(async () => renderer.root.findAllByType('button').find(button => button.children.includes('开始豆包转写'))!.props.onClick())
    expect(JSON.stringify(renderer.toJSON())).toContain('提交暂时失败')
    expect(JSON.stringify(renderer.toJSON())).toContain('你好')
    expect(renderer.root.findAllByType('button').find(button => button.children.includes('开始豆包转写'))!.props.disabled).toBe(false)
  })

  it('can view an empty comparison without any processing candidate or submission', async () => {
    mocks.call.mockResolvedValue(comparison())
    const prepared = await prepareRecordingTranscriptComparison(0, new AbortController().signal)
    expect(prepared.pending).toBe(false)
    expect(mocks.call).toHaveBeenCalledExactlyOnceWith('recordings.compare', { dateStamp: 0 }, expect.any(AbortSignal))
  })

  it('reports media failure without replacing enhanced audio with a nearby system clip', async () => {
    const initial = comparison()
    initial.doubao = section([{ ...item('doubao', 'other-session'), transcriptSource: 'doubao', startAtMillis: 10_000, endAtMillis: 11_000 }])
    mocks.call.mockRejectedValue(new Error('原始来源音频不可用'))
    await act(async () => { renderer = create(<RecordingTranscriptComparison dateStamp={0} mediaPath="/media" prepared={{ data: initial, pending: false, notice: '' }} onClose={() => {}} />) })
    await act(async () => { renderer.root.findByProps({ 'data-transcript-time': 10_000 }).props.onDoubleClick() })
    expect(JSON.stringify(renderer.toJSON())).toContain('原始来源音频不可用')
    expect(renderer.root.findAllByType('button').filter(button => button.children.includes('重试'))).toHaveLength(0)
    expect(mocks.call).toHaveBeenCalledExactlyOnceWith('recordings.playback.open', { itemRef: 'ref-doubao' }, expect.any(AbortSignal))
  })

  it('reports unavailable material without assuming that retention expired', async () => {
    const initial = comparison(); initial.candidateCount = 1
    mocks.call.mockResolvedValueOnce(initial).mockResolvedValueOnce({ queuedCount: 0, inFlightCount: 0, missingAudioCount: 1 })
    const prepared = await prepareRecordingTranscriptComparison(0, new AbortController().signal)
    await act(async () => { renderer = create(<RecordingTranscriptComparison dateStamp={0} mediaPath="/media" prepared={prepared} onClose={() => {}} />) })
    expect(mocks.call).toHaveBeenCalledTimes(1)
    await act(async () => { renderer.root.findAllByType('button').find(button => button.children.includes('开始豆包转写'))!.props.onClick() })
    expect(JSON.stringify(renderer.toJSON())).toContain('部分录音没有可用于豆包转写的音频')
    expect(mocks.call).toHaveBeenCalledTimes(2)
  })

  it('never starts backfill after a cancelled date read returns late', async () => {
    const initial = comparison(); initial.candidateCount = 1
    const controller = new AbortController()
    mocks.call.mockImplementationOnce(async () => { controller.abort(); return initial })
    await expect(prepareRecordingTranscriptComparison(0, controller.signal)).rejects.toThrow()
    expect(mocks.call.mock.calls.map(([op]) => op)).toEqual(['recordings.compare'])
  })

  it('reads existing pending work without submitting another backfill', async () => {
    const initial = comparison(); initial.candidateCount = 1; initial.doubao.processingCount = 1
    mocks.call.mockResolvedValueOnce(initial).mockRejectedValueOnce(new Error('offline'))
    await expect(prepareRecordingTranscriptComparison(0, new AbortController().signal)).resolves.toMatchObject({ pending: true })
    expect(mocks.call).toHaveBeenCalledTimes(1)
  })

  it('keeps text readable on polling failure and offers retry only for that failure', async () => {
    const initial = comparison(); initial.doubao.processingCount = 1
    const prepared = { data: initial, pending: true, notice: '' }
    mocks.call.mockRejectedValueOnce(new Error('读取失败')).mockResolvedValue(comparison())
    await act(async () => { renderer = create(<RecordingTranscriptComparison dateStamp={0} mediaPath="/media" prepared={prepared} onClose={() => {}} />) })
    expect(renderer.root.findAllByType('button').filter(button => button.children.includes('刷新'))).toHaveLength(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    expect(JSON.stringify(renderer.toJSON())).toContain('你好')
    expect(JSON.stringify(renderer.toJSON())).toContain('读取失败')
    await act(async () => { renderer.root.findAllByType('button').find(button => button.children.includes('重试'))!.props.onClick() })
    expect(JSON.stringify(renderer.toJSON())).not.toContain('读取失败')
    const signal = mocks.call.mock.calls.at(-1)?.[2] as AbortSignal
    await act(async () => { renderer.unmount(); await vi.advanceTimersByTimeAsync(10_000) })
    expect(signal.aborted).toBe(true)
    expect(mocks.call).toHaveBeenCalledTimes(2)
  })
})

describe('transcript forwarding interaction', () => {
  const target = (key: string, overrides: Partial<ArkmeSourceItem> = {}): ArkmeSourceItem => ({
    sourceKey: key, sourceRef: `target-${key}`, displayName: key, kind: 'private_chat', activeAtMillis: 0, unreadCount: 0, ...overrides,
  })
  const rowOf = (source: ArkmeSourceItem) => ({ kind: 'target' as const, target: { kind: 'source' as const, source }, pinned: false, activeAtMillis: source.activeAtMillis ?? 0 })
  const attempt = () => createRecordingForwardAttempt([item('one')])
  const nodeText = (node: unknown): string => {
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (node && typeof node === 'object' && 'children' in node && Array.isArray((node as { children: unknown[] }).children)) {
      return (node as { children: unknown[] }).children.map(nodeText).join('')
    }
    return ''
  }
  const sendButton = () => renderer.root.findAllByType('button').find(button => ['发送录音', '正在转发'].includes(button.props['aria-label']))!
  const targetButtons = () => renderer.root.findAllByType('button').filter(button => button.props['aria-pressed'] !== undefined)
  const targetButton = (name: string) => targetButtons().find(button => nodeText(button).includes(name))!

  beforeEach(() => {
    mocks.authSnapshot = { auth: { status: 'authenticated', environment: 'test', userId: 11 } }
    mocks.refresh.mockReset().mockResolvedValue(undefined)
    mocks.forwardRows = []
    mocks.forwardError = ''
  })

  it('composes the separate Record directory into the unified directory without inventing a self capability', async () => {
    const self = target('self', { kind: 'send_to_self', sourceRef: 'owner-self-ref', displayName: '发给自己' })
    const topic = target('topic', { kind: 'topic', sourceKey: undefined, topicHierarchyKey: 'topic-key', displayName: '主题' })
    mocks.forwardRows = [rowOf(self), rowOf(target('chat'))]
    mocks.call.mockImplementation(async (operation, params) => {
      if (operation === 'recordings.forward.capabilities') return { recordTargetsSupported: true }
      if (operation === 'sources.list' && params.directory === 'send_to_self') return { items: [self, topic], hasMore: false }
      return { recordUid: 'confirmed' }
    })
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={attempt()} onClose={() => {}} onComplete={() => {}} />) })
    expect(targetButtons()).toHaveLength(2)
    expect(renderer.root.findByProps({ 'aria-label': '选择本人主题' }).props.disabled).toBe(false)
    await act(async () => { targetButton('发给自己').props.onClick() })
    await act(async () => { sendButton().props.onClick() })
    expect(mocks.call.mock.calls.find(([op]) => op === 'recordings.forward')?.[1]).toHaveProperty('targetSourceRef', 'owner-self-ref')
    await act(async () => { renderer.root.findByProps({ 'aria-label': '选择本人主题' }).props.onClick() })
    expect(targetButton('主题')).toBeTruthy()
  })

  it('keeps Chat usable when the self capability check fails and retries it in place', async () => {
    let fail = true
    mocks.forwardRows = [rowOf(target('self', { kind: 'send_to_self', displayName: '发给自己' })), rowOf(target('chat'))]
    mocks.call.mockImplementation(async operation => {
      if (operation === 'recordings.forward.capabilities') {
        if (fail) throw new Error('Record unavailable')
        return { recordTargetsSupported: true }
      }
      return { recordUid: 'confirmed' }
    })
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={attempt()} onClose={() => {}} onComplete={() => {}} />) })
    expect(targetButton('chat').props.disabled).toBe(false)
    expect(targetButtons().some(b => nodeText(b).includes('发给自己'))).toBe(false)
    expect(JSON.stringify(renderer.toJSON())).toContain('未能确认自己和主题的转发能力')
    fail = false
    await act(async () => { renderer.root.findByProps({ 'aria-label': '重新检查转发能力' }).props.onClick() })
    expect(targetButton('发给自己').props.disabled).toBe(false)
    expect(JSON.stringify(renderer.toJSON())).not.toContain('未能确认自己和主题的转发能力')
  })

  it('shows the preview and comment only after selection and limits selection to five targets', async () => {
    mocks.forwardRows = Array.from({ length: 6 }, (_, i) => rowOf(target(`目标${String(i)}`)))
    mocks.call.mockImplementation(async operation => operation === 'recordings.forward.capabilities'
      ? { recordTargetsSupported: true }
      : { recordUid: 'confirmed' })
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={attempt()} onClose={() => {}} onComplete={() => {}} />) })
    expect(targetButtons()).toHaveLength(6)
    for (let index = 0; index < 6; index++) await act(async () => { targetButtons()[index]!.props.onClick() })
    expect(targetButtons().filter(button => button.props['aria-pressed'] === true)).toHaveLength(5)
    expect(JSON.stringify(renderer.toJSON())).toContain('最多选择 5 个转发对象')
    expect(renderer.root.findByProps({ 'aria-label': '录音转发预览' })).toBeTruthy()
    expect(renderer.root.findByType('textarea').props.placeholder).toBe('说点什么...')
    await act(async () => { targetButtons()[0]!.props.onClick() })
    await act(async () => { targetButtons()[5]!.props.onClick() })
    expect(targetButtons()[5]!.props['aria-pressed']).toBe(true)
  })

  it('freezes the original comment and IDs across uncertain sends and reports a confirmed card warning', async () => {
    const draft = attempt(); const complete = vi.fn(); let fail = true
    mocks.forwardRows = [rowOf(target('a'))]
    mocks.call.mockImplementation(async operation => {
      if (operation === 'recordings.forward.capabilities') return { recordTargetsSupported: true }
      if (fail) throw new Error('timeout')
      return { recordUid: 'confirmed', warningText: '录音已转发，附言发送失败' }
    })
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={draft} onClose={() => {}} onComplete={complete} />) })
    await act(async () => { targetButton('a').props.onClick() })
    await act(async () => { renderer.root.findByType('textarea').props.onChange({ currentTarget: { value: '原始附言' }, target: { value: '原始附言' } }) })
    await act(async () => { sendButton().props.onClick() })
    expect(renderer.root.findByType('textarea').props.disabled).toBe(true)
    expect(complete).not.toHaveBeenCalled()
    fail = false
    await act(async () => { sendButton().props.onClick() })
    const sends = mocks.call.mock.calls.filter(([op]) => op === 'recordings.forward')
    expect(sends[0]?.[1]).toEqual(sends[1]?.[1])
    expect(sends[0]?.[1]).toMatchObject({ commentText: '原始附言', commentRecordUid: expect.any(String) })
    expect(complete).toHaveBeenCalledWith('录音已转发，附言发送失败')
  })

  it('continues subsequent destinations after one target times out', async () => {
    const draft = attempt()
    mocks.forwardRows = [rowOf(target('a')), rowOf(target('b'))]
    mocks.call.mockImplementation(async (operation, params, signal) => {
      if (operation === 'recordings.forward.capabilities') return { recordTargetsSupported: true }
      if (params.targetSourceRef === 'target-a') return await new Promise((_, reject) => signal.addEventListener('abort', () => { reject(new Error('响应超时')) }))
      return { recordUid: 'confirmed' }
    })
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={draft} onClose={() => {}} onComplete={() => {}} />) })
    for (const btn of targetButtons()) await act(async () => { btn.props.onClick() })
    await act(async () => { sendButton().props.onClick(); await vi.advanceTimersByTimeAsync(30_000) })
    expect(mocks.call.mock.calls.filter(([operation]) => operation === 'recordings.forward').map(([, params]) => params.targetSourceRef)).toEqual(['target-a', 'target-b'])
    expect(draft.hasSent('b')).toBe(true)
    expect(sendButton().props.disabled).toBe(false)
  })

  it('keeps a renamed topic in the same delivery attempt when its capability ref rotates', async () => {
    const draft = attempt(); let renamed = false
    let confirm!: () => void
    const topicRow = () => target('topic', { sourceKey: undefined, kind: 'topic', topicHierarchyKey: 'stable-topic', sourceRef: renamed ? 'new-topic-ref' : 'old-topic-ref' })
    mocks.forwardRows = [rowOf(topicRow())]
    mocks.call.mockImplementation(async operation => {
      if (operation === 'recordings.forward.capabilities') return { recordTargetsSupported: true }
      if (operation === 'recordings.forward') return new Promise(resolve => { confirm = () => resolve({ recordUid: 'confirmed' }) })
      return { recordUid: 'confirmed' }
    })
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={draft} onClose={() => {}} onComplete={() => {}} />) })
    await act(async () => { targetButton('topic').props.onClick() })
    await act(async () => { sendButton().props.onClick() })
    expect(mocks.call.mock.calls.filter(([operation]) => operation === 'recordings.forward')).toHaveLength(1)
    await act(async () => { renderer.unmount(); confirm() })
    renamed = true
    mocks.forwardRows = [rowOf(topicRow())]
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={draft} onClose={() => {}} onComplete={() => {}} />) })
    expect(targetButton('topic').props.disabled).toBe(true)
    expect(targetButton('topic').props['aria-pressed']).toBe(false)
    expect(nodeText(targetButton('topic'))).toContain('已转发')
    expect(mocks.call.mock.calls.filter(([operation]) => operation === 'recordings.forward')).toHaveLength(1)
  })

  it('can retry a failed Record capability check without closing or losing Chat selection', async () => {
    let failed = true
    mocks.forwardRows = [rowOf(target('a'))]
    mocks.call.mockImplementation(async operation => {
      if (operation === 'recordings.forward.capabilities') { if (failed) throw new Error('offline'); return { recordTargetsSupported: true } }
      return { recordUid: 'confirmed' }
    })
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={attempt()} onClose={() => {}} onComplete={() => {}} />) })
    await act(async () => { targetButton('a').props.onClick() })
    failed = false
    await act(async () => { renderer.root.findByProps({ 'aria-label': '重新检查转发能力' }).props.onClick() })
    expect(JSON.stringify(renderer.toJSON())).not.toContain('未能确认自己和主题的转发能力')
    expect(targetButton('a').props['aria-pressed']).toBe(true)
  })

  it('retains exact retry identity and skips successful destinations', async () => {
    const draft = attempt(); let bAttempts = 0
    mocks.forwardRows = [rowOf(target('a')), rowOf(target('b'))]
    mocks.call.mockImplementation(async (operation, params) => {
      if (operation === 'recordings.forward.capabilities') throw new Error('record unavailable')
      if (operation === 'recordings.forward') {
        if (params.targetSourceRef === 'target-b' && bAttempts++ === 0) throw new Error('响应超时')
        return { recordUid: 'confirmed' }
      }
      throw new Error(operation)
    })
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={draft} onClose={() => {}} onComplete={() => {}} />) })
    expect(JSON.stringify(renderer.toJSON())).toContain('未能确认自己和主题的转发能力')
    for (const btn of targetButtons()) await act(async () => { btn.props.onClick() })
    await act(async () => { sendButton().props.onClick() })
    await act(async () => { sendButton().props.onClick() })
    const sends = mocks.call.mock.calls.filter(([operation]) => operation === 'recordings.forward').map(([, params]) => params)
    expect(sends.map(params => params.targetSourceRef)).toEqual(['target-a', 'target-b', 'target-b'])
    expect(sends[1]).toEqual(sends[2])
    expect(draft.hasSent('a')).toBe(true); expect(draft.hasSent('b')).toBe(true)
  })

  it('guards reentry and lets a timed-out request be retried with the same IDs after reopening', async () => {
    const draft = attempt(); let pending = true
    mocks.forwardRows = [rowOf(target('a'))]
    mocks.call.mockImplementation(async (operation, _params, signal) => {
      if (operation === 'recordings.forward.capabilities') return { recordTargetsSupported: true }
      if (pending) return await new Promise((_, reject) => signal.addEventListener('abort', () => { reject(new Error('响应超时')) }))
      return { recordUid: 'confirmed' }
    })
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={draft} onClose={() => {}} onComplete={() => {}} />) })
    await act(async () => { targetButton('a').props.onClick() })
    const button = sendButton()
    await act(async () => { button.props.onClick(); button.props.onClick() })
    expect(mocks.call.mock.calls.filter(([operation]) => operation === 'recordings.forward')).toHaveLength(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(sendButton().props.disabled).toBe(false)
    await act(async () => { renderer.unmount() })
    pending = false
    await act(async () => { renderer = create(<RecordingTranscriptForward attempt={draft} onClose={() => {}} onComplete={() => {}} />) })
    await act(async () => { targetButton('a').props.onClick() })
    await act(async () => { sendButton().props.onClick() })
    const sends = mocks.call.mock.calls.filter(([operation]) => operation === 'recordings.forward')
    expect(sends[0]?.[1]).toEqual(sends[1]?.[1])
  })
})

it('searches every occurrence, navigates cyclically, clears on date changes, and permits copying or playback across recordings while keeping the forwarding restriction', async () => {
  vi.setSystemTime(new Date(2026, 8, 4, 12))
  const scroll = vi.fn()
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('document', { ...document, body: {}, getSelection: () => null })
  vi.stubGlobal('window', { innerWidth: 1400, innerHeight: 900, addEventListener() {}, removeEventListener() {} })
  mocks.call.mockImplementation(async (operation, params) => {
    if (operation === 'recordings.calendar') return { days: [] }
    if (operation === 'recordings.summary-model-config') return { options: [] }
    if (operation === 'recordings.day') return { dateStamp: params.dateStamp, transcript: section([item('one'), item('two', 'other')]), summary: { state: 'empty', items: [] }, timeline: { state: 'empty', items: [] } } as ArkmeRecordingDay
    throw new Error(operation)
  })
  await act(async () => { renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />, { createNodeMock: () => ({ setAttribute() {}, removeAttribute() {}, querySelector: () => ({ scrollIntoView: scroll }), querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} }) }) })
  await act(async () => { renderer.root.findByProps({ 'aria-label': '搜索' }).props.onClick() })
  await act(async () => { renderer.root.findByProps({ 'aria-label': '搜索当天转写' }).props.onChange({ target: { value: '你好' } }) })
  expect(renderer.root.findAllByType('mark')).toHaveLength(4)
  await act(async () => { renderer.root.findByProps({ 'aria-label': '上一个匹配' }).props.onClick() })
  expect(JSON.stringify(renderer.toJSON())).toContain('4/4')
  expect(scroll).toHaveBeenCalled()
  await act(async () => { renderer.root.findByProps({ 'aria-label': '搜索当天转写' }).props.onKeyDown({ key: 'Enter', preventDefault() {} }) })
  expect(JSON.stringify(renderer.toJSON())).toContain('1/4')
  expect(renderer.root.findAllByProps({ 'aria-label': '多选' })).toHaveLength(0)
  await act(async () => { renderer.root.findAllByProps({ 'data-recording-transcript-item': 'one' })[0]!.props.onContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: 10, clientY: 10 }) })
  await act(async () => { renderer.root.findByProps({ role: 'menuitem', 'aria-label': '多选' }).props.onClick() })
  expect(renderer.root.findAllByProps({ type: 'checkbox' })[0]!.props.checked).toBe(true)
  await act(async () => { renderer.root.findAllByProps({ type: 'checkbox' })[1]!.props.onChange({ target: { checked: true } }) })
  expect(renderer.root.findAllByProps({ type: 'checkbox' })[1]!.props.checked).toBe(true)
  expect(renderer.root.findByProps({ 'aria-label': '转发' }).props.disabled).toBe(true)
  expect(renderer.root.findByProps({ 'aria-label': '复制链接' }).props.disabled).toBe(true)
  expect(JSON.stringify(renderer.toJSON())).toContain('复制和播放不受影响')
  expect(renderer.root.findByProps({ 'aria-label': '录音多选操作' })).toBeTruthy()
  await act(async () => { renderer.root.findByProps({ 'aria-label': '9月3日' }).props.onClick() })
  expect(renderer.root.findAllByProps({ 'aria-label': '搜索当天转写' })).toHaveLength(0)
  expect(renderer.root.findByProps({ 'aria-label': '搜索' }).props['aria-expanded']).toBe(false)
  expect(renderer.root.findAllByProps({ type: 'checkbox' })).toHaveLength(0)
  expect(renderer.root.findAllByProps({ 'aria-label': '编辑转写（开发中）' })).toHaveLength(0)
  for (const label of ['总结', '时间轴']) {
    await act(async () => { renderer.root.findAllByType('button').find(button => button.children.includes(label))!.props.onClick() })
    const pane = renderer.root.findByProps({ 'aria-label': '录音内容' }).parent!
    expect(pane.props.style.gridTemplateRows).toBe('32px minmax(0,1fr)')
  }
})

it('does not open a comparison for a previously selected date when its response arrives late', async () => {
  vi.setSystemTime(new Date(2026, 8, 4, 12))
  let resolveComparison!: (value: ArkmeRecordingComparison) => void
  mocks.call.mockImplementation(async (operation, params) => {
    if (operation === 'recordings.strategies') return params.action === 'recordings' ? { items: [{ sessionRef: 'owned' }] } : { items: [{ sourceRef: 'source', fileName: 'history.wav', startAtMillis: params.startAtMillis, availability: { strategy: 'available', doubao: 'available' } }] }
    if (operation === 'recordings.calendar') return { days: [] }
    if (operation === 'recordings.summary-model-config') return { options: [] }
    if (operation === 'recordings.compare') return await new Promise(resolve => { resolveComparison = resolve })
    if (operation === 'recordings.day') return { dateStamp: params.dateStamp, transcript: section([item('one')]), summary: { state: 'empty', items: [] }, timeline: { state: 'empty', items: [] } }
    throw new Error(operation)
  })
  await act(async () => { renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />) })
  await act(async () => { renderer.root.findByType(RecordingComparisonMenu).props.onDoubao() })
  expect(renderer.root.findByProps({ 'aria-label': '正在准备转写对比' }).props.disabled).toBe(true)
  const signal = mocks.call.mock.calls.find(([op]) => op === 'recordings.compare')?.[2] as AbortSignal
  await act(async () => { renderer.root.findByProps({ 'aria-label': '9月3日' }).props.onClick() })
  const old = comparison(); old.doubao = section([item('late')])
  await act(async () => { resolveComparison(old) })
  expect(signal.aborted).toBe(true)
  expect(renderer.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  expect(renderer.root.findByProps({ 'aria-label': '转写对比' }).props.disabled).toBe(false)
})

it('keeps comparison discovery available when a recording has no formal transcript text', async () => {
  mocks.call.mockImplementation(async (operation, params) => {
    if (operation === 'recordings.strategies') return params.action === 'recordings' ? { items: [{ sessionRef: 'owned' }] } : { items: [{ sourceRef: 'source', fileName: 'history.wav', startAtMillis: params.startAtMillis, availability: { strategy: 'available', doubao: 'available' } }] }
    if (operation === 'recordings.calendar') return { days: [] }
    if (operation === 'recordings.summary-model-config') return { options: [] }
    if (operation === 'recordings.day') return { dateStamp: params.dateStamp, transcript: section([]), summary: { state: 'empty', items: [] }, timeline: { state: 'empty', items: [] } }
    throw new Error(operation)
  })
  await act(async () => { renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />) })
  expect(renderer.root.findByProps({ 'aria-label': '转写对比' }).props.disabled).toBe(false)
  expect(mocks.call.mock.calls.some(([op]) => op.endsWith('.start'))).toBe(false)
})
