import { useSyncExternalStore, type ComponentProps, type RefObject } from 'react'
import { ArkmeRecordingTimeline } from './ArkmeRecordingTimeline.js'
import type { ArkmeRecordingWorkbenchItem } from '../../types.js'
import { useRecordingReadingPosition } from './useRecordingReadingPosition.js'
import type { RecordingPlaybackPositionStore } from './useRecordingPlayback.js'

const noopSubscribe = () => () => undefined
const getUndefined = (): number | undefined => undefined

/** Keep scroll-driven and 4Hz playback updates inside the header, away from the all-day transcript list. */
export function RecordingTranscriptTimeline({ transcriptRoot, followTranscript, readingItems, playheadStore, playheadMillis, ...props }: ComponentProps<typeof ArkmeRecordingTimeline> & {
  transcriptRoot: RefObject<HTMLDivElement>
  followTranscript: boolean
  readingItems?: readonly Pick<ArkmeRecordingWorkbenchItem, 'itemId' | 'startAtMillis' | 'endAtMillis'>[]
  playheadStore?: RecordingPlaybackPositionStore
}) {
  const readingRange = useRecordingReadingPosition(transcriptRoot, readingItems ?? props.items, followTranscript, props.dayStartMillis ?? 0)
  const subscribedPlayhead = useSyncExternalStore(
    playheadStore ? playheadStore.subscribe : noopSubscribe,
    playheadStore ? playheadStore.getSnapshot : getUndefined,
    getUndefined,
  )
  const effectivePlayhead = playheadStore ? subscribedPlayhead : playheadMillis
  return <ArkmeRecordingTimeline
    {...props}
    {...(effectivePlayhead === undefined ? {} : { playheadMillis: effectivePlayhead })}
    readingRange={readingRange}
  />
}
