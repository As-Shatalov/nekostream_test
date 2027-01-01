export const RETENTION_BINS=100;
export const MAX_COVERAGE_RATE=4;
export type CoverageSnapshot={duration:number;bins:number[]};
export function emptyCoverage(){return Array<number>(RETENTION_BINS).fill(0);}

/** Store a union of media intervals within each bin. Replays do not add coverage.
 * Client-side estimate only; the server independently bounds the submitted total. */
export function createCoverageTracker(){
  let duration=0;
  let ranges:[number,number][][]=Array.from({length:RETENTION_BINS},()=>[]);
  return {
    add(start:number,end:number,length:number){
      if(!Number.isFinite(length)||length<=0||length>86400||!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return;
      if(duration&&Math.abs(duration-length)>.5)return;
      if(!duration)duration=length;
      const width=duration/RETENTION_BINS;
      const a=Math.max(0,start),z=Math.min(duration,end);
      if(z<=a)return;
      for(let i=Math.max(0,Math.floor(a/width));i<RETENTION_BINS&&i*width<z;i++){
        const lo=Math.max(a,i*width),hi=Math.min(z,(i+1)*width);
        if(hi<=lo)continue;
        const sorted=[...ranges[i],[lo,hi] as [number,number]].sort((x,y)=>x[0]-y[0]);
        const merged:[number,number][]=[];
        for(const range of sorted){
          const last=merged.at(-1);
          if(last&&range[0]<=last[1])last[1]=Math.max(last[1],range[1]);
          else merged.push([...range]);
        }
        // Bound memory even with pathological repeated tiny seeks. Discard new
        // disjoint ranges rather than inventing coverage between them.
        if(merged.length<=64)ranges[i]=merged;
      }
    },
    snapshot():CoverageSnapshot|null{
      if(!duration)return null;
      const width=duration/RETENTION_BINS;
      return {duration,bins:ranges.map(list=>Math.min(1,Math.floor(list.reduce((sum,[a,z])=>sum+z-a,0)/width*1000+1e-8)/1000))};
    }
  };
}
