import type {DatabaseSync} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import {MAX_REPORT_ROWS} from './budget.ts';
import {reportPeriod,type ReportDays} from './period.ts';

const MIN_IMPRESSIONS=100,MIN_VIEWERS=20;
const MAX_EXPERIMENTS=10;
type Row={experiment:string;arm:'control'|'treatment';impressions:number;viewers:number;clicks:number;credits:number;watchSamples:number;watchSeconds:number;last:string};
function metrics(row:Row|undefined){
  const n=row?.impressions??0,views=row?.viewers??0,clicks=row?.clicks??0,credits=row?.credits??0,samples=row?.watchSamples??0;
  return {impressions:n,viewers:views,clicks,credits,ctr:n?100*clicks/n:null,creditRate:n?100*credits/n:null,
    watchSamples:samples,meanWatchSeconds:samples?(row?.watchSeconds??0)/samples:null};
}
/** Mature impression cohorts only (24h click/credit window). Watch time is
 * cumulative at read time, not fixed-window retention. No user identifiers. */
export function readRecommendationAB(db:DatabaseSync,days:ReportDays,at:number,maxRows=MAX_REPORT_ROWS){
  const period=reportPeriod(days,at);
  const matureTo=new Date(at-24*3600000).toISOString();
  const base={period:{days,from:period.from,to:matureTo},minimumImpressions:MIN_IMPRESSIONS,minimumViewers:MIN_VIEWERS};
  return inTransaction(db,'read',()=>{
    const where=" FROM analytics_impressions i WHERE i.experiment_key IS NOT NULL AND i.source='recommended' AND i.created_at>=? AND i.created_at<?";
    const args=[period.from,matureTo];
    const count=Number(db.prepare('SELECT COUNT(*) c FROM (SELECT 1'+where+' LIMIT ?)').get(...args,maxRows+1)?.c??0);
    if(count>maxRows)return {...base,available:false,reason:'row_budget' as const,experiments:[]};
    const keys=db.prepare('SELECT i.experiment_key experiment,MAX(i.created_at) last'+where+' GROUP BY i.experiment_key ORDER BY last DESC,experiment LIMIT ?').all(...args,MAX_EXPERIMENTS) as {experiment:string;last:string}[];
    if(!keys.length)return {...base,available:true,experiments:[]};
    const rows=db.prepare(`SELECT i.experiment_key experiment,i.experiment_arm arm,COUNT(*) impressions,
      COUNT(DISTINCT i.viewer_key) viewers,COUNT(i.clicked_at) clicks,COUNT(i.credited_at) credits,
      COUNT(vv.id) watchSamples,COALESCE(SUM(MAX(0,vv.watch_seconds)),0) watchSeconds,MAX(i.created_at) last
      FROM analytics_impressions i LEFT JOIN video_views vv ON vv.id=i.credited_view_id
      WHERE i.experiment_key IS NOT NULL AND i.source='recommended' AND i.created_at>=? AND i.created_at<?
      AND i.experiment_key IN (${keys.map(()=>'?').join(',')}) AND i.experiment_arm IN ('control','treatment')
      GROUP BY i.experiment_key,i.experiment_arm`).all(...args,...keys.map(k=>k.experiment)) as Row[];
    const experiments=keys.map(key=>{
      const control=metrics(rows.find(r=>r.experiment===key.experiment&&r.arm==='control'));
      const treatment=metrics(rows.find(r=>r.experiment===key.experiment&&r.arm==='treatment'));
      const ready=[control,treatment].every(g=>g.impressions>=MIN_IMPRESSIONS&&g.viewers>=MIN_VIEWERS);
      return {key:key.experiment,last:key.last,control,treatment,ready,
        ctrDelta:ready&&control.ctr!==null&&treatment.ctr!==null?treatment.ctr-control.ctr:null,
        creditRateDelta:ready&&control.creditRate!==null&&treatment.creditRate!==null?treatment.creditRate-control.creditRate:null};
    });
    return {...base,available:true,experiments};
  });
}
