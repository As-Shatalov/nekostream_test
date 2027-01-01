/** At most one outstanding analytics request per mounted player.
 * No pending promises or queued payloads. A trailing flush is just a boolean. */
export function createProgressBudget(timeoutMs=10_000){
  let active:AbortController|null=null;
  let trailing=false;
  return {
    busy(){return active!==null;},
    defer(){trailing=true;},
    start(){
      if(active)return null;
      const controller=new AbortController();
      active=controller;
      const timer=setTimeout(()=>controller.abort(),timeoutMs);
      return {
        signal:controller.signal,
        finish(){
          clearTimeout(timer);
          if(active!==controller)return false;
          active=null;const flush=trailing;trailing=false;return flush;
        }
      };
    },
    cancel(){active?.abort();active=null;trailing=false;}
  };
}
