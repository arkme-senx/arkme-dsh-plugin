// PARITY_SPEC: docs/feature-parity/pendant-playback-loudness.md (跨端对齐必读：吊坠回放自然均衡档参数、origin_kind 白名单与 Web Audio 降级护栏)
import {
  PENDANT_PLAYBACK_NATURAL_BALANCED,
  PENDANT_PLAYBACK_WORKLET_PROCESSOR_NAME,
  pendantPlaybackWorkletSource,
  requiresPendantPlaybackLoudnessBoost,
  type ArkmeRecordingOriginKind,
} from './pendant-playback-dsp.js'

export interface PendantPlaybackEnhancementHandle {
  /** Resolves to true when the AudioWorklet chain is actively attached, false on safe passthrough fallback. */
  readonly ready: Promise<boolean>
  /** Idempotently disconnects worklet/listeners owned by this specific attachment handle. */
  detach(): void
}

export interface AttachPendantPlaybackEnhancerOptions {
  /** Bounded wait for module load + AudioContext.resume() before falling back to passthrough. */
  timeoutMillis?: number
}

interface SharedContextState {
  context: AudioContext
  moduleReady: Promise<boolean> | undefined
  activeWorklets: number
}

interface ElementBinding {
  context: AudioContext
  source: MediaElementAudioSourceNode
  activeToken?: symbol | undefined
  worklet?: AudioWorkletNode | undefined
  onSeeked?: (() => void) | undefined
  bypassed: boolean
}

const DEFAULT_ATTACH_TIMEOUT_MS = 250

/**
 * Process-scoped shared AudioContext. Production code never closes this context so any element
 * bound via `createMediaElementSource` stays routable across its entire lifetime.
 */
let sharedState: SharedContextState | undefined
let elementBindings = new WeakMap<HTMLAudioElement, ElementBinding>()
let latestRequestTokens = new WeakMap<HTMLAudioElement, symbol>()

function hasWebAudioWorkletSupport(): boolean {
  return typeof AudioContext !== 'undefined'
    && typeof AudioWorkletNode !== 'undefined'
    && typeof URL !== 'undefined'
    && typeof URL.createObjectURL === 'function'
    && typeof Blob !== 'undefined'
}

function getOrCreateSharedState(): SharedContextState | undefined {
  if (!hasWebAudioWorkletSupport()) return undefined
  if (sharedState !== undefined && sharedState.context.state !== 'closed') {
    return sharedState
  }
  try {
    const context = new AudioContext()
    const state: SharedContextState = { context, moduleReady: undefined, activeWorklets: 0 }
    context.onstatechange = () => {
      if (sharedState === state && state.activeWorklets > 0 && context.state === 'suspended') {
        void context.resume().catch(() => undefined)
      }
    }
    sharedState = state
    return state
  } catch {
    return undefined
  }
}

function ensureWorkletModuleLoaded(state: SharedContextState): Promise<boolean> {
  if (state.moduleReady !== undefined) return state.moduleReady
  if (!state.context.audioWorklet || typeof state.context.audioWorklet.addModule !== 'function') {
    return Promise.resolve(false)
  }
  const url = URL.createObjectURL(new Blob([pendantPlaybackWorkletSource], { type: 'text/javascript' }))
  const loading = state.context.audioWorklet.addModule(url)
    .then(() => true)
    .catch(() => {
      if (state.moduleReady === loading) state.moduleReady = undefined
      return false
    })
    .finally(() => {
      try { URL.revokeObjectURL(url) } catch {}
    })
  state.moduleReady = loading
  return loading
}

function withBoundedTimeout<T>(promise: Promise<T>, timeoutMillis: number, fallback: T): Promise<T> {
  if (!Number.isFinite(timeoutMillis) || timeoutMillis <= 0) return Promise.resolve(fallback)
  return new Promise<T>(resolve => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(fallback)
    }, timeoutMillis)
    promise.then(
      value => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(fallback)
      },
    )
  })
}

function disposeWorkletNode(worklet: AudioWorkletNode): void {
  worklet.onprocessorerror = null
  try { worklet.port.postMessage({ type: 'dispose' }) } catch {}
  try { worklet.disconnect() } catch {}
}

/**
 * Call synchronously inside user-initiated play/click handlers (before awaiting Host RPCs)
 * so the shared AudioContext resumes with valid user activation.
 */
export function warmUpPendantPlaybackAudioContext(): void {
  const state = getOrCreateSharedState()
  if (state === undefined) return
  if (state.context.state === 'suspended') {
    void state.context.resume().catch(() => undefined)
  }
}

function disconnectWorklet(binding: ElementBinding, audio: HTMLAudioElement): void {
  if (binding.onSeeked !== undefined) {
    audio.removeEventListener('seeked', binding.onSeeked)
    binding.onSeeked = undefined
  }
  if (binding.worklet !== undefined) {
    const node = binding.worklet
    binding.worklet = undefined
    try { binding.source.disconnect(node) } catch {}
    disposeWorkletNode(node)
    if (sharedState !== undefined && sharedState.context === binding.context && sharedState.activeWorklets > 0) {
      sharedState.activeWorklets -= 1
    }
  }
}

function bypassToDestination(binding: ElementBinding, audio: HTMLAudioElement): void {
  disconnectWorklet(binding, audio)
  binding.activeToken = undefined
  if (binding.context.state === 'closed') {
    binding.bypassed = false
    elementBindings.delete(audio)
    return
  }
  if (!binding.bypassed) {
    try {
      binding.source.connect(binding.context.destination)
      binding.bypassed = true
    } catch {}
  }
}

