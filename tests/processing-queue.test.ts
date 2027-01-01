import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createNotificationRepository} from '../src/server/database/notifications.ts';
import {createProcessingRepository,QueueError,activeJobCount,insertQueuedJob} from '../src/server/modules/processing/repository.ts';
import {createProcessingService} from '../src/server/modules/processing/service.ts';

const stamp='2026-01-01T00:00:00.000Z';
const owner={id:'owner',username:'owner'},other={id:'other',username:'other'},admin={id:'admin',username:'admin'};
const status=(n:number)=>(e:unknown)=>e instanceof QueueError&&e.status===n;
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const u of [owner,other,admin])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(u.id,u.id+'@example.test',u.username,u.username,'hash',stamp);
  const queue=createProcessingRepository(db,()=>stamp,randomUUID);
  const signals:string[]=[];
  const sources=new Set<string>();
  const service=createProcessingService({queue,now:()=>stamp,uid:randomUUID,notify:createNotificationRepository(db).notify,
    audit:(actor,action,type,target,metadata)=>{db.prepare('INSERT INTO audit_logs(id,actor_id,action,target_type,target_id,metadata,created_at) VALUES (?,?,?,?,?,?,?)').run(randomUUID(),actor,action,type,target,JSON.stringify(metadata),stamp);},
    sourceExists:url=>sources.has(url),signalCancel:id=>{assert.equal(queue.job(id)?.cancel_requested,1);signals.push(id);}});
  function video(id:string,creator=owner.id){
    const source='/uploads/'+id+'.mp4';sources.add(source);
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,original_video_url,published_at,created_at) VALUES (?,?,?,?,?,?,?)').run(id,creator,id,source,source,stamp,stamp);
  }
  function job(id:string,creator=owner.id,priority=0,state='queued'){
    video(id,creator);
    queue.transaction(()=>insertQueuedJob(db,id,id,creator,stamp));
    db.prepare('UPDATE processing_jobs SET priority=?,status=? WHERE id=?').run(priority,state,id);
  }
  const count=(table:string)=>Number(db.prepare('SELECT COUNT(*) c FROM '+table).get()?.c??0);
  return {db,queue,service,signals,sources,video,job,count};
}
test('claim preserves fair creator scheduling, priority and deterministic ties',()=>{
  const f=fixture();try{
    f.job('active',owner.id,0,'processing');
    f.job('high',owner.id,100);
    f.job('b',other.id,5);f.job('a',other.id,5);
    assert.equal(f.queue.position('high'),1);
    assert.equal(f.queue.position('a'),2);
    assert.equal(f.queue.claim('w',null)?.id,'a');
    assert.equal(f.queue.job('a')?.attempts,1);
    assert.equal(f.queue.claim('w',other.id)?.id,'high');
    assert.equal(f.queue.claim('w',owner.id)?.id,'b');
    assert.equal(f.queue.claim('w',null),null);
  }finally{f.db.close();}
});
test('reprocess enforces owner, source, moderation, quota and unique active job',()=>{
  const f=fixture();try{
    f.video('v');
    assert.throws(()=>f.service.reprocess('v',other),status(404));
    f.sources.delete('/uploads/v.mp4');
    assert.throws(()=>f.service.reprocess('v',owner),status(409));
    f.sources.add('/uploads/v.mp4');
    f.db.exec("UPDATE videos SET moderation_state='removed' WHERE id='v'");
    assert.throws(()=>f.service.reprocess('v',owner),status(409));
    f.db.exec("UPDATE videos SET moderation_state='active' WHERE id='v'");
    const result=f.service.reprocess('v',owner);
    assert.equal(f.queue.job(result.jobId)?.status,'queued');
    assert.throws(()=>f.service.reprocess('v',owner),status(409));
    for(let i=0;i<4;i++)f.job('q'+i);
    f.video('extra');
    assert.equal(activeJobCount(f.db,owner.id),5);
    assert.throws(()=>f.service.reprocess('extra',owner),status(429));
    assert.equal(f.queue.forVideo('extra'),null);
  }finally{f.db.close();}
});
test('admin retry cannot reset an active worker and keeps terminal job identity',()=>{
  const f=fixture();try{
    f.job('v',owner.id,3,'processing');
    assert.throws(()=>f.service.adminRetry('v',admin),status(409));
    assert.equal(f.queue.job('v')?.status,'processing');
    f.db.exec("UPDATE processing_jobs SET status='failed',attempts=2 WHERE id='v'");
    f.db.exec("UPDATE videos SET moderation_state='removed' WHERE id='v'");
    assert.throws(()=>f.service.adminRetry('v',admin),status(409));
    f.db.exec("UPDATE videos SET moderation_state='active' WHERE id='v'");
    assert.deepEqual(f.service.adminRetry('v',admin),{ok:true});
    const j=f.queue.job('v')!;assert.equal(j.status,'queued');assert.equal(j.priority,3);assert.equal(j.attempts,2);
    assert.equal(f.count('processing_jobs'),1);assert.equal(f.count('audit_logs'),1);
  }finally{f.db.close();}
});
test('queued cancellation is atomic, preserves source and does not undo moderation',()=>{
  const f=fixture();try{
    f.job('v');
    assert.throws(()=>f.service.cancel('v',other),status(404));
    f.db.exec("UPDATE videos SET moderation_state='removed',status='blocked' WHERE id='v'");
    assert.deepEqual(f.service.cancel('v',owner),{ok:true,status:'cancelled'});
    assert.equal(f.queue.job('v')?.status,'cancelled');
    const video=f.db.prepare("SELECT status,video_url FROM videos WHERE id='v'").get()!;
    assert.equal(video.status,'blocked');assert.equal(video.video_url,'/uploads/v.mp4');
    assert.equal(f.count('processing_job_events'),1);assert.equal(f.count('notifications'),1);
    assert.throws(()=>f.service.cancel('v',owner),status(409));
  }finally{f.db.close();}
});
test('running cancellation records one event before signalling and survives restart',()=>{
  const f=fixture();try{
    f.job('v',owner.id,0,'processing');f.job('ordinary',other.id,0,'processing');
    assert.equal(f.service.cancel('v',owner).status,'cancelling');
    assert.equal(f.service.cancel('v',owner).status,'cancelling');
    assert.deepEqual(f.signals,['v','v']);
    assert.equal(f.count('processing_job_events'),1);
    f.queue.recoverInterrupted();
    assert.equal(f.queue.job('v')?.status,'cancelled');
    assert.equal(f.queue.job('ordinary')?.status,'queued');
    assert.equal(f.queue.job('v')?.cancel_requested,0);
    assert.equal(f.count('processing_job_events'),2);
    f.queue.recoverInterrupted();assert.equal(f.count('processing_job_events'),2);
  }finally{f.db.close();}
});
test('notification and audit failures roll back queue transitions',()=>{
  const f=fixture();try{
    f.job('v');f.video('new');
    f.db.exec("CREATE TRIGGER reject_note BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT,'notification failure'); END");
    assert.throws(()=>f.service.cancel('v',owner),/notification failure/);
    assert.throws(()=>f.service.reprocess('new',owner),/notification failure/);
    assert.equal(f.queue.job('v')?.status,'queued');assert.equal(f.queue.forVideo('new'),null);
    assert.equal(f.count('processing_job_events'),0);
    f.db.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'audit failure'); END");
    f.db.exec("UPDATE processing_jobs SET status='processing' WHERE id='v'");
    assert.throws(()=>f.service.cancel('v',admin,true),/audit failure/);
    assert.equal(f.queue.job('v')?.cancel_requested,0);assert.deepEqual(f.signals,[]);
  }finally{f.db.close();}
});
test('worker cancellation completion is atomic and repeat-safe',()=>{
  const f=fixture();try{
    f.job('v',owner.id,0,'processing');f.service.cancel('v',owner);
    f.db.exec("CREATE TRIGGER reject_finish BEFORE INSERT ON processing_job_events WHEN NEW.event_type='cancelled' BEGIN SELECT RAISE(ABORT,'finish failure'); END");
    assert.throws(()=>f.queue.finishCancelled('v'),/finish failure/);
    assert.equal(f.queue.job('v')?.status,'processing');assert.equal(f.queue.job('v')?.cancel_requested,1);
    f.db.exec('DROP TRIGGER reject_finish');
    f.queue.finishCancelled('v');f.queue.finishCancelled('v');
    assert.equal(f.queue.job('v')?.status,'cancelled');assert.equal(f.count('processing_job_events'),2);
  }finally{f.db.close();}
});
