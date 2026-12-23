// PARITY_SPEC: docs/feature-parity/device-security-system-miniapp.md (跨端对齐必读：桌面端左下角头像入口轻量拉起官方系统小程序 account-devices)
import { useEffect, useState } from 'react'
import { Devices } from '@phosphor-icons/react/dist/icons/Devices'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { callArkme } from './api.js'
import { tr, useArkmeLocale } from './locale.js'
import {
  subscribeLoginDeviceChanges,
  subscribeLoginDeviceSurfaceRefresh,
} from './login-device-events.js'

interface LoginDeviceSummary {
  accountScope?: string
  total?: number
}

/**
 * Lightweight profile-menu entry row (parity with mobile `settings.account_row` Host Surface).
 * Clicking opens the verified cloud `account-devices` System MiniApp instead of a native desktop modal.
 */
export function LoginDeviceEntry({ accountScope, onOpen }: { accountScope: string; onOpen: () => void }) {
  useArkmeLocale()
  const [summary, setSummary] = useState<LoginDeviceSummary>()
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void callArkme<LoginDeviceSummary>('account.devices.summary', { accountScope }, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted && (!value.accountScope || value.accountScope === accountScope)) {
          setSummary(value)
        }
      })
      .catch(() => undefined)
    return () => { controller.abort() }
  }, [accountScope, refreshTick])

  useEffect(() => {
    const stopSurface = subscribeLoginDeviceSurfaceRefresh(accountScope, () => {
      setRefreshTick((v) => v + 1)
    })
    const stopConn = subscribeLoginDeviceChanges(accountScope, () => {
      setRefreshTick((v) => v + 1)
    })
    return () => {
      stopSurface()
      stopConn()
    }
  }, [accountScope])

  const activeCount = summary && (!summary.accountScope || summary.accountScope === accountScope) && typeof summary.total === 'number' && summary.total > 0
    ? summary.total
    : 0

  return (
    <button type="button" className="device-profile-entry" onClick={onOpen}>
      <Devices size={19} />
      <span>
        <strong>
          {activeCount > 0 ? tr('已在{count}台设备上登录', { count: activeCount }) : tr('登录设备管理')}
        </strong>
      </span>
      <CaretRight size={15} />
    </button>
  )
}
