import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PENDANT_PLAYBACK_NATURAL_BALANCED,
  PENDANT_PLAYBACK_WORKLET_PROCESSOR_NAME,
  PendantPlaybackDsp,
  parseOptionalRecordingOriginKind,
  pendantPlaybackWorkletSource,
  requiresPendantPlaybackLoudnessBoost,
} from '../src/client/recordings/pendant-playback-dsp.js'
import {
  attachPendantPlaybackEnhancer,
  resetPendantPlaybackEnhancerForTests,
  warmUpPendantPlaybackAudioContext,
} from '../src/client/recordings/pendant-playback-enhancer.js'

function rmsDB(samples: Float32Array, start = 0, end = samples.length): number {
  let sum = 0
  const count = Math.max(1, end - start)
  for (let i = start; i < end; i++) {
    const v = samples[i]!
    sum += v * v
  }
  return 10 * Math.log10(sum / count + 1e-12)
}

function peakDB(samples: Float32Array): number {
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]!)
    if (a > peak) peak = a
  }
  return 20 * Math.log10(Math.max(peak, 1e-12))
}

class FakeAudioElement {
  readonly listeners = new Map<string, Set<() => void>>()
  addEventListener(type: string, listener: () => void) {
    const set = this.listeners.get(type) ?? new Set<() => void>()
    set.add(listener)
    this.listeners.set(type, set)
  }
  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener)
  }
  emit(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
}

