export const RETENTION_BINS=100;
export const MAX_COVERAGE_RATE=4;
export const MAX_BIN_INTERVALS=16;
export const COVERAGE_BUFFER_BYTES=RETENTION_BINS*(MAX_BIN_INTERVALS*2*Float64Array.BYTES_PER_ELEMENT+Uint8Array.BYTES_PER_ELEMENT);
export type CoverageSnapshot={duration:number;bins:number[]};
export function emptyCoverage(){return Array<number>(RETENTION_BINS).fill(0);}

/** Fixed-size sorted interval union. No per-timeupdate arrays, no growth
 * with playback duration. Drop new disjoint intervals if a bin is full. */
export function createCoverageTracker(){
  let duration=0;
  const counts=new Uint8Array(RETENTION_BINS);
  const ranges=new Float64Array(RETENTION_BINS*MAX_BIN_INTERVALS*2);
  return {
    add(start:number,end:number,length:number){
      if(!Number.isFinite(length)||length<=0||length>86400||!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return;
      if(duration&&Math.abs(duration-length)>.5)return;
      if(!duration)duration=length;
      const width=duration/RETENTION_BINS;
      const a=Math.max(0,start),z=Math.min(duration,end);
      if(z<=a)return;
      for(let i=Math.max(0,Math.floor(a/width));i<RETENTION_BINS&&i*width<z;i++){
        let lo=Math.max(a,i*width),hi=Math.min(z,(i+1)*width);
        if(hi<=lo)continue;
        const base=i*MAX_BIN_INTERVALS*2,n=counts[i];
        let first=0;
        while(first<n&&ranges[base+first*2+1]<lo)first++;
        let last=first;
        while(last<n&&ranges[base+last*2]<=hi){
          lo=Math.min(lo,ranges[base+last*2]);
          hi=Math.max(hi,ranges[base+last*2+1]);
          last++;
        }
        const nextCount=n-(last-first)+1;
        if(nextCount>MAX_BIN_INTERVALS)continue;
        ranges.copyWithin(base+(first+1)*2,base+last*2,base+n*2);
        ranges[base+first*2]=lo;ranges[base+first*2+1]=hi;
        counts[i]=nextCount;
      }
    },
    snapshot():CoverageSnapshot|null{
      if(!duration)return null;
      const width=duration/RETENTION_BINS;
      const bins=emptyCoverage();
      for(let i=0;i<RETENTION_BINS;i++){
        const base=i*MAX_BIN_INTERVALS*2;
        let sum=0;
        for(let j=0;j<counts[i];j++)sum+=ranges[base+j*2+1]-ranges[base+j*2];
        bins[i]=Math.min(1,Math.floor(sum/width*1000+1e-8)/1000);
      }
      return {duration,bins};
    }
  };
}
