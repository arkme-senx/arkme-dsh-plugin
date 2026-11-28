// PARITY_SPEC: docs/feature-parity/miniapp-native-ui.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ARKME_UI_CSS, ARKME_UI_SCRIPT } from './native-ui.generated.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from './template.js'

export const MINIAPP_BLUEPRINTS = ['habit-tracker', 'ledger-list', 'insight-dashboard', 'ai-utility', 'arcade-game', 'party-room'] as const
export type MiniAppBlueprint = typeof MINIAPP_BLUEPRINTS[number]

const programs: Record<MiniAppBlueprint, string> = {
  'habit-tracker': `
let state = { days: [], time: '09:00' };
const res = await mp.local.get({keys:['habit']}); if(res.items.habit){const saved=JSON.parse(res.items.habit);if(!Array.isArray(saved.days)||typeof saved.time!=='string')throw new Error('本机存档格式异常，请保留数据后重试');state=saved;}
function render(){
  area.replaceChildren();
  const today = new Date().toLocaleDateString(), done=state.days.includes(today);
  text('今日进度', 'arkme-title'); text(done?'今天已完成，继续保持':'从今天的一次行动开始', 'arkme-caption');
  action(done?'今日已打卡':'完成打卡', async()=>{ if(done)return; const next={...state,days:[...state.days,today]}; await mp.local.set({items:{habit:JSON.stringify(next)}}); state=next; await haptic(); render(); });
  action('提醒时间：'+state.time, async()=>{const r=await ui.pickTime({title:'提醒时间',value:state.time,minute_interval:5}); if(!r.cancelled){const next={...state,time:r.value};await mp.local.set({items:{habit:JSON.stringify(next)}});state=next;render();}},true);
  text('时间保存在本机；此模板没有开启通知推送。','arkme-caption');
} render();`,
  'ledger-list': `
let entries=[];const r=await mp.local.get({keys:['ledger']});if(r.items.ledger){entries=JSON.parse(r.items.ledger);if(!Array.isArray(entries))throw new Error('本机存档格式异常，请保留数据后重试');}
const label=input('条目名称'), amount=input('金额（元）'); amount.type='number';amount.min='0';amount.step='0.01';
const list=document.createElement('div');area.append(list);
async function save(next){await mp.local.set({items:{ledger:JSON.stringify(next)}});entries=next;render();}
function render(){list.replaceChildren();if(!entries.length){const e=document.createElement('p');e.className='arkme-empty';e.textContent='还没有条目，添加第一笔记录';list.append(e);}
entries.forEach(item=>{const row=document.createElement('div');row.className='arkme-row';const t=document.createElement('span');t.textContent=item.label+' · ¥'+item.amount.toFixed(2);row.append(t);const b=document.createElement('button');b.className='arkme-button arkme-button-secondary';b.textContent='删除';b.onclick=()=>run(async()=>{const r=await ui.confirm({title:'删除条目？',message:item.label,destructive:true});if(r.confirmed){await save(entries.filter(v=>v.id!==item.id));}});row.append(b);list.append(row);});}
action('添加条目',async()=>{const n=Number(amount.value);if(!label.value.trim()||!amount.value||!Number.isFinite(n)||n<0)throw new Error('请填写名称和有效金额');await save([...entries,{id:String(Date.now())+'-'+Math.random().toString(16).slice(2),label:label.value.trim(),amount:Math.round(n*100)/100}]);label.value='';amount.value='';await haptic();});render();`,
  'insight-dashboard': `
const status=text('正在读取你的统计…','arkme-skeleton');
async function load(){status.setAttribute('aria-busy','true');try{if(!mp.data||!mp.data.stats||typeof mp.data.stats.summary!=='function')throw new Error('当前宿主尚不支持统计聚合，请在支持此能力的手机端打开');const r=await mp.data.stats.summary({}),metrics=[['记录天数','days','天'],['记录数量','record_count','条'],['累计字数','words_count','字'],['记录时长','record_min','分钟']];if(!r||metrics.some(([,key])=>typeof r[key]!=='number'||!Number.isFinite(r[key])||r[key]<0))throw new Error('统计服务返回格式不完整，请稍后重试');const next=document.createDocumentFragment();metrics.forEach(([label,key,unit])=>{const row=document.createElement('div');row.className='arkme-row';row.textContent=label+' · '+r[key].toLocaleString()+' '+unit;next.append(row);});status.className='arkme-card';status.replaceChildren(next);status.dataset.loaded='true';}catch(e){if(!status.dataset.loaded){status.className='arkme-empty';status.textContent='统计暂时不可用，请重试';}throw e;}finally{status.setAttribute('aria-busy','false');}}
action('刷新统计',load,true);await load();`,
  'ai-utility': `
text('把想法整理成清晰的行动清单','arkme-caption');
const prompt=document.createElement('textarea');prompt.className='arkme-input';prompt.placeholder='输入你想整理的内容';prompt.setAttribute('aria-label','待整理内容');area.append(prompt);
const output=text('整理结果会显示在这里','arkme-empty');output.setAttribute('data-selectable','');
action('整理为行动清单',async()=>{if(!prompt.value.trim())throw new Error('请先输入内容');output.className='arkme-skeleton';output.textContent='正在整理…';try{const r=await mp.ai.complete({slot:'text.fast',prompt:'请将以下内容整理成简明行动清单：'+prompt.value});output.className='arkme-card';output.textContent=typeof r.text==='string'?r.text:(r.content||'模型未返回文本，请重试');}catch(e){output.className='arkme-empty';output.textContent='整理失败，输入内容已保留';throw e;}});`,
  'arcade-game': `
text('点亮方块','arkme-title');text('点击方块切换自己和相邻格子，让所有方块亮起。','arkme-caption');
const grid=document.createElement('div');grid.style.cssText='display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:24px';area.append(grid);let board=[1,0,1,0,0,0,1,0,1],steps=0;const score=text('0 步','arkme-caption');
function render(){grid.replaceChildren();board.forEach((v,i)=>{const b=document.createElement('button');b.className='arkme-button';b.setAttribute('aria-label','格子'+(i+1)+(v?'已亮':'未亮'));b.style.cssText='min-height:80px;background:'+ (v?'var(--arkme-accent,#356ae6)':'var(--arkme-border,#ddd)');b.textContent=v?'亮':'暗';b.setAttribute('aria-label','第'+(i+1)+'格'+(v?'亮':'暗'));b.onclick=()=>run(async()=>{[i,i%3>0?i-1:-1,i%3<2?i+1:-1,i-3,i+3].forEach(j=>{if(j>=0&&j<9)board[j]=1-board[j];});steps++;score.textContent=board.every(Boolean)?'完成！用了 '+steps+' 步':steps+' 步';render();await haptic();});grid.append(b);});}
action('重新开始',async()=>{board=[1,0,1,0,0,0,1,0,1];steps=0;score.textContent='0 步';render();},true);render();`,
  'party-room': `
const status=text('正在连接房间…','arkme-caption'),seats=document.createElement('div');seats.className='arkme-card';area.append(seats);let snapshot=null;
function render(room){snapshot=room;status.textContent=({waiting:'等待伙伴',playing:'进行中',finished:'已结束',archived:'已归档'})[room.status]||'房间已连接';seats.replaceChildren();room.seats.forEach(seat=>{const row=document.createElement('div');row.className='arkme-row';row.textContent=(seat.label||('座位 '+(seat.seat_index+1)))+' · '+(seat.occupied?(seat.display_name||'伙伴')+(seat.ready?' · 已准备':' · 未准备'):'等待加入');seats.append(row);});}
async function load(){if(!mp.room)throw new Error('请在支持多人房间的客户端打开');const context=await mp.room.getContext();if(!context.in_room){status.textContent='创建房间后邀请伙伴加入';return;}render(await mp.room.getSnapshot());}
action('创建房间',async()=>{const r=await mp.room.createOpenRoom({});render(r.room);});
action('加入空座',async()=>{if(!snapshot)throw new Error('请先创建或打开房间');render(await mp.room.claimSeat({expected_room_version:snapshot.room_version}));},true);
action('准备 / 取消准备',async()=>{if(!snapshot)throw new Error('请先进入房间');const self=snapshot.seats.find(v=>v.is_self);if(!self)throw new Error('请先加入空座');render(await mp.room.setReady({ready:!self.ready,expected_room_version:snapshot.room_version}));});
action('刷新房间',load,true);mp.onEvent('room.changed',()=>run(load));await load();`,
}

