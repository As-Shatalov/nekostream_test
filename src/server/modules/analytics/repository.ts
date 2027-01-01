import {readComparison} from './comparison.ts';
import type {DiscoveryConfig} from '../../region-router.ts';
import {readTraffic} from './traffic.ts';
import {assertReportRows,MAX_REPORT_ROWS} from './budget.ts';
import {readRetention} from './retention.ts';
import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import type {QualitySample,QualityBand} from './quality.ts';
import type {ReportingRepository,CreditMetrics,SessionMetrics,DailyMetrics,TopVideo} from './types.ts';

/** Read-only reporting over the existing video_views ledger. No new event
 * collection, identity storage or second public counter. */
export function createReportingRepository(db:DatabaseSync,maxRows=MAX_REPORT_ROWS,config:DiscoveryConfig={enabled:false,region:'GLOBAL'}):ReportingRepository {
  return {
    read(scope,period){
      return inTransaction(db,'read',()=>{
        if(scope.videoId!==undefined&&!db.prepare('SELECT 1 FROM videos WHERE id=? AND creator_id=?').get(scope.videoId,scope.ownerId))return null;
        const filter=scope.platform?'1=1':'v.creator_id=?'+(scope.videoId===undefined?'':' AND v.id=?');
        const args:SQLInputValue[]=[...(scope.platform?[]:[scope.ownerId,...(scope.videoId===undefined?[]:[scope.videoId])]),period.from,period.to];
        const from=' FROM video_views vv JOIN videos v ON v.id=vv.video_id WHERE '+filter;
        // Credit time and session start are deliberately separate clocks.
        const credit=from+" AND vv.counted=1 AND vv.counted_at>=? AND vv.counted_at<?";
        const started=from+' AND vv.created_at>=? AND vv.created_at<?';
        // Reject oversized cohorts rather than returning misleading truncated totals.
        // Count only up to the first row over the limit, inside the same read snapshot.
        for(const cohort of [credit,started]){
          const count=Number(db.prepare('SELECT COUNT(*) c FROM (SELECT 1'+cohort+' LIMIT ?)').get(...args,maxRows+1)?.c??0);
          assertReportRows(count,maxRows);
        }
        const creditColumns="COUNT(*) creditedViews,COUNT(DISTINCT NULLIF(vv.viewer_key,'')) distinctViewerKeys";
        const sessionColumns='COUNT(*) startedSessions,COALESCE(SUM(MAX(0,vv.watch_seconds)),0) watchSecondsForStartedSessions';
        const validCompletion='v.duration_seconds>0 AND vv.completion>=0 AND vv.completion<=1';
        const credits=db.prepare('SELECT '+creditColumns+credit).get(...args) as CreditMetrics;
        const sessions=db.prepare('SELECT '+sessionColumns+',AVG(MAX(0,vv.watch_seconds)) averageWatchSeconds,AVG(CASE WHEN '+validCompletion+' THEN vv.completion END) estimatedCompletion,COUNT(CASE WHEN '+validCompletion+' THEN 1 END) completionSamples'+started).get(...args) as SessionMetrics;
        const dailyCredits=db.prepare('SELECT substr(vv.counted_at,1,10) day,'+creditColumns+credit+' GROUP BY day ORDER BY day').all(...args) as Pick<DailyMetrics,'day'|'creditedViews'|'distinctViewerKeys'>[];
        const dailySessions=db.prepare('SELECT substr(vv.created_at,1,10) day,'+sessionColumns+started+' GROUP BY day ORDER BY day').all(...args) as Pick<DailyMetrics,'day'|'startedSessions'|'watchSecondsForStartedSessions'>[];
        const topVideos=!scope.platform&&scope.videoId===undefined
          ?db.prepare('SELECT v.id,v.title,'+creditColumns+credit+' GROUP BY v.id,v.title ORDER BY creditedViews DESC,v.id ASC LIMIT 20').all(...args) as TopVideo[]
          :[];
        // Use the same credited cohort for absolute and relative watch time.
        // Equal weight per nonempty viewer-key/video pair limits repeat-session influence.
        // Current duration is used; this does not establish historical frame coverage.
        const paired=`WITH pairs AS (
          SELECT vv.video_id,vv.viewer_key,
            CASE WHEN v.duration_seconds<60 THEN 'under_60s'
                 WHEN v.duration_seconds<300 THEN '1_to_5min'
                 WHEN v.duration_seconds<1200 THEN '5_to_20min'
                 ELSE '20min_plus' END band,
            COUNT(*) session_count,
            AVG(vv.watch_seconds) watch_seconds,
            AVG(MIN(100.0,100.0*vv.watch_seconds/v.duration_seconds)) percentage
          ${credit} AND vv.viewer_key<>'' AND v.duration_seconds>0 AND vv.watch_seconds>=0
          GROUP BY vv.video_id,vv.viewer_key,band
        )`;
        const metrics='COUNT(*) viewerVideoPairs,COALESCE(SUM(session_count),0) creditedSessions,AVG(watch_seconds) averageWatchSeconds,AVG(percentage) averagePercentageViewed';
        const qualityRows=db.prepare(paired+" SELECT 'all' band,"+metrics+" FROM pairs UNION ALL SELECT band,"+metrics+" FROM pairs GROUP BY band").all(...args) as (QualitySample&{band:string})[];
        const {band:_,...overall}=qualityRows[0];
        const durationBands=(['under_60s','1_to_5min','5_to_20min','20min_plus'] as const).map(band=>{
          const row=qualityRows.find(r=>r.band===band);
          return {band,viewerVideoPairs:row?.viewerVideoPairs??0,creditedSessions:row?.creditedSessions??0,averageWatchSeconds:row?.averageWatchSeconds??null,averagePercentageViewed:row?.averagePercentageViewed??null};
        }) as QualityBand[];
        return {credits,sessions,dailyCredits,dailySessions,topVideos,quality:{overall,durationBands},retention:scope.videoId===undefined?null:readRetention(db,scope.videoId,period),traffic:readTraffic(db,scope,period,maxRows),comparison:scope.videoId===undefined?null:readComparison(db,scope.videoId,scope.ownerId,period,maxRows,config,overall.viewerVideoPairs)};
      });
    }
  };
}
