import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import {
 BackupDirectoryStore,
 backupDirectoryName,
 legacyBackupDirectoryName,
} from '../../src/services/backup-directory-store.js'
const item=(i:number)=>({record_uid:'r'+i,send_at:1000+i,title:'标题'+i,text:'完整正文🌏\n'.repeat(30),file_refs:[]})
it('rolls back the entire failed page, then commits a complete page without retaining partial rows',async()=>{
 const parent=await mkdtemp(join(tmpdir(),'backup batch ')),store=new BackupDirectoryStore(await realpath(parent),'test:11');
 try{await store.open(true);expect(()=>store.stagePage('job',[item(1),{...item(2),text:1n}],[])).toThrow();
 store.stagePage('job',[item(3)],[]);store.commit('job','all',{scope:'test:11',version:1,attachments:false,savedAtMillis:1});
 expect([...store.records(1)].map(r=>r.record_uid)).toEqual(['r3']);
 expect(()=>store.stagePage('job',Array.from({length:101},(_,i)=>item(i)),[])).toThrow();
 }finally{store.close();await rm(parent,{recursive:true,force:true})}
});
it('batches Markdown writes without changing bytes, order, count or digest',async()=>{
 const parent=await mkdtemp(join(tmpdir(),'backup output ')),store=new BackupDirectoryStore(await realpath(parent),'test:11');
 try{await store.open(true);const rows=Array.from({length:1000},(_,i)=>item(i));
 for(let i=0;i<rows.length;i+=100)store.stagePage('job',rows.slice(i,i+100),[]);
 const result=await store.writeReadable('job',2,0,Number.MAX_SAFE_INTEGER,'all');
 const expected=Buffer.from('# 即我备份\n\n'+rows.map(r=>`## ${new Date(r.send_at).toLocaleString()}\n\n${r.title}\n\n${r.text}\n\n\n`).join(''));
 expect((await readFile(result.path)).equals(expected)).toBe(true);expect(result.count).toBe(1000);expect(result.size).toBe(expected.length);expect(result.sha256).toBe(createHash('sha256').update(expected).digest('hex'));
 }finally{store.close();await rm(parent,{recursive:true,force:true})}
});
it('creates 即我数据备份 for prod and 即我数据备份-测试 for non-prod while validating account scope',async()=>{
 expect(backupDirectoryName('prod:42')).toBe('即我数据备份');
 expect(backupDirectoryName('test:11')).toBe('即我数据备份-测试');
 expect(legacyBackupDirectoryName('prod:42')).toBe('即我备份-prod-42');
 expect(legacyBackupDirectoryName('test:11')).toBe('即我备份-test-11');
 for(const bad of ['','prod','prod:../evil','prod:42/extra','test:11\\x','prod:42:extra']){
  expect(()=>backupDirectoryName(bad)).toThrow('备份账号标识无效');
  expect(()=>legacyBackupDirectoryName(bad)).toThrow('备份账号标识无效');
 }
 const parent=await mkdtemp(join(tmpdir(),'backup naming '));
 const canonicalParent=await realpath(parent);
 const prodStore=new BackupDirectoryStore(canonicalParent,'prod:42');
 const testStore=new BackupDirectoryStore(canonicalParent,'test:11');
 try{
  expect(await prodStore.open(false)).toBe(false);
  expect(await prodStore.open(true)).toBe(true);
  expect(prodStore.root).toBe(join(canonicalParent,'即我数据备份'));
  expect(await testStore.open(true)).toBe(true);
  expect(testStore.root).toBe(join(canonicalParent,'即我数据备份-测试'));
  expect((await readdir(canonicalParent)).sort()).toEqual(['即我数据备份','即我数据备份-测试']);
 }finally{
  prodStore.close();
  testStore.close();
  await rm(parent,{recursive:true,force:true});
 }
});
it('reuses existing legacy 即我备份-<env>-<uid> folders without creating duplicates and isolates sibling accounts',async()=>{
 const parent=await mkdtemp(join(tmpdir(),'backup legacy '));
 const canonicalParent=await realpath(parent);
 const legacyProd=join(canonicalParent,'即我备份-prod-42');
 const legacyTest=join(canonicalParent,'即我备份-test-11');
 await mkdir(legacyProd);
 await writeFile(join(legacyProd,'.arkme-backup.json'),JSON.stringify({schema:1,scope:'prod:42'}));
 await mkdir(legacyTest);
 await writeFile(join(legacyTest,'.arkme-backup.json'),JSON.stringify({schema:1,scope:'test:11'}));

 const prod42=new BackupDirectoryStore(canonicalParent,'prod:42');
 const test11=new BackupDirectoryStore(canonicalParent,'test:11');
 const prod99=new BackupDirectoryStore(canonicalParent,'prod:99');
 const prod77=new BackupDirectoryStore(canonicalParent,'prod:77');
 try{
  expect(await prod42.open(false)).toBe(true);
  expect(prod42.root).toBe(legacyProd);
  prod42.close();
  expect(await prod42.open(true)).toBe(true);
  expect(prod42.root).toBe(legacyProd);

  expect(await test11.open(true)).toBe(true);
  expect(test11.root).toBe(legacyTest);

  // Another prod account in the same parent creates 即我数据备份 without disturbing prod:42's legacy folder.
  expect(await prod99.open(true)).toBe(true);
  expect(prod99.root).toBe(join(canonicalParent,'即我数据备份'));
  prod42.close();
  expect(await prod42.open(false)).toBe(true);
  expect(prod42.root).toBe(legacyProd);

  // A third prod account without a legacy folder is rejected by the marker inside 即我数据备份.
  await expect(prod77.open(false)).rejects.toThrow('不属于当前账号');
  await expect(prod77.open(true)).rejects.toThrow('不属于当前账号');
  expect((await readdir(canonicalParent)).sort()).toEqual(['即我备份-prod-42','即我备份-test-11','即我数据备份']);
 }finally{
  prod42.close();
  test11.close();
  prod99.close();
  prod77.close();
  await rm(parent,{recursive:true,force:true});
 }
});
it('fails closed when a legacy backup path is a symlink or when a pre-existing target directory is non-empty without a marker',async()=>{
 const parent=await mkdtemp(join(tmpdir(),'backup safety '));
 const canonicalParent=await realpath(parent);
 const decoy=join(canonicalParent,'decoy');
 await mkdir(decoy);
 await symlink(decoy,join(canonicalParent,'即我备份-prod-42'));
 const legacySymlinkStore=new BackupDirectoryStore(canonicalParent,'prod:42');

 const foreignDir=join(canonicalParent,'即我数据备份-测试');
 await mkdir(foreignDir);
 await writeFile(join(foreignDir,'personal-note.txt'),'keep me');
 const foreignStore=new BackupDirectoryStore(canonicalParent,'test:11');

 try{
  await expect(legacySymlinkStore.open(false)).rejects.toThrow('备份目录已变化');
  await expect(legacySymlinkStore.open(true)).rejects.toThrow('备份目录已变化');
  expect(await readdir(canonicalParent)).not.toContain('即我数据备份');

  await expect(foreignStore.open(false)).rejects.toThrow('备份目录缺少身份清单');
  await expect(foreignStore.open(true)).rejects.toThrow('备份目录缺少身份清单');
  expect(await readdir(foreignDir)).toEqual(['personal-note.txt']);
 }finally{
  legacySymlinkStore.close();
  foreignStore.close();
  await rm(parent,{recursive:true,force:true});
 }
});

