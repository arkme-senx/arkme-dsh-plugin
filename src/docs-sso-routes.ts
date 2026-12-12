// PARITY_SPEC: docs/feature-parity/web-docs-and-sheets-suite.md
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ArkmeService } from './arkme-service.js'
import { ArkmePluginError } from './services/service-error.js'

function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderSsoErrorHtml(message: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><title>即我文档免密登录</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;color:#0f172a;">
  <div style="max-width:420px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:24px;text-align:center;box-shadow:0 4px 16px rgba(15,23,42,.06);">
    <h1 style="margin:0 0 8px;font-size:16px;">无法完成桌面端免密跳转</h1>
    <p style="margin:0;font-size:13px;color:#475569;line-height:1.6;">${escapeHtml(message)}</p>
  </div>
</body>
</html>`
}

export interface DocsSsoRouteOptions {
  expectedPort: number
  allowNonLoopback?: boolean
}

export function createArkmeDocsSsoCompleteHandler(
  service: ArkmeService,
  options: DocsSsoRouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
      res.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' }).end('Method Not Allowed')
      return
    }
    if (options.allowNonLoopback || !isLoopbackAddress(req.socket.remoteAddress)) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(renderSsoErrorHtml('仅限本机桌面端发起即我文档免密登录握手'))
      return
    }
    const host = (req.headers.host ?? '').trim().toLowerCase()
    const allowedHosts = new Set([
      `127.0.0.1:${String(options.expectedPort)}`,
      `localhost:${String(options.expectedPort)}`,
    ])
    if (!allowedHosts.has(host)) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(renderSsoErrorHtml('本地回调 Host 校验失败'))
      return
    }

    const controller = new AbortController()
    const onClose = () => {
      if (!res.writableEnded) controller.abort()
    }
    res.on('close', onClose)
    try {
      const parsed = new URL(req.url ?? '/', `http://${host}`)
      const nonce = parsed.searchParams.get('nonce') ?? ''
      const state = parsed.searchParams.get('state') ?? ''
      const returnTo = parsed.searchParams.get('return_to') ?? undefined
      const { redirectUrl } = await service.completeDocsSsoHandoff({
        nonce,
        state,
        ...(returnTo ? { returnTo } : {}),
        signal: controller.signal,
      })
      res.writeHead(302, {
        Location: redirectUrl,
        'Cache-Control': 'no-store',
      }).end()
    } catch (error) {
      const status = error instanceof ArkmePluginError ? error.httpStatus : 403
      const msg = error instanceof Error ? error.message : '免密登录握手失败，请返回桌面端重试'
      if (!res.headersSent && !res.writableEnded) {
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
          .end(renderSsoErrorHtml(msg))
      }
    } finally {
      res.off('close', onClose)
    }
  }
}
