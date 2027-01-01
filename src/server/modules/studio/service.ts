import {cleanText} from '../../text.ts';
import {parseTags} from './shared.ts';
import {StudioError,type StudioMetadata} from './types.ts';
import type {createStudioRepository} from './repository.ts';
import type {createProcessingService} from '../processing/service.ts';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
export function createStudioService({repository,processing,now,assertCategory,sourceSize,generate}:{
  repository:ReturnType<typeof createStudioRepository>;
  processing:Pick<ReturnType<typeof createProcessingService>,'detail'|'position'>;
  now:()=>string;assertCategory:(name:string)=>string;
  sourceSize:(url:string)=>number|null;
  generate:RouteDependencies['createVideoThumbnailCandidate'];
}){
  function editable(id:string,userId:string){
    const row=repository.owned(id,userId);
    // Creator changes must not override a moderation restriction.
    if(row.moderation_state&&row.moderation_state!=='active')throw new StudioError(409,'Видео ограничено модерацией');
    return row;
  }
  function thumbnailEditable(id:string,userId:string){
    const row=editable(id,userId);
    if(repository.activeJob(id))throw new StudioError(409,'Дождись завершения текущей обработки, затем выбирай кадр обложки.');
    return row;
  }
  return {
    list(userId:string){return repository.transaction('read',()=>({videos:repository.list(userId).map(video=>({...video,job:processing.detail(video.id),queuePosition:processing.position(video.id),thumbnailCandidates:repository.candidates(video.id)}))}));},
    thumbnails:(id:string,userId:string)=>repository.transaction('read',()=>repository.thumbnails(id,userId)),
    status(id:string,userId:string){
      return repository.transaction('read',()=>{
        const {video,variants}=repository.status(id,userId);
        const source=String(video.original_video_url||video.video_url||''),local=source.startsWith('/uploads/');
        const fileBytes=local?sourceSize(source):null;
        const stored=local?fileBytes!==null:null;
        return {...video,source:local?'local':'remote',stored,fileBytes,ready:video.status==='published'&&(!local||stored===true),job:processing.detail(id),variants,queuePosition:processing.position(id)};
      });
    },
    update(id:string,userId:string,data:StudioMetadata){
      return repository.transaction('write',()=>{
        editable(id,userId);
        const title=cleanText(data.title,140);
        if(!title)throw new StudioError(400,'Название видео не может быть пустым');
        return repository.update(id,userId,{...data,title,description:cleanText(data.description),category:assertCategory(data.category),tags:parseTags(data.tags)},now());
      });
    },
    select(id:string,userId:string,candidateId:string){
      return repository.transaction('write',()=>{thumbnailEditable(id,userId);return repository.select(id,candidateId,now());});
    },
    async generate(id:string,userId:string,timestamp:number,select:boolean){
      const row=thumbnailEditable(id,userId);
      const duration=Number(row.duration_seconds||0);
      const time=duration>0?Math.min(timestamp,Math.max(0,duration-0.1)):timestamp;
      // Do not change the selected thumbnail in an async transcoder callback.
      const candidate=await generate(id,time,false);
      repository.transaction('write',()=>{
        thumbnailEditable(id,userId);
        if(select)repository.select(id,candidate.id,now());
      });
      return {candidate,selected:select};
    }
  };
}
