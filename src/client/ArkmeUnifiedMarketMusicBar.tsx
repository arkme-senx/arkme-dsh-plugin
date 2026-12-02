// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集、4类作品回流与老DSH插件强隔离)
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { MusicNote } from '@phosphor-icons/react/dist/icons/MusicNote'
import { Pause } from '@phosphor-icons/react/dist/icons/Pause'
import { Play } from '@phosphor-icons/react/dist/icons/Play'
import { SkipBack } from '@phosphor-icons/react/dist/icons/SkipBack'
import { SkipForward } from '@phosphor-icons/react/dist/icons/SkipForward'
import { X } from '@phosphor-icons/react/dist/icons/X'
import {
  formatMusicDuration,
  resolveMusicWorkDisplayAuthor,
  type MusicWorkDetailView,
  type MusicWorkSummaryView,
} from '../music-work-contract.js'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'

export interface UnifiedMarketMusicPlayerState {
  currentWork?: MusicWorkSummaryView
  queue: MusicWorkSummaryView[]
  playing: boolean
  loading: boolean
  error: string
}

const COVER_PALETTES: ReadonlyArray<[string, string]> = [
  ['#FF7E5F', '#FEB47B'],
  ['#4B6CB7', '#182848'],
  ['#11998E', '#38EF7D'],
  ['#F7971E', '#FFD200'],
  ['#C33764', '#1D2671'],
  ['#2193B0', '#6DD5ED'],
  ['#7F00FF', '#E100FF'],
  ['#D38312', '#A83279'],
]

export function musicCoverGradient(coverStyle: string | undefined, seed: string): string {
  const map: Record<string, [string, string]> = {
    'sunset-vinyl': ['#FF7E5F', '#FEB47B'],
    'midnight-indigo': ['#4B6CB7', '#182848'],
    'emerald-mist': ['#11998E', '#38EF7D'],
    'amber-glow': ['#F7971E', '#FFD200'],
    'rose-velvet': ['#C33764', '#1D2671'],
    'ocean-pulse': ['#2193B0', '#6DD5ED'],
    'violet-aurora': ['#7F00FF', '#E100FF'],
    'warm-terracotta': ['#D38312', '#A83279'],
  }
  const byStyle = coverStyle ? map[coverStyle] : undefined
  if (byStyle) return `linear-gradient(135deg, ${byStyle[0]}, ${byStyle[1]})`
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0
  const pair = COVER_PALETTES[Math.abs(hash) % COVER_PALETTES.length]!
  return `linear-gradient(135deg, ${pair[0]}, ${pair[1]})`
}

