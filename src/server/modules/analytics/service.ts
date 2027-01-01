import {buildCreatorInsights} from './insights.ts';
import {recommendationWatchSignal} from './quality.ts';
import {reportPeriod,type ReportDays} from './period.ts';
import type {ReportingRepository,ReportScope} from './types.ts';

export function createReportingService(repository:ReportingRepository,clock=Date.now){
  return {
    report(scope:ReportScope,days:ReportDays){
      const period=reportPeriod(days,clock());
      const snapshot=repository.read(scope,period);
      if(!snapshot)return null;
      const credits=new Map(snapshot.dailyCredits.map(row=>[row.day,row]));
      const sessions=new Map(snapshot.dailySessions.map(row=>[row.day,row]));
      return {
        version:1 as const,
        period:{days:period.days,from:period.from,to:period.to,timezone:period.timezone},
        scope:scope.platform?{kind:'platform' as const}:scope.videoId===undefined?{kind:'channel' as const}:{kind:'video' as const,videoId:scope.videoId},
        summary:{...snapshot.credits,...snapshot.sessions},
        daily:period.dates.map(day=>({day,creditedViews:credits.get(day)?.creditedViews??0,distinctViewerKeys:credits.get(day)?.distinctViewerKeys??0,startedSessions:sessions.get(day)?.startedSessions??0,watchSecondsForStartedSessions:sessions.get(day)?.watchSecondsForStartedSessions??0})),
        topVideos:snapshot.topVideos,
        quality:snapshot.quality,
        retention:snapshot.retention,
        traffic:snapshot.traffic,
        comparison:snapshot.comparison,
        insights:scope.videoId===undefined?[]:buildCreatorInsights(snapshot.quality.overall,snapshot.comparison,snapshot.retention,snapshot.traffic),
        recommendationSignal:scope.videoId===undefined?null:recommendationWatchSignal(snapshot.quality.overall),
        definitions:{credits:'counted_at',sessions:'session_start',watchTime:'cumulative_session_snapshot',audience:'distinct_nonempty_viewer_keys',completion:'estimated_session_time_fraction',day:'UTC'}
      };
    }
  };
}
