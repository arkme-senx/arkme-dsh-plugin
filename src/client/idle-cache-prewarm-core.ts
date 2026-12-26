// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md
export interface IdleCachePrewarmScheduleDeps {
  readonly isOnline?: () => boolean
  readonly isVisible?: () => boolean
  readonly isForegroundBusy?: () => boolean
  readonly scheduleTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
  readonly idleMs: number
  readonly stepMs: number
  readonly maxEntries: number
}

export interface IdleCachePrewarmStepContext {
  readonly scopeKey: string
  readonly signal: AbortSignal
  readonly isCurrent: () => boolean
  readonly isOnline: () => boolean
  readonly isVisible: () => boolean
  readonly isForegroundBusy: () => boolean
  readonly markAttempted: (activeRemote?: boolean) => void
  readonly unmarkAttempted: () => void
  readonly clearActiveAttempt: () => void
}

export interface IdleCachePrewarmConfig<TCandidate> extends IdleCachePrewarmScheduleDeps {
  readonly getAttemptKey: (candidate: TCandidate) => string
  readonly isCandidateActive: (candidate: TCandidate, activeKey: string | undefined) => boolean
  readonly executeStep: (candidate: TCandidate, context: IdleCachePrewarmStepContext) => Promise<boolean>
}

/**
 * Bounded, strictly serial (concurrency=1) idle prewarm scheduler shared by
 * personal conversation and Team Channel prewarmers.
 * Guarantees immediate AbortController cancellation on foreground navigation,
 * visibility hide, offline transitions, scope switches, and disposal.
 */
export class SerialIdlePrewarmScheduler<TCandidate> {
  private scopeKey: string | undefined
  private activeKey: string | undefined
  private candidates: TCandidate[] = []
  private readonly attempted = new Set<string>()
  private activeAttemptKey: string | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private controller: AbortController | undefined
  private running = false
  private disposed = false
  private epoch = 0
  private readonly isOnline: () => boolean
  private readonly isVisible: () => boolean
  private readonly isForegroundBusy: () => boolean
  private readonly scheduleTimer: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void
  private readonly idleMs: number
  private readonly stepMs: number
  private readonly maxEntries: number

  constructor(private readonly config: IdleCachePrewarmConfig<TCandidate>) {
    this.isOnline = config.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false)
    this.isVisible = config.isVisible ?? (() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
    this.isForegroundBusy = config.isForegroundBusy ?? (() => false)
    this.scheduleTimer = config.scheduleTimer ?? ((callback, ms) => setTimeout(callback, ms))
    this.clearTimer = config.clearTimer ?? (timer => clearTimeout(timer))
    this.idleMs = config.idleMs
    this.stepMs = config.stepMs
    this.maxEntries = Math.max(0, config.maxEntries)
  }

  setScope(scopeKey: string | undefined): void {
    if (this.scopeKey === scopeKey) return
    this.scopeKey = scopeKey
    this.candidates = []
    this.attempted.clear()
    this.cancelWork()
  }

  setCandidates(candidates: TCandidate[]): void {
    if (this.disposed || !this.scopeKey) return
    this.candidates = candidates
    this.scheduleIfReady(this.idleMs)
  }

  noteForegroundActivity(activeKey?: string): void {
    if (activeKey !== undefined) this.activeKey = activeKey
    if (this.disposed) return
    this.cancelWork()
    this.scheduleIfReady(this.idleMs)
  }

  noteEnvironmentChange(): void {
    if (this.disposed) return
    if (!this.isOnline() || !this.isVisible()) {
      this.cancelWork()
      return
    }
    this.scheduleIfReady(this.idleMs)
  }

  dispose(): void {
    this.disposed = true
    this.candidates = []
    this.attempted.clear()
    this.cancelWork()
  }

  private cancelWork(): void {
    if (this.activeAttemptKey !== undefined) {
      this.attempted.delete(this.activeAttemptKey)
      this.activeAttemptKey = undefined
    }
    this.epoch++
    if (this.timer !== undefined) {
      this.clearTimer(this.timer)
      this.timer = undefined
    }
    if (this.controller !== undefined) {
      this.controller.abort()
      this.controller = undefined
    }
    this.running = false
  }

  private nextCandidate(): TCandidate | undefined {
    if (this.attempted.size >= this.maxEntries) return undefined
    for (const candidate of this.candidates) {
      if (this.config.isCandidateActive(candidate, this.activeKey)) continue
      if (!this.attempted.has(this.config.getAttemptKey(candidate))) return candidate
    }
    return undefined
  }

  private scheduleIfReady(delayMs: number): void {
    if (this.disposed || !this.scopeKey || this.running || this.timer !== undefined) return
    if (!this.isOnline() || !this.isVisible() || this.nextCandidate() === undefined) return
    const runEpoch = this.epoch
    this.timer = this.scheduleTimer(() => {
      this.timer = undefined
      if (this.disposed || runEpoch !== this.epoch) return
      void this.runStep(runEpoch)
    }, delayMs)
  }

  private async runStep(runEpoch: number): Promise<void> {
    if (this.disposed || runEpoch !== this.epoch || this.running) return
    const scopeKey = this.scopeKey
    if (!scopeKey || !this.isOnline() || !this.isVisible()) return
    if (this.isForegroundBusy()) {
      this.scheduleIfReady(this.idleMs)
      return
    }
    const candidate = this.nextCandidate()
    if (candidate === undefined) return
    const attemptKey = this.config.getAttemptKey(candidate)
    const controller = new AbortController()
    this.controller = controller
    this.running = true
    let shouldContinue = true
    const isCurrent = () => !this.disposed && !controller.signal.aborted && runEpoch === this.epoch
    try {
      shouldContinue = await this.config.executeStep(candidate, {
        scopeKey,
        signal: controller.signal,
        isCurrent,
        isOnline: this.isOnline,
        isVisible: this.isVisible,
        isForegroundBusy: this.isForegroundBusy,
        markAttempted: (activeRemote = false) => {
          if (runEpoch !== this.epoch) return
          this.attempted.add(attemptKey)
          if (activeRemote) this.activeAttemptKey = attemptKey
        },
        unmarkAttempted: () => {
          if (runEpoch !== this.epoch) return
          this.attempted.delete(attemptKey)
        },
        clearActiveAttempt: () => {
          if (runEpoch !== this.epoch) return
          if (this.activeAttemptKey === attemptKey) this.activeAttemptKey = undefined
        },
      })
    } finally {
      if (runEpoch === this.epoch) {
        if (controller.signal.aborted) {
          this.attempted.delete(attemptKey)
        }
        if (this.activeAttemptKey === attemptKey) this.activeAttemptKey = undefined
        if (this.controller === controller) this.controller = undefined
        this.running = false
        if (shouldContinue && !this.disposed) {
          this.scheduleIfReady(this.stepMs)
        }
      }
    }
  }
}
