export const AUTO_CHECK_MS=60_000;
export const AUTO_REFRESH_MS=10*60_000;
export const AUTO_BACKOFF_MS=30*60_000;
export const SLOW_REFRESH_MS=500;
type Schedule=(tick:()=>void,delay:number)=>()=>void;
const schedule:Schedule=(tick,delay)=>{
  const timer=setInterval(tick,delay);
  timer.unref();
  return ()=>clearInterval(timer);
};
/** Explicit lifecycle: composing an app never starts timers. Only one
 * interval per integration, no queued jobs, no overlap (synchronous tick).
 * The generation guard ignores stale callbacks after stop/restart. */
export function createRecommendationRefreshLoop(tick:()=>unknown,startInterval:Schedule=schedule){
  let cancel:(()=>void)|null=null,generation=0;
  function stop(){
    if(!cancel)return;
    const cleanup=cancel;cancel=null;generation++;cleanup();
  }
  return {
    running:()=>cancel!==null,
    start(){
      if(!cancel){
        const id=++generation;
        cancel=startInterval(()=>{if(cancel&&generation===id)tick();},AUTO_CHECK_MS);
      }
      return stop;
    }
  };
}
