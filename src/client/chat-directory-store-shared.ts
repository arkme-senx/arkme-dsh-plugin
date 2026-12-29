export type ArkmeClientAccountScope = number | string | undefined

export function clientAccountScopeKey(scope: ArkmeClientAccountScope): string | undefined {
  if (typeof scope === 'number') return Number.isSafeInteger(scope) && scope > 0 ? String(scope) : undefined
  const normalized = scope?.trim()
  return normalized === undefined || normalized === '' || normalized.length > 256 ? undefined : normalized
}

export const MAX_SCOPED_REALTIME_SOURCES = 256

export function retainNewestMapEntries<Value>(map: Map<string, Value>, pinned?: ReadonlyMap<string, unknown> | ReadonlySet<string>): void {
  if (map.size <= MAX_SCOPED_REALTIME_SOURCES) return
  for (const key of map.keys()) {
    if (map.size <= MAX_SCOPED_REALTIME_SOURCES) return
    if (pinned?.has(key)) continue
    map.delete(key)
  }
}
