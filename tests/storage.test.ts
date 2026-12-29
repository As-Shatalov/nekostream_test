import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { STORAGE_AREAS,createLocalStorage,readStorageConfig,storagePublicUrl,storageKeyFromUrl,validStorageSegment } from '../src/server/storage.ts';
import { createOfflineBackup,restoreBackup } from '../src/server/offline-backup.ts';

function fixture(){
  const root=mkdtempSync(join(tmpdir(),'neko-storage-'));
  const media=join(root,'media-root');mkdirSync(media);
  for(const area of STORAGE_AREAS)mkdirSync(join(media,area));
  return {root,media,storage:createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:media}))};
}

test('storage config preserves the legacy default and rejects unsupported drivers and empty roots',()=>{
  assert.equal(readStorageConfig().root,resolve('./data'));
  assert.equal(readStorageConfig().customRoot,false);
  assert.throws(()=>readStorageConfig({MEDIA_STORAGE_DRIVER:'s3'}),/only local/);
  assert.throws(()=>readStorageConfig({MEDIA_STORAGE_ROOT:' '}),/must not be empty/);
});

test('custom media root must exist and contain all five directories',()=>{
  const root=mkdtempSync(join(tmpdir(),'neko-storage-'));
  try{
    assert.throws(()=>createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:join(root,'missing')})));
    assert.throws(()=>createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:root})));
    for(const area of STORAGE_AREAS)mkdirSync(join(root,area));
    const storage=createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:root}));
    for(const area of STORAGE_AREAS)assert.equal(storage.directory(area),join(storage.root,area));
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('public URLs stay independent of disk roots, staging has no public URL',()=>{
  const f=fixture();
  try{
    assert.equal(f.storage.publicUrl('uploads','video.mp4'),'/uploads/video.mp4');
    assert.equal(f.storage.publicUrl('transcoded','id','720p','seg_00001.ts'),'/media/id/720p/seg_00001.ts');
    assert.equal(f.storage.publicUrl('profile-media','user','avatar.jpg'),'/profile-media/user/avatar.jpg');
    assert.equal(f.storage.publicUrl('bug-reports','report.png'),'/bug-media/report.png');
    assert.equal(f.storage.localPathFromUrl('uploads','/uploads/video.mp4'),join(f.storage.root,'uploads','video.mp4'));
    assert.throws(()=>storagePublicUrl('upload-sessions' as any,'file.part'));
    assert.throws(()=>storageKeyFromUrl('uploads','https://example.com/uploads/video.mp4'));
    assert.throws(()=>storageKeyFromUrl('uploads','/uploads/folder/file.mp4'));
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('unsafe storage keys and path aliases are refused',()=>{
  const f=fixture();
  try{
    for(const key of ['..','.','../outside','x/y','x\\y','C:secret','%2e%2e','file.','CON','nul.txt','a?b','a#b','.env','']){
      assert.equal(validStorageSegment(key),false,key);
      assert.throws(()=>f.storage.localPath('uploads',key),/Invalid storage key/);
    }
    assert.throws(()=>f.storage.localPath('uploads'));
    assert.throws(()=>f.storage.localPath('unknown' as any,'file'));
    assert.throws(()=>storageKeyFromUrl('transcoded','/media/id/%2e%2e/outside'));
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('adapter stages, publishes and rolls back an upload without overwriting existing files',async()=>{
  const f=fixture();
  try{
    await f.storage.write('upload-sessions',['video.part'],Buffer.from('video'),true);
    await assert.rejects(f.storage.write('upload-sessions',['video.part'],Buffer.from('other'),true));
    await f.storage.move('upload-sessions',['video.part'],'uploads',['video.mp4']);
    assert.equal(existsSync(f.storage.localPath('upload-sessions','video.part')),false);
    assert.equal(readFileSync(f.storage.localPathFromUrl('uploads','/uploads/video.mp4'),'utf8'),'video');
    await f.storage.write('upload-sessions',['collision.part'],Buffer.from('another'),true);
    await assert.rejects(f.storage.move('upload-sessions',['collision.part'],'uploads',['video.mp4']),/already exists/);
    assert.equal(readFileSync(f.storage.localPath('uploads','video.mp4'),'utf8'),'video');
    await f.storage.move('uploads',['video.mp4'],'upload-sessions',['video.part']);
    assert.equal(readFileSync(f.storage.localPath('upload-sessions','video.part'),'utf8'),'video');
    await f.storage.remove('upload-sessions',['video.part']);
    assert.equal(existsSync(f.storage.localPath('upload-sessions','video.part')),false);
    await f.storage.write('profile-media',['user','avatar.jpg'],Buffer.from('image'),true);
    assert.equal(readFileSync(f.storage.localPath('profile-media','user','avatar.jpg'),'utf8'),'image');
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('local paths reject existing symlink or junction components',async(t)=>{
  const f=fixture();
  try{
    const target=join(f.root,'outside');mkdirSync(target);
    try{symlinkSync(target,join(f.media,'transcoded','link'),'junction');}
    catch(e){if(['EPERM','EACCES','ENOSYS'].includes((e as NodeJS.ErrnoException).code??'')){t.skip('symlink not available');return;}throw e;}
    assert.throws(()=>f.storage.localPath('transcoded','link','file.ts'),/Unsafe storage path/);
    await assert.rejects(f.storage.write('transcoded',['link','file.ts'],Buffer.from('x')),/Unsafe storage path/);
    assert.equal(existsSync(join(target,'file.ts')),false);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('backup of custom media root with separate SQLite restores usable logical layout',async()=>{
  const f=fixture();
  try{
    const databaseFile=join(f.root,'external.db');
    const db=new DatabaseSync(databaseFile);
    db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE videos(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u');");
    db.close();
    await f.storage.write('uploads',['video.mp4'],Buffer.from('original'),true);
    await f.storage.write('transcoded',['id','master.m3u8'],Buffer.from('#EXTM3U'),true);
    const bundle=join(f.root,'backup'),output=join(f.root,'restored');
    await createOfflineBackup({dataDir:f.storage.root,databaseFile,destination:bundle});
    await restoreBackup(bundle,output);
    const restored=createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:output}));
    assert.equal(restored.publicUrl('uploads','video.mp4'),'/uploads/video.mp4');
    assert.equal(readFileSync(restored.localPathFromUrl('uploads','/uploads/video.mp4'),'utf8'),'original');
    assert.equal(readFileSync(restored.localPathFromUrl('transcoded','/media/id/master.m3u8'),'utf8'),'#EXTM3U');
    const recovered=new DatabaseSync(join(output,'nekostream.db'),{readOnly:true});
    try{assert.equal(recovered.prepare('SELECT id FROM users').get()?.id,'u');}finally{recovered.close();}
  }finally{rmSync(f.root,{recursive:true,force:true});}
});
