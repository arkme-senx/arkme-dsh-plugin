import type { CSSProperties, ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ChartBar } from '@phosphor-icons/react/dist/icons/ChartBar'
import { ClockCounterClockwise } from '@phosphor-icons/react/dist/icons/ClockCounterClockwise'
import { AnalysisDropdown as RecordingAnalysisDropdown } from '../AnalysisModelDialog.js'
import { arkmeTheme } from '../arkme-theme.js'
import { tr } from '../locale.js'
import type { ArkmeRecordingVersion } from '../../types.js'
import { RecordingComparisonMenu } from './RecordingComparisonMenu.js'
import { RecordingDesktopIcon } from './RecordingDesktopIcon.js'
import { RecordingTranscriptExportButton } from './RecordingTranscriptExportButton.js'
import { RecordingTranscriptSearch } from './RecordingTranscriptSearch.js'
import { recordingSurfaceDetailStyles, versionLabel } from './recording-surface-helpers.js'

export function RecordingTranscriptToolbar({
  inline,
  toolbarStyle,
  actionClusterStyle,
  actionButtonStyle,
  showHistoryButton,
  historyOpen,
  onOpenHistory,
  searchKey,
  query,
  searchPending,
  searchIncomplete,
  searchPosition,
  hitCount,
  onSearchChange,
  onSearchFind,
  onSearchPrevious,
  onSearchNext,
  workbenchEnabled,
  comparisonKey,
  dateStamp,
  comparisonActive,
  comparisonRefreshRevision,
  dayLoading,
  comparisonLoading,
  mediaPath,
  onDoubao,
  onStopPlayback,
  selectionMode,
  entitiesOpen,
  onToggleEntities,
  showSpeechStats,
  speechStatsOpen,
  onToggleSpeechStats,
  exportPending,
  exportError,
  loadedCount,
  onExport,
}: {
  inline: boolean
  toolbarStyle: CSSProperties
  actionClusterStyle: CSSProperties
  actionButtonStyle: CSSProperties
  showHistoryButton: boolean
  historyOpen: boolean
  onOpenHistory(): void
  searchKey: number
  query: string
  searchPending: boolean
  searchIncomplete: boolean
  searchPosition: number
  hitCount: number
  onSearchChange(value: string): void
  onSearchFind(): void
  onSearchPrevious(): void
  onSearchNext(): void
  workbenchEnabled: boolean
  comparisonKey: string
  dateStamp: number
  comparisonActive: boolean
  comparisonRefreshRevision: string
  dayLoading: boolean
  comparisonLoading: boolean
  mediaPath: string
  onDoubao(): void
  onStopPlayback(): void
  selectionMode: boolean
  entitiesOpen: boolean
  onToggleEntities(): void
  showSpeechStats: boolean
  speechStatsOpen: boolean
  onToggleSpeechStats(): void
  exportPending: boolean
  exportError: string
  loadedCount: number
  onExport(): Promise<void>
}) {
  return <div role="group" aria-label={tr('转写操作')}
    style={inline ? { ...toolbarStyle, position: 'relative', top: 'auto', right: 'auto', justifySelf: 'end', margin: '8px 12px 0' } : toolbarStyle}>
    {showHistoryButton && <Tooltip label={tr('历史')} side="bottom" delayMs={200}>
      <button data-arkme-feedback="neutral" type="button" aria-label={tr('查看转写历史')} aria-haspopup="dialog" aria-expanded={historyOpen}
        style={actionButtonStyle} onClick={onOpenHistory}><ClockCounterClockwise size={18} /></button>
    </Tooltip>}
    <RecordingTranscriptSearch key={searchKey} query={query}
      pending={searchPending}
      incomplete={searchIncomplete}
      position={searchPosition} count={hitCount}
      onChange={onSearchChange}
      onFind={onSearchFind}
      onPrevious={onSearchPrevious}
      onNext={onSearchNext} />
    <span style={actionClusterStyle}>
      {workbenchEnabled && <>
        <RecordingComparisonMenu key={comparisonKey} dateStamp={dateStamp} active={comparisonActive} refreshRevision={comparisonRefreshRevision}
          disabled={dayLoading || comparisonLoading} busy={comparisonLoading}
          buttonStyle={actionButtonStyle} mediaPath={mediaPath} onDoubao={onDoubao} onOpenResult={onStopPlayback} />
        {!selectionMode && <Tooltip label={tr('实体')} side="bottom" delayMs={200}>
          <button data-arkme-feedback="neutral" type="button" aria-label={tr('查看录音实体')} aria-expanded={entitiesOpen} disabled={dayLoading}
            style={{ ...actionButtonStyle, ...(entitiesOpen ? { background: arkmeTheme.subtle, color: arkmeTheme.text } : {}) }}
            data-recording-entity-trigger onClick={onToggleEntities}><RecordingDesktopIcon name="entities" size={18} /></button>
        </Tooltip>}
      </>}
      {showSpeechStats && <Tooltip label={tr('我的说话统计')} side="bottom" delayMs={200}>
        <button data-arkme-feedback="neutral" type="button" aria-label={tr('我的说话统计')} aria-expanded={speechStatsOpen}
          style={{ ...actionButtonStyle, ...(speechStatsOpen ? { background: arkmeTheme.subtle, color: arkmeTheme.text } : {}) }}
          onClick={onToggleSpeechStats}><ChartBar size={18} aria-hidden /></button>
      </Tooltip>}
    </span>
    <RecordingTranscriptExportButton pending={exportPending}
      error={exportError}
      loadedCount={loadedCount}
      style={actionButtonStyle} onExport={onExport} />
  </div>
}

