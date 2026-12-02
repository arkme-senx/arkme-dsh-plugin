// PARITY_SPEC: docs/feature-parity/miniapp-auto-audit.md (跨端对齐必读：CLI 零外部依赖无头浏览器自动探测与 CDP 协议驱动)
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

export interface DiscoveredBrowserBinary {
  path: string
  kind: 'chrome' | 'chromium_headless_shell'
}

function findPlaywrightCachedBinaries(): DiscoveredBrowserBinary[] {
  const candidates: DiscoveredBrowserBinary[] = []
  const cacheRoots = [
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    process.env.PLAYWRIGHT_BROWSERS_PATH || '',
  ].filter(Boolean)

  for (const root of cacheRoots) {
    if (!existsSync(root)) continue
    let dirs: string[]
    try {
      dirs = readdirSync(root).sort().reverse()
    } catch {
      continue
    }
    for (const dir of dirs) {
      if (dir.startsWith('chromium_headless_shell-')) {
        const subDir = path.join(root, dir)
        const possible = [
          path.join(subDir, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
          path.join(subDir, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
          path.join(subDir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
          path.join(subDir, 'chrome-mac', 'headless_shell'),
          path.join(subDir, 'chrome-linux', 'headless_shell'),
        ]
        for (const p of possible) {
          if (existsSync(p)) candidates.push({ path: p, kind: 'chromium_headless_shell' })
        }
      } else if (dir.startsWith('chromium-')) {
        const subDir = path.join(root, dir)
        const possible = [
          path.join(subDir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
          path.join(subDir, 'chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
          path.join(subDir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
          path.join(subDir, 'chrome-linux', 'chrome'),
        ]
        for (const p of possible) {
          if (existsSync(p)) candidates.push({ path: p, kind: 'chrome' })
        }
      }
    }
  }
  return candidates
}

export function discoverHeadlessBrowserBinary(explicitPath?: string): DiscoveredBrowserBinary | null {
  const direct = explicitPath?.trim() || process.env.JOTMO_AUDIT_CHROME_PATH?.trim() || process.env.GAME_CHROME_PATH?.trim()
  if (direct && existsSync(direct)) {
    const isShell = path.basename(direct).includes('headless')
    return { path: direct, kind: isShell ? 'chromium_headless_shell' : 'chrome' }
  }

  // Prefer cached Playwright headless shell first (fastest cold start, never collides with user Chrome UI)
  const cached = findPlaywrightCachedBinaries()
  if (cached.length > 0) return cached[0]!

  const systemCandidates: string[] = process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      ]
    : process.platform === 'win32'
      ? [
          path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/microsoft-edge',
        ]

  for (const p of systemCandidates) {
    if (existsSync(p)) return { path: p, kind: 'chrome' }
  }
  return null
}

interface MinimalWsTransport {
  send: (text: string) => void
  close: () => void
  onMessage: (cb: (text: string) => void) => void
  onClose: (cb: () => void) => void
}

/**
 * Pure zero-dependency RFC 6455 text WebSocket client for loopback CDP endpoints.
 * Uses native `globalThis.WebSocket` in pure Node 22+ runtimes (avoiding jsdom shims)
 * and falls back cleanly to `node:http` Upgrade on Node 20 or jsdom environments.
 */
function connectLoopbackWebSocket(wsUrl: string, timeoutMs = 8_000): Promise<MinimalWsTransport> {
  const isDomShim = typeof (globalThis as { window?: unknown }).window !== 'undefined'
  const NativeWS = !isDomShim
    ? (globalThis as unknown as { WebSocket?: new (url: string) => unknown }).WebSocket
    : undefined
  if (typeof NativeWS === 'function') {
    return new Promise((resolve, reject) => {
      const ws = new NativeWS(wsUrl) as {
        readyState: number
        send: (data: string) => void
        close: () => void
        addEventListener: (ev: string, fn: (e: unknown) => void) => void
      }
      const messageListeners: Array<(text: string) => void> = []
      const closeListeners: Array<() => void> = []
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          try { ws.close() } catch { /* ignore */ }
          reject(new Error(`CDP WebSocket connect timeout (${timeoutMs}ms)`))
        }
      }, timeoutMs)

      ws.addEventListener('open', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({
          send: (text) => ws.send(text),
          close: () => { try { ws.close() } catch { /* ignore */ } },
          onMessage: (cb) => messageListeners.push(cb),
          onClose: (cb) => closeListeners.push(cb),
        })
      })
      ws.addEventListener('error', (err) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(new Error(`CDP WebSocket error: ${String(err)}`))
        }
      })
      ws.addEventListener('message', (ev) => {
        const data = (ev as { data?: unknown })?.data
        const text = typeof data === 'string' ? data : String(data ?? '')
        for (const cb of messageListeners) cb(text)
      })
      ws.addEventListener('close', () => {
        for (const cb of closeListeners) cb()
      })
    })
  }

  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl)
    const key = randomBytes(16).toString('base64')
    const expectedAccept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    const req = http.request({
      host: parsed.hostname,
      port: Number(parsed.port || 80),
      path: `${parsed.pathname}${parsed.search}`,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    })
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        req.destroy()
        reject(new Error(`CDP WebSocket upgrade timeout (${timeoutMs}ms)`))
      }
    }, timeoutMs)

    req.on('error', (err) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    })

    req.on('upgrade', (res, socket: net.Socket, head: Buffer) => {
      if (settled) {
        socket.destroy()
        return
      }
      if (res.headers['sec-websocket-accept'] !== expectedAccept) {
        settled = true
        clearTimeout(timer)
        socket.destroy()
        reject(new Error('Invalid Sec-WebSocket-Accept from CDP endpoint'))
        return
      }
      settled = true
      clearTimeout(timer)

      const messageListeners: Array<(text: string) => void> = []
      const closeListeners: Array<() => void> = []
      let buf = Buffer.alloc(0)
      let fragmentedText = ''

      const emitFrame = (opcode: number, payload: Buffer): void => {
        if (opcode === 0x8) {
          socket.end()
          return
        }
        if (opcode === 0x9) {
          // Pong
          const mask = randomBytes(4)
          const masked = Buffer.alloc(payload.length)
          for (let i = 0; i < payload.length; i++) masked[i] = payload[i]! ^ mask[i % 4]!
          const hdr = Buffer.from([0x8a, 0x80 | payload.length])
          socket.write(Buffer.concat([hdr, mask, masked]))
          return
        }
        if (opcode === 0x1 || opcode === 0x0) {
          fragmentedText += payload.toString('utf8')
        }
      }

      const consumeBuffer = (): void => {
        while (buf.length >= 2) {
          const b0 = buf[0]!
          const b1 = buf[1]!
          const fin = (b0 & 0x80) !== 0
          const opcode = b0 & 0x0f
          const masked = (b1 & 0x80) !== 0
          let len = b1 & 0x7f
          let offset = 2
          if (len === 126) {
            if (buf.length < 4) return
            len = buf.readUInt16BE(2)
            offset = 4
          } else if (len === 127) {
            if (buf.length < 10) return
            len = Number(buf.readBigUInt64BE(2))
            offset = 10
          }
          const maskLen = masked ? 4 : 0
          if (buf.length < offset + maskLen + len) return
          const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len))
          if (masked) {
            const maskKey = buf.subarray(offset, offset + 4)
            for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ maskKey[i % 4]!
          }
          buf = buf.subarray(offset + maskLen + len)
          emitFrame(opcode, payload)
          if (fin && (opcode === 0x1 || opcode === 0x0)) {
            const text = fragmentedText
            fragmentedText = ''
            for (const cb of messageListeners) cb(text)
          }
        }
      }

      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk])
        consumeBuffer()
      })
      socket.on('close', () => {
        for (const cb of closeListeners) cb()
      })
      if (head.length > 0) {
        buf = Buffer.concat([buf, head])
        consumeBuffer()
      }

      const sendText = (text: string): void => {
        const data = Buffer.from(text, 'utf8')
        const mask = randomBytes(4)
        const masked = Buffer.alloc(data.length)
        for (let i = 0; i < data.length; i++) masked[i] = data[i]! ^ mask[i % 4]!
        let header: Buffer
        if (data.length < 126) {
          header = Buffer.from([0x81, 0x80 | data.length])
        } else if (data.length < 65536) {
          header = Buffer.alloc(4)
          header[0] = 0x81
          header[1] = 0x80 | 126
          header.writeUInt16BE(data.length, 2)
        } else {
          header = Buffer.alloc(10)
          header[0] = 0x81
          header[1] = 0x80 | 127
          header.writeBigUInt64BE(BigInt(data.length), 2)
        }
        socket.write(Buffer.concat([header, mask, masked]))
      }

      resolve({
        send: sendText,
        close: () => { try { socket.destroy() } catch { /* ignore */ } },
        onMessage: (cb) => messageListeners.push(cb),
        onClose: (cb) => closeListeners.push(cb),
      })
    })

    req.end()
  })
}

