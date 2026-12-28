import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type ReactNode
} from 'react';
import {
  Link,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams
} from 'react-router-dom';
import Hls from 'hls.js';
import { api, date, fmt, uploadForm, uploadVideoChunks, type ChunkUploadSession } from './api.ts';
import RegionalAdministration from './RegionalAdministration.tsx';
import RegionIdentitySettings from './RegionIdentitySettings.tsx';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Bookmark,
  Bug,
  Camera,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Crown,
  Edit3,
  Eye,
  FileVideo2,
  Flag,
  FolderPlus,
  Heart,
  History,
  Home,
  ImageIcon,
  Library,
  ListVideo,
  LoaderCircle,
  LogIn,
  LogOut,
  Mail,
  Menu,
  MessageCircle,
  MoreHorizontal,
  Moon,
  Paperclip,
  Play,
  Radio,
  RefreshCw,
  Reply,
  Save,
  Search,
  Settings,
  Shield,
  Sparkles,
  Sun,
  Tag,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  RotateCcw,
  EyeOff,
  Copy,
  Upload,
  User as UserIcon,
  UserPlus,
  Users,
  Video,
  X
} from 'lucide-react';

type User = {
  id: string;
  email: string;
  username: string;
  display_name: string;
  avatar_url: string;
  banner_url: string;
  bio: string;
  comment_name_mode?: 'display_name' | 'username';
  role: 'user' | 'moderator' | 'admin';
};

type TagT = { id?: string; name: string; slug?: string; source?: string };
type VideoT = {
  id: string;
  creator_id: string;
  title: string;
  description: string;
  video_url: string;
  original_video_url?: string;
  hls_master_url?: string;
  thumbnail_url: string;
  thumbnail_source?: 'auto' | 'upload' | 'video';
  thumbnail_time_seconds?: number | null;
  category: string;
  views: number;
  likes: number;
  dislikes: number;
  favorites_count: number;
  comments_count: number;
  published_at: string;
  username: string;
  creator_name: string;
  creator_avatar: string;
  status?: string;
  visibility?: string;
  duration_seconds?: number;
  why_recommended?: string;
  recommendation_score?: number;
  tags?: TagT[];
  processing_progress?: number;
  processing_stage?: string;
  processing_error?: string | null;
  followers?: number;
  moderation_state?: 'active' | 'restricted' | 'removed';
  moderation_reason?: string;
  moderated_at?: string | null;
  queuePosition?: number | null;
  job?: any;
};
type CategoryT = { id: string; slug: string; name: string; description?: string; active?: number };
type CommentT = {
  id: string;
  video_id: string;
  user_id: string;
  parent_id: string | null;
  body: string;
  likes: number;
  dislikes: number;
  hidden: number;
  pinned: number;
  created_at: string;
  username: string;
  display_name: string;
  avatar_url: string;
  comment_name_mode?: 'display_name' | 'username';
  author_label?: string;
  viewer_reaction?: 'like' | 'dislike' | 'none';
};
type AuthCtx = { user: User | null; loading: boolean; refresh: () => Promise<void>; logout: () => Promise<void> };

const AuthContext = createContext<AuthCtx>({ user: null, loading: true, refresh: async () => {}, logout: async () => {} });
const useAuth = () => useContext(AuthContext);
const fallbackCategories = ['Anime', 'Games', 'Music', 'Tech', 'Art', 'Education', 'IRL'];

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = async () => {
    try {
      const result = await api<{ user: User | null }>('/api/auth/me');
      setUser(result.user);
    } finally {
      setLoading(false);
    }
  };
  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    setUser(null);
  };
  useEffect(() => { void refresh(); }, []);

  return (
    <AuthContext.Provider value={{ user, loading, refresh, logout }}>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<HomePage />} />
          <Route path="/top" element={<TopPage />} />
          <Route path="/live" element={<LivePage />} />
          <Route path="/stream/:id" element={<StreamPage />} />
          <Route path="/video/:id" element={<VideoPage />} />
          <Route path="/creator/:username" element={<CreatorPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/playlist/:id" element={<PlaylistPage />} />
          <Route path="/me" element={<Protected><MePage /></Protected>} />
          <Route path="/favorites" element={<Protected><LibraryPage kind="favorites" /></Protected>} />
          <Route path="/watch-later" element={<Protected><LibraryPage kind="watch-later" /></Protected>} />
          <Route path="/history" element={<Protected><LibraryPage kind="history" /></Protected>} />
          <Route path="/studio" element={<Protected><StudioPage /></Protected>} />
          <Route path="/studio/videos/:id/analytics" element={<Protected><VideoAnalyticsPage /></Protected>} />
          <Route path="/bug-report" element={<Protected><BugReportPage /></Protected>} />
          <Route path="/moderation" element={<Role roles={['moderator', 'admin']}><ModerationPage /></Role>} />
          <Route path="/admin" element={<Role roles={['admin']}><AdminPage /></Role>} />
          <Route path="/squads" element={<SquadsPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route path="/auth" element={<AuthPage />} />
      </Routes>
    </AuthContext.Provider>
  );
}

