import {createHash} from 'node:crypto';
import {compareExtraSignals,diversifyTop} from './recommendation-signals.ts';
import {experimentFingerprint,type createExposureSigner} from './recommendation-exposure.ts';
import {performance} from 'node:perf_hooks';
import {createRecommendationRefreshLoop,AUTO_CHECK_MS,AUTO_REFRESH_MS,AUTO_BACKOFF_MS,SLOW_REFRESH_MS} from './recommendation-refresh-loop.ts';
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
  experimentPercent:z.number().int().min(0).max(10),
  autoRefresh:z.boolean().optional(),
  enhancedSignals:z.boolean().optional()
}).strict();
export type RecommendationSettings=z.infer<typeof recommendationSettingsSchema>&{autoRefresh:boolean;enhancedSignals:boolean};
const defaults:RecommendationSettings={mode:'legacy',weight:1,experimentPercent:0,autoRefresh:false,enhancedSignals:false};
export const QUALITY_ALGORITHM_VERSION='watch-quality-v1' as const;
export const ENHANCED_ALGORITHM_VERSION='watch-quality-v2' as const;
type Ranked=ReturnType<typeof rankRecommendations>;
export function experimentBucket(id:string):number {
  return createHash('sha256').update('nekostream:watch-quality-v1:'+id).digest().readUInt32BE(0)%100;
}
export class RefreshCooldownError extends Error {
  constructor(public readonly retryAfter:number){super('Повторное обновление снимка пока недоступно');}
}
export function createRecommendationIntegration(db:DatabaseSync,config:DiscoveryConfig,clock=Date.now,experimentStore=createExperimentStore(db,()=>{}),exposureSigner?:ReturnType<typeof createExposureSigner>){
  let snapshot:Snapshot|null=null,lastAttempt:number|null=null,failed=false;
  let evaluated=0,changedTop10=0,experimentalServed=0;
  let lastDurationMs:number|null=null,lastSource:'manual'|'automatic'|null=null;
  let retryNotBefore=0,autoState:'idle'|'disabled'|'waiting'|'processing'|'refreshed'|'backoff'|'error'='idle';
  const loop=createRecommendationRefreshLoop(()=>autoRefreshTick());
  const inc=(n:number)=>Math.min(Number.MAX_SAFE_INTEGER,n+1);
  const settingsQuery=db.prepare('SELECT mode,weight,experiment_percent experimentPercent,auto_refresh autoRefresh,enhanced_signals enhancedSignals FROM recommendation_analytics_settings WHERE region=?');
  const pendingJobs=db.prepare("SELECT 1 FROM processing_jobs WHERE status IN ('queued','processing') LIMIT 1");
  function settings():RecommendationSettings {
    const row=settingsQuery.get(config.region);
    if(!row)return {...defaults};
    const parsed=recommendationSettingsSchema.safeParse({...row,autoRefresh:row.autoRefresh===1,enhancedSignals:row.enhancedSignals===1});
    return parsed.success?{...parsed.data,autoRefresh:parsed.data.autoRefresh??false,enhancedSignals:parsed.data.enhancedSignals??false}:{...defaults};
  }
  function status(){
    const now=clock();
    const fresh=snapshot!==null&&now>=snapshot.at&&now-snapshot.at<SNAPSHOT_TTL_MS;
    const state=failed?'error':!snapshot?'missing':!fresh?'stale':snapshot.status;
    return {region:config.region,discoveryFilterActive:config.enabled,version:settings().enhancedSignals?ENHANCED_ALGORITHM_VERSION:QUALITY_ALGORITHM_VERSION,settings:settings(),globalEnabled:experimentStore.effective('GLOBAL').mode==='preview',
      snapshot:{status:state,generatedAt:snapshot?new Date(snapshot.at).toISOString():null,
        candidates:snapshot?.candidates??0,features:snapshot?.features.size??0,
        extras:snapshot?.extra?{trafficVideos:snapshot.extra.trafficVideos,coverageVideos:snapshot.extra.coverageVideos,trafficBudget:snapshot.extra.trafficBudget,coverageBudget:snapshot.extra.coverageBudget}:null,
        ttlSeconds:SNAPSHOT_TTL_MS/1000,retryAfter:lastAttempt===null?0:Math.max(0,Math.ceil((lastAttempt+REFRESH_COOLDOWN_MS-now)/1000))},
      automatic:{running:loop.running(),state:autoState,checkSeconds:AUTO_CHECK_MS/1000,refreshSeconds:AUTO_REFRESH_MS/1000,
        retryNotBefore:retryNotBefore>now?new Date(retryNotBefore).toISOString():null,lastDurationMs,lastSource},
      diagnostics:{evaluated,changedTop10,experimentalServed}};
  }
  function refresh(source:'manual'|'automatic'){
    const now=clock();
    if(lastAttempt!==null&&now-lastAttempt<REFRESH_COOLDOWN_MS)throw new RefreshCooldownError(Math.max(1,Math.ceil((lastAttempt+REFRESH_COOLDOWN_MS-now)/1000)));
    lastAttempt=now;lastSource=source;
    snapshot=null;failed=false;evaluated=0;changedTop10=0;experimentalServed=0;
    const started=performance.now();
    try{snapshot=buildRecommendationSnapshot(db,config,now,settings().enhancedSignals);}
    catch(error){failed=true;throw error;}
    finally{
      lastDurationMs=Math.round(performance.now()-started);
      retryNotBefore=failed||snapshot?.status==='budget'||lastDurationMs>=SLOW_REFRESH_MS?clock()+AUTO_BACKOFF_MS:0;
    }
  }
  function autoRefreshTick(){
    try{
      const policy=settings(),now=clock();
      if(!policy.autoRefresh||policy.mode==='legacy'||policy.weight===0||
        !experimentStore.list().some(r=>r.effective.mode==='preview'&&r.effective.maxAdjustment>0))return autoState='disabled';
      if(now<retryNotBefore)return autoState='backoff';
      if(lastAttempt!==null&&now-lastAttempt<AUTO_REFRESH_MS)return autoState='waiting';
      // Indexed existence check, not a scan of all jobs. Never delay transcodes on purpose.
      if(pendingJobs.get())return autoState='processing';
      refresh('automatic');
      return autoState=retryNotBefore>clock()?'backoff':'refreshed';
    }catch{retryNotBefore=clock()+AUTO_BACKOFF_MS;return autoState='error';}
  }
  return {
    status,autoRefreshTick,startAutoRefresh:loop.start,
    update(value:z.input<typeof recommendationSettingsSchema>,audit:(previous:RecommendationSettings,next:RecommendationSettings)=>void){
      const parsed=recommendationSettingsSchema.parse(value);
      inTransaction(db,'write',()=>{
        const previous=settings();
        const next:RecommendationSettings={...parsed,autoRefresh:parsed.mode==='legacy'?false:parsed.autoRefresh??previous.autoRefresh,enhancedSignals:parsed.mode==='legacy'?false:parsed.enhancedSignals??previous.enhancedSignals};
        db.prepare(`INSERT INTO recommendation_analytics_settings(region,mode,weight,experiment_percent,auto_refresh,enhanced_signals) VALUES (?,?,?,?,?,?)
          ON CONFLICT(region) DO UPDATE SET mode=excluded.mode,weight=excluded.weight,experiment_percent=excluded.experiment_percent,auto_refresh=excluded.auto_refresh,enhanced_signals=excluded.enhanced_signals`)
          .run(config.region,next.mode,next.weight,next.experimentPercent,next.autoRefresh?1:0,next.enhancedSignals?1:0);
        audit(previous,next);
      });
      return status();
    },
    refresh(){refresh('manual');return status();},
    rank(rows:readonly Video[],context:Personalization,viewer:VideoViewer,at:number):Ranked {
      const legacy=rankRecommendations(rows,context,at);
      try{
        const policy=settings();
        if(policy.mode==='legacy'||policy.weight===0||!snapshot||snapshot.status!=='ready'
          ||at<snapshot.at||at-snapshot.at>=SNAPSHOT_TTL_MS||rows.length>80)return legacy;
        const profile=experimentStore.effective(effectiveAccountRegion(viewer));
        if(profile.mode!=='preview'||profile.maxAdjustment===0)return legacy;
        // Only existing authorized candidates, and only if metadata still matches.
        // A v2 setting must never be measured as v1 (or vice versa). Wait for a matching snapshot.
        if(policy.enhancedSignals&&!snapshot.extra)return legacy;
        const adjustments=new Map<string,number>();
        let adjusted=false;
        for(const v of rows){
          const f=snapshot.features.get(v.id);
          let score=0;
          if(f&&f.creator_id===v.creator_id&&f.category===v.category&&f.duration_seconds===v.duration_seconds){
            score=previewWatchQualityAdjustment(f.sample,f.reference,profile);
            if(policy.enhancedSignals&&f.extra){
              const extra=compareExtraSignals(f.extra.target,f.extra.reference,score,profile.maxAdjustment);
              score+=extra.ctr+extra.coverage;
            }
          }
          // Small cold-start opportunity for recent low-view public candidates,
          // never a permanent bonus or a penalty for missing measurements.
          if(policy.enhancedSignals&&snapshot.extra?.eligible.has(v.id)&&v.moderation_state==='active'&&v.status==='published'&&v.visibility==='public'&&Number(v.views)>=0&&Number(v.views)<50){
            const age=at-Date.parse(v.published_at);
            if(age>=0&&age<7*86400000)score+=profile.maxAdjustment*.10*(1-Number(v.views)/50)*(1-age/(7*86400000));
          }
          score=Math.max(-profile.maxAdjustment,Math.min(profile.maxAdjustment,score))*policy.weight;
          if(score!==0){adjustments.set(v.id,score);adjusted=true;}
        }
        if(!adjusted&&!policy.enhancedSignals)return legacy;
        let proposed=adjusted?rankRecommendations(rows,context,at,adjustments):legacy;
        if(policy.enhancedSignals)proposed=diversifyTop(proposed,profile.maxAdjustment*policy.weight*.4);
        if(!adjusted&&!legacy.some((v,i)=>v.id!==proposed[i]?.id))return legacy;
        evaluated=inc(evaluated);
        if(legacy.slice(0,10).some((v,i)=>v.id!==proposed[i]?.id))changedTop10=inc(changedTop10);
        // Anonymous viewers always receive legacy. Stable cohort, not random per request.
        if(policy.mode!=='experimental'||!viewer?.id||policy.experimentPercent===0)return legacy;
        const treatment=experimentBucket(viewer.id)<policy.experimentPercent;
        if(treatment)experimentalServed=inc(experimentalServed);
        const selected=treatment?proposed:legacy;
        if(!exposureSigner)return selected;
        const experiment=experimentFingerprint([policy.enhancedSignals?ENHANCED_ALGORITHM_VERSION:QUALITY_ALGORITHM_VERSION,config.region,config.enabled,profile.region,
          profile.globalRevision,profile.localRevision,profile.absoluteWeight,profile.maxAdjustment,policy.weight,policy.experimentPercent,context.weights]);
        return selected.map(v=>({...v,recommendation_exposure:exposureSigner.issue(experiment,treatment?'treatment':'control',viewer.id,v.id,config.region,at)}));
      }catch{return legacy;}
    }
  };
}
