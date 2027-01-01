import {
  useEffect,
  useState,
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
import { api, date, fmt, uploadForm } from './api.ts';
import type { User, TagT, VideoT, CategoryT, CommentT } from './types.ts';
import { AuthContext, useAuth } from './auth/context.ts';
import { PageLoader, ErrorBox, SafeThumb, SectionTitle, VideoCard, VideoGrid, Stat } from './components/common.tsx';
import { VideoPlayer } from './features/player/VideoPlayer.tsx';
import { AdminPage } from './features/admin/AdminPage.tsx';
import { ModerationPage } from './features/moderation/ModerationPage.tsx';
import { BugReportPage } from './features/bugs/BugReportPage.tsx';
import { StudioPage, VideoAnalyticsPage } from './features/studio/StudioPage.tsx';
import { fallbackCategories } from './constants.ts';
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
  Flag,
  FolderPlus,
  Heart,
  History,
  Home,
  ImageIcon,
  ListVideo,
  LoaderCircle,
  LogIn,
  LogOut,
  Mail,
  Menu,
  MessageCircle,
  MoreHorizontal,
  Moon,
  Play,
  Radio,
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
        <section><SectionTitle icon={<Sparkles />} title="Для тебя" sub="Смешиваем свежесть, интересы и активность зрителей" /><VideoGrid videos={videos} source="recommended" /></section>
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
  return <div className="page"><SectionTitle icon={<Sparkles />} title="Топ видео" sub="Рейтинг учитывает просмотры и скорость набора аудитории" /><div className="segmented"><button onClick={() => setWindow('24h')} className={window === '24h' ? 'on' : ''}>24 часа</button><button onClick={() => setWindow('7d')} className={window === '7d' ? 'on' : ''}>7 дней</button><button onClick={() => setWindow('all')} className={window === 'all' ? 'on' : ''}>Всё время</button></div><VideoGrid videos={videos} ranked source="top" /></div>;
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
  const navigation=useLocation();
  const impressionId=typeof navigation.state?.impressionId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(navigation.state.impressionId)?navigation.state.impressionId:undefined;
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
      impressionId={v.id===id?impressionId:undefined}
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
  </div><aside className="related"><h3>Дальше</h3>{data.related.map((r: VideoT) => <VideoCard key={r.id} v={r} source="related" />)}</aside></div></div>;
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
  return <div className="page"><SectionTitle icon={<Search />} title={`Результаты: “${q}”`} />{data.tags.length > 0 && <div className="search-tags"><Tag />{data.tags.map((tag: any) => <Link key={tag.slug} to={`/search?q=${encodeURIComponent(tag.name)}`}>#{tag.name}<small>{tag.usage_count}</small></Link>)}</div>}{data.creators.length > 0 && <><h3>Авторы</h3><div className="creator-strip">{data.creators.map((c: any) => <Link to={`/creator/${c.username}`} key={c.id}><img src={c.avatar_url || `https://api.dicebear.com/9.x/thumbs/svg?seed=${c.username}`} /><strong>{c.display_name}</strong><small>{fmt(c.followers)} подписчиков</small></Link>)}</div></>}<SectionTitle title="Видео" /><VideoGrid videos={data.videos} source="search" /></div>;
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
