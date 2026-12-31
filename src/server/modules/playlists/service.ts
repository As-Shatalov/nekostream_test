import {cleanText} from '../../text.ts';
import {EngagementError} from '../engagement/types.ts';
import type {PlaylistRepository,PlaylistFields,PlaylistViewer,PlaylistTransaction} from './types.ts';
export function createPlaylistService({playlists,now,uid}:{playlists:PlaylistRepository;now:()=>string;uid:()=>string}){
  const owned=(tx:PlaylistTransaction,id:string,viewer:PlaylistViewer)=>{
    const row=tx.owned(id,viewer.id);
    if(!row)throw new EngagementError(404,'Плейлист не найден');
    return row;
  };
  const cleanTitle=(title:string)=>{
    const value=cleanText(title,100);
    if(!value)throw new EngagementError(400,'Название плейлиста не может быть пустым');
    return value;
  };
  return {
    list(viewer:PlaylistViewer,videoId:string){return playlists.transaction('read',tx=>({playlists:tx.list(viewer,videoId)}));},
    create(viewer:PlaylistViewer,data:PlaylistFields){
      return playlists.transaction('write',tx=>{
        const stamp=now(),id=uid();
        tx.insert({...data,id,owner_id:viewer.id,title:cleanTitle(data.title),description:cleanText(data.description,1000),created_at:stamp,updated_at:stamp});
        return {playlist:owned(tx,id,viewer)};
      });
    },
    update(id:string,viewer:PlaylistViewer,data:Partial<PlaylistFields>){
      return playlists.transaction('write',tx=>{
        const current=owned(tx,id,viewer);
        tx.update(id,viewer.id,{title:data.title===undefined?current.title:cleanTitle(data.title),description:data.description===undefined?current.description:cleanText(data.description,1000),visibility:data.visibility??current.visibility},now());
        return {playlist:owned(tx,id,viewer)};
      });
    },
    remove(id:string,viewer:PlaylistViewer){
      return playlists.transaction('write',tx=>{owned(tx,id,viewer);tx.remove(id,viewer.id);return {ok:true as const};});
    },
    detail(id:string,viewer:PlaylistViewer|null){
      return playlists.transaction('read',tx=>{
        const playlist=tx.detail(id);
        if(!playlist||(playlist.visibility==='private'&&viewer?.id!==playlist.owner_id))throw new EngagementError(404,'Плейлист не найден');
        return {playlist,videos:tx.videos(id,viewer)};
      });
    },
    toggleItem(id:string,videoId:string,viewer:PlaylistViewer){
      return playlists.transaction('write',tx=>{
        owned(tx,id,viewer);
        const old=tx.contains(id,videoId);
        if(!old&&!tx.canAdd(videoId,viewer))throw new EngagementError(404,'Видео не найдено');
        tx.toggleItem(id,videoId,!old,now());
        return {active:!old};
      });
    },
    creator(username:string,viewer:PlaylistViewer|null){
      return playlists.transaction('read',tx=>{
        const creator=tx.creator(username);
        if(!creator)throw new EngagementError(404,'Автор не найден');
        return {creator,videos:tx.creatorVideos(creator.id),playlists:tx.creatorPlaylists(creator.id),viewer:{following:!!viewer&&tx.following(viewer.id,creator.id),isOwner:viewer?.id===creator.id}};
      });
    }
  };
}
