import {RETENTION_BINS,MAX_COVERAGE_RATE,type CoverageSnapshot} from '../../../shared/retention.ts';

export function mergeCoverage(input:CoverageSnapshot,stored:CoverageSnapshot|null,duration:number,watchSeconds:number):CoverageSnapshot|null{
  if(!Number.isFinite(duration)||duration<=0||duration>86400||!Number.isFinite(watchSeconds)||watchSeconds<1)return null;
  if(!Number.isFinite(input.duration)||Math.abs(input.duration-duration)>Math.max(.5,duration*.005))return null;
  if(stored&&Math.abs(stored.duration-duration)>.0001)return null;
  if(input.bins.length!==RETENTION_BINS||input.bins.some(n=>!Number.isFinite(n)||n<0||n>1))return null;
  const bins=input.bins.map((n,i)=>Math.max(stored?.bins[i]??0,Math.floor(n*1000+1e-8)/1000));
  const covered=bins.reduce((a,b)=>a+b,0)*duration/RETENTION_BINS;
  // Cumulative bound: one second is allowed for rounding of reported active time.
  if(covered>(watchSeconds+1)*MAX_COVERAGE_RATE+.001||covered<=0)return null;
  return {duration,bins};
}
