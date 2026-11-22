import type { ArkmeMemorySearchResult } from '../../services/memory-service.js'

export interface ArkmeMemoryToolPort {
  memorySearch(
    query: string,
    options?: {
      topK?: number
      layer?: string
      scope?: string
      signal?: AbortSignal
    },
  ): Promise<ArkmeMemorySearchResult>
}