function Protected({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <PageLoader />;
  return user ? <>{children}</> : <Navigate to="/auth" replace />;
}
function Role({ children, roles }: { children: ReactNode; roles: User['role'][] }) {
  const { user, loading } = useAuth();
  if (loading) return <PageLoader />;
  return user && roles.includes(user.role) ? <>{children}</> : <Navigate to="/" replace />;
}

function Shell() {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [q, setQ] = useState('');
  const [dark, setDark] = useState(() => localStorage.getItem('theme') === 'dark');
  const [mobile, setMobile] = useState(false);
  const [unread, setUnread] = useState(0);
  const [serviceStatus, setServiceStatus] = useState<{region:string;effectiveMode:'active'|'read_only'|'disabled'} | null>(null);

  useEffect(() => {
    let alive = true;
    const refresh = () => api<{region:string;effectiveMode:'active'|'read_only'|'disabled'}>('/api/region/status')
      .then(status => { if (alive) setServiceStatus(status); }).catch(() => { if (alive) setServiceStatus(null); });
    void refresh();
    const timer = window.setInterval(refresh, 15_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [loc.pathname, loc.search]);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  }, [dark]);
  useEffect(() => {
    if (!user) { setUnread(0); return; }
    let alive = true;
    const refreshUnread = () => api<any>('/api/me/summary').then(r => { if (alive) setUnread(r.counts.notifications); }).catch(() => {});
    void refreshUnread();
    const timer = window.setInterval(refreshUnread, 20_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [user, loc.pathname]);
  useEffect(() => { setMobile(false); }, [loc.pathname, loc.search]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (q.trim()) nav(`/search?q=${encodeURIComponent(q.trim())}`);
  };
  const active = (path: string) => loc.pathname === path ? 'active' : '';

  return <div className="app-shell">
    <header className="topbar">
      <Link to="/" className="brand"><img className="brand-logo" src="/nekostream-logo.png" alt="" /><span>NekoStream</span><b>β</b></Link>
      <nav className="desktop-nav">
        <Link className={active('/')} to="/"><Home />Главная</Link>
        <Link className={active('/top')} to="/top"><Sparkles />Топ</Link>
        <Link className={active('/live')} to="/live"><Radio />Стримы</Link>
        <Link className={active('/squads')} to="/squads"><Users />Сквады</Link>
      </nav>
      <form className="searchbar" onSubmit={submit}><Search /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Видео, авторы, теги..." /><button>Найти</button></form>
      <div className="top-actions">
        <button className="icon-btn" onClick={() => setDark(!dark)}>{dark ? <Sun /> : <Moon />}</button>
        {user ? <>
          <Link className="icon-btn bug-button" to={`/bug-report?from=${encodeURIComponent(loc.pathname + loc.search)}`} title="Сообщить об ошибке"><Bug /></Link>
          <NotificationBell unread={unread} onUnreadChange={setUnread} />
          <Link className="icon-btn" to="/studio" title="Creator Studio"><Upload /></Link>
          {(user.role === 'moderator' || user.role === 'admin') && <Link className="icon-btn mod" to="/moderation"><Shield /></Link>}
          {user.role === 'admin' && <Link className="icon-btn admin" to="/admin"><Crown /></Link>}
          <div className="user-pill">
            <Link to="/me"><img src={user.avatar_url || `https://api.dicebear.com/9.x/thumbs/svg?seed=${user.username}`} /><span>{user.display_name}</span></Link>
            <button onClick={logout}>Выйти</button>
          </div>
        </> : <Link className="primary small" to="/auth"><LogIn />Войти</Link>}
        <button className="icon-btn mobile-menu" onClick={() => setMobile(!mobile)}>{mobile ? <X /> : <Menu />}</button>
      </div>
    </header>
    {mobile && <div className="mobile-drawer" role="dialog" aria-label="Мобильное меню">
      <Link className={active('/')} to="/">Главная</Link>
      <Link className={active('/top')} to="/top">Топ</Link>
      <Link className={active('/live')} to="/live">Стримы</Link>
      <Link className={active('/squads')} to="/squads">Сквады</Link>
      {user && <>
        <span className="mobile-drawer-separator" />
        <Link to="/me?tab=notifications">Уведомления{unread > 0 ? ` · ${unread > 99 ? '99+' : unread}` : ''}</Link>
        <Link to="/me">Мой NekoStream</Link>
        <Link to="/studio">Creator Studio</Link>
        <Link to={`/bug-report?from=${encodeURIComponent(loc.pathname + loc.search)}`}>Сообщить об ошибке</Link>
        {(user.role === 'moderator' || user.role === 'admin') && <Link to="/moderation">Модерация</Link>}
        {user.role === 'admin' && <Link to="/admin">Администрация</Link>}
        <button className="mobile-logout" onClick={() => { setMobile(false); void logout(); }}>Выйти</button>
      </>}
    </div>}
    <main>
      {serviceStatus?.effectiveMode === 'read_only' && <div className="page"><div className="error-box" role="status">Регион {serviceStatus.region}: временно доступен только просмотр. Изменения и новые загрузки приостановлены.</div></div>}
      {serviceStatus?.effectiveMode === 'disabled' && !(user?.role === 'admin' && /^\/admin\/?$/i.test(loc.pathname))
        ? <div className="page-center"><AlertTriangle /><h2>Регион временно недоступен</h2><p>Обслуживание региона {serviceStatus.region} приостановлено. Статус обновляется автоматически.</p>{user?.role === 'admin' ? <Link className="primary" to="/admin?tab=regions">Управление регионами</Link> : !user ? <Link to="/auth">Вход в аккаунт</Link> : null}</div>
        : <Outlet />}
    </main>
    <nav className="bottom-nav" aria-label="Основная навигация">
      <Link className={active('/')} to="/"><Home /><span>Главная</span></Link>
      <Link className={active('/top')} to="/top"><Sparkles /><span>Топ</span></Link>
      <Link className={loc.pathname === '/live' || loc.pathname.startsWith('/stream/') ? 'active' : ''} to="/live"><Radio /><span>Стримы</span></Link>
      <Link className={loc.pathname.startsWith('/studio') ? 'active' : ''} to="/studio"><Upload /><span>Студия</span></Link>
      {user ? <Link className={['/me', '/favorites', '/watch-later', '/history'].some(path => loc.pathname === path || loc.pathname.startsWith(path + '/')) ? 'active' : ''} to="/me"><UserIcon /><span>Моё</span></Link> : <Link className={active('/auth')} to="/auth"><LogIn /><span>Войти</span></Link>}
    </nav>
  </div>;
}

function PageLoader() { return <div className="page-center"><div className="loader" /><span>Загрузка…</span></div>; }
function ErrorBox({ message }: { message: string }) { return <div className="error-box">{message}</div>; }
const VIDEO_PLACEHOLDER = '/video-placeholder.svg';
function SafeThumb({ src, alt = '', className, loading = 'lazy' }: { src?: string | null; alt?: string; className?: string; loading?: 'eager' | 'lazy' }) {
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
function SectionTitle({ icon, title, sub, more }: { icon?: ReactNode; title: string; sub?: string; more?: string }) {
  return <div className="section-title"><div><h2>{icon}{title}</h2>{sub && <p>{sub}</p>}</div>{more && <Link to={more}>Смотреть всё →</Link>}</div>;
}

function VideoCard({ v, rank }: { v: VideoT; rank?: number }) {
  return <Link to={`/video/${v.id}`} className="video-card">
    <div className="thumb-wrap">{rank && <span className={`rank r${rank}`}>{rank}</span>}<SafeThumb src={v.thumbnail_url} alt={`Обложка: ${v.title}`} /><span className="duration">{v.category}</span><span className="play-hover"><Play /></span></div>
    <div className="video-meta"><img className="avatar" src={v.creator_avatar || `https://api.dicebear.com/9.x/thumbs/svg?seed=${v.username}`} /><div><h3>{v.title}</h3><p>{v.creator_name}</p><div className="metrics"><span><Eye />{fmt(v.views)}</span><span><MessageCircle />{fmt(v.comments_count)}</span><span>{date(v.published_at)}</span></div>{v.tags && v.tags.length > 0 && <div className="mini-tags">{v.tags.slice(0, 3).map(tag => <span key={tag.name}>#{tag.name}</span>)}</div>}{v.why_recommended && <small className="why">{v.why_recommended}</small>}</div></div>
  </Link>;
}
function VideoGrid({ videos, ranked = false }: { videos: VideoT[]; ranked?: boolean }) { return <div className="video-grid">{videos.map((v, i) => <VideoCard key={v.id} v={v} rank={ranked ? i + 1 : undefined} />)}</div>; }


function notificationHref(item: any) {
  if (item.target_type === 'video' && item.target_id) return `/video/${item.target_id}`;
  if (item.target_type === 'bug_report') return '/bug-report';
  if (item.target_type === 'user' && item.actor_username) return `/creator/${item.actor_username}`;
  if (item.actor_username && ['new_follower'].includes(item.type)) return `/creator/${item.actor_username}`;
  return '/me?tab=notifications';
}

function notificationActor(item: any) {
  if (item.actor_name && item.actor_username) return `${item.actor_name} (@${item.actor_username})`;
  if (item.actor_name) return item.actor_name;
  if (item.actor_username) return `@${item.actor_username}`;
  return '';
}

function notificationBody(item: any) {
  const commentBody = typeof item.context?.commentBody === 'string' ? item.context.commentBody.trim() : '';
  if (commentBody && ['comment', 'comment_reply'].includes(item.type)) return commentBody;
  if (item.type === 'new_video' && item.video_title) return `«${item.video_title}»`;
  return item.message || '';
}

function NotificationItem({ item, compact = false, onOpen }: { item: any; compact?: boolean; onOpen?: (item: any) => void }) {
  const actorHref = item.actor_username ? `/creator/${item.actor_username}` : '';
  const href = notificationHref(item);
  const actorLabel = item.actor_name || (item.actor_username ? `@${item.actor_username}` : 'NekoStream');
  const body = notificationBody(item);
  const open = () => onOpen?.(item);

  return <div className={`${compact ? 'notification-mini' : 'notification-row'} ${!item.read_at ? 'unread' : ''}`}>
    {actorHref ? <Link className="notification-avatar-link" to={actorHref} onClick={open}><img src={item.actor_avatar || `https://api.dicebear.com/9.x/thumbs/svg?seed=${item.actor_username}`} alt="" /></Link> : <span className="notification-avatar-link"><img src={item.actor_avatar || 'https://api.dicebear.com/9.x/thumbs/svg?seed=system'} alt="" /></span>}
    <div className="notification-card-copy">
      <div className="notification-card-heading">
        {actorHref ? <Link className="notification-actor-link" to={actorHref} onClick={open}>{actorLabel}</Link> : <strong>{actorLabel}</strong>}
        <span>{notificationTitle(item)}</span>
      </div>
      {item.type === 'new_video' && item.video_thumbnail ? <Link to={href} className="notification-video-preview" onClick={open}>
        <SafeThumb src={item.video_thumbnail} alt={item.video_title || 'Новое видео'} />
        <span><strong>{item.video_title || 'Новое видео'}</strong><small>Перейти к просмотру</small></span>
      </Link> : <Link to={href} className="notification-event-link" onClick={open}><p>{body}</p></Link>}
      <small className="notification-time">{date(item.created_at)}</small>
    </div>
    {!compact && <Link className="notification-open" to={href} onClick={open}>Открыть →</Link>}
  </div>;
}

function NotificationBell({ unread, onUnreadChange }: { unread: number; onUnreadChange: (value: number | ((prev: number) => number)) => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const loc = useLocation();

  useEffect(() => { setOpen(false); }, [loc.pathname, loc.search]);

  const load = async () => {
    setLoading(true);
    try {
      const result: any = await api('/api/me/notifications');
      setItems(result.notifications.slice(0, 6));
    } finally {
      setLoading(false);
    }
  };

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next) await load();
  };

  const markRead = async (item: any) => {
    if (item.read_at) return;
    const stamp = new Date().toISOString();
    setItems(current => current.map(row => row.id === item.id ? { ...row, read_at: stamp } : row));
    onUnreadChange((value: number) => Math.max(0, value - 1));
    try {
      await api('/api/me/notifications/read', { method: 'POST', body: JSON.stringify({ ids: [item.id] }) });
    } catch {
      await load();
    }
  };

  const readAll = async () => {
    await api('/api/me/notifications/read', { method: 'POST', body: JSON.stringify({}) });
    setItems(current => current.map(row => ({ ...row, read_at: row.read_at || new Date().toISOString() })));
    onUnreadChange(0);
  };

  return <div className="notification-menu">
    <button className="icon-btn notification-button" onClick={() => void toggle()} title="Уведомления" aria-expanded={open}><Bell />{unread > 0 && <b>{unread > 99 ? '99+' : unread}</b>}</button>
    {open && <div className="notification-popover">
      <div className="notification-popover-head"><div><strong>Уведомления</strong><span>{unread ? `${unread} непрочитанных` : 'Новых нет'}</span></div>{unread > 0 && <button onClick={() => void readAll()}>Прочитать всё</button>}</div>
      <div className="notification-popover-list">
        {loading ? <div className="notification-popover-empty"><LoaderCircle className="spin" />Загружаем…</div> : items.length ? items.map(item => <NotificationItem key={item.id} item={item} compact onOpen={row => void markRead(row)} />) : <div className="notification-popover-empty">Уведомлений пока нет.</div>}
      </div>
      <Link className="notification-popover-footer" to="/me?tab=notifications">Открыть полностью</Link>
    </div>}
  </div>;
}

function HomePage() {
  const [videos, setVideos] = useState<VideoT[]>([]);
  const [top, setTop] = useState<VideoT[]>([]);
  const [streams, setStreams] = useState<any[]>([]);
  const [categories, setCategories] = useState<string[]>(fallbackCategories);
  const [category, setCategory] = useState('Все');
  const [error, setError] = useState('');
  useEffect(() => {
    Promise.all([api('/api/videos?sort=recommended'), api('/api/videos/top?window=7d'), api('/api/streams'), api('/api/meta/categories')])
      .then(([a, b, c, meta]: any) => { setVideos(a.videos); setTop(b.videos.slice(0, 5)); setStreams(c.streams.filter((s: any) => s.status === 'live').slice(0, 4)); setCategories(meta.categories.map((x: CategoryT) => x.name)); })
      .catch(e => setError(e.message));
  }, []);
  useEffect(() => {
    api(`/api/videos?sort=recommended${category === 'Все' ? '' : `&category=${encodeURIComponent(category)}`}`).then((r: any) => setVideos(r.videos)).catch(() => {});
  }, [category]);
  const hero = videos[0];
  return <div className="page home-page">{error && <ErrorBox message={error} />}
    <div className="home-layout">
      <div className="home-main">
        {streams.length > 0 && <section className="home-live"><SectionTitle icon={<Radio />} title="Сейчас в эфире" sub="Живые стримы прямо сейчас" more="/live" /><div className="live-strip">{streams.map(s => <Link className="live-card" to={`/stream/${s.id}`} key={s.id}><div><SafeThumb src={s.thumbnail_url} alt={`Обложка стрима: ${s.title}`} /><span className="live-badge">LIVE</span><span className="viewers"><Eye />{fmt(s.viewer_count)}</span></div><strong>{s.title}</strong><small>{s.creator_name} · {s.category}</small></Link>)}</div></section>}
        <div className="category-row">{['Все', ...categories].map(c => <button key={c} className={category === c ? 'on' : ''} onClick={() => setCategory(c)}>{c}</button>)}</div>
        <section><SectionTitle icon={<Sparkles />} title="Для тебя" sub="Смешиваем свежесть, интересы и активность зрителей" /><VideoGrid videos={videos} /></section>
      </div>
      <aside className="home-sidebar">
        <div className="hero home-hero" style={{ backgroundImage: `linear-gradient(90deg,rgba(5,16,40,.92),rgba(5,16,40,.2)),url(${hero?.thumbnail_url || 'https://picsum.photos/seed/nekoh/1600/800'})` }}><div><span className="eyebrow">РЕКОМЕНДУЕМ СЕГОДНЯ</span><h1>{hero?.title || 'NekoStream'}</h1><p>{hero?.description || 'Видео, стримы и авторы в одном живом пространстве.'}</p>{hero && <Link className="primary" to={`/video/${hero.id}`}><Play />Смотреть</Link>}</div></div>
        <div className="ranking"><div className="ranking-head"><span>🔥 Топ недели</span><Link to="/top">Все</Link></div>{top.slice(0, 5).map((v, i) => <Link to={`/video/${v.id}`} key={v.id}><b>{i + 1}</b><SafeThumb src={v.thumbnail_url} alt={`Обложка: ${v.title}`} /><div><strong>{v.title}</strong><span>{fmt(v.views)} просмотров</span></div></Link>)}</div>
      </aside>
    </div>
  </div>;
}

function TopPage() {
  const [window, setWindow] = useState('7d');
  const [videos, setVideos] = useState<VideoT[]>([]);
  useEffect(() => { api(`/api/videos/top?window=${window}`).then((r: any) => setVideos(r.videos)); }, [window]);
  return <div className="page"><SectionTitle icon={<Sparkles />} title="Топ видео" sub="Рейтинг учитывает просмотры и скорость набора аудитории" /><div className="segmented"><button onClick={() => setWindow('24h')} className={window === '24h' ? 'on' : ''}>24 часа</button><button onClick={() => setWindow('7d')} className={window === '7d' ? 'on' : ''}>7 дней</button><button onClick={() => setWindow('all')} className={window === 'all' ? 'on' : ''}>Всё время</button></div><VideoGrid videos={videos} ranked /></div>;
}

type PlayerLevel = { index: number; height: number; bitrate: number };
function VideoPlayer({
  url,
  videoId,
  variants = [],
  poster,
  onViewCounted
}: {
  url: string;
  videoId?: string;
  variants?: Array<{ height: number; bitrate: number }>;
  poster?: string;
  onViewCounted?: (publicViews: number) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const session = useRef(crypto.randomUUID());
  const watchedSeconds = useRef(0);
  const lastMediaTime = useRef<number | null>(null);
  const lastSentWatch = useRef(0);
  const countedLocally = useRef(false);
  const [levels, setLevels] = useState<PlayerLevel[]>([]);
  const [quality, setQuality] = useState(-1);

  useEffect(() => {
    session.current = crypto.randomUUID();
    watchedSeconds.current = 0;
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
      hlsRef.current = null;
      hls?.destroy();
    };
  }, [url, videoId]);

  const selectQuality = (value: number) => {
    setQuality(value);
    if (hlsRef.current) hlsRef.current.currentLevel = value;
  };

  const sendWatchProgress = async (force = false) => {
    const el = ref.current;
    if (!el || !videoId) return;

    const watched = Math.max(0, Math.floor(watchedSeconds.current));
    if (watched <= 0) return;
    if (!force && watched - lastSentWatch.current < 5 && !(watched >= 10 && lastSentWatch.current < 10)) return;

    lastSentWatch.current = watched;

    try {
      const result: any = await api(`/api/videos/${videoId}/view`, {
        method: 'POST',
        body: JSON.stringify({
          sessionId: session.current,
          watchSeconds: watched,
          currentTime: Math.max(0, el.currentTime || 0),
          completion: el.duration ? Math.min(1, watchedSeconds.current / el.duration) : 0
        })
      });

      if (result.countedView && !countedLocally.current) {
        countedLocally.current = true;
        onViewCounted?.(Number(result.publicViews || 0));
      }
    } catch {
      // Playback should never stop because analytics failed.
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

function playlistVisibilityLabel(value: string) {
  if (value === 'public') return 'Публичный';
  if (value === 'unlisted') return 'По ссылке';
  return 'Приватный';
}

function PlaylistPicker({ videoId }: { videoId: string }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [playlists, setPlaylists] = useState<any[]>([]);
  const [message, setMessage] = useState('');
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'unlisted' | 'private'>('private');

  const load = async () => {
    const result: any = await api(`/api/me/playlists?videoId=${encodeURIComponent(videoId)}`);
    setPlaylists(result.playlists);
  };

  const toggle = async () => {
    if (!user) return location.assign('/auth');
    const next = !open;
    setOpen(next);
    setMessage('');
    if (next) {
      try { await load(); }
      catch (error: any) { setMessage(error.message); }
    }
  };

  const add = async (id: string) => {
    try {
      const result: any = await api(`/api/playlists/${id}/videos/${videoId}`, { method: 'POST' });
      setPlaylists(current => current.map(item => item.id === id ? {
        ...item,
        contains_video: result.active ? 1 : 0,
        item_count: Math.max(0, Number(item.item_count || 0) + (result.active ? 1 : -1))
      } : item));
      setMessage(result.active ? 'Добавлено в плейлист' : 'Удалено из плейлиста');
    } catch (error: any) { setMessage(error.message); }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    try {
      const result: any = await api('/api/me/playlists', {
        method: 'POST',
        body: JSON.stringify({ title: title.trim(), visibility })
      });
      await api(`/api/playlists/${result.playlist.id}/videos/${videoId}`, { method: 'POST' });
      setPlaylists(current => [{ ...result.playlist, item_count: 1, contains_video: 1, cover_url: null }, ...current]);
      setTitle('');
      setVisibility('private');
      setCreating(false);
      setMessage(`Создан плейлист «${result.playlist.title}» и видео добавлено`);
    } catch (error: any) { setMessage(error.message); }
  };

  return <div className="playlist-picker">
    <button onClick={() => void toggle()}><ListVideo />В плейлист<ChevronDown /></button>
    {open && <div className="playlist-popover">
      <div className="playlist-popover-title"><strong>Сохранить в плейлист</strong><button className="playlist-create-toggle" onClick={() => setCreating(value => !value)}><FolderPlus />{creating ? 'Отмена' : 'Новый'}</button></div>
      {creating && <form className="playlist-mini-create" onSubmit={create}>
        <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Название плейлиста" maxLength={100} autoFocus />
        <select value={visibility} onChange={e => setVisibility(e.target.value as typeof visibility)}>
          <option value="private">Приватный</option>
          <option value="unlisted">По ссылке</option>
          <option value="public">Публичный</option>
        </select>
        <button className="primary" type="submit"><FolderPlus />Создать и добавить</button>
      </form>}
      <div className="playlist-picker-list">
        {playlists.length ? playlists.map(p => <button key={p.id} className={p.contains_video ? 'active' : ''} onClick={() => void add(p.id)}>
          <span className="playlist-check">{p.contains_video ? <CheckCircle2 /> : <ListVideo />}</span>
          <span><strong>{p.title}</strong><small>{p.item_count} видео · {playlistVisibilityLabel(p.visibility)}</small></span>
        </button>) : !creating && <button className="playlist-empty-create" onClick={() => setCreating(true)}><FolderPlus />Создать первый плейлист</button>}
      </div>
      {message && <small className="playlist-message">{message}</small>}
      <Link className="playlist-manage-link" to="/me?tab=playlists">Управление плейлистами →</Link>
    </div>}
  </div>;
}

function CommentCard({
  comment,
  replies,
  user,
  replyingTo,
  replyText,
  setReplyingTo,
  setReplyText,
  onReply,
  onReaction
}: {
  comment: CommentT;
  replies?: CommentT[];
  user: User | null;
  replyingTo: string | null;
  replyText: string;
  setReplyingTo: (id: string | null) => void;
  setReplyText: (value: string) => void;
  onReply: (comment: CommentT) => Promise<void>;
  onReaction: (comment: CommentT, reaction: 'like' | 'dislike') => Promise<void>;
}) {
  const label = comment.author_label || (comment.comment_name_mode === 'username' ? `@${comment.username}` : comment.display_name);
  const isReplying = replyingTo === comment.id;

  return <div className={`comment-card ${comment.parent_id ? 'comment-reply' : ''}`}>
    <img className="comment-avatar" src={comment.avatar_url || `https://api.dicebear.com/9.x/thumbs/svg?seed=${comment.username}`} alt="" />
    <div className="comment-content">
      <div className="comment-head">
        <strong>{label}</strong>
        {!!comment.pinned && <span className="tag">закреплено</span>}
        <small>{date(comment.created_at)}</small>
      </div>
      <p>{comment.body}</p>
      <div className="comment-actions">
        <button
          className={comment.viewer_reaction === 'like' ? 'selected' : ''}
          onClick={() => void onReaction(comment, 'like')}
          title="Нравится"
        ><ThumbsUp />{fmt(comment.likes)}</button>
        <button
          className={comment.viewer_reaction === 'dislike' ? 'selected' : ''}
          onClick={() => void onReaction(comment, 'dislike')}
          title="Не нравится"
        ><ThumbsDown />{comment.dislikes > 0 ? fmt(comment.dislikes) : ''}</button>
        <button onClick={() => {
          if (!user) return location.assign('/auth');
          setReplyingTo(isReplying ? null : comment.id);
          setReplyText('');
        }}><Reply />Ответить</button>
      </div>

      {isReplying && <form className="reply-form" onSubmit={async event => {
        event.preventDefault();
        await onReply(comment);
      }}>
        <span>Ответ для <b>{label}</b></span>
        <div><textarea autoFocus value={replyText} onChange={e => setReplyText(e.target.value)} placeholder="Напиши ответ…" maxLength={2000} /><button className="primary">Ответить</button></div>
      </form>}

      {!!replies?.length && <div className="comment-replies">
        {replies.map(reply => <CommentCard
          key={reply.id}
          comment={reply}
          user={user}
          replyingTo={replyingTo}
          replyText={replyText}
          setReplyingTo={setReplyingTo}
          setReplyText={setReplyText}
          onReply={onReply}
          onReaction={onReaction}
        />)}
      </div>}
    </div>
  </div>;
}

function VideoPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const [data, setData] = useState<any>(null);
  const [comments, setComments] = useState<CommentT[]>([]);
  const [text, setText] = useState('');
  const [replyText, setReplyText] = useState('');
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [commentSort, setCommentSort] = useState<'top' | 'new'>('top');
  const [error, setError] = useState('');

  const load = () => Promise.all([api(`/api/videos/${id}`), api(`/api/videos/${id}/comments`)]).then(([a, b]: any) => {
    setData(a);
    setComments(b.comments);
  }).catch(e => setError(e.message));
  useEffect(() => { void load(); }, [id, user?.id]);

  if (error) return <div className="page"><ErrorBox message={error} /></div>;
  if (!data) return <PageLoader />;

  const v = data.video;
  const isOwner = !!user && user.id === v.creator_id;
  const canModerate = !!user && (user.role === 'moderator' || user.role === 'admin');
  const moderationState = v.moderation_state || 'active';

  const toggleVideoReaction = async (target: 'like' | 'dislike') => {
    if (!user) return location.assign('/auth');
    const previous = data;
    const oldReaction: 'like' | 'dislike' | 'none' = data.viewer.liked ? 'like' : data.viewer.disliked ? 'dislike' : 'none';
    const nextReaction: 'like' | 'dislike' | 'none' = oldReaction === target ? 'none' : target;
    let likes = Number(v.likes || 0);
    let dislikes = Number(v.dislikes || 0);
    if (oldReaction === 'like') likes = Math.max(0, likes - 1);
    if (oldReaction === 'dislike') dislikes = Math.max(0, dislikes - 1);
    if (nextReaction === 'like') likes += 1;
    if (nextReaction === 'dislike') dislikes += 1;

    setData((current: any) => current ? {
      ...current,
      video: { ...current.video, likes, dislikes },
      viewer: { ...current.viewer, liked: nextReaction === 'like', disliked: nextReaction === 'dislike' }
    } : current);

    try {
      const result: any = await api(`/api/videos/${id}/reaction`, { method: 'POST', body: JSON.stringify({ reaction: nextReaction }) });
      setData((current: any) => current ? {
        ...current,
        video: { ...current.video, likes: result.likes, dislikes: result.dislikes },
        viewer: { ...current.viewer, liked: result.liked, disliked: result.disliked }
      } : current);
    } catch (e: any) {
      setData(previous);
      setError(e.message);
    }
  };

  const toggleLibrary = async (kind: 'favorite' | 'watch-later') => {
    if (!user) return location.assign('/auth');
    const previous = data;
    const key = kind === 'favorite' ? 'favorite' : 'watchLater';
    const next = !data.viewer[key];
    setData((current: any) => current ? {
      ...current,
      video: kind === 'favorite'
        ? { ...current.video, favorites_count: Math.max(0, Number(current.video.favorites_count || 0) + (next ? 1 : -1)) }
        : current.video,
      viewer: { ...current.viewer, [key]: next }
    } : current);
    try {
      const result: any = await api(`/api/videos/${id}/${kind}`, { method: 'POST' });
      setData((current: any) => current ? {
        ...current,
        video: kind === 'favorite' ? { ...current.video, favorites_count: result.favoritesCount } : current.video,
        viewer: { ...current.viewer, [key]: result.active }
      } : current);
    } catch (e: any) {
      setData(previous);
      setError(e.message);
    }
  };

  const toggleFollow = async () => {
    if (!user) return location.assign('/auth');
    const previous = data;
    const next = !data.viewer.following;
    setData((current: any) => current ? {
      ...current,
      video: { ...current.video, followers: Math.max(0, Number(current.video.followers || 0) + (next ? 1 : -1)) },
      viewer: { ...current.viewer, following: next }
    } : current);
    try {
      const result: any = await api(`/api/creators/${v.creator_id}/follow`, { method: 'POST' });
      setData((current: any) => current ? {
        ...current,
        video: { ...current.video, followers: result.followers },
        viewer: { ...current.viewer, following: result.following }
      } : current);
    } catch (e: any) {
      setData(previous);
      setError(e.message);
    }
  };

  const reportVideo = async () => {
    if (!user) return location.assign('/auth');
    const reason = prompt('Причина жалобы?')?.trim() || '';
    if (!reason) return;
    try {
      await api('/api/reports', { method: 'POST', body: JSON.stringify({ targetType: 'video', targetId: v.id, reason }) });
    } catch (e: any) { setError(e.message); }
  };

  const moderateVideo = async (action: 'restrict' | 'remove' | 'restore') => {
    if (!canModerate) return;
    if (action === 'remove' && !confirm('Удалить видео с платформы? Оно исчезнет из публичных лент, но staff сможет восстановить его позже.')) return;
    const reason = action === 'restore' ? '' : (prompt(action === 'restrict' ? 'Причина ограничения:' : 'Причина удаления:')?.trim() || '');
    if (action !== 'restore' && !reason) return;
    try {
      const result: any = await api(`/api/mod/videos/${v.id}`, { method: 'PATCH', body: JSON.stringify({ action, reason }) });
      setData((current: any) => current ? { ...current, video: result.video } : current);
    } catch (e: any) { setError(e.message); }
  };

  const copyVideoLink = async () => {
    try { await navigator.clipboard.writeText(window.location.href); }
    catch { /* Clipboard может быть недоступен в старом браузере. */ }
  };

  const addCommentToState = (comment: CommentT) => {
    setComments(current => [comment, ...current]);
    setData((current: any) => current ? {
      ...current,
      video: { ...current.video, comments_count: Number(current.video.comments_count || 0) + 1 }
    } : current);
  };

  const comment = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    try {
      const result: any = await api(`/api/videos/${id}/comments`, { method: 'POST', body: JSON.stringify({ body: text }) });
      addCommentToState(result.comment);
      setText('');
    } catch (e: any) { setError(e.message); }
  };

  const reply = async (target: CommentT) => {
    if (!replyText.trim()) return;
    try {
      const result: any = await api(`/api/videos/${id}/comments`, { method: 'POST', body: JSON.stringify({ body: replyText, parentId: target.id }) });
      addCommentToState(result.comment);
      setReplyText('');
      setReplyingTo(null);
    } catch (e: any) { setError(e.message); }
  };

  const commentReaction = async (comment: CommentT, reaction: 'like' | 'dislike') => {
    if (!user) return location.assign('/auth');
    const oldReaction = comment.viewer_reaction || 'none';
    const nextReaction: 'like' | 'dislike' | 'none' = oldReaction === reaction ? 'none' : reaction;
    const snapshot = comments;
    setComments(current => current.map(item => {
      if (item.id !== comment.id) return item;
      let likes = Number(item.likes || 0);
      let dislikes = Number(item.dislikes || 0);
      if (oldReaction === 'like') likes = Math.max(0, likes - 1);
      if (oldReaction === 'dislike') dislikes = Math.max(0, dislikes - 1);
      if (nextReaction === 'like') likes += 1;
      if (nextReaction === 'dislike') dislikes += 1;
      return { ...item, likes, dislikes, viewer_reaction: nextReaction };
    }));
    try {
      const result: any = await api(`/api/comments/${comment.id}/reaction`, { method: 'POST', body: JSON.stringify({ reaction: nextReaction }) });
      setComments(current => current.map(item => item.id === comment.id ? {
        ...item,
        likes: result.likes,
        dislikes: result.dislikes,
        viewer_reaction: result.reaction
      } : item));
    } catch (e: any) {
      setComments(snapshot);
      setError(e.message);
    }
  };

  const repliesByParent = comments.reduce<Record<string, CommentT[]>>((acc, item) => {
    if (!item.parent_id) return acc;
    (acc[item.parent_id] ||= []).push(item);
    return acc;
  }, {});
  Object.values(repliesByParent).forEach(items => items.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()));
  const topComments = comments.filter(item => !item.parent_id).sort((a, b) => {
    if (Number(b.pinned) !== Number(a.pinned)) return Number(b.pinned) - Number(a.pinned);
    if (commentSort === 'new') return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    const score = (item: CommentT) => Number(item.likes || 0) - Number(item.dislikes || 0);
    return score(b) - score(a) || new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });

  return <div className="page video-page"><div className="watch-layout"><div className="watch-main">
    <VideoPlayer
      url={v.video_url}
      videoId={v.id}
      variants={data.variants || []}
      poster={v.thumbnail_url}
      onViewCounted={publicViews => setData((current: any) => current ? { ...current, video: { ...current.video, views: publicViews } } : current)}
    />
    <h1 className="video-title">{v.title}</h1>
    <div className="watch-stats"><span><Eye />{fmt(v.views)} просмотров</span><span>{date(v.published_at)}</span><span className="tag">{v.category}</span>{moderationState !== 'active' && <span className={`moderation-chip ${moderationState}`}>{moderationState === 'removed' ? 'Удалено модерацией' : 'Ограничено модерацией'}</span>}</div>
    {v.tags?.length > 0 && <div className="video-tags">{v.tags.map((tag: TagT) => <Link key={tag.name} to={`/search?q=${encodeURIComponent(tag.name)}`}>#{tag.name}</Link>)}</div>}
    <div className="creator-row">
      <Link to={`/creator/${v.username}`} className="creator-info"><img src={v.creator_avatar} /><div><strong>{v.creator_name}</strong><span>{fmt(v.followers)} подписчиков</span></div></Link>
      {isOwner
        ? <Link className="primary owner-stats-link" to={`/studio/videos/${v.id}/analytics`}><BarChart3 />Статистика видео</Link>
        : <button className={data.viewer.following ? 'secondary' : 'primary'} onClick={() => void toggleFollow()}><UserPlus />{data.viewer.following ? 'Вы подписаны' : 'Подписаться'}</button>}
      <div className="watch-actions">
        <button className={data.viewer.liked ? 'selected' : ''} onClick={() => void toggleVideoReaction('like')}><ThumbsUp />{fmt(v.likes)}</button>
        <button className={data.viewer.disliked ? 'selected' : ''} onClick={() => void toggleVideoReaction('dislike')}><ThumbsDown />{v.dislikes > 0 ? fmt(v.dislikes) : ''}</button>
        <button className={data.viewer.favorite ? 'selected' : ''} onClick={() => void toggleLibrary('favorite')}><Heart />Избранное</button>
        <button className={data.viewer.watchLater ? 'selected' : ''} onClick={() => void toggleLibrary('watch-later')}><Clock3 />Позже</button>
        <PlaylistPicker videoId={v.id} />
        <details className="video-more-menu">
          <summary title="Ещё"><MoreHorizontal /></summary>
          <div className="video-more-popover">
            <button onClick={() => void copyVideoLink()}><Copy />Копировать ссылку</button>
            {!isOwner && <button onClick={() => void reportVideo()}><Flag />Пожаловаться</button>}
            {isOwner && <><Link to={`/studio/videos/${v.id}/analytics`}><BarChart3 />Статистика</Link><Link to="/studio"><Edit3 />Метаданные</Link></>}
            {canModerate && <>
              <span className="video-more-separator" />
              {moderationState === 'active' && <button onClick={() => void moderateVideo('restrict')}><EyeOff />Ограничить доступ</button>}
              {moderationState === 'restricted' && <button onClick={() => void moderateVideo('restore')}><RotateCcw />Снять ограничение</button>}
              {moderationState !== 'removed' && <button className="danger-action" onClick={() => void moderateVideo('remove')}><Trash2 />Удалить с платформы</button>}
              {moderationState === 'removed' && <button onClick={() => void moderateVideo('restore')}><RotateCcw />Восстановить видео</button>}
            </>}
          </div>
        </details>
      </div>
    </div>
    <div className="description-box"><p>{v.description}</p></div>
    <section className="comments">
      <div className="comments-heading">
        <SectionTitle icon={<MessageCircle />} title={`Комментарии · ${fmt(v.comments_count ?? comments.length)}`} />
        <div className="comment-sort segmented"><button className={commentSort === 'top' ? 'on' : ''} onClick={() => setCommentSort('top')}>Лучшие</button><button className={commentSort === 'new' ? 'on' : ''} onClick={() => setCommentSort('new')}>Новые</button></div>
      </div>
      {user ? <form className="comment-form" onSubmit={comment}><img src={user.avatar_url || `https://api.dicebear.com/9.x/thumbs/svg?seed=${user.username}`} /><textarea value={text} onChange={e => setText(e.target.value)} placeholder="Напиши что-нибудь по делу. Желательно :)" maxLength={2000} /><button className="primary">Отправить</button></form> : <Link className="login-hint" to="/auth">Войдите, чтобы комментировать</Link>}
      <div className="comment-list">{topComments.map(c => <CommentCard
        key={c.id}
        comment={c}
        replies={repliesByParent[c.id] || []}
        user={user}
        replyingTo={replyingTo}
        replyText={replyText}
        setReplyingTo={setReplyingTo}
        setReplyText={setReplyText}
        onReply={reply}
        onReaction={commentReaction}
      />)}</div>
      {!topComments.length && <div className="empty compact">Комментариев пока нет. Можно оставить первый.</div>}
    </section>
  </div><aside className="related"><h3>Дальше</h3>{data.related.map((r: VideoT) => <VideoCard key={r.id} v={r} />)}</aside></div></div>;
}

function LivePage() {
  const [streams, setStreams] = useState<any[]>([]);
  useEffect(() => { api('/api/streams').then((r: any) => setStreams(r.streams)); }, []);
  return <div className="page"><SectionTitle icon={<Radio />} title="Стримы" sub="Прямые эфиры и запланированные трансляции" /><div className="live-grid">{streams.map(s => <Link to={`/stream/${s.id}`} className="live-card big" key={s.id}><div><SafeThumb src={s.thumbnail_url} alt={`Обложка стрима: ${s.title}`} />{s.status === 'live' && <span className="live-badge">LIVE</span>}<span className="viewers"><Eye />{fmt(s.viewer_count)}</span></div><strong>{s.title}</strong><small>{s.creator_name} · {s.category} · {s.status === 'upcoming' ? 'скоро' : s.status}</small></Link>)}</div></div>;
}
function StreamPage() {
  const { id } = useParams(); const { user } = useAuth(); const [data, setData] = useState<any>(null); const [text, setText] = useState('');
  useEffect(() => { api(`/api/streams/${id}`).then(setData); }, [id]);
  if (!data) return <PageLoader />;
  const send = async (event: FormEvent) => { event.preventDefault(); if (!text.trim()) return; const message: any = await api(`/api/streams/${id}/chat`, { method: 'POST', body: JSON.stringify({ body: text }) }); setData({ ...data, chat: [...data.chat, message] }); setText(''); };
  return <div className="page"><div className="stream-layout"><div><VideoPlayer url={data.stream.hls_url} /><h1>{data.stream.title}</h1><div className="creator-row"><img className="avatar large" src={data.stream.creator_avatar} /><div><strong>{data.stream.creator_name}</strong><span>{data.stream.category} · {fmt(data.stream.viewer_count)} зрителей</span></div></div></div><aside className="chat"><h3>Чат стрима</h3><div className="chat-list">{data.chat.map((m: any) => <div key={m.id}><b>{m.display_name}</b> {m.body}</div>)}</div>{user ? <form onSubmit={send}><input value={text} onChange={e => setText(e.target.value)} placeholder="Сообщение..." /><button>→</button></form> : <Link to="/auth">Войти в чат</Link>}</aside></div></div>;
}

function CreatorPage() {
  const { username } = useParams();
  const { user } = useAuth();
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => { api(`/api/creator/${username}`).then(setData).catch((e: any) => setError(e.message)); }, [username, user?.id]);
  if (error) return <div className="page"><ErrorBox message={error} /></div>;
  if (!data) return <PageLoader />;
  const follow = async () => {
    if (!user) return location.assign('/auth');
    const previous = data;
    const next = !data.viewer.following;
    setData((current: any) => current ? { ...current, creator: { ...current.creator, followers: Math.max(0, Number(current.creator.followers || 0) + (next ? 1 : -1)) }, viewer: { ...current.viewer, following: next } } : current);
    try {
      const result: any = await api(`/api/creators/${data.creator.id}/follow`, { method: 'POST' });
      setData((current: any) => current ? { ...current, creator: { ...current.creator, followers: result.followers }, viewer: { ...current.viewer, following: result.following } } : current);
    } catch (e: any) {
      setData(previous);
      setError(e.message);
    }
  };
  return <div><div className={`creator-banner ${data.creator.banner_url ? 'has-image' : ''}`} style={data.creator.banner_url ? { backgroundImage: `url(${data.creator.banner_url})` } : undefined} /><div className="page creator-page"><div className="creator-profile"><img src={data.creator.avatar_url || `https://api.dicebear.com/9.x/thumbs/svg?seed=${data.creator.username}`} /><div><h1>{data.creator.display_name}</h1><p>@{data.creator.username} · {fmt(data.creator.followers)} подписчиков</p><span>{data.creator.bio}</span></div><div className="creator-profile-actions">{data.viewer?.isOwner ? <Link className="secondary" to="/me?tab=settings"><Settings />Настроить профиль</Link> : <button className={data.viewer?.following ? 'secondary' : 'primary'} onClick={() => void follow()}><UserPlus />{data.viewer?.following ? 'Вы подписаны' : 'Подписаться'}</button>}</div></div><SectionTitle icon={<Video />} title="Видео автора" /><VideoGrid videos={data.videos} />{data.playlists?.length > 0 && <><SectionTitle icon={<ListVideo />} title="Плейлисты" /><div className="playlist-grid">{data.playlists.map((p: any) => <Link className="playlist-card creator-playlist-card" to={`/playlist/${p.id}`} key={p.id}><span className="creator-playlist-cover"><SafeThumb src={p.cover_url} alt={`Обложка плейлиста ${p.title}`} /><b><ListVideo />{p.item_count}</b></span><strong>{p.title}</strong><span>{p.item_count} видео</span></Link>)}</div></>}</div></div>;
}

function SearchPage() {
  const [params] = useSearchParams(); const q = params.get('q') || ''; const [data, setData] = useState<any>({ videos: [], creators: [], tags: [] });
  useEffect(() => { api(`/api/search?q=${encodeURIComponent(q)}`).then(setData); }, [q]);
  return <div className="page"><SectionTitle icon={<Search />} title={`Результаты: “${q}”`} />{data.tags.length > 0 && <div className="search-tags"><Tag />{data.tags.map((tag: any) => <Link key={tag.slug} to={`/search?q=${encodeURIComponent(tag.name)}`}>#{tag.name}<small>{tag.usage_count}</small></Link>)}</div>}{data.creators.length > 0 && <><h3>Авторы</h3><div className="creator-strip">{data.creators.map((c: any) => <Link to={`/creator/${c.username}`} key={c.id}><img src={c.avatar_url || `https://api.dicebear.com/9.x/thumbs/svg?seed=${c.username}`} /><strong>{c.display_name}</strong><small>{fmt(c.followers)} подписчиков</small></Link>)}</div></>}<SectionTitle title="Видео" /><VideoGrid videos={data.videos} /></div>;
}

function LibraryPage({ kind }: { kind: 'favorites' | 'watch-later' | 'history' }) {
  const [videos, setVideos] = useState<VideoT[]>([]);
  const titles = { favorites: 'Избранное', 'watch-later': 'Смотреть позже', history: 'История просмотров' };
  useEffect(() => { api(`/api/me/${kind}`).then((r: any) => setVideos(r.videos)); }, [kind]);
  return <div className="page"><SectionTitle icon={kind === 'favorites' ? <Heart /> : kind === 'history' ? <History /> : <Bookmark />} title={titles[kind]} />{videos.length ? <VideoGrid videos={videos} /> : <div className="empty">Здесь пока пусто.</div>}</div>;
}

function PlaylistPage() {
  const { id } = useParams(); const [data, setData] = useState<any>(null); const [error, setError] = useState('');
  useEffect(() => { api(`/api/playlists/${id}`).then(setData).catch((e: any) => setError(e.message)); }, [id]);
  if (error) return <div className="page"><ErrorBox message={error} /></div>;
  if (!data) return <PageLoader />;
  return <div className="page"><SectionTitle icon={<ListVideo />} title={data.playlist.title} sub={`${data.playlist.owner_name} · ${data.videos.length} видео`} /><p className="playlist-description">{data.playlist.description}</p>{data.videos.length ? <VideoGrid videos={data.videos} /> : <div className="empty">Плейлист пока пуст.</div>}</div>;
}

function MePage() {
  const { refresh } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'overview';
  const [summary, setSummary] = useState<any>(null);
  const [error, setError] = useState('');
  const load = () => api('/api/me/summary').then(setSummary).catch((e: any) => setError(e.message));
  useEffect(() => { void load(); }, []);
  if (!summary) return <PageLoader />;
  const user = summary.user;
  const setTab = (next: string) => setParams({ tab: next });
  const tabs = [
    ['overview', <UserIcon />, 'Обзор'],
    ['notifications', <Bell />, 'Уведомления'],
    ['playlists', <ListVideo />, 'Плейлисты'],
    ['favorites', <Heart />, 'Избранное'],
    ['later', <Bookmark />, 'Смотреть позже'],
    ['history', <History />, 'История'],
    ['following', <Users />, 'Подписки'],
    ['messages', <Mail />, 'Сообщения'],
    ['settings', <Settings />, 'Профиль и настройки']
  ] as const;

  return <div className="me-page">
    <div className={`me-banner ${user.banner_url ? 'has-image' : ''}`} style={user.banner_url ? { backgroundImage: `linear-gradient(0deg,rgba(5,16,40,.45),rgba(5,16,40,.06)),url(${user.banner_url})` } : undefined} />
    <div className="page me-layout">
      <aside className="me-sidebar">
        <div className="me-identity"><img src={user.avatar_url || `https://api.dicebear.com/9.x/thumbs/svg?seed=${user.username}`} /><h2>{user.display_name}</h2><span>@{user.username}</span><p>{user.bio || 'Добавь пару слов о себе в настройках профиля.'}</p></div>
        <nav>{tabs.map(([id, icon, label]) => <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{icon}<span>{label}</span>{id === 'notifications' && summary.counts.notifications > 0 && <b>{summary.counts.notifications}</b>}{id === 'messages' && <em>скоро</em>}</button>)}</nav>
        <Link className="creator-center-link" to="/studio"><BarChart3 />Creator Studio</Link>
        <Link className="creator-center-link bug-center-link" to="/bug-report?from=%2Fme"><Bug />Сообщить об ошибке</Link>
      </aside>
      <section className="me-content">{error && <ErrorBox message={error} />}
        {tab === 'overview' && <MeOverview summary={summary} />}
        {tab === 'notifications' && <NotificationsPanel onRead={load} />}
        {tab === 'playlists' && <PlaylistsPanel />}
        {tab === 'favorites' && <ProfileLibrary kind="favorites" />}
        {tab === 'later' && <ProfileLibrary kind="watch-later" />}
        {tab === 'history' && <ProfileLibrary kind="history" />}
        {tab === 'following' && <FollowingPanel />}
        {tab === 'messages' && <MessagesPlaceholder />}
        {tab === 'settings' && <ProfileSettings user={user} onSaved={async () => { await refresh(); await load(); }} />}
      </section>
    </div>
  </div>;
}

function MeOverview({ summary }: { summary: any }) {
  const c = summary.counts;
  return <><SectionTitle icon={<UserIcon />} title="Мой NekoStream" sub="Личная библиотека, подписки и активность в одном месте" /><div className="me-stat-grid"><Stat n={c.followers} label="Подписчики" /><Stat n={c.following} label="Подписки" /><Stat n={c.videos} label="Мои видео" /><Stat n={c.playlists} label="Плейлисты" /></div><div className="me-quick-grid"><Link to="/studio"><Upload /><div><strong>Загрузить видео</strong><span>Creator Studio и очередь обработки</span></div></Link><Link to="/me?tab=notifications"><Bell /><div><strong>Уведомления</strong><span>{c.notifications ? `${c.notifications} непрочитанных` : 'Всё просмотрено'}</span></div></Link><Link to="/me?tab=favorites"><Heart /><div><strong>Избранное</strong><span>{c.favorites} сохранено</span></div></Link><Link to="/me?tab=history"><History /><div><strong>История</strong><span>{c.history} видео</span></div></Link></div></>;
}

function notificationTitle(item: any) {
  const labels: Record<string, string> = {
    new_video: 'выпустил новое видео',
    new_follower: 'подписался на вас',
    comment: 'оставил комментарий',
    comment_reply: 'ответил на ваш комментарий',
    video_queued: 'Видео поставлено в очередь',
    video_ready: 'Видео готово',
    processing_warning: 'Проблема обработки',
    bug_report_created: 'Баг-репорт создан',
    bug_report_updated: 'Баг-репорт обновлён'
  };
  return labels[item.type] || String(item.type || 'Уведомление').replaceAll('_', ' ');
}

function NotificationsPanel({ onRead }: { onRead: () => void }) {
  const [items, setItems] = useState<any[]>([]);
  const load = () => api('/api/me/notifications').then((r: any) => setItems(r.notifications));
  useEffect(() => { void load(); }, []);
  const markRead = async (item: any) => {
    if (item.read_at) return;
    const stamp = new Date().toISOString();
    setItems(current => current.map(row => row.id === item.id ? { ...row, read_at: stamp } : row));
    try { await api('/api/me/notifications/read', { method: 'POST', body: JSON.stringify({ ids: [item.id] }) }); onRead(); }
    catch { await load(); }
  };
  const readAll = async () => { await api('/api/me/notifications/read', { method: 'POST', body: JSON.stringify({}) }); await load(); onRead(); };
  return <><SectionTitle icon={<Bell />} title="Уведомления" sub="Кто, что написал и к какому контенту относится событие" /><div className="panel-heading"><span>{items.filter(x => !x.read_at).length} непрочитанных</span><button className="secondary" onClick={readAll}><CheckCircle2 />Прочитать всё</button></div><div className="notification-list">{items.length ? items.map(item => <NotificationItem key={item.id} item={item} onOpen={row => void markRead(row)} />) : <div className="empty">Уведомлений пока нет.</div>}</div></>;
}

function PlaylistsPanel() {
  const [items, setItems] = useState<any[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'unlisted' | 'private'>('private');
  const [editing, setEditing] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editVisibility, setEditVisibility] = useState<'public' | 'unlisted' | 'private'>('private');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = () => api('/api/me/playlists').then((r: any) => setItems(r.playlists));
  useEffect(() => { void load(); }, []);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    setError(''); setMessage('');
    try {
      const result: any = await api('/api/me/playlists', {
        method: 'POST',
        body: JSON.stringify({ title: title.trim(), description: description.trim(), visibility })
      });
      setTitle(''); setDescription(''); setVisibility('private');
      setMessage(`Плейлист «${result.playlist.title}» создан.`);
      await load();
    } catch (e: any) { setError(e.message); }
  };

  const beginEdit = (playlist: any) => {
    setEditing(playlist.id);
    setEditTitle(playlist.title || '');
    setEditDescription(playlist.description || '');
    setEditVisibility(playlist.visibility || 'private');
    setError(''); setMessage('');
  };

  const saveEdit = async (id: string) => {
    if (!editTitle.trim()) return;
    setError(''); setMessage('');
    try {
      await api(`/api/me/playlists/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: editTitle.trim(), description: editDescription.trim(), visibility: editVisibility })
      });
      setEditing(null);
      setMessage('Плейлист обновлён.');
      await load();
    } catch (e: any) { setError(e.message); }
  };

  const remove = async (playlist: any) => {
    if (!confirm(`Удалить плейлист «${playlist.title}»? Видео останутся на каналах.`)) return;
    setError(''); setMessage('');
    try {
      await api(`/api/me/playlists/${playlist.id}`, { method: 'DELETE' });
      setItems(current => current.filter(item => item.id !== playlist.id));
      setMessage('Плейлист удалён.');
    } catch (e: any) { setError(e.message); }
  };

  return <>
    <SectionTitle icon={<ListVideo />} title="Плейлисты" sub="Публичные подборки, доступ по ссылке или полностью приватные списки" />
    {error && <ErrorBox message={error} />}
    {message && <div className="success-box">{message}</div>}
    <form className="playlist-create playlist-create-rich" onSubmit={create}>
      <div className="playlist-create-copy"><FolderPlus /><div><strong>Новый плейлист</strong><span>Создай подборку здесь или прямо из меню «В плейлист» под видео.</span></div></div>
      <div className="playlist-create-fields">
        <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Название нового плейлиста" maxLength={100} />
        <select value={visibility} onChange={e => setVisibility(e.target.value as typeof visibility)}>
          <option value="private">Приватный</option>
          <option value="unlisted">По ссылке</option>
          <option value="public">Публичный</option>
        </select>
        <textarea value={description} onChange={e => setDescription(e.target.value)} placeholder="Описание — необязательно" maxLength={1000} />
        <button className="primary" type="submit"><FolderPlus />Создать плейлист</button>
      </div>
    </form>
    <div className="playlist-grid playlist-library-grid">{items.map(p => <article className="playlist-card playlist-library-card" key={p.id}>
      <Link className="playlist-cover" to={`/playlist/${p.id}`}><SafeThumb src={p.cover_url} alt={`Обложка плейлиста ${p.title}`} /><span><ListVideo />{p.item_count}</span></Link>
      {editing === p.id ? <div className="playlist-edit-form">
        <input value={editTitle} onChange={e => setEditTitle(e.target.value)} maxLength={100} />
        <select value={editVisibility} onChange={e => setEditVisibility(e.target.value as typeof editVisibility)}>
          <option value="private">Приватный</option><option value="unlisted">По ссылке</option><option value="public">Публичный</option>
        </select>
        <textarea value={editDescription} onChange={e => setEditDescription(e.target.value)} maxLength={1000} placeholder="Описание" />
        <div className="playlist-edit-actions"><button className="primary" onClick={() => void saveEdit(p.id)}><Save />Сохранить</button><button className="secondary" onClick={() => setEditing(null)}>Отмена</button></div>
      </div> : <>
        <Link className="playlist-card-main" to={`/playlist/${p.id}`}><strong>{p.title}</strong><span>{p.item_count} видео</span>{p.description && <p>{p.description}</p>}</Link>
        <div className="playlist-card-footer"><span className={`playlist-visibility ${p.visibility}`}>{playlistVisibilityLabel(p.visibility)}</span><div><button className="secondary" onClick={() => beginEdit(p)}><Edit3 />Изменить</button><button className="danger-ghost" onClick={() => void remove(p)}><Trash2 /></button></div></div>
      </>}
    </article>)}</div>
    {!items.length && <div className="empty">Пока нет плейлистов. Создай первый здесь или прямо из меню под видео.</div>}
  </>;
}

function ProfileLibrary({ kind }: { kind: 'favorites' | 'watch-later' | 'history' }) {
  const [videos, setVideos] = useState<VideoT[]>([]);
  const title = kind === 'favorites' ? 'Избранное' : kind === 'history' ? 'История просмотров' : 'Смотреть позже';
  useEffect(() => { api(`/api/me/${kind}`).then((r: any) => setVideos(r.videos)); }, [kind]);
  return <><SectionTitle title={title} />{videos.length ? <VideoGrid videos={videos} /> : <div className="empty">Пока пусто.</div>}</>;
}
function FollowingPanel() {
  const [creators, setCreators] = useState<any[]>([]);
  useEffect(() => { api('/api/me/following').then((r: any) => setCreators(r.creators)); }, []);
  return <><SectionTitle icon={<Users />} title="Подписки" sub="Авторы, за которыми ты следишь" /><div className="following-grid">{creators.map(c => <Link to={`/creator/${c.username}`} key={c.id}><img src={c.avatar_url || `https://api.dicebear.com/9.x/thumbs/svg?seed=${c.username}`} /><div><strong>{c.display_name}</strong><span>@{c.username} · {fmt(c.followers)} подписчиков</span><p>{c.bio}</p></div></Link>)}</div>{!creators.length && <div className="empty">Ты пока ни на кого не подписан.</div>}</>;
}
function MessagesPlaceholder() {
  return <><SectionTitle icon={<Mail />} title="Сообщения" sub="Архитектура уже заложена, интерфейс включим позже" /><div className="future-feature"><Mail /><h3>Личные сообщения — следующий социальный модуль</h3><p>Таблицы диалогов и сообщений уже существуют. Перед включением добавим блокировки, жалобы, антиспам, лимиты для новых аккаунтов и настройки «кто может писать» — иначе личка за неделю превращается в помойку.</p></div></>;
}
function useProfilePreview(file: File | null, currentUrl: string) {
  const [url, setUrl] = useState(currentUrl);
  useEffect(() => {
    if (!file) { setUrl(currentUrl); return; }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file, currentUrl]);
  return url;
}

async function inspectProfileImage(file: File, kind: 'avatar' | 'banner') {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Поддерживаются JPEG, PNG и WebP.');
  const max = kind === 'avatar' ? 8 * 1024 * 1024 : 12 * 1024 * 1024;
  if (file.size > max) throw new Error(kind === 'avatar' ? 'Аватар должен быть не больше 8 МБ.' : 'Баннер должен быть не больше 12 МБ.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = () => reject(new Error('Браузер не смог прочитать изображение.'));
      node.src = url;
    });
    if (kind === 'avatar' && (img.naturalWidth < 256 || img.naturalHeight < 256)) throw new Error('Для аватара выбери изображение хотя бы 256×256.');
    if (kind === 'banner' && (img.naturalWidth < 800 || img.naturalHeight < 200)) throw new Error('Для баннера выбери изображение хотя бы 800×200.');
    return { width: img.naturalWidth, height: img.naturalHeight };
  } finally { URL.revokeObjectURL(url); }
}

async function cropProfileImage(file: File, kind: 'avatar' | 'banner', positionX: number, positionY: number) {
  const src = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = () => reject(new Error('Не удалось подготовить изображение.'));
      node.src = src;
    });
    const targetWidth = kind === 'avatar' ? 512 : 1600;
    const targetHeight = kind === 'avatar' ? 512 : 400;
    const scale = Math.max(targetWidth / img.naturalWidth, targetHeight / img.naturalHeight);
    const cropWidth = targetWidth / scale;
    const cropHeight = targetHeight / scale;
    const sx = Math.max(0, (img.naturalWidth - cropWidth) * (positionX / 100));
    const sy = Math.max(0, (img.naturalHeight - cropHeight) * (positionY / 100));
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth; canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas недоступен в этом браузере.');
    ctx.drawImage(img, sx, sy, cropWidth, cropHeight, 0, 0, targetWidth, targetHeight);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Не удалось обработать изображение.')), 'image/webp', .9));
    return new File([blob], `${kind}.webp`, { type: 'image/webp' });
  } finally { URL.revokeObjectURL(src); }
}

function ProfileSettings({ user, onSaved }: { user: User; onSaved: () => Promise<void> }) {
  const { logout } = useAuth();
  const nav = useNavigate();
  const [displayName, setDisplayName] = useState(user.display_name);
  const [bio, setBio] = useState(user.bio || '');
  const [commentNameMode, setCommentNameMode] = useState(user.comment_name_mode || 'display_name');
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [avatarX, setAvatarX] = useState(50); const [avatarY, setAvatarY] = useState(50);
  const [bannerX, setBannerX] = useState(50); const [bannerY, setBannerY] = useState(50);
  const [previewMode, setPreviewMode] = useState<'desktop' | 'compact' | 'mobile'>('desktop');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const avatarPreview = useProfilePreview(avatarFile, user.avatar_url || `https://api.dicebear.com/9.x/thumbs/svg?seed=${user.username}`);
  const bannerPreview = useProfilePreview(bannerFile, user.banner_url || '');

  const chooseImage = async (kind: 'avatar' | 'banner', file?: File) => {
    if (!file) return;
    setError(''); setMessage('');
    try {
      await inspectProfileImage(file, kind);
      if (kind === 'avatar') { setAvatarFile(file); setAvatarX(50); setAvatarY(50); }
      else { setBannerFile(file); setBannerX(50); setBannerY(50); }
    } catch (e: any) { setError(e.message); }
  };

  const uploadMedia = async (kind: 'avatar' | 'banner', file: File, x: number, y: number) => {
    const cropped = await cropProfileImage(file, kind, x, y);
    const form = new FormData(); form.set('image', cropped);
    const result: any = await uploadForm(`/api/me/profile-media/${kind}`, form);
    return String(result.url || '');
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setSaving(true); setError(''); setMessage('');
    try {
      let avatarUrl = user.avatar_url || '';
      let bannerUrl = user.banner_url || '';
      if (avatarFile) avatarUrl = await uploadMedia('avatar', avatarFile, avatarX, avatarY);
      if (bannerFile) bannerUrl = await uploadMedia('banner', bannerFile, bannerX, bannerY);
      await api('/api/me/profile', { method: 'PATCH', body: JSON.stringify({ displayName, bio, avatarUrl, bannerUrl, commentNameMode }) });
      setAvatarFile(null); setBannerFile(null); setAvatarX(50); setAvatarY(50); setBannerX(50); setBannerY(50);
      setMessage('Профиль обновлён. Изображения подготовлены под NekoStream.');
      await onSaved();
    } catch (e: any) { setError(e.message); }
    finally { setSaving(false); }
  };

  const signOut = async () => {
    if (!confirm('Выйти из аккаунта на этом устройстве?')) return;
    await logout(); nav('/');
  };

  return <>
    <SectionTitle icon={<Settings />} title="Профиль и настройки" sub="Аватар, баннер и внешний вид профиля без ссылок на сторонние картинки" />
    {error && <ErrorBox message={error} />}{message && <div className="success-box">{message}</div>}
    <div className="profile-preview-toolbar"><strong>Предпросмотр</strong><div className="segmented">{(['desktop','compact','mobile'] as const).map(mode => <button type="button" key={mode} className={previewMode === mode ? 'on' : ''} onClick={() => setPreviewMode(mode)}>{mode === 'desktop' ? 'Компьютер' : mode === 'compact' ? 'Миниатюра' : 'Телефон'}</button>)}</div></div>
    <div className={`profile-live-preview ${previewMode}`}>
      <div className={`profile-live-banner ${bannerPreview ? 'has-image' : ''}`} style={bannerPreview ? { backgroundImage: `url(${bannerPreview})`, backgroundPosition: `${bannerX}% ${bannerY}%` } : undefined} />
      <div className="profile-live-identity"><img src={avatarPreview} style={{ objectPosition: `${avatarX}% ${avatarY}%` }} /><div><strong>{displayName || user.display_name}</strong><span>@{user.username}</span><p>{bio || 'Пара слов о себе появится здесь.'}</p></div></div>
    </div>
    <form className="profile-settings profile-settings-modern panel" onSubmit={save}>
      <div className="profile-media-grid">
        <section className="profile-media-card"><div className="profile-media-heading"><Camera /><div><strong>Аватар</strong><span>JPEG / PNG / WebP · минимум 256×256 · до 8 МБ</span></div></div><label className="profile-file-button"><Camera />{avatarFile ? 'Выбрать другой файл' : 'Выбрать аватар'}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => void chooseImage('avatar', e.target.files?.[0])} /></label><div className="crop-controls"><label>Область по горизонтали<input type="range" min="0" max="100" value={avatarX} disabled={!avatarFile} onChange={e => setAvatarX(Number(e.target.value))} /></label><label>Область по вертикали<input type="range" min="0" max="100" value={avatarY} disabled={!avatarFile} onChange={e => setAvatarY(Number(e.target.value))} /></label></div>{!avatarFile && <small>Чтобы изменить кадрирование аватара, выбери новый файл.</small>}</section>
        <section className="profile-media-card"><div className="profile-media-heading"><ImageIcon /><div><strong>Баннер</strong><span>JPEG / PNG / WebP · минимум 800×200 · до 12 МБ</span></div></div><label className="profile-file-button"><ImageIcon />{bannerFile ? 'Выбрать другой файл' : 'Выбрать баннер'}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => void chooseImage('banner', e.target.files?.[0])} /></label><div className="crop-controls"><label>Область по горизонтали<input type="range" min="0" max="100" value={bannerX} disabled={!bannerFile} onChange={e => setBannerX(Number(e.target.value))} /></label><label>Область по вертикали<input type="range" min="0" max="100" value={bannerY} disabled={!bannerFile} onChange={e => setBannerY(Number(e.target.value))} /></label></div>{!bannerFile && <small>Выбери новый баннер, чтобы настроить видимую область.</small>}</section>
      </div>
      <div className="profile-fields-grid"><label>Отображаемое имя<input value={displayName} onChange={e => setDisplayName(e.target.value)} required maxLength={40} /></label><label>Bio<textarea value={bio} onChange={e => setBio(e.target.value)} rows={4} maxLength={500} /></label><label>Имя в комментариях<select value={commentNameMode} onChange={e => setCommentNameMode(e.target.value as 'display_name' | 'username')}><option value="display_name">Отображаемое имя</option><option value="username">@username</option></select><small>Ты сам выбираешь, что остальные увидят рядом с комментариями.</small></label></div>
      <button className="primary" disabled={saving}><Save />{saving ? 'Сохраняем…' : 'Сохранить профиль'}</button>
    </form>
    <RegionIdentitySettings />
    <section className="account-danger-zone panel"><div><strong>Аккаунт</strong><span>Завершить текущую сессию на этом устройстве.</span></div><button className="danger-ghost account-logout" onClick={() => void signOut()}><LogOut />Выйти из аккаунта</button></section>
  </>;
}

type UploadPhase = 'idle' | 'checking' | 'ready' | 'uploading' | 'queued' | 'success' | 'error';
type VideoMeta = { name: string; size: number; type: string; duration: number | null; width: number | null; height: number | null };
const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
const MAX_THUMB_BYTES = 15 * 1024 * 1024;
const bytes = (n: number) => { if (!Number.isFinite(n) || n <= 0) return '0 Б'; const units = ['Б', 'КБ', 'МБ', 'ГБ']; const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024))); return `${(n / 1024 ** i).toFixed(i > 1 ? 1 : 0)} ${units[i]}`; };
const clock = (seconds: number | null) => { if (seconds == null || !Number.isFinite(seconds)) return '—'; const s = Math.max(0, Math.round(seconds)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`; };

async function inspectVideo(file: File): Promise<VideoMeta> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const allowedExt = new Set(['mp4', 'webm', 'm3u8']);
  const allowedMime = new Set(['video/mp4', 'video/webm', 'application/x-mpegURL', 'application/vnd.apple.mpegurl', 'application/octet-stream', '']);
  if (!allowedExt.has(ext) || !allowedMime.has(file.type)) throw new Error('Поддерживаются MP4, WebM и HLS (.m3u8).');
  if (file.size <= 0) throw new Error('Файл пустой. Такое видео даже кот не посмотрит.');
  if (file.size > MAX_VIDEO_BYTES) throw new Error(`Файл больше ${bytes(MAX_VIDEO_BYTES)} — текущий локальный сервер его не примет.`);
  if (ext === 'm3u8') return { name: file.name, size: file.size, type: file.type || 'HLS manifest', duration: null, width: null, height: null };
  return await new Promise<VideoMeta>((resolve, reject) => {
    const url = URL.createObjectURL(file); const video = document.createElement('video'); let settled = false;
    const done = () => { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); };
    video.preload = 'metadata';
    video.onloadedmetadata = () => { if (settled) return; settled = true; const meta = { name: file.name, size: file.size, type: file.type || ext, duration: Number.isFinite(video.duration) ? video.duration : null, width: video.videoWidth || null, height: video.videoHeight || null }; done(); resolve(meta); };
    video.onerror = () => { if (settled) return; settled = true; done(); reject(new Error('Браузер не смог прочитать метаданные видео. Проверь файл.')); };
    video.src = url;
  });
}

function stageLabel(stage?: string) {
  if (!stage) return '—';
  if (stage === 'queued') return 'В очереди';
  if (stage === 'starting') return 'Запуск worker';
  if (stage === 'probe') return 'Проверка медиа';
  if (stage === 'thumbnails') return 'Кадры обложки';
  if (stage.startsWith('transcode-')) return `Кодирование ${stage.replace('transcode-', '')}`;
  if (stage === 'packaging') return 'Сборка HLS';
  if (stage === 'ready') return 'Готово';
  if (stage === 'source-only') return 'Исходное качество';
  if (stage === 'failed') return 'Ошибка обработки';
  if (stage === 'cancel-requested') return 'Отмена…';
  if (stage === 'cancelled') return 'Отменено';
  return stage;
}

function StudioPage() {
  const [analytics, setAnalytics] = useState<any>(null);
  const [transcoderInfo, setTranscoderInfo] = useState<any>(null);
  const [videos, setVideos] = useState<VideoT[]>([]);
  const [categories, setCategories] = useState<CategoryT[]>([]);
  const [defaultTag, setDefaultTag] = useState('NekoStream');
  const [tags, setTags] = useState('NekoStream');
  const [notice, setNotice] = useState('');
  const [phase, setPhase] = useState<UploadPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [loadedBytes, setLoadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [speed, setSpeed] = useState(0);
  const [eta, setEta] = useState(0);
  const [videoMeta, setVideoMeta] = useState<VideoMeta | null>(null);
  const [thumbnailPreview, setThumbnailPreview] = useState('');
  const [remoteUrl, setRemoteUrl] = useState('');
  const [latestId, setLatestId] = useState('');
  const [editing, setEditing] = useState<VideoT | null>(null);
  const [thumbnailVideo, setThumbnailVideo] = useState<VideoT | null>(null);
  const videoInput = useRef<HTMLInputElement | null>(null);

  const load = () => Promise.all([api('/api/studio/analytics'), api('/api/studio/videos'), api('/api/meta/categories'), api('/api/studio/transcoder')]).then(([a, b, meta, transcoder]: any) => {
    const incomingDefaultTag = meta.defaultTag || 'NekoStream';
    setAnalytics(a.totals);
    setVideos(b.videos);
    setCategories(meta.categories);
    setTranscoderInfo(transcoder);
    setDefaultTag(incomingDefaultTag);
    return incomingDefaultTag;
  });
  useEffect(() => {
    load()
      .then(incomingDefaultTag => setTags(current => current === 'NekoStream' ? incomingDefaultTag : current))
      .catch((e: any) => setNotice(e.message));
  }, []);
  useEffect(() => () => { if (thumbnailPreview) URL.revokeObjectURL(thumbnailPreview); }, [thumbnailPreview]);
  useEffect(() => {
    const active = videos.some(v => v.status === 'processing' || v.job?.status === 'queued' || v.job?.status === 'processing');
    if (!active) return;
    const timer = window.setInterval(() => { load().catch(() => {}); }, 2500);
    return () => window.clearInterval(timer);
  }, [videos.map(v => `${v.id}:${v.status}:${v.processing_progress}`).join('|')]);

  const chooseVideo = async (file?: File) => {
    if (!file) { setVideoMeta(null); setPhase(remoteUrl ? 'ready' : 'idle'); return; }
    setNotice(''); setPhase('checking'); setProgress(0); setLoadedBytes(0); setTotalBytes(file.size);
    try { const meta = await inspectVideo(file); setVideoMeta(meta); setPhase('ready'); }
    catch (error: any) { setVideoMeta(null); setPhase('error'); setNotice(error.message); if (videoInput.current) videoInput.current.value = ''; }
  };
  const dropVideo = async (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault(); const file = event.dataTransfer.files?.[0]; if (!file) return;
    if (videoInput.current) { const transfer = new DataTransfer(); transfer.items.add(file); videoInput.current.files = transfer.files; }
    await chooseVideo(file);
  };
  const chooseThumbnail = (file?: File) => {
    setThumbnailPreview(old => { if (old) URL.revokeObjectURL(old); return ''; });
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { setNotice('Обложка должна быть JPEG, PNG или WebP.'); return; }
    if (file.size > MAX_THUMB_BYTES) { setNotice(`Обложка больше ${bytes(MAX_THUMB_BYTES)}.`); return; }
    setThumbnailPreview(URL.createObjectURL(file));
  };
  const upload = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get('video');
    const thumb = data.get('thumbnail');
    const hasFile = file instanceof File && file.size > 0;
    const url = String(data.get('videoUrl') || '').trim();

    if (!hasFile && !url) { setPhase('error'); setNotice('Выбери видеофайл или укажи прямой URL.'); return; }
    if (hasFile && !videoMeta) { setPhase('error'); setNotice('Сначала дождись проверки выбранного файла.'); return; }
    if (url) {
      try {
        const parsed = new URL(url);
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
      } catch {
        setPhase('error'); setNotice('URL видео выглядит неверно. Нужен http(s)-адрес.'); return;
      }
    }

    setNotice(''); setPhase('uploading'); setProgress(0); setLoadedBytes(0); setSpeed(0); setEta(0);

    try {
      let result: { id: string; status: string };

      if (hasFile && file instanceof File) {
        const metadata = {
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.type || 'application/octet-stream',
          title: String(data.get('title') || ''),
          description: String(data.get('description') || ''),
          category: String(data.get('category') || ''),
          visibility: String(data.get('visibility') || 'public'),
          tags: tags.split(',').map(value => value.trim()).filter(Boolean)
        };

        const resumeKey = `nekostream-upload:${file.name}:${file.size}:${file.lastModified}`;
        let session: ChunkUploadSession | null = null;
        const savedId = window.localStorage.getItem(resumeKey);

        if (savedId) {
          try {
            const saved = await api<ChunkUploadSession>(`/api/studio/upload-sessions/${savedId}`);
            if (saved.fileName === file.name && saved.fileSize === file.size && !['cancelled', 'failed'].includes(saved.status)) {
              session = saved;
              if (saved.status === 'uploading') {
                await api(`/api/studio/upload-sessions/${saved.id}`, { method: 'PATCH', body: JSON.stringify(metadata) });
              }
            } else {
              window.localStorage.removeItem(resumeKey);
            }
          } catch {
            window.localStorage.removeItem(resumeKey);
          }
        }

        if (!session) {
          session = await api<ChunkUploadSession>('/api/studio/upload-sessions', {
            method: 'POST',
            body: JSON.stringify(metadata)
          });
          window.localStorage.setItem(resumeKey, session.id);
        }

        if (session.status === 'completed' && session.videoId) {
          result = { id: session.videoId, status: 'processing' };
        } else {
          if (thumb instanceof File && thumb.size > 0) {
            const thumbData = new FormData();
            thumbData.set('thumbnail', thumb);
            await api(`/api/studio/upload-sessions/${session.id}/thumbnail`, { method: 'POST', body: thumbData });
          }

          const baseLoaded = Number(session.receivedBytes || 0);
          const started = performance.now();
          await uploadVideoChunks(
            session.id,
            file,
            (loaded, total, percent) => {
              const elapsed = Math.max(.2, (performance.now() - started) / 1000);
              const transferred = Math.max(0, loaded - baseLoaded);
              const currentSpeed = transferred / elapsed;
              setLoadedBytes(loaded);
              setTotalBytes(total);
              setProgress(percent);
              setSpeed(currentSpeed);
              setEta(currentSpeed > 0 ? (total - loaded) / currentSpeed : 0);
            },
            (attempt, message) => {
              setNotice(`Связь прервалась: ${message}. Автоповтор ${attempt}/8 — уже переданные части не пропадут.`);
            }
          );

          try {
            result = await api<{ id: string; status: string }>(`/api/studio/upload-sessions/${session.id}/complete`, { method: 'POST' });
          } catch (completeError) {
            const status = await api<ChunkUploadSession>(`/api/studio/upload-sessions/${session.id}`).catch(() => null);
            if (status?.status === 'completed' && status.videoId) {
              result = { id: status.videoId, status: 'processing' };
            } else {
              throw completeError;
            }
          }
        }

        window.localStorage.removeItem(resumeKey);
      } else {
        data.delete('video');
        data.set('tags', tags);
        const started = performance.now();
        result = await uploadForm<{ id: string; status: string }>('/api/studio/videos', data, (loaded, total, percent) => {
          const elapsed = Math.max(.2, (performance.now() - started) / 1000);
          const currentSpeed = loaded / elapsed;
          setLoadedBytes(loaded); setTotalBytes(total); setProgress(percent); setSpeed(currentSpeed); setEta(currentSpeed > 0 ? (total - loaded) / currentSpeed : 0);
        });
      }

      setLatestId(result.id);
      setProgress(100);
      setPhase(result.status === 'processing' ? 'queued' : 'success');
      setNotice(result.status === 'processing'
        ? 'Файл полностью принят частями и поставлен в очередь. При кратком обрыве сети повторная загрузка уже не начинается с нуля.'
        : 'Внешний источник опубликован без локального транскодирования.');
      await load();
      form.reset();
      setVideoMeta(null);
      setRemoteUrl('');
      setTags(defaultTag);
      setThumbnailPreview(old => { if (old) URL.revokeObjectURL(old); return ''; });
    } catch (error: any) {
      setPhase('error');
      setNotice(`${error.message || 'Не удалось загрузить видео.'} Если файл выбран снова без изменений, NekoStream попробует продолжить с уже загруженного места.`);
    }
  };

  const reprocess = async (video: VideoT) => {
    setNotice('');
    try {
      await api(`/api/studio/videos/${video.id}/reprocess`, { method: 'POST' });
      setLatestId(video.id);
      setNotice(`«${video.title}» поставлено в очередь на создание HLS-качеств.`);
      await load();
    } catch (error: any) {
      setNotice(error.message || 'Не удалось поставить видео в очередь.');
    }
  };

  const cancelProcessing = async (video: VideoT) => {
    if (!video.job?.id) return;
    setNotice('');
    try {
      await api(`/api/studio/processing/${video.job.id}/cancel`, { method: 'POST' });
      setNotice(`Для «${video.title}» запрошена отмена обработки. Исходный файл останется доступен.`);
      await load();
    } catch (error: any) {
      setNotice(error.message || 'Не удалось отменить обработку.');
    }
  };

  const isBusy = phase === 'checking' || phase === 'uploading';
  const phaseTitle = { idle: 'Ожидаем файл', checking: 'Проверяем файл', ready: 'Файл готов к загрузке', uploading: 'Передаём частями', queued: 'Принято в очередь', success: 'Видео опубликовано', error: 'Нужна проверка' }[phase];
  const step = (name: string, state: 'done' | 'active' | 'todo') => <div className={`upload-step ${state}`}><span>{state === 'done' ? <CheckCircle2 /> : state === 'active' ? <LoaderCircle /> : <span className="step-dot" />}</span><b>{name}</b></div>;
  const stepState = (n: number): 'done' | 'active' | 'todo' => {
    if (phase === 'queued' || phase === 'success') return 'done';
    if (phase === 'idle' || phase === 'error') return 'todo';
    if (phase === 'checking') return n === 1 ? 'active' : 'todo';
    if (phase === 'ready') return n === 1 ? 'done' : 'todo';
    return n < 2 ? 'done' : n === 2 ? 'active' : 'todo';
  };

  return <div className="page studio-page">
    <SectionTitle icon={<BarChart3 />} title="Creator Studio" sub="Загрузка, очередь, обложки из видео и аппаратное кодирование" />
    {transcoderInfo && <div className="transcoder-runtime"><span className={transcoderInfo.encoderKind === 'gpu' ? 'runtime-chip gpu' : 'runtime-chip cpu'}>{transcoderInfo.encoderKind === 'gpu' ? 'GPU' : 'CPU'}</span><div><strong>{transcoderInfo.ready ? transcoderInfo.encoderLabel : 'Инициализация транскодера…'}</strong><span>{transcoderInfo.workers} worker{transcoderInfo.workers === 1 ? '' : 's'} · VIDEO_ENCODER={transcoderInfo.requestedEncoder}</span></div></div>}
    {analytics && <div className="stat-grid"><Stat n={analytics.views} label="Просмотры" /><Stat n={analytics.followers} label="Подписчики" /><Stat n={analytics.watch_seconds} label="Секунд просмотра" /><Stat n={Math.round(analytics.avg_completion * 100) + '%'} label="Среднее досматривание" /></div>}
    <div className="studio-grid studio-grid-modern">
      <section className="panel upload-panel">
        <div className="panel-heading"><div><h2>Загрузить видео</h2><p>Сначала файл принимается сервером, затем попадает в справедливую очередь FFmpeg. Публикация произойдёт после обработки либо в исходном качестве, если FFmpeg не установлен.</p></div><span className={`upload-state ${phase}`}><span />{phaseTitle}</span></div>
        {notice && <div className={`notice ${phase === 'error' ? 'notice-error' : 'notice-success'}`}>{phase === 'error' ? <AlertTriangle /> : <CheckCircle2 />}<span>{notice}</span></div>}
        <form className="form-grid upload-form" onSubmit={upload}>
          <label className="full field">Название<input name="title" required minLength={3} maxLength={140} disabled={isBusy} placeholder="О чём это видео?" /></label>
          <label className="full video-dropzone" onDragOver={e => e.preventDefault()} onDrop={dropVideo}><input ref={videoInput} className="sr-only" name="video" type="file" accept="video/mp4,video/webm,.m3u8" disabled={isBusy || !!remoteUrl} onChange={e => chooseVideo(e.target.files?.[0])} /><span className="drop-icon"><FileVideo2 /></span><span className="drop-copy"><strong>{videoMeta?.name || 'Перетащи видео сюда'}</strong><span>{videoMeta ? 'Файл прошёл первичную проверку' : 'MP4 / WebM · до 1 ГБ · сервер дополнительно проверит содержимое'}</span></span><span className="file-picker">{videoMeta ? 'Заменить' : 'Выбрать файл'}</span></label>
          {videoMeta && <div className="full file-inspection"><div><FileVideo2 /><span>Файл</span><b>{videoMeta.name}</b></div><div><span>Размер</span><b>{bytes(videoMeta.size)}</b></div><div><Clock3 /><span>Длительность</span><b>{clock(videoMeta.duration)}</b></div><div><Video /><span>Кадр</span><b>{videoMeta.width && videoMeta.height ? `${videoMeta.width}×${videoMeta.height}` : '—'}</b></div></div>}
          <div className="full or-row"><span>или импорт по прямому URL</span></div>
          <label className="full field">URL видео<input name="videoUrl" value={remoteUrl} disabled={isBusy || !!videoMeta} onChange={e => { const value = e.target.value; setRemoteUrl(value); if (!videoMeta) setPhase(value.trim() ? 'ready' : 'idle'); }} placeholder="https://example.com/video.mp4" /></label>
          <label className="field">Категория<select name="category" disabled={isBusy}>{(categories.length ? categories.map(c => c.name) : fallbackCategories).map(c => <option key={c}>{c}</option>)}</select></label>
          <label className="field">Видимость<select name="visibility" disabled={isBusy}><option value="public">Публичное</option><option value="unlisted">По ссылке</option><option value="private">Приватное</option></select></label>
          <label className="full field">Теги <small>до 12, через запятую</small><div className="tag-input-wrap"><Tag /><input value={tags} onChange={e => setTags(e.target.value)} disabled={isBusy} placeholder={`${defaultTag}, gaming, guide`} /></div></label>
          <label className="full field">Описание<textarea name="description" rows={5} maxLength={10000} disabled={isBusy} placeholder="О чём видео, ссылки, таймкоды…" /></label>
          <label className="full thumbnail-picker"><input className="sr-only" name="thumbnail" type="file" accept="image/jpeg,image/png,image/webp" disabled={isBusy} onChange={e => chooseThumbnail(e.target.files?.[0])} />{thumbnailPreview ? <img src={thumbnailPreview} alt="Предпросмотр обложки" /> : <div className="thumb-placeholder"><ImageIcon /><span>Добавить обложку</span><small>JPG / PNG / WebP · до 15 МБ</small></div>}<div><strong>{thumbnailPreview ? 'Обложка выбрана' : 'Обложка'}</strong><span>{thumbnailPreview ? 'Нажми, чтобы заменить' : 'Без неё NekoStream автоматически возьмёт кадр из видео после обработки'}</span></div></label>
          {(phase !== 'idle' || videoMeta || remoteUrl) && <div className="full upload-monitor"><div className="monitor-head"><div><strong>{phaseTitle}</strong><span>{phase === 'uploading' ? `${progress}%` : phase === 'queued' || phase === 'success' ? '100%' : 'Подготовка'}</span></div>{(phase === 'uploading' || phase === 'queued' || phase === 'success') && <div className="progress-track"><span style={{ width: `${phase === 'queued' || phase === 'success' ? 100 : progress}%` }} /></div>}</div>{phase === 'uploading' && <div className="transfer-stats"><span>{bytes(loadedBytes)} / {bytes(totalBytes)}</span><span>{speed > 0 ? `${bytes(speed)}/с` : 'Считаем скорость…'}</span><span>{eta > 0 ? `Осталось ≈ ${clock(eta)}` : 'Оцениваем время…'}</span></div>}<div className="upload-steps">{step('Проверка', stepState(1))}{step('Передача', stepState(2))}{step('Очередь', stepState(3))}{step('Обработка', stepState(4))}</div></div>}
          <button className="primary full publish-button" disabled={isBusy}>{phase === 'checking' ? <><LoaderCircle className="spin" />Проверяем файл</> : phase === 'uploading' ? <><LoaderCircle className="spin" />Загружаем {progress}%</> : <><Upload />Передать видео</>}</button>
        </form>
      </section>
      <section className="panel studio-videos-panel">
        <div className="panel-heading"><div><h2>Мои видео</h2><p>{videos.length ? `${videos.length} видео · очередь, энкодер и история обновляются автоматически` : 'После загрузки видео появится здесь'}</p></div><button className="icon-btn" onClick={() => load()}><RefreshCw /></button></div>
        <div className="studio-list modern-list">{videos.length ? videos.map(v => {
          const activeJob = v.job && ['queued', 'processing'].includes(v.job.status);
          const canRetry = v.original_video_url?.startsWith('/uploads/') && (!v.job || ['failed', 'cancelled'].includes(v.job.status) || v.processing_stage === 'source-only' || v.processing_stage === 'cancelled');
          return <div className={latestId === v.id ? 'studio-video-row just-uploaded' : 'studio-video-row'} key={v.id}>
            <Link to={v.status === 'published' ? `/video/${v.id}` : '#'}><SafeThumb src={v.thumbnail_url} alt={`Обложка: ${v.title}`} /></Link>
            <div className="studio-video-copy">
              <strong>{v.title}</strong>
              <span>{fmt(v.views)} просмотров · {v.category}</span>
              <div className="studio-video-badges">
                <em className={`video-status ${v.status || 'published'}`}>{v.status === 'processing' ? 'Обработка' : v.status === 'blocked' ? 'Заблокировано' : v.status === 'draft' ? 'Черновик' : 'Готово'}</em>
                <em>{stageLabel(v.processing_stage || v.job?.stage)}</em>
                {v.queuePosition && <em>очередь #{v.queuePosition}</em>}
                {v.job?.encoder_name && <em className={v.job.encoder_kind === 'gpu' ? 'encoder-badge gpu' : 'encoder-badge cpu'}>{v.job.encoder_kind === 'gpu' ? 'GPU' : 'CPU'} · {v.job.encoder_name}</em>}
                {v.job?.fallback_used ? <em className="fallback-badge">GPU → CPU fallback</em> : null}
                {latestId === v.id && <em className="new-badge">только что</em>}
              </div>
              {activeJob && <div className="job-progress"><div><span>{v.job?.cancel_requested ? 'Отмена запрошена…' : stageLabel(v.job?.stage || v.processing_stage)}</span><b>{v.job?.progress ?? v.processing_progress ?? 0}%</b></div><div className="progress-track"><span style={{ width: `${v.job?.progress ?? v.processing_progress ?? 0}%` }} /></div></div>}
              {v.processing_error && <small className="processing-warning">{v.processing_error}</small>}
              {v.job && <details className="job-history"><summary>История обработки · попыток {v.job.attempts || 0}</summary><div className="job-history-body">
                {v.job.error && <div className="job-friendly-error"><AlertTriangle /><span>{v.job.error}</span></div>}
                {v.job.technical_error && <details className="job-tech-error"><summary>Техническая ошибка FFmpeg</summary><pre>{v.job.technical_error}</pre></details>}
                {(v.job.history || []).length ? <div className="job-event-list">{v.job.history.map((event: any) => <div key={event.id}><span className={`job-event-dot ${event.event_type}`} /><div><b>{stageLabel(event.stage) || event.event_type}</b><p>{event.message || event.event_type}</p><small>{new Date(event.created_at).toLocaleString('ru')}</small></div><em>{event.progress}%</em></div>)}</div> : <span className="muted">История появится после запуска обработки.</span>}
              </div></details>}
              <div className="studio-row-actions">
                {v.status === 'published' && <Link to={`/video/${v.id}`}>Смотреть</Link>}
                {v.status === 'published' && <Link to={`/studio/videos/${v.id}/analytics`}><BarChart3 />Статистика</Link>}
                {v.original_video_url?.startsWith('/uploads/') && <button disabled={activeJob} title={activeJob ? 'Кадры можно выбирать после завершения обработки' : undefined} onClick={() => setThumbnailVideo(v)}><ImageIcon />{activeJob ? 'Кадры после обработки' : 'Обложка из видео'}</button>}
                {activeJob && <button className="danger-ghost" onClick={() => void cancelProcessing(v)}><X />Отменить обработку</button>}
                {canRetry && <button onClick={() => reprocess(v)}><RefreshCw />Повторить обработку</button>}
                {v.status === 'published' && v.original_video_url?.startsWith('/uploads/') && !activeJob && !canRetry && <button onClick={() => reprocess(v)}><RefreshCw />Пересобрать качества</button>}
                <button onClick={() => setEditing(v)}><Edit3 />Метаданные</button>
              </div>
            </div>
          </div>;
        }) : <div className="studio-empty"><Video /><strong>Пока ни одного видео</strong><span>Выбери файл слева. После передачи увидишь очередь и ход обработки.</span></div>}</div>
      </section>
    </div>
    {editing && <StudioEditModal video={editing} categories={categories} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await load(); }} />}
    {thumbnailVideo && <ThumbnailStudioModal video={thumbnailVideo} onClose={() => setThumbnailVideo(null)} onSaved={async () => { await load(); }} />}
  </div>;
}

function StudioEditModal({ video, categories, onClose, onSaved }: { video: VideoT; categories: CategoryT[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [error, setError] = useState('');
  const [tagText, setTagText] = useState((video.tags || []).map(t => t.name).join(', '));
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    try {
      await api(`/api/studio/videos/${video.id}`, { method: 'PATCH', body: JSON.stringify({ title: form.get('title'), description: form.get('description'), category: form.get('category'), visibility: form.get('visibility'), tags: tagText.split(',').map(x => x.trim()).filter(Boolean) }) });
      await onSaved();
    } catch (e: any) { setError(e.message); }
  };
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div className="modal-card"><div className="panel-heading"><div><h2>Метаданные видео</h2><p>Название, категория, видимость и теги можно менять без повторной загрузки.</p></div><button className="icon-btn" onClick={onClose}><X /></button></div>{error && <ErrorBox message={error} />}<form className="form-grid" onSubmit={save}><label className="full field">Название<input name="title" defaultValue={video.title} required /></label><label className="field">Категория<select name="category" defaultValue={video.category}>{(categories.length ? categories.map(c => c.name) : fallbackCategories).map(c => <option key={c}>{c}</option>)}</select></label><label className="field">Видимость<select name="visibility" defaultValue={video.visibility || 'public'}><option value="public">Публичное</option><option value="unlisted">По ссылке</option><option value="private">Приватное</option></select></label><label className="full field">Теги<input value={tagText} onChange={e => setTagText(e.target.value)} /></label><label className="full field">Описание<textarea name="description" rows={6} defaultValue={video.description} /></label><button className="primary full"><Save />Сохранить изменения</button></form></div></div>;
}


function ThumbnailStudioModal({ video, onClose, onSaved }: { video: VideoT; onClose: () => void; onSaved: () => Promise<void> }) {
  const [data, setData] = useState<any>(null);
  const [selected, setSelected] = useState('');
  const [timestamp, setTimestamp] = useState(Math.max(0, Math.round((video.duration_seconds || 0) * .5)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const loadThumbs = async () => {
    const result = await api(`/api/studio/videos/${video.id}/thumbnails`);
    setData(result);
    const current = result.candidates?.find((candidate: any) => candidate.url === result.video.thumbnail_url);
    if (current) setSelected(current.id);
  };
  useEffect(() => { loadThumbs().catch((e: any) => setError(e.message)); }, [video.id]);
  const choose = async () => {
    if (!selected) return;
    setBusy(true); setError('');
    try {
      await api(`/api/studio/videos/${video.id}/thumbnail`, { method: 'PATCH', body: JSON.stringify({ candidateId: selected }) });
      await loadThumbs(); await onSaved();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const generate = async (selectNow = false) => {
    setBusy(true); setError('');
    try {
      const result: any = await api(`/api/studio/videos/${video.id}/thumbnails/generate`, { method: 'POST', body: JSON.stringify({ timestamp: Number(timestamp) || 0, select: selectNow }) });
      await loadThumbs();
      if (result.candidate?.id) setSelected(result.candidate.id);
      if (selectNow) await onSaved();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><section className="modal-card thumbnail-studio-modal">
    <div className="panel-heading"><div><h2>Обложка из видео</h2><p>Выбери один из кадров NekoStream или создай кадр с точного момента.</p></div><button className="icon-btn" onClick={onClose}><X /></button></div>
    {error && <ErrorBox message={error} />}
    <div className="thumbnail-current"><SafeThumb src={data?.video?.thumbnail_url || video.thumbnail_url} alt="Текущая обложка" /><div><span>Текущая обложка</span><strong>{data?.video?.thumbnail_source === 'upload' ? 'Загружена вручную' : data?.video?.thumbnail_source === 'video' ? `Кадр ${clock(data?.video?.thumbnail_time_seconds || 0)}` : 'Автоматический кадр'}</strong></div></div>
    <div className="thumbnail-candidate-grid">{data?.candidates?.length ? data.candidates.map((candidate: any) => <button type="button" className={selected === candidate.id ? 'thumbnail-candidate selected' : 'thumbnail-candidate'} key={candidate.id} onClick={() => setSelected(candidate.id)}><SafeThumb src={candidate.url} alt={`Кадр ${clock(candidate.time_seconds)}`} /><span>{candidate.kind === 'manual' ? 'Ручной' : 'Авто'} · {clock(candidate.time_seconds)}</span>{selected === candidate.id && <CheckCircle2 />}</button>) : <div className="empty">Кадры появятся после стадии «Кадры обложки». Можно создать свой кадр прямо сейчас.</div>}</div>
    <div className="thumbnail-timestamp"><label>Момент видео, секунд<input type="number" min={0} max={Math.max(0, (video.duration_seconds || 0) - .1)} step="0.1" value={timestamp} onChange={e => setTimestamp(Number(e.target.value))} /></label><span>{clock(timestamp)}</span><button disabled={busy} onClick={() => void generate(false)}><Camera />Создать кадр</button><button className="primary" disabled={busy} onClick={() => void generate(true)}><ImageIcon />Создать и установить</button></div>
    <div className="modal-actions"><button onClick={onClose}>Закрыть</button><button className="primary" disabled={!selected || busy} onClick={() => void choose()}>{busy ? <LoaderCircle className="spin" /> : <Save />}Использовать выбранный кадр</button></div>
  </section></div>;
}


function VideoAnalyticsPage() {
  const { id } = useParams();
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api(`/api/studio/videos/${id}/analytics`)
      .then(setData)
      .catch((e: any) => setError(e.message));
  }, [id]);

  if (error) return <div className="page"><ErrorBox message={error} /></div>;
  if (!data) return <PageLoader />;

  const s = data.summary;
  const rule = data.viewRule;
  const engagement = Number(s.likes || 0) + Number(s.comments || 0) + Number(s.favorites || 0);

  return <div className="page video-analytics-page">
    <div className="video-analytics-head">
      <div>
        <Link to="/studio" className="back-link">← Creator Studio</Link>
        <h1><BarChart3 />Статистика видео</h1>
        <p>{data.video.title}</p>
      </div>
      <Link className="secondary" to={`/video/${data.video.id}`}><Play />Открыть видео</Link>
    </div>

    <div className="stat-grid analytics-stats">
      <Stat n={s.public_views} label="Засчитанные просмотры" />
      <Stat n={s.credited_viewers} label="Уникальные зрители" />
      <Stat n={clock(s.watch_seconds)} label="Общее время просмотра" />
      <Stat n={clock(s.avg_watch_seconds)} label="Средний просмотр" />
      <Stat n={`${Math.round(Number(s.avg_completion || 0) * 100)}%`} label="Среднее досматривание" />
    </div>

    <div className="analytics-grid">
      <section className="panel">
        <h2>Как считается просмотр</h2>
        <div className="view-rule-card">
          <Eye />
          <div>
            <strong>{rule.countAfterSeconds} сек. активного просмотра</strong>
            <p>
              Перемотка вперёд сама по себе не считается просмотренным временем.
              Повторные открытия от того же зрителя не увеличивают публичный счётчик чаще одного раза за {rule.dedupeMinutes} мин.
            </p>
            <small>{rule.shortVideoRule}</small>
          </div>
        </div>
      </section>

      <section className="panel">
        <h2>Вовлечённость</h2>
        <div className="analytics-mini-grid">
          <div><ThumbsUp /><strong>{fmt(s.likes)}</strong><span>Лайки</span></div>
          <div><MessageCircle /><strong>{fmt(s.comments)}</strong><span>Комментарии</span></div>
          <div><Heart /><strong>{fmt(s.favorites)}</strong><span>В избранном</span></div>
          <div><Sparkles /><strong>{fmt(engagement)}</strong><span>Действия</span></div>
        </div>
      </section>
    </div>

    <section className="panel">
      <div className="panel-heading">
        <div>
          <h2>Последние 7 дней</h2>
          <p>Публичные просмотры и накопленное время просмотра по дням.</p>
        </div>
      </div>
      {data.daily.length ? <div className="table-wrap"><table>
        <thead><tr><th>День</th><th>Просмотры</th><th>Зрители</th><th>Время просмотра</th></tr></thead>
        <tbody>{data.daily.map((row: any) => <tr key={row.day}><td>{row.day}</td><td>{fmt(row.views)}</td><td>{fmt(row.viewers)}</td><td>{clock(Number(row.watch_seconds || 0))}</td></tr>)}</tbody>
      </table></div> : <div className="empty">Пока недостаточно данных. Посмотри ролик с другого аккаунта хотя бы {rule.countAfterSeconds} секунд.</div>}
    </section>
  </div>;
}

function Stat({ n, label }: { n: any; label: string }) { return <div className="stat"><strong>{typeof n === 'number' ? fmt(n) : n}</strong><span>{label}</span></div>; }

function ModerationPage() {
  const [reports, setReports] = useState<any[]>([]);
  const [videos, setVideos] = useState<VideoT[]>([]);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');

  const load = async (q = query) => {
    try {
      const [reportResult, videoResult]: any = await Promise.all([
        api('/api/mod/reports'),
        api(`/api/mod/videos?q=${encodeURIComponent(q.trim())}`)
      ]);
      setReports(reportResult.reports || []);
      setVideos(videoResult.videos || []);
      setError('');
    } catch (e: any) { setError(e.message); }
  };
  useEffect(() => { void load(''); }, []);

  const act = async (id: string, status: 'resolved' | 'dismissed', hideTarget = false) => {
    const notes = prompt('Заметка модератора:') || '';
    await api(`/api/mod/reports/${id}`, { method: 'PATCH', body: JSON.stringify({ status, notes, hideTarget }) });
    await load();
  };

  const moderate = async (video: VideoT, action: 'restrict' | 'remove' | 'restore', reasonOverride?: string) => {
    if (action === 'remove' && !confirm(`Удалить «${video.title}» с платформы? Действие обратимо для staff.`)) return;
    const reason = action === 'restore' ? '' : (reasonOverride || prompt(action === 'restrict' ? 'Причина ограничения:' : 'Причина удаления:') || '').trim();
    if (action !== 'restore' && !reason) return;
    try {
      await api(`/api/mod/videos/${video.id}`, { method: 'PATCH', body: JSON.stringify({ action, reason }) });
      await load();
    } catch (e: any) { setError(e.message); }
  };

  const removeReportedVideo = async (report: any) => {
    if (!confirm('Удалить видео по этой жалобе и закрыть жалобу?')) return;
    try {
      await api(`/api/mod/videos/${report.target_id}`, { method: 'PATCH', body: JSON.stringify({ action: 'remove', reason: `По жалобе: ${report.reason}` }) });
      await api(`/api/mod/reports/${report.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'resolved', notes: 'Видео удалено с платформы модерацией.', hideTarget: false }) });
      await load();
    } catch (e: any) { setError(e.message); }
  };

  return <div className="page">
    <SectionTitle icon={<Shield />} title="Панель модератора" sub="Жалобы и управление контентом. Admin наследует эти возможности; роли и глобальные настройки остаются только у администратора." />
    {error && <ErrorBox message={error} />}

    <section className="panel moderation-panel">
      <div className="panel-heading"><div><h2>Жалобы</h2><p>Разбирай жалобы, ограничивай или удаляй проблемный контент.</p></div></div>
      <div className="table-wrap"><table><thead><tr><th>Статус</th><th>Тип</th><th>Причина</th><th>Отправитель</th><th>Дата</th><th>Действия</th></tr></thead><tbody>{reports.map(r => <tr key={r.id}><td><span className={`status ${r.status}`}>{r.status}</span></td><td>{r.target_type}</td><td>{r.reason}</td><td>{r.reporter_name}</td><td>{date(r.created_at)}</td><td className="actions"><button onClick={() => void act(r.id, 'resolved', true)}>Скрыть + закрыть</button>{r.target_type === 'video' && <button className="danger-action" onClick={() => void removeReportedVideo(r)}><Trash2 />Удалить видео + закрыть</button>}<button onClick={() => void act(r.id, 'dismissed')}>Отклонить</button></td></tr>)}</tbody></table></div>
      {!reports.length && <div className="empty compact">Открытых и обработанных жалоб пока нет.</div>}
    </section>

    <section className="panel moderation-panel">
      <div className="panel-heading"><div><h2>Контент</h2><p>Быстрый контроль видео независимо от наличия жалобы.</p></div></div>
      <form className="moderation-search" onSubmit={e => { e.preventDefault(); void load(query); }}><Search /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Название видео, автор или @username" /><button className="secondary">Найти</button></form>
      <div className="moderation-video-list">{videos.map(video => <article key={video.id} className="moderation-video-row">
        <SafeThumb src={video.thumbnail_url} alt={`Обложка: ${video.title}`} />
        <div className="moderation-video-info"><Link to={`/video/${video.id}`}><strong>{video.title}</strong></Link><span>{video.creator_name} · @{video.username}</span><small>{video.visibility} · {video.status} · {fmt(video.views)} просмотров</small>{video.moderation_reason && <small className="danger">Причина: {video.moderation_reason}</small>}</div>
        <span className={`moderation-chip ${video.moderation_state || 'active'}`}>{video.moderation_state === 'removed' ? 'Удалено' : video.moderation_state === 'restricted' ? 'Ограничено' : 'Активно'}</span>
        <div className="moderation-video-actions">
          {(video.moderation_state || 'active') === 'active' && <button onClick={() => void moderate(video, 'restrict')}><EyeOff />Ограничить</button>}
          {video.moderation_state === 'restricted' && <button onClick={() => void moderate(video, 'restore')}><RotateCcw />Снять ограничение</button>}
          {video.moderation_state !== 'removed' && <button className="danger-action" onClick={() => void moderate(video, 'remove')}><Trash2 />Удалить</button>}
          {video.moderation_state === 'removed' && <button onClick={() => void moderate(video, 'restore')}><RotateCcw />Восстановить</button>}
        </div>
      </article>)}</div>
      {!videos.length && <div className="empty compact">Видео не найдены.</div>}
    </section>
  </div>;
}

