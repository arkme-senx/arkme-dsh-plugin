import { afterEach, describe, expect, it, vi } from 'vitest'
import { uploadArkmeRecording } from '../src/client/api.js'
import {
  inspectArkmeRecordingSelection,
  validateArkmeRecordingSelection,
} from '../src/client/recordings/recording-import-selection.js'
import {
  recordingImportStartTimeError,
  recordingImportLocalInputValue,
  recordingImportStartFromFileName,
} from '../src/client/recordings/ArkmeRecordingImportDialog.js'
import { desktopRecorderImaAdpcmMonoWav } from './recording-import-ima-adpcm-fixture.js'

class FakeUploadRequest {
  static current: FakeUploadRequest | undefined
  readonly upload: { onprogress?: (event: { loaded: number; total: number }) => void } = {}
  readonly headers = new Map<string, string>()
  status = 0
  responseText = ''
  method = ''
  url = ''
  body?: Document | XMLHttpRequestBodyInit | null
  aborted = false
  onload?: () => void
  onerror?: () => void
  onabort?: () => void

  constructor() { FakeUploadRequest.current = this }
  open(method: string, url: string) { this.method = method; this.url = url }
  setRequestHeader(name: string, value: string) { this.headers.set(name, value) }
  send(body?: Document | XMLHttpRequestBodyInit | null) { this.body = body }
  abort() { this.aborted = true; this.onabort?.() }
  emitProgress(loaded: number, total: number) { this.upload.onprogress?.({ loaded, total }) }
  respond(status: number, body: string) { this.status = status; this.responseText = body; this.onload?.() }
}

afterEach(() => {
  FakeUploadRequest.current = undefined
  vi.unstubAllGlobals()
})