describe('pendant playback loudness policy and DSP', () => {
  it('enables loudness boost strictly for pendant and legacy_hardware origins', () => {
    expect(parseOptionalRecordingOriginKind('pendant')).toBe('pendant')
    expect(parseOptionalRecordingOriginKind(' legacy_hardware ')).toBe('legacy_hardware')
    expect(parseOptionalRecordingOriginKind('mobile_mic')).toBe('mobile_mic')
    expect(parseOptionalRecordingOriginKind('unknown_future_kind')).toBeUndefined()
    expect(parseOptionalRecordingOriginKind('')).toBeUndefined()
    expect(parseOptionalRecordingOriginKind(undefined)).toBeUndefined()

    expect(requiresPendantPlaybackLoudnessBoost('pendant')).toBe(true)
    expect(requiresPendantPlaybackLoudnessBoost('legacy_hardware')).toBe(true)
    expect(requiresPendantPlaybackLoudnessBoost('mobile_mic')).toBe(false)
    expect(requiresPendantPlaybackLoudnessBoost('desktop_mic')).toBe(false)
    expect(requiresPendantPlaybackLoudnessBoost('manual_import')).toBe(false)
    expect(requiresPendantPlaybackLoudnessBoost('legacy_unknown')).toBe(false)
    expect(requiresPendantPlaybackLoudnessBoost(undefined)).toBe(false)
  })

  it('lifts quiet pendant speech near -19 dBFS while clamping -6 dBFS friction spikes below -1.9 dBFS', () => {
    const sr = 16000
    const total = sr * 3
    const floorAmp = Math.pow(10, -62 / 20) * Math.SQRT2
    const speechAmp = Math.pow(10, -44 / 20) * Math.SQRT2
    const spikeAmp = Math.pow(10, -6 / 20)
    const input = new Float32Array(total)
    for (let i = 0; i < total; i++) {
      const t = i / sr
      const isSpeech = (t >= 0.2 && t < 1.4) || t >= 1.6
      let s = (isSpeech ? speechAmp : floorAmp) * Math.sin(2 * Math.PI * 500 * t)
      if (i >= sr + 800 && i < sr + 830) {
        s = (i % 2 === 0 ? 1 : -1) * spikeAmp
      }
      input[i] = s
    }

    const output = new Float32Array(total)
    const dsp = new PendantPlaybackDsp(sr, 1, PENDANT_PLAYBACK_NATURAL_BALANCED)
    dsp.processChannels([input], [output])

    const tailDB = rmsDB(output, sr * 2, total)
    expect(tailDB).toBeGreaterThan(-24.0)
    expect(tailDB).toBeLessThan(-15.0)
    expect(peakDB(output)).toBeLessThanOrEqual(-1.9)
  })

  it('caps stationary background hum near noiseCapDBFS from default startup state and keeps silence quiet', () => {
    const sr = 16000
    const n = sr * 2
    const humAmp = Math.pow(10, -44 / 20) * Math.SQRT2
    const humIn = new Float32Array(n)
    for (let i = 0; i < n; i++) humIn[i] = humAmp * Math.sin(2 * Math.PI * 500 * (i / sr))
    const humOut = new Float32Array(n)
    // Default initialization (no manual noise seed) must match real-time AudioWorklet startup.
    const humDsp = new PendantPlaybackDsp(sr, 1)
    humDsp.processChannels([humIn], [humOut])
    expect(rmsDB(humOut, sr, n)).toBeLessThan(-32.0)

    const quietAmp = Math.pow(10, -70 / 20)
    const quietIn = new Float32Array(n)
    for (let i = 0; i < n; i++) quietIn[i] = quietAmp * Math.sin(2 * Math.PI * 300 * (i / sr))
    const quietOut = new Float32Array(n)
    const quietDsp = new PendantPlaybackDsp(sr, 1)
    quietDsp.processChannels([quietIn], [quietOut])
    expect(rmsDB(quietOut, sr, n)).toBeLessThan(-40.0)
  })

  it('keeps AudioWorkletProcessor script numerically identical to PendantPlaybackDsp sample-for-sample', () => {
    const sr = 48000
    let registeredName = ''
    let ProcessorCtor: (new (options?: unknown) => {
      port: { onmessage: ((ev: { data: unknown }) => void) | null }
      process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
    }) | undefined

    class MockAudioWorkletProcessor {
      port = { onmessage: null as ((ev: { data: unknown }) => void) | null }
    }
    const registerProcessor = (name: string, ctor: typeof ProcessorCtor) => {
      registeredName = name
      ProcessorCtor = ctor
    }
    const factory = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', pendantPlaybackWorkletSource)
    factory(MockAudioWorkletProcessor, registerProcessor, sr)

    expect(registeredName).toBe(PENDANT_PLAYBACK_WORKLET_PROCESSOR_NAME)
    expect(ProcessorCtor).toBeDefined()

    const worklet = new ProcessorCtor!({ processorOptions: { profile: PENDANT_PLAYBACK_NATURAL_BALANCED } })
    const dsp = new PendantPlaybackDsp(sr, 2, PENDANT_PLAYBACK_NATURAL_BALANCED)

    const n = 128 * 100
    const mono = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const t = i / sr
      const amp = t < 0.12 ? Math.pow(10, -60 / 20) : Math.pow(10, -43 / 20) * Math.SQRT2
      mono[i] = amp * Math.sin(2 * Math.PI * 440 * t)
      if (i >= 6000 && i < 6020) mono[i] = (i % 2 === 0 ? 1 : -1) * Math.pow(10, -6 / 20)
    }

    const dspL = new Float32Array(n)
    const dspR = new Float32Array(n)
    const wL = new Float32Array(n)
    const wR = new Float32Array(n)
    for (let offset = 0; offset < n; offset += 128) {
      if (offset === 128 * 50) {
        dsp.reset()
        worklet.port.onmessage?.({ data: { type: 'reset' } })
      }
      const inSlice = mono.subarray(offset, offset + 128)
      dsp.processChannels([inSlice], [dspL.subarray(offset, offset + 128), dspR.subarray(offset, offset + 128)])
      worklet.process([[inSlice]], [[wL.subarray(offset, offset + 128), wR.subarray(offset, offset + 128)]])
    }

    let maxDiff = 0
    for (let i = 0; i < n; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(dspL[i]! - wL[i]!), Math.abs(dspR[i]! - wR[i]!))
    }
    expect(maxDiff).toBeLessThan(1e-6)

    // Pre-play buffering silence + 1.5s mid-stream pause silence must NOT cause -44 dBFS hum to blast.
    worklet.port.onmessage?.({ data: { type: 'reset' } })
    const zeroSlice = new Float32Array(128)
    const tmpOutL = new Float32Array(128)
    const tmpOutR = new Float32Array(128)
    // 1.5s of pre-play silence quanta (562 quanta @ 48kHz)
    for (let q = 0; q < 562; q++) {
      expect(worklet.process([[zeroSlice]], [[tmpOutL, tmpOutR]])).toBe(true)
    }
    const humAmp = Math.pow(10, -44 / 20) * Math.SQRT2
    const humTotal = sr * 2
    const humOut = new Float32Array(humTotal)
    for (let offset = 0; offset < humTotal; offset += 128) {
      const len = Math.min(128, humTotal - offset)
      const slice = new Float32Array(len)
      for (let i = 0; i < len; i++) slice[i] = humAmp * Math.sin(2 * Math.PI * 500 * ((offset + i) / sr))
      const outSliceL = humOut.subarray(offset, offset + len)
      const outSliceR = new Float32Array(len)
      worklet.process([[slice]], [[outSliceL, outSliceR]])
    }
    expect(rmsDB(humOut, sr, humTotal)).toBeLessThan(-32.0)

    // Mid-stream pause (1.5s digital silence) followed by continued -44 dBFS hum stays capped.
    for (let q = 0; q < 562; q++) {
      worklet.process([[zeroSlice]], [[tmpOutL, tmpOutR]])
    }
    const resumedOut = new Float32Array(sr)
    for (let offset = 0; offset < sr; offset += 128) {
      const len = Math.min(128, sr - offset)
      const slice = new Float32Array(len)
      for (let i = 0; i < len; i++) slice[i] = humAmp * Math.sin(2 * Math.PI * 500 * ((offset + i) / sr))
      const outSliceL = resumedOut.subarray(offset, offset + len)
      worklet.process([[slice]], [[outSliceL, new Float32Array(len)]])
    }
    expect(rmsDB(resumedOut, sr / 2, sr)).toBeLessThan(-32.0)

    // Dispose terminates the AudioWorkletProcessor cleanly.
    worklet.port.onmessage?.({ data: { type: 'dispose' } })
    expect(worklet.process([[zeroSlice]], [[tmpOutL, tmpOutR]])).toBe(false)
  })

  it('produces chunk-size-invariant output across 128-sample Web Audio quanta at 16 kHz and 48 kHz', () => {
    for (const sr of [16000, 48000]) {
      const n = sr
      const input = new Float32Array(n)
      const amp = Math.pow(10, -42 / 20) * Math.SQRT2
      for (let i = 0; i < n; i++) {
        input[i] = amp * Math.sin(2 * Math.PI * 440 * (i / sr))
      }

      const wholeOut = new Float32Array(n)
      new PendantPlaybackDsp(sr, 1).processChannels([input], [wholeOut])

      const chunkedOut = new Float32Array(n)
      const streamed = new PendantPlaybackDsp(sr, 1)
      for (let offset = 0; offset < n; offset += 128) {
        const len = Math.min(128, n - offset)
        streamed.processChannels(
          [input.subarray(offset, offset + len)],
          [chunkedOut.subarray(offset, offset + len)],
        )
      }

      let maxDiff = 0
      for (let i = 0; i < n; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(wholeOut[i]! - chunkedOut[i]!))
      }
      expect(maxDiff).toBeLessThan(1e-5)
    }
  })

  it('mirrors mono input to stereo output, preserves stereo balance, resets cleanly, and sanitizes NaN/Inf', () => {
    const sr = 48000
    const n = 2048
    const mono = new Float32Array(n)
    for (let i = 0; i < n; i++) mono[i] = 0.01 * Math.sin(2 * Math.PI * 440 * (i / sr))
    const outL = new Float32Array(n)
    const outR = new Float32Array(n)
    const monoDsp = new PendantPlaybackDsp(sr, 2)
    monoDsp.processChannels([mono], [outL, outR])
    expect(outR).toEqual(outL)

    const left = new Float32Array(n)
    const right = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const s = 0.008 * Math.sin(2 * Math.PI * 600 * (i / sr))
      left[i] = s
      right[i] = s * 0.5
    }
    left[50] = Number.NaN
    right[51] = Number.POSITIVE_INFINITY
    const stereoOutL = new Float32Array(n)
    const stereoOutR = new Float32Array(n)
    const stereoDsp = new PendantPlaybackDsp(sr, 2)
    stereoDsp.processChannels([left, right], [stereoOutL, stereoOutR])
    for (let i = 0; i < n; i++) {
      expect(Number.isFinite(stereoOutL[i]!)).toBe(true)
      expect(Number.isFinite(stereoOutR[i]!)).toBe(true)
    }
    const ratio = Math.pow(10, (rmsDB(stereoOutL, 1024, n) - rmsDB(stereoOutR, 1024, n)) / 20)
    expect(ratio).toBeGreaterThan(1.9)
    expect(ratio).toBeLessThan(2.1)

    // reset() restores deterministic initial state
    const freshOut = new Float32Array(n)
    const resetOut = new Float32Array(n)
    const fresh = new PendantPlaybackDsp(sr, 1)
    fresh.processChannels([mono], [freshOut])
    fresh.reset()
    fresh.processChannels([mono], [resetOut])
    expect(resetOut).toEqual(freshOut)
  })
})

