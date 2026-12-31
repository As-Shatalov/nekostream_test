import type {DatabaseSync} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import {findEngagementVideo} from '../engagement/access.ts';
import type {PlaybackConfig} from '../../video-playback-access.ts';
import type {CollectionRepository,CollectionTransaction,CollectionKind} from './collections-types.ts';
const tables:Record<CollectionKind,string>={favorite:'favorites','watch-later':'watch_later'};
export function createCollectionRepository(db:DatabaseSync,playback:PlaybackConfig):CollectionRepository {
  const tx:CollectionTransaction={
    exists:(kind,user,id)=>!!db.prepare(`SELECT 1 FROM ${tables[kind]} WHERE user_id=? AND video_id=?`).get(user,id),
    available:(id,actor)=>!!findEngagementVideo(db,playback,id,actor),
    change(kind,user,id,active,stamp){
      const table=tables[kind];
      const result=active?db.prepare(`INSERT INTO ${table}(user_id,video_id,created_at) VALUES (?,?,?)`).run(user,id,stamp)
        :db.prepare(`DELETE FROM ${table} WHERE user_id=? AND video_id=?`).run(user,id);
      if(kind==='favorite')db.prepare('UPDATE videos SET favorites_count=MAX(0,favorites_count+?) WHERE id=?').run(Number(result.changes)*(active?1:-1),id);
    },
    favoriteCount:id=>Number(db.prepare('SELECT favorites_count FROM videos WHERE id=?').get(id)?.favorites_count??0),
    creatorExists:id=>!!db.prepare('SELECT 1 FROM users WHERE id=?').get(id),
    follows:(user,id)=>!!db.prepare('SELECT 1 FROM follows WHERE follower_id=? AND creator_id=?').get(user,id),
    changeFollow(user,id,active,stamp){
      if(active)db.prepare('INSERT INTO follows(follower_id,creator_id,created_at) VALUES (?,?,?)').run(user,id,stamp);
      else db.prepare('DELETE FROM follows WHERE follower_id=? AND creator_id=?').run(user,id);
    },
    followers:id=>Number(db.prepare('SELECT COUNT(*) c FROM follows WHERE creator_id=?').get(id)?.c??0)
  };
  return {transaction:work=>inTransaction(db,'write',()=>work(tx))};
}
