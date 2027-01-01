import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createLocalStorage,readStorageConfig,STORAGE_AREAS} from '../src/server/storage.ts';
import {createNotificationRepository} from '../src/server/database/notifications.ts';
import {createTagRepository} from '../src/server/database/tags.ts';
import {createUploadSessionRepository} from '../src/server/modules/uploads/session-repository.ts';
import {createUploadSessionService} from '../src/server/modules/uploads/session-service.ts';
import {createFinalizationRepository} from '../src/server/modules/uploads/finalization-repository.ts';
import {createFinalizationService} from '../src/server/modules/uploads/finalization-service.ts';
import {UploadSessionError} from '../src/server/modules/uploads/session-types.ts';

const mp4=Buffer.from('0000ftypisom1234');
const jpg=Buffer.from([255,216,255,224,1,2,3,4]);
const stamp='2026-01-01T00:00:00.000Z';
const errorStatus=(status:number)=>(e:unknown)=>e instanceof UploadSessionError&&e.status===status;
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'neko-finalize-'));
  for(const area of STORAGE_AREAS)mkdirSync(join(root,area));
  const storage=createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:root}));
  const db=openDatabase(join(root,'fixture.db'));initializeSchema(db);
  for(const id of ['owner','other'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,id,'hash',stamp);
  const now=()=>stamp,uid=randomUUID;
  const sessions=createUploadSessionRepository(db);
  const svc=createUploadSessionService({sessions,storage,now,uid,assertCategory:s=>s});
  const journal=createFinalizationRepository({db,now,uid,notify:createNotificationRepository(db).notify,setVideoTags:createTagRepository(db).setVideoTags});
  const make=(adapter=storage)=>createFinalizationService({sessions,journal,storage:adapter,now,uid});
  async function create(thumb=false,bytes=mp4,size=bytes.length){
    const s=await svc.create('owner',{fileName:'video.mp4',fileSize:size,mimeType:'video/mp4',title:'Test video',description:'description',category:'Art',visibility:'private',tags:['fixture']});
    await svc.chunk(s.id,'owner',0,bytes);
    if(thumb)await svc.thumbnail(s.id,'owner',{buffer:jpg,mimetype:'image/jpeg'});
    return s.id;
  }
  const count=(table:string)=>Number(db.prepare('SELECT COUNT(*) c FROM '+table).get()?.c??0);
  return {db,storage,sessions,svc,journal,make,create,count,close(){db.close();rmSync(root,{recursive:true,force:true});}};
}

test('finalization is idempotent under parallel requests and retains exact bytes',async()=>{
  const f=fixture();try{
    const id=await f.create(true),service=f.make();
    const [a,b]=await Promise.all([service.complete(id,'owner'),service.complete(id,'owner')]);
    assert.deepEqual([a.statusCode,b.statusCode],[201,200]);
    assert.equal(a.body.id,b.body.id);
    assert.equal(f.count('videos'),1);assert.equal(f.count('processing_jobs'),1);assert.equal(f.count('processing_job_events'),1);assert.equal(f.count('notifications'),1);
    assert.equal(f.count('upload_finalizations'),0);
    const video=f.db.prepare('SELECT original_video_url,thumbnail_url,visibility FROM videos').get()!;
    assert.equal(video.visibility,'private');
    assert.deepEqual(readFileSync(f.storage.localPathFromUrl('uploads',String(video.original_video_url))),mp4);
    assert.deepEqual(readFileSync(f.storage.localPathFromUrl('uploads',String(video.thumbnail_url))),jpg);
    assert.equal(f.sessions.find(id,'owner')?.status,'completed');
    await assert.rejects(service.complete(id,'other'),errorStatus(404));
  }finally{f.close();}
});

test('partial and invalid source files never create a journal or processing job',async()=>{
  const f=fixture();try{
    const partial=await f.create(false,mp4,mp4.length+1);
    const result=await f.make().complete(partial,'owner');
    assert.equal(result.statusCode,409);
    const invalid=await f.create(false,Buffer.from('not a video'));
    await assert.rejects(f.make().complete(invalid,'owner'),errorStatus(400));
    assert.equal(f.count('upload_finalizations'),0);assert.equal(f.count('videos'),0);
  }finally{f.close();}
});