it('sets busy_timeout=3000 and computes statistics without loading full record text payloads',async()=>{
 const parent=await mkdtemp(join(tmpdir(),'backup stats ')),store=new BackupDirectoryStore(await realpath(parent),'test:11');
 try{
  await store.open(true);
  expect(Number((store as unknown as {db:DatabaseSync}).db.prepare('PRAGMA busy_timeout').get()?.timeout)).toBe(3000);
  // 2026-12-24T16:30:00Z is 2026-12-25 00:30 in Asia/Shanghai, 2026-12-24 in UTC.
  const boundary=Date.parse('2026-12-24T16:30:00.000Z');
  const nextDay=Date.parse('2026-12-25T18:00:00.000Z'); // 2026-12-26 02:00 in Asia/Shanghai
  store.stagePage('job',[
   {record_uid:'r1',send_at:boundary,title:'t1',text:'FULL_BODY_MARKER_'.repeat(200),file_refs:[{file_kind:1},{file_kind:2},{file_kind:true}]},
   {record_uid:'r2',send_at:boundary+3600_000,title:'t2',text:'FULL_BODY_MARKER_'.repeat(200),file_refs:null},
   {record_uid:'r3',send_at:nextDay,title:'t3',text:'out-of-range',file_refs:[{file_kind:1}]},
  ],[]);
  store.commit('job','all',{scope:'test:11',version:1,attachments:false,savedAtMillis:1});
  const parseSpy=vi.spyOn(JSON,'parse');
  try{
   expect(store.statistics()).toEqual({recordCount:3,imageCount:2,voiceCount:1});
   expect(store.statistics({start:'2026-12-25',end:'2026-12-25',timeZone:'Asia/Shanghai'})).toEqual({recordCount:2,imageCount:1,voiceCount:1});
   expect(store.statistics({start:'2026-12-24',end:'2026-12-24',timeZone:'UTC'})).toEqual({recordCount:2,imageCount:1,voiceCount:1});
   // Only $.file_refs JSON arrays are ever parsed — never full record text payloads or null file_refs.
   for(const [arg] of parseSpy.mock.calls) expect(String(arg)).not.toContain('FULL_BODY_MARKER_');
  }finally{parseSpy.mockRestore();}
  // Non-object entry in file_refs fails closed only when the row is inside the selected range.
  store.stagePage('bad',[
   {record_uid:'r4',send_at:nextDay,title:'bad',text:'bad',file_refs:['not-an-object']},
  ],[]);
  store.commit('bad','incremental',{scope:'test:11',version:2,attachments:false,savedAtMillis:2});
  expect(store.statistics({start:'2026-12-25',end:'2026-12-25',timeZone:'Asia/Shanghai'})).toEqual({recordCount:2,imageCount:1,voiceCount:1});
  expect(()=>store.statistics()).toThrow('备份数据无效');
  expect(()=>store.statistics({start:'2026-12-26',end:'2026-12-26',timeZone:'Asia/Shanghai'})).toThrow('备份数据无效');
  // Non-array object/scalar file_refs must also fail closed without false counts.
  for(const badRefs of [{a:{file_kind:1}},123,'bad']){
   store.stagePage('bad-shape',[{record_uid:'r5',send_at:boundary,title:'bad',text:'bad',file_refs:badRefs}],[]);
   store.commit('bad-shape','incremental',{scope:'test:11',version:3,attachments:false,savedAtMillis:3});
   expect(()=>store.statistics({start:'2026-12-25',end:'2026-12-25',timeZone:'Asia/Shanghai'})).toThrow('备份数据无效');
  }
 }finally{store.close();await rm(parent,{recursive:true,force:true});}
});