describe('recording import client gateway', () => {
  it('preserves second precision for the imported recording start time', () => {
    expect(recordingImportLocalInputValue(new Date(2026, 7, 28, 9, 12, 34)))
      .toBe('2026-08-28T09:12:34')
  })

  it('uses the selected day as fallback, parses desktop filename timestamps without imposing a current-time limit', () => {
    const selectedDay = new Date(2026, 7, 28).getTime()
    expect(recordingImportStartFromFileName('会议_20260828_091234.m4a', selectedDay))
      .toBe(new Date(2026, 7, 28, 9, 12, 34).getTime())
    expect(recordingImportStartFromFileName('普通会议.m4a', selectedDay))
      .toBe(selectedDay)
    expect(recordingImportStartFromFileName('会议_20261339_256199.m4a', selectedDay))
      .toBe(selectedDay)
    expect(recordingImportStartTimeError(Date.now() + 16 * 60 * 60 * 1000)).toBe('')
    expect(recordingImportStartTimeError(0)).toBe('')
    expect(recordingImportStartTimeError(-1)).toBe('仅支持1970年及以后的日期')
    for (const invalid of [NaN, Infinity, 1.5]) {
      expect(recordingImportStartTimeError(invalid)).toBe('录音开始时间无效')
    }
  })

  it('rejects unsupported, empty, oversized and over-ten-hour selections before upload', async () => {
    expect(validateArkmeRecordingSelection(new File(['x'], 'notes.txt'))).toEqual({
      ok: false,
      message: '仅支持 WAV、MP3 和 M4A 录音',
    })
    expect(validateArkmeRecordingSelection(new File([], 'empty.wav'))).toEqual({
      ok: false,
      message: '录音文件不能为空',
    })
    expect(validateArkmeRecordingSelection({ name: 'huge.m4a', size: 1024 ** 3 + 1 } as File)).toEqual({
      ok: false,
      message: '录音文件不能超过 1 GiB',
    })

    await expect(inspectArkmeRecordingSelection(new File(['audio'], 'meeting.mp3'), {
      probe: async () => ({ format: 'MP3', durationMillis: 10 * 60 * 60 * 1_000 + 1 }),
    })).resolves.toEqual({
      ok: false,
      message: '录音时长不能超过 10 小时',
    })
  })

  it('reports the detected format and duration while keeping Host validation authoritative', async () => {
    await expect(inspectArkmeRecordingSelection(new File(['audio'], 'meeting.m4a'), {
      probe: async () => ({ format: 'M4A', durationMillis: 7_727_000 }),
    })).resolves.toEqual({
      ok: true,
      format: 'M4A',
      durationMillis: 7_727_000,
    })
  })

  it('accepts a desktop IMA ADPCM WAV before upload', async () => {
    const file = new File([desktopRecorderImaAdpcmMonoWav()], 'R20260826-014759.WAV', { type: 'audio/wav' })

    await expect(inspectArkmeRecordingSelection(file)).resolves.toEqual({
      ok: true,
      format: 'WAV',
      durationMillis: 1_010,
    })
  })

  it('does not let IMA ADPCM support bypass the declared file format check', async () => {
    const disguised = new File([desktopRecorderImaAdpcmMonoWav()], 'disguised.mp3', { type: 'audio/mpeg' })

    await expect(inspectArkmeRecordingSelection(disguised)).resolves.toEqual({
      ok: false,
      message: '录音格式与文件内容不一致',
    })
  })

  it('owns the same-origin raw upload request outside the React surface', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeUploadRequest)
    const file = new File(['abc'], '会议.m4a', { type: '' })
    const controller = new AbortController()
    const result = uploadArkmeRecording(
      '/arkme-self/api/recording/import', file, 1_725_000_000_000, 0, { signal: controller.signal },
    )
    const request = FakeUploadRequest.current

    expect(request).toMatchObject({ method: 'POST', url: '/arkme-self/api/recording/import', body: file })
    expect(request?.headers).toEqual(new Map([
      ['Content-Type', 'audio/mp4'],
      ['X-Arkme-File-Name', encodeURIComponent('会议.m4a')],
      ['X-Arkme-Start-At', '1725000000000'],
      ['X-Arkme-Belong-User', '0'],
      ['X-Arkme-Recording-Kind', '3'],
    ]))
    request?.respond(202, JSON.stringify({
      ok: true,
      value: {
        importRef: 'opaque', revision: 1, phase: 'prepared', fileName: '会议.m4a',
        fileSize: 3, durationMillis: 1_000, progress: 0,
      },
    }))
    await expect(result).resolves.toMatchObject({ importRef: 'opaque', phase: 'prepared' })
  })

  it('reports the browser-to-Host transfer progress through the upload observer', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeUploadRequest)
    const observed: Array<{ uploadedBytes: number; totalBytes: number }> = []
    const result = uploadArkmeRecording('/arkme-self/api/recording/import', new File(['abcd'], '会议.m4a'), 1, 0, {
      onProgress: progress => { observed.push(progress) },
    })

    expect(FakeUploadRequest.current).toBeDefined()
    FakeUploadRequest.current?.emitProgress(3, 4)
    FakeUploadRequest.current?.respond(202, JSON.stringify({
      ok: true,
      value: {
        importRef: 'opaque', revision: 1, phase: 'prepared', fileName: '会议.m4a',
        fileSize: 4, durationMillis: 1_000, progress: 0,
      },
    }))
    await expect(result).resolves.toMatchObject({ importRef: 'opaque', phase: 'prepared' })
    expect(observed).toEqual([
      { uploadedBytes: 0, totalBytes: 4 },
      { uploadedBytes: 3, totalBytes: 4 },
      { uploadedBytes: 4, totalBytes: 4 },
    ])
  })

  it('aborts the browser transfer when its existing lifecycle signal is cancelled', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeUploadRequest)
    const controller = new AbortController()
    const result = uploadArkmeRecording(
      '/arkme-self/api/recording/import', new File(['abc'], '会议.m4a'), 1, 0, { signal: controller.signal },
    )
    const rejection = expect(result).rejects.toMatchObject({ name: 'AbortError' })

    controller.abort()

    await rejection
    expect(FakeUploadRequest.current?.aborted).toBe(true)
  })

  it('returns the bounded Host error rather than accepting an invalid response', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeUploadRequest)
    const result = uploadArkmeRecording('/arkme-self/api/recording/import', new File(['x'], 'bad.mp3'), 1)
    const rejection = expect(result).rejects.toThrow('录音格式与文件内容不一致')
    FakeUploadRequest.current?.respond(400, JSON.stringify({
      ok: false, error: { message: '录音格式与文件内容不一致' },
    }))
    await rejection
  })

  it('returns a bounded error when the loopback route does not return JSON', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeUploadRequest)
    const result = uploadArkmeRecording('/arkme-self/api/recording/import', new File(['x'], 'bad.mp3'), 1)
    const rejection = expect(result).rejects.toThrow('录音导入失败')
    FakeUploadRequest.current?.respond(502, 'Bad Gateway')
    await rejection
  })
})

it('transmits audio immediately while location permission is hung and does not join location completion', async () => {
  const { arkmeAuthStore } = await import('../src/client/auth-store.js')
  vi.useFakeTimers()
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', { get length() { return values.size }, key: (i: number) => [...values.keys()][i] ?? null, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) })
  vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, operation: (lock: object) => Promise<unknown>) => operation({}) }, geolocation: { getCurrentPosition: vi.fn() }, permissions: { query: () => new Promise(() => {}) } })
  vi.stubGlobal('XMLHttpRequest', FakeUploadRequest)
  const auth = vi.spyOn(arkmeAuthStore, 'getSnapshot').mockReturnValue({ auth: { status: 'authenticated', environment: 'test', userId: 42 } } as any)
  try {
    const file = new File(['audio'], 'snapshot.wav')
    const pending = uploadArkmeRecording('/import', file, 1000, 42)
    expect(FakeUploadRequest.current?.body).toBe(file)
    expect(JSON.parse([...values.values()][0]!).pending).toBe(true)
    // Browser transfer completion is independent of location, even if a legacy response has no ref.
    FakeUploadRequest.current?.respond(202, JSON.stringify({ ok: true, value: { phase: 'prepared' } }))
    await expect(pending).resolves.toMatchObject({ phase: 'prepared' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect([...values.entries()].filter(([key]) => key.startsWith('arkme.recording-snapshot.v2:')).map(([, value]) => JSON.parse(value))[0].location.status).toBe('timeout')
  } finally { auth.mockRestore(); vi.clearAllTimers(); vi.useRealTimers() }
})
