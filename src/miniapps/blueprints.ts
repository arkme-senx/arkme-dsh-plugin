// PARITY_SPEC: docs/feature-parity/miniapp-native-ui.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
// PARITY_SPEC: docs/feature-parity/arko-activity-ledger.md (跨端对齐必读：6 套蓝图默认接入 activity:write + activity_spec + mp.activity.*)
// PARITY_SPEC: docs/feature-parity/miniapp-desktop-responsive.md (跨端对齐必读：看板/账本/AI工具蓝图默认宽屏自适应)
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ARKME_UI_CSS, ARKME_UI_SCRIPT } from './native-ui.generated.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from './template.js'
import type { MiniAppActivitySpecDeclaration, MiniAppPermissionDeclaration } from './types.js'

export const MINIAPP_BLUEPRINTS = ['habit-tracker', 'ledger-list', 'insight-dashboard', 'ai-utility', 'arcade-game', 'party-room'] as const
export type MiniAppBlueprint = typeof MINIAPP_BLUEPRINTS[number]

const BLUEPRINT_ACTIVITY_SPECS: Record<MiniAppBlueprint, MiniAppActivitySpecDeclaration> = {
  'habit-tracker': {
    spec_version: 1,
    mode: 'semantic',
    activities: [
      { kind: 'habit.checkin', label: '习惯打卡' },
    ],
    actions: [
      { kind: 'habit.checkin.committed', label: '完成今日打卡', activity_kind: 'habit.checkin' },
      { kind: 'habit.reminder.updated', label: '调整提醒时间', activity_kind: 'habit.checkin' },
    ],
    metric_agg: { total_days: 'last' },
  },
  'ledger-list': {
    spec_version: 1,
    mode: 'semantic',
    activities: [
      { kind: 'ledger.entry', label: '账目记录' },
    ],
    actions: [
      { kind: 'ledger.entry.added', label: '新增账目条目', activity_kind: 'ledger.entry' },
      { kind: 'ledger.entry.deleted', label: '删除账目条目', activity_kind: 'ledger.entry' },
    ],
    metric_agg: { amount: 'delta_sum', total_entries: 'last' },
  },
  'insight-dashboard': {
    spec_version: 1,
    mode: 'semantic',
    activities: [
      { kind: 'insight.view', label: '查看统计洞察' },
    ],
    actions: [
      { kind: 'insight.summary.refreshed', label: '刷新统计摘要', activity_kind: 'insight.view' },
    ],
    metric_agg: { days: 'last', record_count: 'last' },
  },
  'ai-utility': {
    spec_version: 1,
    mode: 'semantic',
    activities: [
      { kind: 'ai.task', label: 'AI 整理任务' },
    ],
    actions: [
      { kind: 'ai.task.completed', label: 'AI 行动清单生成完成', activity_kind: 'ai.task' },
    ],
    metric_agg: { input_chars: 'delta_sum', output_chars: 'delta_sum' },
  },
  'arcade-game': {
    spec_version: 1,
    mode: 'semantic',
    activities: [
      { kind: 'game.round', label: '一局点亮方块' },
    ],
    actions: [
      { kind: 'game.move.resolved', label: '点击翻转格子', activity_kind: 'game.round' },
    ],
    metric_agg: { steps: 'max', lit_count: 'last' },
  },
  'party-room': {
    spec_version: 1,
    mode: 'semantic',
    activities: [
      { kind: 'room.match', label: '房间对局活动' },
    ],
    actions: [
      { kind: 'room.self.joined', label: '本人创建或入座房间', activity_kind: 'room.match' },
      { kind: 'room.self.ready', label: '本人切换准备状态', activity_kind: 'room.match' },
    ],
    metric_agg: { self_seat: 'last' },
  },
}

const BLUEPRINT_ACTIVITY_REASONS: Record<MiniAppBlueprint, string> = {
  'habit-tracker': '记录你的每日习惯打卡与提醒设置（仅本人与私密 Arko 可见）',
  'ledger-list': '记录你的收支条目增删活动（仅本人与私密 Arko 可见）',
  'insight-dashboard': '记录你的统计洞察查看与刷新活动（仅本人与私密 Arko 可见）',
  'ai-utility': '记录你的 AI 整理任务执行结果（仅本人与私密 Arko 可见）',
  'arcade-game': '记录你的对局过程、步数与通关成绩（仅本人与私密 Arko 可见）',
  'party-room': '仅记录你本人在房间中的开房、入座与准备动作（不含他人隐私）',
}

