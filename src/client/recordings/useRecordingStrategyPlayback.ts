import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { ArkmeRecordingOriginKind } from '../../types.js'
import { callArkme } from '../api.js'
import { requiresPendantPlaybackLoudnessBoost } from './pendant-playback-dsp.js'
import { attachPendantPlaybackEnhancer, warmUpPendantPlaybackAudioContext } from './pendant-playback-enhancer.js'

/** Source and day views use the same opaque strategy-item playback contract. */
export function useRecordingStrategyPlayback(mediaPath: string, stopPlayback: MutableRefObject<(() => void) | undefined>) {
  const [activeItemRef, setActiveItemRef] = useState(''), [error, setError] = useState('')
  const player = useRef<HTMLAudioElement>(), request = useRef<AbortController>(), detachEnhancer = useRef<(() => void) | undefined>()
  const stop = () => {
    request.current?.abort(); setActiveItemRef('')
    detachEnhancer.current?.(); detachEnhancer.current = undefined
    if (player.current) {
      player.current.onerror = null; player.current.onended = null
      player.current.pause(); player.current.removeAttribute('src'); player.current.load(); player.current = undefined
    }
  }
  useEffect(() => stop, [])
  const play = async (itemRef: string) => {
    warmUpPendantPlaybackAudioContext()
    setError(''); stopPlayback.current?.(); stop(); stopPlayback.current = stop
    const controller = new AbortController(); request.current = controller
    try {
      const media = await callArkme<{ playbackRef: string; originKind?: ArkmeRecordingOriginKind }>('recordings.strategies', { action: 'playback', itemRef }, controller.signal)
      if (controller.signal.aborted) return
      const audio = new Audio(`${mediaPath}?ref=${encodeURIComponent(media.playbackRef)}`); player.current = audio
      audio.onerror = () => { if (player.current === audio) { stop(); setError('播放失败，请重试') } }
      audio.onended = () => { if (player.current === audio) stop() }
      if (requiresPendantPlaybackLoudnessBoost(media.originKind)) {
        const enhancement = attachPendantPlaybackEnhancer(audio, media.originKind)
        detachEnhancer.current = enhancement.detach
        await enhancement.ready
        if (controller.signal.aborted || player.current !== audio) return
      }
      await audio.play()
      if (!controller.signal.aborted) setActiveItemRef(itemRef)
    } catch (reason) { if (!controller.signal.aborted) { stop(); setError(reason instanceof Error ? reason.message : '播放失败') } }
  }
  return { activeItemRef, error, play, stop }
}
