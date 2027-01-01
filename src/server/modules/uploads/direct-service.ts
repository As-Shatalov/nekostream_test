import {statSync} from 'node:fs';
import {cleanText} from '../../text.ts';
import {looksLikeVideo,looksLikeImage} from '../../file-signatures.ts';
import type {LocalStorageAdapter} from '../../storage.ts';
import {parseTags} from '../studio/shared.ts';
import {UploadSessionError} from './session-types.ts';
import {directUploadSchema} from './direct-validation.ts';
import type {createDirectUploadRepository,IngestActor} from './direct-repository.ts';
export type IncomingFile={filename:string;size:number};

export function createDirectUploadService({repository,storage,now,uid,assertCategory}:{
  repository:ReturnType<typeof createDirectUploadRepository>;
  storage:Pick<LocalStorageAdapter,'localPath'|'publicUrl'|'remove'>;
  now:()=>string;uid:()=>string;assertCategory:(name:string)=>string;
}){
  return {
    async ingest(actor:IngestActor,raw:unknown,video?:IncomingFile,thumb?:IncomingFile){
      // Multer supplies server-generated keys, never use a client-supplied path.
      try{
        const data=directUploadSchema.parse(raw);
        const category=assertCategory(data.category);
        if(video){
          const path=storage.localPath('uploads',video.filename);
          if(!statSync(path).isFile()||!looksLikeVideo(path))throw new UploadSessionError(400,'Содержимое видеофайла не совпадает с допустимым контейнером MP4/WebM/HLS.');
        }
        if(thumb){
          const path=storage.localPath('uploads',thumb.filename);
          if(!statSync(path).isFile()||!looksLikeImage(path))throw new UploadSessionError(400,'Обложка не похожа на JPEG/PNG/WebP');
        }
        const remote=data.videoUrl?.trim()||'';
        if(remote){
          const url=new URL(remote);
          if(!['http:','https:'].includes(url.protocol))throw new UploadSessionError(400,'URL видео должен использовать http(s)');
        }
        const sourceUrl=video?storage.publicUrl('uploads',video.filename):remote;
        if(!sourceUrl)throw new UploadSessionError(400,'Добавь видеофайл или URL');
        const id=uid(),jobId=video?uid():null;
        const result={id,jobId,status:video?'processing':'published',source:video?'local':'remote',bytes:video?.size||null};
        repository.insert({id,jobId,actor,title:cleanText(data.title,140),description:cleanText(data.description),category,visibility:data.visibility,sourceUrl,thumbUrl:thumb?storage.publicUrl('uploads',thumb.filename):'',tags:parseTags(data.tags,true),stamp:now()});
        return result;
      }catch(error){
        // Only files owned by this request, and only before successful commit.
        for(const file of [video,thumb])if(file){
          try{await storage.remove('uploads',[file.filename]);}
          catch(cleanupError){console.error('[upload] Не удалось удалить отклонённый файл:',cleanupError);}
        }
        throw error;
      }
    }
  };
}
