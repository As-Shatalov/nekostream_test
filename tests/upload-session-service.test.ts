import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync,existsSync,writeFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createLocalStorage,readStorageConfig,STORAGE_AREAS} from '../src/server/storage.ts';
import {createUploadSessionRepository} from '../src/server/modules/uploads/session-repository.ts';
import {createUploadSessionService} from '../src/server/modules/uploads/session-service.ts';
import {UploadSessionError} from '../src/server/modules/uploads/session-types.ts';
import {uploadCreateSchema} from '../src/server/modules/uploads/session-validation.ts';
import {ChunkUploadError} from '../src/server/upload-chunks.ts';

const data=uploadCreateSchema.parse({fileName:'video.mp4',fileSize:8,mimeType:'video/mp4',title:'Test video',category:'Art'});
const jpeg=Buffer.from([0xff,0xd8,0xff,0xe0,0,0,0,0]);
const status=(n:number)=>(e:unknown)=>e instanceof UploadSessionError&&e.status===n;
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'neko-session-'));
  for(const area of STORAGE_AREAS)mkdirSync(join(root,area));
  const storage=createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:root}));
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const id of ['a','b'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,id,'hash','2026-01-01');
  let at=Date.parse('2026-01-01T12:00:00Z');
  const repo=createUploadSessionRepository(db);
  const svc=createUploadSessionService({sessions:repo,storage,now:()=>new Date(at).toISOString(),clock:()=>at,uid:randomUUID,assertCategory:name=>{if(name!=='Art')throw new Error('Bad category');return name;}});
  return {db,repo,svc,storage,advance:(ms:number)=>{at+=ms;},close(){db.close();rmSync(root,{recursive:true,force:true});}};
}

test('simultaneous creation enforces three active sessions, owner isolation and cancellation',async()=>{
  const f=fixture();try{
    const results=await Promise.allSettled(Array.from({length:6},()=>f.svc.create('a',data)));
    const accepted=results.filter(x=>x.status==='fulfilled');
    assert.equal(accepted.length,3);
    for(const result of results)if(result.status==='rejected')assert.ok(status(429)(result.reason));
    assert.equal(readdirSync(f.storage.directory('upload-sessions')).length,3);
    const id=accepted[0].value.id;
    assert.equal(f.svc.owns(id,'b'),false);
    await assert.rejects(f.svc.get(id,'b'),status(404));
    await assert.rejects(f.svc.cancel(id,'b'),status(404));
    await f.svc.cancel(id,'a');
    assert.equal((await f.svc.get(id,'a')).status,'cancelled');
    await f.svc.create('a',data);
    assert.equal(f.repo.activeCount('a'),3);
  }finally{f.close();}
});

test('failed insertion cleans up created temporary file',async()=>{
  const f=fixture();try{
    f.db.exec("CREATE TRIGGER reject_session BEFORE INSERT ON upload_sessions BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
    await assert.rejects(f.svc.create('a',data),/fixture failure/);
    assert.deepEqual(readdirSync(f.storage.directory('upload-sessions')),[]);
    assert.equal(f.repo.activeCount('a'),0);
  }finally{f.close();}
});

test('metadata and invalid file formats preserve validation and owner scope',async()=>{
  const f=fixture();try{
    await assert.rejects(f.svc.create('a',{...data,mimeType:'text/plain'}),status(400));
    await assert.rejects(f.svc.create('a',{...data,category:'bad'}),status(400));
    const s=await f.svc.create('a',data);
    await assert.rejects(f.svc.update(s.id,'b',data),status(404));
    await f.svc.update(s.id,'a',{...data,title:'Changed',tags:['pixel','pixel']});
    assert.equal(f.repo.find(s.id,'a')?.title,'Changed');
    assert.equal(f.repo.find(s.id,'a')?.tags,'["pixel"]');
    await f.svc.cancel(s.id,'a');
    await assert.rejects(f.svc.update(s.id,'a',data),status(409));
  }finally{f.close();}
});

test('chunk progress resumes from disk and stale offset is rejected',async()=>{
  const f=fixture();try{
    const s=await f.svc.create('a',data);
    const row=f.repo.find(s.id,'a')!;
    writeFileSync(f.storage.localPath('upload-sessions',row.temp_name),Buffer.from('1234'));
    assert.equal((await f.svc.get(s.id,'a')).receivedBytes,4);
    await assert.rejects(f.svc.chunk(s.id,'a',0,Buffer.from('5678')),(e:unknown)=>e instanceof ChunkUploadError&&e.status===409&&e.expectedOffset===4);
    const result=await f.svc.chunk(s.id,'a',4,Buffer.from('5678'));
    assert.equal(result.receivedBytes,8);
    await assert.rejects(f.svc.chunk(s.id,'b',8,Buffer.from('x')),(e:unknown)=>e instanceof ChunkUploadError&&e.status===404);
  }finally{f.close();}
});

test('thumbnail replacement retains old file if database update fails',async()=>{
  const f=fixture();try{
    const s=await f.svc.create('a',data);
    await f.svc.thumbnail(s.id,'a',{buffer:jpeg,mimetype:'image/jpeg'});
    const old=f.repo.find(s.id,'a')!.thumbnail_temp_name;
    const oldPath=f.storage.localPath('upload-sessions',old);
    await assert.rejects(f.svc.thumbnail(s.id,'a',{buffer:Buffer.from('bad'),mimetype:'image/jpeg'}),status(400));
    f.db.exec("CREATE TRIGGER reject_thumb BEFORE UPDATE OF thumbnail_temp_name ON upload_sessions BEGIN SELECT RAISE(ABORT,'thumbnail failure'); END");
    await assert.rejects(f.svc.thumbnail(s.id,'a',{buffer:jpeg,mimetype:'image/jpeg'}),/thumbnail failure/);
    assert.ok(existsSync(oldPath));
    assert.equal(f.repo.find(s.id,'a')?.thumbnail_temp_name,old);
    assert.equal(readdirSync(f.storage.directory('upload-sessions')).length,2);
    f.db.exec('DROP TRIGGER reject_thumb');
    await f.svc.thumbnail(s.id,'a',{buffer:jpeg,mimetype:'image/jpeg'});
    assert.equal(existsSync(oldPath),false);
  }finally{f.close();}
});

test('stale cleanup preserves interrupted assembly records and removes expired uploads',async()=>{
  const f=fixture();try{
    const first=await f.svc.create('a',data),second=await f.svc.create('a',data);
    f.db.prepare("UPDATE upload_sessions SET status='assembling' WHERE id=?").run(second.id);
    f.advance(25*3600000);
    await f.svc.cleanup();
    assert.equal(f.repo.find(first.id,'a'),null);
    assert.equal(existsSync(f.storage.localPath('upload-sessions',first.id+'.part')),false);
    assert.equal(f.repo.find(second.id,'a')?.status,'assembling');
    await assert.rejects(f.svc.cancel(second.id,'a'),status(409));
    assert.ok(existsSync(f.storage.localPath('upload-sessions',second.id+'.part')));
  }finally{f.close();}
});
