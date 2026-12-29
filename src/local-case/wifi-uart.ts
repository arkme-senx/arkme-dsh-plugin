// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：充电盒 USB Wi-Fi 配网协议、2.4GHz 校验、4-AP 淘汰与零凭证落盘)
import { setTimeout as delay } from 'node:timers/promises'
import type { CaseUartClient, ParsedCaseStatus } from './uart-client.js'

/** Firmware MAX_AP capacity in JW_Station/main/wifi_sta.c. */
export const CASE_WIFI_MAX_SAVED_APS = 4

export interface CaseWifiSavedNetwork {
  /** Exact SSID string (preserving any legal trailing spaces). */
  ssid: string
  /** Raw entry suffix from WIFI_LIST before stripping optional " (open)". */
  rawName: string
  isOpen: boolean
  /** True when the raw entry ended with " (open)" and could be either an open AP or a literal SSID ending in " (open)". */
  openSuffixAmbiguous: boolean
}

export interface CaseWifiScannedNetwork {
  ssid: string
  rssi: number
  auth: string
  isOpen: boolean
}

export interface CaseWifiScanResult {
  networks: CaseWifiScannedNetwork[]
  deferredLowBattery: boolean
  /** Saved AP list returned on the same open UART session when available (avoids extra CP210x reopen). */
  savedNetworks?: CaseWifiSavedNetwork[]
  connectedSsid?: string | null
}

export interface CaseWifiSetResult {
  outcome: 'connected_target' | 'connected_other' | 'deferred_low_battery' | 'saved'
  ssid: string
  connectedSsid: string | null
  message: string
  /** Refreshed on the SAME open UART session right after save to avoid a second macOS CP210x reopen/reset! */
  savedNetworks?: CaseWifiSavedNetwork[] | undefined
}

export interface CaseWifiDeleteResult {
  deleted: boolean
  ssid: string
  savedNetworks: CaseWifiSavedNetwork[]
}

const WIFI_SCAN_LINE_RE = /^  (.+) \(rssi=(-?\d+),\s*([^)]+)\)$/
const WIFI_SCAN_DONE_RE = /^\[wifi\] scan done,\s*(\d+)\s*AP\(s\)/i
const WIFI_LIST_DONE_RE = /^\[wifi\]\s*(\d+)\s*saved AP\(s\)/i

/**
 * Validate Wi-Fi credentials against JW_Station command.c & ESP-IDF STA limits:
 * - Preserves legal trailing spaces in SSID.
 * - Rejects leading spaces/tabs (command.c strips leading whitespace after WIFI_SET).
 * - Rejects comma `,` in SSID (command.c splits on the first comma).
 * - Rejects control chars (\r, \n, \0, etc.) and enforces UTF-8 byte lengths (SSID 1..32, pass 0 or 8..63).
 */
export function validateWifiCredentials(ssid: string, password: string): { ok: true } | { ok: false; message: string } {
  if (ssid.length === 0) {
    return { ok: false, message: '请输入 Wi-Fi 名称（仅支持 2.4GHz 网络）' }
  }
  if (/^[ \t]/.test(ssid)) {
    return { ok: false, message: 'Wi-Fi 名称不能以空格开头' }
  }
  if (ssid.includes(',')) {
    return { ok: false, message: '充电盒当前不支持包含英文逗号（,）的 Wi-Fi 名称' }
  }
  if (/[\x00-\x1f\x7f]/.test(ssid)) {
    return { ok: false, message: 'Wi-Fi 名称包含无效控制字符' }
  }
  const ssidBytes = Buffer.byteLength(ssid, 'utf8')
  if (ssidBytes < 1 || ssidBytes > 32) {
    return { ok: false, message: 'Wi-Fi 名称长度不能超过 32 字节' }
  }
  if (/[\x00-\x1f\x7f]/.test(password)) {
    return { ok: false, message: 'Wi-Fi 密码包含无效控制字符' }
  }
  const passBytes = Buffer.byteLength(password, 'utf8')
  if (passBytes > 0 && (passBytes < 8 || passBytes > 63)) {
    return { ok: false, message: 'Wi-Fi 密码需为 8 至 63 位字符（开放网络请留空）' }
  }
  return { ok: true }
}

/**
 * Parse one raw WIFI_LIST line while preserving exact trailing spaces.
 * Firmware format: `  %.32s%s` where optional suffix is ` (open)`.
 */
