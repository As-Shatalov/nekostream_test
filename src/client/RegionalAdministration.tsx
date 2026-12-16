import { useEffect, useState, type FormEvent } from 'react';
import { api } from './api.ts';

type RegionCode = 'GLOBAL' | 'EU' | 'RU' | 'OTHER';
type ServiceMode = 'active' | 'read_only' | 'disabled';
type VideoRuleMode = 'inherit' | 'hidden' | 'blocked';

type RegionConfig = {
  code: RegionCode;
  label: string;
  serviceMode: ServiceMode;
  recommendationOverride: Record<string, number>;
  accountStorageTarget: string;
  mediaStorageTarget: string;
  cdnTarget: string;
  operational: false;
  updatedAt: string;
};
type VideoRule = { code: RegionCode; label: string; mode: VideoRuleMode; reason: string };

const ALGORITHM_FIELDS: Array<{ key: string; label: string; step: string }> = [
  { key: 'recencyFactor', label: 'Новые видео', step: '0.1' },
  { key: 'recencyHours', label: 'Срок свежести (часы)', step: '1' },
  { key: 'popularityDivisor', label: 'Делитель популярности', step: '0.1' },
  { key: 'engagementFactor', label: 'Активность зрителей', step: '0.1' },
  { key: 'affinityBonus', label: 'Интересы зрителя', step: '0.1' },
  { key: 'followBonus', label: 'Подписки', step: '0.1' }
];

function RegionPolicyEditor({ region, onSaved }: { region: RegionConfig; onSaved: () => Promise<void> }) {
  const [mode, setMode] = useState<ServiceMode>(region.serviceMode);
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    setMode(region.serviceMode);
    setWeights(Object.fromEntries(
      ALGORITHM_FIELDS.map(field => [field.key, region.recommendationOverride[field.key] === undefined
        ? '' : String(region.recommendationOverride[field.key])])
    ));
  }, [region.code, region.updatedAt]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      const recommendationOverride: Record<string, number> = {};
      for (const field of ALGORITHM_FIELDS) {
        const value = (weights[field.key] ?? '').trim();
        if (value !== '') recommendationOverride[field.key] = Number(value);
      }
      await api(`/api/admin/regions/${region.code}`, {
        method: 'PATCH',
        body: JSON.stringify({ serviceMode: mode, recommendationOverride })
      });
      setMessage('Сохранено');
      await onSaved();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Ошибка сохранения');
    } finally { setBusy(false); }
  };

  return <section className="panel">
    <h3>{region.label} ({region.code})</h3>
    <p>Планируемые хранилища: аккаунты — {region.accountStorageTarget}, видео — {region.mediaStorageTarget}, CDN — {region.cdnTarget}.</p>
    <form onSubmit={save}>
      <label>Режим работы (пока только настройка)
        <select value={mode} onChange={event => setMode(event.target.value as ServiceMode)}>
          <option value="active">Активен</option>
          <option value="read_only">Только просмотр</option>
          <option value="disabled">Отключён</option>
        </select>
      </label>
      <details>
        <summary>Региональные настройки рекомендаций</summary>
        <p>Пустые поля наследуют общие значения. Они начнут действовать для аккаунтов с подтверждённым регионом.</p>
        <div className="profile-settings-modern">
          {ALGORITHM_FIELDS.map(field => <label key={field.key}>
            {field.label}
            <input type="number" step={field.step} value={weights[field.key] ?? ''}
              placeholder="Наследовать" onChange={event => setWeights(current => ({ ...current, [field.key]: event.target.value }))} />
          </label>)}
        </div>
      </details>
      <button className="primary" type="submit" disabled={busy}>{busy ? 'Сохранение…' : 'Сохранить регион'}</button>
      {message && <small>{message}</small>}
    </form>
  </section>;
}

