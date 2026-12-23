import { createRecordingTimeContext } from '../src/recording-import-time.js'
import { cloneElement, createRef, useLayoutEffect, useRef, type ReactElement, type Ref } from 'react'
import { FileAudio } from '@phosphor-icons/react/dist/icons/FileAudio'
import { recordingImportBatchID } from '../src/recording-workflow-contract.js'
import { UploadSimple } from '@phosphor-icons/react/dist/icons/UploadSimple'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
  uploadArkmeRecording: vi.fn(),
  lookupArkmeRecordingImport: vi.fn(async () => null),
  inspectArkmeRecordingSelection: vi.fn(),
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
  uploadArkmeRecording: mocks.uploadArkmeRecording,
  lookupArkmeRecordingImport: mocks.lookupArkmeRecordingImport,
}))
vi.mock('../src/client/recordings/recording-import-selection.js', () => ({
  inspectArkmeRecordingSelection: mocks.inspectArkmeRecordingSelection,
  registerNativeRecordingFile: vi.fn(),
}))

vi.mock('../src/client/recordings/recording-import-journal.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/recordings/recording-import-journal.js')>(),
  createImportJournal: () => ({ list: async () => [], change: async () => {} }),
  ownImportQueue: async (_key: string, _signal: AbortSignal, work: () => Promise<void>) => { await work() },
}))

import { ArkmeRecordingImportDialog, type ArkmeRecordingImportDialogHandle } from '../src/client/recordings/ArkmeRecordingImportDialog.js'
import { arkmeTheme } from '../src/client/arkme-theme.js'
import deliveryFixture from './fixtures/recording-delivery.json'
import { parseRecordingDelivery } from '../src/recording-delivery.js'
import { connectArkmeLocale, useArkmeLocale } from '../src/client/locale.js'

// File-selection tests exercise an opened panel, like the real toolbar action.
// Hidden-page ownership and automatic recovery are tested with native Web Locks
// in recording-import-ownership.test.tsx.
function createOpenedDialog(element: ReactElement<{ ref?: Ref<ArkmeRecordingImportDialogHandle> }>, options?: Parameters<typeof create>[1]) {
  function OpenedDialog() {
    useArkmeLocale()
    const ref = useRef<ArkmeRecordingImportDialogHandle>(null)
    useLayoutEffect(() => { ref.current!.open() }, [])
    return cloneElement(element, { ref })
  }
  return create(<OpenedDialog />, options)
}

const tick = async () => { await Promise.resolve(); await Promise.resolve() }

function button(renderer: ReactTestRenderer, label: string): ReactTestInstance {
  const matches = renderer.root.findAll(node => node.type === 'button'
    && node.children.filter(child => typeof child === 'string').join('').trim() === label)
  expect(matches).toHaveLength(1)
  return matches[0]!
}

function renderedText(node: ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : renderedText(child)).join('')
}

function currentSnapshot(items: unknown[] = []) {
  return { items, owner: { state: 'available' as const } }
}