function detectClientBrowser(userAgent: string) {
  const match = (pattern: RegExp, label: string) => {
    const result = userAgent.match(pattern);
    return result ? `${label} ${result[1] || ''}`.trim() : '';
  };
  return match(/Edg\/([\d.]+)/, 'Edge')
    || match(/OPR\/([\d.]+)/, 'Opera')
    || match(/Firefox\/([\d.]+)/, 'Firefox')
    || match(/Chrome\/([\d.]+)/, 'Chrome')
    || match(/Version\/([\d.]+).*Safari/, 'Safari')
    || 'Unknown browser';
}

function detectClientOs(userAgent: string) {
  if (/Windows NT 10\.0/.test(userAgent)) return 'Windows 10/11';
  if (/Windows/.test(userAgent)) return 'Windows';
  if (/Android ([\d.]+)/.test(userAgent)) return `Android ${RegExp.$1}`;
  if (/iPhone OS ([\d_]+)/.test(userAgent)) return `iOS ${RegExp.$1.replaceAll('_', '.')}`;
  if (/iPad; CPU OS ([\d_]+)/.test(userAgent)) return `iPadOS ${RegExp.$1.replaceAll('_', '.')}`;
  if (/Mac OS X ([\d_]+)/.test(userAgent)) return `macOS ${RegExp.$1.replaceAll('_', '.')}`;
  if (/Linux/.test(userAgent)) return 'Linux';
  return 'Unknown OS';
}

