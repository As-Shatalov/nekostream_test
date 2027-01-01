import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {inTransaction} from '../../database/transaction.ts';
import type {DiscoveryConfig} from '../../region-router.ts';
import {rankRecommendations,previewWatchQualityAdjustment} from '../videos/recommendations.ts';
import {effectiveAccountRegion} from '../../region-policy.ts';
import {createExperimentStore} from '../videos/experiment-store.ts';
import type {Video,Personalization,VideoViewer} from '../videos/types.ts';
import {buildRecommendationSnapshot,REFRESH_COOLDOWN_MS,SNAPSHOT_TTL_MS,type Snapshot} from './recommendation-snapshot.ts';

export const recommendationSettingsSchema=z.object({
  mode:z.enum(['legacy','shadow','experimental']),
  weight:z.number().min(0).max(1),
  experimentPercent:z.number().int().min(0).max(10)
}).strict();
export type RecommendationSettings=z.infer<typeof recommendationSettingsSchema>;
const defaults:RecommendationSettings={mode:'legacy',weight:1,experimentPercent:0};
export const QUALITY_ALGORITHM_VERSION='watch-quality-v1' as const;
type Ranked=ReturnType<typeof rankRecommendations>;
export function experimentBucket(id:string):number {
  return createHash('sha256').update('nekostream:watch-quality-v1:'+id).digest().readUInt32BE(0)%100;
}
export class RefreshCooldownError extends Error {
  constructor(public readonly retryAfter:number){super('Повторное обновление снимка пока недоступно');}
}
export function createRecommendationIntegration(db:DatabaseSync,config:DiscoveryConfig,clock=Date.now,experimentStore=createExperimentStore(db,()=>{})){
  let snapshot:Snapshot|null=null,lastAttempt:number|null=null,failed=false;
  let evaluated=0,changedTop10=0,experimentalServed=0;
  const inc=(n:number)=>Math.min(Number.MAX_SAFE_INTEGER,n+1);
  function settings():RecommendationSettings {
    const row=db.prepare('SELECT mode,weight,experiment_percent experimentPercent FROM recommendation_analytics_settings WHERE region=?').get(config.region);
    if(!row)return {...defaults};
    const parsed=recommendationSettingsSchema.safeParse(row);
    return parsed.success?parsed.data:{...defaults};
  }
  function status(){
    const now=clock();
    const fresh=snapshot!==null&&now>=snapshot.at&&now-snapshot.at<SNAPSHOT_TTL_MS;
    const state=failed?'error':!snapshot?'missing':!fresh?'stale':snapshot.status;
    return {region:config.region,discoveryFilterActive:config.enabled,version:QUALITY_ALGORITHM_VERSION,settings:settings(),globalEnabled:experimentStore.effective('GLOBAL').mode==='preview',
      snapshot:{status:state,generatedAt:snapshot?new Date(snapshot.at).toISOString():null,
        candidates:snapshot?.candidates??0,features:snapshot?.features.size??0,
        ttlSeconds:SNAPSHOT_TTL_MS/1000,retryAfter:lastAttempt===null?0:Math.max(0,Math.ceil((lastAttempt+REFRESH_COOLDOWN_MS-now)/1000))},
      diagnostics:{evaluated,changedTop10,experimentalServed}};
  }
  return {
    status,
    update(value:RecommendationSettings,audit:(previous:RecommendationSettings,next:RecommendationSettings)=>void){
      const next=recommendationSettingsSchema.parse(value);
      inTransaction(db,'write',()=>{
        const previous=settings();
        db.prepare(`INSERT INTO recommendation_analytics_settings(region,mode,weight,experiment_percent) VALUES (?,?,?,?)
          ON CONFLICT(region) DO UPDATE SET mode=excluded.mode,weight=excluded.weight,experiment_percent=excluded.experiment_percent`)
          .run(config.region,next.mode,next.weight,next.experimentPercent);
        audit(previous,next);
      });
      return status();
    },
    refresh(){
      const now=clock();
      if(lastAttempt!==null&&now-lastAttempt<REFRESH_COOLDOWN_MS)throw new RefreshCooldownError(Math.max(1,Math.ceil((lastAttempt+REFRESH_COOLDOWN_MS-now)/1000)));
      lastAttempt=now;
      // A failed refresh must not leave an old feature set active.
      snapshot=null;failed=false;evaluated=0;changedTop10=0;experimentalServed=0;
      try{snapshot=buildRecommendationSnapshot(db,config,now);}
      catch(error){failed=true;throw error;}
      return status();
    },
    rank(rows:readonly Video[],context:Personalization,viewer:VideoViewer,at:number):Ranked {
      const legacy=rankRecommendations(rows,context,at);
      try{
        const policy=settings();
        if(policy.mode==='legacy'||policy.weight===0||!snapshot||snapshot.status!=='ready'
          ||at<snapshot.at||at-snapshot.at>=SNAPSHOT_TTL_MS||rows.length>80)return legacy;
        const profile=experimentStore.effective(effectiveAccountRegion(viewer));
        if(profile.mode!=='preview'||profile.maxAdjustment===0)return legacy;
        // Only existing authorized candidates, and only if metadata still matches.
        const adjustments=new Map<string,number>();
        for(const v of rows){
          const f=snapshot.features.get(v.id);
          if(f&&f.creator_id===v.creator_id&&f.category===v.category&&f.duration_seconds===v.duration_seconds)
            adjustments.set(v.id,previewWatchQualityAdjustment(f.sample,f.reference,profile)*policy.weight);
        }
        if(![...adjustments.values()].some(v=>v!==0))return legacy;
        const proposed=rankRecommendations(rows,context,at,adjustments);
        evaluated=inc(evaluated);
        if(legacy.slice(0,10).some((v,i)=>v.id!==proposed[i]?.id))changedTop10=inc(changedTop10);
        // Anonymous viewers always receive legacy. Stable cohort, not random per request.
        if(policy.mode==='experimental'&&viewer?.id&&experimentBucket(viewer.id)<policy.experimentPercent){
          experimentalServed=inc(experimentalServed);return proposed;
        }
        return legacy;
      }catch{return legacy;}
    }
  };
}
