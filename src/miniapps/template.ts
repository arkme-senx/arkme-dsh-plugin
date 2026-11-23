export interface MiniAppTemplateOptions {
  name: string
  description: string
  version?: string
}

export const ARKME_MINIAPP_SKILL_MD = `---
name: arkme-miniapp-developer
description: 在 DSH 中为用户开发符合即我（Arkme）零外网安全规范与 iOS 15.5+ WebKit 运行标准的移动端小程序。
---

# 即我小程序开发硬约束

你正在为即我（Arkme）移动端开发一个离线 H5 小程序。运行期完全禁网，你的代码必须 100% 遵守以下硬约束：

1. **禁止自填权威 ID**：\`manifest.json\` 严禁写 \`id\` 或 \`extension_id\`（由发布服务分配小写字母/数字/连字符 ID）。
2. **零外网与严格 CSP**：
   - 严禁调用 \`XMLHttpRequest\`、\`WebSocket\`、\`sendBeacon\` 或 \`fetch('https://...')\`；仅允许 \`fetch('./assets/...')\` 读取本包内静态 JSON。
   - 严禁引用任何外部 CDN、外链图片或外部字体，严禁打包中文字体文件，统一使用系统字体，单包 zip ≤ **2 MB**。
   - 严禁 \`eval\`、\`new Function\`、HTML 内联 \`<script>\` 与 \`on*=\` 事件属性。
   - SVG 图标禁止含 \`<script>\`、\`<foreignObject>\`、\`on*=\` 或外部 \`href\`。
3. **数据与存储规范**：
   - iOS 容器使用 \`nonPersistent\`，严禁依赖 \`localStorage\` / \`cookie\` 持久化；必须使用 \`mp.storage.*\`（单值 ≤ 64 KB，单次批量 ≤ 20 keys 且 ≤ 192 KiB，总配额 1 MB / 500 keys）。
   - 安排数据使用语义主键 \`arrangement_uid\`，支持 6 个操作（\`query\` / \`batchGet\` / \`create\` / \`update\` / \`transition\` / \`delete\`）。
   - 更新必须带观察到的 \`version\` 处理 \`version_conflict\`；删除与 >5 条批量修改会触发原生确认，必须优雅处理 \`confirmation_rejected\`。
   - 订阅 \`data.changed\` 事件，切回前台或主 App 变更时静默重查；遇到 \`rate_limited\` 按 \`meta.retry_after_ms\` 退避。
4. **原生视觉与安全区**：使用 \`--arkme-*\` 主题变量（对齐 \`arkme.theme.v1\`），顶部标题交给原生壳（\`mp.ui.setTitle\`），底部操作栏适配 \`env(safe-area-inset-bottom)\`。
5. **自愈交付**：每次改动后依次执行 \`tsc --noEmit\` → \`vite build\` → \`verify-bundle\`，0 报错通过后再进入 WebKit 预览。
`

export function generateMiniAppTemplateFiles(options: MiniAppTemplateOptions): Record<string, string> {
  const version = options.version ?? '0.1.0'

  const manifest = {
    format: 'arkme-miniapp',
    format_version: 1,
    name: options.name,
    version,
    min_bridge_version: '1.0.0',
    description: options.description,
    entry: 'index.html',
    icon: 'icon.png',
    display: {
      theme: 'auto',
      navigation_title: options.name,
    },
    storage: {
      schema_version: 1,
    },
    permissions: [
      {
        scope: 'arrangement:read',
        required: true,
        default_range: 'all',
        reason: '读取你的安排列表以自定义视图呈现',
      },
      {
        scope: 'storage:private',
        required: true,
        reason: '保存你的视图分组与排序偏好',
      },
    ],
    allowed_external_urls: [],
  }

  return {
    'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'package.json': `${JSON.stringify(
      {
        name: 'arkme-miniapp-workspace',
        private: true,
        version,
        type: 'module',
        scripts: {
          typecheck: 'tsc --noEmit',
          build: 'vite build',
          verify: 'node scripts/verify-bundle.mjs',
          'preview:webkit': 'node scripts/preview-webkit.mjs',
        },
        dependencies: {
          preact: '^10.25.4',
        },
        devDependencies: {
          '@preact/preset-vite': '^2.9.3',
          typescript: '^5.8.2',
          vite: '^6.2.0',
        },
      },
      null,
      2,
    )}\n`,
    'tsconfig.json': `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2020',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          jsx: 'react-jsx',
          jsxImportSource: 'preact',
          noEmit: true,
        },
        include: ['src'],
      },
      null,
      2,
    )}\n`,
    'vite.config.ts': `import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'

