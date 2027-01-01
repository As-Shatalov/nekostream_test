import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync,existsSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createLocalStorage,readStorageConfig,STORAGE_AREAS} from '../src/server/storage.ts';
import {createTagRepository} from '../src/server/database/tags.ts';
import {createNotificationRepository} from '../src/server/database/notifications.ts';
import {createDirectUploadRepository} from '../src/server/modules/uploads/direct-repository.ts';
import {createDirectUploadService} from '../src/server/modules/uploads/direct-service.ts';
import {createStudioRepository} from '../src/server/modules/studio/repository.ts';
import {createStudioService} from '../src/server/modules/studio/service.ts';
import {StudioError} from '../src/server/modules/studio/types.ts';
import {createProcessingRepository,insertQueuedJob,QueueError} from '../src/server/modules/processing/repository.ts';

const stamp='2026-01-01T00:00:00.000Z',now=()=>stamp,uid=randomUUID;
const owner={id:'owner',username:'owner',display_name:'Owner'};
const other={id:'other',username:'other',display_name:'Other'};
const metadata={title:'Test video',description:'Description',category:'Art',visibility:'private' as const,tags:['test']};
const input={...metadata,tags:'test, test'};
const bytes=Buffer.from('0000ftypisom1234');
const jpg=Buffer.from([255,216,255,224,1,2,3,4]);
const status=(n:number)=>(e:unknown)=>e instanceof StudioError&&e.status===n;
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'neko-studio-'));
  for(const area of STORAGE_AREAS)mkdirSync(join(root,area));
  const storage=createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:root}));
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const u of [owner,other])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(u.id,u.id+'@example.test',u.username,u.display_name,'hash',stamp);
  db.prepare('INSERT INTO follows VALUES (?,?,?)').run(other.id,owner.id,stamp);
  const tags=createTagRepository(db),notify=createNotificationRepository(db).notify;
  const assertCategory=(s:string)=>{if(s!=='Art')throw new Error('Bad category');return s;};
  const ingest=createDirectUploadService({repository:createDirectUploadRepository({db,uid,notify,setVideoTags:tags.setVideoTags}),storage,now,uid,assertCategory});
  const queue=createProcessingRepository(db,now,uid);
  const repository=createStudioRepository({db,hydrateVideo:video=>({...video,tags:tags.getVideoTags(video.id)}),setVideoTags:tags.setVideoTags});
  const sourceSize=(url:string)=>{const path=storage.localPathFromUrl('uploads',url);return existsSync(path)?readFileSync(path).length:null;};
  const candidate=(videoId:string,id:string,time:number)=>{
    const url='/media/'+videoId+'/thumbs/'+id+'.jpg';
    db.prepare('INSERT INTO video_thumbnail_candidates(id,video_id,time_seconds,url,kind,created_at) VALUES (?,?,?,?,?,?)').run(id,videoId,time,url,'manual',stamp);
    return {id,video_id:videoId,time_seconds:time,url,kind:'manual'};
  };
  const make=(generate:Parameters<typeof createStudioService>[0]['generate']=async(id,time,select)=>{
    assert.equal(select,false);
    return candidate(id,uid(),time);
  })=>createStudioService({repository,processing:queue,now,assertCategory,sourceSize,generate});
  function file(filename:string,data:Buffer){writeFileSync(storage.localPath('uploads',filename),data);return {filename,size:data.length};}
  function video(id:string,user=owner.id){
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,original_video_url,duration_seconds,published_at,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id,user,id,'/uploads/'+id+'.mp4','/uploads/'+id+'.mp4',20,stamp,stamp);
  }
  const count=(table:string)=>Number(db.prepare('SELECT COUNT(*) c FROM '+table).get()?.c??0);
  return {db,storage,ingest,queue,make,file,video,candidate,count,tags,close(){db.close();rmSync(root,{recursive:true,force:true});}};
}

