import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, Bug, Camera, CheckCircle2, LoaderCircle, Paperclip, RefreshCw, X } from 'lucide-react';
import { api, date } from '../../api.ts';
import { type User } from '../../types.ts';
import { ErrorBox, SafeThumb, SectionTitle } from '../../components/common.tsx';
import { bugDeviceSummary } from './device-summary.ts';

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



export function BugReportPage() {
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