export function parseWifiListEntryLine(rawLine: string): CaseWifiSavedNetwork | null {
  if (!rawLine.startsWith('  ')) return null
  const body = rawLine.slice(2)
  if (body.length === 0) return null
  // Ignore ESP_LOG lines or unrelated indented diagnostics
  if (/^[IWE]\s*\(\d+\)/.test(body.trimStart())) return null
  if (body.endsWith(' (open)') && body.length > 7) {
    return {
      ssid: body.slice(0, -7),
      rawName: body,
      isOpen: true,
      openSuffixAmbiguous: true,
    }
  }
  return {
    ssid: body,
    rawName: body,
    isOpen: false,
    openSuffixAmbiguous: false,
  }
}

/** Parse one raw WIFI_SCAN line (`  <ssid> (rssi=<d>, <auth>)`), preserving trailing spaces in SSID. */
export function parseWifiScanEntryLine(rawLine: string): CaseWifiScannedNetwork | null {
  const match = WIFI_SCAN_LINE_RE.exec(rawLine)
  if (!match) return null
  const ssid = match[1]!
  const rssi = Number(match[2])
  const auth = match[3]!.trim()
  if (!ssid || !Number.isFinite(rssi)) return null
  return {
    ssid,
    rssi,
    auth,
    isOpen: /^open$/i.test(auth),
  }
}

export async function wifiListOnUart(
  uart: CaseUartClient,
  timeoutMs = 4_000,
  signal?: AbortSignal,
): Promise<CaseWifiSavedNetwork[]> {
  await uart.drainQueuedLines()
  await uart.writeRaw('WIFI_LIST\r\n')
  const deadline = Date.now() + timeoutMs
  const items: CaseWifiSavedNetwork[] = []
  while (Date.now() < deadline) {
    const remaining = Math.max(100, deadline - Date.now())
    const rawLine = await uart.nextRawLine(remaining, signal)
    const trimmed = rawLine.trim()
    if (WIFI_LIST_DONE_RE.test(trimmed)) {
      return disambiguateSavedWifiList(items)
    }
    if (/^\[wifi\]/i.test(trimmed)) {
      continue
    }
    const parsed = parseWifiListEntryLine(rawLine)
    if (parsed) items.push(parsed)
  }
  throw new Error('读取充电盒已保存 Wi-Fi 列表超时')
}

/**
 * Firmware NVS stores APs keyed by unique SSID (`wifi_sta.c:find_ap_slot_by_ssid`).
 * Therefore, if both `"X"` and `"X (open)"` appear in WIFI_LIST, `"X (open)"` CANNOT be
 * an open network named `"X"` — its real literal SSID is `"X (open)"` (secured).
 */
export function disambiguateSavedWifiList(items: readonly CaseWifiSavedNetwork[]): CaseWifiSavedNetwork[] {
  const exactRawNames = new Set(items.map(item => item.rawName))
  return items.map(item => {
    if (item.openSuffixAmbiguous && exactRawNames.has(item.ssid)) {
      return {
        ssid: item.rawName,
        rawName: item.rawName,
        isOpen: false,
        openSuffixAmbiguous: false,
      }
    }
    return item
  })
}

export async function wifiScanOnUart(
  uart: CaseUartClient,
  timeoutMs = 15_000,
  signal?: AbortSignal,
): Promise<CaseWifiScanResult> {
  await uart.drainQueuedLines()
  await uart.writeRaw('WIFI_SCAN\r\n')
  const deadline = Date.now() + timeoutMs
  const bySsid = new Map<string, CaseWifiScannedNetwork>()
  while (Date.now() < deadline) {
    const remaining = Math.max(200, deadline - Date.now())
    const rawLine = await uart.nextRawLine(remaining, signal)
    const trimmed = rawLine.trim()
    if (/^\[wifi\]\s*scan deferred:\s*low battery/i.test(trimmed)) {
      return { networks: [], deferredLowBattery: true }
    }
    if (/^\[wifi\]\s*scan failed/i.test(trimmed)) {
      throw new Error('充电盒扫描附近 Wi-Fi 失败，请稍后重试')
    }
    if (/^\[wscan\]\s*busy/i.test(trimmed)) {
      throw new Error('充电盒正在扫描 Wi-Fi，请稍后再试')
    }
    if (WIFI_SCAN_DONE_RE.test(trimmed)) {
      const networks = [...bySsid.values()].sort((a, b) => b.rssi - a.rssi || a.ssid.localeCompare(b.ssid))
      return { networks, deferredLowBattery: false }
    }
    const entry = parseWifiScanEntryLine(rawLine)
    if (entry) {
      const prev = bySsid.get(entry.ssid)
      if (!prev || entry.rssi > prev.rssi) {
        bySsid.set(entry.ssid, entry)
      }
    }
  }
  throw new Error('扫描附近 Wi-Fi 超时，请稍后重试')
}