export default defineConfig({
  base: './',
  plugins: [preact()],
  build: {
    target: 'safari15',
    assetsDir: 'assets',
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    modulePreload: false,
    sourcemap: false,
    rollupOptions: {
      output: {
        // 如需规避自定义 scheme 下 ES Module CORS，可直接切为 format: 'iife'
        format: 'es',
        entryFileNames: 'assets/index.js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
})
`,
    'index.html': `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>${options.name}</title>
  <link rel="stylesheet" href="./assets/style.css" />
</head>
<body>
  <div id="app"></div>
  <script type="module" src="./assets/index.js"></script>
</body>
</html>
`,
    'src/styles/theme.css': `:root {
  --arkme-page: #ffffff;
  --arkme-surface: #f6f7f9;
  --arkme-primary-text: #2b2b2b;
  --arkme-secondary-text: #616161;
  --arkme-tertiary-text: #a4a4a4;
  --arkme-chip: #eef0f3;
  --arkme-border: #e5e7eb;
  --arkme-accent: #09b83e;
  --arkme-corner-radius: 12px;
}

html, body {
  margin: 0;
  padding: 0;
  background: var(--arkme-page);
  color: var(--arkme-primary-text);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
  -webkit-font-smoothing: antialiased;
}
`,
    'src/main.tsx': `import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import './styles/theme.css'

function App() {
  const [items, setItems] = useState<Array<{ arrangement_uid: string; title: string; status: string }>>([])

  useEffect(() => {
    const bridge = (window as unknown as { mp?: { data?: { arrangement?: { query?: (p: { limit: number }) => Promise<{ items: typeof items }> } }; storage?: { get?: (p: { keys: string[] }) => Promise<unknown> } } }).mp
    void bridge?.storage?.get?.({ keys: ['view_mode'] })
    void bridge?.data?.arrangement?.query?.({ limit: 50 }).then((res) => {
      if (res?.items) setItems(res.items)
    })
  }, [])

  return (
    <main style={{ padding: '16px', paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>
      {items.length === 0 ? (
        <p style={{ color: 'var(--arkme-secondary-text)' }}>暂无安排</p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '8px' }}>
          {items.map((item) => (
            <li key={item.arrangement_uid} style={{ padding: '12px', borderRadius: 'var(--arkme-corner-radius)', background: 'var(--arkme-surface)', border: '1px solid var(--arkme-border)' }}>
              {item.title}
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}

render(<App />, document.getElementById('app')!)
`,
    'scripts/preview-webkit.mjs': `#!/usr/bin/env node
/**
 * DSH P0 本机 WebKit 沙箱预览外壳：
 * 使用 Playwright WebKit + iPhone 390x844 视口 + 与 iOS 对齐的严格 CSP 响应头。
 * 用法：node scripts/preview-webkit.mjs [--dist ./dist] [--port 19443]
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

const distDir = path.resolve(process.argv.includes('--dist') ? process.argv[process.argv.indexOf('--dist') + 1] : 'dist')
const port = Number(process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : 19443)

const mimeMap = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

const server = http.createServer((req, res) => {
  const reqPath = (req.url || '/').split('?')[0]
  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\\/+/, '')
  const target = path.resolve(distDir, rel)
  if (!target.startsWith(distDir + path.sep) && target !== distDir) {
    res.writeHead(403).end('Forbidden')
    return
  }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    res.writeHead(404).end('Not Found')
    return
  }
  const ext = path.extname(target).toLowerCase()
  const csp =
    ext === '.svg'
      ? "sandbox; default-src 'none'; style-src 'unsafe-inline'"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
  res.writeHead(200, {
    'Content-Type': mimeMap[ext] || 'application/octet-stream',
    'Content-Security-Policy': csp,
    'X-DNS-Prefetch-Control': 'off',
    'X-Content-Type-Options': 'nosniff',
  })
  fs.createReadStream(target).pipe(res)
})

server.listen(port, '127.0.0.1', async () => {
  const url = \`http://127.0.0.1:\${port}/index.html\`
  console.log(\`[miniapp-preview] serving \${distDir} at \${url}\`)
  try {
    const pw = await import('playwright')
    const browser = await pw.webkit.launch({ headless: false })
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    const page = await context.newPage()
    await page.goto(url)
  } catch {
    console.log('[miniapp-preview] Playwright WebKit 未安装，请安装 playwright 后自动拉起 iPhone 视口，或用 Safari 打开上方地址。')
  }
})
`,
    'SKILL.md': ARKME_MINIAPP_SKILL_MD,
  }
}
