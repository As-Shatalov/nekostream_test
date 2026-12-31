import type {DatabaseSync} from 'node:sqlite';
import {videoSelect} from '../../http/video-query.ts';
import {canViewPlaylistVideo,playlistSummaryColumns,playlistVideoRowsQuery} from '../../playlist-access.ts';
import {discoveryVideoPredicate,type DiscoveryConfig} from '../../region-router.ts';
import {inTransaction} from '../../database/transaction.ts';
import type {Video,VideoRow} from '../videos/types.ts';
import type {PlaylistRepository,PlaylistTransaction,PlaylistRow,PlaylistSummary,PlaylistDetailRow,Creator,CreatorPlaylist} from './types.ts';
export function createPlaylistRepository(db:DatabaseSync,discovery:DiscoveryConfig,hydrate:(rows:VideoRow[])=>Video[]):PlaylistRepository {
  const predicate=discoveryVideoPredicate(discovery);
  const staff=(viewer:{role?:string}|null)=>!!viewer&&['admin','moderator'].includes(viewer.role??'');
  const tx:PlaylistTransaction={
    owned:(id,owner)=>db.prepare('SELECT * FROM playlists WHERE id=? AND owner_id=?').get(id,owner) as PlaylistRow|undefined??null,
    list(viewer,videoId){
      const base=`SELECT p.*, ${playlistSummaryColumns(staff(viewer)?'staff':'owner',predicate)}`;
      return (videoId
        ?db.prepare(base+`,(SELECT COUNT(*) FROM playlist_items pi WHERE pi.playlist_id=p.id AND pi.video_id=?) contains_video FROM playlists p WHERE p.owner_id=? ORDER BY p.updated_at DESC`).all(videoId,viewer.id)
        :db.prepare(base+`,0 contains_video FROM playlists p WHERE p.owner_id=? ORDER BY p.updated_at DESC`).all(viewer.id)) as PlaylistSummary[];
    },
    insert(row){db.prepare('INSERT INTO playlists(id,owner_id,title,description,visibility,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(row.id,row.owner_id,row.title,row.description,row.visibility,row.created_at,row.updated_at);},
    update(id,owner,fields,stamp){db.prepare('UPDATE playlists SET title=?,description=?,visibility=?,updated_at=? WHERE id=? AND owner_id=?').run(fields.title,fields.description,fields.visibility,stamp,id,owner);},
    remove(id,owner){db.prepare('DELETE FROM playlists WHERE id=? AND owner_id=?').run(id,owner);},
    detail:id=>db.prepare('SELECT p.*,u.username,u.display_name owner_name FROM playlists p JOIN users u ON u.id=p.owner_id WHERE p.id=?').get(id) as PlaylistDetailRow|undefined??null,
    videos(id,viewer){return hydrate(db.prepare(playlistVideoRowsQuery(videoSelect,predicate)).all(id,viewer?.id??'',staff(viewer)?1:0) as VideoRow[]);},
    contains:(id,videoId)=>!!db.prepare('SELECT 1 FROM playlist_items WHERE playlist_id=? AND video_id=?').get(id,videoId),
    canAdd(videoId,viewer){
      const candidate=db.prepare('SELECT v.creator_id,v.status,v.visibility FROM videos v WHERE v.id=? AND ('+predicate+')').get(videoId) as {creator_id:string;status:string;visibility:string}|undefined;
      return canViewPlaylistVideo(candidate,viewer);
    },
    toggleItem(id,videoId,active,stamp){
      if(active){
        const position=Number(db.prepare('SELECT COALESCE(MAX(position),-1)+1 p FROM playlist_items WHERE playlist_id=?').get(id)?.p??0);
        db.prepare('INSERT INTO playlist_items(playlist_id,video_id,position,added_at) VALUES (?,?,?,?)').run(id,videoId,position,stamp);
      }else db.prepare('DELETE FROM playlist_items WHERE playlist_id=? AND video_id=?').run(id,videoId);
      db.prepare('UPDATE playlists SET updated_at=? WHERE id=?').run(stamp,id);
    },
    creator:username=>db.prepare('SELECT id,username,display_name,avatar_url,banner_url,bio,created_at,(SELECT COUNT(*) FROM follows WHERE creator_id=users.id) followers FROM users WHERE username=?').get(username) as Creator|undefined??null,
    creatorVideos(id){return hydrate(db.prepare(videoSelect+" WHERE v.creator_id=? AND v.status='published' AND v.visibility='public' AND ("+predicate+") ORDER BY v.published_at DESC").all(id) as VideoRow[]);},
    creatorPlaylists(id){return db.prepare(`SELECT p.id,p.title,p.description,p.visibility,p.updated_at,${playlistSummaryColumns('public',predicate)} FROM playlists p WHERE p.owner_id=? AND p.visibility='public' ORDER BY p.updated_at DESC LIMIT 20`).all(id) as CreatorPlaylist[];},
    following:(userId,creatorId)=>!!db.prepare('SELECT 1 FROM follows WHERE follower_id=? AND creator_id=?').get(userId,creatorId)
  };
  return {transaction:(mode,work)=>inTransaction(db,mode,()=>work(tx))};
}