const programs: Record<MiniAppBlueprint, string> = {
  'habit-tracker': `
let state = { days: [], time: '09:00' };
const res = await mp.local.get({keys:['habit']}); if(res.items.habit){const saved=JSON.parse(res.items.habit);if(!Array.isArray(saved.days)||typeof saved.time!=='string')throw new Error('本机存档格式异常，请保留数据后重试');state=saved;}
async function trackHabit(actionKind, summary, metrics){
  if(!mp||!mp.activity)return;
  try{
    const begun=mp.activity.begin?await mp.activity.begin({kind:'habit.checkin',summary}):null;
    const aid=begun&&begun.activity_id?begun.activity_id:undefined;
    if(mp.activity.emit)await mp.activity.emit({...(aid?{activity_id:aid}:{}),kind:actionKind,summary,metrics});
    if(aid&&mp.activity.end)await mp.activity.end({activity_id:aid,status:'completed',summary,metrics});
  }catch{}
}
function render(){
  area.replaceChildren();
  const today = new Date().toLocaleDateString(), done=state.days.includes(today);
  text('今日进度', 'arkme-title'); text(done?'今天已完成，继续保持':'从今天的一次行动开始', 'arkme-caption');
  action(done?'今日已打卡':'完成打卡', async()=>{ if(done)return; const next={...state,days:[...state.days,today]}; await mp.local.set({items:{habit:JSON.stringify(next)}}); state=next; await trackHabit('habit.checkin.committed','完成今日习惯打卡（累计 '+next.days.length+' 天）',{total_days:next.days.length,reminder_time:next.time}); await haptic(); render(); });
  action('提醒时间：'+state.time, async()=>{const r=await ui.pickTime({title:'提醒时间',value:state.time,minute_interval:5}); if(!r.cancelled){const next={...state,time:r.value};await mp.local.set({items:{habit:JSON.stringify(next)}});state=next;await trackHabit('habit.reminder.updated','更新提醒时间为 '+next.time,{total_days:next.days.length,reminder_time:next.time});render();}},true);
  text('时间保存在本机；此模板没有开启通知推送。','arkme-caption');
} render();`,
  'ledger-list': `
let entries=[];const r=await mp.local.get({keys:['ledger']});if(r.items.ledger){entries=JSON.parse(r.items.ledger);if(!Array.isArray(entries))throw new Error('本机存档格式异常，请保留数据后重试');}
const split=document.createElement('div');split.className='arkme-split';
const formPane=document.createElement('section');formPane.className='arkme-card arkme-stack';
const listPane=document.createElement('section');listPane.className='arkme-stack';
split.append(formPane,listPane);area.append(split);
const heading=document.createElement('div');heading.className='arkme-title';heading.textContent='新增收支';formPane.append(heading);
const label=document.createElement('input');label.className='arkme-input';label.placeholder='条目名称';label.setAttribute('aria-label','条目名称');formPane.append(label);
const amount=document.createElement('input');amount.className='arkme-input';amount.placeholder='金额（元）';amount.setAttribute('aria-label','金额（元）');amount.type='number';amount.min='0';amount.step='0.01';formPane.append(amount);
const list=document.createElement('div');list.className='arkme-stack';listPane.append(list);
async function trackLedger(actionKind, summary, metrics){
  if(!mp||!mp.activity)return;
  try{
    const begun=mp.activity.begin?await mp.activity.begin({kind:'ledger.entry',summary}):null;
    const aid=begun&&begun.activity_id?begun.activity_id:undefined;
    if(mp.activity.emit)await mp.activity.emit({...(aid?{activity_id:aid}:{}),kind:actionKind,summary,metrics});
    if(aid&&mp.activity.end)await mp.activity.end({activity_id:aid,status:'completed',summary,metrics});
  }catch{}
}
async function save(next){await mp.local.set({items:{ledger:JSON.stringify(next)}});entries=next;render();}
function render(){list.replaceChildren();if(!entries.length){const e=document.createElement('p');e.className='arkme-empty';e.textContent='还没有条目，添加第一笔记录';list.append(e);}
entries.forEach(item=>{const row=document.createElement('div');row.className='arkme-row';const t=document.createElement('span');t.textContent=item.label+' · ¥'+item.amount.toFixed(2);row.append(t);const b=document.createElement('button');b.className='arkme-button arkme-button-secondary';b.textContent='删除';b.onclick=()=>run(async()=>{const r=await ui.confirm({title:'删除条目？',message:item.label,destructive:true});if(r.confirmed){const next=entries.filter(v=>v.id!==item.id);await save(next);await trackLedger('ledger.entry.deleted','删除账目「'+item.label+'」¥'+item.amount.toFixed(2),{amount:item.amount,total_entries:next.length});}});row.append(b);list.append(row);});}
const addBtn=action('添加条目',async()=>{const n=Number(amount.value);if(!label.value.trim()||!amount.value||!Number.isFinite(n)||n<0)throw new Error('请填写名称和有效金额');const entry={id:String(Date.now())+'-'+Math.random().toString(16).slice(2),label:label.value.trim(),amount:Math.round(n*100)/100};const next=[...entries,entry];await save(next);await trackLedger('ledger.entry.added','新增账目「'+entry.label+'」¥'+entry.amount.toFixed(2),{amount:entry.amount,total_entries:next.length});label.value='';amount.value='';await haptic();});formPane.append(addBtn);render();`,
  'insight-dashboard': `
const bar=document.createElement('div');bar.className='arkme-toolbar';
const barTitle=document.createElement('div');barTitle.className='arkme-title';barTitle.textContent='统计洞察';bar.append(barTitle);
area.append(bar);
const syncHint=text('','arkme-caption');
const status=text('正在读取你的统计…','arkme-skeleton');
const metricDefs=[['记录天数','days','天'],['记录数量','record_count','条'],['累计字数','words_count','字'],['记录时长','record_min','分钟']];
function renderMetrics(r, hint){
  const next=document.createDocumentFragment();
  metricDefs.forEach(([label,key,unit])=>{const card=document.createElement('div');card.className='arkme-card';card.textContent=label+' · '+r[key].toLocaleString()+' '+unit;next.append(card);});
  status.className='arkme-kpi-grid';status.replaceChildren(next);status.dataset.loaded='true';
  syncHint.textContent=hint||'';
}
async function trackInsight(r){
  if(!mp||!mp.activity)return;
  const summary='查看统计洞察：'+r.days+' 天 · '+r.record_count+' 条';
  const metrics={days:r.days,record_count:r.record_count,words_count:r.words_count,record_min:r.record_min};
  try{
    const begun=mp.activity.begin?await mp.activity.begin({kind:'insight.view',summary}):null;
    const aid=begun&&begun.activity_id?begun.activity_id:undefined;
    if(mp.activity.emit)await mp.activity.emit({...(aid?{activity_id:aid}:{}),kind:'insight.summary.refreshed',summary,metrics});
    if(aid&&mp.activity.end)await mp.activity.end({activity_id:aid,status:'completed',summary,metrics:{days:r.days,record_count:r.record_count}});
  }catch{}
}
async function fetchSummary(){
  if(!mp.data||!mp.data.stats||typeof mp.data.stats.summary!=='function')throw new Error('当前宿主尚不支持统计聚合，请在支持此能力的手机端打开');
  const r=await mp.data.stats.summary({});
  if(!r||metricDefs.some(([,key])=>typeof r[key]!=='number'||!Number.isFinite(r[key])||r[key]<0))throw new Error('统计服务返回格式不完整，请稍后重试');
  return r;
}
async function load(){status.setAttribute('aria-busy','true');try{
  if(ui&&typeof ui.swr==='function'){
    const res=await ui.swr('insight_summary_v1',fetchSummary,{boot:true,ttlMs:86400000,onCached:(cached)=>renderMetrics(cached,'已展示上次快照，后台更新中…'),onFresh:(fresh)=>renderMetrics(fresh,'刚刚更新')});
    if(!res.stale)await trackInsight(res.data);else syncHint.textContent='当前展示上次缓存快照（'+(res.error&&res.error.message?res.error.message:'离线或网络波动')+'）';
  }else{
    const r=await fetchSummary();renderMetrics(r,'刚刚更新');await trackInsight(r);
  }
}catch(e){if(!status.dataset.loaded){status.className='arkme-empty';status.textContent='统计暂时不可用，请重试';}throw e;}finally{status.setAttribute('aria-busy','false');}}
const refreshBtn=action('刷新统计',load,true);bar.append(refreshBtn);await load();`,
  'ai-utility': `
const split=document.createElement('div');split.className='arkme-split-equal';
const inputPane=document.createElement('section');inputPane.className='arkme-card arkme-stack';
const outputPane=document.createElement('section');outputPane.className='arkme-stack';
split.append(inputPane,outputPane);area.append(split);
const tip=document.createElement('div');tip.className='arkme-caption';tip.textContent='把想法整理成清晰的行动清单';inputPane.append(tip);
const prompt=document.createElement('textarea');prompt.className='arkme-input';prompt.rows=6;prompt.placeholder='输入你想整理的内容';prompt.setAttribute('aria-label','待整理内容');inputPane.append(prompt);
const output=document.createElement('div');output.className='arkme-empty';output.textContent='整理结果会显示在这里';output.setAttribute('data-selectable','');outputPane.append(output);
const submitBtn=action('整理为行动清单',async()=>{
  const rawInput=prompt.value.trim();
  if(!rawInput)throw new Error('请先输入内容');
  output.className='arkme-skeleton';output.textContent='正在整理…';
  const startedAt=Date.now();
  let aid=undefined;
  if(mp&&mp.activity&&mp.activity.begin){try{const b=await mp.activity.begin({kind:'ai.task',summary:'AI 整理行动清单'});if(b&&b.activity_id)aid=b.activity_id;}catch{}}
  try{
    const r=await mp.ai.complete({slot:'text.fast',prompt:'请将以下内容整理成简明行动清单：'+prompt.value});
    const outText=typeof r.text==='string'?r.text:(r.content||'模型未返回文本，请重试');
    output.className='arkme-card';output.textContent=outText;
    const elapsed=Math.max(0,Date.now()-startedAt);
    const metrics={slot:'text.fast',input_chars:rawInput.length,output_chars:outText.length};
    if(mp&&mp.activity){try{
      if(mp.activity.emit)await mp.activity.emit({...(aid?{activity_id:aid}:{}),kind:'ai.task.completed',summary:'完成行动清单整理',duration_ms:elapsed,metrics});
      if(aid&&mp.activity.end)await mp.activity.end({activity_id:aid,status:'completed',summary:'完成行动清单整理',duration_ms:elapsed,metrics});
    }catch{}}
  }catch(e){
    output.className='arkme-empty';output.textContent='整理失败，输入内容已保留';
    if(aid&&mp&&mp.activity&&mp.activity.end){try{await mp.activity.end({activity_id:aid,status:'failed',summary:'AI 整理任务失败',duration_ms:Math.max(0,Date.now()-startedAt)});}catch{}}
    throw e;
  }
});inputPane.append(submitBtn);`,
  'arcade-game': `
text('点亮方块','arkme-title');text('点击方块切换自己和相邻格子，让所有方块亮起。','arkme-caption');
const grid=document.createElement('div');grid.style.cssText='display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:24px';area.append(grid);let board=[1,0,1,0,0,0,1,0,1],steps=0,roundId=null,roundStart=0,roundIndex=0;const score=text('0 步','arkme-caption');
async function ensureRound(){
  if(roundId||!mp||!mp.activity||!mp.activity.begin)return;
  roundIndex++;roundStart=Date.now();
  try{const r=await mp.activity.begin({kind:'game.round',summary:'第 '+roundIndex+' 局点亮方块'});if(r&&r.activity_id)roundId=r.activity_id;}catch{}
}
function render(){grid.replaceChildren();board.forEach((v,i)=>{const b=document.createElement('button');b.className='arkme-button';b.setAttribute('aria-label','格子'+(i+1)+(v?'已亮':'未亮'));b.style.cssText='min-height:80px;background:'+ (v?'var(--arkme-accent,#356ae6)':'var(--arkme-border,#ddd)');b.textContent=v?'亮':'暗';b.setAttribute('aria-label','第'+(i+1)+'格'+(v?'亮':'暗'));b.onclick=()=>run(async()=>{
  await ensureRound();
  [i,i%3>0?i-1:-1,i%3<2?i+1:-1,i-3,i+3].forEach(j=>{if(j>=0&&j<9)board[j]=1-board[j];});
  steps++;
  const lit=board.filter(Boolean).length,won=board.every(Boolean);
  score.textContent=won?'完成！用了 '+steps+' 步':steps+' 步';
  if(mp&&mp.activity){try{
    if(mp.activity.emit)await mp.activity.emit({...(roundId?{activity_id:roundId}:{}),action_key:'r'+roundIndex+':step:'+steps,kind:'game.move.resolved',summary:'第 '+steps+' 步点击第 '+(i+1)+' 格，已亮 '+lit+'/9',metrics:{cell_index:i+1,step:steps,lit_count:lit,won}});
    if(won&&roundId&&mp.activity.end){const finishedId=roundId;roundId=null;await mp.activity.end({activity_id:finishedId,status:'completed',summary:'点亮全部方块！共 '+steps+' 步',duration_ms:Math.max(0,Date.now()-roundStart),metrics:{steps,lit_count:lit,won:true}});}
  }catch{}}
  render();await haptic();
});grid.append(b);});}
action('重新开始',async()=>{
  if(roundId&&steps>0&&mp&&mp.activity&&mp.activity.end){const abandonedId=roundId;roundId=null;try{await mp.activity.end({activity_id:abandonedId,status:'abandoned',summary:'重开对局（已走 '+steps+' 步）',duration_ms:Math.max(0,Date.now()-roundStart),metrics:{steps,lit_count:board.filter(Boolean).length,won:false}});}catch{}}
  board=[1,0,1,0,0,0,1,0,1];steps=0;roundId=null;score.textContent='0 步';render();
},true);render();`,
  'party-room': `
const status=text('正在连接房间…','arkme-caption'),seats=document.createElement('div');seats.className='arkme-card';area.append(seats);let snapshot=null,matchId=null,matchStart=0;
async function ensureRoomMatch(summary){
  if(matchId||!mp||!mp.activity||!mp.activity.begin)return;
  matchStart=Date.now();
  try{const r=await mp.activity.begin({kind:'room.match',summary});if(r&&r.activity_id)matchId=r.activity_id;}catch{}
}
async function emitOwnerRoomAction(actionKind, summary, metrics){
  if(!mp||!mp.activity)return;
  await ensureRoomMatch(summary);
  try{if(mp.activity.emit)await mp.activity.emit({...(matchId?{activity_id:matchId}:{}),kind:actionKind,summary,metrics});}catch{}
}
async function endRoomMatchIfFinished(room){
  if(!room||room.status!=='finished'||!matchId||!mp||!mp.activity||!mp.activity.end)return;
  const finishedId=matchId;matchId=null;
  const self=Array.isArray(room.seats)?room.seats.find(v=>v.is_self):null;
  const selfSeat=typeof room.my_seat_index==='number'?room.my_seat_index:(self?self.seat_index:-1);
  try{await mp.activity.end({activity_id:finishedId,status:'completed',summary:'完成房间对局',duration_ms:Math.max(0,Date.now()-matchStart),metrics:{self_seat:selfSeat,room_status:'finished'}});}catch{}
}
function render(room){snapshot=room;status.textContent=({waiting:'等待伙伴',playing:'进行中',finished:'已结束',archived:'已归档'})[room.status]||'房间已连接';seats.replaceChildren();room.seats.forEach(seat=>{const row=document.createElement('div');row.className='arkme-row';row.textContent=(seat.label||('座位 '+(seat.seat_index+1)))+' · '+(seat.occupied?(seat.display_name||'伙伴')+(seat.ready?' · 已准备':' · 未准备'):'等待加入');seats.append(row);});void endRoomMatchIfFinished(room);}
async function load(){if(!mp.room)throw new Error('请在支持多人房间的客户端打开');const context=await mp.room.getContext();if(!context.in_room){status.textContent='创建房间后邀请伙伴加入';return;}render(await mp.room.getSnapshot());}
action('创建房间',async()=>{const r=await mp.room.createOpenRoom({});render(r.room);const self=Array.isArray(r.room.seats)?r.room.seats.find(v=>v.is_self):null;const selfSeat=typeof r.room.my_seat_index==='number'?r.room.my_seat_index:(self?self.seat_index:-1);await emitOwnerRoomAction('room.self.joined','本人创建多人房间',{action:'create_room',self_seat:selfSeat,max_seats:typeof r.room.max_seats==='number'?r.room.max_seats:2});});
action('加入空座',async()=>{if(!snapshot)throw new Error('请先创建或打开房间');const room=await mp.room.claimSeat({expected_room_version:snapshot.room_version});render(room);const self=Array.isArray(room.seats)?room.seats.find(v=>v.is_self):null;const selfSeat=typeof room.my_seat_index==='number'?room.my_seat_index:(self?self.seat_index:-1);await emitOwnerRoomAction('room.self.joined','本人加入房间座位',{action:'claim_seat',self_seat:selfSeat});},true);
action('准备 / 取消准备',async()=>{if(!snapshot)throw new Error('请先进入房间');const self=snapshot.seats.find(v=>v.is_self);if(!self)throw new Error('请先加入空座');const nextReady=!self.ready;const room=await mp.room.setReady({ready:nextReady,expected_room_version:snapshot.room_version});render(room);await emitOwnerRoomAction('room.self.ready',nextReady?'本人已准备':'本人取消准备',{ready:nextReady,self_seat:self.seat_index});});
action('刷新房间',load,true);mp.onEvent('room.changed',()=>run(load));await load();`,
}