export function RecordingNotificationVersionNotice({
  kind,
  requestedId,
  error,
  alternatives,
  statusStyle,
  errorStyle,
  onRetry,
  onChange,
}: {
  kind: 'summary' | 'timeline'
  requestedId: string
  error: string | undefined
  alternatives: readonly ArkmeRecordingVersion[]
  statusStyle: CSSProperties
  errorStyle: CSSProperties
  onRetry(): void
  onChange(id: string): void
}) {
  const message = error !== undefined
    ? tr(kind === 'summary' ? '读取总结失败：{v0}' : '读取时间轴失败：{v0}', { v0: error })
    : tr(kind === 'summary' ? '当前账号下未找到该总结版本。' : '当前账号下未找到该时间轴版本。')
  return <>
    <div role={error !== undefined ? 'alert' : 'status'} style={error !== undefined ? errorStyle : statusStyle}>
      {message} <button type="button" style={{ color: 'inherit', background: 'transparent', border: 0, cursor: 'pointer', textDecoration: 'underline' }} onClick={onRetry}>{tr('重新读取')}</button>
    </div>
    {alternatives.length > 0 && <div style={recordingSurfaceDetailStyles.versionBar}>
      <span style={recordingSurfaceDetailStyles.versionLabel}>{tr('历史版本：')}</span>
      <RecordingAnalysisDropdown ariaLabel={`切换${kind === 'summary' ? tr('总结') : tr('时间轴')}版本`} value={requestedId}
        options={[{ value: requestedId, label: tr('选择其他版本') }, ...alternatives.map(item => ({ value: item.id, label: versionLabel(item) }))]}
        width={320} variant="version" onChange={onChange} />
    </div>}
  </>
}

export function RecordingTranscriptEdgeControl({
  testAttr,
  direction,
  status,
  overviewStatusStyle,
  actionButtonStyle,
  onRetryChanged,
  onLoad,
  spinner,
}: {
  testAttr: 'context' | 'seek'
  direction: 'before' | 'after'
  status: 'idle' | 'loading' | 'done' | 'error' | 'changed'
  overviewStatusStyle: CSSProperties
  actionButtonStyle: CSSProperties
  onRetryChanged(): void
  onLoad(): void
  spinner?: ReactNode
}) {
  const earlier = direction === 'before'
  const label = earlier ? tr('加载更早的转写') : tr('加载更晚的转写')
  const dataProps = testAttr === 'context'
    ? { 'data-recording-context-edge': direction, 'data-context-status': status }
    : { 'data-recording-seek-edge': direction, 'data-seek-status': status }
  return <div {...dataProps}
    style={{ ...overviewStatusStyle, minHeight: 28, justifyContent: 'center', ...(testAttr === 'seek' ? { padding: '4px 0' } : {}) }}>
    {status === 'loading' ? <span role="status">{spinner}{earlier ? tr('正在加载更早的转写…') : tr('正在加载更晚的转写…')}</span>
      : status === 'done' ? <span>{earlier ? tr('已到当天最早的转写') : tr('已到当天最晚的转写')}</span>
      : status === 'changed' ? <button type="button" style={{ ...actionButtonStyle, width: 'auto', ...(testAttr === 'seek' ? { padding: '0 8px' } : {}) }} onClick={onRetryChanged}>{tr('转写已更新，重新定位')}</button>
      : <button type="button" style={{ ...actionButtonStyle, width: 'auto', ...(testAttr === 'seek' ? { padding: '0 8px' } : {}) }} onClick={onLoad}>
        {status === 'error' ? (earlier ? tr('重试加载更早的转写') : tr('重试加载更晚的转写')) : label}
      </button>}
  </div>
}

