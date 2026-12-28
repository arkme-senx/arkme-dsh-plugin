import { useCallback, useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type {
  ArkmeRecordingSurfaceDayViewState,
  ArkmeRecordingSurfaceState,
  ArkmeRecordingWindow,
} from '../../types.js'
import { callArkme } from '../api.js'
import { arkmeAuthStore } from '../auth-store.js'
import { recordingCivilKey, recordingDisplayWindow } from '../display-time-zone.js'
import type { RecordingDayCache, RecordingDayView } from './recording-day-cache.js'
import { isValidSurfaceState, resolveSavedRecordingDate } from './recording-surface-helpers.js'

export interface UseRecordingSurfacePersistenceOptions {
  entityAccount: string
  tourSample: boolean
  notificationWindow: ArkmeRecordingWindow | undefined
  selectedDate: Date
  visibleMonth: Date
  timeZone: string | undefined
  activeTab: RecordingDayView['tab']
  summaryVersionId: string
  timelineVersionId: string
  dayCache: RecordingDayCache
  dayScope: string
  cacheAccount: string
  todayRef: MutableRefObject<Date>
  userChangedDateRef: MutableRefObject<boolean>
  recordingTargetRef: MutableRefObject<unknown>
  hydratedSurfaceAccountRef: MutableRefObject<string>
  surfaceHydratedForAccountRef: MutableRefObject<string>
  restoredDayViewsRef: MutableRefObject<Record<string, ArkmeRecordingSurfaceDayViewState>>
  lastSurfaceAccountRef: MutableRefObject<string>
  pendingSurfaceSaveRef: MutableRefObject<{ account: string; state: ArkmeRecordingSurfaceState } | undefined>
  surfaceSaveTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | undefined>
  setSelectedDate: Dispatch<SetStateAction<Date>>
  setVisibleMonth: Dispatch<SetStateAction<Date>>
  setViewSelection: Dispatch<SetStateAction<RecordingDayView & { scope: string }>>
}

/** Owns debounced L1/L2 surface-state persistence, unmount flush, and initial account hydration. */
export function useRecordingSurfacePersistence(options: UseRecordingSurfacePersistenceOptions) {
  const {
    entityAccount,
    tourSample,
    notificationWindow,
    selectedDate,
    visibleMonth,
    timeZone,
    activeTab,
    summaryVersionId,
    timelineVersionId,
    dayCache,
    dayScope,
    cacheAccount,
    todayRef,
    userChangedDateRef,
    recordingTargetRef,
    hydratedSurfaceAccountRef,
    surfaceHydratedForAccountRef,
    restoredDayViewsRef,
    lastSurfaceAccountRef,
    pendingSurfaceSaveRef,
    surfaceSaveTimerRef,
    setSelectedDate,
    setVisibleMonth,
    setViewSelection,
  } = options

  const scheduleSurfacePersist = useCallback((overrideScrollTop?: number) => {
    if (!entityAccount || tourSample || notificationWindow) return
    if (surfaceHydratedForAccountRef.current !== entityAccount && !userChangedDateRef.current) return
    const key = recordingCivilKey(selectedDate)
    const currentView: ArkmeRecordingSurfaceDayViewState = {
      tab: activeTab,
      summaryVersionId,
      timelineVersionId,
      ...(overrideScrollTop !== undefined ? { scrollTop: Math.max(0, Math.round(overrideScrollTop)) }
        : dayCache.get(dayScope, cacheAccount)?.positions[activeTab]?.top !== undefined
          ? { scrollTop: Math.max(0, Math.round(dayCache.get(dayScope, cacheAccount)!.positions[activeTab]!.top)) }
          : {}),
    }
    const nextViews: Record<string, ArkmeRecordingSurfaceDayViewState> = { ...restoredDayViewsRef.current, [key]: currentView }
    const keys = Object.keys(nextViews)
    if (keys.length > 8) {
      for (const stale of keys.slice(0, keys.length - 8)) delete nextViews[stale]
    }
    restoredDayViewsRef.current = nextViews
    const nextState: ArkmeRecordingSurfaceState = {
      selectedDateStamp: selectedDate.getTime(),
      selectedDateCivilKey: key,
      visibleMonthStamp: visibleMonth.getTime(),
      ...(timeZone ? { timeZone } : {}),
      dayViews: nextViews,
      updatedAtMillis: Date.now(),
    }
    const liveAuthAccount = () => {
      const current = arkmeAuthStore.getSnapshot().auth
      return current?.status === 'authenticated' ? `${current.environment}:${current.userId}` : ''
    }
    dayCache.setSurfaceState(entityAccount, nextState)
    if (surfaceSaveTimerRef.current !== undefined) clearTimeout(surfaceSaveTimerRef.current)
    const targetAccount = entityAccount
    pendingSurfaceSaveRef.current = { account: targetAccount, state: nextState }
    surfaceSaveTimerRef.current = setTimeout(() => {
      surfaceSaveTimerRef.current = undefined
      if (pendingSurfaceSaveRef.current?.state === nextState) pendingSurfaceSaveRef.current = undefined
      if (lastSurfaceAccountRef.current !== targetAccount || liveAuthAccount() !== targetAccount) return
      void callArkme<ArkmeRecordingSurfaceState | null>('recordings.cache.surface-state', {
        state: nextState,
        expectedAccountKey: targetAccount,
      }).catch(() => undefined)
    }, 400)
  }, [entityAccount, tourSample, notificationWindow, selectedDate, visibleMonth, timeZone, activeTab, summaryVersionId, timelineVersionId, dayCache, dayScope, cacheAccount])

  useEffect(() => {
    scheduleSurfacePersist()
    return () => {
      if (surfaceSaveTimerRef.current !== undefined) {
        clearTimeout(surfaceSaveTimerRef.current)
        surfaceSaveTimerRef.current = undefined
      }
    }
  }, [scheduleSurfacePersist])

  useEffect(() => () => {
    const pending = pendingSurfaceSaveRef.current
    pendingSurfaceSaveRef.current = undefined
    const liveAuth = arkmeAuthStore.getSnapshot().auth
    const liveAccount = liveAuth?.status === 'authenticated' ? `${liveAuth.environment}:${liveAuth.userId}` : ''
    if (pending && lastSurfaceAccountRef.current === pending.account && liveAccount === pending.account) {
      void callArkme<ArkmeRecordingSurfaceState | null>('recordings.cache.surface-state', {
        state: pending.state,
        expectedAccountKey: pending.account,
      }).catch(() => undefined)
    }
  }, [])

  useEffect(() => {
    const hydrationKey = entityAccount ? `${entityAccount}:${timeZone ?? 'system'}` : ''
    if (!entityAccount || hydratedSurfaceAccountRef.current === hydrationKey) return
    const applySaved = (saved: ArkmeRecordingSurfaceState, targetAccount: string) => {
      if (saved.dayViews) {
        restoredDayViewsRef.current = { ...saved.dayViews, ...restoredDayViewsRef.current }
      }
      if (userChangedDateRef.current || recordingTargetRef.current) return
      const resolved = resolveSavedRecordingDate(saved, todayRef.current, timeZone)
      if (!resolved) return
      setSelectedDate(current => current.getTime() === resolved.selectedDate.getTime() ? current : resolved.selectedDate)
      setVisibleMonth(current => current.getTime() === resolved.visibleMonth.getTime() ? current : resolved.visibleMonth)
      const restoredView = saved.dayViews?.[recordingCivilKey(resolved.selectedDate)]
      if (restoredView) {
        const restoredScope = `${targetAccount}:${resolved.selectedDate.getTime()}:${JSON.stringify(recordingDisplayWindow(resolved.selectedDate, timeZone) ?? null)}`
        setViewSelection(current => current.scope === restoredScope ? current : {
          scope: restoredScope,
          tab: restoredView.tab,
          summaryVersionId: restoredView.summaryVersionId ?? '',
          timelineVersionId: restoredView.timelineVersionId ?? '',
        })
      }
    }
    const l1 = dayCache.getSurfaceState(entityAccount)
    if (l1) {
      hydratedSurfaceAccountRef.current = hydrationKey
      surfaceHydratedForAccountRef.current = entityAccount
      applySaved(l1, entityAccount)
      return
    }
    const controller = new AbortController()
    const targetAccount = entityAccount
    void callArkme<ArkmeRecordingSurfaceState | null>('recordings.cache.surface-state', { expectedAccountKey: targetAccount }, controller.signal)
      .then(saved => {
        if (controller.signal.aborted || lastSurfaceAccountRef.current !== targetAccount) return
        hydratedSurfaceAccountRef.current = hydrationKey
        surfaceHydratedForAccountRef.current = targetAccount
        if (!isValidSurfaceState(saved)) return
        dayCache.setSurfaceState(targetAccount, saved)
        applySaved(saved, targetAccount)
      })
      .catch(() => {
        if (!controller.signal.aborted && lastSurfaceAccountRef.current === targetAccount) {
          hydratedSurfaceAccountRef.current = hydrationKey
          surfaceHydratedForAccountRef.current = targetAccount
        }
      })
    return () => { controller.abort() }
  }, [entityAccount, dayCache, timeZone])

  return scheduleSurfacePersist
}
