import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { videoSelect } from '../../http/video-query.ts';
import { discoveryVideoPredicate, type DiscoveryConfig } from '../../region-router.ts';
import { recommendationSettingsForRegion } from '../../region-store.ts';
import { canPlayVideo, type PlaybackConfig } from '../../video-playback-access.ts';
import type { VideoRepository, VideoRow, Video, VideoTag, SearchCreator, SearchTag, VideoVariant, ViewerState } from './types.ts';

export function createVideoRepository(db:DatabaseSync,discovery:DiscoveryConfig,playback:PlaybackConfig):VideoRepository {
  const predicate=discoveryVideoPredicate(discovery);
  const publicWhere=`v.status='published' AND v.visibility='public' AND (${predicate})`;
  // Batch tags for each bounded result set (at most 80 rows). Avoid one SQL
  // query per video. Preserve the existing tag fields and NOCASE ordering.
  function hydrate(rows:VideoRow[]):Video[] {
    if(!rows.length)return [];
    const ids=[...new Set(rows.map(row=>row.id))];
    const tags=db.prepare(`SELECT vt.video_id,t.id,t.name,t.slug,vt.source
      FROM video_tags vt JOIN tags t ON t.id=vt.tag_id
      WHERE vt.video_id IN (${ids.map(()=>'?').join(',')})
      ORDER BY vt.video_id,t.name COLLATE NOCASE`).all(...ids) as (VideoTag&{video_id:string})[];
    const byId=new Map<string,VideoTag[]>();
    for(const {video_id,...tag} of tags){
      const list=byId.get(video_id)??[];
      list.push(tag);
      byId.set(video_id,list);
    }
    return rows.map(row=>({...row,tags:byId.get(row.id)??[]}));
  }

  return {
    async feed({category,tag,q}){
      const params:SQLInputValue[]=[];
      let where=' WHERE '+publicWhere;
      if(category){where+=' AND v.category = ? ';params.push(category);}
      if(tag){
        where+=` AND EXISTS (SELECT 1 FROM video_tags vt JOIN tags t ON t.id=vt.tag_id WHERE vt.video_id=v.id AND t.name=? COLLATE NOCASE) `;
        params.push(tag);
      }
      if(q){
        where+=` AND (v.title LIKE ? OR v.description LIKE ? OR u.display_name LIKE ? OR
          EXISTS (SELECT 1 FROM video_tags vt JOIN tags t ON t.id=vt.tag_id WHERE vt.video_id=v.id AND t.name LIKE ? COLLATE NOCASE)) `;
        params.push(`%${q}%`,`%${q}%`,`%${q}%`,`%${q}%`);
      }
      return hydrate(db.prepare(videoSelect+where+' ORDER BY v.published_at DESC LIMIT 80').all(...params) as VideoRow[]);
    },
    async top(since){
      return hydrate(db.prepare(`${videoSelect} WHERE ${publicWhere}
        ORDER BY (SELECT COUNT(*) FROM video_views vv WHERE vv.video_id=v.id AND vv.counted=1 AND vv.counted_at>=?)*50 + v.views DESC LIMIT 30`).all(since) as VideoRow[]);
    },
    async search(query){
      const q=`%${query}%`;
      const rows=db.prepare(videoSelect+` WHERE ${publicWhere} AND (
        v.title LIKE ? OR v.description LIKE ? OR EXISTS (
        SELECT 1 FROM video_tags vt JOIN tags t ON t.id=vt.tag_id WHERE vt.video_id=v.id AND t.name LIKE ? COLLATE NOCASE
        )) LIMIT 40`).all(q,q,q) as VideoRow[];
      const creators=db.prepare(`SELECT id,username,display_name,avatar_url,bio,(SELECT COUNT(*) FROM follows WHERE creator_id=users.id) followers FROM users WHERE username LIKE ? OR display_name LIKE ? LIMIT 20`).all(q,q) as SearchCreator[];
      // Legacy global tag catalog/usage counts are intentionally unchanged.
      const tags=db.prepare(`SELECT t.name,t.slug,COUNT(vt.video_id) usage_count FROM tags t LEFT JOIN video_tags vt ON vt.tag_id=t.id WHERE t.name LIKE ? COLLATE NOCASE GROUP BY t.id ORDER BY usage_count DESC LIMIT 12`).all(q) as SearchTag[];
      return {videos:hydrate(rows),creators,tags};
    },
    async personalization(userId,region){
      const affinities=new Set<string>(),followedCreators=new Set<string>();
      if(userId){
        const cats=db.prepare(`SELECT v.category,COUNT(*) c FROM history h JOIN videos v ON v.id=h.video_id WHERE h.user_id=? GROUP BY v.category ORDER BY c DESC LIMIT 3`).all(userId) as {category:string}[];
        cats.forEach(row=>affinities.add(row.category));
        const follows=db.prepare('SELECT creator_id FROM follows WHERE follower_id=?').all(userId) as {creator_id:string}[];
        follows.forEach(row=>followedCreators.add(row.creator_id));
      }
      return {affinities,followedCreators,weights:recommendationSettingsForRegion(db,region)};
    },
    async detail(id,user){
      // Authentication is resolved before entering this method. No awaits
      // between reading, authorization and assembling the response.
      const video=db.prepare(videoSelect+' WHERE v.id=?').get(id) as VideoRow|undefined;
      if(!video||!canPlayVideo(db,playback,video,user))return null;
      let viewer:ViewerState={liked:false,disliked:false,favorite:false,watchLater:false,following:false};
      if(user){
        const reaction=db.prepare('SELECT reaction FROM video_reactions WHERE user_id=? AND video_id=?').get(user.id,id);
        viewer={
          liked:reaction?.reaction==='like',disliked:reaction?.reaction==='dislike',
          favorite:!!db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND video_id=?').get(user.id,id),
          watchLater:!!db.prepare('SELECT 1 FROM watch_later WHERE user_id=? AND video_id=?').get(user.id,id),
          following:!!db.prepare('SELECT 1 FROM follows WHERE follower_id=? AND creator_id=?').get(user.id,video.creator_id)
        };
      }
      const related=db.prepare(videoSelect+` WHERE v.id<>? AND ${publicWhere} AND v.category=? ORDER BY v.views DESC LIMIT 10`).all(id,video.category) as VideoRow[];
      const variants=db.prepare('SELECT height,width,bitrate,url,codec FROM video_variants WHERE video_id=? ORDER BY height DESC').all(id) as VideoVariant[];
      const [hydrated,...hydratedRelated]=hydrate([video,...related]);
      return {video:hydrated,viewer,variants,related:hydratedRelated};
    }
  };
}