function collectBugClientContext() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { deviceType: 'unknown', os: 'unknown', browser: 'unknown', platform: '', screen: '', viewport: '', language: '', timezone: '', userAgent: '' };
  }

  const userAgent = navigator.userAgent || '';
  const uaData = (navigator as any).userAgentData;
  const isTablet = /iPad|Tablet|PlayBook|Silk/i.test(userAgent) || (/Android/i.test(userAgent) && !/Mobile/i.test(userAgent));
  const isMobile = !isTablet && (/Mobi|Android|iPhone|iPod/i.test(userAgent) || uaData?.mobile === true);
  const deviceType = isTablet ? 'tablet' : isMobile ? 'mobile' : 'desktop';

  return {
    deviceType,
    os: detectClientOs(userAgent),
    browser: detectClientBrowser(userAgent),
    platform: String(uaData?.platform || navigator.platform || ''),
    screen: `${window.screen.width}×${window.screen.height} @${window.devicePixelRatio || 1}x`,
    viewport: `${window.innerWidth}×${window.innerHeight}`,
    language: navigator.language || '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    userAgent
  };
}

function bugDeviceSummary(context: any) {
  if (!context) return 'Устройство не определено';
  const labels: Record<string, string> = { desktop: 'ПК', mobile: 'Телефон', tablet: 'Планшет', unknown: 'Устройство' };
  return [labels[context.deviceType] || context.deviceType, context.os, context.browser]
    .filter(value => value && !String(value).toLowerCase().startsWith('unknown'))
    .join(' · ') || 'Устройство не определено';
}

