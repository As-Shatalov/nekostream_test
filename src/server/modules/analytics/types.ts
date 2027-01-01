import type {ComparisonReport} from './comparison.ts';
import type {TrafficReport} from './traffic.ts';
import type {RetentionReport} from './retention.ts';
import type {QualityReport} from './quality.ts';
import type {ReportPeriod} from './period.ts';

export type ReportScope={ownerId:string;videoId?:string;platform?:never}|{platform:true;ownerId?:never;videoId?:never};
export type CreditMetrics={creditedViews:number;distinctViewerKeys:number};
export type SessionMetrics={startedSessions:number;watchSecondsForStartedSessions:number;averageWatchSeconds:number|null;estimatedCompletion:number|null;completionSamples:number};
export type DailyMetrics={day:string;creditedViews:number;distinctViewerKeys:number;startedSessions:number;watchSecondsForStartedSessions:number};
export type TopVideo={id:string;title:string;creditedViews:number;distinctViewerKeys:number};
export type ReportSnapshot={credits:CreditMetrics;sessions:SessionMetrics;dailyCredits:Pick<DailyMetrics,'day'|'creditedViews'|'distinctViewerKeys'>[];dailySessions:Pick<DailyMetrics,'day'|'startedSessions'|'watchSecondsForStartedSessions'>[];topVideos:TopVideo[];quality:QualityReport;retention:RetentionReport|null;traffic:TrafficReport;comparison:ComparisonReport|null};
export interface ReportingRepository {
  read(scope:ReportScope,period:ReportPeriod):ReportSnapshot|null;
}
