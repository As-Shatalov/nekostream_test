import type {DatabaseSync} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';

export const MAX_ACTIVE_JOBS=5;
export const QUEUE_FULL_MESSAGE='У вас уже 5 видео в очереди/обработке. Дождитесь хотя бы одного результата.';
export class QueueError extends Error {
  constructor(public readonly status:400|404|409|429,message:string){super(message);}
}
export type ClaimedJob={id:string;video_id:string;creator_id:string;attempts:number};
export type QueueJob=ClaimedJob&{status:string;progress:number;priority:number;queued_at:string;cancel_requested:number;title:string;moderation_state:string;original_video_url:string;video_url:string};
export type QueueVideo={id:string;creator_id:string;title:string;original_video_url:string;video_url:string;moderation_state:string};

export function activeJobCount(db:DatabaseSync,userId:string){
  return Number(db.prepare("SELECT COUNT(*) c FROM processing_jobs WHERE creator_id=? AND status IN ('queued','processing')").get(userId)?.c??0);
}
export function assertQueueCapacity(db:DatabaseSync,userId:string){
  if(activeJobCount(db,userId)>=MAX_ACTIVE_JOBS)throw new QueueError(429,QUEUE_FULL_MESSAGE);
}
// Call insertQueuedJob only inside the caller's write transaction.
export function insertQueuedJob(db:DatabaseSync,id:string,videoId:string,creatorId:string,stamp:string){
  db.prepare("INSERT INTO processing_jobs (id,video_id,creator_id,type,status,stage,progress,priority,attempts,queued_at) VALUES (?,?,?,'transcode','queued','queued',0,0,0,?)").run(id,videoId,creatorId,stamp);
}
export function createProcessingRepository(db:DatabaseSync,now:()=>string,uid:()=>string){
  const jobSelect='SELECT pj.*,v.title,v.moderation_state,v.original_video_url,v.video_url FROM processing_jobs pj JOIN videos v ON v.id=pj.video_id';
  function findJob(id:string){return (db.prepare(jobSelect+' WHERE pj.id=?').get(id) as QueueJob|undefined)??null;}
  function findVideoJob(id:string){return (db.prepare(jobSelect+' WHERE pj.video_id=?').get(id) as QueueJob|undefined)??null;}
  function finishCancelled(job:QueueJob,message:string){
    const stamp=now();
    const changed=db.prepare("UPDATE processing_jobs SET status='cancelled',stage='cancelled',cancel_requested=0,worker_id=NULL,completed_at=?,error=NULL WHERE id=? AND status IN ('queued','processing')").run(stamp,job.id);
    if(Number(changed.changes)!==1)return;
    db.prepare("UPDATE videos SET video_url=original_video_url,status=?,processing_stage='cancelled',processing_error=NULL,updated_at=? WHERE id=?").run(job.moderation_state==='removed'?'blocked':'published',stamp,job.video_id);
    event(job,'cancelled','cancelled',0,message,stamp);
  }
  function event(job:ClaimedJob,type:string,stage:string,progress:number,message:string,stamp=now()){
    db.prepare('INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)').run(uid(),job.id,job.video_id,type,stage,progress,message,stamp);
  }
  return {
    transaction<T>(work:()=>T){return inTransaction(db,'write',work);},
    job:findJob,
    forVideo:findVideoJob,
    video(id:string){return (db.prepare('SELECT id,creator_id,title,original_video_url,video_url,moderation_state FROM videos WHERE id=?').get(id) as QueueVideo|undefined)??null;},
    quota(userId:string){assertQueueCapacity(db,userId);},
    event,
    insert(id:string,videoId:string,creatorId:string,stamp:string){insertQueuedJob(db,id,videoId,creatorId,stamp);},
    reset(job:QueueJob,stamp:string){
      const changed=db.prepare("UPDATE processing_jobs SET status='queued',stage='queued',progress=0,error=NULL,technical_error='',encoder_name='',encoder_kind='',fallback_used=0,cancel_requested=0,worker_id=NULL,started_at=NULL,completed_at=NULL,queued_at=? WHERE id=? AND status IN ('completed','failed','cancelled')").run(stamp,job.id);
      if(Number(changed.changes)!==1)throw new QueueError(409,'Задание уже активно');
    },
    markVideoQueued(id:string,source:string,stamp:string){
      db.prepare("UPDATE videos SET original_video_url=?,status='processing',processing_stage='queued',processing_progress=0,processing_error=NULL,updated_at=? WHERE id=?").run(source,stamp,id);
    },
    cancelQueued(job:QueueJob,stamp:string){
      const changed=db.prepare("UPDATE processing_jobs SET status='cancelled',stage='cancelled',cancel_requested=0,completed_at=?,worker_id=NULL WHERE id=? AND status='queued'").run(stamp,job.id);
      if(Number(changed.changes)!==1)throw new QueueError(409,'Состояние задания изменилось');
      db.prepare("UPDATE videos SET video_url=original_video_url,status=?,processing_stage='cancelled',processing_error=NULL,updated_at=? WHERE id=?").run(job.moderation_state==='removed'?'blocked':'published',stamp,job.video_id);
    },
    requestCancel(job:QueueJob){
      return Number(db.prepare("UPDATE processing_jobs SET cancel_requested=1 WHERE id=? AND status='processing' AND cancel_requested=0").run(job.id).changes)===1;
    },
    detail(videoId:string){
      const job=db.prepare('SELECT id,status,stage,progress,error,technical_error,encoder_name,encoder_kind,fallback_used,cancel_requested,attempts,queued_at,started_at,completed_at FROM processing_jobs WHERE video_id=?').get(videoId);
      if(!job)return null;
      const history=db.prepare('SELECT id,event_type,stage,progress,message,created_at FROM processing_job_events WHERE job_id=? ORDER BY created_at DESC,id DESC LIMIT 40').all(String(job.id));
      return {...job,history:history.reverse()};
    },
    position(videoId:string){
      const job=findVideoJob(videoId);
      if(!job||job.status!=='queued'||job.cancel_requested)return null;
      // Nominal priority/FIFO position, not a prediction of fair scheduling.
      return Number(db.prepare("SELECT COUNT(*) c FROM processing_jobs WHERE status='queued' AND cancel_requested=0 AND (priority>? OR (priority=? AND (queued_at<? OR (queued_at=? AND id<?))))").get(job.priority,job.priority,job.queued_at,job.queued_at,job.id)?.c??0)+1;
    },
    finishCancelled(id:string){
      inTransaction(db,'write',()=>{const job=findJob(id);if(job?.status==='processing')finishCancelled(job,'Обработка отменена; исходник сохранён');});
    },
    recoverInterrupted(){
      // Single API/worker process only. Do not recover another live worker.
      inTransaction(db,'write',()=>{
        const rows=db.prepare(jobSelect+" WHERE pj.status IN ('queued','processing') AND pj.cancel_requested=1").all() as QueueJob[];
        for(const job of rows)finishCancelled(job,'Запрос отмены сохранён после перезапуска');
        db.prepare("UPDATE processing_jobs SET status='queued',stage='queued',progress=0,worker_id=NULL,started_at=NULL WHERE status='processing'").run();
      });
    },
    claim(workerId:string,lastCreatorId:string|null):ClaimedJob|null{
      return inTransaction(db,'write',()=>{
        const row=db.prepare(`SELECT pj.id,pj.video_id,pj.creator_id,pj.attempts FROM processing_jobs pj
          WHERE pj.status='queued' AND pj.cancel_requested=0
          ORDER BY (SELECT COUNT(*) FROM processing_jobs active WHERE active.creator_id=pj.creator_id AND active.status='processing') ASC,
          CASE WHEN ? IS NOT NULL AND pj.creator_id=? THEN 1 ELSE 0 END ASC,pj.priority DESC,pj.queued_at ASC,pj.id ASC LIMIT 1`).get(lastCreatorId,lastCreatorId) as ClaimedJob|undefined;
        if(!row)return null;
        const changed=db.prepare("UPDATE processing_jobs SET status='processing',stage='starting',progress=0,attempts=attempts+1,worker_id=?,started_at=?,completed_at=NULL,error=NULL,technical_error='' WHERE id=? AND status='queued' AND cancel_requested=0").run(workerId,now(),row.id);
        return Number(changed.changes)===1?row:null;
      });
    }
  };
}
