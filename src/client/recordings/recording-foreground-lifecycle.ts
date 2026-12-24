export interface BoundedBackoffOptions {
  baseMs: number
  maxFastRetries: number
  fastCapMs: number
  recoveryMs: number
}

function isRecordingPageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

function isRecordingBrowserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

export function isRecordingForeground(): boolean {
  return isRecordingPageVisible() && isRecordingBrowserOnline()
}

export function computeBoundedBackoffMs(attempts: number, options: BoundedBackoffOptions): number {
  if (attempts > options.maxFastRetries) return options.recoveryMs
  const exponent = Math.max(0, attempts - 1)
  return Math.min(options.fastCapMs, options.baseMs * (2 ** exponent))
}

export function subscribeRecordingForeground(handlers: {
  onResume: (source: 'visibility' | 'online') => void
  onPause?: () => void
}): () => void {
  const { onResume, onPause } = handlers
  const handleVisibility = () => {
    if (isRecordingForeground()) onResume('visibility')
    else onPause?.()
  }
  const handleOnline = () => {
    if (isRecordingForeground()) onResume('online')
  }
  const handleOffline = () => {
    onPause?.()
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', handleVisibility)
  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline)
    if (onPause) window.addEventListener('offline', handleOffline)
  }
  return () => {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', handleVisibility)
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline)
      if (onPause) window.removeEventListener('offline', handleOffline)
    }
  }
}
