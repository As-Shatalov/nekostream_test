import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOfflineBackup,verifyBackup,restoreBackup,MEDIA_DIRS } from '../src/server/offline-backup.ts';

function fixture(){
  const root=mkdtempSync(join(tmpdir(),'neko-backup-'));
  const dataDir=join(root,'source');mkdirSync(dataDir);
  const databaseFile=join(root,'external.db');
  const db=new DatabaseSync(databaseFile);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE videos(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u'); INSERT INTO videos VALUES ('v');");
  db.close();
  for(const name of MEDIA_DIRS) mkdirSync(join(dataDir,name));
  mkdirSync(join(dataDir,'transcoded','v','720p'),{recursive:true});
  writeFileSync(join(dataDir,'transcoded','v','720p','segment_001.ts'),Buffer.alloc(1024*1024,23));
  writeFileSync(join(dataDir,'uploads','source.mp4'),'video');
  writeFileSync(join(dataDir,'upload-sessions','pending.part'),'partial');
  writeFileSync(join(dataDir,'profile-media','avatar.png'),'avatar');
  writeFileSync(join(dataDir,'bug-reports','report.png'),'report');
  writeFileSync(join(dataDir,'private.env'),'not included');
  return {root,dataDir,databaseFile,destination:join(root,'backup'),output:join(root,'restored')};
}

test('offline backup restores database and all five media trees without exposing unrelated files',async()=>{
  const f=fixture();
  try{
    const b=await createOfflineBackup(f);
    assert.equal(b.files,6);
    assert.deepEqual(await verifyBackup(f.destination),b);
    const r=await restoreBackup(f.destination,f.output);
    assert.equal(r.files,b.files);assert.equal(r.bytes,b.bytes);
    const db=new DatabaseSync(join(f.output,'nekostream.db'),{readOnly:true});
    try{assert.equal(db.prepare('SELECT id FROM users').get()?.id,'u');assert.equal(db.prepare('SELECT id FROM videos').get()?.id,'v');}finally{db.close();}
    assert.deepEqual(readFileSync(join(f.output,'transcoded','v','720p','segment_001.ts')),Buffer.alloc(1024*1024,23));
    assert.equal(readFileSync(join(f.output,'upload-sessions','pending.part'),'utf8'),'partial');
    assert.equal(existsSync(join(f.destination,'data','private.env')),false);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('SQLite snapshot includes committed WAL data even if not checkpointed',async()=>{
  const f=fixture();
  const writer=new DatabaseSync(f.databaseFile);
  try{
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO users VALUES ('wal-user')");
    assert.ok(existsSync(f.databaseFile+'-wal'));
    await createOfflineBackup(f);
    const db=new DatabaseSync(join(f.destination,'data','nekostream.db'),{readOnly:true});
    try{assert.equal(db.prepare("SELECT id FROM users WHERE id='wal-user'").get()?.id,'wal-user');}finally{db.close();}
  }finally{writer.close();rmSync(f.root,{recursive:true,force:true});}
});

test('backup and restore refuse existing destinations and source overlap',async()=>{
  const f=fixture();
  try{
    await assert.rejects(createOfflineBackup({...f,destination:f.dataDir}),/already exists/);
    await assert.rejects(createOfflineBackup({...f,destination:join(f.dataDir,'nested')}),/outside source/);
    await createOfflineBackup(f);
    await assert.rejects(createOfflineBackup(f),/already exists/);
    await assert.rejects(restoreBackup(f.destination,f.dataDir),/already exists/);
    await assert.rejects(restoreBackup(f.destination,join(f.destination,'nested')),/overlaps/);
    assert.equal(readFileSync(join(f.dataDir,'uploads','source.mp4'),'utf8'),'video');
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('corrupted, missing and additional files fail verification and cannot be restored',async()=>{
  const f=fixture();
  try{
    await createOfflineBackup(f);
    const file=join(f.destination,'data','uploads','source.mp4');
    writeFileSync(file,'vIdeo');
    await assert.rejects(verifyBackup(f.destination),/manifest mismatch/);
    await assert.rejects(restoreBackup(f.destination,f.output),/manifest mismatch/);
    assert.equal(existsSync(f.output),false);
    writeFileSync(file,'video');await verifyBackup(f.destination);
    rmSync(file);
    await assert.rejects(verifyBackup(f.destination),/manifest mismatch/);
    writeFileSync(file,'video');
    writeFileSync(join(f.destination,'data','uploads','unexpected.mp4'),'extra');
    await assert.rejects(verifyBackup(f.destination),/manifest mismatch/);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('untrusted manifest paths are never used as filesystem paths',async()=>{
  const f=fixture();
  try{
    await createOfflineBackup(f);
    const path=join(f.destination,'manifest.json');
    const manifest=JSON.parse(readFileSync(path,'utf8'));
    manifest.files[0].path='../../outside.db';
    writeFileSync(path,JSON.stringify(manifest));
    await assert.rejects(restoreBackup(f.destination,f.output),/manifest mismatch/);
    assert.equal(existsSync(f.output),false);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('failed backup removes its own partial destination, not source data',async()=>{
  const f=fixture();
  try{
    writeFileSync(join(f.dataDir,'uploads','invalid name.mp4'),'bad');
    await assert.rejects(createOfflineBackup(f),/Unsupported file name/);
    assert.equal(existsSync(f.destination),false);
    assert.equal(existsSync(f.databaseFile),true);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('backup does not follow directory links',async(t)=>{
  const f=fixture();
  try{
    try{symlinkSync(join(f.dataDir,'uploads'),join(f.dataDir,'transcoded','link'),'junction');}
    catch(e){if(['EPERM','EACCES','ENOSYS'].includes((e as NodeJS.ErrnoException).code??'')){t.skip('symlink not available');return;}throw e;}
    await assert.rejects(createOfflineBackup(f),/Symlinks and special files/);
    assert.equal(existsSync(f.destination),false);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});
