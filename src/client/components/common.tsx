import {useEffect,useRef,useState,type ReactNode} from 'react';
import type {TrafficSource} from '../../shared/traffic.ts';
import {observeThumbnail,recordTraffic} from '../features/analytics/traffic.ts';
import { Link } from 'react-router-dom';
import { Play, Eye, MessageCircle } from 'lucide-react';
import { fmt, date } from '../api.ts';
import type { VideoT } from '../types.ts';

export function PageLoader() { return <div className="page-center"><div className="loader" /><span>Загрузка…</span></div>; }
export function ErrorBox({ message }: { message: string }) { return <div className="error-box">{message}</div>; }
export const VIDEO_PLACEHOLDER = '/video-placeholder.svg';
export function SafeThumb({ src, alt = '', className, loading = 'lazy' }: { src?: string | null; alt?: string; className?: string; loading?: 'eager' | 'lazy' }) {
  return <img
    src={src || VIDEO_PLACEHOLDER}
    alt={alt}
    className={className}
    loading={loading}
    onError={event => {
      const img = event.currentTarget;
      if (img.dataset.fallbackApplied === '1') return;
      img.dataset.fallbackApplied = '1';
      img.src = VIDEO_PLACEHOLDER;
    }}
  />;
}
export function SectionTitle({ icon, title, sub, more }: { icon?: ReactNode; title: string; sub?: string; more?: string }) {
  return <div className="section-title"><div><h2>{icon}{title}</h2>{sub && <p>{sub}</p>}</div>{more && <Link to={more}>Смотреть всё →</Link>}</div>;
}

export function VideoCard({v,rank,source}:{v:VideoT;rank?:number;source?:TrafficSource}){
  const thumb=useRef<HTMLDivElement>(null);
  const exposure=source==='recommended'?v.recommendation_exposure:undefined;
  const [qualified,setQualified]=useState<{id:string;videoId:string;source:TrafficSource;exposure?:string}|null>(null);
  const current=qualified?.videoId===v.id&&qualified.source===source&&qualified.exposure===exposure?qualified:null;
  useEffect(()=>{
    if(!source||!thumb.current||typeof crypto.randomUUID!=='function')return;
    const element=thumb.current;
    return observeThumbnail(element,()=>{
      const id=crypto.randomUUID();
      if(recordTraffic({id,videoId:v.id,source,kind:'impression',exposure}))setQualified({id,videoId:v.id,source,exposure});
    });
  },[v.id,source,exposure]);
  return <Link to={`/video/${v.id}`} className="video-card" state={current?{impressionId:current.id}:undefined} onClick={event=>{
    if(current&&event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&!event.defaultPrevented){
      recordTraffic({...current,kind:'click'});
    }
  }}>
    <div className="thumb-wrap" ref={thumb}>{rank && <span className={`rank r${rank}`}>{rank}</span>}<SafeThumb src={v.thumbnail_url} alt={`Обложка: ${v.title}`} /><span className="duration">{v.category}</span><span className="play-hover"><Play /></span></div>
    <div className="video-meta"><img className="avatar" src={v.creator_avatar || `https://api.dicebear.com/9.x/thumbs/svg?seed=${v.username}`} /><div><h3>{v.title}</h3><p>{v.creator_name}</p><div className="metrics"><span><Eye />{fmt(v.views)}</span><span><MessageCircle />{fmt(v.comments_count)}</span><span>{date(v.published_at)}</span></div>{v.tags && v.tags.length > 0 && <div className="mini-tags">{v.tags.slice(0, 3).map(tag => <span key={tag.name}>#{tag.name}</span>)}</div>}{v.why_recommended && <small className="why">{v.why_recommended}</small>}</div></div>
  </Link>;
}
export function VideoGrid({videos,ranked=false,source}:{videos:VideoT[];ranked?:boolean;source?:TrafficSource}){return <div className="video-grid">{videos.map((v,i)=><VideoCard key={v.id} v={v} rank={ranked?i+1:undefined} source={source}/>)}</div>;}


export function Stat({ n, label }: { n: any; label: string }) { return <div className="stat"><strong>{typeof n === 'number' ? fmt(n) : n}</strong><span>{label}</span></div>; }