const styles: Record<string, CSSProperties> = {
  bar: {
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: 14,
    padding: '10px 24px',
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    boxShadow: '0 -4px 18px rgba(15, 23, 42, .06)',
  },
  cover: {
    width: 38,
    height: 38,
    borderRadius: 9,
    overflow: 'hidden',
    flex: 'none',
    display: 'grid',
    placeItems: 'center',
    color: '#fff',
  },
  meta: {
    minWidth: 140,
    maxWidth: 240,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    overflow: 'hidden',
  },
  title: {
    fontSize: 13,
    fontWeight: 600,
    color: arkmeTheme.text,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  author: {
    fontSize: 11.5,
    color: arkmeTheme.secondary,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  controls: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    flex: 'none',
  },
  iconBtn: {
    width: 30,
    height: 30,
    borderRadius: '50%',
    border: 0,
    background: 'transparent',
    color: arkmeTheme.text,
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
    padding: 0,
  },
  playBtn: {
    width: 34,
    height: 34,
    borderRadius: '50%',
    border: 0,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
    padding: 0,
  },
  progressWrap: {
    flex: 1,
    minWidth: 120,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  time: {
    fontSize: 11,
    color: arkmeTheme.tertiary,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  range: {
    flex: 1,
    accentColor: arkmeTheme.accent,
    cursor: 'pointer',
    height: 4,
  },
  err: {
    fontSize: 11.5,
    color: arkmeTheme.danger,
    whiteSpace: 'nowrap',
  },
}

export function ArkmeUnifiedMarketMusicBar({
  work,
  queue,
  playing,
  onPlayingChange,
  onSelectWork,
  onClose,
}: {
  work: MusicWorkSummaryView
  queue: readonly MusicWorkSummaryView[]
  playing: boolean
  onPlayingChange(next: boolean): void
  onSelectWork(next: MusicWorkSummaryView): void
  onClose(): void
}) {
  useArkmeLocale()
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const loadedWorkIdRef = useRef<string>('')
  const loadingWorkIdRef = useRef<string>('')
  const onPlayingChangeRef = useRef(onPlayingChange)
  const playingRef = useRef(playing)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [currentSec, setCurrentSec] = useState(0)
  const [durationSec, setDurationSec] = useState(() => (work.duration_ms > 0 ? work.duration_ms / 1000 : 0))
  const [resolving, setResolving] = useState(false)
  const [error, setError] = useState('')
  const author = resolveMusicWorkDisplayAuthor(work)

  useEffect(() => {
    onPlayingChangeRef.current = onPlayingChange
  }, [onPlayingChange])

  useEffect(() => {
    playingRef.current = playing
  }, [playing])

  const currentIdx = queue.findIndex(item => item.work_id === work.work_id)
  const canStep = queue.length > 1

  const stepTrack = (delta: -1 | 1) => {
    if (!canStep) return
    const base = currentIdx >= 0 ? currentIdx : 0
    const nextIdx = (base + delta + queue.length) % queue.length
    const next = queue[nextIdx]
    if (next) onSelectWork(next)
  }

  useEffect(() => {
    const audio = new Audio()
    audio.preload = 'metadata'
    audioRef.current = audio

    const onTimeUpdate = () => setCurrentSec(audio.currentTime || 0)
    const onLoadedMetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) setDurationSec(audio.duration)
    }
    const onEnded = () => {
      onPlayingChangeRef.current(false)
    }
    const onAudioError = () => {
      loadedWorkIdRef.current = ''
      setError(tr('音频加载失败，请稍后重试'))
      onPlayingChangeRef.current(false)
    }
    audio.addEventListener('timeupdate', onTimeUpdate)
    audio.addEventListener('loadedmetadata', onLoadedMetadata)
    audio.addEventListener('ended', onEnded)
    audio.addEventListener('error', onAudioError)

    return () => {
      audio.removeEventListener('timeupdate', onTimeUpdate)
      audio.removeEventListener('loadedmetadata', onLoadedMetadata)
      audio.removeEventListener('ended', onEnded)
      audio.removeEventListener('error', onAudioError)
      audio.pause()
      audio.src = ''
      audioRef.current = null
      loadedWorkIdRef.current = ''
      loadingWorkIdRef.current = ''
    }
  }, [])

  // Load new track only when work_id changes or user explicitly retries after a failure
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    if (loadedWorkIdRef.current === work.work_id) return
    const controller = new AbortController()
    let cancelled = false
    if (loadedWorkIdRef.current !== '') {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      loadedWorkIdRef.current = ''
    }
    loadingWorkIdRef.current = work.work_id
    setCurrentSec(0)
    setDurationSec(work.duration_ms > 0 ? work.duration_ms / 1000 : 0)
    setError('')

    const isSafeAudioUrl = (candidate: string): boolean => /^https?:\/\//i.test(candidate) || candidate.startsWith('/arkme-self/')

    const startPlayback = async () => {
      let url = (work.audio_url ?? '').trim()
      if (!url) {
        setResolving(true)
        try {
          const detail = await callArkme<MusicWorkDetailView>('music-works.detail', { work_id: work.work_id }, controller.signal)
          if (cancelled || controller.signal.aborted) return
          url = (detail.audio_url ?? '').trim()
        } catch (caught) {
          if (cancelled || controller.signal.aborted) return
          loadedWorkIdRef.current = ''
          setError(caught instanceof Error ? caught.message : tr('获取音乐播放地址失败'))
          onPlayingChangeRef.current(false)
          return
        } finally {
          if (!cancelled) setResolving(false)
          if (loadingWorkIdRef.current === work.work_id) loadingWorkIdRef.current = ''
        }
      }
      if (cancelled || controller.signal.aborted) return
      if (!url || !isSafeAudioUrl(url)) {
        loadedWorkIdRef.current = ''
        if (loadingWorkIdRef.current === work.work_id) loadingWorkIdRef.current = ''
        setError(tr('该作品暂无可播放音频'))
        onPlayingChangeRef.current(false)
        return
      }
      audio.src = url
      loadedWorkIdRef.current = work.work_id
      if (loadingWorkIdRef.current === work.work_id) loadingWorkIdRef.current = ''
      audio.load()
      if (playingRef.current) {
        try {
          await audio.play()
        } catch {
          if (!cancelled) onPlayingChangeRef.current(false)
        }
      }
    }

    void startPlayback()
    return () => {
      cancelled = true
      controller.abort()
      if (loadingWorkIdRef.current === work.work_id) loadingWorkIdRef.current = ''
    }
  }, [work.work_id, work.audio_url, work.duration_ms, loadAttempt])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    if (loadedWorkIdRef.current !== work.work_id || !audio.src) {
      if (playing && loadingWorkIdRef.current !== work.work_id) {
        setLoadAttempt(attempt => attempt + 1)
      }
      return
    }
    if (playing) {
      if (audio.paused) {
        void audio.play().catch(() => { onPlayingChangeRef.current(false) })
      }
    } else if (!audio.paused) {
      audio.pause()
    }
  }, [playing, work.work_id])

  const seek = (nextSec: number) => {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = nextSec
    setCurrentSec(nextSec)
  }

  return <footer style={styles.bar} data-unified-market-music-bar="true" aria-label={tr('音乐试听条')}>
    <div style={{ ...styles.cover, background: musicCoverGradient(work.cover_style, work.work_id) }}>
      {work.cover_url
        ? <img src={work.cover_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        : <MusicNote size={18} weight="bold" aria-hidden />}
    </div>
    <div style={styles.meta}>
      <span style={styles.title} title={work.title}>{work.title}</span>
      <span style={styles.author}>{author.name}</span>
    </div>
    <div style={styles.controls}>
      {canStep && <button type="button" style={styles.iconBtn} aria-label={tr('上一首')} onClick={() => stepTrack(-1)}>
        <SkipBack size={16} weight="fill" />
      </button>}
      <button
        type="button"
        style={styles.playBtn}
        disabled={resolving}
        aria-label={playing ? tr('暂停音乐') : tr('播放音乐')}
        onClick={() => onPlayingChange(!playing)}
      >
        {playing ? <Pause size={16} weight="fill" /> : <Play size={16} weight="fill" />}
      </button>
      {canStep && <button type="button" style={styles.iconBtn} aria-label={tr('下一首')} onClick={() => stepTrack(1)}>
        <SkipForward size={16} weight="fill" />
      </button>}
    </div>
    <div style={styles.progressWrap}>
      <span style={styles.time}>{formatMusicDuration(currentSec * 1000) || '0:00'}</span>
      <input
        type="range"
        min={0}
        max={Math.max(1, Math.floor(durationSec))}
        value={Math.min(Math.floor(currentSec), Math.max(1, Math.floor(durationSec)))}
        onChange={e => seek(Number(e.target.value))}
        style={styles.range}
        aria-label={tr('播放进度')}
      />
      <span style={styles.time}>{formatMusicDuration(durationSec * 1000) || '0:00'}</span>
    </div>
    {error !== '' && <span style={styles.err}>{error}</span>}
    <button type="button" style={styles.iconBtn} aria-label={tr('关闭试听条')} onClick={onClose}>
      <X size={16} />
    </button>
  </footer>
}
