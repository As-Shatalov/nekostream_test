import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import type {createExposureSigner} from './recommendation-exposure.ts';
import {z} from 'zod';
import {TRAFFIC_SOURCES,TRAFFIC_BATCH_SIZE,ATTRIBUTION_HOURS,type TrafficEvent,type TrafficSource} from '../../../shared/traffic.ts';
import {discoveryVideoPredicate,type DiscoveryConfig} from '../../region-router.ts';
import {inTransaction} from '../../database/transaction.ts';
import {MAX_REPORT_ROWS} from './budget.ts';
import type {ReportScope} from './types.ts';
import type {ReportPeriod} from './period.ts';

export const TRAFFIC_MAX_ROWS=250_000;
export const TRAFFIC_RETENTION_DAYS=90;
export const trafficBatchSchema=z.object({events:z.array(z.object({
  id:z.string().uuid(),videoId:z.string().min(1).max(100),
  source:z.enum(TRAFFIC_SOURCES),kind:z.enum(['impression','click']),exposure:z.string().max(160).optional()
})).min(1).max(TRAFFIC_BATCH_SIZE)}).strict();

export function createTrafficCollector(db:DatabaseSync,config:DiscoveryConfig,clock=Date.now,signer?:ReturnType<typeof createExposureSigner>){
  const eligible=db.prepare("SELECT 1 FROM videos v WHERE v.id=? AND v.status='published' AND v.visibility='public' AND v.moderation_state='active' AND ("+discoveryVideoPredicate(config)+")");
  const insert=db.prepare(`INSERT OR IGNORE INTO analytics_impressions(id,video_id,viewer_key,source,created_at,experiment_key,experiment_arm,exposure_id)
    SELECT ?,?,?,?,?,?,?,? WHERE (SELECT row_count FROM analytics_traffic_budget WHERE id=1)<?`);
  const click=db.prepare(`UPDATE analytics_impressions SET clicked_at=? WHERE id=? AND video_id=? AND viewer_key=? AND source=? AND clicked_at IS NULL AND created_at>=? AND created_at<=?`);
  const prune=db.prepare('DELETE FROM analytics_impressions WHERE id IN (SELECT id FROM analytics_impressions WHERE created_at<? ORDER BY created_at,id LIMIT 256)');
  return {
    record(events:TrafficEvent[],viewerKey:string,accountId?:string){
      const at=clock(),stamp=new Date(at).toISOString(),cutoff=new Date(at-ATTRIBUTION_HOURS*3600000).toISOString();
      return inTransaction(db,'write',()=>{
        prune.run(new Date(at-TRAFFIC_RETENTION_DAYS*86400000).toISOString());
        for(const e of events){
          if(!eligible.get(e.videoId))continue;
          if(e.kind==='impression'){
            const exposure=e.source==='recommended'&&e.exposure&&accountId&&signer?signer.verify(e.exposure,accountId,e.videoId,config.region,at):null;
            insert.run(e.id,e.videoId,viewerKey,e.source,stamp,exposure?.experiment??null,exposure?.arm??null,exposure?.exposureId??null,TRAFFIC_MAX_ROWS);
          }
          else click.run(stamp,e.id,e.videoId,viewerKey,e.source,cutoff,stamp);
        }
        // Do not reveal whether arbitrary private video IDs or impression IDs exist.
        return {ok:true as const};
      });
    }
  };
}

/** Called only inside the existing view credit transaction. One impression
 * can be attributed to at most one credited session, and vice versa. */
export function attributeCreditedView(db:DatabaseSync,impressionId:string,videoId:string,viewerKey:string,viewId:string,stamp:string){
  const cutoff=new Date(Date.parse(stamp)-ATTRIBUTION_HOURS*3600000).toISOString();
  db.prepare(`UPDATE OR IGNORE analytics_impressions SET credited_view_id=?,credited_at=?
    WHERE id=? AND video_id=? AND viewer_key=? AND clicked_at IS NOT NULL AND clicked_at>=? AND clicked_at<=?
    AND created_at>=? AND credited_view_id IS NULL AND credited_at IS NULL`).run(viewId,stamp,impressionId,videoId,viewerKey,cutoff,stamp,cutoff);
}
export type TrafficCounts={impressions:number;clicks:number;creditedViews:number;ctr:number|null};
export type TrafficReport={available:boolean;reason?:'row_budget';overall:TrafficCounts|null;sources:(TrafficCounts&{source:TrafficSource})[]};
export function readTraffic(db:DatabaseSync,scope:ReportScope,period:ReportPeriod,maxRows=MAX_REPORT_ROWS):TrafficReport{
  const args:SQLInputValue[]=[...(scope.platform?[]:[scope.ownerId,...(scope.videoId===undefined?[]:[scope.videoId])]),period.from,period.to];
  const where=' FROM analytics_impressions i JOIN videos v ON v.id=i.video_id WHERE '+(scope.platform?'1=1':'v.creator_id=?'+(scope.videoId===undefined?'':' AND v.id=?'))+' AND i.created_at>=? AND i.created_at<?';
  const n=Number(db.prepare('SELECT COUNT(*) c FROM (SELECT 1'+where+' LIMIT ?)').get(...args,maxRows+1)?.c??0);
  if(n>maxRows)return {available:false,reason:'row_budget',overall:null,sources:[]};
  // Attribution uses the impression cohort. Later clicks/credits can revise
  // historical cohorts; do not compare this count to credit-time totals.
  const rows=db.prepare('SELECT i.source,COUNT(*) impressions,COUNT(i.clicked_at) clicks,COUNT(i.credited_at) creditedViews'+where+' GROUP BY i.source').all(...args) as (Omit<TrafficCounts,'ctr'>&{source:TrafficSource})[];
  const counts=(impressions:number,clicks:number,creditedViews:number):TrafficCounts=>({impressions,clicks,creditedViews,ctr:impressions?100*clicks/impressions:null});
  const sources=TRAFFIC_SOURCES.map(source=>{
    const row=rows.find(r=>r.source===source);
    return {source,...counts(row?.impressions??0,row?.clicks??0,row?.creditedViews??0)};
  });
  return {available:true,overall:counts(sources.reduce((s,r)=>s+r.impressions,0),sources.reduce((s,r)=>s+r.clicks,0),sources.reduce((s,r)=>s+r.creditedViews,0)),sources};
}