export interface CdpClient {
  send: <T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>
  on: (event: string, listener: (params: Record<string, unknown>) => void) => () => void
  close: () => void
}

export interface LaunchedHeadlessBrowser {
  binaryPath: string
  browserWsUrl: string
  newPage: () => Promise<{ cdp: CdpClient; targetId: string; close: () => Promise<void> }>
  close: () => Promise<void>
}

async function createCdpClient(wsUrl: string): Promise<CdpClient> {
  const ws = await connectLoopbackWebSocket(wsUrl)
  let nextId = 1
  const pending = new Map<number, {
    resolve: (value: Record<string, unknown>) => void
    reject: (err: Error) => void
    timer: ReturnType<typeof setTimeout>
  }>()
  const listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>()

  ws.onMessage((text) => {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(text) as Record<string, unknown>
    } catch {
      return
    }
    if (typeof msg.id === 'number') {
      const entry = pending.get(msg.id)
      if (!entry) return
      pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: string; code?: number }
        entry.reject(new Error(`CDP error (${errObj.code ?? 'unknown'}): ${errObj.message ?? 'failed'}`))
      } else {
        entry.resolve((msg.result && typeof msg.result === 'object' ? msg.result : {}) as Record<string, unknown>)
      }
    } else if (typeof msg.method === 'string') {
      const set = listeners.get(msg.method)
      if (!set) return
      const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>
      for (const fn of set) {
        try { fn(params) } catch { /* ignore */ }
      }
    }
  })

  ws.onClose(() => {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error('CDP connection closed'))
    }
    pending.clear()
  })

  return {
    send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, timeoutMs = 10_000): Promise<T> {
      const id = nextId++
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`CDP call timed out (${timeoutMs}ms): ${method}`))
        }, timeoutMs)
        pending.set(id, {
          resolve: (val) => resolve(val as T),
          reject,
          timer,
        })
        try {
          ws.send(JSON.stringify({ id, method, params: params ?? {} }))
        } catch (err) {
          pending.delete(id)
          clearTimeout(timer)
          reject(err instanceof Error ? err : new Error(String(err)))
        }
      })
    },
    on(event, listener) {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(listener)
      return () => { set?.delete(listener) }
    },
    close() {
      ws.close()
    },
  }
}

