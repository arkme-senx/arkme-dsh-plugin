import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import type { ArkmeToolProfile } from '../contract/module.js'
import { TEXT_OUTPUT } from '../shared/output.js'
import {
  ARKME_MINIAPP_ARKO_SKILL_MD,
  ARKME_MINIAPP_FORMAT,
  MiniAppPublishClient,
  applyDeterministicManifestFixes,
  verifyMiniAppDirectory,
  writeMiniAppTemplateProject,
  type ArkmeDesktopMiniAppRuntime,
  type MiniAppAuthedPost,
} from '../../miniapps/index.js'

const MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/

export const ARKME_MINIAPP_AUTHORING_PROMPT = [
  'When the user asks to create, edit, validate, or publish a Jiwo/Arkme mobile MiniApp (即我小程序), use the dedicated `arkme_miniapp_*` tools rather than the desktop Cordis extension tools:',
  '- `arkme_miniapp_scaffold`: create a buildable MiniApp template project inside the current workspace (relative `project_dir`). You may also author a zero-build static bundle directory directly containing `manifest.json`, `index.html`, `icon.png`, and local `./assets/*` files.',
  '- `arkme_miniapp_verify`: statically validate a built bundle directory (`manifest.json`, zero external URLs, no inline scripts, icon, size limits). Set `auto_fix_manifest=true` to apply safe deterministic manifest fixes.',
  '- `arkme_miniapp_preview`: launch a live built-in Desktop experience session for either a local built bundle directory (`dist_dir`) or a published MiniApp (`extension_id`). NEVER start an ad-hoc HTTP server or mock data.json snapshot when the user asks to preview on Desktop — ALWAYS call `arkme_miniapp_preview` (or `arkme_miniapp_publish`) and guide the user to **桌面端「市集 → 我的」→ 顶部「立即体验」或卡片上的「体验」按钮**.',
  '- `arkme_miniapp_list_mine`: list the signed-in user\'s existing MiniApps (`artifact_kind="arkme-miniapp"`) to obtain the exact `extension_id` (`mp-...`) when publishing an update.',
  '- `arkme_miniapp_publish`: deterministically pack a verified bundle directory into a Contract v4 ZIP and publish it privately (`visibility="private"`) to Jiwo. It automatically creates a live desktop experience session as well; tell the user they can click「市集 → 我的 → 体验」on Desktop immediately OR open Jiwo iOS App → 探索/下拉 → 小程序 to run it.',
  '',
  ARKME_MINIAPP_ARKO_SKILL_MD,
].join('\n')

function requireAgentWorkspace(exec: { agent?: Agent }): string {
  const agent = exec.agent
  if (agent === undefined) {
    throw new Error('该小程序工具必须在真实的 DSH Agent 会话中执行')
  }
  const cwd = agent.session?.header?.cwd
  if (typeof cwd !== 'string' || cwd.trim() === '' || !path.isAbsolute(cwd)) {
    throw new Error('当前 Agent 会话没有有效的绝对工作区路径')
  }
  return realpathSync(cwd)
}

/**
 * Resolves a relative directory path strictly inside the current Agent workspace root.
 * Rejects absolute paths, control characters, `..` traversal, and symlinks escaping the workspace.
 */
export function resolveWorkspaceMiniAppDir(workspaceRoot: string, relativeDir: string, options?: { mustExist?: boolean }): string {
  if (typeof relativeDir !== 'string' || relativeDir.trim() === '' || relativeDir !== relativeDir.trim()) {
    throw new Error('目录路径必须为非空且不含首尾空白的相对路径')
  }
  if (/[\u0000-\u001f\u007f]/.test(relativeDir)) {
    throw new Error('目录路径包含非法控制字符')
  }
  if (path.isAbsolute(relativeDir) || path.win32.isAbsolute(relativeDir)) {
    throw new Error('不允许使用绝对路径，请传当前工作区内的相对路径')
  }
  const normalizedRoot = realpathSync(workspaceRoot)
  const resolved = path.resolve(normalizedRoot, relativeDir)
  const rel = path.relative(normalizedRoot, resolved)
  if (rel === '' || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('目录路径必须位于当前工作区子目录内，不能指向工作区外或工作区根目录本身')
  }
  if (existsSync(resolved)) {
    const realTarget = realpathSync(resolved)
    const realRel = path.relative(normalizedRoot, realTarget)
    if (realRel === '' || realRel === '.' || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new Error('目录路径经软链接解析后超出了当前工作区范围')
    }
    return realTarget
  }
  if (options?.mustExist) {
    throw new Error(`目录不存在：${relativeDir}`)
  }
  // Verify nearest existing ancestor does not escape via symlink
  let probe = path.dirname(resolved)
  while (!existsSync(probe) && probe !== path.dirname(probe)) {
    probe = path.dirname(probe)
  }
  if (existsSync(probe)) {
    const realAncestor = realpathSync(probe)
    const ancestorRel = path.relative(normalizedRoot, realAncestor)
    if (ancestorRel.startsWith('..') || path.isAbsolute(ancestorRel)) {
      throw new Error('父目录经软链接解析后超出了当前工作区范围')
    }
  }
  return resolved
}

