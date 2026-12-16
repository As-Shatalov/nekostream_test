import { useEffect, useState, type FormEvent } from 'react';
import { api } from './api.ts';

type RegionProfile = {
  phoneVerificationAvailable: boolean;
  phoneVerified: boolean;
  phoneLast4: string | null;
  phoneCountryIso2: string | null;
  phoneVerifiedAt: string | null;
  homeRegion: string;
  regionSource: string;
  accountStorageZone: string;
  residenceCountryIso2: string | null;
  residenceDeclaredAt: string | null;
  residenceVerified: false;
  regionalDataRoutingActive: false;
};

/**
 * Account region identification is optional for existing users. The country
 * of a telephone number is not the person's country of residence.
 */
export default function RegionIdentitySettings() {
  const [profile, setProfile] = useState<RegionProfile | null>(null);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [unlinkPassword, setUnlinkPassword] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [residence, setResidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = async () => {
    const next = await api<RegionProfile>('/api/me/region');
    setProfile(next);
    setResidence(next.residenceCountryIso2 ?? '');
  };

  useEffect(() => { void load().catch(e => setError(e instanceof Error ? e.message : 'Не удалось загрузить регион')); }, []);

  const sendCode = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setMessage(''); setError('');
    try {
      await api('/api/me/region/phone/start', {
        method: 'POST', body: JSON.stringify({ phoneE164: phone.trim() })
      });
      setCodeSent(true);
      setCode('');
      setMessage('SMS отправлено. Введи полученный код. Он действует не дольше 10 минут.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Ошибка отправки SMS'); }
    finally { setBusy(false); }
  };

  const confirmCode = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setMessage(''); setError('');
    try {
      const updated = await api<RegionProfile>('/api/me/region/phone/confirm', {
        method: 'POST', body: JSON.stringify({ phoneE164: phone.trim(), code: code.trim() })
      });
      setProfile(updated);
      setCodeSent(false);
      setCode('');
      setPhone('');
      setMessage('Телефон подтверждён. Регион рекомендаций обновлён.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Ошибка подтверждения кода'); }
    finally { setBusy(false); }
  };

  const unlinkPhone = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setMessage(''); setError('');
    try {
      const updated = await api<RegionProfile>('/api/me/region/phone', {
        method: 'DELETE', body: JSON.stringify({ password: unlinkPassword })
      });
      setProfile(updated);
      setCodeSent(false);
      setPhone(''); setCode(''); setUnlinkPassword('');
      setMessage('Телефон отвязан. Сохранённые данные номера удалены.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось отвязать телефон'); }
    finally { setBusy(false); }
  };

  const saveResidence = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setMessage(''); setError('');
    try {
      const next = await api<RegionProfile>('/api/me/region/residence', {
        method: 'PATCH',
        body: JSON.stringify({ countryIso2: residence.trim().toUpperCase() || null })
      });
      setProfile(next);
      setMessage('Указанная страна проживания сохранена. Это не меняет место хранения данных.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Ошибка сохранения страны'); }
    finally { setBusy(false); }
  };

  return <section className="panel">
    <h2>Регион и телефон</h2>
    <p>Регион рекомендаций определяем по подтверждённому номеру. Страна проживания указывается отдельно и пока не влияет на доступ или хранение файлов.</p>
    {error && <div className="error-box">{error}</div>}
    {message && <div className="success-box">{message}</div>}
    {!profile ? <p>Загружаем настройки…</p> : <>
      <p><strong>Регион:</strong> {profile.homeRegion === 'UNASSIGNED' ? 'Пока не определён' : profile.homeRegion} · <strong>Хранилище:</strong> {profile.accountStorageZone === 'legacy' ? 'Текущий сервер (без переноса)' : profile.accountStorageZone}</p>
      <p><strong>Телефон:</strong> {profile.phoneVerified
        ? `Подтверждён · ****${profile.phoneLast4} · ${profile.phoneCountryIso2}`
        : 'Не подтверждён'}</p>

      {profile.phoneVerificationAvailable ? <>
        <form className="profile-fields-grid" onSubmit={sendCode}>
          <label>Мобильный телефон в международном формате
            <input type="tel" autoComplete="tel" inputMode="tel" value={phone} required
              placeholder="+79991234567" onChange={event => {
                setPhone(event.target.value); setCodeSent(false); setMessage(''); setCode('');
              }} />
            <small>Без пробелов и скобок, начиная с +. Для изменения номера также потребуется подтверждение.</small>
          </label>
          <div><button className="secondary" type="submit" disabled={busy || !phone.trim()}>
            {busy ? 'Отправляем…' : 'Отправить SMS-код'}
          </button></div>
        </form>
        {codeSent && <form className="profile-fields-grid" onSubmit={confirmCode}>
          <label>Код из SMS
            <input type="text" inputMode="numeric" autoComplete="one-time-code" value={code}
              maxLength={10} required onChange={event => setCode(event.target.value)} />
          </label>
          <div><button type="submit" className="primary" disabled={busy || !code.trim()}>
            {busy ? 'Проверяем…' : 'Подтвердить телефон'}
          </button></div>
        </form>}
      </> : <p><small>Подтверждение SMS пока не подключено на сервере. Аккаунтом можно пользоваться без телефона.</small></p>}

      {profile.phoneVerified && <form className="profile-fields-grid" onSubmit={unlinkPhone}>
        <label>Удалить привязку номера
          <input type="password" autoComplete="current-password" placeholder="Текущий пароль аккаунта"
            value={unlinkPassword} onChange={event => setUnlinkPassword(event.target.value)} required />
          <small>Удаляется отпечаток номера, страна номера и последние 4 цифры. Регион рекомендаций сбросится на общий.</small>
        </label>
        <div><button className="danger-ghost" type="submit" disabled={busy || !unlinkPassword}>
          {busy ? 'Удаляем…' : 'Отвязать телефон'}
        </button></div>
      </form>}

      <form className="profile-fields-grid" onSubmit={saveResidence}>
        <label>Страна проживания (самостоятельно указана)
          <input value={residence} maxLength={2} placeholder="RU, KZ, DE, NL…"
            onChange={event => setResidence(event.target.value.toUpperCase())} />
          <small>Двухбуквенный код страны ISO. Поле можно очистить. Этот ответ не считается документальным подтверждением проживания.</small>
        </label>
        <div><button className="secondary" type="submit" disabled={busy}>
          {busy ? 'Сохраняем…' : 'Сохранить страну проживания'}
        </button></div>
      </form>

      <p><small>Реальное разделение баз аккаунтов и CDN по странам появится позже. Номер целиком и SMS-коды не сохраняются в базе NekoStream.</small></p>
    </>}
  </section>;
}
