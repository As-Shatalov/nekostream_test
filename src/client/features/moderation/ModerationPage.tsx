import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search, Shield, Trash2, RotateCcw, EyeOff } from 'lucide-react';
import { api, date, fmt } from '../../api.ts';
import { type VideoT } from '../../types.ts';
import { ErrorBox, SafeThumb, SectionTitle } from '../../components/common.tsx';

export function ModerationPage() {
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