interface RawMyListItem {
  extension_id?: string
  name?: string
  description?: string
  artifact_kind?: string
  visibility?: string
  latest_stable_version?: string
  latest_version?: string
  status?: string
}

export function registerArkmeMiniAppTools(
  ctx: Context,
  post: MiniAppAuthedPost,
  profile: ArkmeToolProfile,
  fetchImpl: typeof fetch = fetch,
  desktopRuntime?: ArkmeDesktopMiniAppRuntime,
): void {
  if (profile === 'disabled') return

  const publisher = new MiniAppPublishClient(post, fetchImpl)

  ctx.systemPrompt.section({
    name: 'tool:arkme-miniapp-authoring',
    order: 118,
    text: () => ARKME_MINIAPP_AUTHORING_PROMPT,
  })

  ctx.tools.register(defineTool({
    name: 'arkme_miniapp_scaffold',
    description: 'Create a buildable Jiwo/Arkme mobile MiniApp template project inside a relative subdirectory of the current Agent workspace (includes manifest.json, placeholder icon.png, window.mp SDK runtime, and Vite config).',
    parameters: {
      project_dir: { type: 'string', required: true, description: 'Relative directory path inside the current workspace, e.g. "miniapps/habit-tracker".' },
      name: { type: 'string', required: true, description: 'MiniApp display name (1..24 characters).' },
      description: { type: 'string', required: true, description: 'Concise MiniApp description (4..160 characters).' },
      version: { type: 'string', description: 'Optional initial SemVer version (default "0.1.0").' },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const workspace = requireAgentWorkspace(exec as { agent?: Agent })
      const targetDir = resolveWorkspaceMiniAppDir(workspace, args.project_dir)
      const files = writeMiniAppTemplateProject(targetDir, {
        name: args.name.trim(),
        description: args.description.trim(),
        ...(args.version?.trim() ? { version: args.version.trim() } : {}),
      })
      return JSON.stringify({
        ok: true,
        project_dir: path.relative(workspace, targetDir),
        files_written: files.length,
        next_step: '编辑源码并构建出静态产物目录（包含 manifest.json、index.html、icon.png）后，调用 arkme_miniapp_verify 校验，再调用 arkme_miniapp_publish 私有上架。',
      }, null, 2)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'arkme_miniapp_verify',
    description: 'Statically verify a built Jiwo/Arkme MiniApp bundle directory (manifest schema, zero external URLs, no inline scripts, icon, archive size limits). Optionally applies safe deterministic manifest fixes before verifying.',
    parameters: {
      dist_dir: { type: 'string', required: true, description: 'Relative path inside the current workspace to the built MiniApp bundle directory containing manifest.json, index.html, and icon.png.' },
      auto_fix_manifest: { type: 'boolean', description: 'When true, applies safe deterministic fixes to manifest.json (strip self-declared id, clear allowed_external_urls, normalize entry) before verifying.' },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const workspace = requireAgentWorkspace(exec as { agent?: Agent })
      const targetDir = resolveWorkspaceMiniAppDir(workspace, args.dist_dir, { mustExist: true })
      let report = verifyMiniAppDirectory(targetDir)
      let appliedFixes: string[] = []
      if (args.auto_fix_manifest === true && !report.ok) {
        const manifestPath = path.join(targetDir, 'manifest.json')
        if (existsSync(manifestPath)) {
          appliedFixes = applyDeterministicManifestFixes(manifestPath, report)
          if (appliedFixes.length > 0) {
            report = verifyMiniAppDirectory(targetDir)
          }
        }
      }
      return JSON.stringify({
        ok: report.ok,
        dist_dir: path.relative(workspace, targetDir),
        applied_fixes: appliedFixes,
        extracted_bytes: report.stats.extractedBytes,
        file_count: report.stats.fileCount,
        detected_scopes: report.stats.detectedScopes,
        errors: report.errors,
        warnings: report.warnings,
      }, null, 2)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'arkme_miniapp_list_mine',
    description: 'List the signed-in Jiwo user\'s published MiniApps (filtered strictly to artifact_kind="arkme-miniapp"). Use this to look up an existing extension_id (mp-...) before publishing a new version.',
    parameters: {},
    output: TEXT_OUTPUT,
    async execute(_args, exec) {
      const data = await post<{ items?: RawMyListItem[] }>('/api/v1/extensions/my-list', {}, exec.signal)
      const items = (data.items ?? [])
        .filter((item) => item.artifact_kind === ARKME_MINIAPP_FORMAT)
        .map((item) => ({
          extension_id: item.extension_id ?? '',
          name: item.name ?? '',
          description: item.description ?? '',
          visibility: item.visibility ?? 'private',
          latest_version: item.latest_stable_version ?? item.latest_version ?? '',
          status: item.status ?? '',
        }))
      return JSON.stringify({ count: items.length, items }, null, 2)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'arkme_miniapp_preview',
    description: 'Launch an immediate live Desktop experience session for a local built MiniApp bundle directory (dist_dir) or a published MiniApp (extension_id). Returns a local preview_url with real window.mp bridge so the user can test UI and data immediately on Desktop.',
    parameters: {
      dist_dir: { type: 'string', description: 'Relative path inside the current workspace to a built MiniApp bundle directory.' },
      extension_id: { type: 'string', description: 'Optional published MiniApp ID (mp-<32hex>). When omitted with dist_dir, runs local preview; when provided alone, downloads and runs the published cloud package.' },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      if (!desktopRuntime) {
        throw new Error('桌面端小程序实时体验运行时暂不可用')
      }
      const extId = args.extension_id?.trim()
      if (extId && !MINIAPP_ID_RE.test(extId)) {
        throw new Error(`extension_id 格式无效（应为 mp-<32位小写十六进制>）：${extId}`)
      }
      if (args.dist_dir?.trim()) {
        const workspace = requireAgentWorkspace(exec as { agent?: Agent })
        const targetDir = resolveWorkspaceMiniAppDir(workspace, args.dist_dir.trim(), { mustExist: true })
        const session = await desktopRuntime.openLocal({
          distDir: targetDir,
          ...(extId ? { extensionId: extId } : {}),
        })
        return JSON.stringify({
          ok: true,
          session_id: session.sessionId,
          extension_id: session.extensionId,
          name: session.name,
          version: session.version,
          desktop_hint: '桌面端体验会话已就绪：请直接在桌面端「市集 → 我的」顶部快捷条点击「立即体验」（需完成逐项权限确认后启动）。',
        }, null, 2)
      }
      if (extId) {
        const session = await desktopRuntime.openCloud({
          extensionId: extId,
          ...(exec.signal === undefined ? {} : { signal: exec.signal }),
        })
        return JSON.stringify({
          ok: true,
          session_id: session.sessionId,
          extension_id: session.extensionId,
          name: session.name,
          version: session.version,
          desktop_hint: '桌面端体验会话已就绪：请直接在桌面端「市集 → 我的」点击「体验」（需完成逐项权限确认后启动）。',
        }, null, 2)
      }
      throw new Error('请至少提供 dist_dir 或 extension_id 之一')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'arkme_miniapp_publish',
    description: 'Pack a verified Jiwo/Arkme MiniApp bundle directory into a deterministic Contract v4 ZIP and publish it privately (visibility="private") to the signed-in user\'s Jiwo account. Pass extension_id (mp-...) only when publishing a new version of an existing MiniApp.',
    parameters: {
      dist_dir: { type: 'string', required: true, description: 'Relative path inside the current workspace to the built MiniApp bundle directory containing manifest.json, index.html, and icon.png.' },
      extension_id: { type: 'string', description: 'Optional existing server-allocated MiniApp ID (mp-<32hex>) when updating an existing MiniApp. Omit for a new MiniApp.' },
      changelog: { type: 'string', description: 'Optional changelog for this version.' },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const workspace = requireAgentWorkspace(exec as { agent?: Agent })
      const targetDir = resolveWorkspaceMiniAppDir(workspace, args.dist_dir, { mustExist: true })
      const extId = args.extension_id?.trim()
      if (extId && !MINIAPP_ID_RE.test(extId)) {
        throw new Error(`extension_id 格式无效（应为 mp-<32位小写十六进制>）：${extId}`)
      }
      const result = await publisher.publishDirectory({
        distDir: targetDir,
        ...(extId ? { extensionId: extId } : {}),
        visibility: 'private',
        ...(args.changelog?.trim() ? { changelog: args.changelog.trim() } : {}),
        ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
      })
      let desktopPreview: { session_id: string } | undefined
      if (desktopRuntime) {
        try {
          const session = await desktopRuntime.openLocal({
            distDir: targetDir,
            extensionId: result.extension_id,
            version: result.version,
          })
          desktopPreview = { session_id: session.sessionId }
        } catch {
          // Non-fatal: publish already succeeded
        }
      }
      return JSON.stringify({
        ok: true,
        ...result,
        ...(desktopPreview ? { desktop_preview: desktopPreview } : {}),
        install_hint: '已私有上架！现在可在桌面端「市集 → 我的」点击「体验」立即验证数据与界面，也可在即我移动端 App → 探索/下拉 → 小程序安装使用。',
      }, null, 2)
    },
  }))
}
