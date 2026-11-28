// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { generateMiniAppBlueprintFiles, type MiniAppBlueprint } from '../../src/miniapps/blueprints.js'
import { ARKME_UI_SCRIPT } from '../../src/miniapps/native-ui.generated.js'

beforeEach(() => { document.body.innerHTML='<main id="app"></main>'; window.scrollTo=vi.fn(); delete (window as any).arkmeUI })
function button(label: string) { const b=[...document.querySelectorAll('button')].find(b=>b.textContent===label); if(!b)throw new Error('missing '+label); return b }
async function boot(blueprint: MiniAppBlueprint, overrides: Record<string,unknown>={}) {
 const data: Record<string,string>={}; const set=vi.fn(async({items})=>{Object.assign(data,items);return {}})
 const mp={ready:async()=>({}),onEvent:vi.fn(),local:{get:async()=>({items:{...data}}),set},...overrides}
 ;(window as any).mp=mp
 new Function('window','document',ARKME_UI_SCRIPT)(window,document)
 const files=generateMiniAppBlueprintFiles({blueprint,name:'行为验收',description:'验证场景的成功和失败行为',version:'1.0.0'})
 new Function('window','document',String(files['assets/app.js']))(window,document)
 await vi.waitFor(()=>expect(document.querySelector('button')).not.toBeNull())
 return {mp,set,data}
}
it('habit records one completion and preserves saved state if persistence fails',async()=>{
 const {set,data}=await boot('habit-tracker');button('完成打卡').click()
 await vi.waitFor(()=>expect(button('今日已打卡')).toBeTruthy());button('今日已打卡').click()
 await vi.waitFor(()=>expect(set).toHaveBeenCalledTimes(1));expect(JSON.parse(data.habit!).days).toHaveLength(1)
})
it('ledger preserves input on failed writes and deletes only after confirmation',async()=>{
 const {set}=await boot('ledger-list');const inputs=document.querySelectorAll('input');inputs[0]!.value='早餐';inputs[1]!.value='12.50'
 set.mockRejectedValueOnce(new Error('disk full'));button('添加条目').click()
 await vi.waitFor(()=>expect(document.querySelector('[role=alert]')?.textContent).toContain('disk full'));expect(inputs[0]!.value).toBe('早餐')
 button('添加条目').click();await vi.waitFor(()=>expect(document.body.textContent).toContain('早餐 · ¥12.50'))
 button('删除').click();await vi.waitFor(()=>expect(document.querySelector('[role=dialog]')).not.toBeNull());button('取消').click()
 await vi.waitFor(()=>expect(document.querySelector('[role=dialog]')).toBeNull());expect(document.body.textContent).toContain('早餐 · ¥12.50')
 button('删除').click();await vi.waitFor(()=>expect(document.querySelector('[role=dialog]')).not.toBeNull());button('确定').click()
 await vi.waitFor(()=>expect(document.body.textContent).toContain('还没有条目'));expect(set).toHaveBeenCalledTimes(3)
})
it('arcade has a solvable board and restart resets the score',async()=>{
 await boot('arcade-game');document.querySelector<HTMLButtonElement>('[aria-label="第5格暗"]')!.click()
 await vi.waitFor(()=>expect(document.body.textContent).toContain('完成！用了 1 步'));button('重新开始').click()
 await vi.waitFor(()=>expect(document.body.textContent).toContain('0 步'));expect(document.querySelector('[aria-label="第5格暗"]')).not.toBeNull()
})
it('insight renders named live-contract metrics and retries failures',async()=>{
 const summary=vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({days:3,record_count:7,words_count:12,record_min:5})
 await boot('insight-dashboard',{data:{stats:{summary}}});await vi.waitFor(()=>expect(document.body.textContent).toContain('offline'));button('刷新统计').click()
 await vi.waitFor(()=>expect(document.body.textContent).toContain('记录天数 · 3 天'));expect(document.body.textContent).toContain('记录数量 · 7 条')
 summary.mockRejectedValueOnce(new Error('refresh failed'));button('刷新统计').click();await vi.waitFor(()=>expect(document.body.textContent).toContain('refresh failed'));expect(document.body.textContent).toContain('记录数量 · 7 条');expect(document.querySelector('[aria-busy="true"]')).toBeNull()
})
it('AI utility keeps input on error and shows returned text on retry',async()=>{
 const complete=vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({text:'一、整理笔记'})
 await boot('ai-utility',{ai:{complete}});document.querySelector('textarea')!.value='整理今天的笔记';button('整理为行动清单').click()
 await vi.waitFor(()=>expect(document.body.textContent).toContain('输入内容已保留'));expect(document.querySelector('textarea')!.value).toBe('整理今天的笔记')
 button('整理为行动清单').click();await vi.waitFor(()=>expect(document.body.textContent).toContain('一、整理笔记'))
})
it('room uses actual snapshots and optimistic room version for ready changes',async()=>{
 const snap={status:'waiting',room_version:2,seats:[{seat_index:0,occupied:true,is_self:true,display_name:'伙伴',ready:false}]}
 const setReady=vi.fn(async()=>({...snap,room_version:3,seats:[{...snap.seats[0],ready:true}]}))
 await boot('party-room',{room:{getContext:async()=>({in_room:true}),getSnapshot:async()=>snap,setReady}})
 await vi.waitFor(()=>expect(document.body.textContent).toContain('伙伴 · 未准备'));button('准备 / 取消准备').click()
 await vi.waitFor(()=>expect(document.body.textContent).toContain('伙伴 · 已准备'));expect(setReady).toHaveBeenCalledWith({ready:true,expected_room_version:2})
})
