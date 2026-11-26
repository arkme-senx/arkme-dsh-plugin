export const ARKO_HOME_VISIT_IDLE_MILLIS = 30 * 60 * 1000

export type ArkoHomeRemoteDestination = {
  readonly kind: 'remote'
  readonly runtimeRef: string
  readonly desktopName: string
  readonly workspaceRef?: string
}

export type ArkoHomeDestination = 'cloud' | 'cloud-thread' | 'local' | ArkoHomeRemoteDestination

export function isRemoteArkoDestination(value: ArkoHomeDestination): value is ArkoHomeRemoteDestination {
  return typeof value === 'object' && value !== null && value.kind === 'remote'
}

export function arkoDestinationKey(value: ArkoHomeDestination): string {
  return isRemoteArkoDestination(value) ? `remote:${value.runtimeRef}` : value
}

export interface ArkoHomeSuggestion {
  readonly label: string
  readonly destination: ArkoHomeDestination
}

function sameLocalDay(leftMillis: number, rightMillis: number): boolean {
  const left = new Date(leftMillis)
  const right = new Date(rightMillis)
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate()
}

export function shouldStartNewArkoHomeVisit(awayAtMillis: number, nowMillis: number): boolean {
  if (!Number.isFinite(awayAtMillis) || awayAtMillis <= 0 || nowMillis < awayAtMillis) return false
  if (nowMillis - awayAtMillis >= ARKO_HOME_VISIT_IDLE_MILLIS) return true
  return !sameLocalDay(awayAtMillis, nowMillis)
}

export function arkoHomeShowsMessage(
  createdAtMillis: number | undefined,
  isLocalPending: boolean,
  visitStartMillis: number,
): boolean {
  if (createdAtMillis !== undefined && Number.isFinite(createdAtMillis) && createdAtMillis > 0) {
    return createdAtMillis >= visitStartMillis
  }
  return isLocalPending
}

export function arkoHomeGreeting(hour: number): string {
  if (hour >= 5 && hour < 11) return '早上好'
  if (hour >= 11 && hour < 13) return '中午好'
  if (hour >= 13 && hour < 18) return '下午好'
  return '晚上好'
}

export function arkoHomeSuggestions(hour: number): readonly ArkoHomeSuggestion[] {
  if (hour >= 5 && hour < 11) {
    return [
      { label: '今天有什么安排', destination: 'cloud' },
      { label: '我最近和谁聊过', destination: 'cloud' },
      { label: '帮我设计一套桌面聊天主题', destination: 'cloud' },
      { label: '整理本机今日待办与文件', destination: 'local' },
    ]
  }
  if (hour >= 11 && hour < 18) {
    return [
      { label: '总结我今天的聊天', destination: 'cloud' },
      { label: '我最近和谁聊过', destination: 'cloud' },
      { label: '帮我设计一套桌面聊天主题', destination: 'cloud' },
      { label: '整理本机最近文档', destination: 'local' },
    ]
  }
  return [
    { label: '总结我今天的聊天', destination: 'cloud' },
    { label: '明天有什么安排', destination: 'cloud' },
    { label: '帮我设计一套桌面聊天主题', destination: 'cloud' },
    { label: '复盘本机今日工作文件', destination: 'local' },
  ]
}

export function formatArkoHomeRelativeTime(atMillis: number, nowMillis = Date.now()): string {
  if (!Number.isFinite(atMillis) || atMillis <= 0) return ''
  const diffMinutes = Math.max(0, Math.floor((nowMillis - atMillis) / 60_000))
  if (diffMinutes < 1) return '刚刚'
  if (diffMinutes < 60) return `${String(diffMinutes)} 分钟前`
  if (diffMinutes < 24 * 60) return `${String(Math.floor(diffMinutes / 60))} 小时前`
  if (diffMinutes < 48 * 60) return '昨天'
  if (diffMinutes < 7 * 24 * 60) return `${String(Math.floor(diffMinutes / (24 * 60)))} 天前`
  const date = new Date(atMillis)
  return `${String(date.getMonth() + 1)}月${String(date.getDate())}日`
}

export class ArkoHomeVisitClock {
  private readonly starts = new Map<string, number>()
  private readonly hiddenAt = new Map<string, number>()

  start(accountKey: string, nowMillis = Date.now()): number {
    const existing = this.starts.get(accountKey)
    if (existing !== undefined) return existing
    this.starts.set(accountKey, nowMillis)
    return nowMillis
  }

  reset(accountKey: string, nowMillis = Date.now()): number {
    this.hiddenAt.delete(accountKey)
    this.starts.set(accountKey, nowMillis)
    return nowMillis
  }

  markHidden(accountKey: string, nowMillis = Date.now()): void {
    this.hiddenAt.set(accountKey, nowMillis)
  }

  returnedToForeground(accountKey: string, nowMillis = Date.now()): { visitStartMillis: number; changed: boolean } {
    const away = this.hiddenAt.get(accountKey)
    this.hiddenAt.delete(accountKey)
    if (away !== undefined && shouldStartNewArkoHomeVisit(away, nowMillis)) {
      this.starts.set(accountKey, nowMillis)
      return { visitStartMillis: nowMillis, changed: true }
    }
    return { visitStartMillis: this.start(accountKey, nowMillis), changed: false }
  }

  clear(accountKey?: string): void {
    if (accountKey === undefined) {
      this.starts.clear()
      this.hiddenAt.clear()
      return
    }
    this.starts.delete(accountKey)
    this.hiddenAt.delete(accountKey)
  }
}

export const arkoHomeVisitClock = new ArkoHomeVisitClock()