test('failed thumbnail move retains the journal and resumes with the same reserved IDs',async()=>{
  const f=fixture();try{
    const id=await f.create(true);
    let moves=0;
    const broken={...f.storage,async move(...args:Parameters<typeof f.storage.move>){
      if(++moves===2)throw new Error('injected move failure');
      await f.storage.move(...args);
    }};
    await assert.rejects(f.make(broken).complete(id,'owner'),/injected move failure/);
    const p=f.journal.plan(id)!;assert.ok(p);
    assert.equal(f.sessions.find(id,'owner')?.status,'assembling');
    assert.equal((await f.svc.get(id,'owner')).receivedBytes,mp4.length);
    assert.ok(existsSync(f.storage.localPath('uploads',p.video_name)));
    assert.equal(f.count('videos'),0);
    const result=await f.make().complete(id,'owner');
    assert.equal(result.statusCode,201);
    assert.equal(result.body.id,p.video_id);
    assert.equal(f.count('processing_jobs'),1);
  }finally{f.close();}
});

test('failed database commit leaves both files intact; recovery restores them before retry',async()=>{
  const f=fixture();try{
    const id=await f.create(true);
    const before=f.sessions.find(id,'owner')!;
    f.db.exec("CREATE TRIGGER reject_event BEFORE INSERT ON processing_job_events BEGIN SELECT RAISE(ABORT,'injected DB failure'); END");
    await assert.rejects(f.make().complete(id,'owner'),/injected DB failure/);
    const p=f.journal.plan(id)!;
    assert.equal(f.count('videos'),0);assert.equal(f.count('processing_jobs'),0);assert.equal(f.count('notifications'),0);
    assert.deepEqual(readFileSync(f.storage.localPath('uploads',p.video_name)),mp4);
    assert.deepEqual(readFileSync(f.storage.localPath('uploads',p.thumb_name)),jpg);
    f.db.exec('DROP TRIGGER reject_event');
    await f.make().recover();
    assert.equal(f.journal.plan(id),null);
    assert.equal(f.sessions.find(id,'owner')?.status,'uploading');
    assert.deepEqual(readFileSync(f.storage.localPath('upload-sessions',before.temp_name)),mp4);
    assert.deepEqual(readFileSync(f.storage.localPath('upload-sessions',before.thumbnail_temp_name)),jpg);
    assert.equal(f.count('videos'),0);
    assert.equal((await f.make().complete(id,'owner')).statusCode,201);
    assert.equal(f.count('processing_jobs'),1);
  }finally{f.close();}
});

test('ambiguous file state fails closed without deleting either copy',async()=>{
  const f=fixture();try{
    const id=await f.create();
    f.db.exec("CREATE TRIGGER reject_video BEFORE INSERT ON videos BEGIN SELECT RAISE(ABORT,'injected DB failure'); END");
    await assert.rejects(f.make().complete(id,'owner'),/injected DB failure/);
    const p=f.journal.plan(id)!,row=f.sessions.find(id,'owner')!;
    const temp=f.storage.localPath('upload-sessions',row.temp_name);
    const dest=f.storage.localPath('uploads',p.video_name);
    writeFileSync(temp,mp4);
    await f.make().recover();
    assert.ok(f.journal.plan(id));
    await assert.rejects(f.make().complete(id,'owner'),errorStatus(409));
    assert.deepEqual(readFileSync(temp),mp4);assert.deepEqual(readFileSync(dest),mp4);
    assert.equal(f.count('videos'),0);
  }finally{f.close();}
});

test('legacy assembling without a journal is preserved for manual recovery',async()=>{
  const f=fixture();try{
    const id=await f.create();
    f.db.prepare("UPDATE upload_sessions SET status='assembling' WHERE id=?").run(id);
    await f.make().recover();
    await assert.rejects(f.make().complete(id,'owner'),errorStatus(409));
    assert.equal(f.sessions.find(id,'owner')?.status,'assembling');
    assert.ok(existsSync(f.storage.localPath('upload-sessions',id+'.part')));
  }finally{f.close();}
});

test('queue quota is checked at commit and completed retries bypass a full queue',async()=>{
  const f=fixture();try{
    for(let i=0;i<4;i++){const id=await f.create();assert.equal((await f.make().complete(id,'owner')).statusCode,201);}
    const first=await f.create(),second=await f.create();
    const results=await Promise.allSettled([f.make().complete(first,'owner'),f.make().complete(second,'owner')]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    const failed=results.find(r=>r.status==='rejected');
    assert.ok(failed&&errorStatus(429)(failed.reason));
    assert.equal(f.count('processing_jobs'),5);
    const completed=[first,second].find(id=>f.sessions.find(id,'owner')?.status==='completed')!;
    assert.equal((await f.make().complete(completed,'owner')).statusCode,200);
    await f.make().recover();
    const unfinished=completed===first?second:first;
    assert.equal(f.sessions.find(unfinished,'owner')?.status,'uploading');
    assert.equal(f.count('upload_finalizations'),0);
  }finally{f.close();}
});
