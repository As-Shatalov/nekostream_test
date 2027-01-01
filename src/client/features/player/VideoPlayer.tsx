import {createProgressBudget} from './progress-budget.ts';
import {createCoverageTracker,MAX_COVERAGE_RATE} from '../../../shared/retention.ts';
import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { api } from '../../api.ts';
import { VIDEO_PLACEHOLDER } from '../../components/common.tsx';

type PlayerLevel = { index: number; height: number; bitrate: number };
export function VideoPlayer({
  url,
  videoId,
  impressionId,
  variants = [],
  poster,
  onViewCounted
}: {
  url: string;
  videoId?: string;
  impressionId?:string;
  variants?: Array<{ height: number; bitrate: number }>;
  poster?: string;
  onViewCounted?: (publicViews: number) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const session = useRef('');
  const watchedSeconds = useRef(0);
  const coverage = useRef<ReturnType<typeof createCoverageTracker>|null>(null);
  const requestBudget=useRef<ReturnType<typeof createProgressBudget>|null>(null);
  const lastMediaTime = useRef<number | null>(null);
  const lastSentWatch = useRef(0);
  const countedLocally = useRef(false);
  const [levels, setLevels] = useState<PlayerLevel[]>([]);
  const [quality, setQuality] = useState(-1);

  useEffect(() => {
    session.current = crypto.randomUUID();
    watchedSeconds.current = 0;
    coverage.current = null;
    requestBudget.current = createProgressBudget();
    lastMediaTime.current = null;
    lastSentWatch.current = 0;
    countedLocally.current = false;

    const el = ref.current;
    if (!el) return;
    let hls: Hls | undefined;
    setLevels([]);
    setQuality(-1);

    if (url.includes('.m3u8') && Hls.isSupported()) {
      hls = new Hls({ enableWorker: true, startLevel: -1 });
      hlsRef.current = hls;
      hls.loadSource(url);
      hls.attachMedia(el);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        const seen = new Set<number>();
        const parsed = hls!.levels
          .map((level, index) => ({ index, height: level.height || 0, bitrate: level.bitrate || 0 }))
          .filter(level => {
            if (level.height <= 0 || seen.has(level.height)) return false;
            seen.add(level.height);
            return true;
          })
          .sort((a, b) => b.height - a.height);
        setLevels(parsed);
      });
    } else {
      el.src = url;
      hlsRef.current = null;
    }

    return () => {
      session.current='';
      requestBudget.current?.cancel();
      requestBudget.current=null;
      coverage.current=null;
      hlsRef.current = null;
      hls?.destroy();
      el.removeAttribute('src');
      el.load();
    };
  }, [url, videoId]);

  const selectQuality = (value: number) => {
    setQuality(value);
    if (hlsRef.current) hlsRef.current.currentLevel = value;
  };

  const sendWatchProgress = async (force = false) => {
    const el = ref.current;
    if (!el || !videoId || !session.current || !requestBudget.current) return;

    const watched = Math.min(86400,Math.max(0, Math.floor(watchedSeconds.current)));
    if (watched <= lastSentWatch.current) return;
    if (!force && watched - lastSentWatch.current < 5 && !(watched >= 10 && lastSentWatch.current < 10)) return;

    const budget=requestBudget.current;
    if(budget.busy()){if(force)budget.defer();return;}
    const request=budget.start();if(!request)return;
    lastSentWatch.current = watched;
    const sentSession=session.current;

    try {
      const result: any = await api(`/api/videos/${videoId}/view`, {
        method: 'POST',
        signal:request.signal,
        body: JSON.stringify({
          sessionId: sentSession,
          impressionId,
          watchSeconds: watched,
          currentTime: Math.min(86400,Math.max(0, el.currentTime || 0)),
          completion: Number.isFinite(el.duration) && el.duration>0 ? Math.min(1, watchedSeconds.current / el.duration) : 0,
          coverage:coverage.current?.snapshot()??undefined
        })
      });

      if (sentSession===session.current && result.countedView && !countedLocally.current) {
        countedLocally.current = true;
        onViewCounted?.(Number(result.publicViews || 0));
      }
    } catch {
      // Do not queue retries or stop playback on an analytics failure.
    } finally {
      const flush=request.finish();
      if(flush&&sentSession===session.current)void sendWatchProgress(true);
    }
  };

  const progress = () => {
    const el = ref.current;
    if (!el) return;

    const current = Math.max(0, el.currentTime || 0);

    if (el.paused || el.seeking || el.readyState < 2) {
      lastMediaTime.current = current;
      return;
    }

    if (lastMediaTime.current != null) {
      const mediaDelta = current - lastMediaTime.current;
      const rate = Math.max(0.25, el.playbackRate || 1);
      const activeWatchDelta = mediaDelta / rate;

      // Large jumps are seeks/stalls, not genuine watch time.
      if (activeWatchDelta > 0 && activeWatchDelta <= 5) {
        watchedSeconds.current += activeWatchDelta;
        if(rate<=MAX_COVERAGE_RATE&&videoId&&session.current&&Number.isFinite(el.duration)&&el.duration>0&&el.duration<=86400){
          (coverage.current??=createCoverageTracker()).add(lastMediaTime.current,current,el.duration);
        }
      }
    }

    lastMediaTime.current = current;

    const watched = Math.floor(watchedSeconds.current);
    if (watched - lastSentWatch.current >= 5 || (watched >= 10 && lastSentWatch.current < 10)) {
      void sendWatchProgress();
    }
  };

  const sourceLabel = variants.length ? `${Math.max(...variants.map(v => Number(v.height) || 0))}p max` : 'Source';

  return <div className="player-shell">
    <video
      ref={ref}
      className="player"
      poster={poster || VIDEO_PLACEHOLDER}
      controls
      playsInline
      onPlay={() => { lastMediaTime.current = ref.current?.currentTime ?? null; }}
      onPause={() => { void sendWatchProgress(true); }}
      onSeeking={() => { lastMediaTime.current = null; }}
      onSeeked={() => { lastMediaTime.current = ref.current?.currentTime ?? null; }}
      onEnded={() => { void sendWatchProgress(true); }}
      onTimeUpdate={progress}
    />
    <div className="quality-menu" title="Качество видео">
      <span>HD</span>
      {levels.length > 0 ? <select value={quality} onChange={e => selectQuality(Number(e.target.value))}>
        <option value={-1}>Auto</option>
        {levels.map(level => <option key={level.index} value={level.index}>{level.height}p</option>)}
      </select> : <span className="quality-source">{sourceLabel}</span>}
    </div>
  </div>;
}