export function generateMiniAppBlueprintFiles(options: { blueprint: MiniAppBlueprint; name: string; description: string; version: string; uiKit?: 'none' | 'arkme-v1' }): Record<string, string | Buffer> {
  if (!MINIAPP_BLUEPRINTS.includes(options.blueprint)) throw new Error(`不支持的 blueprint: ${options.blueprint}`)
  const kind = options.blueprint
  const uiKit = options.uiKit ?? 'arkme-v1'
  const basePermissions: MiniAppPermissionDeclaration[] = kind === 'insight-dashboard'
    ? [{ scope: 'record:read', required: true, default_range: 'all', reason: '读取非私密记录的统计洞察' }]
    : kind === 'ai-utility'
      ? [{ scope: 'ai:complete', required: true, default_range: 'all', reason: '按你的输入生成行动清单' }]
      : kind === 'party-room'
        ? [{ scope: 'room:session', required: true, default_range: 'room', reason: '加入房间并同步双方准备状态' }]
        : []
  const permissions: MiniAppPermissionDeclaration[] = [
    ...basePermissions,
    {
      scope: 'activity:write',
      required: false,
      default_range: 'all',
      reason: BLUEPRINT_ACTIVITY_REASONS[kind],
    },
  ]
  const isResponsiveBlueprint = kind === 'ledger-list' || kind === 'insight-dashboard' || kind === 'ai-utility'
  const manifest = {
    format: 'arkme-miniapp', format_version: kind === 'ai-utility' ? 2 : 1, name: options.name, version: options.version, description: options.description,
    min_bridge_version: '1.0.0', entry: 'index.html', icon: 'icon.png', age_rating: '4+',
    display: {
      ui_kit: uiKit,
      ...(isResponsiveBlueprint ? { layout: 'responsive' as const } : {}),
      ...(kind === 'insight-dashboard' ? { boot_cache: 'swr' as const } : {}),
      ...(kind === 'arcade-game' ? { immersive: true, disable_bounce: true, disable_selection: true } : {}),
    },
    ...(kind === 'ai-utility' ? { ai: { required_slots: ['text.fast'] } } : {}),
    ...(kind === 'party-room' ? { room: { min_seats: 2, max_seats: 2, allow_spectators: true, allow_open_invite: true } } : {}),
    permissions,
    activity_spec: BLUEPRINT_ACTIVITY_SPECS[kind],
    allowed_external_urls: [],
  }
  const mainClass = isResponsiveBlueprint ? 'arkme-page arkme-container arkme-stack' : 'arkme-page arkme-stack'
  return {
    'manifest.json': JSON.stringify(manifest, null, 2) + '\n',
    'icon.png': Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'),
    'index.html': '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' + (uiKit === 'arkme-v1' ? '<link rel="stylesheet" href="./assets/arkme-ui.css">' : '') + '<link rel="stylesheet" href="./assets/style.css"></head><body><main id="app" class="' + mainClass + '"></main><script src="./assets/arkme-ui.js"></script><script type="module" src="./assets/app.js"></script></body></html>',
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
