import type {DatabaseSync} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import {cleanText} from '../../text.ts';
import {parseTags} from '../studio/shared.ts';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import {UploadSessionError,type UploadSession} from './session-types.ts';

export type FinalizationPlan={session_id:string;video_id:string;job_id:string;video_name:string;thumb_name:string;created_at:string};

export function createFinalizationRepository({db,now,uid,notify,setVideoTags}:Pick<RouteDependencies,'db'|'now'|'uid'|'notify'|'setVideoTags'>){
  function quota(userId:string){
    const count=Number(db.prepare("SELECT COUNT(*) c FROM processing_jobs WHERE creator_id=? AND status IN ('queued','processing')").get(userId)?.c??0);
    if(count>=5)throw new UploadSessionError(429,'У вас уже 5 видео в очереди/обработке. Дождитесь хотя бы одного результата.');
  }
  const plan=(id:string)=>(db.prepare('SELECT * FROM upload_finalizations WHERE session_id=?').get(id) as FinalizationPlan|undefined)??null;
  return {
    plan,
    pending:()=>db.prepare('SELECT f.session_id,s.user_id FROM upload_finalizations f JOIN upload_sessions s ON s.id=f.session_id WHERE s.status=\'assembling\'').all() as {session_id:string;user_id:string}[],
    begin(row:UploadSession,p:FinalizationPlan){
      inTransaction(db,'write',()=>{
        quota(row.user_id);
        const changed=db.prepare("UPDATE upload_sessions SET status='assembling',received_bytes=?,updated_at=?,error=NULL WHERE id=? AND user_id=? AND status='uploading'").run(row.file_size,now(),row.id,row.user_id);
        if(Number(changed.changes)!==1)throw new UploadSessionError(409,'Состояние загрузки изменилось');
        db.prepare('INSERT INTO upload_finalizations(session_id,video_id,job_id,video_name,thumb_name,created_at) VALUES (?,?,?,?,?,?)').run(p.session_id,p.video_id,p.job_id,p.video_name,p.thumb_name,p.created_at);
      });
    },
    restore(row:UploadSession){
      inTransaction(db,'write',()=>{
        const changed=db.prepare("UPDATE upload_sessions SET status='uploading',received_bytes=?,updated_at=?,error=NULL WHERE id=? AND status='assembling'").run(row.file_size,now(),row.id);
        if(Number(changed.changes)!==1)throw new UploadSessionError(409,'Состояние загрузки изменилось');
        db.prepare('DELETE FROM upload_finalizations WHERE session_id=?').run(row.id);
      });
    },
    commit(row:UploadSession,p:FinalizationPlan,sourceUrl:string,thumbUrl:string){
      inTransaction(db,'write',()=>{
        quota(row.user_id);
        if(!plan(row.id))throw new UploadSessionError(409,'Журнал завершения отсутствует');
        const stamp=now(),title=cleanText(row.title,140);
        let tags:string[]=[];
        try{tags=parseTags(JSON.parse(row.tags||'[]'),true);}catch{tags=parseTags(undefined,true);}
        db.prepare(`INSERT INTO videos (id,creator_id,title,description,video_url,thumbnail_url,category,visibility,status,published_at,created_at,original_video_url,hls_master_url,processing_progress,processing_stage,updated_at,thumbnail_source)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(p.video_id,row.user_id,title,cleanText(row.description),sourceUrl,thumbUrl||'/video-placeholder.svg',row.category,row.visibility,'processing',stamp,stamp,sourceUrl,'',0,'queued',stamp,thumbUrl?'upload':'auto');
        setVideoTags(p.video_id,tags,'user');
        db.prepare("INSERT INTO processing_jobs (id,video_id,creator_id,type,status,stage,progress,priority,attempts,queued_at) VALUES (?,?,?,'transcode','queued','queued',0,0,0,?)").run(p.job_id,p.video_id,row.user_id,stamp);
        db.prepare('INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)').run(uid(),p.job_id,p.video_id,'queued','queued',0,'Видео загружено и поставлено в очередь',stamp);
        notify(row.user_id,'video_queued','«'+title+'» полностью загружено и поставлено в очередь обработки.',{targetType:'video',targetId:p.video_id});
        const changed=db.prepare("UPDATE upload_sessions SET status='completed',video_id=?,received_bytes=?,updated_at=?,error=NULL WHERE id=? AND status='assembling'").run(p.video_id,row.file_size,stamp,row.id);
        if(Number(changed.changes)!==1)throw new UploadSessionError(409,'Состояние загрузки изменилось');
        db.prepare('DELETE FROM upload_finalizations WHERE session_id=?').run(row.id);
      });
    }
  };
}
