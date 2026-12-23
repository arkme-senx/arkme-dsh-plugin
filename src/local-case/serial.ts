import { execFile } from 'node:child_process'
import { basename } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface CaseSerialPortInfo {
  path: string
  serialNumber?: string | undefined
  manufacturer?: string | undefined
  vendorId?: string | undefined
  productId?: string | undefined
}

export interface CaseSerialTransport {
  write(data: Buffer | string): Promise<void>
  readChunk(timeoutMs: number, signal?: AbortSignal): Promise<Buffer>
  setControlLines(options: { dtr?: boolean; rts?: boolean }): Promise<void>
  updateBaudRate(baudRate: number): Promise<void>
  flush(): Promise<void>
  close(): Promise<void>
}

export interface CaseSerialProvider {
  list(): Promise<CaseSerialPortInfo[]>
  open(port: CaseSerialPortInfo, baudRate?: number): Promise<CaseSerialTransport>
  assertAvailable?(ports: readonly CaseSerialPortInfo[]): Promise<void>
}

export class CasePortUnavailableError extends Error {}

const CP210X_VENDOR_ID = '10c4'
const CP210X_PRODUCT_IDS = new Set(['ea60', 'ea70', 'ea71'])

export function isChargingCasePort(port: CaseSerialPortInfo): boolean {
  const vid = port.vendorId?.toLowerCase().replace(/^0x/, '') ?? ''
  const pid = port.productId?.toLowerCase().replace(/^0x/, '') ?? ''
  // Never probe standalone V2 USB recorders (2FE3:0002).
  if (vid === '2fe3' && pid === '0002') return false
  if (vid === CP210X_VENDOR_ID && CP210X_PRODUCT_IDS.has(pid)) return true
  if (/silicon\s*labs/i.test(port.manufacturer ?? '') && /cp210/i.test(`${port.manufacturer ?? ''} ${port.path}`)) {
    return true
  }
  return false
}

export function normalizeCasePort(port: CaseSerialPortInfo, platform: string = process.platform): CaseSerialPortInfo {
  if (platform === 'darwin' && /^\/dev\/tty\.(?:usbserial|SLAB_USBtoUART)/i.test(port.path)) {
    return { ...port, path: port.path.replace('/dev/tty.', '/dev/cu.') }
  }
  return port
}

export function redactCasePortLabel(portPath: string): string {
  // Never expose full host paths; show only concise port basename (e.g. cu.usbserial-1110 or COM3).
  return basename(portPath)
}

export function caseCandidatePorts(ports: readonly CaseSerialPortInfo[], platform: string = process.platform): CaseSerialPortInfo[] {
  const seen = new Set<string>()
  const out: CaseSerialPortInfo[] = []
  for (const raw of ports) {
    if (!isChargingCasePort(raw)) continue
    const normalized = normalizeCasePort(raw, platform)
    if (seen.has(normalized.path)) continue
    seen.add(normalized.path)
    out.push(normalized)
  }
  return out.sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }))
}

export function caseOpenFailure(error: unknown): Error {
  const failure = error instanceof Error ? error : new Error('无法打开充电盒串口')
  if (
    ['EBUSY', 'EACCES', 'EPERM'].includes((failure as NodeJS.ErrnoException).code ?? '') ||
    /access denied|permission denied|resource busy|cannot lock/i.test(failure.message)
  ) {
    return new CasePortUnavailableError('充电盒串口正在被其他程序占用或缺少访问权限，请关闭其他串口工具后重试')
  }
  return failure
}

export async function assertCasePortsAvailable(ports: readonly CaseSerialPortInfo[], platform: string = process.platform): Promise<void> {
  if (platform !== 'darwin' || !ports.length) return
  const paths = [
    ...new Set(
      ports.flatMap(port => {
        const normalized = normalizeCasePort(port, platform).path
        return normalized.startsWith('/dev/cu.')
          ? [normalized, normalized.replace('/dev/cu.', '/dev/tty.')]
          : [normalized]
      }),
    ),
  ]
  let stdout = ''
  try {
    stdout = (
      await execFileAsync('/usr/sbin/lsof', ['-w', '-nP', '-Fpcn', '--', ...paths], {
        encoding: 'utf8',
        timeout: 8000,
        maxBuffer: 262144,
      })
    ).stdout
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string }
    if (failure.code === 1 && !failure.stdout && !failure.stderr?.trim()) return
    if (failure.stdout) stdout = failure.stdout
    else throw new CasePortUnavailableError('暂时无法确认充电盒串口占用状态，请检查 USB 连接后重试')
  }
  const owners = [...stdout.matchAll(/^p(\d+)$/gm)].map(match => Number(match[1]))
  if (owners.some(pid => pid !== process.pid)) {
    throw new CasePortUnavailableError('充电盒串口正被其他程序占用，请先关闭串口终端或其他客户端后重试')
  }
}