it('extracts file_refs per record so SQLite row count scales with records, not 8/32/100 attachments',async()=>{
 const parent=await mkdtemp(join(tmpdir(),'backup groupby ')),store=new BackupDirectoryStore(await realpath(parent),'test:11');
 try{
  await store.open(true);
  const ts=Date.parse('2026-12-25T04:00:00.000Z');
  const makeRefs=(count:number)=>Array.from({length:count},(_,i)=>({file_kind:i%2===0?1:2}));
  store.stagePage('dense',[
   {record_uid:'a8',send_at:ts,title:'8',text:'t',file_refs:makeRefs(8)},
   {record_uid:'a32',send_at:ts+1000,title:'32',text:'t',file_refs:makeRefs(32)},
   {record_uid:'a100',send_at:ts+2000,title:'100',text:'t',file_refs:makeRefs(100)},
  ],[]);
  store.commit('dense','all',{scope:'test:11',version:1,attachments:false,savedAtMillis:1});
  const db=(store as unknown as {db:DatabaseSync}).db;
  const origPrepare=db.prepare.bind(db);
  let yieldedRows=0;
  const spy=vi.spyOn(db,'prepare').mockImplementation(((sql:string)=>{
   const stmt=origPrepare(sql);
   if(sql.includes("$.file_refs")){
    const origIter=stmt.iterate.bind(stmt);
    stmt.iterate=(...args:Parameters<typeof origIter>)=>{
     const inner=origIter(...args);
     return (function*(){for(const row of inner){yieldedRows++;yield row;}})();
    };
   }
   return stmt;
  }) as typeof db.prepare);
  try{
   expect(store.statistics({start:'2026-12-25',end:'2026-12-25',timeZone:'Asia/Shanghai'})).toEqual({recordCount:3,imageCount:70,voiceCount:70});
   expect(yieldedRows).toBe(3);
   expect(store.statistics()).toEqual({recordCount:3,imageCount:70,voiceCount:70});
  }finally{spy.mockRestore();}
 }finally{store.close();await rm(parent,{recursive:true,force:true});}
});
