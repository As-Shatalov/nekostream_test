import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import type {ReportingRepository,CreditMetrics,SessionMetrics,DailyMetrics,TopVideo} from './types.ts';

/** Read-only reporting over the existing video_views ledger. No new event
 * collection, identity storage or second public counter. */
export function createReportingRepository(db:DatabaseSync):ReportingRepository {
  return {
    read(scope,period){
      return inTransaction(db,'read',()=>{
        if(scope.videoId!==undefined&&!db.prepare('SELECT 1 FROM videos WHERE id=? AND creator_id=?').get(scope.videoId,scope.ownerId))return null;
        const filter='v.creator_id=?'+(scope.videoId===undefined?'':' AND v.id=?');
        const args:SQLInputValue[]=[scope.ownerId,...(scope.videoId===undefined?[]:[scope.videoId]),period.from,period.to];
        const from=' FROM video_views vv JOIN videos v ON v.id=vv.video_id WHERE '+filter;
        // Credit time and session start are deliberately separate clocks.
        const credit=from+" AND vv.counted=1 AND vv.counted_at>=? AND vv.counted_at<?";
        const started=from+' AND vv.created_at>=? AND vv.created_at<?';
        const creditColumns="COUNT(*) creditedViews,COUNT(DISTINCT NULLIF(vv.viewer_key,'')) distinctViewerKeys";
        const sessionColumns='COUNT(*) startedSessions,COALESCE(SUM(MAX(0,vv.watch_seconds)),0) watchSecondsForStartedSessions';
        const validCompletion='v.duration_seconds>0 AND vv.completion>=0 AND vv.completion<=1';
        const credits=db.prepare('SELECT '+creditColumns+credit).get(...args) as CreditMetrics;
        const sessions=db.prepare('SELECT '+sessionColumns+',AVG(MAX(0,vv.watch_seconds)) averageWatchSeconds,AVG(CASE WHEN '+validCompletion+' THEN vv.completion END) estimatedCompletion,COUNT(CASE WHEN '+validCompletion+' THEN 1 END) completionSamples'+started).get(...args) as SessionMetrics;
        const dailyCredits=db.prepare('SELECT substr(vv.counted_at,1,10) day,'+creditColumns+credit+' GROUP BY day ORDER BY day').all(...args) as Pick<DailyMetrics,'day'|'creditedViews'|'distinctViewerKeys'>[];
        const dailySessions=db.prepare('SELECT substr(vv.created_at,1,10) day,'+sessionColumns+started+' GROUP BY day ORDER BY day').all(...args) as Pick<DailyMetrics,'day'|'startedSessions'|'watchSecondsForStartedSessions'>[];
        const topVideos=scope.videoId===undefined
          ?db.prepare('SELECT v.id,v.title,'+creditColumns+credit+' GROUP BY v.id,v.title ORDER BY creditedViews DESC,v.id ASC LIMIT 20').all(...args) as TopVideo[]
          :[];
        return {credits,sessions,dailyCredits,dailySessions,topVideos};
      });
    }
  };
}