function restoreExistingBindingPassthrough(audio: HTMLAudioElement): void {
  const existing = elementBindings.get(audio)
  if (existing !== undefined) {
    bypassToDestination(existing, audio)
  }
}

/**
 * Attaches the Natural Balanced AudioWorklet loudness enhancer to an `<audio>` element
 * when and only when `originKind` is a hardware pendant (`pendant` / `legacy_hardware`).
 *
 * Safety invariants:
 * - Registers a synchronous per-element request token (`latestRequestTokens`) for every call
 *   (including non-pendant passthrough calls) so stale in-flight attachments can never hijack
 *   or tear down a newer request's routing.
 * - Bounded initialization wait (`timeoutMillis`, default 250 ms): if autoplay blocks `context.resume()`
 *   or worklet loading hangs, falls back immediately to native passthrough and cancels late takeover.
 * - Never calls `createMediaElementSource(audio)` until the worklet module is loaded AND
 *   `context.state === 'running'`.
 * - Sends `{ type: 'dispose' }` to retired WorkletProcessors so `process()` returns `false` and
 *   processors do not accumulate across long playback queues.
 * - Reconnects `source -> destination` whenever an already-bound element falls back or detaches
 *   (on the live shared AudioContext) so reused `<audio>` elements never go silent.
 * - Resets DSP state on `seeked`; bypasses to `destination` on `onprocessorerror`.
 */
export function attachPendantPlaybackEnhancer(
  audio: HTMLAudioElement,
  originKind: ArkmeRecordingOriginKind | undefined,
  options: AttachPendantPlaybackEnhancerOptions = {},
): PendantPlaybackEnhancementHandle {
  const ownerToken = Symbol('pendant-playback-attach')
  latestRequestTokens.set(audio, ownerToken)

  if (!requiresPendantPlaybackLoudnessBoost(originKind)) {
    restoreExistingBindingPassthrough(audio)
    return { ready: Promise.resolve(false), detach: () => {} }
  }
  const state = getOrCreateSharedState()
  if (state === undefined) {
    restoreExistingBindingPassthrough(audio)
    return { ready: Promise.resolve(false), detach: () => {} }
  }

  const timeoutMillis = options.timeoutMillis ?? DEFAULT_ATTACH_TIMEOUT_MS
  let closed = false

  const isCurrentOwner = (): boolean => !closed && latestRequestTokens.get(audio) === ownerToken

  const detach = (): void => {
    if (closed) return
    closed = true
    if (latestRequestTokens.get(audio) !== ownerToken) return
    const binding = elementBindings.get(audio)
    if (binding === undefined || binding.activeToken !== ownerToken) return
    bypassToDestination(binding, audio)
  }

  const ready = (async (): Promise<boolean> => {
    const prepareContext = async (): Promise<boolean> => {
      const loaded = await ensureWorkletModuleLoaded(state)
      if (!loaded || !isCurrentOwner() || state.context.state === 'closed') return false
      if (state.context.state !== 'running') {
        try {
          await state.context.resume()
        } catch {
          return false
        }
      }
      return isCurrentOwner() && state.context.state === 'running'
    }

    const canAttach = await withBoundedTimeout(prepareContext(), timeoutMillis, false)
    if (!canAttach || !isCurrentOwner() || state.context.state !== 'running') {
      const stillOwner = isCurrentOwner()
      closed = true
      if (stillOwner) {
        restoreExistingBindingPassthrough(audio)
      }
      return false
    }

    let binding = elementBindings.get(audio)
    if (binding !== undefined && binding.context !== state.context) {
      closed = true
      bypassToDestination(binding, audio)
      return false
    }

    let worklet: AudioWorkletNode
    try {
      worklet = new AudioWorkletNode(state.context, PENDANT_PLAYBACK_WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        processorOptions: { profile: PENDANT_PLAYBACK_NATURAL_BALANCED },
      })
    } catch {
      closed = true
      restoreExistingBindingPassthrough(audio)
      return false
    }

    if (binding === undefined) {
      try {
        const source = state.context.createMediaElementSource(audio)
        binding = { context: state.context, source, bypassed: false }
        elementBindings.set(audio, binding)
      } catch {
        closed = true
        disposeWorkletNode(worklet)
        return false
      }
    } else {
      disconnectWorklet(binding, audio)
      if (binding.bypassed) {
        try { binding.source.disconnect(binding.context.destination) } catch {}
        binding.bypassed = false
      }
    }

    try {
      binding.source.connect(worklet)
      worklet.connect(state.context.destination)
    } catch {
      closed = true
      try { binding.source.disconnect(worklet) } catch {}
      disposeWorkletNode(worklet)
      bypassToDestination(binding, audio)
      return false
    }

    const onSeeked = (): void => {
      try { worklet.port.postMessage({ type: 'reset' }) } catch {}
    }
    audio.addEventListener('seeked', onSeeked)
    worklet.onprocessorerror = () => {
      if (binding !== undefined && binding.activeToken === ownerToken && binding.worklet === worklet) {
        bypassToDestination(binding, audio)
      }
    }
    binding.activeToken = ownerToken
    binding.worklet = worklet
    binding.onSeeked = onSeeked
    state.activeWorklets += 1
    return true
  })()

  return { ready, detach }
}

/** Test-only helper to reset the module-scoped shared AudioContext state between Vitest cases. */
export function resetPendantPlaybackEnhancerForTests(): void {
  if (sharedState !== undefined) {
    sharedState.context.onstatechange = null
    try { void sharedState.context.close() } catch {}
    sharedState = undefined
  }
  elementBindings = new WeakMap<HTMLAudioElement, ElementBinding>()
  latestRequestTokens = new WeakMap<HTMLAudioElement, symbol>()
}
