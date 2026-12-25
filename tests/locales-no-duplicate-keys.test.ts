import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { connectArkmeLocale, tr } from '../src/client/locale.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const localesDir = path.join(root, 'src/client/locales')

function extractLocaleKeys(filePath: string): { keys: string[]; malformedLines: number[] } {
  const sourceText = readFileSync(filePath, 'utf8')
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true)
  const keys: string[] = []
  const malformedLines: number[] = []

  const visit = (node: ts.Node) => {
    if (ts.isNoSubstitutionTemplateLiteral(node)) {
      const lines = node.text.split('\n')
      lines.forEach((line, index) => {
        // Ignore only the leading/trailing newline right after ` or before `
        if ((index === 0 || index === lines.length - 1) && line === '') return
        const pipeIndex = line.indexOf('|')
        if (pipeIndex < 0) {
          malformedLines.push(index + 1)
          return
        }
        keys.push(line.slice(0, pipeIndex))
      })
      return
    }
    if (ts.isObjectLiteralExpression(node)) {
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop)) continue
        if (
          ts.isStringLiteral(prop.name)
          || ts.isNoSubstitutionTemplateLiteral(prop.name)
          || ts.isIdentifier(prop.name)
        ) {
          keys.push(prop.name.text)
        }
      }
      return
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return { keys, malformedLines }
}

function extractObjectKeysByExport(filePath: string): Record<string, string[]> {
  const sourceText = readFileSync(filePath, 'utf8')
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true)
  const result: Record<string, string[]> = {}

  ts.forEachChild(sourceFile, node => {
    if (!ts.isVariableStatement(node)) return
    for (const decl of node.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
      const expr = ts.isAsExpression(decl.initializer) ? decl.initializer.expression : decl.initializer
      if (!ts.isObjectLiteralExpression(expr)) continue
      const keys: string[] = []
      for (const prop of expr.properties) {
        if (!ts.isPropertyAssignment(prop)) continue
        if (
          ts.isStringLiteral(prop.name)
          || ts.isNoSubstitutionTemplateLiteral(prop.name)
          || ts.isIdentifier(prop.name)
        ) {
          keys.push(prop.name.text)
        }
      }
      result[decl.name.text] = keys
    }
  })

  return result
}

describe('src/client/locales duplicate key guard', () => {
  const files = readdirSync(localesDir).filter(name => name.endsWith('.ts')).sort()

  it('has zero duplicate keys within each locale file and zero malformed template lines', () => {
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const { keys, malformedLines } = extractLocaleKeys(path.join(localesDir, file))
      expect(malformedLines, `${file} has malformed or blank lines`).toEqual([])

      const seen = new Set<string>()
      const duplicates: string[] = []
      for (const key of keys) {
        if (seen.has(key)) duplicates.push(key)
        seen.add(key)
      }
      expect(duplicates, `${file} contains duplicate locale keys`).toEqual([])
    }
  })

  it('has zero duplicate keys across all locale files', () => {
    const ownerByKey = new Map<string, string>()
    const crossDuplicates: Array<{ key: string; firstFile: string; duplicateFile: string }> = []

    for (const file of files) {
      const { keys } = extractLocaleKeys(path.join(localesDir, file))
      for (const key of keys) {
        const firstFile = ownerByKey.get(key)
        if (firstFile !== undefined) {
          crossDuplicates.push({ key, firstFile, duplicateFile: file })
        } else {
          ownerByKey.set(key, file)
        }
      }
    }

    expect(crossDuplicates, 'cross-file duplicate locale keys found').toEqual([])
  })

  it('wires every locale file into tr() in English mode', () => {
    let activeLocale = 'en'
    let onChange = () => {}
    const disconnect = connectArkmeLocale({
      getLocale: () => ({ active: activeLocale }),
      subscribe: listener => {
        onChange = listener
        return () => {}
      },
    })
    try {
      // Sample one key from each of the 8 locale dictionaries
      expect(tr('登录设备管理')).toBe('Login devices')
      expect(tr('我的账户')).toBe('My account')
      expect(tr('识别中')).toBe('Detecting')
      expect(tr('撤回规则')).toBe('Recall rules')
      expect(tr('{v0}撤回了一条消息', { v0: 'Alice' })).toBe('Alice recalled a message')
      expect(tr('公开展示已保存')).toBe('Public listing saved')
      expect(tr('正在检查已有群聊…')).toBe('Checking existing groups…')
      expect(tr('邀请人：')).toBe('Invited by:')
    } finally {
      activeLocale = 'zh'
      onChange()
      disconnect()
    }
  })

  it('has zero duplicate keys in arkme-login-locales.ts and matching zh/en key sets', () => {
    const maps = extractObjectKeysByExport(path.join(root, 'src/client/arkme-login-locales.ts'))
    const zhKeys = maps.arkmeLoginZh ?? []
    const enKeys = maps.arkmeLoginEn ?? []
    expect(zhKeys.length).toBeGreaterThan(0)
    expect(new Set(zhKeys).size).toBe(zhKeys.length)
    expect(new Set(enKeys).size).toBe(enKeys.length)
    expect(new Set(enKeys)).toEqual(new Set(zhKeys))
  })
})
