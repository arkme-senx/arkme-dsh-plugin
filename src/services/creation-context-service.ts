import type { CreationContext, CreationContextExtractRequest, CreationContextExtractResponse } from '../creation-context.js'
import type { ModelHubMusicOriginContext } from '../model-hub.js'
import type { ServiceRuntime } from './service.js'

export class CreationContextService {
  constructor(private readonly runtime: ServiceRuntime) {}

  async extractCreationContext(
    input: CreationContextExtractRequest,
    signal?: AbortSignal,
  ): Promise<CreationContextExtractResponse> {
    const session = await this.runtime.requireSession()
    return await this.runtime.authenticatedIntelligentPost<CreationContextExtractResponse>(
      '/api/v1/creation-context/extract',
      input as unknown as Record<string, unknown>,
      session,
      signal,
    )
  }

  async persistMusicWorkFromJob(
    input: {
      job_uid: string
      title?: string
      origin_context?: ModelHubMusicOriginContext
      creation_context?: CreationContext
    },
    signal?: AbortSignal,
  ): Promise<{ work?: Record<string, unknown> }> {
    const session = await this.runtime.requireSession()
    return await this.runtime.authenticatedWorldPost<{ work?: Record<string, unknown> }>(
      '/api/v1/music-works/persist-job',
      input as unknown as Record<string, unknown>,
      session,
      signal,
    )
  }
}