function VideoRegionRuleEditor({ rule, videoId, onSaved }: {
  rule: VideoRule;
  videoId: string;
  onSaved: () => Promise<void>;
}) {
  const [mode, setMode] = useState<VideoRuleMode>(rule.mode);
  const [reason, setReason] = useState(rule.reason);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => { setMode(rule.mode); setReason(rule.reason); }, [rule.mode, rule.reason, videoId]);
  const save = async () => {
    setBusy(true); setMessage('');
    try {
      await api(`/api/admin/videos/${encodeURIComponent(videoId)}/regions/${rule.code}`, {
        method: 'PUT', body: JSON.stringify({ mode, reason })
      });
      setMessage('Сохранено');
      await onSaved();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Ошибка сохранения'); }
    finally { setBusy(false); }
  };
  return <tr>
    <td>{rule.label}</td>
    <td><select value={mode} onChange={event => setMode(event.target.value as VideoRuleMode)}>
      <option value="inherit">По общим правилам</option>
      <option value="hidden">Скрыть из выдачи (заготовка)</option>
      <option value="blocked">Запретить просмотр (заготовка)</option>
    </select></td>
    <td><input value={reason} maxLength={500} placeholder="Причина (для команды)"
      onChange={event => setReason(event.target.value)} /></td>
    <td><button className="secondary" disabled={busy} onClick={() => void save()}>{busy ? '…' : 'Сохранить'}</button>{message && <small>{message}</small>}</td>
  </tr>;
}

/** Control plane only: the production routing and media enforcement come later. */
export default function RegionalAdministration() {
  const [regions, setRegions] = useState<RegionConfig[]>([]);
  const [videoId, setVideoId] = useState('');
  const [videoTitle, setVideoTitle] = useState('');
  const [rules, setRules] = useState<VideoRule[]>([]);
  const [error, setError] = useState('');

  const loadRegions = async () => {
    const data = await api<{ regions: RegionConfig[] }>('/api/admin/regions');
    setRegions(data.regions);
  };
  useEffect(() => { void loadRegions().catch(err => setError(String(err))); }, []);

  const loadVideo = async () => {
    setError('');
    if (!videoId.trim()) return;
    try {
      const data = await api<{ video: {title:string}; regions: VideoRule[] }>(
        `/api/admin/videos/${encodeURIComponent(videoId.trim())}/regions`
      );
      setVideoTitle(data.video.title);
      setRules(data.regions);
    } catch (err) {
      setVideoTitle(''); setRules([]);
      setError(err instanceof Error ? err.message : 'Не удалось получить видео');
    }
  };

  return <section className="panel">
    <h2>Региональная архитектура</h2>
    <p><strong>Подготовка будущих региональных серверов.</strong> Режимы отключения и правила блокировки видео пока НЕ действуют на сайте. Нет SMS-подтверждения и геомаршрутизации. Данные не переносятся между странами.</p>
    <p>Рекомендации сейчас используют общий алгоритм; региональные коэффициенты станут доступны после привязки подтверждённых регионов к аккаунтам.</p>
    {error && <p className="danger">{error}</p>}
    {regions.map(region => <RegionPolicyEditor key={region.code} region={region} onSaved={loadRegions} />)}
    <section className="panel">
      <h3>Правила для конкретного видео</h3>
      <p>Будущие ограничения контента по регионам. Сейчас они сохраняются в базе, но не запрещают фактическое воспроизведение.</p>
      <div className="inline-create">
        <input placeholder="ID видео" value={videoId} onChange={event => setVideoId(event.target.value)} />
        <button className="secondary" onClick={() => void loadVideo()}>Найти видео</button>
      </div>
      {videoTitle && <h4>{videoTitle}</h4>}
      {!!rules.length && <div className="table-wrap">
        <table><thead><tr><th>Регион</th><th>Правило</th><th>Причина</th><th>Действие</th></tr></thead>
          <tbody>{rules.map(rule => <VideoRegionRuleEditor key={rule.code} rule={rule} videoId={videoId.trim()} onSaved={loadVideo} />)}</tbody>
        </table>
      </div>}
    </section>
  </section>;
}
