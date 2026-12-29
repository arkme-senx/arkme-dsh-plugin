/**
 * Process-wide physical USB serial port lease & cross-account non-PII safety guard.
 *
 * Shared by LocalCaseOwner and LocalRecorderOwner so discovery, refresh, upgrade,
 * Wi-Fi provisioning, SD cleanup, and standalone recorder sync can NEVER race on
 * the same physical serial port or USB CDC interface group.
 */

export interface UsbPortLeaseHandle {
  readonly token: symbol
  readonly groupKey: string
  readonly portKeys: readonly string[]
  readonly isActive: () => boolean
  readonly assertHeld: () => void
  readonly release: () => void
}

export interface PhysicalPortSafetyLock {
  readonly portKey: string
  readonly reason: 'case_commit_pending' | 'pendant_commit_pending' | 'rom_otadata_pending'
  readonly recordedAtMillis: number
}

export function normalizeUsbPortLeaseKey(path: string, platform: string = process.platform): string {
  const trimmed = path.trim()
  if (platform === 'darwin') {
    return trimmed.replace(/^\/dev\/tty\./, '/dev/cu.')
  }
  if (platform === 'win32') {
    return trimmed.toUpperCase()
  }
  return trimmed
}

export class UsbPortLeaseBusyError extends Error {
  readonly code = 'USB_PORT_LEASE_BUSY'
  constructor(message = '该设备串口正在执行其他任务，请等待当前操作完成后再试') {
    super(message)
    this.name = 'UsbPortLeaseBusyError'
  }
}

export class LocalUsbPortLease {
  private readonly heldByPortKey = new Map<string, { token: symbol; groupKey: string; label: string }>()
  private readonly heldByGroupKey = new Map<string, { token: symbol; portKeys: string[]; label: string }>()
  /**
   * Non-PII physical safety guards keyed strictly by normalized port path.
   * Retained across account switches so switching accounts mid-flash or during
   * ESP32-S3 30s PENDING_VERIFY cannot blindly re-open & hardware-reset a flashing port.
   */
  private readonly physicalSafetyLocks = new Map<string, PhysicalPortSafetyLock>()

  acquire(
    portPaths: readonly string[],
    options: { groupKey?: string; label?: string; busyMessage?: string; platform?: string } = {},
  ): UsbPortLeaseHandle {
    const platform = options.platform ?? process.platform
    const normalized = [...new Set(portPaths.map(p => normalizeUsbPortLeaseKey(p, platform)).filter(Boolean))]
    if (normalized.length === 0) {
      throw new UsbPortLeaseBusyError(options.busyMessage ?? '设备串口路径无效')
    }
    const groupKey = options.groupKey?.trim() || normalized[0]!
    if (this.heldByGroupKey.has(groupKey)) {
      throw new UsbPortLeaseBusyError(options.busyMessage)
    }
    for (const portKey of normalized) {
      if (this.heldByPortKey.has(portKey)) {
        throw new UsbPortLeaseBusyError(options.busyMessage)
      }
    }

    const token = Symbol(`${options.label ?? 'usb-lease'}:${groupKey}`)
    const label = options.label ?? 'usb-lease'
    this.heldByGroupKey.set(groupKey, { token, portKeys: normalized, label })
    for (const portKey of normalized) {
      this.heldByPortKey.set(portKey, { token, groupKey, label })
    }

    let released = false
    const isActive = () => !released && this.heldByGroupKey.get(groupKey)?.token === token
    const assertHeld = () => {
      if (!isActive()) {
        throw new UsbPortLeaseBusyError('串口会话已失效，已安全停止当前操作')
      }
    }
    const release = () => {
      if (released) return
      released = true
      if (this.heldByGroupKey.get(groupKey)?.token === token) {
        this.heldByGroupKey.delete(groupKey)
      }
      for (const portKey of normalized) {
        if (this.heldByPortKey.get(portKey)?.token === token) {
          this.heldByPortKey.delete(portKey)
        }
      }
    }

    return { token, groupKey, portKeys: normalized, isActive, assertHeld, release }
  }

  isPortHeld(portPath: string, platform: string = process.platform): boolean {
    return this.heldByPortKey.has(normalizeUsbPortLeaseKey(portPath, platform))
  }

  isGroupHeld(groupKey: string): boolean {
    return this.heldByGroupKey.has(groupKey)
  }

  hasAnyLease(): boolean {
    return this.heldByPortKey.size > 0
  }

  markPhysicalSafetyLock(
    portPath: string,
    reason: PhysicalPortSafetyLock['reason'],
    platform: string = process.platform,
  ): void {
    const portKey = normalizeUsbPortLeaseKey(portPath, platform)
    if (!portKey) return
    this.physicalSafetyLocks.set(portKey, { portKey, reason, recordedAtMillis: Date.now() })
  }

  clearPhysicalSafetyLock(portPath: string, platform: string = process.platform): void {
    const portKey = normalizeUsbPortLeaseKey(portPath, platform)
    if (!portKey) return
    this.physicalSafetyLocks.delete(portKey)
  }

  getPhysicalSafetyLock(portPath: string, platform: string = process.platform): PhysicalPortSafetyLock | null {
    const portKey = normalizeUsbPortLeaseKey(portPath, platform)
    if (!portKey) return null
    return this.physicalSafetyLocks.get(portKey) ?? null
  }

  pruneMissingSafetyLocks(visiblePortPaths: readonly string[], platform: string = process.platform): void {
    const visible = new Set(visiblePortPaths.map(p => normalizeUsbPortLeaseKey(p, platform)))
    for (const key of this.physicalSafetyLocks.keys()) {
      if (!visible.has(key)) {
        this.physicalSafetyLocks.delete(key)
      }
    }
  }

  clearAll(): void {
    this.heldByPortKey.clear()
    this.heldByGroupKey.clear()
    this.physicalSafetyLocks.clear()
  }
}

export const defaultUsbPortLease = new LocalUsbPortLease()
