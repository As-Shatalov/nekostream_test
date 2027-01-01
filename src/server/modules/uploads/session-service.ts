import {existsSync,statSync} from 'node:fs';
import {cleanText} from '../../text.ts';
import type {LocalStorageAdapter} from '../../storage.ts';
import {looksLikeImage} from '../../file-signatures.ts';
import {withUploadSessionLock} from '../../upload-session-lock.ts';
import {storeUploadChunk} from '../../upload-chunks.ts';
import {parseTags} from '../studio/shared.ts';
import {UPLOAD_CHUNK_BYTES,UPLOAD_SESSION_TTL_MS,safeVideoExtensionFromMetadata} from './config.ts';
import {UploadSessionError,type UploadSessionRepository,type UploadSession,type UploadCreate,type UploadMetadata} from './session-types.ts';

export function publicUploadSession(row:UploadSession){
  return {id:row.id,fileName:row.file_name,fileSize:Number(row.file_size||0),mimeType:row.mime_type,receivedBytes:Number(row.received_bytes||0),status:row.status,videoId:row.video_id||null,error:row.error||null,createdAt:row.created_at,updatedAt:row.updated_at};
}
export function createUploadSessionService({sessions,storage,now,uid,assertCategory,clock=Date.now}:{sessions:UploadSessionRepository;storage:Pick<LocalStorageAdapter,'localPath'|'write'|'remove'>;now:()=>string;uid:()=>string;assertCategory:(name:string)=>string;clock?:()=>number}){
  const path=(name:string)=>storage.localPath('upload-sessions',name);
  const remove=async(name:string)=>{if(name)await storage.remove('upload-sessions',[name]);};
  const bestEffortRemove=async(name:string)=>{try{await remove(name);}catch(error){console.error('[upload] Не удалось удалить временный файл:',error);}};
  const validate=<T>(work:()=>T):T=>{
    try{return work();}catch(error){throw new UploadSessionError(400,error instanceof Error?error.message:'Некорректные данные загрузки');}
  };
  const normalize=(data:UploadMetadata):UploadMetadata=>({title:cleanText(data.title,140),description:cleanText(data.description),category:validate(()=>assertCategory(data.category)),visibility:data.visibility,tags:parseTags(data.tags)});
  // Call only inside the same session lock used by storeUploadChunk.
  function readLocked(id:string,userId:string){
    const row=sessions.find(id,userId);
    if(!row)return null;
    // During assembly the original may legitimately be in uploads.
    if(row.status==='uploading'){
      const file=path(row.temp_name),size=existsSync(file)?statSync(file).size:0;
      if(size!==Number(row.received_bytes||0)){
        const stamp=now();sessions.progress(id,userId,size,stamp);
        row.received_bytes=size;row.updated_at=stamp;
      }
    }
    return row;
  }
  function required(id:string,userId:string){
    const row=readLocked(id,userId);
    if(!row)throw new UploadSessionError(404,'Сессия загрузки не найдена');
    return row;
  }
  function uploading(row:UploadSession,message:string){
    if(row.status!=='uploading')throw new UploadSessionError(409,message);
  }
  async function cleanup(){
    const cutoff=new Date(clock()-UPLOAD_SESSION_TTL_MS).toISOString();
    for(const id of sessions.stale(cutoff))await withUploadSessionLock(id,async()=>{
      const row=sessions.findStale(id,cutoff);
      if(!row)return;
      // An interrupted assembly may have moved the source. Keep its DB row
      // for operator recovery instead of deleting evidence of the session.
      if(row.status==='assembling')return;
      if(row.status!=='completed'){await remove(row.temp_name);await remove(row.thumbnail_temp_name);}
      sessions.remove(id);
    });
  }
  return {
    owns:(id:string,user:string)=>!!sessions.find(id,user),
    readLocked,
    async create(userId:string,data:UploadCreate){
      return withUploadSessionLock('upload-owner:'+userId,async()=>{
        if(sessions.activeCount(userId)>=3)throw new UploadSessionError(429,'У вас уже 3 незавершённые загрузки. Завершите или отмените одну из них.');
        validate(()=>safeVideoExtensionFromMetadata(data.fileName,data.mimeType));
        const metadata=normalize(data),id=uid(),name=id+'.part',stamp=now();
        const row:UploadSession={id,user_id:userId,file_name:cleanText(data.fileName,255),file_size:data.fileSize,mime_type:data.mimeType,temp_name:name,thumbnail_temp_name:'',received_bytes:0,title:metadata.title,description:metadata.description,category:metadata.category,visibility:metadata.visibility,tags:JSON.stringify(metadata.tags),status:'uploading',video_id:null,error:null,created_at:stamp,updated_at:stamp};
        await storage.write('upload-sessions',[name],Buffer.alloc(0),true);
        try{sessions.insert(row);}catch(error){await bestEffortRemove(name);throw error;}
        return publicUploadSession(row);
      });
    },
    get:(id:string,user:string)=>withUploadSessionLock(id,()=>publicUploadSession(required(id,user))),
    update:(id:string,user:string,data:UploadMetadata)=>withUploadSessionLock(id,()=>{
      const row=required(id,user);uploading(row,'Метаданные можно менять только пока файл загружается');
      sessions.metadata(id,normalize(data),now());
      return publicUploadSession(required(id,user));
    }),
    thumbnail:(id:string,user:string,file?:{mimetype:string;buffer:Buffer})=>withUploadSessionLock(id,async()=>{
      const row=required(id,user);uploading(row,'Обложку можно менять только пока файл загружается');
      if(!file)throw new UploadSessionError(400,'Файл обложки не передан');
      if(!['image/jpeg','image/png','image/webp'].includes(file.mimetype)||file.buffer.length>15*1024*1024)throw new UploadSessionError(400,'Недопустимый формат или размер обложки');
      const ext=file.mimetype==='image/png'?'.png':file.mimetype==='image/webp'?'.webp':'.jpg';
      const name=id+'-thumb-'+uid()+ext;
      await storage.write('upload-sessions',[name],file.buffer,true);
      try{
        if(!looksLikeImage(path(name)))throw new UploadSessionError(400,'Обложка не похожа на JPEG, PNG или WebP');
        sessions.thumbnail(id,name,now());
      }catch(error){await bestEffortRemove(name);throw error;}
      await bestEffortRemove(row.thumbnail_temp_name);
      return {ok:true as const};
    }),
    async chunk(id:string,user:string,offset:number,chunk:Buffer){
      const result=await storeUploadChunk({sessionId:id,offset,chunk,maxChunkBytes:UPLOAD_CHUNK_BYTES,loadSession:()=>sessions.find(id,user),filePath:row=>path(row.temp_name),saveProgress:bytes=>sessions.progress(id,user,bytes,now(),true)});
      return result.kind==='completed'?publicUploadSession(result.session):{id:result.id,receivedBytes:result.receivedBytes,fileSize:result.fileSize,complete:result.complete};
    },
    cancel:(id:string,user:string)=>withUploadSessionLock(id,async()=>{
      const row=required(id,user);
      if(row.status==='completed'||row.status==='assembling')throw new UploadSessionError(409,'Загрузку в этом состоянии отменить нельзя');
      sessions.cancel(id,now());
      await bestEffortRemove(row.temp_name);await bestEffortRemove(row.thumbnail_temp_name);
      return {ok:true as const};
    }),
    cleanup,
    startCleanup(){
      const run=()=>void cleanup().catch(error=>console.error('[upload] Не удалось очистить старые загрузки:',error));
      run();const timer=setInterval(run,60*60*1000);timer.unref();return ()=>clearInterval(timer);
    }
  };
}