function BugReportPage() {
  const [params] = useSearchParams();
  const [reports, setReports] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [sending, setSending] = useState(false);
  const [screenshotPreview, setScreenshotPreview] = useState('');
  const clientContext = useMemo(() => collectBugClientContext(), []);
  const from = params.get('from') || '/';
  const affectedPage = typeof window !== 'undefined' ? `${window.location.origin}${from.startsWith('/') ? from : '/'}` : from;
  const load = () => api('/api/me/bug-reports').then((r: any) => setReports(r.bugs)).catch(() => {});
  useEffect(() => { void load(); }, []);
  useEffect(() => () => { if (screenshotPreview) URL.revokeObjectURL(screenshotPreview); }, [screenshotPreview]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setError(''); setSuccess(''); setSending(true);
    try {
      data.set('pageUrl', String(data.get('pageUrl') || affectedPage));
      data.set('userAgent', navigator.userAgent);
      data.set('clientContext', JSON.stringify(clientContext));
      const result = await api<{ id: string }>('/api/bug-reports', { method: 'POST', body: data });
      form.reset();
      setScreenshotPreview(old => { if (old) URL.revokeObjectURL(old); return ''; });
      setSuccess(`Баг-репорт принят. ID: ${result.id.slice(0, 8)}. Его статус появится справа.`);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSending(false);
    }
  };

  return <div className="page bug-page">
    <SectionTitle icon={<Bug />} title="Сообщить об ошибке" sub="Опиши проблему так, чтобы её можно было повторить. Чем точнее шаги — тем быстрее починка." />
    <div className="bug-layout">
      <section className="panel bug-form-panel">
        <div className="bug-help"><AlertTriangle /><div><strong>Не вставляй пароли, токены и приватные ключи.</strong><span>К отчёту автоматически прикладываются страница, тип устройства, ОС, браузер, размер экрана и User-Agent. Cookies, JWT и содержимое localStorage не собираются.</span></div></div>
        <div className="bug-device-preview"><strong>Будет приложено:</strong><span>{bugDeviceSummary(clientContext)}</span><small>{clientContext.screen} · viewport {clientContext.viewport} · {clientContext.timezone || 'timezone ?'}</small></div>
        {error && <ErrorBox message={error} />}
        {success && <div className="notice notice-success"><CheckCircle2 />{success}</div>}
        <form className="form-grid" onSubmit={submit}>
          <label className="full field">Короткое название<input name="title" minLength={4} maxLength={120} required placeholder="Например: обработка видео падает на 360p" /></label>
          <label className="field">Важность<select name="severity" defaultValue="normal"><option value="low">Низкая — косметика</option><option value="normal">Обычная — мешает работе</option><option value="high">Высокая — функция сломана</option><option value="critical">Критическая — падение/потеря данных</option></select></label>
          <label className="field">Страница<input name="pageUrl" defaultValue={affectedPage} maxLength={500} /></label>
          <label className="full field">Что произошло<textarea name="description" rows={5} minLength={10} maxLength={6000} required placeholder="Опиши ошибку и, если есть, вставь безопасный фрагмент сообщения из консоли." /></label>
          <label className="full field">Как повторить<textarea name="steps" rows={5} maxLength={6000} placeholder={'1. Открыть Studio\n2. Выбрать MP4\n3. Нажать «Опубликовать»\n4. Дождаться стадии 360p'} /></label>
          <label className="field">Ожидалось<textarea name="expected" rows={4} maxLength={3000} placeholder="Что должно было произойти" /></label>
          <label className="field">Получилось<textarea name="actual" rows={4} maxLength={3000} placeholder="Что произошло на самом деле" /></label>
          <label className="full field">Безопасный фрагмент консоли<textarea name="consoleLog" rows={4} maxLength={8000} placeholder="Только сообщение об ошибке. Не вставляй cookie, JWT, ключи или пароли." /></label>
          <label className="full bug-screenshot-picker"><input className="sr-only" name="screenshot" type="file" accept="image/jpeg,image/png,image/webp" onChange={e => { const file = e.target.files?.[0]; setScreenshotPreview(old => { if (old) URL.revokeObjectURL(old); return file ? URL.createObjectURL(file) : ''; }); }} />{screenshotPreview ? <img src={screenshotPreview} alt="Скриншот бага" /> : <span className="bug-screenshot-icon"><Camera /></span>}<span><strong>{screenshotPreview ? 'Скриншот выбран' : 'Приложить скриншот'}</strong><small>JPEG / PNG / WebP · до 6 МБ</small></span><Paperclip /></label>
          <button className="primary full" disabled={sending}>{sending ? <><LoaderCircle className="spin" />Отправляем…</> : <><Bug />Отправить баг-репорт</>}</button>
        </form>
      </section>
      <aside className="panel bug-history">
        <div className="panel-heading"><div><h2>Мои отчёты</h2><p>Последние обращения, детали и ответ администрации.</p></div><button className="icon-btn" onClick={() => void load()}><RefreshCw /></button></div>
        {reports.length ? reports.map(report => <article key={report.id} className="bug-ticket">
          <div className="bug-ticket-head"><strong>{report.title}</strong><span className={`severity ${report.severity}`}>{report.severity}</span></div>
          <div className="bug-ticket-meta"><span className={`bug-status ${report.status}`}>{report.status.replace('_', ' ')}</span><small>{date(report.created_at)}</small></div>
          <div className="bug-ticket-device">{bugDeviceSummary(report.client_context)}</div>
          {report.admin_notes && <p><b>Ответ администрации:</b> {report.admin_notes}</p>}{report.fixed_in_version && <p><b>Исправлено в:</b> {report.fixed_in_version}{report.linked_commit ? ` · ${report.linked_commit}` : ''}</p>}
          <details className="bug-ticket-details">
            <summary>Подробнее</summary>
            <div><b>Описание</b><p>{report.description || '—'}</p></div>
            {report.steps && <div><b>Шаги</b><pre>{report.steps}</pre></div>}
            <div className="bug-ticket-columns"><div><b>Ожидалось</b><p>{report.expected || '—'}</p></div><div><b>Получилось</b><p>{report.actual || '—'}</p></div></div>
            {report.page_url && <div><b>Страница</b><code>{report.page_url}</code></div>}
            {report.screenshot_url && <div><b>Скриншот</b><a className="bug-screenshot-link" href={report.screenshot_url} target="_blank" rel="noreferrer"><SafeThumb src={report.screenshot_url} alt="Скриншот бага" /></a></div>}
            {report.app_version && <div><b>Версия NekoStream</b><small>{report.app_version}</small></div>}
            {report.console_log && <div><b>Консоль</b><pre>{report.console_log}</pre></div>}
            <div><b>Окружение</b><small>{report.client_context?.screen || '—'} · viewport {report.client_context?.viewport || '—'} · {report.client_context?.language || '—'} · {report.client_context?.timezone || '—'}</small></div>
            {report.events?.length > 0 && <div><b>История</b><div className="bug-user-events">{report.events.map((event: any) => <div key={event.id}><strong>{event.actor_name || 'Система'}</strong><span>{event.message || `${event.from_status || '—'} → ${event.to_status || '—'}`}</span><small>{new Date(event.created_at).toLocaleString('ru')}</small></div>)}</div></div>}
          </details>
          <code>#{String(report.id).slice(0, 8)}</code>
        </article>) : <div className="empty">Ты ещё не отправлял баг-репорты.</div>}
      </aside>
    </div>
  </div>;
}