describe('recording import dialog behavior', () => {
  let renderer: ReactTestRenderer

  beforeEach(async () => {
    mocks.lookupArkmeRecordingImport.mockReset().mockResolvedValue(null)
    mocks.callArkme.mockReset().mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: false }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    mocks.uploadArkmeRecording.mockReset().mockResolvedValue({
      kind: 'local', importRef: 'opaque', revision: 1, phase: 'prepared', ownership: 'self',
      fileName: 'A.m4a', fileSize: 1, durationMillis: 1_000, startAtMillis: 1_725_000_000_000,
      endAtMillis: 1_725_000_001_000, progress: 0, status: 'preparing', statusDetail: '准备中',
      createdAtMillis: 1, updatedAtMillis: 1,
    })
    mocks.inspectArkmeRecordingSelection.mockReset().mockResolvedValue({
      ok: true, format: 'M4A', durationMillis: 1_000,
    })
    await act(async () => {
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        onAccepted={() => {}}
      />)
      await tick()
    })
  })

  afterEach(async () => {
    await act(async () => { renderer?.unmount(); await tick() })
    connectArkmeLocale({ getLocale: () => ({ active: 'zh' }), subscribe: () => () => {} })()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function choose(files: File[], confirm = true) {
    const input = renderer.root.findByProps({ 'aria-label': '选择录音文件' })
    await act(async () => {
      input.props.onChange({ target: { files, value: 'selected' } })
      await tick()
    })
    if (confirm) await act(async () => { button(renderer, '确认所选时间与时区').props.onClick(); await tick() })
  }

  it('requires confirmation for an unknown filename instead of treating a suggested time as fact', async () => {
    await choose([new File(['audio'], 'meeting.wav')], false)
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).toContain('未从文件识别到录音时间')
    await act(async () => { button(renderer, '确认所选时间与时区').props.onClick(); await tick() })
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledOnce()
  })

  it('uploads China filename clocks as China instants, independently of the host timezone', async () => {
    await act(async () => { renderer.root.findByProps({ 'aria-label': '录音时间所属时区' }).props.onChange({ target: { value: 'Asia/Shanghai' } }) })
    await choose([new File(['audio'], '20261203095021.WAV')], false)
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording.mock.calls[0]![2]).toBe(Date.parse('2026-12-03T01:50:21Z'))
    expect(mocks.uploadArkmeRecording.mock.calls[0]![4]).toMatchObject({ timeZone: 'UTC' })
  })

  it('pauses an old submitted queue until its missing source timezone is confirmed', async () => {
    const journal = memoryJournal(), file = new File(['audio'], '20261203095021.WAV')
    journal.records.set('legacy', { id: 'legacy', accountKey: 'prod:42', fileName: file.name, fileSize: file.size,
      lastModified: file.lastModified, mimeType: 'audio/wav', source: { kind: 'file', file }, selected: true,
      startAt: '2026-12-03T09:50:21', ownership: 'self', submission: 'old', error: '' })
    await remount(journal)
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).toContain('请确认旧队列')
    expect(journal.records.get('legacy')?.timeContext).toBeUndefined()
  })

  it('requires an explicit offset for a repeated DST time and preserves that choice in the queue', async () => {
    const journal=memoryJournal(); await remount(journal)
    await act(async () => { renderer.root.findByProps({ 'aria-label': '录音时间所属时区' }).props.onChange({ target: { value: 'America/Los_Angeles' } }) })
    await choose([new File(['audio'], '20261101013000.WAV')], false)
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
    await act(async () => { renderer.root.findByProps({ 'aria-label': 'UTC 偏移 20261101013000.WAV' }).props.onChange({ target: { value: '-480' } }); await tick() })
    expect([...journal.records.values()][0]?.timeContext?.startAtMillis).toBe(Date.parse('2026-11-01T09:30Z'))
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording.mock.calls[0]![2]).toBe(Date.parse('2026-11-01T09:30Z'))
  })

  it.each(['2026-12-03T09:50:21', '2026-12-03T23:59:59'])(
    'imports and retries %s even when its start or end is ahead of the system clock', async value => {
      vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-12-03T06:00:00').getTime())
      const journal = memoryJournal(); await remount(journal)
      const name = '20261203095021.WAV'
      await choose([new File(['audio'], name)])
      await act(async () => {
        renderer.root.findByProps({ label: `${name}录音开始时间` }).props.onValueChange(value)
        await tick()
      })
      expect(renderedText(renderer.root)).not.toContain('录音结束时间不能晚于当前时间')
      mocks.uploadArkmeRecording.mockRejectedValueOnce(new Error('录音结束时间不能晚于当前时间'))
      await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
      expect(mocks.uploadArkmeRecording).toHaveBeenCalledOnce()
      await act(async () => {
        renderer.root.findByProps({ 'aria-label': `重试 ${name}` }).props.onClick(); await tick()
      })
      expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(2)
      expect(mocks.uploadArkmeRecording.mock.calls[1]![2]).toBe(new Date(value).getTime())
      expect(renderedText(renderer.root)).not.toContain('录音结束时间不能晚于当前时间')
    },
  )

  it('shows total duration or a dash without exposing internal confirmation states', async () => {
    const partial = { ...parseRecordingDelivery(deliveryFixture.awaiting_end)!, audioDurationMs: 65000 }
    const deliveries = [partial, { ...partial, durationFinal: true },
      { ...partial, audioDurationMs: null }, { ...partial, audioDurationMs: 0, durationFinal: true }]
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((op, ...args) => op === 'recordings.import.list'
      ? currentSnapshot(deliveries.map((delivery, index) => ({
          kind: 'owner', taskKey: `duration-${index}`, sessionRef: `duration-${index}`, ownership: 'self',
          fileName: `时长${index}.wav`, fileSize: 3400, parsedSize: 3400, durationMillis: 999000,
          startAtMillis: 1725000000000, endAtMillis: 1725000065000, createdAtMillis: 1725000000000,
          updatedAtMillis: 1725000065000, progress: null, status: 'processing', statusDetail: '处理中', delivery,
        }))) : original(op, ...args))
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1725000000000} currentUserId={42} onAccepted={() => {}} />)
      await tick()
    })
    const rows = renderer.root.findByProps({ 'aria-label': '待导入录音' }).findAllByProps({ role: 'row' }).slice(1)
    expect(rows).toHaveLength(4)
    expect(renderedText(rows[0]!.children[2] as ReactTestInstance)).toBe('—')
    expect(renderedText(rows[1]!)).toContain('1分5秒')
    expect(renderedText(rows[1]!)).not.toContain('（部分）')
    expect(renderedText(rows[2]!.children[2] as ReactTestInstance)).toBe('—')
    expect(renderedText(rows[3]!)).toContain('0秒')
  })

  it('submits new batches without strategy parameters or account preference reads', async () => {
    let strategy = 'baseline-sd-asr/20261026'
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: false }
      throw new Error(operation)
    })
    const journal = memoryJournal(); await remount(journal)
    await choose([new File(['a'], 'one.m4a'), new File(['b'], 'two.m4a')])
    expect(renderer.root.findAllByProps({ 'aria-label': '录音策略' })).toHaveLength(0)
    let release!: () => void
    mocks.uploadArkmeRecording.mockImplementationOnce(async () => await new Promise(resolve => { release = () => resolve({ kind: 'local', phase: 'accepted' }) }))
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect([...journal.records.values()].every(row => row.submission && row.strategy === undefined)).toBe(true)
    strategy = 'system-sd-asr/v1'
    await act(async () => { release(); await tick() })
    expect(mocks.uploadArkmeRecording.mock.calls.map(call => call[4].strategy)).toEqual([undefined, undefined])
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'recordings.strategies' || call[0] === 'recordings.import.strategies.register')).toHaveLength(0)
    await choose([new File(['c'], 'three.m4a')])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording.mock.calls.at(-1)![4]).not.toHaveProperty('strategy')
  })

  it('imports without depending on the retired account preference', async () => {
    const journal = memoryJournal(); await remount(journal)
    await choose([new File(['a'], 'unsubmitted.m4a')])
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (...args) => { if (args[0] === 'recordings.strategies') throw new Error('设置读取失败'); return original(...args) })
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledOnce()
    expect(mocks.uploadArkmeRecording.mock.calls[0]![4]).not.toHaveProperty('strategy')
    expect(renderedText(renderer.root)).not.toContain('设置读取失败')
  })

  it('uses the native chooser when available and keeps a cancellation quiet', async () => {
    const pick = vi.fn(async () => [])
    const browserPicker = vi.fn(async () => [])
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      arkmeDesktop: { recordingImports: { version: 1, pick } }, showOpenFilePicker: browserPicker,
    }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => true }))
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '选择音频文件' }).props.onClick({ type: 'click', isTrusted: true, detail: 1 })
      await tick()
    })
    expect(pick).toHaveBeenCalledOnce()
    expect(browserPicker).not.toHaveBeenCalled()
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
  })

  it('preserves legacy native strategy registration and v1 headers through retry', async () => {
    const journal = memoryJournal()
    const ids = [recordingImportBatchID(), recordingImportBatchID()]
    for (const [index, id] of ids.entries()) journal.records.set(id, {
      id, accountKey: 'prod:42', fileName: `native-${index}.wav`, fileSize: 1, lastModified: 1, mimeType: 'audio/wav',
      source: { kind: 'desktop', token: String(index) }, selected: true, startAt: '2024-08-30T00:00', timeContext: createRecordingTimeContext('2024-08-30T00:00', 'UTC', 'UTC'), ownership: 'self', error: '',
      submission: 'legacy-submission', strategy: 'system-sd-asr/v1',
    })
    const original = mocks.callArkme.getMockImplementation()!
    let registered = false, fail = true
    const register = vi.fn(async () => { registered = true })
    register.mockRejectedValueOnce(new Error('策略登记保存失败'))
    mocks.callArkme.mockImplementation(async (operation, ...args) => {
      if (operation === 'recordings.import.strategies.register') return register()
      return original(operation, ...args)
    })
    // Frozen v1 desktop whitelist: any newly added header must fail this test.
    const allowed = new Set(['content-type', 'x-arkme-file-name', 'x-arkme-start-at', 'x-arkme-belong-user', 'x-arkme-recording-kind', 'x-arkme-import-batch', 'x-arkme-import-task'])
    const upload = vi.fn(async (_token: string, request: { headers: Record<string, string> }) => {
      expect(registered).toBe(true)
      expect(Object.keys(request.headers).every(key => allowed.has(key.toLowerCase()))).toBe(true)
      if (fail) throw new Error('网络中断')
      return { ...await mocks.uploadArkmeRecording.getMockImplementation()!(), fileName: `native-${_token}.wav`, importRef: `native-${_token}` }
    })
    vi.stubGlobal('window', Object.assign(new EventTarget(), { arkmeDesktop: { recordingImports: {
      version: 1, upload, stat: async (token: string) => ({ name: `native-${token}.wav`, size: 1, lastModified: 1 }),
    } } }))
    await remount(journal) // Legacy submissions resume automatically.
    expect(upload).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).toContain('策略登记保存失败')
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(upload).toHaveBeenCalledTimes(2)
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
    const saved = [...journal.records.values()]
    expect(saved.every(row => row.strategy === 'system-sd-asr/v1')).toBe(true)
    fail = false; registered = false
    mocks.callArkme.mockImplementation(async (operation, ...args) => {
      if (operation === 'recordings.strategies') throw new Error('restored tasks must not reread settings')
      if (operation === 'recordings.import.strategies.register') return register()
      return original(operation, ...args)
    })
    await remount(journal)
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(upload).toHaveBeenCalledTimes(4)
    await act(async () => { await vi.waitFor(() => expect(journal.records.size, JSON.stringify([...journal.records.values()].map(row => row.error))).toBe(0)) })
    expect(mocks.callArkme.mock.calls.filter(([name]) => name === 'recordings.import.strategies.register').map(([, params]) => params)).toEqual([
      { expectedUserId: 42, tasks: ids.map(taskId => ({ taskId, strategy: 'system-sd-asr/v1' })) },
      { expectedUserId: 42, tasks: ids.map(taskId => ({ taskId, strategy: 'system-sd-asr/v1' })) },
      { expectedUserId: 42, tasks: ids.map(taskId => ({ taskId, strategy: 'system-sd-asr/v1' })) },
    ])
  })

  it('surfaces native picker failures without opening a competing browser chooser', async () => {
    const pick = vi.fn(async () => { throw new Error('系统文件选择窗口未能打开') })
    const browserPicker = vi.fn(async () => [])
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      arkmeDesktop: { recordingImports: { version: 1, pick } }, showOpenFilePicker: browserPicker,
    }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => true }))
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '选择音频文件' }).props.onClick({ type: 'click', isTrusted: true, detail: 1 })
      await tick()
    })
    expect(browserPicker).not.toHaveBeenCalled()
    expect(renderer.root.findAllByProps({ role: 'alert' }).some(node => renderedText(node).includes('系统文件选择窗口未能打开'))).toBe(true)
  })

  function memoryJournal() {
    const records = new Map<string, import('../src/client/recordings/recording-import-journal.js').ImportQueueRecord>()
    return {
      records,
      list: async (key: string) => [...records.values()].filter(row => row.accountKey === key).map(row => ({ ...row })),
      change: vi.fn(async (upserts: import('../src/client/recordings/recording-import-journal.js').ImportQueueRecord[], removals: string[]) => {
        removals.forEach(id => records.delete(id)); upserts.forEach(row => records.set(row.id, { ...row }))
      }),
    }
  }
  async function remount(journal: ReturnType<typeof memoryJournal>, userId = 42) {
    await act(async () => { renderer.unmount(); await tick() })
    await act(async () => {
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog importPath="/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={userId} journal={journal} onAccepted={() => {}} />)
      await tick()
    })
  }
  it('preserves editing a failed submitted file by cancelling its old identity before creating a new candidate', async () => {
    const journal=memoryJournal(); await remount(journal)
    mocks.uploadArkmeRecording.mockRejectedValueOnce(new Error('stage failed'))
    await choose([new File(['a'],'editable.m4a')])
    await act(async()=>{button(renderer,'导入').props.onClick();await tick()})
    const old=[...journal.records.values()][0]!
    expect(old.submission).toBeTruthy()
    await act(async()=>{renderer.root.findByProps({label:'editable.m4a录音开始时间'}).props.onValueChange('2024-09-01T10:00');await tick()})
    const edited=[...journal.records.values()][0]!
    expect(edited.id).not.toBe(old.id);expect(edited.submission).toBeUndefined();expect(edited.batch).toBeUndefined()
    expect(edited.source).toEqual(old.source);expect(edited.startAt).toBe('2024-09-01T10:00')
    expect(mocks.callArkme).toHaveBeenCalledWith('recordings.import.tasks.cancel',{taskId:old.id,expectedUserId:42},expect.any(AbortSignal))
    await act(async()=>{button(renderer,'导入').props.onClick();await tick()})
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(2)
    expect(mocks.uploadArkmeRecording.mock.calls[1]![4].clientTaskId).toBe(edited.id)
  })

  it('restores unsubmitted candidates without uploading or losing start and ownership', async () => {
    const journal = memoryJournal(); await remount(journal)
    await choose([new File(['a'], 'candidate.m4a')])
    const record = [...journal.records.values()][0]!
    expect(record.submission).toBeUndefined()
    await remount(journal)
    expect(renderedText(renderer.root)).toContain('candidate.m4a')
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
    expect(renderer.root.findByProps({ label: 'candidate.m4a录音开始时间' }).props.value).toBe(record.startAt)
    await remount(journal, 43)
    expect(renderedText(renderer.root)).not.toContain('candidate.m4a')
  })
  it('resumes a submitted but not locally copied file after remount, retaining batch identity', async () => {
    const journal = memoryJournal(); await remount(journal)
    mocks.callArkme.mockImplementation(async operation => operation === 'recordings.strategies' ? { userId: 42, strategy: 'system-sd-asr/v1' } : operation === 'recordings.workflow' ? { supported: true }
      : operation === 'recordings.import.preflight' ? { duplicateFileNames: [] } : currentSnapshot())
    mocks.uploadArkmeRecording.mockImplementationOnce(async () => await new Promise(() => {}))
    await choose([new File(['a'], 'resumed.m4a')])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    const record = [...journal.records.values()][0]!
    expect(record.submission).toBeTruthy(); expect(record.batch).toBeTruthy()
    await remount(journal)
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(2)
    expect(mocks.uploadArkmeRecording.mock.calls[1]![4]).toMatchObject({ batch: record.batch, clientTaskId: record.id })
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'recordings.strategies' || call[0] === 'recordings.import.strategies.register')).toHaveLength(0)
    expect(journal.records.size).toBe(0)
  })
  it('reconciles a lost Host reply before touching an unavailable source', async () => {
    const journal = memoryJournal(); await remount(journal)
    await choose([new File(['a'], 'accepted.m4a')])
    const record = [...journal.records.values()][0]!
    record.submission = 'submitted'
    record.source = { kind: 'handle', handle: { kind: 'file', name: record.fileName, getFile: vi.fn(), queryPermission: vi.fn(async () => 'denied' as const), requestPermission: vi.fn() } }
    mocks.lookupArkmeRecordingImport.mockResolvedValueOnce({ ...await mocks.uploadArkmeRecording.getMockImplementation()!(), importRef: 'receipt', phase: 'accepted', fileName: record.fileName } as never)
    await remount(journal)
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
    expect(record.source.handle.queryPermission).not.toHaveBeenCalled()
    expect(journal.records.size).toBe(0)
  })
  it('retains the file and blocks network upload when the durable write fails', async () => {
    const journal = memoryJournal(); await remount(journal)
    await choose([new File(['a'], 'disk-full.m4a')])
    journal.change.mockRejectedValue(new Error('磁盘已满'))
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).toContain('队列尚未保存')
    expect(renderedText(renderer.root)).toContain('disk-full.m4a')
  })
  it('pauses only a permission-lost file and resumes it from the access button', async () => {
    const journal = memoryJournal(); await remount(journal)
    const files = [new File(['a'], 'permission.m4a'), new File(['b'], 'ready.m4a')]
    await choose(files)
    const records = [...journal.records.values()]
    for (const row of records) row.submission = 'submitted'
    let allowed = false
    records[0]!.source = { kind: 'handle', handle: { kind: 'file', name: files[0]!.name,
      getFile: async () => files[0]!, queryPermission: async () => allowed ? 'granted' : 'prompt',
      requestPermission: async () => { allowed = true; return 'granted' } } }
    await remount(journal)
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(1)
    expect(mocks.uploadArkmeRecording.mock.calls[0]![1].name).toBe('ready.m4a')
    await act(async () => { button(renderer, '恢复访问').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(2)
    expect(journal.records.size).toBe(0)
  })

  it('assigns manually submitted files one batch only after capability confirmation', async () => {
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: true }
      throw new Error('unexpected')
    })
    await choose([new File(['a'], 'A.m4a', { type: 'audio/mp4' }), new File(['b'], 'B.m4a', { type: 'audio/mp4' })])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    const batches = mocks.uploadArkmeRecording.mock.calls.map(call => call[4].batch)
    expect(batches).toHaveLength(2)
    expect(batches[0]).toMatchObject({ itemIndex: 0, itemCount: 2 })
    expect(batches[1]).toMatchObject({ batchId: batches[0].batchId, itemIndex: 1, itemCount: 2 })
    expect(mocks.callArkme.mock.calls.some(call => call[0] === 'recordings.generate')).toBe(false)
  })

  it('keeps an ordinary upload when Host reports the workflow contract unsupported', async () => {
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: false }
      throw new Error('unexpected')
    })
    await choose([new File(['a'], 'A.m4a', { type: 'audio/mp4' })])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledOnce()
    expect(mocks.uploadArkmeRecording.mock.calls[0]![4].batch).toBeUndefined()
  })

  it.each(['网络连接失败', '登录已过期，请重新登录', '服务暂时不可用'])(
    'keeps selected files without uploading when capability discovery fails: %s', async message => {
      let capabilityError = true
      mocks.callArkme.mockImplementation(async operation => {
        if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
        if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
        if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') {
          if (capabilityError) throw new Error(message)
          return { supported: true }
        }
        throw new Error('unexpected')
      })
      const files = [new File(['a'], 'A.m4a', { type: 'audio/mp4' }), new File(['b'], 'B.m4a', { type: 'audio/mp4' })]
      await choose(files)
      await act(async () => { button(renderer, '导入').props.onClick(); await tick() })

      expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
      expect(renderedText(renderer.root.findByProps({ role: 'alert' }))).toContain(message)
      expect(renderedText(renderer.root.findByProps({ 'aria-label': '待导入录音' }))).toContain('A.m4a')
      expect(renderedText(renderer.root.findByProps({ 'aria-label': '待导入录音' }))).toContain('B.m4a')
      expect(button(renderer, '导入').props.disabled).toBeFalsy()
      expect(renderedText(renderer.root)).not.toContain('录音仍可导入；完成通知与自动整理暂不可用。')

      capabilityError = false
      await act(async () => { button(renderer, '导入').props.onClick(); await tick() })

      expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(2)
      const uploads = mocks.uploadArkmeRecording.mock.calls
      expect(uploads.map(call => call[1])).toEqual(files)
      expect(uploads[0]![4].batch).toMatchObject({ batchId: expect.any(String), itemIndex: 0, itemCount: 2 })
      expect(uploads[1]![4].batch).toMatchObject({ batchId: uploads[0]![4].batch.batchId, itemIndex: 1, itemCount: 2 })
      expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
    },
  )

  it('matches the desktop modal chrome with the upload-dialog close control', () => {
    expect(renderer.root.findAll(node => node.type === 'button' && node.props['aria-label'] === '关闭上传文件')).toHaveLength(1)
    expect(renderer.root.findByType('dialog').props.style).toMatchObject({ border: 0, outline: 'none' })
  })

  it('matches the desktop upload hierarchy without a second empty-file action and keeps only rows scrollable', async () => {
    expect(renderer.root.findAllByType(FileAudio)).toHaveLength(0)
    expect(JSON.stringify(renderer.toJSON())).not.toContain('暂无文件')
    expect(renderer.root.findAll(node => node.type === 'button' && renderedText(node) === '添加文件')).toHaveLength(0)

    await choose([new File(['a'], 'A.m4a', { type: 'audio/mp4' })])

    const table = renderer.root.findByProps({ 'aria-label': '待导入录音' })
    expect(table.props.style).toMatchObject({ width: '100%' })
    const tableScroll = renderer.root.findByProps({ 'data-arkme-recording-import-table-scroll': true })
    expect(tableScroll.props.style).toMatchObject({ minHeight: 0, overflow: 'auto' })
    const header = table.findAllByProps({ role: 'row' })[0]!
    expect(header.props.style).toMatchObject({ position: 'sticky', top: 0 })
    expect(renderedText(header)).toContain('共 1 个 · 已选 1 个')
    expect(header.findByProps({ 'aria-label': '全选' })).toBeDefined()
    const stagedRow = table.findAllByProps({ role: 'row' })[1]!
    expect(stagedRow.findAllByType(FileAudio)).toHaveLength(0)
    for (const index of [2, 3, 5]) {
      expect((stagedRow.children[index] as ReactTestInstance).props.style)
        .toMatchObject({ display: 'grid', placeItems: 'center' })
    }
    expect((stagedRow.children[4] as ReactTestInstance).props.style)
      .toMatchObject({ display: 'grid', justifySelf: 'center' })
    expect((stagedRow.children[5] as ReactTestInstance).props.style)
      .toMatchObject({ fontSize: 12, fontWeight: 500, textAlign: 'center' })
    expect(renderer.root.findByProps({ 'aria-label': '选择 A.m4a' }).props.style).toMatchObject({
      width: 15,
      height: 15,
    })
    expect(button(renderer, '导入').findAllByType(UploadSimple)).toHaveLength(1)
    expect(button(renderer, '导入').parent?.props['data-arkme-recording-dropzone']).toBe(true)
    expect(renderer.root.findAllByType('footer')).toHaveLength(0)
  })

  it('keeps the desktop drop zone as the only empty upload entry while the owner read settles', async () => {
    await act(async () => { renderer.unmount(); await tick() })
    let resolveList!: (value: ReturnType<typeof currentSnapshot>) => void
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return await new Promise<ReturnType<typeof currentSnapshot>>(resolve => { resolveList = resolve })
      throw new Error(`unexpected operation: ${String(operation)}`)
    })

    await act(async () => {
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        onAccepted={() => {}}
      />)
      await tick()
    })

    expect(JSON.stringify(renderer.toJSON())).not.toContain('正在读取上传任务…')
    expect(JSON.stringify(renderer.toJSON())).not.toContain('暂无文件')

    await act(async () => { resolveList(currentSnapshot()); await tick() })

    expect(JSON.stringify(renderer.toJSON())).not.toContain('暂无文件')
  })

  it('keeps local tasks actionable and retries when the Audio owner view is incomplete', async () => {
    await act(async () => { renderer.unmount(); await tick() })
    vi.useFakeTimers()
    mocks.callArkme.mockClear()
    const active = {
      kind: 'local' as const, importRef: 'local-active', revision: 2, phase: 'failed' as const,
      ownership: 'self' as const, fileName: '待重试.m4a', fileSize: 2_048, durationMillis: 3_000,
      startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_003_000, progress: .5,
      status: 'failed' as const, statusDetail: '上传失败', retryable: true,
      createdAtMillis: 1, updatedAtMillis: 2,
    }
    mocks.callArkme.mockImplementation(async operation => {
      if (operation !== 'recordings.import.list') throw new Error(`unexpected operation: ${String(operation)}`)
      const listCalls = mocks.callArkme.mock.calls.filter(([name]) => name === 'recordings.import.list').length
      return listCalls === 1
        ? { items: [active], owner: { state: 'unavailable', message: 'Audio 上传任务读取失败，请稍后重试' } }
        : currentSnapshot([active])
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        onAccepted={() => {}}
      />)
      await tick()
    })

    expect(renderer.root.findByProps({ 'aria-label': '重试 待重试.m4a' })).toBeDefined()
    expect(renderedText(renderer.root.findByProps({ role: 'alert' }))).toContain('Audio 上传任务读取失败')
    expect(JSON.stringify(renderer.toJSON())).not.toContain('暂无文件')

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); await tick() })

    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.list'))
      .toHaveLength(2)
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
  })

  it('uses the desktop drag overlay instead of only tinting the drop zone', async () => {
    const dropzone = renderer.root.findByProps({ 'data-arkme-recording-dropzone': true })

    await act(async () => { dropzone.props.onDragEnter({ preventDefault: vi.fn() }); await tick() })

    expect(JSON.stringify(renderer.toJSON())).toContain('松开上传至 Arkme')
  })

  it('exposes one dialog interface for the toolbar and empty-timeline import entries', async () => {
    await act(async () => { renderer.unmount(); await tick() })
    const ref = createRef<ArkmeRecordingImportDialogHandle>()
    const showModal = vi.fn()
    const focus = vi.fn()
    await act(async () => {
      renderer = create(<ArkmeRecordingImportDialog
        ref={ref}
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        onAccepted={() => {}}
      />, { createNodeMock: element => element.type === 'dialog' ? { showModal, close: vi.fn(), focus } : null })
      await tick()
    })

    await act(async () => { ref.current?.open(); await tick() })

    expect(showModal).toHaveBeenCalledOnce()
    expect(focus).toHaveBeenCalledOnce()
  })

  it('deduplicates same-name files by the Audio owner rule inside one browser selection', async () => {
    const first = new File(['same'], '会议.m4a', { type: 'audio/mp4' })
    const second = new File(['different-size'], '会议.m4a', { type: 'audio/mp4' })

    await choose([first, second])

    expect(renderer.root.findAll(node => typeof node.props?.['aria-label'] === 'string'
      && node.props['aria-label'] === '选择 会议.m4a')).toHaveLength(1)
    expect(mocks.inspectArkmeRecordingSelection).toHaveBeenCalledTimes(1)
    expect(renderedText(renderer.root.findByProps({ role: 'alert' }))).toContain('同一批次不能包含同名录音：会议.m4a')
  })

  it('uses the desktop case-insensitive file-name identity when staging duplicates', async () => {
    const first = new File(['same'], 'Meeting.WAV', { type: 'audio/wav' })
    const second = new File(['different-size'], 'meeting.wav', { type: 'audio/wav' })

    await choose([first, second])

    expect(renderer.root.findAllByProps({ 'aria-label': '选择 Meeting.WAV' })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'aria-label': '选择 meeting.wav' })).toHaveLength(0)
    expect(mocks.inspectArkmeRecordingSelection).toHaveBeenCalledTimes(1)
    expect(renderedText(renderer.root.findByProps({ role: 'alert' }))).toContain('meeting.wav')
  })

  it('reserves staged file names synchronously across rapid add events', async () => {
    const input = renderer.root.findByProps({ 'aria-label': '选择录音文件' })
    const first = new File(['first'], '连续添加.m4a', { type: 'audio/mp4' })
    const second = new File(['second'], '连续添加.m4a', { type: 'audio/mp4' })

    await act(async () => {
      input.props.onChange({ target: { files: [first], value: 'first' } })
      input.props.onChange({ target: { files: [second], value: 'second' } })
      await tick()
    })

    expect(renderer.root.findAllByProps({ 'aria-label': '选择 连续添加.m4a' })).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.preflight'))
      .toHaveLength(1)
  })

  it('checks Audio-owner duplicates when files are added and only removes duplicates after confirmation', async () => {
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: ['A.m4a'] }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })

    await choose([
      new File(['a'], 'A.m4a', { type: 'audio/mp4' }),
      new File(['b'], 'B.m4a', { type: 'audio/mp4' }),
    ])

    expect(mocks.callArkme).toHaveBeenCalledWith(
      'recordings.import.preflight',
      { fileNames: ['A.m4a', 'B.m4a'] },
      expect.any(AbortSignal),
    )
    const duplicateDialog = renderer.root.findByProps({ 'aria-label': '重复录音文件' })
    expect(renderedText(duplicateDialog)).toContain('A.m4a')
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()

    await act(async () => { button(renderer, '跳过并继续').props.onClick(); await tick() })

    expect(JSON.stringify(renderer.toJSON())).not.toContain('A.m4a')
    expect(JSON.stringify(renderer.toJSON())).toContain('B.m4a')
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
  })

  it('does not retain a stale duplicate verdict after the staged row is removed and selected again', async () => {
    let preflightCalls = 0
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: false }
      if (operation === 'recordings.import.preflight') {
        preflightCalls += 1
        return { duplicateFileNames: preflightCalls === 1 ? ['A.m4a'] : [] }
      }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    const file = new File(['a'], 'A.m4a', { type: 'audio/mp4' })

    await choose([file])
    expect(renderer.root.findByProps({ 'aria-label': '重复录音文件' })).toBeDefined()
    await act(async () => { renderer.root.findByProps({ 'aria-label': '删除 A.m4a' }).props.onClick(); await tick() })
    expect(renderer.root.findAllByProps({ 'aria-label': '重复录音文件' })).toHaveLength(0)

    await choose([file])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })

    expect(preflightCalls).toBe(3)
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledOnce()
  })

  it('bounds metadata reads to two while allowing a ready file to pass a slow cloud file', async () => {
    let releaseFirst!: () => void
    let releaseSecond!: () => void
    mocks.inspectArkmeRecordingSelection.mockReset().mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { releaseFirst = resolve })
      return { ok: true, format: 'M4A', durationMillis: 1_000 }
    }).mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { releaseSecond = resolve })
      return { ok: true, format: 'M4A', durationMillis: 1_000 }
    }).mockResolvedValue({ ok: true, format: 'M4A', durationMillis: 1_000 })

    await choose([
      new File(['a'], 'A.m4a', { type: 'audio/mp4' }),
      new File(['b'], 'B.m4a', { type: 'audio/mp4' }),
      new File(['c'], 'C.m4a', { type: 'audio/mp4' }),
    ])
    expect(mocks.inspectArkmeRecordingSelection).toHaveBeenCalledTimes(2)

    await act(async () => { releaseSecond(); await tick() })
    expect(mocks.inspectArkmeRecordingSelection).toHaveBeenCalledTimes(3)
    expect(renderedText(renderer.root.findByProps({ 'aria-label': 'A.m4a数据归属' }).parent!)).toContain('正在准备')
    expect(renderedText(renderer.root.findByProps({ 'aria-label': 'C.m4a数据归属' }).parent!)).toContain('待导入')
    await act(async () => { releaseFirst(); await tick() })
  })

  it('stops queued browser inspection when the account-scoped import owner unmounts', async () => {
    let releaseFirst!: () => void
    mocks.inspectArkmeRecordingSelection.mockReset().mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { releaseFirst = resolve })
      return { ok: true, format: 'M4A', durationMillis: 1_000 }
    }).mockImplementationOnce(async () => await new Promise(() => undefined))
    await choose([
      new File(['a'], 'A.m4a', { type: 'audio/mp4' }),
      new File(['b'], 'B.m4a', { type: 'audio/mp4' }),
      new File(['c'], 'C.m4a', { type: 'audio/mp4' }),
    ])
    expect(mocks.inspectArkmeRecordingSelection).toHaveBeenCalledTimes(2)
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })

    await act(async () => { renderer.unmount(); releaseFirst(); await tick() })

    expect(mocks.inspectArkmeRecordingSelection).toHaveBeenCalledTimes(2)
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
  })

  it('accepts a batch immediately during cloud preparation and uploads once without another click', async () => {
    let ready!: () => void
    mocks.inspectArkmeRecordingSelection.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { ready = resolve })
      return { ok: true, format: 'M4A', durationMillis: 1_000 }
    })
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: true }
      throw new Error('unexpected')
    })
    const cloud = new File(['a'], 'cloud.m4a')
    const local = new File(['b'], 'local.m4a')
    await choose([cloud, local])
    const submit = button(renderer, '导入')
    expect(submit.props.disabled).toBeFalsy()
    await act(async () => { submit.props.onClick(); submit.props.onClick(); await tick() })

    expect(renderedText(renderer.root.findByProps({ 'aria-label': '录音导入队列' }))).toContain('已加入导入队列 · 2 个文件，正在准备 1 个')
    expect(renderer.root.findByProps({ label: 'cloud.m4a录音开始时间' }).props.disabled).toBe(true)
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
    expect(mocks.inspectArkmeRecordingSelection).toHaveBeenCalledTimes(2)

    // Files selected later must not silently join the already-submitted batch.
    await choose([new File(['c'], 'later.m4a')])
    await act(async () => { ready(); await tick() })
    expect(mocks.uploadArkmeRecording.mock.calls.map(call => call[1])).toEqual([cloud, local])
    expect(mocks.uploadArkmeRecording.mock.calls.map(call => call[4].batch.itemCount)).toEqual([2, 2])
    expect(renderer.root.findByProps({ 'aria-label': '选择 later.m4a' })).toBeDefined()
  })

  it('queues forty files then twelve more while the first upload is busy, with separate fixed manifests', async () => {
    let release!: () => void
    const accepted = await mocks.uploadArkmeRecording()
    mocks.uploadArkmeRecording.mockClear()
    mocks.uploadArkmeRecording.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve })
      return accepted
    })
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: true }
      throw new Error('unexpected')
    })
    const first = Array.from({ length: 40 }, (_, i) => new File(['a'], `first-${i}.m4a`))
    const second = Array.from({ length: 12 }, (_, i) => new File(['b'], `second-${i}.m4a`))
    await choose(first)
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(1)
    await choose(second)
    expect(button(renderer, '导入').props.disabled).toBe(false)
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(1)
    const registrations = mocks.callArkme.mock.calls.filter(call => call[0] === 'recordings.import.tasks.register')
    expect(registrations.map(call => call[1].tasks.length)).toEqual([40, 12])
    expect(renderer.root.findByProps({ label: 'second-0.m4a录音开始时间' }).props.disabled).toBe(true)
    expect(renderedText(renderer.root.findByProps({ 'aria-label': '录音导入队列' }))).toContain('排队 51 个')
    await act(async () => { release(); await tick() })
    const calls = mocks.uploadArkmeRecording.mock.calls
    expect(calls.map(call => call[1])).toEqual([...first, ...second])
    expect(new Set(calls.slice(0, 40).map(call => call[4].batch.batchId)).size).toBe(1)
    expect(new Set(calls.slice(40).map(call => call[4].batch.batchId)).size).toBe(1)
    expect(calls[0]![4].batch.batchId).not.toBe(calls[40]![4].batch.batchId)
    expect(calls.slice(0, 40).map(call => call[4].batch.itemIndex)).toEqual(first.map((_, i) => i))
    expect(calls.slice(40).every(call => call[4].batch.itemCount === 12)).toBe(true)
  }, 15_000)

  it('does not let an older batch unlock a retry that was queued while another file was uploading', async () => {
    let releaseSecond!: () => void
    let releaseRetry!: () => void
    const accepted = await mocks.uploadArkmeRecording()
    mocks.uploadArkmeRecording.mockClear()
    mocks.uploadArkmeRecording
      .mockRejectedValueOnce(new Error('temporary network error'))
      .mockImplementationOnce(async () => {
        await new Promise<void>(resolve => { releaseSecond = resolve })
        return accepted
      })
      .mockImplementationOnce(async () => {
        await new Promise<void>(resolve => { releaseRetry = resolve })
        return accepted
      })
    await choose([new File(['a'], 'retry.m4a'), new File(['b'], 'busy.m4a')])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(2)
    await act(async () => { renderer.root.findByProps({ 'aria-label': '重试 retry.m4a' }).props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(2)
    await act(async () => { releaseSecond(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(3)
    expect(renderer.root.findByProps({ 'aria-label': '删除 retry.m4a' }).props.disabled).toBe(true)
    expect(renderer.root.findAllByProps({ 'aria-label': '选择 retry.m4a' })).toHaveLength(0)
    expect(renderer.root.findAll(node => node.type === 'button' && renderedText(node) === '导入')).toHaveLength(0)
    await act(async () => { releaseRetry(); await tick() })
  })

  it('does not start later submitted batches after the account-scoped dialog unmounts', async () => {
    let release!: () => void
    const accepted = await mocks.uploadArkmeRecording()
    mocks.uploadArkmeRecording.mockClear()
    mocks.uploadArkmeRecording.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve })
      return accepted
    })
    await choose([new File(['a'], 'first.m4a')])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    await choose([new File(['b'], 'second.m4a')])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    await act(async () => { renderer.unmount(); release(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(1)
  })

  it('excludes unreadable files before freezing a batch and can retry only the failed file', async () => {
    mocks.inspectArkmeRecordingSelection.mockImplementation(async file => file.name === 'cloud.m4a'
      ? { ok: false, message: '文件暂时无法读取' }
      : { ok: true, format: 'M4A', durationMillis: 1_000 })
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: true }
      throw new Error('unexpected')
    })
    const cloud = new File(['a'], 'cloud.m4a')
    const local = new File(['b'], 'local.m4a')
    await choose([cloud, local])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledOnce()
    expect(mocks.uploadArkmeRecording.mock.calls[0]![1]).toBe(local)
    expect(mocks.uploadArkmeRecording.mock.calls[0]![4].batch).toMatchObject({ itemCount: 1, itemIndex: 0 })
    expect(renderedText(renderer.root)).toContain('文件暂时无法读取')

    mocks.inspectArkmeRecordingSelection.mockResolvedValue({ ok: true, format: 'M4A', durationMillis: 1_000 })
    await act(async () => { renderer.root.findByProps({ 'aria-label': '重试 cloud.m4a' }).props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(2)
    expect(mocks.uploadArkmeRecording.mock.calls[1]![1]).toBe(cloud)
    expect(mocks.uploadArkmeRecording.mock.calls[1]![4].batch).toMatchObject({ itemCount: 1, itemIndex: 0 })
    expect(mocks.uploadArkmeRecording.mock.calls[1]![4].batch.batchId)
      .not.toBe(mocks.uploadArkmeRecording.mock.calls[0]![4].batch.batchId)
  })

  it('keeps the original fixed batch identity when a browser upload fails and is retried', async () => {
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: true }
      throw new Error('unexpected')
    })
    mocks.uploadArkmeRecording.mockRejectedValueOnce(new Error('网络中断，请重试'))
    await choose([new File(['a'], 'A.m4a'), new File(['b'], 'B.m4a')])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    const first = mocks.uploadArkmeRecording.mock.calls[0]!
    expect(first[4].batch).toMatchObject({ itemCount: 2, itemIndex: 0 })
    expect(renderer.root.findByProps({ label: 'A.m4a录音开始时间' }).props.disabled).toBe(true)
    await act(async () => { renderer.root.findByProps({ 'aria-label': '重试 A.m4a' }).props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledTimes(3)
    expect(mocks.uploadArkmeRecording.mock.calls[2]![4].batch).toEqual(first[4].batch)
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.workflow')).toHaveLength(1)
  })

  it('does not create an empty remote batch when no files pass preparation', async () => {
    mocks.inspectArkmeRecordingSelection.mockRejectedValue(new Error('unreadable'))
    await choose([new File(['a'], 'cloud.m4a')])
    expect(renderer.root.findAll(node => node.type === 'button' && renderedText(node) === '导入')).toHaveLength(0)
    await act(async () => { renderer.root.findByProps({ 'aria-label': '重试 cloud.m4a' }).props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'recordings.workflow')).toBe(false)
    expect(renderedText(renderer.root)).toContain('文件未能完成准备')
    expect(renderer.root.findByProps({ 'aria-label': '重试 cloud.m4a' }).props.disabled).toBe(false)
  })

  it('uses the current eight-column desktop table and keeps the time editor under the file name', async () => {
    await choose([new File(['a'], 'A.m4a', { type: 'audio/mp4' })])

    const table = renderer.root.findByProps({ 'aria-label': '待导入录音' })
    const rows = table.findAllByProps({ role: 'row' })
    expect(rows[0]?.children).toHaveLength(8)
    expect(rows[1]?.children).toHaveLength(8)
    expect(rows[1]?.children[1]).toMatchObject({
      props: { style: expect.objectContaining({ display: 'grid' }) },
    })
    expect(rows[1]?.findByProps({ label: 'A.m4a录音开始时间' })).toBeDefined()
    expect(rows[1]?.findByProps({ 'aria-label': 'A.m4a录音结束时间' })).toBeDefined()
    expect(renderedText(rows[1]!)).toContain('待导入')
    expect(renderedText(rows[1]!)).not.toContain('待上传')
    expect(renderedText(rows[1]!)).toContain('1B')
    expect(renderedText(rows[1]!)).toContain('1秒')
    expect(renderedText(rows[1]!)).not.toContain('00:00:01')
    expect(renderedText(renderer.root.findAllByProps({ role: 'row' })[0]!)).not.toContain('录音时间')
    expect(JSON.stringify(renderer.toJSON())).not.toContain('返回上传')
    expect(renderedText(rows[0]!)).toContain('处理耗时')
  })

  it('renders the desktop business-progress popover and its close interaction', async () => {
    const startAtMillis = new Date(2026, 7, 26, 2, 47, 11).getTime()
    vi.useFakeTimers()
    vi.setSystemTime(startAtMillis + 12_000)
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot([{
        kind: 'owner', taskKey: 'owner-task', sessionRef: 'session-opaque',
        fileName: '后台.m4a', fileSize: 2_048, parsedSize: 2_048,
        durationMillis: 3_000, progress: .5, ownership: 'other', createdAtMillis: startAtMillis - 12_000,
        updatedAtMillis: startAtMillis - 2_000, startAtMillis, endAtMillis: startAtMillis + 3_000,
        status: 'transcribing', statusDetail: '转写中',
        importProgress: {
          status: 'processing', totalDurationMillis: 12_000, serverNowMillis: startAtMillis + 12_000,
          observedAtMillis: startAtMillis + 12_000,
          rows: [
            { code: 'upload', status: 'completed', startedAtMillis: startAtMillis, endedAtMillis: startAtMillis + 2_000, durationMillis: 2_000, provider: '', model: '', modelVersion: '', modelDurationMillis: 0, nextRelation: 'continuous', relationDurationMillis: 0 },
            { code: 'import', status: 'completed', startedAtMillis: startAtMillis + 2_000, endedAtMillis: startAtMillis + 4_000, durationMillis: 2_000, provider: '', model: '', modelVersion: '', modelDurationMillis: 0, nextRelation: 'wait', relationDurationMillis: 2_000 },
            { code: 'voice_recognition', status: 'completed', startedAtMillis: startAtMillis + 6_000, endedAtMillis: startAtMillis + 8_000, durationMillis: 2_000, provider: 'sensevoice', model: 'fsmn-campplus', modelVersion: 'v1', modelDurationMillis: 0, nextRelation: 'wait', relationDurationMillis: 1_000 },
            { code: 'primary_transcript', status: 'completed', startedAtMillis: startAtMillis + 9_000, endedAtMillis: startAtMillis + 11_000, durationMillis: 2_000, provider: 'sensevoice', model: 'sensevoice-small', modelVersion: 'v2', modelDurationMillis: 2_900, nextRelation: 'sidecar', relationDurationMillis: 0 },
            { code: 'enhancement_transcript', status: 'processing', startedAtMillis: startAtMillis + 11_000, endedAtMillis: 0, durationMillis: 1_000, provider: 'doubao', model: '', modelVersion: '', modelDurationMillis: 0, nextRelation: 'sidecar', relationDurationMillis: 0 },
          ],
        },
      }])
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        onAccepted={() => {}}
      />)
      await tick()
    })

    const tables = renderer.root.findAllByProps({ 'aria-label': '待导入录音' })
    expect(tables).toHaveLength(1)
    const taskRow = tables[0]!.findAllByProps({ role: 'row' })[1]!
    expect(taskRow.children).toHaveLength(8)
    expect(renderedText(taskRow)).toContain('后台.m4a')
    expect(renderedText(taskRow)).toContain('2KB')
    expect(renderedText(taskRow)).toContain('3秒')
    expect(renderedText(taskRow)).toContain('他人')
    expect(taskRow.findByProps({ label: '后台.m4a录音开始时间' }).props.value).toBe('2026-08-26T02:47:11')
    expect(renderedText(taskRow)).toContain('02:47:14')
    expect(renderedText(taskRow)).toContain('转写中')
    const statusCell = taskRow.find(node => typeof node.props.title === 'string' && node.props.title.includes('转写中'))
    await act(async () => { statusCell.props.onMouseEnter({ currentTarget: { getBoundingClientRect: () => ({ left: 20, bottom: 40 }) } }); await tick() })
    expect(renderedText(renderer.root.findByProps({ 'aria-label': '后台.m4a上传状态详情' }))).toContain('转写中')
    await act(async () => { statusCell.props.onMouseLeave(); await tick() })
    const durationButton = taskRow.findByProps({ 'aria-label': '处理耗时 12s' })
    await act(async () => {
      durationButton.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 600, right: 648, top: 400, bottom: 428, width: 48, height: 28 }) } })
      await tick()
    })
    const details = renderer.root.findByProps({ 'aria-label': '后台.m4a处理耗时详情' })
    expect(details.props.style).toMatchObject({ width: 632, left: 16, top: 134, borderRadius: 10, padding: 0 })
    expect(renderedText(details)).toContain('处理耗时')
    for (const header of ['阶段 / 模型', '状态', '开始时间', '结束时间', '用户耗时', '模型耗时', '关系 / 说明']) {
      expect(renderedText(details)).toContain(header)
    }
    for (const phase of ['上传', '导入', '人声识别 · fsmn-campplus', '基础转写 · SenseVoice', '优化转写 · 豆包']) {
      expect(renderedText(details)).toContain(phase)
    }
    expect(renderedText(details)).toContain('决定文字可用')
    expect(renderedText(details)).toContain('并行增强，不阻塞完成')
    expect(renderedText(details)).toContain('等待 2s')
    expect(renderedText(details)).toContain('2.9s')
    expect(renderer.root.findByProps({ 'aria-label': '关闭 后台.m4a处理耗时详情' })).toBeDefined()
    expect(durationButton.props.style).toMatchObject({ background: arkmeTheme.active })
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); await tick() })
    expect(renderer.root.findByProps({ 'aria-label': '处理耗时 14s' })).toBeDefined()
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '关闭 后台.m4a处理耗时详情' }).props.onClick()
      await tick()
    })
    expect(renderer.root.findAllByProps({ 'aria-label': '后台.m4a处理耗时详情' })).toHaveLength(0)
    expect(renderer.root.findByProps({ 'aria-label': '删除 后台.m4a' })).toBeDefined()
    expect(renderedText(taskRow)).not.toContain('取消')
    expect(renderer.root.findAllByProps({ 'aria-label': '导入任务' })).toHaveLength(0)
  })

  it('presents the desktop local upload fallback until Audio owner progress arrives', async () => {
    const startAtMillis = new Date(2026, 7, 26, 2, 47, 11).getTime()
    vi.useFakeTimers()
    vi.setSystemTime(startAtMillis)
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot([{
        kind: 'local', importRef: 'opaque-local', revision: 2, phase: 'uploading',
        fileName: '本地上传.m4a', fileSize: 2_048, durationMillis: 3_000, progress: .5,
        ownership: 'self', createdAtMillis: startAtMillis - 12_000,
        updatedAtMillis: startAtMillis, startAtMillis, endAtMillis: startAtMillis + 3_000,
        status: 'uploading', statusDetail: '上传中',
      }])
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })

    const row = renderer.root.findByProps({ 'aria-label': '待导入录音' })
      .findAllByProps({ role: 'row' })[1]!
    expect(row.findByProps({ 'aria-label': '处理耗时 12s' })).toBeDefined()
    await act(async () => {
      row.findByProps({ 'aria-label': '处理耗时 12s' }).props.onClick()
      await tick()
    })
    const details = renderer.root.findByProps({ 'aria-label': '本地上传.m4a处理耗时详情' })
    expect(renderedText(details)).toContain('上传处理中')
    expect(renderedText(details)).toContain('导入未开始')
  })

  it('keeps the local import stage live after Audio accepts the upload and before owner progress arrives', async () => {
    const nowMillis = new Date(2026, 7, 26, 2, 47, 23).getTime()
    vi.useFakeTimers()
    vi.setSystemTime(nowMillis)
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot([{
        kind: 'local', importRef: 'opaque-accepted', revision: 6, phase: 'accepted',
        fileName: '等待云端进度.m4a', fileSize: 2_048, durationMillis: 3_000, progress: 1,
        ownership: 'self', createdAtMillis: nowMillis - 12_000,
        updatedAtMillis: nowMillis - 2_000, startAtMillis: nowMillis, endAtMillis: nowMillis + 3_000,
        status: 'accepted', statusDetail: 'Audio 已接收',
      }])
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })

    const row = renderer.root.findByProps({ 'aria-label': '待导入录音' })
      .findAllByProps({ role: 'row' })[1]!
    expect(row.findByProps({ 'aria-label': '处理耗时 12s' })).toBeDefined()
    await act(async () => {
      row.findByProps({ 'aria-label': '处理耗时 12s' }).props.onClick()
      await tick()
    })
    const details = renderer.root.findByProps({ 'aria-label': '等待云端进度.m4a处理耗时详情' })
    expect(renderedText(details)).toContain('上传已完成')
    expect(renderedText(details)).toContain('导入处理中')

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); await tick() })

    expect(renderer.root.findByProps({ 'aria-label': '处理耗时 14s' })).toBeDefined()
  })

  it('keeps the timing popover after the accepted local task becomes an owner task', async () => {
    const nowMillis = new Date(2026, 7, 26, 2, 47, 23).getTime()
    vi.useFakeTimers()
    vi.setSystemTime(nowMillis)
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot([{
        kind: 'owner', taskKey: 'owner-handoff', sessionRef: 'session-opaque',
        fileName: '交接中.m4a', fileSize: 2_048, parsedSize: 2_048,
        durationMillis: 3_000, progress: 1, ownership: 'self',
        createdAtMillis: nowMillis - 12_000, updatedAtMillis: nowMillis - 2_000,
        startAtMillis: nowMillis, endAtMillis: nowMillis + 3_000,
        status: 'waiting', statusDetail: '等待中',
        localImportTiming: {
          startedAtMillis: nowMillis - 12_000,
          acceptedAtMillis: nowMillis - 2_000,
        },
      }])
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })

    const row = renderer.root.findByProps({ 'aria-label': '待导入录音' })
      .findAllByProps({ role: 'row' })[1]!
    const durationButton = row.findByProps({ 'aria-label': '处理耗时 12s' })
    await act(async () => {
      durationButton.props.onClick()
      await tick()
    })

    const details = renderer.root.findByProps({ 'aria-label': '交接中.m4a处理耗时详情' })
    expect(renderedText(details)).toContain('上传已完成')
    expect(renderedText(details)).toContain('导入处理中')

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); await tick() })

    expect(renderer.root.findByProps({ 'aria-label': '处理耗时 14s' })).toBeDefined()
  })

  it('labels unnamed current and completed recordings without changing their owner identity', async () => {
    const startAtMillis = new Date(2026, 10, 16, 18, 35, 12).getTime()
    const name = '录音 2026/11/16 18:35:12'
    vi.useFakeTimers(); vi.setSystemTime(startAtMillis + 12000)
    const task = {
      kind: 'owner', taskKey: 'unnamed-task', sessionRef: 'unnamed-session', ownership: 'self',
      fileName: '', fileSize: 4096, parsedSize: 4096, durationMillis: 3000,
      startAtMillis, endAtMillis: startAtMillis + 3000, createdAtMillis: startAtMillis,
      updatedAtMillis: startAtMillis + 12000, progress: 0.5, status: 'accepted', statusDetail: '已接收 0 个文件 / 共 1 个',
      delivery: { ...parseRecordingDelivery(deliveryFixture.awaiting_end)!,
        captureStartAt: startAtMillis, displayEndAt: null, audioDurationMs: 65000,
        durationFinal: false, receivedBytes: 1024, expectedBytes: null },
      importProgress: {
        status: 'processing', totalDurationMillis: 12000,
        serverNowMillis: startAtMillis + 12000, observedAtMillis: startAtMillis + 12000,
        rows: [{ code: 'upload', status: 'completed', startedAtMillis: startAtMillis,
          endedAtMillis: startAtMillis + 12000, durationMillis: 12000,
          provider: '', model: '', modelVersion: '', modelDurationMillis: 0,
          nextRelation: 'continuous', relationDurationMillis: 0 }],
      },
    }
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (op, ...args) => {
      if (op === 'recordings.import.list') return currentSnapshot([task])
      if (op === 'recordings.import.history') return { items: [{ ...task, fileName: '  ', status: 'completed',
        delivery: { ...task.delivery, coverage: 'complete', endReceived: true, intakeClosed: true,
          captureEndAt: startAtMillis + 65000, displayEndAt: startAtMillis + 65000,
          expectedSources: 1, registeredSources: 1, receivedSources: 1,
          durationFinal: true, receivedBytes: 8192, expectedBytes: 8192 },
      }], total: 1, offset: 0, hasMore: false }
      return original(op, ...args)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog importPath="/import" defaultStartAtMillis={startAtMillis} currentUserId={42} onAccepted={() => {}} />)
      await tick()
    })
    expect(renderer.root.findByProps({ title: name }).children).toEqual([name])
    expect(renderer.root.findByProps({ 'aria-label': `${name}录音开始时间` })).toBeDefined()
    expect(renderer.root.findByProps({ 'aria-label': `${name}录音结束时间` }).children).toEqual(['待确认'])
    const currentRow = renderer.root.findByProps({ 'aria-label': '待导入录音' }).findAllByProps({ role: 'row' })[1]!
    expect(renderedText(currentRow.children[2] as ReactTestInstance)).toBe('—')
    expect(renderedText(currentRow.children[3] as ReactTestInstance)).toBe('—')
    expect(renderedText(currentRow)).toContain('上传中')
    expect(renderedText(currentRow)).not.toContain('已接收')
    expect(currentRow.findAllByProps({ 'aria-label': '上传进度 50%' })).toHaveLength(0)
    expect(currentRow.findAllByProps({ title: '上传中' })).toHaveLength(1)
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '处理耗时 12s' }).props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 600, right: 648, top: 400, bottom: 428 }) } })
      await tick()
    })
    expect(renderer.root.findByProps({ 'aria-label': `${name}处理耗时详情` })).toBeDefined()
    await act(async () => { renderer.root.findByProps({ 'aria-label': `关闭 ${name}处理耗时详情` }).props.onClick(); await tick() })
    await act(async () => { renderer.root.findByProps({ 'aria-label': `删除 ${name}` }).props.onClick(); await tick() })
    expect(renderedText(renderer.root.findByProps({ 'aria-label': '确认删除录音' }))).toContain(name)
    await act(async () => {
      connectArkmeLocale({ getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })()
      await tick()
    })
    expect(renderedText(renderer.root)).toContain('Recording 11/16/2026, 18:35:12')
    expect(renderedText(renderer.root)).not.toContain(name)
    await act(async () => {
      connectArkmeLocale({ getLocale: () => ({ active: 'zh' }), subscribe: () => () => {} })()
      await tick()
    })
    expect(renderedText(renderer.root.findByProps({ 'aria-label': '确认删除录音' }))).toContain(name)
    await act(async () => { renderer.root.findByProps({ 'aria-label': '取消删除' }).props.onClick(); await tick() })
    await act(async () => { button(renderer, '已完成').props.onClick(); await tick() })
    const history = renderer.root.findByProps({ 'aria-label': '已完成录音导入' })
    expect(history.findByProps({ title: name }).children).toEqual([name])
    expect(history.findByProps({ 'aria-label': `${name}录音时长 1分5秒` })).toBeDefined()
    expect(history.findByProps({ 'aria-label': `${name}录音结束时间` }).children).toEqual(['18:36:17'])
    expect(renderedText(history)).toContain('8KB')
    await act(async () => { history.findByProps({ 'aria-label': `删除 ${name}` }).props.onClick(); await tick() })
    expect(renderedText(renderer.root.findByProps({ 'aria-label': '确认删除录音' }))).toContain(name)
    await act(async () => { renderer.root.findByProps({ 'aria-label': '确认删除' }).props.onClick(); await tick() })
    expect(mocks.callArkme).toHaveBeenCalledWith('recordings.import.session.delete', { sessionRef: 'unnamed-session' })
    expect(task.fileName).toBe('')
  })

  it('opens the desktop completed page and keeps terminal owner tasks out of the current list', async () => {
    const startAtMillis = new Date(2026, 7, 25, 18, 30, 0).getTime()
    mocks.callArkme.mockImplementation(async (operation, params) => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.history') return {
        items: [{
          sessionRef: 'session-opaque', taskKey: 'completed-1', ownership: 'self', fileName: '已完成.wav',
          fileSize: 4_096, parsedSize: 2_048, durationMillis: 65_000, startAtMillis,
          endAtMillis: startAtMillis + 65_000, status: 'completed', statusDetail: '已完成',
          importProgress: {
            status: 'completed', totalDurationMillis: 18_000,
            serverNowMillis: startAtMillis + 18_000, observedAtMillis: startAtMillis + 18_000,
            rows: [{
              code: 'upload', status: 'completed', startedAtMillis: startAtMillis,
              endedAtMillis: startAtMillis + 18_000, durationMillis: 18_000,
              provider: '', model: '', modelVersion: '', modelDurationMillis: 0,
              nextRelation: 'continuous', relationDurationMillis: 0,
            }],
          },
          createdAtMillis: startAtMillis, updatedAtMillis: startAtMillis + 18_000,
          progress: 1,
        }],
        total: 1,
        offset: Number(params?.offset ?? 0),
        hasMore: false,
      }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })

    await act(async () => { button(renderer, '已完成').props.onClick(); await tick() })

    const history = renderer.root.findByProps({ 'aria-label': '已完成录音导入' })
    expect(renderedText(history)).toContain('已完成（1）')
    expect(history.props.style).toMatchObject({ width: 'min(780px,calc(100vw - 32px))' })
    expect(history.findByProps({ 'aria-label': '已完成任务内容' }).props.style).toMatchObject({
      padding: '0 16px 12px',
    })
    expect(history.findByProps({ 'aria-label': '已完成任务表格' }).props.style).toMatchObject({
      width: '100%', minWidth: 748,
    })
    expect(renderedText(history)).toContain('已完成.wav')
    expect(history.findByProps({ label: '已完成.wav录音开始时间' }).props.value).toBe('2026-08-25T18:30:00')
    expect(renderedText(history)).toContain('18:31:05')
    expect(renderedText(history)).toContain('1分5秒')
    expect(renderedText(history)).toContain('18s')
    expect(history.findByProps({ 'aria-label': '已完成.wav录音时长 1分5秒' }).props.style).toMatchObject({
      padding: '0 6px', boxSizing: 'border-box', fontSize: 12,
    })
    expect(history.findByProps({ 'aria-label': '已完成.wav文件大小 4KB' }).props.style).toMatchObject({
      padding: '0 6px', boxSizing: 'border-box', fontSize: 12,
    })
    expect(renderer.root.findAllByProps({ 'aria-label': '待导入录音' })).toHaveLength(0)
    expect(mocks.callArkme).toHaveBeenCalledWith(
      'recordings.import.history',
      expect.objectContaining({ offset: 0 }),
      expect.any(AbortSignal),
    )
  })

  it('paginates the completed page against one fixed owner snapshot without duplicating rows', async () => {
    const startAtMillis = new Date(2026, 7, 25, 18, 30, 0).getTime()
    const item = (taskKey: string, fileName: string) => ({
      sessionRef: `session-${taskKey}`, taskKey, ownership: 'self', fileName,
      fileSize: 4_096, parsedSize: 4_096, durationMillis: 65_000, startAtMillis,
      endAtMillis: startAtMillis + 65_000, status: 'completed', statusDetail: '已完成',
      createdAtMillis: startAtMillis,
      updatedAtMillis: startAtMillis + 18_000, progress: 1,
    })
    const historyRequests: Array<Record<string, unknown>> = []
    mocks.callArkme.mockImplementation(async (operation, params) => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.history') {
        historyRequests.push(params as Record<string, unknown>)
        const offset = Number(params?.offset ?? 0)
        return offset === 0
          ? { items: [item('completed-1', '第一页.wav')], total: 2, offset, hasMore: true }
          : { items: [item('completed-1', '第一页.wav'), item('completed-2', '第二页.wav')], total: 2, offset, hasMore: false }
      }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })

    await act(async () => { button(renderer, '已完成').props.onClick(); await tick() })
    const historyList = renderer.root.findByProps({ 'aria-label': '已完成任务列表' })
    await act(async () => {
      historyList.props.onScroll({ currentTarget: { scrollTop: 850, clientHeight: 100, scrollHeight: 1_000 } })
      await tick()
    })

    const history = renderer.root.findByProps({ 'aria-label': '已完成录音导入' })
    expect(renderedText(history)).toContain('第一页.wav')
    expect(renderedText(history)).toContain('第二页.wav')
    expect(renderedText(history).match(/第一页\.wav/g)).toHaveLength(1)
    expect(historyRequests).toHaveLength(2)
    expect(historyRequests[1]).toMatchObject({ offset: 1, limit: 50, toMillis: historyRequests[0]!.toMillis })
    expect(renderer.root.findAll(node => node.type === 'button' && renderedText(node) === '加载更多')).toHaveLength(0)
  })

  it('matches the desktop completed-page empty copy and vertical rhythm', async () => {
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.history') return { items: [], total: 0, offset: 0, hasMore: false }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })

    await act(async () => { button(renderer, '已完成').props.onClick(); await tick() })

    const empty = renderer.root.findByProps({ 'aria-label': '暂无已完成任务' })
    expect(renderedText(empty)).toContain('暂无已完成任务')
    expect(renderedText(empty)).toContain('导入完成的音频会显示在这里')
    expect(empty.props.style).toMatchObject({ height: 488 })
  })

  it('matches the desktop completed-page loading indicator without extra copy', async () => {
    let resolveHistory!: (value: { items: []; total: 0; offset: 0; hasMore: false }) => void
    const historyResult = new Promise<{ items: []; total: 0; offset: 0; hasMore: false }>(resolve => {
      resolveHistory = resolve
    })
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.history') return historyResult
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })

    await act(async () => { button(renderer, '已完成').props.onClick(); await tick() })

    const loading = renderer.root.findByProps({ 'aria-label': '正在读取已完成任务' })
    expect(renderedText(loading)).toBe('')
    expect(loading.findByProps({ 'data-arkme-recording-history-spinner': 'large' }).props.style)
      .toMatchObject({ width: 36, height: 36, borderRadius: 999 })

    await act(async () => { resolveHistory({ items: [], total: 0, offset: 0, hasMore: false }); await tick() })
  })

  it('does not turn live business-progress rendering into a second completed-page polling state', async () => {
    await act(async () => { renderer.unmount(); await tick() })
    vi.useFakeTimers()
    const startAtMillis = new Date(2026, 7, 25, 18, 30, 0).getTime()
    let historyCalls = 0
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.history') {
        historyCalls += 1
        return {
          items: [{
            sessionRef: 'session-live', taskKey: 'live', ownership: 'self', fileName: '状态刷新.wav',
            fileSize: 4_096, parsedSize: 4_096, durationMillis: 65_000, startAtMillis,
            endAtMillis: startAtMillis + 65_000, status: 'completed',
            statusDetail: '导入完成',
            importProgress: {
              status: 'processing', totalDurationMillis: 10_000,
              serverNowMillis: startAtMillis + 10_000, observedAtMillis: startAtMillis + 10_000,
              rows: [{
                code: 'upload', status: 'processing', startedAtMillis: startAtMillis,
                endedAtMillis: 0, durationMillis: 10_000, provider: '', model: '', modelVersion: '',
                modelDurationMillis: 0, nextRelation: '', relationDurationMillis: 0,
              }],
            },
            createdAtMillis: startAtMillis, updatedAtMillis: startAtMillis + 18_000, progress: 1,
          }],
          total: 1, offset: 0, hasMore: false,
        }
      }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })
    await act(async () => { button(renderer, '已完成').props.onClick(); await tick() })
    expect(renderedText(renderer.root.findByProps({ 'aria-label': '已完成录音导入' }))).toContain('导入完成')

    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); await tick() })

    expect(historyCalls).toBe(1)
    const history = renderer.root.findByProps({ 'aria-label': '已完成录音导入' })
    expect(renderedText(history)).toContain('导入完成')
    expect(renderedText(history)).not.toContain('正在读取已完成任务')
  })

  it('renders completed-history failure recovery and does not invent a zero processing duration', async () => {
    const startAtMillis = new Date(2026, 7, 25, 18, 30, 0).getTime()
    let historyAttempts = 0
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.history') {
        historyAttempts += 1
        if (historyAttempts === 1) throw new Error('已完成任务暂不可用')
        return {
          items: [{
            sessionRef: 'session-completed', taskKey: 'completed', ownership: 'self', fileName: '无耗时.wav',
            fileSize: 4_096, parsedSize: 4_096, durationMillis: 65_000, startAtMillis,
            endAtMillis: startAtMillis + 65_000, status: 'completed', statusDetail: '已完成',
            importProgress: {
              status: 'completed', totalDurationMillis: 0,
              serverNowMillis: startAtMillis, observedAtMillis: startAtMillis,
              rows: [{
                code: 'upload', status: 'completed', startedAtMillis: startAtMillis,
                endedAtMillis: startAtMillis, durationMillis: 0,
                provider: '', model: '', modelVersion: '', modelDurationMillis: 0,
                nextRelation: '', relationDurationMillis: 0,
              }],
            },
            createdAtMillis: startAtMillis, updatedAtMillis: startAtMillis,
            progress: 1,
          }],
          total: 1, offset: 0, hasMore: false,
        }
      }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })

    await act(async () => { button(renderer, '已完成').props.onClick(); await tick() })
    const historyError = renderedText(renderer.root.findByProps({ role: 'alert' }))
    expect(historyError).toContain('暂时无法加载已完成任务')
    expect(historyError).toContain('请检查网络后重新加载')
    await act(async () => { button(renderer, '重新加载').props.onClick(); await tick() })

    const history = renderer.root.findByProps({ 'aria-label': '已完成录音导入' })
    expect(renderedText(history)).toContain('无耗时.wav')
    expect(renderedText(history)).toContain('—')
    expect(history.findAllByProps({ 'aria-label': '处理耗时 0s' })).toHaveLength(0)
    expect(historyAttempts).toBe(2)
  })

  it('keeps a confirmed owner start edit visible when the follow-up projection refresh fails', async () => {
    const startAtMillis = new Date(2026, 7, 25, 18, 30, 0).getTime()
    let listCalls = 0
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') {
        listCalls += 1
        if (listCalls > 1) throw new Error('任务刷新失败')
        return currentSnapshot([{
          kind: 'owner', taskKey: 'owner-edit', sessionRef: 'session-edit', ownership: 'self',
          fileName: '修改时间.wav', fileSize: 4_096, parsedSize: 2_048, durationMillis: 65_000,
          startAtMillis, endAtMillis: startAtMillis + 65_000, status: 'uploading', statusDetail: '上传中',
          createdAtMillis: startAtMillis, updatedAtMillis: startAtMillis,
          progress: .5,
        }])
      }
      if (operation === 'recordings.import.session.update-start') return undefined
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = create(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })
    const input = renderer.root.findByProps({ label: '修改时间.wav录音开始时间' })
    const nextValue = '2026-08-25T18:29:00'

    await act(async () => {
      input.props.onValueChange(nextValue)
      input.props.onCommit(nextValue)
      await tick()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('recordings.import.session.update-start', {
      sessionRef: 'session-edit', startAtMillis: new Date(nextValue).getTime(), timeZone: 'UTC',
    })
    expect(renderer.root.findByProps({ label: '修改时间.wav录音开始时间' }).props.value).toBe(nextValue)
    expect(renderedText(renderer.root.findByProps({ role: 'alert' }))).toContain('任务刷新失败')
  })

  it('keeps a confirmed completed-task edit visible when the history refresh fails', async () => {
    const startAtMillis = new Date(2026, 7, 25, 18, 30, 0).getTime()
    let historyCalls = 0
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.history') {
        historyCalls += 1
        if (historyCalls > 1) throw new Error('已完成任务刷新失败')
        return {
          items: [{
            sessionRef: 'session-completed-edit', taskKey: 'completed-edit', ownership: 'self',
            fileName: '已完成修改.wav', fileSize: 4_096, parsedSize: 4_096, durationMillis: 65_000,
            startAtMillis, endAtMillis: startAtMillis + 65_000, status: 'completed', statusDetail: '已完成',
            createdAtMillis: startAtMillis, updatedAtMillis: startAtMillis, progress: 1,
          }],
          total: 1, offset: 0, hasMore: false,
        }
      }
      if (operation === 'recordings.import.session.update-start') return undefined
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={() => {}}
      />)
      await tick()
    })
    await act(async () => { button(renderer, '已完成').props.onClick(); await tick() })
    const input = renderer.root.findByProps({ label: '已完成修改.wav录音开始时间' })
    const nextValue = '2026-08-25T18:29:00'

    await act(async () => {
      input.props.onValueChange(nextValue)
      input.props.onCommit(nextValue)
      await tick()
    })

    expect(renderer.root.findByProps({ label: '已完成修改.wav录音开始时间' }).props.value).toBe(nextValue)
    expect(renderedText(renderer.root.findByProps({ role: 'alert' }))).toContain('当前显示上次结果，云端同步失败')
  })

  it('asks for desktop deletion confirmation before cancelling a background import', async () => {
    const active = {
      kind: 'local' as const, importRef: 'opaque', revision: 2, phase: 'uploading' as const, ownership: 'self' as const,
      fileName: '后台.m4a', fileSize: 2_048, durationMillis: 3_000, progress: .5,
      startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_003_000,
      status: 'uploading' as const, statusDetail: '上传中',
      createdAtMillis: 1, updatedAtMillis: 2,
    }
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot([active])
      if (operation === 'recordings.import.cancel') return {
        ...active,
        phase: 'cancelled',
        status: 'cancelled',
        statusDetail: '已取消',
      }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => { renderer.unmount(); renderer = createOpenedDialog(<ArkmeRecordingImportDialog
      importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
      currentUserId={42} onAccepted={() => {}}
    />); await tick() })

    await act(async () => { renderer.root.findByProps({ 'aria-label': '删除 后台.m4a' }).props.onClick(); await tick() })

    expect(renderer.root.findByProps({ 'aria-label': '确认删除录音' })).toBeDefined()
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'recordings.import.cancel')).toBe(false)
  })

  it.each(['completed', 'owner', 'local'] as const)('notifies the calendar immediately after deleting a %s file even if list reload fails', async kind => {
    const onAccepted = vi.fn()
    let deleted = false
    const common = {
      ownership: 'self', fileName: '需删除.wav', fileSize: 100, durationMillis: 60000,
      startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_060_000,
      progress: 1, statusDetail: '', createdAtMillis: 1, updatedAtMillis: 2,
    }
    const file = kind === 'local'
      ? { ...common, kind: 'local', importRef: 'pending', revision: 3, phase: 'failed', status: 'failed' }
      : { ...common, kind: 'owner', taskKey: 'owner-delete', sessionRef: 'owner-ref', parsedSize: 100, status: kind === 'completed' ? 'completed' : 'transcribing' }
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') {
        if (deleted) throw new Error('文件列表刷新失败')
        return currentSnapshot(kind === 'completed' ? [] : [file])
      }
      if (operation === 'recordings.import.history') {
        if (deleted) throw new Error('历史列表刷新失败')
        return { items: [file], total: 1, offset: 0, hasMore: false }
      }
      if (operation === 'recordings.import.session.delete' || operation === 'recordings.import.cancel') {
        deleted = true
        return undefined
      }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={common.startAtMillis} currentUserId={42} onAccepted={onAccepted} />)
      await tick()
    })
    if (kind === 'completed') await act(async () => { button(renderer, '已完成').props.onClick(); await tick() })
    await act(async () => { renderer.root.findByProps({ 'aria-label': '删除 需删除.wav' }).props.onClick(); await tick() })
    expect(onAccepted).not.toHaveBeenCalled()
    await act(async () => { renderer.root.findByProps({ 'aria-label': '确认删除' }).props.onClick(); await tick() })
    expect(deleted).toBe(true)
    expect(onAccepted).toHaveBeenCalledOnce()
    expect(renderedText(renderer.root)).not.toContain('需删除.wav')
  })

  it('does not invalidate calendar data when an owner deletion fails', async () => {
    const onAccepted = vi.fn()
    const file = {
      kind: 'owner', taskKey: 'owner-fail', sessionRef: 'owner-ref', ownership: 'self',
      fileName: '删除失败.wav', fileSize: 100, parsedSize: 100, durationMillis: 60000,
      startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_060_000,
      progress: 1, status: 'transcribing', statusDetail: '', createdAtMillis: 1, updatedAtMillis: 2,
    }
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot([file])
      throw new Error('删除未成功')
    })
    await act(async () => {
      renderer.unmount()
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={file.startAtMillis} currentUserId={42} onAccepted={onAccepted} />)
      await tick()
    })
    await act(async () => { renderer.root.findByProps({ 'aria-label': '删除 删除失败.wav' }).props.onClick(); await tick() })
    await act(async () => { renderer.root.findByProps({ 'aria-label': '确认删除' }).props.onClick(); await tick() })
    expect(onAccepted).not.toHaveBeenCalled()
    expect(renderedText(renderer.root)).toContain('删除失败.wav')
    expect(renderedText(renderer.root)).toContain('删除未成功')
  })

  it('asks for confirmation before changing the desktop data ownership selection', async () => {
    await choose([new File(['a'], 'A.m4a', { type: 'audio/mp4' })])
    const ownership = renderer.root.findByProps({ 'aria-label': 'A.m4a数据归属' })

    await act(async () => { ownership.findAllByType('button')[1]!.props.onClick(); await tick() })

    expect(renderer.root.findByProps({ 'aria-label': '确认修改数据归属' })).toBeDefined()
    expect(ownership.findAllByType('button')[0]!.props['aria-pressed']).toBe(true)
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '确认修改数据归属' }).findByProps({ 'aria-label': '确认' }).props.onClick()
      await tick()
    })
    expect(renderer.root.findByProps({ 'aria-label': 'A.m4a数据归属' }).findAllByType('button')[1]!.props['aria-pressed'])
      .toBe(true)
  })

  it('dismisses the top confirmation on Escape before closing the upload dialog', async () => {
    await choose([new File(['a'], 'A.m4a', { type: 'audio/mp4' })])
    const ownership = renderer.root.findByProps({ 'aria-label': 'A.m4a数据归属' })
    await act(async () => { ownership.findAllByType('button')[1]!.props.onClick(); await tick() })
    expect(renderer.root.findByProps({ 'aria-label': '确认修改数据归属' })).toBeDefined()

    const preventDefault = vi.fn()
    await act(async () => {
      renderer.root.findByType('dialog').props.onCancel({ preventDefault })
      await tick()
    })

    expect(preventDefault).toHaveBeenCalledOnce()
    expect(renderer.root.findAllByProps({ 'aria-label': '确认修改数据归属' })).toHaveLength(0)
    expect(renderer.root.findByProps({ 'aria-label': '选择 A.m4a' })).toBeDefined()
  })

  it('rechecks files at submission time to close the race after the add-time duplicate check', async () => {
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') {
        const call = mocks.callArkme.mock.calls.filter(([name]) => name === 'recordings.import.preflight').length
        return { duplicateFileNames: call === 1 ? [] : ['B.m4a'] }
      }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await choose([
      new File(['a'], 'A.m4a', { type: 'audio/mp4' }),
      new File(['b'], 'B.m4a', { type: 'audio/mp4' }),
    ])

    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.preflight'))
      .toHaveLength(1)

    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    const duplicateDialog = renderer.root.findByProps({ 'aria-label': '重复录音文件' })
    expect(duplicateDialog.props.role).toBe('dialog')
    expect(renderedText(duplicateDialog)).toContain('发现 1 个重复文件')
    expect(renderedText(duplicateDialog)).toContain('将跳过这些文件，并继续导入其余音频')
    expect(renderedText(duplicateDialog)).not.toContain('返回')
    await act(async () => { button(renderer, '跳过并继续').props.onClick(); await tick() })

    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.preflight'))
      .toHaveLength(2)
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
    expect(JSON.stringify(renderer.toJSON())).toContain('A.m4a')
    expect(JSON.stringify(renderer.toJSON())).not.toContain('B.m4a')
  })

  it('observes background completion after the workspace becomes inactive and refreshes the calendar', async () => {
    await act(async () => { renderer.unmount(); await tick() })
    vi.useFakeTimers()
    mocks.callArkme.mockClear()
    const onAccepted = vi.fn()
    const active = {
      kind: 'local', importRef: 'opaque', revision: 2, phase: 'uploading', ownership: 'self',
      fileName: 'A.m4a', fileSize: 1,
      durationMillis: 1_000, progress: .5, createdAtMillis: 1, updatedAtMillis: 2,
      startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_001_000,
      status: 'uploading', statusDetail: '上传中',
    }
    const owner = {
      kind: 'owner', taskKey: 'owner-A', sessionRef: 'session-A', ownership: 'self',
      fileName: 'A.m4a', fileSize: 1, parsedSize: 1, durationMillis: 1_000,
      startAtMillis: 1, endAtMillis: 1_001, progress: 1,
      status: 'processing', statusDetail: '处理中',
      createdAtMillis: 1, updatedAtMillis: 2,
    }
    mocks.callArkme.mockImplementation(async operation => {
      if (operation !== 'recordings.import.list') throw new Error(`unexpected operation: ${String(operation)}`)
      const listCalls = mocks.callArkme.mock.calls.filter(([name]) => name === 'recordings.import.list').length
      return currentSnapshot(listCalls === 1 ? [active] : [owner])
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        onAccepted={onAccepted}
      />)
      await tick()
    })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.list'))
      .toHaveLength(1)

    await act(async () => {
      renderer.update(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        foreground={false}
        onAccepted={onAccepted}
      />)
      await tick()
    })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.list'))
      .toHaveLength(1)

    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); await tick() })

    expect(onAccepted).toHaveBeenCalledOnce()
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.list'))
      .toHaveLength(2)
  })

  it('keeps polling an owner-active task when optional status enrichment is unavailable', async () => {
    await act(async () => { renderer.unmount(); await tick() })
    vi.useFakeTimers()
    mocks.callArkme.mockClear()
    const owner = {
      kind: 'owner', taskKey: 'owner-unavailable', sessionRef: 'session-unavailable', ownership: 'self',
      fileName: '仍在处理.wav', fileSize: 1, parsedSize: 1, durationMillis: 1_000,
      startAtMillis: 1, endAtMillis: 1_001, progress: 1,
      status: 'unavailable', statusDetail: '状态不可用',
      createdAtMillis: 1, updatedAtMillis: 2,
    }
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot([owner])
      throw new Error(`unexpected operation: ${String(operation)}`)
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        onAccepted={() => {}}
      />)
      await tick()
    })
    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.list'))
      .toHaveLength(1)

    await act(async () => {
      renderer.update(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        foreground={false}
        onAccepted={() => {}}
      />)
      await tick()
    })

    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); await tick() })

    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.list'))
      .toHaveLength(2)
  })

  it('retains the last owner projection without reporting a false calendar change during an owner outage', async () => {
    await act(async () => { renderer.unmount(); await tick() })
    vi.useFakeTimers()
    mocks.callArkme.mockClear()
    const onAccepted = vi.fn()
    const owner = {
      kind: 'owner', taskKey: 'owner-retained', sessionRef: 'session-retained', ownership: 'self',
      fileName: '仍在处理.wav', fileSize: 1, parsedSize: 1, durationMillis: 1_000,
      startAtMillis: 1, endAtMillis: 1_001, progress: 1,
      status: 'transcribing', statusDetail: '转写中',
      createdAtMillis: 1, updatedAtMillis: 2,
    }
    mocks.callArkme.mockImplementation(async operation => {
      if (operation !== 'recordings.import.list') throw new Error(`unexpected operation: ${String(operation)}`)
      const listCalls = mocks.callArkme.mock.calls.filter(([name]) => name === 'recordings.import.list').length
      return listCalls === 2
        ? { items: [], owner: { state: 'unavailable', message: 'Audio 上传任务读取失败，请稍后重试' } }
        : currentSnapshot([owner])
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        onAccepted={onAccepted}
      />)
      await tick()
    })

    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); await tick() })

    expect(JSON.stringify(renderer.toJSON())).toContain('仍在处理.wav')
    expect(renderedText(renderer.root.findByProps({ role: 'alert' }))).toContain('Audio 上传任务读取失败')
    expect(onAccepted).not.toHaveBeenCalled()

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); await tick() })

    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.list'))
      .toHaveLength(3)
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
  })

  it('does not miss calendar refresh when a small accepted import finishes before the first list refresh', async () => {
    await act(async () => { renderer.unmount(); await tick() })
    const onAccepted = vi.fn()
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: false }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await act(async () => {
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import" defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42} onAccepted={onAccepted}
      />)
      await tick()
    })
    await choose([new File(['a'], 'A.m4a', { type: 'audio/mp4' })])

    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })

    expect(mocks.uploadArkmeRecording).toHaveBeenCalledOnce()
    expect(onAccepted).toHaveBeenCalledOnce()
  })

  it('keeps the upload picker usable while locking only rows already committed to the current batch', async () => {
    mocks.uploadArkmeRecording.mockImplementationOnce(async () => await new Promise(() => undefined))
    await choose([
      new File(['a'], 'A.m4a', { type: 'audio/mp4' }),
      new File(['b'], 'B.m4a', { type: 'audio/mp4' }),
    ])

    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })

    expect(renderer.root.findByProps({ 'aria-label': '选择录音文件' }).props.disabled).toBe(false)
    expect(renderer.root.findAllByProps({ 'aria-label': '选择 B.m4a' })).toHaveLength(0)
    expect(renderer.root.findByProps({ label: 'B.m4a录音开始时间' }).props.disabled).toBe(true)
    expect(renderer.root.findByProps({ 'aria-label': '删除 B.m4a' }).props.disabled).toBe(true)
    expect(renderedText(renderer.root)).not.toContain('已选择2个')
    expect(renderer.root.findAllByProps({ 'aria-label': '上传进度 0%' })).toHaveLength(1)
    expect(renderedText(renderer.root.findByProps({ 'aria-label': 'B.m4a数据归属' }).parent!)).toContain('排队中')
    expect(renderer.root.findAll(node => node.type === 'button' && renderedText(node) === '导入')).toHaveLength(0)
    expect(renderer.root.findByProps({ 'aria-label': 'B.m4a数据归属' }).findAllByType('button'))
      .toSatisfy(buttons => buttons.every(ownerButton => ownerButton.props.disabled === true))
    expect(renderer.root.findAllByProps({ 'aria-label': '全选' })).toHaveLength(0)
  })

  it('shows desktop processing details for the active browser upload without marking queued files as uploading', async () => {
    const nowMillis = new Date(2026, 8, 3, 15, 10, 40).getTime()
    vi.useFakeTimers()
    vi.setSystemTime(nowMillis)
    let uploadOptions: {
      signal?: AbortSignal
      onProgress?: (progress: { uploadedBytes: number; totalBytes: number }) => void
    } | undefined
    mocks.uploadArkmeRecording.mockImplementationOnce(async (
      _path: string,
      _file: File,
      _startAtMillis: number,
      _belongUserId: number,
      options: typeof uploadOptions,
    ) => {
      uploadOptions = options
      return await new Promise(() => undefined)
    })
    await choose([
      new File(['abcd'], '正在上传.m4a', { type: 'audio/mp4' }),
      new File(['queued'], '等待上传.m4a', { type: 'audio/mp4' }),
    ])

    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })

    const table = renderer.root.findByProps({ 'aria-label': '待导入录音' })
    const activeRow = table.findAllByProps({ role: 'row' })[1]!
    const queuedRow = table.findAllByProps({ role: 'row' })[2]!
    expect(renderedText(activeRow)).toContain('上传中')
    expect(renderedText(queuedRow)).toContain('排队中')
    expect(activeRow.findByProps({ 'aria-label': '处理耗时 0s' })).toBeDefined()
    expect(queuedRow.findAll(node => typeof node.props?.['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('处理耗时 '))).toHaveLength(0)

    await act(async () => {
      uploadOptions?.onProgress?.({ uploadedBytes: 3, totalBytes: 4 })
      await tick()
    })
    expect(activeRow.findByProps({ 'aria-label': '上传进度 75%' })).toBeDefined()

    await act(async () => {
      activeRow.findByProps({ 'aria-label': '处理耗时 0s' }).props.onClick()
      await tick()
    })
    const details = renderer.root.findByProps({ 'aria-label': '正在上传.m4a处理耗时详情' })
    expect(renderedText(details)).toContain('上传处理中')
    expect(renderedText(details)).toContain('导入未开始')
    expect(renderedText(details)).toContain('人声识别未开始')
    expect(renderedText(details)).toContain('基础转写 · SenseVoice未开始')
    expect(renderedText(details)).toContain('优化转写 · 豆包未开始')

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); await tick() })
    expect(activeRow.findByProps({ 'aria-label': '处理耗时 2s' })).toBeDefined()
  })

  it('keeps an open processing popover across browser upload, local import and owner handoff', async () => {
    const browserStartedAtMillis = new Date(2026, 8, 3, 15, 10, 40).getTime()
    const localStartedAtMillis = browserStartedAtMillis + 1_000
    const ownerClockOffsetMillis = 60_000
    vi.useFakeTimers()
    vi.setSystemTime(browserStartedAtMillis)
    let resolveUpload!: (value: unknown) => void
    mocks.uploadArkmeRecording.mockImplementationOnce(async () => await new Promise(resolve => { resolveUpload = resolve }))
    let listCalls = 0
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: false, registered: false }
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: false }
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') {
        listCalls += 1
        if (listCalls === 1) return currentSnapshot()
        return currentSnapshot([{
          kind: 'owner', taskKey: 'owner-handoff', sessionRef: 'session-opaque',
          fileName: '完整交接.m4a', fileSize: 4, parsedSize: 4,
          durationMillis: 3_000, progress: 1, ownership: 'self',
          createdAtMillis: localStartedAtMillis, updatedAtMillis: localStartedAtMillis + 1_000,
          startAtMillis: browserStartedAtMillis, endAtMillis: browserStartedAtMillis + 3_000,
          status: 'waiting', statusDetail: '等待中',
          localImportTiming: {
            startedAtMillis: localStartedAtMillis,
            acceptedAtMillis: localStartedAtMillis + 1_000,
          },
          importProgress: {
            status: 'processing', totalDurationMillis: 0,
            serverNowMillis: browserStartedAtMillis + ownerClockOffsetMillis + 5_000,
            observedAtMillis: browserStartedAtMillis + 5_000,
            rows: [
              { code: 'upload', status: 'completed', startedAtMillis: localStartedAtMillis + ownerClockOffsetMillis, endedAtMillis: browserStartedAtMillis + ownerClockOffsetMillis + 3_000, durationMillis: 2_000, provider: '', model: '', modelVersion: '', modelDurationMillis: 0, nextRelation: 'continuous', relationDurationMillis: 0 },
              { code: 'import', status: 'processing', startedAtMillis: browserStartedAtMillis + ownerClockOffsetMillis + 3_000, endedAtMillis: 0, durationMillis: 2_000, provider: '', model: '', modelVersion: '', modelDurationMillis: 0, nextRelation: '', relationDurationMillis: 0 },
              { code: 'voice_recognition', status: 'pending', startedAtMillis: 0, endedAtMillis: 0, durationMillis: 0, provider: '', model: '', modelVersion: '', modelDurationMillis: 0, nextRelation: '', relationDurationMillis: 0 },
              { code: 'primary_transcript', status: 'pending', startedAtMillis: 0, endedAtMillis: 0, durationMillis: 0, provider: '', model: '', modelVersion: '', modelDurationMillis: 0, nextRelation: '', relationDurationMillis: 0 },
              { code: 'enhancement_transcript', status: 'pending', startedAtMillis: 0, endedAtMillis: 0, durationMillis: 0, provider: '', model: '', modelVersion: '', modelDurationMillis: 0, nextRelation: 'sidecar', relationDurationMillis: 0 },
            ],
          },
        }])
      }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await choose([new File(['abcd'], '完整交接.m4a', { type: 'audio/mp4' })])
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    const activeRow = renderer.root.findByProps({ 'aria-label': '待导入录音' }).findAllByProps({ role: 'row' })[1]!
    await act(async () => {
      activeRow.findByProps({ 'aria-label': '处理耗时 0s' }).props.onClick()
      await tick()
    })
    expect(renderer.root.findByProps({ 'aria-label': '完整交接.m4a处理耗时详情' })).toBeDefined()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
      resolveUpload({
        kind: 'local', importRef: 'opaque-local', revision: 1, phase: 'prepared', ownership: 'self',
        fileName: '完整交接.m4a', fileSize: 4, durationMillis: 3_000, progress: 0,
        startAtMillis: browserStartedAtMillis, endAtMillis: browserStartedAtMillis + 3_000,
        status: 'preparing', statusDetail: '准备中',
        createdAtMillis: localStartedAtMillis, updatedAtMillis: localStartedAtMillis,
      })
      await tick()
      await tick()
    })

    const details = renderer.root.findByProps({ 'aria-label': '完整交接.m4a处理耗时详情' })
    expect(renderedText(details)).toContain('上传已完成')
    expect(renderedText(details)).toContain('导入处理中')
    expect(renderedText(details)).toContain('上传已完成15:11:4115:11:433s')
    expect(renderer.root.findByProps({ 'aria-label': '处理耗时 5s' })).toBeDefined()
    expect(listCalls).toBeGreaterThanOrEqual(2)
  })

  it('allows closing the dialog through the desktop Escape path while upload continues', async () => {
    await act(async () => { renderer.unmount(); await tick() })
    const close = vi.fn()
    let uploadSignal: AbortSignal | undefined
    mocks.uploadArkmeRecording.mockImplementationOnce(async (
      _path: string,
      _file: File,
      _startAtMillis: number,
      _belongUserId: number,
      options: { signal?: AbortSignal },
    ) => {
      uploadSignal = options.signal
      return await new Promise(() => undefined)
    })
    await act(async () => {
      renderer = createOpenedDialog(<ArkmeRecordingImportDialog
        importPath="/arkme-self/api/recording/import"
        defaultStartAtMillis={1_725_000_000_000}
        currentUserId={42}
        onAccepted={() => {}}
      />, { createNodeMock: element => element.type === 'dialog' ? { showModal: vi.fn(), close, focus: vi.fn() } : null })
      await tick()
    })
    await choose([new File(['a'], 'A.m4a', { type: 'audio/mp4' })])

    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(JSON.stringify(renderer.toJSON())).not.toContain('停止上传')
    await act(async () => {
      renderer.root.findByType('dialog').props.onCancel({ preventDefault: vi.fn() })
      await tick()
    })
    expect(close).toHaveBeenCalledOnce()
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledOnce()
    expect(uploadSignal?.aborted).toBe(false)
  })

  it('locks submission behind the add-time duplicate check and aborts it when the account owner unmounts', async () => {
    let preflightSignal: AbortSignal | undefined
    mocks.callArkme.mockImplementation(async (operation, _params, signal?: AbortSignal) => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') {
        preflightSignal = signal
        return await new Promise(() => undefined)
      }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await choose([new File(['a'], 'A.m4a', { type: 'audio/mp4' })])
    const importButton = button(renderer, '导入')

    await act(async () => {
      importButton.props.onClick()
      importButton.props.onClick()
      await tick()
    })

    expect(mocks.callArkme.mock.calls.filter(([operation]) => operation === 'recordings.import.preflight'))
      .toHaveLength(1)
    expect(renderer.root.findByProps({ 'aria-label': '选择录音文件' }).props.disabled).toBe(false)
    await act(async () => { renderer.unmount(); await tick() })
    expect(preflightSignal?.aborted).toBe(true)
  })
  function stubBrowserPicker(choose: () => Promise<unknown[]>) {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { showOpenFilePicker: choose }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hasFocus: () => true, visibilityState: 'visible' }))
    return renderer.root.findByProps({ 'aria-label': '选择音频文件' })
  }

  it('renders an actionable toast for chooser failures without starting an upload', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const trigger = stubBrowserPicker(async () => { throw new DOMException('User activation required.', 'NotAllowedError') })
    await act(async () => { trigger.props.onClick({ type: 'click', isTrusted: true, detail: 1 }); await tick() })
    const toast = renderer.root.findByProps({ 'data-arkme-recording-picker-toast': true })
    expect(renderedText(toast)).toBe('无法打开文件选择器：User activation required.')
    expect(toast.props.role).toBe('alert')
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
  })

  it('keeps normal cancellation silent and does not repeat held keyboard requests', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const choose = vi.fn(async () => { throw new DOMException('The user aborted a request.', 'AbortError') })
    const trigger = stubBrowserPicker(choose)
    const preventDefault = vi.fn()
    await act(async () => { trigger.props.onKeyDown({ key: 'Enter', repeat: true, preventDefault }); await tick() })
    expect(choose).not.toHaveBeenCalled()
    expect(preventDefault).toHaveBeenCalledOnce()
    await act(async () => { trigger.props.onClick({ type: 'click', isTrusted: true, detail: 1 }); await tick() })
    expect(choose).toHaveBeenCalledOnce()
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ id: 'arkme-recording-import', startIn: 'music', multiple: true }))
    expect(renderer.root.findAllByProps({ 'data-arkme-recording-picker-toast': true })).toHaveLength(0)
    expect(mocks.uploadArkmeRecording).not.toHaveBeenCalled()
  })

  it('passes frozen sourceTag jointly with archive timeZone on submit and does not let a hidden invalid sourceTag trap retry of submitted rows', async () => {
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'recordings.strategies') return { userId: 42, strategy: 'system-sd-asr/v1' }
      if (operation === 'recordings.import.list') return currentSnapshot()
      if (operation === 'recordings.import.preflight') return { duplicateFileNames: [] }
      if (operation === 'recordings.import.tasks.register') return { supported: true, registered: true }
      if (operation === 'recordings.import.source-tags.register') return
      if (operation === 'recordings.import.tasks.cancel' || operation === 'recordings.import.tasks.fail') return
      if (operation === 'recordings.workflow') return { supported: false }
      throw new Error(`unexpected operation: ${String(operation)}`)
    })
    await choose([new File(['a'], 'A.m4a', { type: 'audio/mp4' })])
    const tagInput = renderer.root.findByProps({ id: 'arkme-recording-source-tag' })
    await act(async () => { tagInput.props.onChange({ target: { value: '  Zoom 会议  ' } }); await tick() })

    // Submitting uploads with BOTH timeZone and trimmed sourceTag.
    mocks.uploadArkmeRecording.mockRejectedValueOnce(new Error('network drop'))
    await act(async () => { button(renderer, '导入').props.onClick(); await tick() })
    expect(mocks.uploadArkmeRecording).toHaveBeenCalledWith(
      '/arkme-self/api/recording/import',
      expect.any(File),
      expect.any(Number),
      42,
      expect.objectContaining({
        sourceTag: 'Zoom 会议',
        timeZone: expect.any(String),
      }),
    )

    // The failed row A.m4a now has a frozen submission (row.submission set). Adding a fresh
    // unsubmitted row (timestamped filename -> no re-confirm on A.m4a), typing >40 chars into
    // sourceTagInput, and deleting the unsubmitted row hides the input; the top 导入 button
    // MUST remain enabled to retry the already-submitted row A.m4a!
    await choose([new File(['b'], '20261203095021.WAV', { type: 'audio/wav' })], false)
    const tagInput2 = renderer.root.findByProps({ id: 'arkme-recording-source-tag' })
    await act(async () => { tagInput2.props.onChange({ target: { value: '超'.repeat(45) } }); await tick() })
    expect(button(renderer, '导入').props.disabled).toBe(true)

    const deleteB = renderer.root.findByProps({ 'aria-label': '删除 20261203095021.WAV' })
    await act(async () => { deleteB.props.onClick(); await tick() })
    expect(renderer.root.findAllByProps({ id: 'arkme-recording-source-tag' })).toHaveLength(0)
    expect(button(renderer, '导入').props.disabled).toBe(false)
  })

})