export async function wifiSetOnUart(
  uart: CaseUartClient,
  ssid: string,
  password: string,
  options: {
    commandTimeoutMs?: number | undefined
    verifyIntervalMs?: number | undefined
    maxVerifyPolls?: number | undefined
    statusTimeoutMs?: number | undefined
    signal?: AbortSignal | undefined
  } = {},
): Promise<{ result: CaseWifiSetResult; latestStatus: ParsedCaseStatus | null }> {
  const valid = validateWifiCredentials(ssid, password)
  if (!valid.ok) {
    throw new Error(valid.message)
  }
  const commandTimeoutMs = options.commandTimeoutMs ?? 5_000
  const verifyIntervalMs = options.verifyIntervalMs ?? 1_100
  const maxVerifyPolls = options.maxVerifyPolls ?? 10
  const statusTimeoutMs = options.statusTimeoutMs ?? 2_500

  await uart.drainQueuedLines()
  // Never log raw WIFI_SET line or password anywhere!
  await uart.writeRaw(`WIFI_SET ${ssid},${password}\r\n`)

  const deadline = Date.now() + commandTimeoutMs
  let savedReply: 'reconnecting' | 'deferred' | null = null
  while (Date.now() < deadline) {
    const remaining = Math.max(100, deadline - Date.now())
    const rawLine = await uart.nextRawLine(remaining, options.signal)
    const trimmed = rawLine.trim()
    if (/^\[wifi\]\s*credentials saved\b.*deferred\s*\(low battery\)/i.test(trimmed)) {
      savedReply = 'deferred'
      break
    }
    if (/^\[wifi\]\s*credentials saved\b/i.test(trimmed)) {
      savedReply = 'reconnecting'
      break
    }
    if (/^\[wifi\]\s*save failed\b.*invalid ssid/i.test(trimmed)) {
      throw new Error('Wi-Fi 名称或密码格式不符合设备要求（仅支持 2.4GHz 网络）')
    }
    if (/^\[wifi\]\s*save failed\b/i.test(trimmed)) {
      throw new Error('保存 Wi-Fi 失败，请检查已保存网络列表后重试')
    }
    if (/^usage:\s*WIFI_SET/i.test(trimmed)) {
      throw new Error('Wi-Fi 名称或密码格式无效')
    }
  }
  if (!savedReply) {
    throw new Error('等待充电盒保存 Wi-Fi 响应超时')
  }

  if (savedReply === 'deferred') {
    const latestStatus = await uart.queryStatus(statusTimeoutMs, options.signal).catch(() => null)
    return {
      result: {
        outcome: 'deferred_low_battery',
        ssid,
        connectedSsid: latestStatus?.wifiConnected ? latestStatus.wifiSsid : null,
        message: 'Wi-Fi 已保存；充电盒当前电量较低，接通电源后将自动连接。',
      },
      latestStatus,
    }
  }

  // Confirm target connection with 2 consecutive checks >=1s apart to avoid stale transient link reports.
  let targetMatches = 0
  let latestStatus: ParsedCaseStatus | null = null
  for (let i = 0; i < maxVerifyPolls; i++) {
    options.signal?.throwIfAborted()
    await delay(verifyIntervalMs, undefined, { signal: options.signal })
    const status = await uart.queryStatus(statusTimeoutMs, options.signal).catch(() => null)
    if (!status) continue
    latestStatus = status
    if (status.wifiConnected === true && status.wifiSsid === ssid) {
      targetMatches += 1
      if (targetMatches >= 2) {
        return {
          result: {
            outcome: 'connected_target',
            ssid,
            connectedSsid: ssid,
            message: `已连接至 Wi-Fi「${ssid}」。`,
          },
          latestStatus,
        }
      }
    } else {
      targetMatches = 0
    }
  }

  if (latestStatus?.wifiConnected === true && latestStatus.wifiSsid && latestStatus.wifiSsid !== ssid) {
    return {
      result: {
        outcome: 'connected_other',
        ssid,
        connectedSsid: latestStatus.wifiSsid,
        message: `Wi-Fi「${ssid}」已保存，但充电盒当前仍连接在「${latestStatus.wifiSsid}」，请确认密码与 2.4GHz 信号后重试。`,
      },
      latestStatus,
    }
  }

  return {
    result: {
      outcome: 'saved',
      ssid,
      connectedSsid: latestStatus?.wifiConnected ? latestStatus.wifiSsid : null,
      message: `Wi-Fi「${ssid}」已保存，充电盒正在尝试连接（请确认网络为 2.4GHz 且密码正确）。`,
    },
    latestStatus,
  }
}

