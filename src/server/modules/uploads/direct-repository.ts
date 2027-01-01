import {inTransaction} from '../../database/transaction.ts';
import {assertQueueCapacity,insertQueuedJob} from '../processing/repository.ts';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
export type IngestActor={id:string;username:string;display_name:string};
export type NewVideo={id:string;jobId:string|null;actor:IngestActor;title:string;description:string;category:string;visibility:string;sourceUrl:string;thumbUrl:string;tags:string[];stamp:string};
export function createDirectUploadRepository({db,uid,notify,setVideoTags}:Pick<RouteDependencies,'db'|'uid'|'notify'|'setVideoTags'>){
  return {
    insert(v:NewVideo){
      inTransaction(db,'write',()=>{
        const local=!!v.jobId;
        if(local)assertQueueCapacity(db,v.actor.id);
        db.prepare(`INSERT INTO videos (id,creator_id,title,description,video_url,thumbnail_url,category,visibility,status,published_at,created_at,original_video_url,hls_master_url,processing_progress,processing_stage,updated_at,thumbnail_source)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.id,v.actor.id,v.title,v.description,v.sourceUrl,v.thumbUrl||'/video-placeholder.svg',v.category,v.visibility,local?'processing':'published',v.stamp,v.stamp,v.sourceUrl,'',local?0:100,local?'queued':'source-only',v.stamp,v.thumbUrl?'upload':'auto');
        setVideoTags(v.id,v.tags,'user');
        if(v.jobId){
          insertQueuedJob(db,v.jobId,v.id,v.actor.id,v.stamp);
          db.prepare('INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)').run(uid(),v.jobId,v.id,'queued','queued',0,'Видео принято и поставлено в очередь',v.stamp);
          notify(v.actor.id,'video_queued','«'+v.title+'» принято и поставлено в очередь обработки.',{targetType:'video',targetId:v.id});
        }else{
          notify(v.actor.id,'video_ready','«'+v.title+'» опубликовано как внешний источник.',{targetType:'video',targetId:v.id});
          // Do not announce private or link-only publications to subscribers.
          if(v.visibility==='public'){
            const followers=db.prepare('SELECT follower_id FROM follows WHERE creator_id=?').all(v.actor.id) as {follower_id:string}[];
            for(const f of followers)notify(f.follower_id,'new_video',v.actor.display_name+' (@'+v.actor.username+') выпустил «'+v.title+'».',{actorId:v.actor.id,targetType:'video',targetId:v.id});
          }
        }
      });
    }
  };
}