export function generateMiniAppBlueprintFiles(options: { blueprint: MiniAppBlueprint; name: string; description: string; version: string; uiKit?: 'none' | 'arkme-v1' }): Record<string, string | Buffer> {
  if (!MINIAPP_BLUEPRINTS.includes(options.blueprint)) throw new Error(`不支持的 blueprint: ${options.blueprint}`)
  const kind = options.blueprint
  const uiKit = options.uiKit ?? 'arkme-v1'
  const permissions = kind === 'insight-dashboard' ? [{ scope: 'record:read', required: true, default_range: 'all', reason: '读取非私密记录的统计洞察' }]
    : kind === 'ai-utility' ? [{ scope: 'ai:complete', required: true, default_range: 'all', reason: '按你的输入生成行动清单' }]
    : kind === 'party-room' ? [{ scope: 'room:session', required: true, default_range: 'room', reason: '加入房间并同步双方准备状态' }] : []
  const manifest = {
    format: 'arkme-miniapp', format_version: kind === 'ai-utility' ? 2 : 1, name: options.name, version: options.version, description: options.description,
    min_bridge_version: '1.0.0', entry: 'index.html', icon: 'icon.png', age_rating: '4+',
    display: { ui_kit: uiKit, ...(kind === 'arcade-game' ? { immersive: true, disable_bounce: true, disable_selection: true } : {}) },
    ...(kind === 'ai-utility' ? { ai: { required_slots: ['text.fast'] } } : {}),
    ...(kind === 'party-room' ? { room: { min_seats: 2, max_seats: 2, allow_spectators: true, allow_open_invite: true } } : {}),
    permissions, allowed_external_urls: [],
  }
  return {
    'manifest.json': JSON.stringify(manifest, null, 2) + '\n',
    'icon.png': Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'),
    'index.html': '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' + (uiKit === 'arkme-v1' ? '<link rel="stylesheet" href="./assets/arkme-ui.css">' : '') + '<link rel="stylesheet" href="./assets/style.css"></head><body><main id="app" class="arkme-page arkme-stack"></main><script src="./assets/arkme-ui.js"></script><script type="module" src="./assets/app.js"></script></body></html>',
    ...(uiKit === 'arkme-v1' ? { 'assets/arkme-ui.css': ARKME_UI_CSS } : {}),
    'assets/arkme-ui.js': ARKME_UI_SCRIPT,
    'assets/style.css': 'pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}button,input,textarea{max-width:100%}\n',
    'assets/app.js': `const mp=window.mp,ui=window.arkmeUI,area=document.getElementById('app');
function showError(e){let box=document.getElementById('error');if(!box){box=document.createElement('div');box.id='error';box.className='arkme-error';box.setAttribute('role','alert');area.prepend(box);}box.textContent=(e.code?e.code+'：':'')+(e.message||String(e));}
let pendingTask=Promise.resolve();function run(fn){pendingTask=pendingTask.then(async()=>{try{const error=document.getElementById('error');if(error)error.remove();await fn();}catch(e){showError(e);}});return pendingTask;}
function text(value,cls){const n=document.createElement('div');n.textContent=value;n.className=cls||'';area.append(n);return n;}
function input(label){const n=document.createElement('input');n.className='arkme-input';n.placeholder=label;n.setAttribute('aria-label',label);area.append(n);return n;}
function action(label,fn,secondary){const n=document.createElement('button');n.type='button';n.className='arkme-button'+(secondary?' arkme-button-secondary':'');n.textContent=label;n.onclick=()=>{if(n.disabled)return;n.disabled=true;return run(async()=>{try{await fn();}finally{n.disabled=false;}});};area.append(n);return n;}
async function haptic(){try{if(mp.device&&mp.device.haptic)await mp.device.haptic({style:'light'});}catch{}}
run(async()=>{await mp.ready();${programs[kind]} });\n`,
  }
}

export function writeMiniAppBlueprint(target: string, options: Parameters<typeof generateMiniAppBlueprintFiles>[0] & { force?: boolean }): string[] {
  const files = generateMiniAppBlueprintFiles(options), conflicts = Object.keys(files).filter((rel) => existsSync(path.join(target, rel)))
  if (!options.force && conflicts.length) throw new Error(`拒绝覆盖已有文件：${conflicts.join(', ')}`)
  for (const [rel, content] of Object.entries(files)) { const file = path.join(target, rel); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, content) }
  return Object.keys(files)
}