describe('pendant playback Web Audio enhancer lifecycle', () => {
  afterEach(() => {
    resetPendantPlaybackEnhancerForTests()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function installFakeWebAudio(options: {
    initialState?: AudioContextState
    resumeState?: AudioContextState
    addModuleShouldFail?: boolean
    resumePromise?: Promise<void>
  } = {}) {
    const addModule = vi.fn(async () => {
      if (options.addModuleShouldFail) throw new Error('CSP blocked blob worklet')
    })
    const createMediaElementSource = vi.fn((el: HTMLAudioElement) => ({
      el,
      connect: vi.fn(),
      disconnect: vi.fn(),
    }))
    const destination = { kind: 'destination' }
    const contexts: FakeAudioContext[] = []
    const worklets: FakeWorkletNode[] = []

    class FakeAudioContext {
      state: AudioContextState = options.initialState ?? 'running'
      onstatechange: (() => void) | null = null
      destination = destination
      audioWorklet = { addModule }
      resume = vi.fn(async () => {
        if (options.resumePromise) {
          await options.resumePromise
        }
        this.state = options.resumeState ?? 'running'
      })
      close = vi.fn(async () => {
        this.state = 'closed'
      })
      createMediaElementSource = createMediaElementSource
      constructor() {
        contexts.push(this)
      }
    }

    class FakeWorkletNode {
      onprocessorerror: (() => void) | null = null
      port = { postMessage: vi.fn() }
      connect = vi.fn()
      disconnect = vi.fn()
      constructor(
        readonly context: FakeAudioContext,
        readonly name: string,
        readonly nodeOptions?: unknown,
      ) {
        worklets.push(this)
      }
    }

    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('AudioWorkletNode', FakeWorkletNode)
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:worklet-test'),
      revokeObjectURL: vi.fn(),
    })

    return { contexts, worklets, addModule, createMediaElementSource, destination }
  }

  it('never touches Web Audio for non-pendant or missing originKind', async () => {
    const env = installFakeWebAudio()
    const audio = new FakeAudioElement() as unknown as HTMLAudioElement

    const h1 = attachPendantPlaybackEnhancer(audio, 'mobile_mic')
    const h2 = attachPendantPlaybackEnhancer(audio, undefined)
    expect(await h1.ready).toBe(false)
    expect(await h2.ready).toBe(false)
    expect(env.contexts).toHaveLength(0)
    expect(env.createMediaElementSource).not.toHaveBeenCalled()
  })

  it('never calls createMediaElementSource if worklet loading or context.resume fails (no silent audio)', async () => {
    const env1 = installFakeWebAudio({ addModuleShouldFail: true })
    const audio1 = new FakeAudioElement() as unknown as HTMLAudioElement
    expect(await attachPendantPlaybackEnhancer(audio1, 'pendant').ready).toBe(false)
    expect(env1.createMediaElementSource).not.toHaveBeenCalled()

    resetPendantPlaybackEnhancerForTests()
    const env2 = installFakeWebAudio({ initialState: 'suspended', resumeState: 'suspended' })
    const audio2 = new FakeAudioElement() as unknown as HTMLAudioElement
    expect(await attachPendantPlaybackEnhancer(audio2, 'pendant').ready).toBe(false)
    expect(env2.createMediaElementSource).not.toHaveBeenCalled()
  })

  it('shares one AudioContext, deduplicates MediaElementSource per element, resets on seeked, and bypasses on processor error', async () => {
    const env = installFakeWebAudio({ initialState: 'suspended', resumeState: 'running' })
    warmUpPendantPlaybackAudioContext()
    expect(env.contexts).toHaveLength(1)
    expect(env.contexts[0]!.resume).toHaveBeenCalledTimes(1)

    const fakeEl = new FakeAudioElement()
    const audio = fakeEl as unknown as HTMLAudioElement
    const handle1 = attachPendantPlaybackEnhancer(audio, 'pendant')
    expect(await handle1.ready).toBe(true)
    expect(env.addModule).toHaveBeenCalledTimes(1)
    expect(env.createMediaElementSource).toHaveBeenCalledTimes(1)
    expect(env.worklets).toHaveLength(1)
    expect(env.worklets[0]!.name).toBe(PENDANT_PLAYBACK_WORKLET_PROCESSOR_NAME)

    // Seek posts reset to worklet
    fakeEl.emit('seeked')
    expect(env.worklets[0]!.port.postMessage).toHaveBeenCalledWith({ type: 'reset' })

    // Processor error falls back directly to destination instead of going silent
    const sourceNode = env.createMediaElementSource.mock.results[0]!.value
    env.worklets[0]!.onprocessorerror?.()
    expect(sourceNode.connect).toHaveBeenLastCalledWith(env.destination)

    // Re-attaching the same <audio> element reuses its MediaElementAudioSourceNode
    const handle2 = attachPendantPlaybackEnhancer(audio, 'legacy_hardware')
    expect(await handle2.ready).toBe(true)
    expect(env.createMediaElementSource).toHaveBeenCalledTimes(1)
    expect(env.addModule).toHaveBeenCalledTimes(1)
    expect(env.contexts).toHaveLength(1)

    handle2.detach()
    expect(fakeEl.listeners.get('seeked')?.size ?? 0).toBe(0)
  })

  it('aborts attachment cleanly if detached before async worklet setup finishes', async () => {
    const env = installFakeWebAudio()
    const audio = new FakeAudioElement() as unknown as HTMLAudioElement
    const handle = attachPendantPlaybackEnhancer(audio, 'pendant')
    handle.detach()
    expect(await handle.ready).toBe(false)
    expect(env.createMediaElementSource).not.toHaveBeenCalled()
  })

  it('falls back to passthrough within bounded timeout when resume hangs forever, and late resume never hijacks the element', async () => {
    let resolveResume!: () => void
    const hangingResume = new Promise<void>(resolve => { resolveResume = resolve })
    const env = installFakeWebAudio({
      initialState: 'suspended',
      resumeState: 'running',
      resumePromise: hangingResume,
    })
    const audio = new FakeAudioElement() as unknown as HTMLAudioElement
    const handle = attachPendantPlaybackEnhancer(audio, 'pendant', { timeoutMillis: 25 })
    expect(await handle.ready).toBe(false)
    expect(env.createMediaElementSource).not.toHaveBeenCalled()

    // Even if the browser resolves resume() later, the cancelled/timed-out handle must not hijack <audio>.
    resolveResume()
    await Promise.resolve()
    await Promise.resolve()
    expect(env.createMediaElementSource).not.toHaveBeenCalled()
  })

  it('prevents an older handle detach from disconnecting a newer handle on the same element and restores bypass on final detach', async () => {
    const env = installFakeWebAudio()
    const fakeEl = new FakeAudioElement()
    const audio = fakeEl as unknown as HTMLAudioElement

    const first = attachPendantPlaybackEnhancer(audio, 'pendant')
    expect(await first.ready).toBe(true)
    const second = attachPendantPlaybackEnhancer(audio, 'legacy_hardware')
    expect(await second.ready).toBe(true)

    // Calling first.detach() after second took ownership must NOT tear down second's worklet or seeked listener.
    first.detach()
    expect(fakeEl.listeners.get('seeked')?.size).toBe(1)
    fakeEl.emit('seeked')
    expect(env.worklets[1]!.port.postMessage).toHaveBeenCalledWith({ type: 'reset' })

    // Final detach restores source -> destination passthrough so a reused <audio> never goes silent.
    const sourceNode = env.createMediaElementSource.mock.results[0]!.value
    second.detach()
    expect(fakeEl.listeners.get('seeked')?.size ?? 0).toBe(0)
    expect(sourceNode.connect).toHaveBeenLastCalledWith(env.destination)

    // Reusing the same already-bound element for a non-pendant clip keeps passthrough intact.
    const passthrough = attachPendantPlaybackEnhancer(audio, 'mobile_mic')
    expect(await passthrough.ready).toBe(false)
    expect(sourceNode.connect).toHaveBeenLastCalledWith(env.destination)
  })

  it('auto-resumes shared AudioContext on unexpected statechange suspension while a worklet is active', async () => {
    const env = installFakeWebAudio({ initialState: 'running', resumeState: 'running' })
    const audio = new FakeAudioElement() as unknown as HTMLAudioElement
    const handle = attachPendantPlaybackEnhancer(audio, 'pendant')
    expect(await handle.ready).toBe(true)

    env.contexts[0]!.state = 'suspended'
    env.contexts[0]!.onstatechange?.()
    expect(env.contexts[0]!.resume).toHaveBeenCalledTimes(1)
    handle.detach()
    expect(env.worklets[0]!.port.postMessage).toHaveBeenCalledWith({ type: 'dispose' })
  })

  it('prevents an in-flight pendant attach from hijacking or tearing down a newer non-pendant or pendant request on the same element', async () => {
    let resolveResume!: () => void
    const deferredResume = new Promise<void>(resolve => { resolveResume = resolve })
    const env = installFakeWebAudio({
      initialState: 'suspended',
      resumeState: 'running',
      resumePromise: deferredResume,
    })
    const fakeEl = new FakeAudioElement()
    const audio = fakeEl as unknown as HTMLAudioElement

    // Start pendant attach #1 (suspended, waiting for resume)
    const stalePendant = attachPendantPlaybackEnhancer(audio, 'pendant', { timeoutMillis: 500 })
    // Synchronously supersede with a non-pendant clip on the same element
    const nonPendant = attachPendantPlaybackEnhancer(audio, 'mobile_mic')
    expect(await nonPendant.ready).toBe(false)

    // Now resume completes: stalePendant MUST NOT create MediaElementSource or attach worklet
    resolveResume()
    expect(await stalePendant.ready).toBe(false)
    expect(env.createMediaElementSource).not.toHaveBeenCalled()
    expect(env.worklets).toHaveLength(0)

    // Interleaved two pendant attaches where first finishes/times out after second owns the element
    resetPendantPlaybackEnhancerForTests()
    const env2 = installFakeWebAudio({ initialState: 'running' })
    const el2 = new FakeAudioElement()
    const audio2 = el2 as unknown as HTMLAudioElement
    const h1 = attachPendantPlaybackEnhancer(audio2, 'pendant')
    const h2 = attachPendantPlaybackEnhancer(audio2, 'legacy_hardware')
    const [r1, r2] = await Promise.all([h1.ready, h2.ready])
    expect(r1).toBe(false)
    expect(r2).toBe(true)
    expect(env2.worklets).toHaveLength(1)
    h1.detach()
    expect(el2.listeners.get('seeked')?.size).toBe(1)
    h2.detach()
    expect(env2.worklets[0]!.port.postMessage).toHaveBeenCalledWith({ type: 'dispose' })
  })
})
