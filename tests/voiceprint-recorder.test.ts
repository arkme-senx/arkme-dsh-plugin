import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserPcmVoiceprintRecorder, encodeMonoPcm16Wav } from '../src/client/voiceprint-recorder.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('voiceprint WAV encoder', () => {
  it('encodes mono float samples as bounded PCM16 WAV bytes', () => {
    const wav = encodeMonoPcm16Wav([new Float32Array([-2, -1, 0, 0.5, 1, 2])], 16_000)
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)

    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe('RIFF')
    expect(new TextDecoder().decode(wav.subarray(8, 12))).toBe('WAVE')
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(16_000)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(12)
    expect(Array.from({ length: 6 }, (_, index) => view.getInt16(44 + index * 2, true))).toEqual([
      -32768, -32768, 0, 16384, 32767, 32767,
    ])
  })

  it('rejects invalid sample rates instead of creating malformed audio', () => {
    expect(() => encodeMonoPcm16Wav([], 0)).toThrow(TypeError)
  })
})

describe('BrowserPcmVoiceprintRecorder lifecycle safety', () => {
  function installMediaMock(options: {
    getUserMedia: () => Promise<MediaStream>
    resume?: () => Promise<void>
  }) {
    const close = vi.fn(async function (this: { state: string }) { this.state = 'closed' })
    const disconnectSource = vi.fn()
    const disconnectProcessor = vi.fn()
    const resume = vi.fn(options.resume ?? (async () => undefined))
    class FakeAudioContext {
      sampleRate = 48_000
      state = 'suspended'
      destination = {}
      createMediaStreamSource() { return { connect: vi.fn(), disconnect: disconnectSource } }
      createScriptProcessor() { return { connect: vi.fn(), disconnect: disconnectProcessor, onaudioprocess: null } }
      resume = resume
      close = close
    }
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(options.getUserMedia) } })
    vi.stubGlobal('window', { AudioContext: FakeAudioContext })
    return { close, disconnectSource, disconnectProcessor, resume }
  }

  it('stops late microphone tracks without creating AudioContext if cancelled while getUserMedia is pending', async () => {
    const trackStop = vi.fn()
    let resolveStream!: (stream: MediaStream) => void
    const stream = { getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream
    const mocks = installMediaMock({ getUserMedia: () => new Promise(resolve => { resolveStream = resolve }) })
    const recorder = new BrowserPcmVoiceprintRecorder()
    const starting = recorder.start()
    await expect(recorder.start()).rejects.toThrow('已经开始')
    await recorder.cancel()
    resolveStream(stream)
    await starting
    expect(trackStop).toHaveBeenCalledOnce()
    expect(mocks.resume).not.toHaveBeenCalled()
    expect(mocks.close).not.toHaveBeenCalled()
  })

  it('releases tracks, nodes, and AudioContext when context.resume() rejects or cancel arrives mid-resume', async () => {
    const trackStop = vi.fn()
    const stream = { getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream
    const failMocks = installMediaMock({
      getUserMedia: async () => stream,
      resume: async () => { throw new Error('autoplay blocked') },
    })
    const recorder1 = new BrowserPcmVoiceprintRecorder()
    await expect(recorder1.start()).rejects.toThrow('autoplay blocked')
    expect(trackStop).toHaveBeenCalledOnce()
    expect(failMocks.disconnectProcessor).toHaveBeenCalledOnce()
    expect(failMocks.disconnectSource).toHaveBeenCalledOnce()
    expect(failMocks.close).toHaveBeenCalledOnce()

    const trackStop2 = vi.fn()
    let finishResume!: () => void
    const cancelMocks = installMediaMock({
      getUserMedia: async () => ({ getTracks: () => [{ stop: trackStop2 }] } as unknown as MediaStream),
      resume: () => new Promise<void>(resolve => { finishResume = resolve }),
    })
    const recorder2 = new BrowserPcmVoiceprintRecorder()
    const starting2 = recorder2.start()
    await vi.waitFor(() => expect(cancelMocks.resume).toHaveBeenCalledOnce())
    await recorder2.cancel()
    finishResume()
    await starting2
    expect(trackStop2).toHaveBeenCalledOnce()
    expect(cancelMocks.close).toHaveBeenCalledOnce()
  })

  it('does not let a late-settling cancelled start A close generation B AudioContext (R2-006)', async () => {
    const contexts: Array<{ close: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn> }> = []
    const stops: Array<ReturnType<typeof vi.fn>> = []
    let finishResumeA!: () => void
    let callIdx = 0
    class FakeAudioContext {
      sampleRate = 48_000
      state = 'suspended'
      destination = {}
      close = vi.fn(async () => { this.state = 'closed' })
      resume = vi.fn(() => {
        if (contexts.length === 1) return new Promise<void>(resolve => { finishResumeA = resolve })
        return Promise.resolve()
      })
      constructor() { contexts.push({ close: this.close, resume: this.resume }) }
      createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() } }
      createScriptProcessor() { return { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null } }
    }
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => {
          const stop = vi.fn()
          stops.push(stop)
          callIdx += 1
          return { getTracks: () => [{ stop }] } as unknown as MediaStream
        }),
      },
    })
    vi.stubGlobal('window', { AudioContext: FakeAudioContext })

    const recorder = new BrowserPcmVoiceprintRecorder()
    const startA = recorder.start()
    await vi.waitFor(() => expect(contexts).toHaveLength(1))
    await recorder.cancel()
    expect(contexts[0]?.close).toHaveBeenCalledOnce()
    expect(stops[0]).toHaveBeenCalledOnce()

    await recorder.start()
    expect(contexts).toHaveLength(2)
    expect(contexts[1]?.close).not.toHaveBeenCalled()

    // Late A resume resolves after B started -> MUST NOT close B's AudioContext or stop B's track!
    finishResumeA()
    await startA
    expect(contexts[1]?.close).not.toHaveBeenCalled()
    expect(stops[1]).not.toHaveBeenCalled()

    await recorder.cancel()
    expect(contexts[1]?.close).toHaveBeenCalledOnce()
    expect(stops[1]).toHaveBeenCalledOnce()
  })
})