test('direct local upload atomically creates video, tags, job and notification and keeps source bytes',async()=>{
  const f=fixture();try{
    const v=f.file('source.mp4',bytes),t=f.file('cover.jpg',jpg);
    const result=await f.ingest.ingest(owner,input,v,t);
    assert.equal(result.status,'processing');assert.equal(result.source,'local');assert.equal(result.bytes,bytes.length);
    assert.equal(f.count('videos'),1);assert.equal(f.count('processing_jobs'),1);assert.equal(f.count('processing_job_events'),1);assert.equal(f.count('notifications'),1);
    assert.equal(f.tags.getVideoTags(result.id).length,1);
    assert.deepEqual(readFileSync(f.storage.localPath('uploads',v.filename)),bytes);
    assert.deepEqual(readFileSync(f.storage.localPath('uploads',t.filename)),jpg);
    assert.equal(f.make().status(result.id,owner.id).stored,true);
  }finally{f.close();}
});
test('remote publication never announces private or unlisted videos to subscribers',async()=>{
  const f=fixture();try{
    for(const visibility of ['private','unlisted','public']){
      const v=await f.ingest.ingest(owner,{...input,visibility,videoUrl:'https://example.test/video.mp4'});
      assert.equal(v.status,'published');assert.equal(v.jobId,null);
    }
    assert.equal(f.count('processing_jobs'),0);
    assert.equal(f.db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id='other' AND type='new_video'").get()?.c,1);
    assert.equal(f.db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id='owner' AND type='video_ready'").get()?.c,3);
  }finally{f.close();}
});
test('invalid request and SQL rollback remove only newly received files',async()=>{
  const f=fixture();try{
    const keep=f.file('keep.mp4',bytes);
    const bad=f.file('bad.mp4',Buffer.from('invalid'));
    const thumb=f.file('thumb.jpg',jpg);
    await assert.rejects(f.ingest.ingest(owner,input,bad,thumb));
    assert.equal(existsSync(f.storage.localPath('uploads',bad.filename)),false);
    assert.equal(existsSync(f.storage.localPath('uploads',thumb.filename)),false);
    const source=f.file('rollback.mp4',bytes);
    f.db.exec("CREATE TRIGGER reject_job BEFORE INSERT ON processing_job_events BEGIN SELECT RAISE(ABORT,'job failure'); END");
    await assert.rejects(f.ingest.ingest(owner,input,source),/job failure/);
    assert.equal(f.count('videos'),0);assert.equal(f.count('processing_jobs'),0);assert.equal(f.count('video_tags'),0);
    assert.equal(existsSync(f.storage.localPath('uploads',source.filename)),false);
    assert.deepEqual(readFileSync(f.storage.localPath('uploads',keep.filename)),bytes);
    await assert.rejects(f.ingest.ingest(owner,{...input,videoUrl:'file:///test'}));
  }finally{f.close();}
});
test('direct local admission rechecks queue quota inside transaction',async()=>{
  const f=fixture();try{
    for(let i=0;i<5;i++){f.video('q'+i);insertQueuedJob(f.db,'j'+i,'q'+i,owner.id,stamp);}
    const v=f.file('extra.mp4',bytes);
    await assert.rejects(f.ingest.ingest(owner,input,v),e=>e instanceof QueueError&&e.status===429);
    assert.equal(f.count('videos'),5);assert.equal(f.count('processing_jobs'),5);
    assert.equal(existsSync(f.storage.localPath('uploads',v.filename)),false);
  }finally{f.close();}
});
test('Studio reads are owner scoped and report local or remote source availability',()=>{
  const f=fixture();try{
    f.video('mine');f.video('theirs',other.id);
    const s=f.make();
    assert.deepEqual(s.list(owner.id).videos.map(v=>v.id),['mine']);
    for(const read of [()=>s.status('theirs',owner.id),()=>s.thumbnails('theirs',owner.id)])assert.throws(read,status(404));
    assert.equal(s.status('mine',owner.id).stored,false);
    assert.equal(s.status('mine',owner.id).ready,false);
    f.file('mine.mp4',bytes);
    assert.equal(s.status('mine',owner.id).fileBytes,bytes.length);
    assert.equal(s.status('mine',owner.id).ready,true);
    f.db.exec("UPDATE videos SET original_video_url='https://example.test/v.mp4',video_url='https://example.test/v.mp4' WHERE id='mine'");
    assert.equal(s.status('mine',owner.id).source,'remote');
    assert.equal(s.status('mine',owner.id).stored,null);
  }finally{f.close();}
});
test('metadata and tags are atomic and author cannot override moderation',()=>{
  const f=fixture();try{
    f.video('mine');const s=f.make();
    s.update('mine',owner.id,metadata);
    assert.equal(f.tags.getVideoTags('mine').length,1);
    assert.throws(()=>s.update('mine',other.id,metadata),status(404));
    f.db.exec("CREATE TRIGGER reject_tag BEFORE INSERT ON video_tags BEGIN SELECT RAISE(ABORT,'tag failure'); END");
    assert.throws(()=>s.update('mine',owner.id,{...metadata,title:'Changed',tags:['new']}),/tag failure/);
    assert.equal(f.db.prepare("SELECT title FROM videos WHERE id='mine'").get()?.title,'Test video');
    assert.equal(f.tags.getVideoTags('mine')[0].name,'test');
    f.db.exec("UPDATE videos SET moderation_state='restricted',visibility='restricted' WHERE id='mine'");
    assert.throws(()=>s.update('mine',owner.id,{...metadata,visibility:'public'}),status(409));
    assert.equal(f.db.prepare("SELECT visibility FROM videos WHERE id='mine'").get()?.visibility,'restricted');
  }finally{f.close();}
});
test('thumbnail selection is owner scoped and candidate must belong to video',async()=>{
  const f=fixture();try{
    f.video('mine');f.video('theirs',other.id);
    f.candidate('theirs','foreign',1);f.candidate('mine','own',2);
    const s=f.make();
    assert.throws(()=>s.select('mine',other.id,'own'),status(404));
    assert.throws(()=>s.select('mine',owner.id,'foreign'),status(404));
    assert.equal(s.select('mine',owner.id,'own').timeSeconds,2);
    const generated=await s.generate('mine',owner.id,999,true);
    assert.equal(generated.candidate.time_seconds,19.9);
    assert.equal(s.thumbnails('mine',owner.id).video.thumbnail_url,generated.candidate.url);
    insertQueuedJob(f.db,'job','mine',owner.id,stamp);
    assert.throws(()=>s.select('mine',owner.id,'own'),status(409));
    await assert.rejects(s.generate('mine',owner.id,0,false),status(409));
  }finally{f.close();}
});
test('generation rechecks moderation and active job after asynchronous extraction',async()=>{
  const f=fixture();try{
    f.video('mine');f.candidate('mine','old',0);
    f.make().select('mine',owner.id,'old');
    const s=f.make(async(id,time,select)=>{
      assert.equal(select,false);
      const c=f.candidate(id,'new',time);
      f.db.exec("UPDATE videos SET moderation_state='removed',status='blocked',visibility='restricted' WHERE id='mine'");
      return c;
    });
    await assert.rejects(s.generate('mine',owner.id,1,true),status(409));
    assert.equal(s.thumbnails('mine',owner.id).video.thumbnail_url,'/media/mine/thumbs/old.jpg');
  }finally{f.close();}
});