function AdminPage() {
  const [params, setParams] = useSearchParams();
  const regions = params.get('tab') === 'regions';
  return <div className="page">
    <SectionTitle icon={<Crown />} title="Администрация" sub="Управление платформой и региональными настройками." />
    <nav className="segmented" aria-label="Разделы администрации">
      <button type="button" className={!regions ? 'on' : ''} aria-pressed={!regions} onClick={() => setParams({tab:'overview'})}>Общее управление</button>
      <button type="button" className={regions ? 'on' : ''} aria-pressed={regions} onClick={() => setParams({tab:'regions'})}>Регионы</button>
    </nav>
    {regions ? <RegionalAdministration /> : <AdminOverview />}
  </div>;
}

function AdminOverview() {
  const [stats, setStats] = useState<any>(null); const [users, setUsers] = useState<any[]>([]); const [logs, setLogs] = useState<any[]>([]); const [jobs, setJobs] = useState<any[]>([]); const [categories, setCategories] = useState<any[]>([]); const [bugs, setBugs] = useState<any[]>([]); const [newCategory, setNewCategory] = useState('');
  const [selectedBug, setSelectedBug] = useState<any>(null); const [bugEvents, setBugEvents] = useState<any[]>([]); const [bugStatus, setBugStatus] = useState('open'); const [bugNotes, setBugNotes] = useState(''); const [bugFixedVersion, setBugFixedVersion] = useState(''); const [bugCommit, setBugCommit] = useState(''); const [bugSaving, setBugSaving] = useState(false);
  const load = () => Promise.all([api('/api/admin/dashboard'), api('/api/admin/users'), api('/api/admin/audit'), api('/api/admin/processing'), api('/api/admin/categories'), api('/api/admin/bugs')]).then(([a, b, c, d, e, f]: any) => { setStats(a); setUsers(b.users); setLogs(c.logs); setJobs(d.jobs); setCategories(e.categories); setBugs(f.bugs); });
  useEffect(() => { void load(); }, []);
  useEffect(() => {
    if (!selectedBug) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelectedBug(null); };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [selectedBug]);
  const role = async (id: string, value: string) => { await api(`/api/admin/users/${id}/role`, { method: 'PATCH', body: JSON.stringify({ role: value }) }); await load(); };
  const ban = async (id: string) => { await api(`/api/admin/users/${id}/ban`, { method: 'PATCH' }); await load(); };
  const retry = async (id: string) => { await api(`/api/admin/processing/${id}/retry`, { method: 'POST' }); await load(); };
  const cancelAdminJob = async (id: string) => { await api(`/api/admin/processing/${id}/cancel`, { method: 'POST' }); await load(); };
  const createCategory = async (event: FormEvent) => { event.preventDefault(); if (!newCategory.trim()) return; await api('/api/admin/categories', { method: 'POST', body: JSON.stringify({ name: newCategory, description: '' }) }); setNewCategory(''); await load(); };
  const toggleCategory = async (category: any) => { await api(`/api/admin/categories/${category.id}`, { method: 'PATCH', body: JSON.stringify({ name: category.name, description: category.description || '', active: !category.active }) }); await load(); };
  const openBug = async (id: string) => {
    const result = await api<any>(`/api/admin/bugs/${id}`);
    setSelectedBug(result.bug); setBugEvents(result.events || []); setBugStatus(result.bug.status); setBugNotes(result.bug.admin_notes || ''); setBugFixedVersion(result.bug.fixed_in_version || ''); setBugCommit(result.bug.linked_commit || '');
  };
  const saveBug = async () => {
    if (!selectedBug) return;
    setBugSaving(true);
    try {
      await api(`/api/admin/bugs/${selectedBug.id}`, { method: 'PATCH', body: JSON.stringify({ status: bugStatus, notes: bugNotes, fixedInVersion: bugFixedVersion, linkedCommit: bugCommit }) });
      await load();
      const refreshed = await api<any>(`/api/admin/bugs/${selectedBug.id}`);
      setSelectedBug(refreshed.bug); setBugEvents(refreshed.events || []); setBugStatus(refreshed.bug.status); setBugNotes(refreshed.bug.admin_notes || ''); setBugFixedVersion(refreshed.bug.fixed_in_version || ''); setBugCommit(refreshed.bug.linked_commit || '');
    } finally { setBugSaving(false); }
  };
  return <>{stats && <div className="stat-grid"><Stat n={stats.users} label="Пользователи" /><Stat n={stats.videos} label="Видео" /><Stat n={stats.views} label="Просмотры" /><Stat n={stats.reports} label="Жалобы" /><Stat n={stats.bugs} label="Баги" /><Stat n={stats.queued} label="В очереди" /><Stat n={stats.processing} label="Кодируется" /></div>}
    <section className="panel"><div className="panel-heading"><div><h2>Баг-репорты</h2><p>Нажми «Подробнее», чтобы увидеть шаги, окружение, устройство и ответить пользователю.</p></div></div><div className="table-wrap"><table><thead><tr><th>Важность</th><th>Проблема</th><th>Автор</th><th>Устройство</th><th>Статус</th><th>Дата</th><th></th></tr></thead><tbody>{bugs.map(bug => <tr key={bug.id}><td><span className={`severity ${bug.severity}`}>{bug.severity}</span></td><td><b>{bug.title}</b><small>{bug.description}</small></td><td>{bug.reporter_name}<small>@{bug.reporter_username}</small></td><td><span className="device-summary">{bugDeviceSummary(bug.client_context)}</span></td><td><span className={`bug-status ${bug.status}`}>{bug.status}</span></td><td>{date(bug.created_at)}</td><td><button onClick={() => void openBug(bug.id)}>Подробнее</button></td></tr>)}</tbody></table></div>{!bugs.length && <div className="empty">Баг-репортов пока нет. Подозрительно спокойно.</div>}</section>
    <section className="panel"><h2>Очередь обработки</h2><div className="table-wrap"><table><thead><tr><th>Видео</th><th>Автор</th><th>Статус</th><th>Стадия</th><th>Энкодер</th><th>Прогресс</th><th></th></tr></thead><tbody>{jobs.map(job => <tr key={job.id}><td>{job.title}</td><td>{job.creator_name}</td><td>{job.status}</td><td>{stageLabel(job.stage)}</td><td>{job.encoder_name ? `${job.encoder_kind === 'gpu' ? 'GPU' : 'CPU'} · ${job.encoder_name}${job.fallback_used ? ' (fallback)' : ''}` : '—'}</td><td>{job.progress}%</td><td><div className="table-actions">{['queued','processing'].includes(job.status) && <button onClick={() => cancelAdminJob(job.id)}>Отменить</button>}{['failed','cancelled'].includes(job.status) && <button onClick={() => retry(job.id)}>Повторить</button>}</div></td></tr>)}</tbody></table></div></section>
    <section className="panel"><h2>Категории</h2><form className="inline-create" onSubmit={createCategory}><input value={newCategory} onChange={e => setNewCategory(e.target.value)} placeholder="Новая категория" /><button className="primary">Добавить</button></form><div className="category-admin-list">{categories.map(category => <div key={category.id}><div><strong>{category.name}</strong><span>{category.description}</span></div><button className={category.active ? 'secondary' : 'primary'} onClick={() => toggleCategory(category)}>{category.active ? 'Отключить' : 'Включить'}</button></div>)}</div></section>
    <section className="panel"><h2>Пользователи и роли</h2><div className="table-wrap"><table><thead><tr><th>Пользователь</th><th>Email</th><th>Роль</th><th>Состояние</th><th>Действия</th></tr></thead><tbody>{users.map(u => <tr key={u.id}><td><b>{u.display_name}</b><small>@{u.username}</small></td><td>{u.email}</td><td><select value={u.role} onChange={e => role(u.id, e.target.value)}><option value="user">user</option><option value="moderator">moderator</option><option value="admin">admin</option></select></td><td>{u.banned_at ? <span className="danger">BAN</span> : 'active'}</td><td><button onClick={() => ban(u.id)}>{u.banned_at ? 'Разбанить' : 'Забанить'}</button></td></tr>)}</tbody></table></div></section>
    <section className="panel"><h2>Audit log</h2><div className="audit-list">{logs.map(log => <div key={log.id}><b>{log.actor_name}</b><code>{log.action}</code><span>{log.target_type}:{log.target_id.slice(0, 8)}</span><small>{date(log.created_at)}</small></div>)}</div></section>

    {selectedBug && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setSelectedBug(null); }}>
      <section className="modal-card bug-detail-modal">
        <div className="bug-detail-header"><div><div className="bug-detail-kicker"><span className={`severity ${selectedBug.severity}`}>{selectedBug.severity}</span><code>#{String(selectedBug.id).slice(0, 8)}</code></div><h2>{selectedBug.title}</h2><p>{selectedBug.reporter_name} <span>@{selectedBug.reporter_username}</span> · {selectedBug.reporter_email}</p></div><button className="icon-btn" onClick={() => setSelectedBug(null)}><X /></button></div>
        <div className="bug-detail-meta-grid">
          <div><span>Устройство</span><strong>{bugDeviceSummary(selectedBug.client_context)}</strong></div>
          <div><span>Экран / viewport</span><strong>{selectedBug.client_context?.screen || '—'} / {selectedBug.client_context?.viewport || '—'}</strong></div>
          <div><span>Platform / язык</span><strong>{selectedBug.client_context?.platform || '—'} / {selectedBug.client_context?.language || '—'}</strong></div>
          <div><span>Часовой пояс</span><strong>{selectedBug.client_context?.timezone || '—'}</strong></div>
          <div><span>Создан</span><strong>{date(selectedBug.created_at)}</strong></div>
          <div><span>Обновлён</span><strong>{date(selectedBug.updated_at)}</strong></div><div><span>Версия</span><strong>{selectedBug.app_version || '—'}</strong></div>
        </div>
        <div className="bug-detail-block"><h3>Что произошло</h3><p>{selectedBug.description || '—'}</p></div>
        <div className="bug-detail-block"><h3>Как повторить</h3><pre>{selectedBug.steps || 'Шаги не указаны'}</pre></div>
        <div className="bug-detail-columns"><div className="bug-detail-block"><h3>Ожидалось</h3><p>{selectedBug.expected || '—'}</p></div><div className="bug-detail-block"><h3>Получилось</h3><p>{selectedBug.actual || '—'}</p></div></div>
        <div className="bug-detail-block"><h3>Страница</h3><code className="bug-long-code">{selectedBug.page_url || '—'}</code></div>
        {selectedBug.screenshot_url && <div className="bug-detail-block"><h3>Скриншот</h3><a className="bug-admin-screenshot" href={selectedBug.screenshot_url} target="_blank" rel="noreferrer"><SafeThumb src={selectedBug.screenshot_url} alt="Скриншот бага" /></a></div>}
        {selectedBug.console_log && <div className="bug-detail-block"><h3>Консоль</h3><pre className="bug-console-log">{selectedBug.console_log}</pre></div>}
        {bugEvents.length > 0 && <div className="bug-detail-block"><h3>История</h3><div className="bug-event-list">{bugEvents.map(event => <div key={event.id}><span /> <div><strong>{event.actor_name || 'Система'}{event.actor_username ? ` (@${event.actor_username})` : ''}</strong><p>{event.message || `${event.from_status || '—'} → ${event.to_status || '—'}`}</p><small>{new Date(event.created_at).toLocaleString('ru')}</small></div></div>)}</div></div>}
        <details className="bug-technical"><summary>Технические данные</summary><div><b>User-Agent</b><code className="bug-long-code">{selectedBug.user_agent || '—'}</code></div></details>
        <div className="bug-admin-editor"><label>Статус<select value={bugStatus} onChange={e => setBugStatus(e.target.value)}><option value="open">open</option><option value="triaged">triaged</option><option value="in_progress">in progress</option><option value="resolved">resolved</option><option value="closed">closed</option></select></label><label>Исправлено в версии<input value={bugFixedVersion} onChange={e => setBugFixedVersion(e.target.value)} maxLength={32} placeholder="6.2.3" /></label><label>Commit<input value={bugCommit} onChange={e => setBugCommit(e.target.value)} maxLength={80} placeholder="abc1234 или URL" /></label><label className="full">Ответ / заметка для пользователя<textarea rows={5} value={bugNotes} onChange={e => setBugNotes(e.target.value)} maxLength={4000} placeholder="Что проверили, что исправили или какие данные ещё нужны" /></label></div>
        <div className="bug-detail-actions"><button onClick={() => setSelectedBug(null)}>Закрыть</button><button className="primary" disabled={bugSaving} onClick={() => void saveBug()}>{bugSaving ? <><LoaderCircle className="spin" />Сохраняем…</> : <><Save />Сохранить</>}</button></div>
      </section>
    </div>}
  </>;
}

