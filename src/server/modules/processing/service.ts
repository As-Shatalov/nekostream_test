import {QueueError,type createProcessingRepository,type QueueJob} from './repository.ts';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
export function createProcessingService({queue,now,uid,notify,audit,sourceExists,signalCancel}:{
  queue:ReturnType<typeof createProcessingRepository>;now:()=>string;uid:()=>string;
  notify:RouteDependencies['notify'];audit:RouteDependencies['audit'];
  sourceExists:(url:string)=>boolean;signalCancel:(id:string)=>void;
}){
  type Actor={id:string;username:string};
  function sourceFor(video:{original_video_url:string;video_url:string;moderation_state:string}){
    if(video.moderation_state==='removed')throw new QueueError(409,'Видео заблокировано модерацией');
    const source=String(video.original_video_url||video.video_url||'');
    if(!source.startsWith('/uploads/'))throw new QueueError(400,'Повторная обработка доступна только для локально загруженного исходника');
    if(!sourceExists(source))throw new QueueError(409,'Исходный файл больше не найден в uploads');
    return source;
  }
  function inactive(job:QueueJob|null){
    if(job&&['queued','processing'].includes(job.status))throw new QueueError(409,'Видео уже находится в очереди или обрабатывается');
  }
  return {
    detail:(videoId:string)=>queue.detail(videoId),
    position:(videoId:string)=>queue.position(videoId),
    reprocess(videoId:string,actor:Actor){
      return queue.transaction(()=>{
        const video=queue.video(videoId);
        if(!video||video.creator_id!==actor.id)throw new QueueError(404,'Видео не найдено');
        const existing=queue.forVideo(videoId);inactive(existing);
        const source=sourceFor(video);queue.quota(actor.id);
        const stamp=now(),jobId=existing?.id??uid();
        if(existing)queue.reset(existing,stamp);
        else queue.insert(jobId,videoId,actor.id,stamp);
        queue.markVideoQueued(videoId,source,stamp);
        queue.event({id:jobId,video_id:videoId,creator_id:actor.id,attempts:existing?.attempts??0},'retry','queued',0,'Автор повторно поставил видео в очередь',stamp);
        notify(actor.id,'video_queued','«'+video.title+'» повторно поставлено в очередь обработки.',{targetType:'video',targetId:videoId});
        return {ok:true as const,jobId};
      });
    },
    adminRetry(id:string,actor:Actor){
      return queue.transaction(()=>{
        const job=queue.job(id);if(!job)throw new QueueError(404,'Задание не найдено');
        inactive(job);const source=sourceFor(job),stamp=now();
        // Preserve the administrator's ability to override creator quota.
        queue.reset(job,stamp);queue.markVideoQueued(job.video_id,source,stamp);
        queue.event(job,'retry','queued',0,'Admin '+actor.username+' повторил задачу',stamp);
        audit(actor.id,'admin.processing.retry','video',job.video_id,{jobId:id});
        return {ok:true as const};
      });
    },
    cancel(id:string,actor:Actor,admin=false){
      const result=queue.transaction(()=>{
        const job=queue.job(id);
        if(!job||(!admin&&job.creator_id!==actor.id))throw new QueueError(404,'Задание не найдено');
        if(!['queued','processing'].includes(job.status))throw new QueueError(409,'Это задание уже нельзя отменить');
        if(job.status==='queued'){
          const stamp=now();queue.cancelQueued(job,stamp);
          queue.event(job,'cancelled','cancelled',job.progress,admin?'Отменено администратором @'+actor.username:'Задание отменено до запуска FFmpeg',stamp);
          if(!admin)notify(actor.id,'processing_warning','Обработка «'+job.title+'» отменена. Исходник сохранён.',{targetType:'video',targetId:job.video_id});
        }else if(queue.requestCancel(job)){
          queue.event(job,'cancel_requested','cancel-requested',0,'Пользователь запросил отмену обработки');
        }
        if(admin)audit(actor.id,'admin.processing.cancel','video',job.video_id,{jobId:id});
        return {ok:true as const,status:job.status==='queued'?'cancelled' as const:'cancelling' as const};
      });
      // Runtime signal only after durable commit. The worker also polls the flag.
      if(result.status==='cancelling'){
        try{signalCancel(id);}catch(error){console.error('[queue] Не удалось передать сигнал отмены:',error);}
      }
      return result;
    }
  };
}
