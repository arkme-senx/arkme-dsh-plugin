import type {
  ArkmeMemoryLayer,
  ArkmeMemoryMutateResult,
  ArkmeMemorySearchResult,
  ArkmeMemoryWriteFactsResult,
} from '../../services/memory-service.js'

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
  memoryWriteFacts(
    facts: readonly string[],
    options?: {
      layer?: ArkmeMemoryLayer
      sourceEventId?: string
      signal?: AbortSignal
    },
  ): Promise<ArkmeMemoryWriteFactsResult>
  memoryDelete(memoryId: string, signal?: AbortSignal): Promise<ArkmeMemoryMutateResult>
  memoryCorrect(memoryId: string, reason: string, signal?: AbortSignal): Promise<ArkmeMemoryMutateResult>
}
