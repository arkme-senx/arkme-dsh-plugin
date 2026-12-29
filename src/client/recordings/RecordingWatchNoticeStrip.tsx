import { CircleNotch } from '@phosphor-icons/react/dist/icons/CircleNotch'
import type { RecordingWatchItem } from '../../recording-watch.js'
import type { ArkmeRecordingDay, ArkmeRecordingWindow } from '../../types.js'
import { arkmeTheme } from '../arkme-theme.js'
import { arkmeIntlLocale, tr } from '../locale.js'
import { recordingFileStatusLabel } from './recording-day-files.js'
import { recordingDisplayName } from './recording-display-name.js'

export interface RecordingWatchNoticeEntry {
  item: RecordingWatchItem
  kind: 'pending' | 'completed-outside-prefix' | 'completed-hidden-origin' | 'terminal-non-readable' | 'terminal-attention'
  token: string
  hiddenByOrigin?: boolean
  outsidePrefix?: boolean
}

export function RecordingWatchNoticeStrip({
  watchNotices,
  timeZone,
  loadedSessionBounds,
  dayWindow,
  selectedDate,
  currentOverviewItems,
  dayTranscript,
  playableSessionKeys,
  workbenchEnabled,
  onJump,
  onPlay,
  onResetOrigins,
  onOpenFiles,
  onDismiss,
}: {
  watchNotices: readonly RecordingWatchNoticeEntry[]
  timeZone: string | undefined
  loadedSessionBounds: ReadonlyMap<string, { minStart: number; maxEnd: number; firstItemId: string }>
  dayWindow: ArkmeRecordingWindow | undefined
  selectedDate: Date
  currentOverviewItems: ReadonlyArray<{ sessionKey?: string | undefined; startAtMillis: number; endAtMillis: number }> | undefined
  dayTranscript: ArkmeRecordingDay['transcript'] | undefined
  playableSessionKeys: ReadonlySet<string>
  workbenchEnabled: boolean
  onJump(targetMillis: number, target: { sessionKey: string; itemId?: string }): void
  onPlay(sessionKey: string, fallbackStartAtMillis: number): void
  onResetOrigins(): void
  onOpenFiles(): void
  onDismiss(taskKey: string, token: string): void
}) {
  if (watchNotices.length === 0) return null
  return <div data-recording-watch-notices role="status" style={{ padding: '6px 12px', display: 'grid', gap: 6, borderBottom: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.base }}>
    {watchNotices.map(({ item, kind, token, hiddenByOrigin, outsidePrefix }) => {
      const label = recordingDisplayName(item) || new Date(item.startAtMillis).toLocaleTimeString(arkmeIntlLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
      const statusText = kind === 'pending'
        ? tr(recordingFileStatusLabel(item))
        : kind === 'completed-hidden-origin'
          ? tr('有新录音在当前来源筛选中隐藏')
          : kind === 'completed-outside-prefix'
            ? tr('新录音已转写完成')
            : kind === 'terminal-attention'
              ? tr(recordingFileStatusLabel(item))
              : item.status === 'completed'
                ? tr('已完成 · 暂无可展示转写')
                : tr(recordingFileStatusLabel(item))
      const sessionBound = loadedSessionBounds.get(item.sessionKey)
      const sessionJumpAnchor = sessionBound?.minStart
      const sessionJumpItemId = sessionBound?.firstItemId
      const jumpTargetMillis = sessionJumpAnchor ?? item.startAtMillis
      const dayStartMillis = dayWindow ? dayWindow.dateStamp : selectedDate.getTime()
      const jumpHitsOtherLoadedSession = sessionJumpAnchor === undefined
        && currentOverviewItems?.some(ov =>
          ov.sessionKey !== undefined
          && ov.sessionKey !== item.sessionKey
          && ov.startAtMillis <= jumpTargetMillis
          && ov.endAtMillis > jumpTargetMillis,
        ) === true
      const jumpOutsideDayWithoutAnchor = sessionJumpAnchor === undefined && item.startAtMillis < dayStartMillis
      const jumpMissingOnCompleteDay = sessionJumpAnchor === undefined && dayTranscript?.state === 'ready' && dayTranscript.nextCursor === ''
      const canJump = (kind === 'completed-outside-prefix' || (kind === 'terminal-attention' && outsidePrefix === true))
        && !jumpHitsOtherLoadedSession
        && !jumpOutsideDayWithoutAnchor
        && !jumpMissingOnCompleteDay
      const canPlay = canJump && playableSessionKeys.has(item.sessionKey)
      const canResetOrigin = kind === 'completed-hidden-origin' || (kind === 'terminal-attention' && hiddenByOrigin === true)
      return <div key={item.taskKey} data-recording-watch-notice={item.taskKey} data-recording-watch-notice-kind={kind} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '6px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1, fontSize: 12, color: arkmeTheme.secondary }}>
        {kind === 'pending' && <CircleNotch size={12} className="arkme-icon-spin" aria-hidden />}
        <span style={{ fontWeight: 500, color: arkmeTheme.text, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        <span>{statusText}</span>
        <span style={{ marginInlineStart: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {canJump && <button type="button" onClick={() => { onJump(jumpTargetMillis, { sessionKey: item.sessionKey, ...(sessionJumpItemId ? { itemId: sessionJumpItemId } : {}) }) }} style={{ border: 0, padding: 0, background: 'transparent', color: arkmeTheme.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('跳至该段')}</button>}
          {canPlay && <button type="button" onClick={() => { onPlay(item.sessionKey, item.startAtMillis) }} style={{ border: 0, padding: 0, background: 'transparent', color: arkmeTheme.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('播放原音')}</button>}
          {canResetOrigin && <button type="button" onClick={onResetOrigins} style={{ border: 0, padding: 0, background: 'transparent', color: arkmeTheme.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('显示全部来源')}</button>}
          {(kind === 'terminal-non-readable' || kind === 'terminal-attention' || kind === 'completed-hidden-origin') && workbenchEnabled && <button type="button" onClick={onOpenFiles} style={{ border: 0, padding: 0, background: 'transparent', color: arkmeTheme.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('查看文件')}</button>}
          {kind !== 'pending' && <button type="button" aria-label={tr('关闭提示')} onClick={() => { onDismiss(item.taskKey, token) }} style={{ border: 0, padding: 0, background: 'transparent', color: arkmeTheme.tertiary, cursor: 'pointer', font: 'inherit' }}>×</button>}
        </span>
      </div>
    })}
  </div>
}
