import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, BarChart3, Camera, CheckCircle2, Clock3, Edit3, Eye, FileVideo2, Heart, ImageIcon, LoaderCircle, MessageCircle, Play, RefreshCw, Save, Sparkles, Tag, ThumbsUp, Upload, Video, X } from 'lucide-react';
import { api, fmt, uploadForm, uploadVideoChunks, type ChunkUploadSession } from '../../api.ts';
import { type VideoT, type CategoryT } from '../../types.ts';
import { PageLoader, ErrorBox, SafeThumb, SectionTitle, Stat } from '../../components/common.tsx';
import { fallbackCategories } from '../../constants.ts';
import { AnalyticsReport } from '../analytics/AnalyticsReport.tsx';
import { stageLabel } from './stage-label.ts';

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



export function StudioPage() {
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

  // Keep the expensive lifetime report off the processing status polling path.
  const listRequest=useRef<AbortController|null>(null);
  const load = () => Promise.all([api('/api/studio/videos'),api('/api/meta/categories'),api('/api/studio/transcoder')]).then(([b,meta,transcoder]:any)=>{
    const incomingDefaultTag=meta.defaultTag||'NekoStream';
    setVideos(b.videos);setCategories(meta.categories);setTranscoderInfo(transcoder);setDefaultTag(incomingDefaultTag);
    return incomingDefaultTag;
  });
  useEffect(()=>{
    const controller=new AbortController();
    api('/api/studio/analytics',{signal:controller.signal})
      .then(a=>{if(!controller.signal.aborted)setAnalytics(a.totals);})
      .catch(()=>{/* Optional legacy summary; period report is independent. */});
    load().then(incomingDefaultTag=>{if(!controller.signal.aborted)setTags(current=>current==='NekoStream'?incomingDefaultTag:current);})
      .catch((e:any)=>{if(!controller.signal.aborted)setNotice(e.message);});
    return ()=>controller.abort();
  },[]);
  useEffect(() => () => { if (thumbnailPreview) URL.revokeObjectURL(thumbnailPreview); }, [thumbnailPreview]);
  const hasActiveJobs=videos.some(v=>v.status==='processing'||v.job?.status==='queued'||v.job?.status==='processing');
  useEffect(()=>{
    if(!hasActiveJobs)return;
    const poll=()=>{
      if(listRequest.current)return;
      const controller=new AbortController();
      listRequest.current=controller;
      const timeout=window.setTimeout(()=>controller.abort(),10_000);
      api('/api/studio/videos',{signal:controller.signal})
        .then(b=>{if(!controller.signal.aborted)setVideos(b.videos);})
        .catch(()=>{})
        .finally(()=>{window.clearTimeout(timeout);if(listRequest.current===controller)listRequest.current=null;});
    };
    const timer=window.setInterval(poll,5000);
    return ()=>{window.clearInterval(timer);listRequest.current?.abort();listRequest.current=null;};
  },[hasActiveJobs]);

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
    <AnalyticsReport endpoint="/api/studio/analytics/report" title="Статистика канала" showTop />
    {analytics && <div className="stat-grid"><Stat n={analytics.views} label="Просмотры" /><Stat n={analytics.followers} label="Подписчики" /><Stat n={analytics.watch_seconds} label="Секунд просмотра" /><Stat n={Math.round(analytics.avg_completion * 100) + '%'} label="Оценка среднего просмотра (за всё время)" /></div>}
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


export function VideoAnalyticsPage() {
  const { id } = useParams();
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');

  useEffect(()=>{
    const controller=new AbortController();
    setData(null);setError('');
    api(`/api/studio/videos/${id}/analytics`,{signal:controller.signal})
      .then(value=>{if(!controller.signal.aborted)setData(value);})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[id]);

  if(!data)return <div className="page video-analytics-page">
    <Link to="/studio" className="back-link">← Creator Studio</Link>
    <AnalyticsReport endpoint={'/api/studio/videos/'+encodeURIComponent(String(id))+'/analytics/report'} title="Просматриваемость видео" />
    {error?<ErrorBox message={'Прежний отчёт: '+error}/>:<p role="status">Загрузка прежнего отчёта…</p>}
  </div>;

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

    <AnalyticsReport endpoint={'/api/studio/videos/'+encodeURIComponent(String(id))+'/analytics/report'} title="Просматриваемость видео" />
    <div className="stat-grid analytics-stats">
      <Stat n={s.public_views} label="Публичный счётчик (за всё время)" />
      <Stat n={s.credited_viewers} label="Различные ключи зрителей (за всё время)" />
      <Stat n={clock(s.watch_seconds)} label="Общее время просмотра" />
      <Stat n={clock(s.avg_watch_seconds)} label="Средний просмотр" />
      <Stat n={`${Math.round(Number(s.avg_completion || 0) * 100)}%`} label="Прежняя оценка среднего просмотра" />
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
          <p>Прежний отчёт: зачёты и накопленное время сессий, привязанные к дате зачёта или начала.</p>
        </div>
      </div>
      {data.daily.length ? <div className="table-wrap"><table>
        <thead><tr><th>День</th><th>Просмотры</th><th>Зрители</th><th>Время просмотра</th></tr></thead>
        <tbody>{data.daily.map((row: any) => <tr key={row.day}><td>{row.day}</td><td>{fmt(row.views)}</td><td>{fmt(row.viewers)}</td><td>{clock(Number(row.watch_seconds || 0))}</td></tr>)}</tbody>
      </table></div> : <div className="empty">Пока недостаточно данных для прежнего отчёта. Статистика появится после просмотра аудиторией.</div>}
    </section>
  </div>;
}
