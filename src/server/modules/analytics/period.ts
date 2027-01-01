export const REPORT_DAYS=[7,28,90] as const;
export type ReportDays=typeof REPORT_DAYS[number];
export type ReportPeriod={days:ReportDays;from:string;to:string;timezone:'UTC';dates:string[]};
export function parseReportDays(value:unknown):ReportDays|null {
  if(value===undefined)return 28;
  if(value==='7')return 7;
  if(value==='28')return 28;
  if(value==='90')return 90;
  return null;
}
/** Includes today (partial UTC day). End is exclusive. */
export function reportPeriod(days:ReportDays,at:number):ReportPeriod {
  if(!REPORT_DAYS.includes(days)||!Number.isFinite(at))throw new Error('Invalid report period');
  const end=new Date(at),midnight=Date.UTC(end.getUTCFullYear(),end.getUTCMonth(),end.getUTCDate());
  const start=midnight-(days-1)*86_400_000;
  return {days,from:new Date(start).toISOString(),to:end.toISOString(),timezone:'UTC',
    dates:Array.from({length:days},(_,i)=>new Date(start+i*86_400_000).toISOString().slice(0,10))};
}
