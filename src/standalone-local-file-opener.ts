// PARITY_SPEC: docs/feature-parity/spreadsheet-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

export interface StandaloneLocalFileOpenerDeps {
  platform?: NodeJS.Platform
  statPath?: (path: string) => Promise<{ isFile(): boolean; isDirectory(): boolean }>
  execCommand?: (file: string, args: readonly string[], signal: AbortSignal) => Promise<void>
}

function defaultExecCommand(file: string, args: readonly string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { signal, windowsHide: true, maxBuffer: 64 * 1024 }, error => {
      if (error !== null) {
        reject(error)
        return
      }
      resolve()
    })
  })
}

export function resolveStandaloneOpenCommand(
  platform: NodeJS.Platform,
  targetPath: string,
): { file: string; args: readonly string[] } {
  if (platform === 'darwin') {
    return { file: '/usr/bin/open', args: [targetPath] }
  }
  if (platform === 'win32') {
    // Use rundll32 ShellExecute bridge with shell: false to open files and folders safely,
    // avoiding cmd.exe metacharacter parsing while preserving spaces and Unicode paths.
    return { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', targetPath] }
  }
  return { file: 'xdg-open', args: [targetPath] }
}

export function createStandaloneLocalFileOpener(
  deps: StandaloneLocalFileOpenerDeps = {},
): (path: string, signal: AbortSignal) => Promise<void> {
  const platform = deps.platform ?? process.platform
  const statPath = deps.statPath ?? (async target => await stat(target))
  const execCommand = deps.execCommand ?? defaultExecCommand

  return async (targetPath: string, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted()
    if (targetPath === '' || targetPath.includes('\0') || !isAbsolute(targetPath)) {
      throw new Error('无效的本机文件路径')
    }
    const info = await statPath(targetPath)
    signal.throwIfAborted()
    if (!info.isFile() && !info.isDirectory()) {
      throw new Error('本机目标既不是普通文件也不是文件夹')
    }
    const command = resolveStandaloneOpenCommand(platform, targetPath)
    await execCommand(command.file, command.args, signal)
  }
}