/** Never opens any serial hardware during passive snapshot; only opened on explicit user click. */
export const caseSerialProvider: CaseSerialProvider = {
  async list() {
    return await (await import('serialport')).SerialPort.list()
  },
  assertAvailable: assertCasePortsAvailable,
  async open(candidate, baudRate = 115200) {
    await assertCasePortsAvailable([candidate])
    const { SerialPort } = await import('serialport')
    const port = new SerialPort({
      path: candidate.path,
      baudRate,
      autoOpen: false,
      lock: true,
      rtscts: false,
      hupcl: false,
    })
    let buffers: Buffer[] = []
    let buffered = 0
    let failure: Error | undefined
    let isClosed = false
    let wake: (() => void) | undefined
    const notify = () => {
      const cb = wake
      wake = undefined
      cb?.()
    }
    const assertOpen = () => {
      if (isClosed || !port.isOpen) {
        throw new Error('充电盒串口已关闭')
      }
      if (failure) throw failure
    }
    const withPortTimeout = async (timeoutMs: number, label: string, run: (done: (err?: Error | null) => void) => void): Promise<void> => {
      assertOpen()
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const finish = (err?: Error | null) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (err) reject(err)
          else resolve()
        }
        const timer = setTimeout(() => {
          finish(new Error(`${label}超时`))
        }, timeoutMs)
        try {
          run(finish)
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)))
        }
      })
    }
    const close = async () => {
      if (isClosed) return
      isClosed = true
      if (port.isOpen) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 2000)
          port.close(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      notify()
    }
    port.on('data', (chunk: Buffer) => {
      buffered += chunk.length
      if (buffered > 4 * 262144) {
        failure = new Error('充电盒串口接收缓冲区超限')
        void close()
      } else {
        buffers.push(chunk)
      }
      notify()
    })
    port.on('error', (error: Error) => {
      failure = error
      notify()
    })
    port.on('close', () => {
      isClosed = true
      failure ??= new Error('充电盒 USB 连接已断开')
      notify()
    })
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false
        let timedOut = false
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          timedOut = true
          reject(new Error('打开充电盒串口超时'))
        }, 5_000)
        port.open(error => {
          clearTimeout(timer)
          if (timedOut) {
            if (!error && port.isOpen) {
              port.close(() => undefined)
            }
            return
          }
          if (settled) return
          settled = true
          if (error) reject(error)
          else resolve()
        })
      })
      // Keep DTR/RTS deasserted right after open to avoid holding EN/GPIO0 low.
      await withPortTimeout(3_000, '串口初始化控制线', done => port.set({ dtr: false, rts: false }, done))
      await withPortTimeout(3_000, '清空串口缓冲区', done => port.flush(done))
      buffers = []
      buffered = 0
    } catch (error) {
      await close()
      throw caseOpenFailure(error)
    }

    return {
      async write(data) {
        const raw = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
        await withPortTimeout(10_000, '串口写入', done => {
          port.write(raw, error => {
            if (error) {
              done(error)
              return
            }
            if (isClosed || !port.isOpen) {
              done(new Error('充电盒串口已关闭'))
              return
            }
            port.drain(drainErr => done(drainErr))
          })
        })
      },
      async readChunk(timeoutMs, signal) {
        signal?.throwIfAborted()
        if (buffers.length > 0) {
          const merged = buffers.length === 1 ? buffers[0]! : Buffer.concat(buffers, buffered)
          buffers = []
          buffered = 0
          return merged
        }
        assertOpen()
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            cleanup()
            reject(new Error('串口读取超时'))
          }, Math.max(1, timeoutMs))
          const onAbort = () => {
            cleanup()
            reject(signal?.reason ?? new Error('串口操作已取消'))
          }
          const cleanup = () => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
            if (wake === onWake) wake = undefined
          }
          const onWake = () => {
            cleanup()
            resolve()
          }
          wake = onWake
          signal?.addEventListener('abort', onAbort, { once: true })
          if (signal?.aborted) onAbort()
        })
        if (buffers.length > 0) {
          const merged = buffers.length === 1 ? buffers[0]! : Buffer.concat(buffers, buffered)
          buffers = []
          buffered = 0
          return merged
        }
        if (failure) throw failure
        return Buffer.alloc(0)
      },
      async setControlLines(options) {
        await withPortTimeout(3_000, '串口控制线设置', done => port.set(options, done))
      },
      async updateBaudRate(nextBaud) {
        await withPortTimeout(3_000, '串口波特率切换', done => port.update({ baudRate: nextBaud }, done))
      },
      async flush() {
        buffers = []
        buffered = 0
        await withPortTimeout(3_000, '串口缓存清理', done => port.flush(done))
      },
      close,
    }
  },
}
