import type { ReactNode } from 'react';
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

export function VideoCard({ v, rank }: { v: VideoT; rank?: number }) {
  return <Link to={`/video/${v.id}`} className="video-card">
    <div className="thumb-wrap">{rank && <span className={`rank r${rank}`}>{rank}</span>}<SafeThumb src={v.thumbnail_url} alt={`Обложка: ${v.title}`} /><span className="duration">{v.category}</span><span className="play-hover"><Play /></span></div>
    <div className="video-meta"><img className="avatar" src={v.creator_avatar || `https://api.dicebear.com/9.x/thumbs/svg?seed=${v.username}`} /><div><h3>{v.title}</h3><p>{v.creator_name}</p><div className="metrics"><span><Eye />{fmt(v.views)}</span><span><MessageCircle />{fmt(v.comments_count)}</span><span>{date(v.published_at)}</span></div>{v.tags && v.tags.length > 0 && <div className="mini-tags">{v.tags.slice(0, 3).map(tag => <span key={tag.name}>#{tag.name}</span>)}</div>}{v.why_recommended && <small className="why">{v.why_recommended}</small>}</div></div>
  </Link>;
}
export function VideoGrid({ videos, ranked = false }: { videos: VideoT[]; ranked?: boolean }) { return <div className="video-grid">{videos.map((v, i) => <VideoCard key={v.id} v={v} rank={ranked ? i + 1 : undefined} />)}</div>; }


export function Stat({ n, label }: { n: any; label: string }) { return <div className="stat"><strong>{typeof n === 'number' ? fmt(n) : n}</strong><span>{label}</span></div>; }
