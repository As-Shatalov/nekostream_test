import {existsSync,statSync} from 'node:fs';
import {extname} from 'node:path';
import type {LocalStorageAdapter} from '../../storage.ts';
import {withUploadSessionLock} from '../../upload-session-lock.ts';
import {looksLikeVideo,looksLikeImage} from '../../file-signatures.ts';
import {safeVideoExtensionFromMetadata} from './config.ts';
import {UploadSessionError,type UploadSessionRepository,type UploadSession} from './session-types.ts';
import type {createFinalizationRepository,FinalizationPlan} from './finalization-repository.ts';

export function createFinalizationService({sessions,journal,storage,now,uid}:{
  sessions:UploadSessionRepository;journal:ReturnType<typeof createFinalizationRepository>;
  storage:Pick<LocalStorageAdapter,'localPath'|'move'|'publicUrl'>;now:()=>string;uid:()=>string;
}){
  const pair=(source:string,dest:string)=>({source,dest,temp:storage.localPath('upload-sessions',source),final:storage.localPath('uploads',dest)});
  function locate(p:ReturnType<typeof pair>){
    const a=existsSync(p.temp),b=existsSync(p.final);
    if(a===b)throw new UploadSessionError(409,'Неоднозначное состояние файлов загрузки. Требуется проверка оператором.');
    return a?p.temp:p.final;
  }
  function inspect(row:UploadSession,p:FinalizationPlan){
    const video=pair(row.temp_name,p.video_name);
    const file=locate(video);
    if(statSync(file).size!==row.file_size||!looksLikeVideo(file))throw new UploadSessionError(409,'Исходный файл повреждён или имеет неверный размер');
    const thumb=p.thumb_name?pair(row.thumbnail_temp_name,p.thumb_name):null;
    if(thumb&&!looksLikeImage(locate(thumb)))throw new UploadSessionError(409,'Обложка повреждена');
    return {video,thumb};
  }
  async function move(p:ReturnType<typeof pair>,forward:boolean){
    const existing=locate(p);
    if(forward&&existing===p.temp)await storage.move('upload-sessions',[p.source],'uploads',[p.dest]);
    if(!forward&&existing===p.final)await storage.move('uploads',[p.dest],'upload-sessions',[p.source]);
  }
  async function recoverLocked(row:UploadSession,p:FinalizationPlan){
    const {video,thumb}=inspect(row,p);
    await move(video,false);
    if(thumb)await move(thumb,false);
    journal.restore(row);
  }
  return {
    complete(id:string,userId:string){
      return withUploadSessionLock(id,async()=>{
        const row=sessions.find(id,userId);
        if(!row)throw new UploadSessionError(404,'Сессия загрузки не найдена');
        if(row.status==='completed'&&row.video_id)return {statusCode:200,body:{id:row.video_id,status:'processing',resumed:true}};
        let p=journal.plan(id);
        if(row.status==='uploading'&&!p){
          const temp=storage.localPath('upload-sessions',row.temp_name);
          const size=existsSync(temp)?statSync(temp).size:0;
          if(size!==row.file_size){
            sessions.progress(id,userId,size,now());
            return {statusCode:409,body:{error:'Файл загружен не полностью',receivedBytes:size,fileSize:row.file_size}};
          }
          if(!looksLikeVideo(temp))throw new UploadSessionError(400,'Содержимое файла не похоже на поддерживаемое видео MP4/WebM/HLS');
          let ext:string;
          try{ext=safeVideoExtensionFromMetadata(row.file_name,row.mime_type);}catch{throw new UploadSessionError(400,'Допустимы MP4, WebM или HLS');}
          let thumbName='';
          if(row.thumbnail_temp_name){
            const thumb=storage.localPath('upload-sessions',row.thumbnail_temp_name);
            if(!existsSync(thumb)||!looksLikeImage(thumb))throw new UploadSessionError(409,'Обложка отсутствует или повреждена. Замени её перед завершением.');
            const e=extname(row.thumbnail_temp_name).toLowerCase();
            thumbName=uid()+(['.png','.webp'].includes(e)?e:'.jpg');
          }
          p={session_id:id,video_id:uid(),job_id:uid(),video_name:uid()+ext,thumb_name:thumbName,created_at:now()};
          // A collision must never be treated as an already moved file.
          if(existsSync(storage.localPath('uploads',p.video_name))||(p.thumb_name&&existsSync(storage.localPath('uploads',p.thumb_name))))throw new UploadSessionError(409,'Конфликт имён файлов');
          journal.begin(row,p);
        }else if(row.status!=='assembling'||!p)throw new UploadSessionError(409,'Загрузка находится в состоянии '+row.status+'; автоматическое завершение недоступно');
        // If a move or DB write fails, leave the durable plan in place.
        // Never delete source bytes or claim a rollback succeeded.
        const {video,thumb}=inspect(row,p);
        await move(video,true);
        if(thumb)await move(thumb,true);
        journal.commit(row,p,storage.publicUrl('uploads',p.video_name),p.thumb_name?storage.publicUrl('uploads',p.thumb_name):'');
        return {statusCode:201,body:{id:p.video_id,jobId:p.job_id,status:'processing',source:'chunked',bytes:row.file_size}};
      });
    },
    async recover(){
      // Roll back interrupted file moves, not publish or queue videos on startup.
      for(const item of journal.pending()){
        try{await withUploadSessionLock(item.session_id,async()=>{
          const row=sessions.find(item.session_id,item.user_id),p=journal.plan(item.session_id);
          if(row?.status==='assembling'&&p)await recoverLocked(row,p);
        });}catch(error){console.error('[upload] Не удалось восстановить сессию',item.session_id,error);}
      }
    }
  };
}
