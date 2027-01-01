import {inTransaction} from '../../database/transaction.ts';
import {videoSelect} from '../../http/video-query.ts';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import type {StudioMetadata,StudioVideo,StudioStatus,ThumbnailVideo,ThumbnailCandidate} from './types.ts';
import {StudioError} from './types.ts';
export function createStudioRepository({db,hydrateVideo,setVideoTags}:Pick<RouteDependencies,'db'|'hydrateVideo'|'setVideoTags'>){
  function owned(id:string,userId:string){
    const row=db.prepare(videoSelect+' WHERE v.id=? AND v.creator_id=?').get(id,userId) as StudioVideo|undefined;
    if(!row)throw new StudioError(404,'Видео не найдено');
    return row;
  }
  function candidates(id:string){
    return db.prepare('SELECT id,time_seconds,url,kind,created_at FROM video_thumbnail_candidates WHERE video_id=? ORDER BY time_seconds ASC,id ASC').all(id) as ThumbnailCandidate[];
  }
  return {
    owned,candidates,
    transaction<T>(mode:'read'|'write',work:()=>T){return inTransaction(db,mode,work);},
    list(userId:string){return (db.prepare(videoSelect+' WHERE v.creator_id=? ORDER BY v.created_at DESC').all(userId) as StudioVideo[]).map(row=>hydrateVideo(row));},
    thumbnails(id:string,userId:string){
      const video=db.prepare('SELECT id,title,thumbnail_url,thumbnail_source,thumbnail_time_seconds,original_video_url,video_url,duration_seconds FROM videos WHERE id=? AND creator_id=?').get(id,userId) as ThumbnailVideo|undefined;
      if(!video)throw new StudioError(404,'Видео не найдено');
      return {video,candidates:candidates(id)};
    },
    status(id:string,userId:string){
      const video=db.prepare('SELECT id,title,status,visibility,video_url,original_video_url,hls_master_url,thumbnail_url,processing_progress,processing_stage,processing_error,created_at FROM videos WHERE id=? AND creator_id=?').get(id,userId) as StudioStatus|undefined;
      if(!video)throw new StudioError(404,'Видео не найдено');
      const variants=db.prepare('SELECT height,width,bitrate,url FROM video_variants WHERE video_id=? ORDER BY height DESC').all(id);
      return {video,variants};
    },
    activeJob(id:string){return !!db.prepare("SELECT 1 FROM processing_jobs WHERE video_id=? AND status IN ('queued','processing')").get(id);},
    select(id:string,candidateId:string,stamp:string){
      const candidate=db.prepare('SELECT id,time_seconds,url,kind,created_at FROM video_thumbnail_candidates WHERE id=? AND video_id=?').get(candidateId,id) as ThumbnailCandidate|undefined;
      if(!candidate)throw new StudioError(404,'Кадр не найден');
      const timeSeconds=Number(candidate.time_seconds||0);
      db.prepare("UPDATE videos SET thumbnail_url=?,thumbnail_source='video',thumbnail_time_seconds=?,updated_at=? WHERE id=?").run(candidate.url,timeSeconds,stamp,id);
      return {ok:true as const,thumbnailUrl:candidate.url,timeSeconds};
    },
    update(id:string,userId:string,data:StudioMetadata,stamp:string){
      db.prepare('UPDATE videos SET title=?,description=?,category=?,visibility=?,updated_at=? WHERE id=? AND creator_id=?').run(data.title,data.description,data.category,data.visibility,stamp,id,userId);
      setVideoTags(id,data.tags,'user');
      return {video:hydrateVideo(owned(id,userId))};
    }
  };
}
