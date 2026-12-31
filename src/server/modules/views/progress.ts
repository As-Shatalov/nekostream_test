import type { ViewProgress, ViewSession, ViewUpdate } from './types.ts';

/** Existing clients first report after roughly five seconds. This is an
 * allowance, not proof of playback. Subsequent cumulative time is bounded
 * by elapsed server time since the first report; retries cannot add grace. */
export const INITIAL_WATCH_ALLOWANCE_SECONDS=5;
export function normalizeProgress(data:ViewProgress,duration:number,session:ViewSession|null,at:number):ViewUpdate {
  const started=session?Date.parse(session.created_at):at;
  const elapsed=Number.isFinite(started)?Math.max(0,Math.floor((at-started)/1000)):0;
  const ceiling=Math.min(86_400,INITIAL_WATCH_ALLOWANCE_SECONDS+elapsed);
  const old=session?.watch_seconds??0;
  const watchSeconds=Math.max(old,Math.min(Math.floor(data.watchSeconds),ceiling));
  const position=Math.max(0,data.currentTime??data.watchSeconds);
  const currentTime=duration>0?Math.min(duration,position):position;
  // Completion is a time-based estimate, not coverage of unique frames.
  const allowedCompletion=duration>0?Math.min(1,watchSeconds/duration):0;
  const completion=Math.max(session?.completion??0,Math.min(data.completion,allowedCompletion));
  // An older cumulative report must not rewind the stored resume position.
  const stale=session!==null && Math.floor(data.watchSeconds)<old;
  return {watchSeconds,currentTime:stale?session.current_position:currentTime,completion,stamp:new Date(at).toISOString()};
}
