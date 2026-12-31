// PARITY_SPEC: docs/feature-parity/external-agent-miniapp-open-platform.md (跨端对齐必读：外部 Agent 小程序 CLI、防覆盖 init、布尔参数与零构建存储契约)
import { writeMiniAppBlueprint, MINIAPP_BLUEPRINTS, type MiniAppBlueprint } from './blueprints.js'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { EXTERNAL_AGENT_MINIAPP_SKILL_MD } from './external-skill.js'
import { JotmoMiniAppOpenAPIClient, defaultCredentialsPath, readStoredCredentials } from './openapi-client.js'
import { packMiniAppDirectoryToZip, type MiniAppPublishChannel } from './publisher.js'
import { applyDeterministicManifestFixes, applyMobileViewportFixes } from './self-heal.js'
import {
  MINIAPP_PLACEHOLDER_ICON_PNG_BASE64,
  generateMiniAppTemplateFiles,
  writeMiniAppTemplateProject,
} from './template.js'
import { verifyMiniAppDirectory } from './validator.js'
import { auditMiniAppDirectory, type MiniAppAuditViewportSpec } from './audit.js'

const MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/
const BOOLEAN_FLAGS = new Set(['fix', 'json', 'no-open', 'force', 'help', 'h', 'static-only', 'include-unpublished'])

interface ParsedArgs {
  command: string
  positionals: string[]
  flags: Record<string, string | boolean>
}

export function parseCliArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = []
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (token === '-h') {
      flags.help = true
      continue
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      if (eq > 2) {
        flags[token.slice(2, eq)] = token.slice(eq + 1)
      } else {
        const key = token.slice(2)
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true
        } else {
          const next = argv[i + 1]
          if (next !== undefined && !next.startsWith('--')) {
            flags[key] = next
            i++
          } else {
            flags[key] = true
          }
        }
      }
    } else {
      positionals.push(token)
    }
  }
  const [command = 'help', ...rest] = positionals
  return { command, positionals: rest, flags }
}

function stringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const v = flags[name]
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function boolFlag(flags: Record<string, string | boolean>, name: string): boolean {
  return flags[name] === true || flags[name] === 'true'
}

