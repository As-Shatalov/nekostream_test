import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Crown, LoaderCircle, Save, X } from 'lucide-react';
import { api, date } from '../../api.ts';
import { type User } from '../../types.ts';
import { SafeThumb, SectionTitle, Stat } from '../../components/common.tsx';
import { stageLabel } from '../studio/stage-label.ts';
import { bugDeviceSummary } from '../bugs/device-summary.ts';
import { AnalyticsReport } from '../analytics/AnalyticsReport.tsx';
import { RecommendationAnalytics } from './RecommendationAnalytics.tsx';
import { RecommendationExperiment } from './RecommendationExperiment.tsx';
import RegionalAdministration from '../../RegionalAdministration.tsx';

export function AdminPage() {
  const [params, setParams] = useSearchParams();
  const regions = params.get('tab') === 'regions';
  const analytics = params.get('tab') === 'analytics';
  const recommendations = params.get('tab') === 'recommendations';
  return <div className="page">
    <SectionTitle icon={<Crown />} title="Администрация" sub="Управление платформой и региональными настройками." />
    <nav className="segmented" aria-label="Разделы администрации">
      <button type="button" className={!regions && !analytics && !recommendations ? 'on' : ''} aria-pressed={!regions && !analytics && !recommendations} onClick={() => setParams({tab:'overview'})}>Общее управление</button>
      <button type="button" className={regions ? 'on' : ''} aria-pressed={regions} onClick={() => setParams({tab:'regions'})}>Регионы</button>
      <button type="button" className={analytics ? 'on' : ''} aria-pressed={analytics} onClick={() => setParams({tab:'analytics'})}>Аналитика</button>
      <button type="button" className={recommendations ? 'on' : ''} aria-pressed={recommendations} onClick={() => setParams({tab:'recommendations'})}>Рекомендации</button>
    </nav>
    {recommendations ? <><RecommendationExperiment /><RecommendationAnalytics /></> : analytics ? <AnalyticsReport endpoint="/api/admin/analytics/report" title="Аналитика платформы" /> : regions ? <RegionalAdministration /> : <AdminOverview />}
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