export async function launchHeadlessBrowser(options?: {
  chromePath?: string
  launchTimeoutMs?: number
}): Promise<LaunchedHeadlessBrowser> {
  const discovered = discoverHeadlessBrowserBinary(options?.chromePath)
  if (!discovered) {
    throw new Error('NO_HEADLESS_BROWSER')
  }
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-miniapp-audit-chrome-'))
  const args = [
    discovered.kind === 'chromium_headless_shell' ? '--headless' : '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-dev-shm-usage',
    '--mute-audio',
    'about:blank',
  ]
  if (process.platform === 'linux') {
    args.unshift('--no-sandbox')
  }

  let child: ChildProcess | undefined
  let browserCdp: CdpClient | undefined
  let closed = false

  const cleanup = async (): Promise<void> => {
    if (closed) return
    closed = true
    try { browserCdp?.close() } catch { /* ignore */ }
    if (child && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const proc = child!
        const killTimer = setTimeout(() => {
          try { proc.kill('SIGKILL') } catch { /* ignore */ }
          resolve()
        }, 1_500)
        proc.once('exit', () => {
          clearTimeout(killTimer)
          resolve()
        })
        try { proc.kill('SIGTERM') } catch {
          clearTimeout(killTimer)
          resolve()
        }
      })
    }
    try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  try {
    child = spawn(discovered.path, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
    })

    const launchTimeoutMs = options?.launchTimeoutMs ?? 12_000
    const browserWsUrl = await new Promise<string>((resolve, reject) => {
      let stderrBuf = ''
      const timer = setTimeout(() => {
        reject(new Error(`Headless browser launch timed out after ${launchTimeoutMs}ms: ${stderrBuf.slice(-300)}`))
      }, launchTimeoutMs)

      child!.stderr?.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8')
        const m = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/.exec(stderrBuf)
        if (m?.[1]) {
          clearTimeout(timer)
          resolve(m[1])
        }
      })
      child!.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      child!.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`Headless browser exited prematurely (code=${String(code)}): ${stderrBuf.slice(-300)}`))
      })
    })

    browserCdp = await createCdpClient(browserWsUrl)
    const wsPort = new URL(browserWsUrl).port

    return {
      binaryPath: discovered.path,
      browserWsUrl,
      async newPage() {
        const created = await browserCdp!.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' })
        const targetId = created.targetId
        const pageWsUrl = `ws://127.0.0.1:${wsPort}/devtools/page/${targetId}`
        const cdp = await createCdpClient(pageWsUrl)
        return {
          cdp,
          targetId,
          async close() {
            try { cdp.close() } catch { /* ignore */ }
            try { await browserCdp!.send('Target.closeTarget', { targetId }, 3_000) } catch { /* ignore */ }
          },
        }
      },
      close: cleanup,
    }
  } catch (err) {
    await cleanup()
    throw err
  }
}