async function sendWifiDeleteOnce(
  uart: CaseUartClient,
  targetName: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  await uart.drainQueuedLines()
  await uart.writeRaw(`WIFI_DEL ${targetName}\r\n`)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const remaining = Math.max(100, deadline - Date.now())
    const rawLine = await uart.nextRawLine(remaining, signal)
    const trimmed = rawLine.trim()
    if (/^\[wifi\]\s*deleted\b/i.test(trimmed)) return true
    if (/^\[wifi\]\s*delete failed\b/i.test(trimmed)) {
      throw new Error('删除已保存 Wi-Fi 失败，请稍后重试')
    }
    if (/^usage:\s*WIFI_DEL/i.test(trimmed)) {
      throw new Error('待删除的 Wi-Fi 名称无效')
    }
  }
  throw new Error('等待充电盒删除 Wi-Fi 响应超时')
}

/**
 * Delete one saved AP with pre-delete target resolution and safe disambiguation for
 * SSIDs ending in " (open)". Never guess-deletes a colliding secured AP whose name equals
 * the stripped prefix; verifies that the exact target row disappeared in post-delete WIFI_LIST.
 */
export async function wifiDeleteOnUart(
  uart: CaseUartClient,
  ssid: string,
  options: {
    rawName?: string | undefined
    timeoutMs?: number | undefined
    signal?: AbortSignal | undefined
  } = {},
): Promise<CaseWifiDeleteResult> {
  if (!ssid || /[\x00-\x1f\x7f]/.test(ssid)) {
    throw new Error('待删除的 Wi-Fi 名称无效')
  }
  const timeoutMs = options.timeoutMs ?? 4_000
  const before = await wifiListOnUart(uart, timeoutMs, options.signal)
  const requestedRawName = options.rawName
  const target = requestedRawName
    ? before.find(item => item.rawName === requestedRawName)
    : before.find(item => item.rawName === ssid || item.ssid === ssid)

  if (!target) {
    return {
      deleted: false,
      ssid,
      savedNetworks: before,
    }
  }

  const targetRawName = target.rawName
  const beforeMatchingCount = before.filter(item => item.rawName === targetRawName).length
  if (beforeMatchingCount > 1) {
    // Open network "X" and secured literal "X (open)" emit indistinguishable WIFI_LIST lines:
    // refuse to guess-delete so we NEVER wipe both networks in one click.
    throw new Error('充电盒同时保存了同名开放网络与包含“(open)”后缀的网络，为防止误删请在即我手机 App 中删除该网络')
  }

  // Check whether deleting stripped prefix would collide with a separate saved AP in `before`.
  const prefixCollides =
    target.rawName.endsWith(' (open)') &&
    before.some(item => item !== target && item.rawName === target.rawName.slice(0, -7))

  if (!target.openSuffixAmbiguous || prefixCollides) {
    // Unambiguous literal SSID (either no " (open)" suffix, or colliding prefix proves literal "X (open)").
    await sendWifiDeleteOnce(uart, targetRawName, timeoutMs, options.signal)
    const after = await wifiListOnUart(uart, timeoutMs, options.signal)
    const afterCount = after.filter(item => item.rawName === targetRawName).length
    return {
      deleted: afterCount < beforeMatchingCount,
      ssid: target.ssid,
      savedNetworks: after,
    }
  }

  // No colliding prefix & unique rawName row: try open-network SSID first; ONLY if rawName count did NOT drop, try literal rawName.
  await sendWifiDeleteOnce(uart, target.ssid, timeoutMs, options.signal)
  let after = await wifiListOnUart(uart, timeoutMs, options.signal)
  let afterCount = after.filter(item => item.rawName === targetRawName).length
  if (afterCount >= beforeMatchingCount && targetRawName !== target.ssid) {
    await sendWifiDeleteOnce(uart, targetRawName, timeoutMs, options.signal)
    after = await wifiListOnUart(uart, timeoutMs, options.signal)
    afterCount = after.filter(item => item.rawName === targetRawName).length
  }

  return {
    deleted: afterCount < beforeMatchingCount,
    ssid: target.ssid,
    savedNetworks: after,
  }
}
