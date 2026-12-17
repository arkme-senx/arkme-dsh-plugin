import { defineTool } from '@deepseek-ai/dsh-tools'
import { defineArkmeContextToolModule } from '../../contract/module.js'
import { taggedJSON, TEXT_OUTPUT } from '../../shared/output.js'
import { MAX_RECORDING_ORIGIN_FILTER_KEYS } from '../../../recording-origin-shared.js'

export const recordingTranscriptVersionsTool = defineArkmeContextToolModule({
  meta: {
    id: 'business.recordings.transcript-versions.v1', toolName: 'arkme_recording_transcript_versions',
    kind: 'business', phase: 'host', effect: 'read', profiles: ['business', 'hybrid'],
  },
  create: (_, ports) => defineTool({
    name: 'arkme_recording_transcript_versions',
    description: 'List the current account’s historical recording transcript versions or read a single page of the current or a selected historical version. Historical versions are read-only and their timestamps mark when the prior contents were replaced. Reuse the opaque version reference and cursor from the prior response with the same day and source. Prefer the current version for new summaries and timelines.',
    parameters: {
      action: { type: 'string', enum: ['list', 'read'], required: true },
      date_stamp: { type: 'number', description: 'Recording day timestamp in milliseconds.', required: true },
      source: { type: 'string', enum: ['system', 'doubao'] },
      version_ref: { type: 'string' },
      cursor: { type: 'string' },
      origin_keys: {
        type: 'array',
        description: 'Optional opaque originKey filters copied from a prior transcript response origins list.',
        items: { type: 'string' },
      },
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      if (args.action !== 'list' && args.action !== 'read') throw new Error('转写版本操作无效')
      const date = Number(args.date_stamp)
      const cursor = typeof args.cursor === 'string' && args.cursor ? args.cursor : undefined
      const source: 'system' | 'doubao' = args.source === 'doubao' ? 'doubao' : 'system'
      const options = { signal: exec.signal, source, ...(cursor ? { cursor } : {}) }
      if (args.action === 'list') {
        return taggedJSON('录音转写历史版本', await ports.recordingTranscriptVersions(date, options))
      }
      let originKeys: string[] | undefined
      if (args.origin_keys !== undefined) {
        if (!Array.isArray(args.origin_keys) || args.origin_keys.length > MAX_RECORDING_ORIGIN_FILTER_KEYS
          || !args.origin_keys.every((value): value is string => typeof value === 'string' && value.trim() !== '')) {
          throw new TypeError(`origin_keys 必须是最多 ${String(MAX_RECORDING_ORIGIN_FILTER_KEYS)} 个非空来源标识的数组`)
        }
        originKeys = args.origin_keys
      }
      const page = await ports.recordingTranscriptPage(date, {
        ...options,
        ...(typeof args.version_ref === 'string' && args.version_ref ? { versionRef: args.version_ref } : {}),
        ...(originKeys && originKeys.length > 0 ? { originKeys } : {}),
      })
      return taggedJSON('录音转写', {
        state: page.state, message: page.message, nextCursor: page.nextCursor, viewRef: page.viewRef,
        ...(page.origins?.length ? { origins: page.origins } : {}),
        items: page.items.map(item => ({
          text: item.text, speaker: item.speakerLabel, startAtMillis: item.startAtMillis, endAtMillis: item.endAtMillis,
          playable: item.playable ?? !!item.itemRef,
          ...(item.originKey ? { originKey: item.originKey } : {}),
          ...(item.originFileName ? { originFileName: item.originFileName } : {}),
          ...(item.activeRanges ? { activeRanges: item.activeRanges, activeRangesComplete: item.activeRangesComplete } : {}),
        })),
      })
    },
  }),
})
