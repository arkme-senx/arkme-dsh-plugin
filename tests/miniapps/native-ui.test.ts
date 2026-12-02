// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ARKME_UI_SCRIPT } from '../../src/miniapps/native-ui.generated.js'
import { MINIAPP_BLUEPRINTS, writeMiniAppBlueprint } from '../../src/miniapps/blueprints.js'
import { verifyMiniAppDirectory } from '../../src/miniapps/validator.js'
import { applyMobileViewportFixes } from '../../src/miniapps/self-heal.js'

function boot(mp?: unknown): any {
  delete (window as any).arkmeUI
  ;(window as any).mp = mp
  new Function('window', 'document', ARKME_UI_SCRIPT)(window, document)
  return (window as any).arkmeUI
}
beforeEach(() => { document.body.innerHTML = '<main id="app"></main>'; window.scrollTo = vi.fn() })
describe('native UI compatibility', () => {
  it('keeps untrusted labels as text and cancellation restores body and focus', async () => {
    const ui = boot(), input = document.createElement('input'); document.body.append(input); input.focus()
    document.body.style.position = 'relative'
    const pending = ui.confirm({ title: '<img src=x onerror=alert(1)>', message: 'safe' })
    expect(document.querySelector('img')).toBeNull()
    expect(document.body.style.position).toBe('fixed')
    const buttons = document.querySelectorAll<HTMLButtonElement>('.arkme-ui-sheet button')
    buttons[buttons.length - 1]!.click()
    await expect(pending).resolves.toEqual({ confirmed: false })
    expect(document.body.style.position).toBe('relative'); expect(document.activeElement).toBe(input)
  })
  it('rejects concurrent dialogs and invalid calendar/option values', async () => {
    const ui = boot(), pending = ui.pickTime({ value: '23:30', minute_interval: 15 })
    await expect(ui.confirm({})).rejects.toMatchObject({ code: 'host_busy' })
    document.querySelector<HTMLButtonElement>('.arkme-ui-sheet button:last-child')!.click()
    await pending
    await expect(ui.pickDate({ value: '2026-02-29' })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(ui.pickOption({ options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(ui.pickTime({ value: '12:07', minute_interval: 5 })).rejects.toMatchObject({ code: 'invalid_request' })
  })
  it('does not retry a cancelled native operation or a business failure through fallback', async () => {
    const native = vi.fn().mockResolvedValue({ confirmed: false }), ui = boot({ ui: { confirm: native } })
    await expect(ui.confirm({})).resolves.toEqual({ confirmed: false })
    expect(document.querySelector('[role=dialog]')).toBeNull(); expect(native).toHaveBeenCalledTimes(1)
    native.mockRejectedValueOnce({ code: 'host_busy' })
    await expect(ui.confirm({})).rejects.toMatchObject({ code: 'host_busy' })
    expect(document.querySelector('[role=dialog]')).toBeNull()
  })
  it('falls back only when the advertised native method is unsupported', async () => {
    const ui = boot({ ui: { confirm: vi.fn().mockRejectedValue({ code: 'bridge_unsupported' }) } })
    const pending = ui.confirm({ title: '兼容旧宿主' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    document.querySelector<HTMLButtonElement>('.arkme-ui-sheet button')!.click()
    await expect(pending).resolves.toEqual({ confirmed: true })
  })
})

it.each(MINIAPP_BLUEPRINTS)('validates and parses runnable %s without an external build', (blueprint) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'miniapp-native-ui-'))
  try {
    writeMiniAppBlueprint(root, { blueprint, name: '原生体验验收', description: '用于验证跨客户端原生体验组件的场景模板', version: '1.0.0' })
    const report = verifyMiniAppDirectory(root)
    expect(report.errors).toEqual([])
    expect(() => new Function(readFileSync(path.join(root, 'assets/app.js'), 'utf8'))).not.toThrow()
    expect(() => writeMiniAppBlueprint(root, { blueprint, name: '覆盖', description: '拒绝覆盖', version: '1.0.0' })).toThrow('拒绝覆盖')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('repairs warning-only viewport omissions without altering permissions or author styles', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'miniapp-ui-viewport-'))
  try {
    writeMiniAppBlueprint(root, { blueprint: 'habit-tracker', name: '视口测试', description: '验证可确定的非阻断视口修复', version: '1.0.0' })
    const htmlPath = path.join(root, 'index.html'), manifest = readFileSync(path.join(root, 'manifest.json'), 'utf8')
    writeFileSync(htmlPath, readFileSync(htmlPath, 'utf8').replace(/<meta name="viewport"[^>]+>/, ''))
    const report = verifyMiniAppDirectory(root)
    expect(report.ok).toBe(true)
    expect(applyMobileViewportFixes(root, report)).toContain('mobile_viewport_missing:index.html')
    expect(verifyMiniAppDirectory(root).warnings.some((v) => v.code === 'mobile_viewport_missing')).toBe(false)
    expect(readFileSync(path.join(root, 'manifest.json'), 'utf8')).toBe(manifest)
    expect(applyMobileViewportFixes(root, verifyMiniAppDirectory(root))).toEqual([])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('fixes actual viewport tags while preserving comments and replacing conflicting fit values',()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'miniapp-ui-meta-'))
 try {
  writeMiniAppBlueprint(root,{blueprint:'habit-tracker',name:'视口测试',description:'验证非阻断体验检查的确定性修复',version:'1.0.0'})
  const p=path.join(root,'index.html'),original=readFileSync(p,'utf8')
  writeFileSync(p,original.replace(/<meta name="viewport"[^>]+>/,'<!-- <meta name="viewport" content="viewport-fit=cover"> -->'))
  applyMobileViewportFixes(root,verifyMiniAppDirectory(root))
  expect(verifyMiniAppDirectory(root).warnings.some(v=>v.code==='mobile_viewport_missing')).toBe(false)
  expect(readFileSync(p,'utf8')).toContain('<!-- <meta name="viewport" content="viewport-fit=cover"> -->')
  writeFileSync(p,original.replace('viewport-fit=cover','viewport-fit=contain'))
  applyMobileViewportFixes(root,verifyMiniAppDirectory(root));expect(readFileSync(p,'utf8')).not.toContain('viewport-fit=contain')
  const manifest=JSON.parse(readFileSync(path.join(root,'manifest.json'),'utf8'));manifest.display={pull_to_refresh:true,immersive:true};writeFileSync(path.join(root,'manifest.json'),JSON.stringify(manifest))
  writeFileSync(path.join(root,'assets/app.js'),readFileSync(path.join(root,'assets/app.js'),'utf8')+'\nwindow.confirm("继续？");')
  const report=verifyMiniAppDirectory(root);expect(report.ok).toBe(true)
  expect(report.warnings.map(v=>v.code)).toEqual(expect.arrayContaining(['mobile_pull_refresh_ignored','mobile_native_dialog_recommended']))
 }finally{rmSync(root,{recursive:true,force:true})}
})

it('settles lifecycle cancellation and timeout exactly once, then accepts a fresh dialog', async()=>{
 const ui=boot();const pending=ui.pickOption({options:[{id:'a',label:'A'}]})
 ui.cancelPending();ui.cancelPending();await expect(pending).resolves.toEqual({cancelled:true})
 expect(document.querySelector('[role=dialog]')).toBeNull()
 vi.useFakeTimers()
 try{const timed=ui.confirm({title:'超时取消'});await vi.advanceTimersByTimeAsync(600_000);await expect(timed).resolves.toEqual({confirmed:false})}finally{vi.useRealTimers()}
 const again=ui.confirm({title:'重新打开'});document.querySelector<HTMLButtonElement>('.arkme-ui-sheet button')!.click();await expect(again).resolves.toEqual({confirmed:true})
})

it('respects explicit Blueprint UI Kit opt-out without dropping compatibility helpers',()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'miniapp-ui-none-'))
 try{writeMiniAppBlueprint(root,{blueprint:'arcade-game',name:'自定义游戏',description:'作者自定义样式并保留跨版本面板支持',version:'1.0.0',uiKit:'none'})
 const html=readFileSync(path.join(root,'index.html'),'utf8');expect(html).not.toContain('arkme-ui.css');expect(html).toContain('arkme-ui.js');expect(verifyMiniAppDirectory(root).ok).toBe(true)
 }finally{rmSync(root,{recursive:true,force:true})}
})
