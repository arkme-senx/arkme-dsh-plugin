import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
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
