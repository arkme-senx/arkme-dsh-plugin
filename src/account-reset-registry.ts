export type AccountResetHandler = (userIds: readonly number[]) => void

export interface AccountResetFailure {
  readonly name: string
  readonly error: unknown
}

/**
 * Coordinates Host account-switch/logout cleanup handlers with per-handler error
 * isolation and disposable registration tokens.
 */
export class AccountResetRegistry {
  private readonly entries = new Map<symbol, { name: string; handler: AccountResetHandler }>()

  constructor(private readonly onError?: (name: string, error: unknown) => void) {}

  get size(): number {
    return this.entries.size
  }

  register(name: string, handler: AccountResetHandler): () => void {
    const token = Symbol(name)
    this.entries.set(token, { name, handler })
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      this.entries.delete(token)
    }
  }

  resetAll(userIds: readonly number[]): AccountResetFailure[] {
    const snapshot = [...this.entries.values()]
    const failures: AccountResetFailure[] = []
    for (const entry of snapshot) {
      try {
        entry.handler(userIds)
      } catch (error) {
        failures.push({ name: entry.name, error })
        try {
          this.onError?.(entry.name, error)
        } catch {
          // Diagnostic callbacks must never abort remaining account cleaners.
        }
      }
    }
    return failures
  }

  clear(): void {
    this.entries.clear()
  }
}
