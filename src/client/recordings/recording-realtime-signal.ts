export type RecordingRealtimeSignalEvent =
  | { kind: 'wake'; reason: 'recording_day_changed' | 'reconcile' }
  | { kind: 'connection'; connected: boolean }

type Listener = (event: RecordingRealtimeSignalEvent) => void

class RecordingRealtimeSignalBus {
  private readonly connectedSourcesByAccount = new Map<string, Set<symbol>>()
  private readonly listeners = new Map<string, Set<Listener>>()
  private readonly defaultSource = Symbol('default-recording-realtime-source')

  isConnected(accountScope: string | undefined): boolean {
    if (!accountScope) return false
    const sources = this.connectedSourcesByAccount.get(accountScope)
    return sources !== undefined && sources.size > 0
  }

  setConnected(accountScope: string, connected: boolean, source: symbol = this.defaultSource): void {
    if (!accountScope) return
    const wasConnected = this.isConnected(accountScope)
    let sources = this.connectedSourcesByAccount.get(accountScope)
    if (connected) {
      if (!sources) {
        sources = new Set()
        this.connectedSourcesByAccount.set(accountScope, sources)
      }
      sources.add(source)
    } else if (sources) {
      sources.delete(source)
      if (sources.size === 0) this.connectedSourcesByAccount.delete(accountScope)
    }
    const nowConnected = this.isConnected(accountScope)
    if (wasConnected !== nowConnected) {
      this.emit(accountScope, { kind: 'connection', connected: nowConnected })
    }
  }

  wake(accountScope: string, reason: 'recording_day_changed' | 'reconcile'): void {
    if (!accountScope) return
    this.emit(accountScope, { kind: 'wake', reason })
  }

  subscribe(accountScope: string, listener: Listener): () => void {
    let set = this.listeners.get(accountScope)
    if (!set) {
      set = new Set()
      this.listeners.set(accountScope, set)
    }
    set.add(listener)
    return () => {
      const current = this.listeners.get(accountScope)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.listeners.delete(accountScope)
    }
  }

  reset(accountScope?: string): void {
    if (accountScope === undefined) {
      const previousAccounts = [...this.connectedSourcesByAccount.keys()]
      this.connectedSourcesByAccount.clear()
      for (const account of previousAccounts) {
        this.emit(account, { kind: 'connection', connected: false })
      }
      return
    }
    const wasConnected = this.isConnected(accountScope)
    this.connectedSourcesByAccount.delete(accountScope)
    if (wasConnected) this.emit(accountScope, { kind: 'connection', connected: false })
  }

  private emit(accountScope: string, event: RecordingRealtimeSignalEvent): void {
    const set = this.listeners.get(accountScope)
    if (!set || set.size === 0) return
    for (const listener of [...set]) listener(event)
  }
}

export const recordingRealtimeSignals = new RecordingRealtimeSignalBus()