export function writeZeroBuildMiniAppTemplate(
  targetDir: string,
  options: { name: string; description: string; version?: string; force?: boolean },
): string[] {
  const version = options.version?.trim() || '0.1.0'
  const manifest = {
    format: 'arkme-miniapp',
    format_version: 1,
    name: options.name.trim(),
    version,
    min_bridge_version: '1.0.0',
    description: options.description.trim(),
    entry: 'index.html',
    icon: 'icon.png',
    age_rating: '4+',
    display: { theme: 'auto', navigation_title: options.name.trim() },
    storage: { schema_version: 1 },
    permissions: [
      {
        scope: 'storage:private',
        required: true,
        default_range: 'created_by_app',
        reason: '保存小程序的本地与多端同步数据',
      },
    ],
    allowed_external_urls: [],
  }
  const files: Array<{ rel: string; content: string | Buffer }> = [
    { rel: 'manifest.json', content: JSON.stringify(manifest, null, 2) + '\n' },
    { rel: 'icon.png', content: Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64') },
    {
      rel: 'index.html',
      content: `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${options.name.trim()}</title>
  <link rel="stylesheet" href="./assets/style.css">
</head>
<body>
  <main id="app"></main>
  <script type="module" src="./assets/app.js"></script>
</body>
</html>
`,
    },
    {
      rel: 'assets/style.css',
      content: `:root {
  color-scheme: light dark;
}
*, *::before, *::after {
  box-sizing: border-box;
  -webkit-tap-highlight-color: transparent;
}
/* 根横向滚动、防误选与防误放大由宿主 @layer arkme-baseline 按 manifest.display 自动托管 */
html, body {
  margin: 0;
  padding: 0;
  -webkit-text-size-adjust: 100%;
}
body {
  padding: 16px 16px calc(24px + env(safe-area-inset-bottom));
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  background: var(--arkme-page, #f7f8f7);
  color: var(--arkme-primary-text, #15221a);
}
.card {
  padding: 16px;
  border-radius: var(--arkme-corner-radius, 14px);
  background: var(--arkme-surface, #ffffff);
  border: 1px solid var(--arkme-border, rgba(0, 0, 0, 0.08));
}
.muted {
  color: var(--arkme-secondary-text, #66706a);
  font-size: 14px;
}
button {
  margin-top: 12px;
  padding: 10px 16px;
  border: 0;
  border-radius: 10px;
  background: var(--arkme-accent, #087a3b);
  color: #fff;
  font-size: 15px;
  font-weight: 600;
}
`,
    },
    {
      rel: 'assets/app.js',
      content: `const root = document.getElementById('app');

async function main() {
  let count = 0;
  let statusText = '';
  try {
    const res = await window.mp?.storage?.get({ keys: ['count'] });
    const raw = res?.items?.count;
    if (typeof raw === 'string') {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed) && parsed >= 0) count = parsed;
    }
  } catch (err) {
    statusText = '读取存储失败：' + (err instanceof Error ? err.message : String(err));
  }

  const render = () => {
    root.innerHTML = '';
    const card = document.createElement('section');
    card.className = 'card';
    const title = document.createElement('h2');
    title.textContent = ${JSON.stringify(options.name.trim())};
    const desc = document.createElement('p');
    desc.className = 'muted';
    desc.textContent = '已记录次数：' + count;
    const btn = document.createElement('button');
    btn.textContent = '+1 记录';
    btn.addEventListener('click', async () => {
      const nextCount = count + 1;
      try {
        if (window.mp?.storage?.set) {
          await window.mp.storage.set({
            client_schema_version: 1,
            items: { count: String(nextCount) },
          });
        }
        count = nextCount;
        statusText = '';
      } catch (err) {
        statusText = '保存失败：' + (err instanceof Error ? err.message : String(err));
      }
      render();
    });
    card.append(title, desc, btn);
    if (statusText) {
      const status = document.createElement('p');
      status.className = 'muted';
      status.textContent = statusText;
      card.append(status);
    }
    root.append(card);
  };

  render();
}

main();
`,
    },
  ]

  if (!options.force) {
    const conflicts = files.map((f) => f.rel).filter((rel) => existsSync(path.join(targetDir, rel)))
    if (conflicts.length > 0) {
      throw new Error(`目标目录已存在以下文件，拒绝覆盖（如需覆盖请显式传入 --force）：${conflicts.join(', ')}`)
    }
  }

  mkdirSync(targetDir, { recursive: true })
  const written: string[] = []
  for (const file of files) {
    const full = path.join(targetDir, file.rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, file.content)
    written.push(file.rel)
  }
  return written
}

export function installExternalSkill(options: {
  cwd: string
  target?: string
  dir?: string
}): string[] {
  const customDir = options.dir?.trim()
  const targets: string[] = []
  if (customDir) {
    targets.push(path.resolve(options.cwd, customDir, 'SKILL.md'))
  } else {
    const mode = (options.target || 'all').toLowerCase()
    const map: Record<string, string> = {
      claude: '.claude/skills/jotmo-miniapp-developer/SKILL.md',
      cursor: '.cursor/skills/jotmo-miniapp-developer/SKILL.md',
      codex: '.codex/skills/jotmo-miniapp-developer/SKILL.md',
      agents: '.agents/skills/jotmo-miniapp-developer/SKILL.md',
      antigravity: '.gemini/skills/jotmo-miniapp-developer/SKILL.md',
    }
    if (mode === 'all') {
      for (const rel of Object.values(map)) {
        targets.push(path.resolve(options.cwd, rel))
      }
    } else if (map[mode]) {
      targets.push(path.resolve(options.cwd, map[mode]!))
    } else {
      throw new Error(`未知 skill 安装目标: ${mode}（可选：all | claude | cursor | codex | agents | antigravity）`)
    }
  }

  for (const dest of targets) {
    mkdirSync(path.dirname(dest), { recursive: true })
    writeFileSync(dest, EXTERNAL_AGENT_MINIAPP_SKILL_MD, 'utf8')
  }
  return targets
}

export interface CliIO {
  stdout: (text: string) => void
  stderr: (text: string) => void
  cwd: () => string
  fetchImpl?: typeof fetch
  credentialsPath?: string
}

const HELP_TEXT = `@senguoyun/jotmo-miniapp — 即我小程序外部 Agent 开放工具套件 (Contract v4)

用法:
  jotmo-miniapp init <dir> [--template zero-build|react-vite] [--blueprint habit-tracker|ledger-list|insight-dashboard|ai-utility|arcade-game|party-room] [--ui-kit arkme-v1|none] [--name <名称>] [--desc <说明>] [--version 0.1.0] [--force] [--json]
  jotmo-miniapp verify <distDir> [--fix] [--json]
  jotmo-miniapp audit <distDir> [--static-only] [--fix] [--ignore code1,code2] [--viewport 375x667,390x844] [--settle-ms 500] [--chrome <path>] [--json]
  jotmo-miniapp pack <distDir> [--out <file.zip>] [--fix] [--json]
  jotmo-miniapp login [--base-url https://openapi.jotmo.cc] [--no-open] [--json]
  jotmo-miniapp logout [--base-url https://openapi.jotmo.cc] [--json]
  jotmo-miniapp whoami [--base-url https://openapi.jotmo.cc] [--json]
  jotmo-miniapp contract [--base-url https://openapi.jotmo.cc] [--json]
  jotmo-miniapp list [--scope mine|public|team] [--team-ref <团队引用>] [--include-unpublished] [--state all|published|offline|review|trashed] [--query <关键词>] [--json]
  jotmo-miniapp publish <distDir> [--id mp-...] [--visibility private|team] [--channel stable|draft] [--publisher-type person|team --team-ref <团队引用>] [--from mp-...@1.0.0] [--changelog <说明>] [--summary <摘要>] [--fix] [--json]
  jotmo-miniapp manage <mp-...> --action <update_metadata|publish_team|publish_public|unpublish|trash|restore|purge> [--team-ref <团队引用>] [--version <语义版本>] [--name <名称>] [--desc <简介>] [--age-rating 4+|9+|12+] [--json]
  jotmo-miniapp skill print
  jotmo-miniapp skill install [--target all|claude|cursor|codex|agents|antigravity] [--dir <path>] [--json]

环境变量:
  JOTMO_API_KEY            可选个人 API Key（arkme_...），设置后跳过本地 OAuth 登录态
  JOTMO_OPENAPI_BASE_URL   可选开放平台地址（默认 https://openapi.jotmo.cc）
`

export async function runCli(argv: string[], io: CliIO = {
  stdout: (s) => process.stdout.write(s + '\n'),
  stderr: (s) => process.stderr.write(s + '\n'),
  cwd: () => process.cwd(),
}): Promise<number> {
  const { command, positionals, flags } = parseCliArgs(argv)
  const asJson = boolFlag(flags, 'json')
  const emit = (payload: unknown, humanText: string): void => {
    io.stdout(asJson ? JSON.stringify(payload, null, 2) : humanText)
  }

  try {
    if (command === 'help' || command === '--help' || command === '-h' || boolFlag(flags, 'help')) {
      io.stdout(HELP_TEXT.trimEnd())
      return 0
    }

    if (command === 'init') {
      const targetArg = positionals[0]
      if (!targetArg) {
        io.stderr('错误：请指定目标目录，例如：jotmo-miniapp init ./my-miniapp')
        return 2
      }
      const targetDir = path.resolve(io.cwd(), targetArg)
      const template = (stringFlag(flags, 'template') || 'zero-build').toLowerCase()
      const name = stringFlag(flags, 'name') || path.basename(targetDir).slice(0, 24) || '我的小程序'
      const description = stringFlag(flags, 'desc') || stringFlag(flags, 'description') || '基于即我离线隐私沙箱的个人小程序'
      const version = stringFlag(flags, 'version') || '0.1.0'
      const force = boolFlag(flags, 'force')
      let files: string[]
      const blueprint = stringFlag(flags, 'blueprint')
      if (!blueprint && stringFlag(flags, 'ui-kit')) throw new Error('--ui-kit 当前须配合 --blueprint；高级工程可直接配置 manifest.display.ui_kit 与包内样式')
      if (blueprint) {
        if (template !== 'zero-build' && template !== 'static') throw new Error('--blueprint 当前支持 zero-build；高级工程可从生成包自行迁移')
        if (!MINIAPP_BLUEPRINTS.includes(blueprint as MiniAppBlueprint)) throw new Error(`blueprint 可选：${MINIAPP_BLUEPRINTS.join(', ')}`)
        const uiKit = stringFlag(flags, 'ui-kit') || 'arkme-v1'
        if (uiKit !== 'none' && uiKit !== 'arkme-v1') throw new Error('--ui-kit 仅支持 none / arkme-v1')
        files = writeMiniAppBlueprint(targetDir, { name, description, version, blueprint: blueprint as MiniAppBlueprint, uiKit, force })
      } else if (template === 'react-vite' || template === 'vite') {
        if (!force) {
          const planned = [...Object.keys(generateMiniAppTemplateFiles({ name, description, version })), 'public/icon.png']
          const conflicts = planned.filter((rel) => existsSync(path.join(targetDir, rel)))
          if (conflicts.length > 0) {
            throw new Error(`目标目录已存在以下文件，拒绝覆盖（如需覆盖请显式传入 --force）：${conflicts.join(', ')}`)
          }
        }
        files = writeMiniAppTemplateProject(targetDir, { name, description, version })
      } else if (template === 'zero-build' || template === 'static') {
        files = writeZeroBuildMiniAppTemplate(targetDir, { name, description, version, force })

      } else {
        throw new Error(`不支持的模板类型：${template}（可选 zero-build | react-vite）`)
      }
      emit(
        { ok: true, dir: targetDir, template, files_written: files.length, files },
        `已初始化即我小程序工程 (${template})：${targetDir}（共 ${files.length} 个文件）\n下一步：编辑代码后运行 jotmo-miniapp verify ${targetArg} --fix`,
      )
      return 0
    }

    if (command === 'verify') {
      const dirArg = positionals[0]
      if (!dirArg) {
        io.stderr('错误：请指定产物目录，例如：jotmo-miniapp verify ./dist')
        return 2
      }
      const absDir = path.resolve(io.cwd(), dirArg)
      let report = verifyMiniAppDirectory(absDir)
      let appliedFixes: string[] = []
      if (boolFlag(flags, 'fix')) {
        const manifestPath = path.join(absDir, 'manifest.json')
        if (existsSync(manifestPath)) {
          appliedFixes = [...applyDeterministicManifestFixes(manifestPath, report), ...applyMobileViewportFixes(absDir, report)]
          if (appliedFixes.length > 0) {
            report = verifyMiniAppDirectory(absDir)
          }
        }
      }
      const payload = {
        ok: report.ok,
        dir: absDir,
        applied_fixes: appliedFixes,
        stats: report.stats,
        errors: report.errors,
        warnings: report.warnings,
      }
      const lines = [
        report.ok
          ? `✅ 静态体检通过（${report.stats.fileCount} 文件，${report.stats.extractedBytes} 字节，检测到权限：${report.stats.detectedScopes.join(', ') || '无'}）`
          : `❌ 静态体检未通过（${report.errors.length} 个错误，${report.warnings.length} 个警告）`,
        ...report.errors.map((e) => `  [ERROR ${e.code}] ${e.path ? e.path + ': ' : ''}${e.message}`),
        ...report.warnings.map((w) => `  [WARN  ${w.code}] ${w.path ? w.path + ': ' : ''}${w.message}`),
      ]
      emit(payload, lines.join('\n'))
      return report.ok ? 0 : 1
    }

    if (command === 'audit') {
      const dirArg = positionals[0]
      if (!dirArg) {
        io.stderr('错误：请指定产物目录，例如：jotmo-miniapp audit ./dist')
        return 2
      }
      const absDir = path.resolve(io.cwd(), dirArg)
      let appliedFixes: string[] = []
      if (boolFlag(flags, 'fix')) {
        const pre = verifyMiniAppDirectory(absDir)
        const manifestPath = path.join(absDir, 'manifest.json')
        appliedFixes = [
          ...(existsSync(manifestPath) ? applyDeterministicManifestFixes(manifestPath, pre) : []),
          ...applyMobileViewportFixes(absDir, pre),
        ]
      }
      const ignoreRaw = stringFlag(flags, 'ignore')
      const ignoreCodes = ignoreRaw
        ? ignoreRaw.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined
      const viewportRaw = stringFlag(flags, 'viewport')
      let viewports: MiniAppAuditViewportSpec[] | undefined
      if (viewportRaw) {
        const parsed: MiniAppAuditViewportSpec[] = []
        for (const token of viewportRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
          const m = /^(\d{3,4})x(\d{3,4})(?:@(light|dark))?$/i.exec(token)
          if (!m) throw new Error(`--viewport 格式无效：${token}（示例：375x667,390x844@dark）`)
          const w = Number(m[1])
          const h = Number(m[2])
          const theme = (m[3]?.toLowerCase() as 'light' | 'dark' | undefined)
          if (theme) {
            parsed.push({ name: `${w}x${h}`, width: w, height: h, theme })
          } else {
            parsed.push({ name: `${w}x${h}`, width: w, height: h, theme: 'light' })
            parsed.push({ name: `${w}x${h}`, width: w, height: h, theme: 'dark' })
          }
        }
        viewports = parsed
      }
      const chromePath = stringFlag(flags, 'chrome')
      const settleRaw = stringFlag(flags, 'settle-ms')
      const settleMs = settleRaw ? Number.parseInt(settleRaw, 10) : undefined
      if (settleRaw && (!Number.isFinite(settleMs) || (settleMs as number) < 150 || (settleMs as number) > 5_000)) {
        throw new Error(`--settle-ms 必须为 150..5000 之间的毫秒整数：${settleRaw}`)
      }
      const auditReport = await auditMiniAppDirectory(absDir, {
        staticOnly: boolFlag(flags, 'static-only'),
        ...(ignoreCodes ? { ignoreCodes } : {}),
        ...(viewports ? { viewports } : {}),
        ...(settleMs !== undefined ? { settleMs } : {}),
        ...(chromePath ? { chromePath } : {}),
      })
      const payload = {
        ...auditReport,
        applied_fixes: appliedFixes,
      }
      const lines = [
        auditReport.ok
          ? `✅ 全维度体检通过（健康分 ${auditReport.score}/100 · ${auditReport.summary.errors} 错 / ${auditReport.summary.warnings} 告警 / ${auditReport.summary.infos} 建议 · 运行时=${auditReport.runtime.status}）`
          : `❌ 全维度体检发现阻断项（健康分 ${auditReport.score}/100 · ${auditReport.summary.errors} 错 / ${auditReport.summary.warnings} 告警 / ${auditReport.summary.infos} 建议）`,
        ...(appliedFixes.length > 0 ? [`  [AUTO-FIX] ${appliedFixes.join(', ')}`] : []),
        ...(auditReport.runtime.skippedReason ? [`  [RUNTIME-SKIP] ${auditReport.runtime.skippedReason}`] : []),
        ...auditReport.errors.map((e) => `  [ERROR ${e.domain}/${e.code}] ${e.path || e.selector ? `${e.path || e.selector}: ` : ''}${e.message}`),
        ...auditReport.warnings.map((w) => `  [WARN  ${w.domain}/${w.code}] ${w.path || w.selector ? `${w.path || w.selector}: ` : ''}${w.message}`),
        ...auditReport.infos.map((i) => `  [INFO  ${i.domain}/${i.code}] ${i.message}`),
      ]
      emit(payload, lines.join('\n'))
      return auditReport.ok ? 0 : 1
    }

    if (command === 'pack') {
      const dirArg = positionals[0]
      if (!dirArg) {
        io.stderr('错误：请指定产物目录，例如：jotmo-miniapp pack ./dist')
        return 2
      }
      const absDir = path.resolve(io.cwd(), dirArg)
      if (boolFlag(flags, 'fix')) {
        const report = verifyMiniAppDirectory(absDir)
        applyMobileViewportFixes(absDir, report)
        const manifestPath = path.join(absDir, 'manifest.json')
        if (!report.ok && existsSync(manifestPath)) {
          applyDeterministicManifestFixes(manifestPath, report)
        }
      }
      const packed = packMiniAppDirectoryToZip(absDir)
      const outPath = path.resolve(
        io.cwd(),
        stringFlag(flags, 'out') || `${path.basename(absDir)}-${packed.sourceManifest.version}.zip`,
      )
      mkdirSync(path.dirname(outPath), { recursive: true })
      writeFileSync(outPath, packed.zipBytes)
      const payload = {
        ok: true,
        zip_path: outPath,
        name: packed.sourceManifest.name,
        description: packed.sourceManifest.description,
        version: packed.sourceManifest.version,
        artifact_size: packed.artifactSize,
        artifact_sha256: packed.artifactSha256,
        manifest_sha256: packed.manifestSha256,
        file_count: packed.filePaths.length,
        detected_scopes: packed.verification.stats.detectedScopes,
      }
      emit(
        payload,
        `✅ 已生成 Contract v4 离线包：${outPath}\n  artifact_size:   ${packed.artifactSize}\n  artifact_sha256: ${packed.artifactSha256}\n  manifest_sha256: ${packed.manifestSha256}`,
      )
      return 0
    }

    if (command === 'skill') {
      const sub = positionals[0] || 'print'
      if (sub === 'print') {
        io.stdout(EXTERNAL_AGENT_MINIAPP_SKILL_MD.trimEnd())
        return 0
      }
      if (sub === 'install') {
        const installed = installExternalSkill({
          cwd: io.cwd(),
          ...(stringFlag(flags, 'target') ? { target: stringFlag(flags, 'target')! } : {}),
          ...(stringFlag(flags, 'dir') ? { dir: stringFlag(flags, 'dir')! } : {}),
        })
        emit(
          { ok: true, installed },
          `✅ 已安装即我小程序 Agent Skill：\n${installed.map((p) => `  - ${p}`).join('\n')}`,
        )
        return 0
      }
      throw new Error(`未知 skill 子命令：${sub}（可选 print | install）`)
    }

    const client = new JotmoMiniAppOpenAPIClient({
      ...(stringFlag(flags, 'base-url') ? { baseUrl: stringFlag(flags, 'base-url')! } : {}),
      ...(io.fetchImpl ? { fetchImpl: io.fetchImpl } : {}),
      ...(io.credentialsPath ? { credentialsPath: io.credentialsPath } : {}),
    })

    if (command === 'login') {
      const creds = await client.loginWithOAuth({
        openBrowser: !boolFlag(flags, 'no-open'),
        onAuthUrl: (url) => {
          // Always emit the authorization URL to stderr (even under --json) so headless / --no-open callers can complete login while stdout remains valid JSON.
          io.stderr(`请在浏览器打开以下链接完成即我最小权限授权（scope=${credsOrDefaultScope()}）：\n${url}\n`)
        },
      })
      emit(
        { ok: true, base_url: creds.base_url, scope: creds.scope, expires_at: creds.expires_at, credentials_path: client.credentialsPath },
        `✅ 登录成功（最小权限 scope=${creds.scope}，凭证已安全写入 ${client.credentialsPath}）`,
      )
      return 0
    }

    if (command === 'logout') {
      const res = await client.logout()
      emit({ ok: true, ...res }, res.cleared ? '✅ 已退出登录并清除本地凭证。' : '本地无已保存的登录凭证。')
      return 0
    }

    if (command === 'whoami') {
      const profile = await client.whoami()
      const stored = readStoredCredentials(io.credentialsPath ?? defaultCredentialsPath())
      emit(
        { ok: true, base_url: client.baseUrl, scope: process.env.JOTMO_API_KEY ? 'api_key' : (stored?.scope ?? 'unknown'), profile },
        `当前账号：${String(profile.nickname ?? profile.jotmo_id ?? '已登录')}（${client.baseUrl}）`,
      )
      return 0
    }

    if (command === 'contract') {
      const contract = await client.getContract()
      emit({ ok: true, contract }, JSON.stringify(contract, null, 2))
      return 0
    }

    if (command === 'list') {
      const rawScope = (stringFlag(flags, 'scope') || 'mine').toLowerCase()
      if (rawScope !== 'mine' && rawScope !== 'public' && rawScope !== 'team') {
        throw new Error(`--scope 仅支持 mine / public / team，收到：${rawScope}`)
      }
      const scope = rawScope as 'mine' | 'public' | 'team'
      const teamRef = stringFlag(flags, 'team-ref')
      const includeUnpublished = boolFlag(flags, 'include-unpublished')
      const rawState = stringFlag(flags, 'state')?.toLowerCase()
      if (rawState && !['all', 'published', 'offline', 'review', 'trashed'].includes(rawState)) {
        throw new Error(`--state 仅支持 all / published / offline / review / trashed，收到：${rawState}`)
      }
      const data = await client.listMiniApps({
        scope,
        ...(teamRef ? { teamRef } : {}),
        ...(includeUnpublished ? { includeUnpublished: true } : {}),
        ...(rawState ? { stateFilter: rawState as 'all' | 'published' | 'offline' | 'review' | 'trashed' } : {}),
        ...(stringFlag(flags, 'query') ? { query: stringFlag(flags, 'query')! } : {}),
      })
      const items = Array.isArray(data.items) ? (data.items as Array<Record<string, unknown>>) : []
      emit(
        { ok: true, scope, ...data },
        items.length === 0
          ? `未找到任何小程序（scope=${scope}）。`
          : items.map((it) => `${String(it.extension_id)}  ${String(it.name)}  v${String(it.latest_stable_version || it.latest_version || '-')}  [${String(it.release_state || it.visibility)}]${it.latest_draft_version ? ` (draft v${String(it.latest_draft_version)})` : ''}`).join('\n'),
      )
      return 0
    }

    if (command === 'manage') {
      const extId = positionals[0]?.trim() || stringFlag(flags, 'id')
      if (!extId || !MINIAPP_ID_RE.test(extId)) {
        io.stderr('错误：请指定有效的小程序 ID（mp-<32位小写十六进制>）')
        return 2
      }
      const action = stringFlag(flags, 'action')
      const allowedActions = ['update_metadata', 'publish_team', 'publish_public', 'unpublish', 'trash', 'restore', 'purge'] as const
      if (!action || !allowedActions.includes(action as (typeof allowedActions)[number])) {
        throw new Error(`--action 必须为 ${allowedActions.join(' | ')}`)
      }
      const teamRef = stringFlag(flags, 'team-ref')
      const version = stringFlag(flags, 'version')
      const name = stringFlag(flags, 'name')
      const description = stringFlag(flags, 'desc') ?? stringFlag(flags, 'description')
      const ageRating = stringFlag(flags, 'age-rating')
      const res = await client.manageLifecycle({
        extensionId: extId,
        action: action as (typeof allowedActions)[number],
        ...(teamRef ? { teamRef } : {}),
        ...(version ? { version } : {}),
        ...(name ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(ageRating ? { ageRating } : {}),
      })
      emit({ ok: true, ...res }, `✅ 已执行 ${action}：${extId}（当前状态：${String(res.release_state || res.visibility || res.status || 'ok')}）`)
      return 0
    }

    if (command === 'publish') {
      const dirArg = positionals[0]
      if (!dirArg) {
        io.stderr('错误：请指定产物目录，例如：jotmo-miniapp publish ./dist')
        return 2
      }
      const extId = stringFlag(flags, 'id')
      if (extId && !MINIAPP_ID_RE.test(extId)) {
        throw new Error(`--id 格式无效（应为 mp-<32位小写十六进制>）：${extId}`)
      }
      const rawVisibility = stringFlag(flags, 'visibility')
      let visibility: 'private' | 'team' | undefined
      if (rawVisibility) {
        if (rawVisibility !== 'private' && rawVisibility !== 'team') {
          throw new Error(`--visibility 仅支持 private 或 team，收到：${rawVisibility}`)
        }
        visibility = rawVisibility
      }
      const explicitChannel = stringFlag(flags, 'channel')
      const rawChannel = (explicitChannel || (visibility === 'team' ? 'draft' : 'stable')) as MiniAppPublishChannel
      if (rawChannel !== 'stable' && rawChannel !== 'draft') {
        throw new Error(`--channel 仅支持 stable 或 draft，收到：${rawChannel}`)
      }
      if (visibility === 'team' && rawChannel !== 'draft') {
        throw new Error('--visibility team 通过 OpenAPI CLI 更新时仅支持 --channel draft（并需指定 --id mp-...）')
      }
      let derivedFrom: { parent_extension_id: string; parent_version: string } | undefined
      const fromFlag = stringFlag(flags, 'from')
      if (fromFlag) {
        const at = fromFlag.indexOf('@')
        if (at <= 0 || at === fromFlag.length - 1) {
          throw new Error('--from 格式必须为 mp-<32hex>@<version>')
        }
        derivedFrom = {
          parent_extension_id: fromFlag.slice(0, at),
          parent_version: fromFlag.slice(at + 1),
        }
      }
      const rawPublisherType = stringFlag(flags, 'publisher-type')?.toLowerCase()
      let publisherType: 'person' | 'team' | undefined
      if (rawPublisherType) {
        if (rawPublisherType !== 'person' && rawPublisherType !== 'team') {
          throw new Error(`--publisher-type 仅支持 person 或 team，收到：${rawPublisherType}`)
        }
        publisherType = rawPublisherType
      }
      const teamRef = stringFlag(flags, 'team-ref')
      const res = await client.publishDirectory({
        distDir: path.resolve(io.cwd(), dirArg),
        ...(extId ? { extensionId: extId } : {}),
        ...(visibility ? { visibility } : {}),
        channel: rawChannel,
        ...(publisherType ? { publisherType } : {}),
        ...(teamRef ? { teamRef } : {}),
        ...(derivedFrom ? { derivedFrom } : {}),
        ...(stringFlag(flags, 'changelog') ? { changelog: stringFlag(flags, 'changelog')! } : {}),
        ...(stringFlag(flags, 'summary') ? { promptSummary: stringFlag(flags, 'summary')! } : {}),
        autoFixManifest: boolFlag(flags, 'fix'),
      })
      const ok = res.ok === true
      const resolveFallbackDeepLinkOrigin = (rawBaseUrl: string): string | undefined => {
        try {
          const host = new URL(rawBaseUrl).hostname.toLowerCase()
          if (host === 'senguo.me' || host.endsWith('.senguo.me')) return 'https://jotmo-app.senguo.me'
          if (host === 'jotmo.cc' || host.endsWith('.jotmo.cc') || host === 'jiwo.cc' || host.endsWith('.jiwo.cc')) return 'https://app.jiwo.cc'
        } catch {
          // Unknown/malformed custom base-url: do not forge a mismatched environment deep-link template.
        }
        return undefined
      }
      const fallbackOrigin = resolveFallbackDeepLinkOrigin(client.baseUrl)
      const pageDeepLinkTemplate = ok && typeof res.extension_id === 'string' && MINIAPP_ID_RE.test(res.extension_id)
        ? (typeof res.page_deeplink_template === 'string' && res.page_deeplink_template.trim() !== ''
          ? res.page_deeplink_template.trim()
          : (fallbackOrigin ? `${fallbackOrigin}/app/miniapp/${res.extension_id}?page=<route>&conversation_id=<id>` : undefined))
        : undefined
      const enrichedRes = pageDeepLinkTemplate ? { ...res, page_deeplink_template: pageDeepLinkTemplate } : res
      const deepLinkLine = pageDeepLinkTemplate ? `\n🔗 页面/上下文直达深链模板：${pageDeepLinkTemplate}` : ''
      const human = ok
        ? `✅ 发布成功：${String(res.extension_id)} v${String(res.version)} (${String(res.visibility)}/${String(res.channel)})${deepLinkLine}\n${String(res.next_step_hint || '')}`
        : `❌ 发布未完成：status=${String(res.status || res.execution_state || 'failed')} code=${String(res.validation_error_code || res.error_code || 'unknown')}\n  ${String(res.validation_error_message || '')}`
      emit(enrichedRes, human)
      return ok ? 0 : 1
    }

    io.stderr(`未知命令：${command}\n运行 "jotmo-miniapp --help" 查看可用命令。`)
    return 2
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (asJson) {
      io.stdout(JSON.stringify({ ok: false, error: message }, null, 2))
    } else {
      io.stderr(`错误：${message}`)
    }
    return 1
  }
}

function credsOrDefaultScope(): string {
  return 'miniapps:author'
}

const isMain = process.argv[1] && (
  process.argv[1].endsWith('/cli.mjs') ||
  process.argv[1].endsWith('/cli.js') ||
  process.argv[1].endsWith('/jotmo-miniapp') ||
  process.argv[1].endsWith('\\cli.mjs')
)
if (isMain) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