function SquadsPage() {
  const [squads, setSquads] = useState<any[]>([]);
  useEffect(() => { api('/api/squads').then((r: any) => setSquads(r.squads)); }, []);
  return <div className="page"><SectionTitle icon={<Users />} title="Сквады" sub="Группы авторов и участников." />{squads.length ? <div>{squads.map(s => <div className="panel" key={s.id}><h3>{s.name}</h3><p>{s.description}</p></div>)}</div> : <div className="empty">Сквадов пока нет.</div>}</div>;
}

function AuthPage() {
  const { user, refresh } = useAuth(); const nav = useNavigate(); const [mode, setMode] = useState<'login' | 'register'>('login'); const [error, setError] = useState('');
  if (user) return <Navigate to="/" replace />;
  const submit = async (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget)); try { await api(`/api/auth/${mode}`, { method: 'POST', body: JSON.stringify(data) }); await refresh(); nav('/'); } catch (e: any) { setError(e.message); } };
  return <div className="auth-page"><Link className="brand auth-brand" to="/"><img className="brand-logo" src="/nekostream-logo.png" alt="" />NekoStream</Link><div className="auth-card"><div className="auth-art"><span>猫</span><h1>С возвращением.</h1><p>Видео, эфиры, авторы — без лишнего шума.</p></div><div className="auth-form"><div className="segmented"><button className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>Вход</button><button className={mode === 'register' ? 'on' : ''} onClick={() => setMode('register')}>Регистрация</button></div>{error && <ErrorBox message={error} />}<form onSubmit={submit}><label>Email<input name="email" type="email" required /></label>{mode === 'register' && <><label>Логин<input name="username" minLength={3} required /></label><label>Отображаемое имя<input name="displayName" minLength={2} required /></label></>}<label>Пароль<input name="password" type="password" minLength={8} required /></label><button className="primary">{mode === 'login' ? 'Войти' : 'Создать аккаунт'}</button></form><small>Первый admin назначается только серверной командой.</small></div></div></div>;
}
function NotFound() { return <div className="page-center"><h1>404</h1><p>Кот утащил эту страницу.</p><Link className="primary" to="/">На главную</Link></div>; }

export default App;
