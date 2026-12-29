import 'dotenv/config';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { db, now, notify, uid } from './db.ts';
import { getLocalStorage } from './storage.ts';

const storage = getLocalStorage();

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const requestedWorkers = String(process.env.TRANSCODE_WORKERS || 'auto').trim().toLowerCase();
const requestedEncoder = String(process.env.VIDEO_ENCODER || 'auto').trim().toLowerCase();

const maxTranscodeHeight = Math.max(240, Math.min(2160, Number(process.env.MAX_TRANSCODE_HEIGHT || 1080)));
const segmentSeconds = Math.max(2, Math.min(10, Number(process.env.HLS_SEGMENT_SECONDS || 4)));
const x264Preset = process.env.X264_PRESET || 'veryfast';

const THUMBNAIL_RATIOS = [0.08, 0.28, 0.5, 0.72, 0.9];

type Probe = { width: number; height: number; duration: number; fps: number };
type Job = { id: string; video_id: string; creator_id: string; attempts: number };
type EncoderKind = 'gpu' | 'cpu';
type EncoderProfile = {
  id: 'h264_nvenc' | 'h264_qsv' | 'h264_amf' | 'libx264';
  key: 'nvenc' | 'qsv' | 'amf' | 'cpu';
  kind: EncoderKind;
  label: string;
};
type VariantPreset = {
  quality: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
};

type RunResult = { stdout: string; stderr: string };

class JobCancelledError extends Error {
  constructor() {
    super('Обработка отменена пользователем');
    this.name = 'JobCancelledError';
  }
}

class FFmpegError extends Error {
  technical: string;
  encoder: string;

  constructor(message: string, technical: string, encoder: string) {
    super(message);
    this.name = 'FFmpegError';
    this.technical = technical;
    this.encoder = encoder;
  }
}

const CPU_ENCODER: EncoderProfile = {
  id: 'libx264',
  key: 'cpu',
  kind: 'cpu',
  label: 'CPU · x264'
};

const GPU_CANDIDATES: EncoderProfile[] = [
  { id: 'h264_nvenc', key: 'nvenc', kind: 'gpu', label: 'GPU · NVIDIA NVENC' },
  { id: 'h264_qsv', key: 'qsv', kind: 'gpu', label: 'GPU · Intel Quick Sync' },
  { id: 'h264_amf', key: 'amf', kind: 'gpu', label: 'GPU · AMD AMF' }
];

// Conservative H.264 ladder inspired by MediaCMS/PeerTube-style VOD profiles.
const presets: VariantPreset[] = [
  { quality: 360, videoBitrateKbps: 650, audioBitrateKbps: 96 },
  { quality: 480, videoBitrateKbps: 1100, audioBitrateKbps: 128 },
  { quality: 720, videoBitrateKbps: 2500, audioBitrateKbps: 128 },
  { quality: 1080, videoBitrateKbps: 4500, audioBitrateKbps: 160 },
  { quality: 1440, videoBitrateKbps: 9000, audioBitrateKbps: 192 },
  { quality: 2160, videoBitrateKbps: 18000, audioBitrateKbps: 192 }
];

const activeChildren = new Map<string, ReturnType<typeof spawn>>();
let selectedEncoder: EncoderProfile = CPU_ENCODER;
let effectiveWorkers = 1;
let transcoderReady = false;

// Hardware failure must not suddenly create two simultaneous CPU x264 encodes.
// Fallback jobs queue behind this one CPU slot while GPU jobs can continue.
let cpuFallbackBusy = false;
const cpuFallbackWaiters: Array<() => void> = [];

async function withCpuFallbackSlot<T>(work: () => Promise<T>): Promise<T> {
  if (cpuFallbackBusy) await new Promise<void>(resolvePromise => cpuFallbackWaiters.push(resolvePromise));
  cpuFallbackBusy = true;
  try {
    return await work();
  } finally {
    cpuFallbackBusy = false;
    cpuFallbackWaiters.shift()?.();
  }
}

function run(command: string, args: string[], timeoutMs = 0): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false });
    let stdout = '';
    let stderr = '';
    let timer: NodeJS.Timeout | undefined;

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        child.kill();
        reject(new Error(`${command} превысил таймаут ${timeoutMs}мс`));
      }, timeoutMs);
      timer.unref?.();
    }

    child.stdout?.on('data', chunk => { stdout += String(chunk); });
    child.stderr?.on('data', chunk => { stderr += String(chunk); });
    child.on('error', error => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolvePromise({ stdout, stderr });
      else reject(new Error(`${command} завершился с кодом ${code}: ${stderr.slice(-3000)}`));
    });
  });
}

function encoderArgs(encoder: EncoderProfile) {
  if (encoder.id === 'libx264') {
    return ['-c:v', encoder.id, '-preset', x264Preset, '-profile:v', 'main', '-pix_fmt', 'yuv420p'];
  }
  if (encoder.id === 'h264_nvenc') {
    return ['-c:v', encoder.id, '-preset', 'p4', '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
  }
  if (encoder.id === 'h264_qsv') {
    return ['-c:v', encoder.id, '-preset', 'faster', '-profile:v', 'main', '-pix_fmt', 'nv12'];
  }
  // Keep AMF options deliberately conservative; availability is verified with a real test encode.
  return ['-c:v', encoder.id, '-pix_fmt', 'nv12'];
}

async function testEncoder(encoder: EncoderProfile) {
  try {
    await run(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=0.6',
      '-an', '-vf', 'format=yuv420p',
      ...encoderArgs(encoder),
      '-frames:v', '12', '-f', 'null', '-'
    ], 15_000);
    return true;
  } catch (error) {
    console.warn(`[transcoder] ${encoder.label} найден, но тестовый encode не стартовал: ${String(error).slice(0, 600)}`);
    return false;
  }
}

async function detectEncoder(): Promise<EncoderProfile> {
  const { stdout, stderr } = await run(ffmpeg, ['-hide_banner', '-encoders'], 15_000);
  const encoders = `${stdout}\n${stderr}`;

  if (requestedEncoder === 'cpu' || requestedEncoder === 'libx264') {
    if (!encoders.includes('libx264') || !(await testEncoder(CPU_ENCODER))) throw new Error('libx264 недоступен в установленном FFmpeg');
    return CPU_ENCODER;
  }

  const requestedMap: Record<string, EncoderProfile | undefined> = {
    nvenc: GPU_CANDIDATES[0],
    h264_nvenc: GPU_CANDIDATES[0],
    qsv: GPU_CANDIDATES[1],
    h264_qsv: GPU_CANDIDATES[1],
    amf: GPU_CANDIDATES[2],
    h264_amf: GPU_CANDIDATES[2]
  };

  if (requestedEncoder !== 'auto') {
    const explicit = requestedMap[requestedEncoder];
    if (!explicit) throw new Error(`Неизвестный VIDEO_ENCODER=${requestedEncoder}`);
    if (encoders.includes(explicit.id) && await testEncoder(explicit)) return explicit;
    console.warn(`[transcoder] Запрошен ${explicit.label}, но он недоступен. Переходим на CPU.`);
    return CPU_ENCODER;
  }

  for (const candidate of GPU_CANDIDATES) {
    if (!encoders.includes(candidate.id)) continue;
    if (await testEncoder(candidate)) return candidate;
  }

  if (!encoders.includes('libx264') || !(await testEncoder(CPU_ENCODER))) throw new Error('Ни аппаратный H.264 encoder, ни libx264 не прошли тест');
  return CPU_ENCODER;
}

function workerCountFor(encoder: EncoderProfile) {
  if (requestedWorkers === 'auto' || !requestedWorkers) return encoder.kind === 'gpu' ? 2 : 1;
  const requested = Number(requestedWorkers);
  if (!Number.isFinite(requested)) return encoder.kind === 'gpu' ? 2 : 1;
  const count = Math.max(1, Math.min(2, Math.floor(requested)));
  if (encoder.kind === 'cpu' && count > 1) {
    console.warn('[transcoder] Включено 2 CPU worker. Это может сильно нагрузить процессор. Для безопасного режима используй TRANSCODE_WORKERS=auto.');
  }
  return count;
}

async function probe(path: string): Promise<Probe> {
  const { stdout } = await run(ffprobe, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,avg_frame_rate:format=duration',
    '-of', 'json',
    path
  ]);
  const parsed = JSON.parse(stdout || '{}');
  const stream = parsed.streams?.[0];
  const duration = Number(parsed.format?.duration || 0);
  const width = Number(stream?.width || 0);
  const height = Number(stream?.height || 0);
  const fpsParts = String(stream?.avg_frame_rate || '0/1').split('/').map(Number);
  const rawFps = fpsParts.length === 2 && fpsParts[1] ? fpsParts[0] / fpsParts[1] : 0;
  const fps = Number.isFinite(rawFps) && rawFps > 0 ? Math.min(60, rawFps) : 30;
  if (!width || !height || !duration) throw new Error('FFprobe не смог определить параметры видео. Файл может быть повреждён или иметь неподдерживаемый кодек.');
  return { width, height, duration, fps };
}

function normalizeProgress(value: unknown, fallback = 0) {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return Math.max(0, Math.min(100, Math.round(fallback)));
  return Math.max(0, Math.min(100, Math.round(numeric)));
}

function addJobEvent(jobId: string, videoId: string, eventType: string, stage: string, progress: number, message = '') {
  try {
    db.prepare(`INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(uid(), jobId, videoId, eventType, stage, normalizeProgress(progress), message.slice(0, 4000), now());
  } catch (error) {
    console.error('[transcoder] Не удалось записать событие обработки:', error);
  }
}

function updateJob(jobId: string, stage: string, progress: number, error: string | null = null, technicalError: string | null = null) {
  try {
    const current = db.prepare('SELECT video_id,progress FROM processing_jobs WHERE id=?').get(jobId) as any;
    if (!current) return;
    const safeProgress = normalizeProgress(progress, Number(current.progress) || 0);
    db.prepare('UPDATE processing_jobs SET stage=?,progress=?,error=?,technical_error=COALESCE(?,technical_error) WHERE id=?')
      .run(stage, safeProgress, error, technicalError, jobId);
    db.prepare('UPDATE videos SET processing_stage=?,processing_progress=?,processing_error=?,updated_at=? WHERE id=?')
      .run(stage, safeProgress, error, now(), current.video_id);
  } catch (dbError) {
    console.error(`[transcoder] Не удалось обновить прогресс job ${jobId}:`, dbError);
  }
}

function isCancelRequested(jobId: string) {
  const row = db.prepare('SELECT status,cancel_requested FROM processing_jobs WHERE id=?').get(jobId) as any;
  return !row || row.status === 'cancelled' || Number(row.cancel_requested || 0) === 1;
}

export function requestTranscodeCancel(jobId: string) {
  const row = db.prepare('SELECT video_id,status FROM processing_jobs WHERE id=?').get(jobId) as any;
  if (!row) return false;
  if (!['queued', 'processing'].includes(String(row.status))) return false;

  db.prepare('UPDATE processing_jobs SET cancel_requested=1 WHERE id=?').run(jobId);
  addJobEvent(jobId, row.video_id, 'cancel_requested', 'cancel-requested', 0, 'Пользователь запросил отмену обработки');
  activeChildren.get(jobId)?.kill();
  return true;
}

function variantGeometry(probeInfo: Probe, preset: VariantPreset) {
  const portrait = probeInfo.height > probeInfo.width;
  const shortEdge = Math.min(probeInfo.width, probeInfo.height);
  const quality = Math.min(preset.quality, shortEdge);
  const scale = portrait
    ? `scale=${quality}:-2:flags=lanczos,setsar=1`
    : `scale=-2:${quality}:flags=lanczos,setsar=1`;

  const ratio = probeInfo.width / probeInfo.height;
  let width: number;
  let height: number;
  if (portrait) {
    width = Math.max(2, Math.round(quality / 2) * 2);
    height = Math.max(2, Math.round((quality / ratio) / 2) * 2);
  } else {
    height = Math.max(2, Math.round(quality / 2) * 2);
    width = Math.max(2, Math.round((quality * ratio) / 2) * 2);
  }

  return { quality, width, height, scale };
}

function variantBandwidth(preset: VariantPreset) {
  return Math.round((preset.videoBitrateKbps * 1.12 + preset.audioBitrateKbps + 32) * 1000);
}

function createMaster(videoId: string, probeInfo: Probe, variants: VariantPreset[]) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-INDEPENDENT-SEGMENTS'];
  for (const preset of variants) {
    const geometry = variantGeometry(probeInfo, preset);
    lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${variantBandwidth(preset)},RESOLUTION=${geometry.width}x${geometry.height},NAME="${geometry.quality}p"`);
    lines.push(`${geometry.quality}p/index.m3u8`);
  }
  const dir = storage.localPath('transcoded',videoId);
  writeFileSync(join(dir, 'master.m3u8'), `${lines.join('\n')}\n`, 'utf8');
}

async function extractFrame(inputPath: string, outputPath: string, timestamp: number) {
  await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error',
    '-ss', Math.max(0, timestamp).toFixed(3),
    '-i', inputPath,
    '-map', '0:v:0', '-frames:v', '1', '-an', '-sn', '-dn',
    '-vf', 'scale=min(1280\\,iw):-2:flags=lanczos',
    '-q:v', '3', '-y', outputPath
  ], 30_000);
  if (!existsSync(outputPath)) throw new Error('FFmpeg не создал кадр');
}

async function generateThumbnailCandidates(video: any, inputPath: string, probeInfo: Probe, videoDir: string) {
  const thumbsDir = join(videoDir, 'thumbs');
  mkdirSync(thumbsDir, { recursive: true });
  db.prepare('DELETE FROM video_thumbnail_candidates WHERE video_id=?').run(video.id);

  const insert = db.prepare(`INSERT INTO video_thumbnail_candidates (id,video_id,time_seconds,url,kind,created_at) VALUES (?,?,?,?,?,?)`);
  const candidates: Array<{ id: string; timeSeconds: number; url: string }> = [];

  for (let index = 0; index < THUMBNAIL_RATIOS.length; index++) {
    const ratio = THUMBNAIL_RATIOS[index];
    const timeSeconds = Math.max(0, Math.min(probeInfo.duration - 0.1, probeInfo.duration * ratio));
    const fileName = `auto-${index + 1}.jpg`;
    const outputPath = join(thumbsDir, fileName);
    try {
      await extractFrame(inputPath, outputPath, timeSeconds);
      const id = uid();
      const url = storage.publicUrl('transcoded',video.id,'thumbs',fileName);
      insert.run(id, video.id, timeSeconds, url, 'auto', now());
      candidates.push({ id, timeSeconds, url });
    } catch (error) {
      console.warn(`[transcoder] Не удалось создать preview ${index + 1} для ${video.id}:`, error);
    }
  }

  const selectedTime = Number(video.thumbnail_time_seconds);
  const source = String(video.thumbnail_source || 'auto');

  if (source === 'video' && Number.isFinite(selectedTime) && selectedTime >= 0) {
    try {
      const selectedPath = join(videoDir, 'selected-thumbnail.jpg');
      await extractFrame(inputPath, selectedPath, Math.min(selectedTime, Math.max(0, probeInfo.duration - 0.1)));
      db.prepare(`UPDATE videos SET thumbnail_url=?,thumbnail_source='video',thumbnail_time_seconds=?,updated_at=? WHERE id=?`)
        .run(storage.publicUrl('transcoded',video.id,'selected-thumbnail.jpg'), selectedTime, now(), video.id);
      return;
    } catch (error) {
      console.warn(`[transcoder] Не удалось восстановить выбранный кадр ${video.id}:`, error);
    }
  }

  // Uploaded cover is authoritative and must survive reprocessing.
  const existingUrl = String(video.thumbnail_url || '');
  const hasUploadedThumbnail = source === 'upload' || existingUrl.startsWith('/uploads/') || (
    !!existingUrl &&
    existingUrl !== '/video-placeholder.svg' &&
    !existingUrl.startsWith('https://picsum.photos/') &&
    !existingUrl.startsWith(`/media/${video.id}/`)
  );
  if (hasUploadedThumbnail) return;

  const preferred = candidates[Math.min(2, Math.max(0, candidates.length - 1))];
  if (preferred) {
    db.prepare(`UPDATE videos SET thumbnail_url=?,thumbnail_source='auto',thumbnail_time_seconds=?,updated_at=? WHERE id=?`)
      .run(preferred.url, preferred.timeSeconds, now(), video.id);
  }
}

export async function createVideoThumbnailCandidate(videoId: string, timestamp: number, select = false) {
  const video = db.prepare('SELECT * FROM videos WHERE id=?').get(videoId) as any;
  if (!video) throw new Error('Видео не найдено');
  const sourceUrl = String(video.original_video_url || video.video_url || '');
  if (!sourceUrl.startsWith('/uploads/')) throw new Error('Кадр можно извлечь только из локально загруженного исходника');
  const inputPath = storage.localPathFromUrl('uploads',sourceUrl);
  if (!existsSync(inputPath)) throw new Error('Исходный файл не найден');
  const info = await probe(inputPath);
  const safeTime = Math.max(0, Math.min(Number(timestamp) || 0, Math.max(0, info.duration - 0.1)));
  const videoDir = storage.localPath('transcoded',videoId);
  const thumbsDir = join(videoDir, 'thumbs');
  mkdirSync(thumbsDir, { recursive: true });
  const id = uid();
  const fileName = `manual-${id}.jpg`;
  const outputPath = join(thumbsDir, fileName);
  await extractFrame(inputPath, outputPath, safeTime);
  const url = storage.publicUrl('transcoded',videoId,'thumbs',fileName);
  db.prepare(`INSERT INTO video_thumbnail_candidates (id,video_id,time_seconds,url,kind,created_at) VALUES (?,?,?,?,?,?)`)
    .run(id, videoId, safeTime, url, 'manual', now());
  if (select) {
    db.prepare(`UPDATE videos SET thumbnail_url=?,thumbnail_source='video',thumbnail_time_seconds=?,updated_at=? WHERE id=?`)
      .run(url, safeTime, now(), videoId);
  }
  return { id, video_id: videoId, time_seconds: safeTime, url, kind: 'manual' };
}

async function transcodeVariant(job: Job, inputPath: string, probeInfo: Probe, preset: VariantPreset, index: number, total: number, encoder: EncoderProfile) {
  if (isCancelRequested(job.id)) throw new JobCancelledError();

  const geometry = variantGeometry(probeInfo, preset);
  const variantDir = storage.localPath('transcoded',job.video_id,`${geometry.quality}p`);
  rmSync(variantDir, { recursive: true, force: true });
  mkdirSync(variantDir, { recursive: true });
  const playlist = join(variantDir, 'index.m3u8');
  const segment = join(variantDir, 'seg_%05d.ts');
  const stage = `transcode-${geometry.quality}p`;
  updateJob(job.id, stage, Math.round(index / total * 100));
  addJobEvent(job.id, job.video_id, 'variant_start', stage, Math.round(index / total * 100), `${geometry.quality}p · ${encoder.label}`);

  const gop = Math.max(1, Math.round(probeInfo.fps * segmentSeconds));
  const maxRate = Math.round(preset.videoBitrateKbps * 1.5);
  const bufferSize = Math.round(preset.videoBitrateKbps * 1.5);

  await new Promise<void>((resolvePromise, reject) => {
    const args = [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', inputPath,
      '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1',
      '-vf', geometry.scale,
      ...encoderArgs(encoder),
      '-b:v', `${preset.videoBitrateKbps}k`,
      '-maxrate', `${maxRate}k`,
      '-bufsize', `${bufferSize}k`,
      '-g', String(gop), '-keyint_min', String(gop), '-sc_threshold', '0',
      '-force_key_frames', `expr:gte(t,n_forced*${segmentSeconds})`,
      '-c:a', 'aac', '-b:a', `${preset.audioBitrateKbps}k`, '-ar', '48000', '-ac', '2',
      '-max_muxing_queue_size', '1024',
      '-hls_time', String(segmentSeconds),
      '-hls_list_size', '0',
      '-hls_playlist_type', 'vod',
      '-hls_flags', 'independent_segments',
      '-hls_segment_filename', segment,
      playlist,
      '-progress', 'pipe:1', '-nostats'
    ];

    const child = spawn(ffmpeg, args, { windowsHide: true, shell: false });
    activeChildren.set(job.id, child);
    let stderr = '';
    let buffer = '';
    child.stderr?.on('data', chunk => { stderr += String(chunk); if (stderr.length > 16_000) stderr = stderr.slice(-16_000); });
    child.stdout?.on('data', chunk => {
      buffer += String(chunk);
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const [key, value] = line.split('=', 2);
        if (key !== 'out_time_us') continue;
        const micros = Number(value);
        if (!Number.isFinite(micros) || micros < 0 || !Number.isFinite(probeInfo.duration) || probeInfo.duration <= 0) continue;
        const local = Math.max(0, Math.min(1, (micros / 1_000_000) / probeInfo.duration));
        updateJob(job.id, stage, ((index + local) / total) * 100);
      }
    });
    child.on('error', error => {
      activeChildren.delete(job.id);
      reject(error);
    });
    child.on('close', code => {
      activeChildren.delete(job.id);
      if (isCancelRequested(job.id)) return reject(new JobCancelledError());
      if (code === 0) return resolvePromise();
      const technical = stderr.slice(-8000);
      reject(new FFmpegError(`${encoder.label} не смог закодировать ${geometry.quality}p`, technical, encoder.id));
    });
  });

  db.prepare(`
    INSERT INTO video_variants (id,video_id,height,width,bitrate,url,codec,created_at)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(video_id,height) DO UPDATE SET width=excluded.width,bitrate=excluded.bitrate,url=excluded.url,codec=excluded.codec,created_at=excluded.created_at
  `).run(
    uid(), job.video_id, geometry.height, geometry.width, variantBandwidth(preset),
    storage.publicUrl('transcoded',job.video_id,`${geometry.quality}p`,'index.m3u8'), 'h264', now()
  );

  addJobEvent(job.id, job.video_id, 'variant_complete', stage, Math.round(((index + 1) / total) * 100), `${geometry.quality}p готово · ${encoder.label}`);
}

function selectPresets(probeInfo: Probe) {
  const sourceShortEdge = Math.min(probeInfo.width, probeInfo.height);
  const ceiling = Math.min(sourceShortEdge, maxTranscodeHeight);
  const allowed = presets.filter(p => p.quality <= ceiling);
  if (allowed.length) return allowed;
  return [{
    quality: Math.max(2, Math.floor(sourceShortEdge / 2) * 2),
    videoBitrateKbps: 500,
    audioBitrateKbps: 96
  }];
}

async function processJob(job: Job, workerId: string) {
  const video = db.prepare('SELECT * FROM videos WHERE id=?').get(job.video_id) as any;
  if (!video) throw new Error('Видео для задания не найдено');
  const sourceUrl = String(video.original_video_url || video.video_url || '');
  if (!sourceUrl.startsWith('/uploads/')) throw new Error('Транскодер принимает только локально загруженные исходники');
  const inputPath = storage.localPathFromUrl('uploads',sourceUrl);
  if (!existsSync(inputPath)) throw new Error('Исходный файл исчез из uploads');
  if (isCancelRequested(job.id)) throw new JobCancelledError();

  db.prepare(`UPDATE processing_jobs SET encoder_name=?,encoder_kind=?,fallback_used=0,technical_error='',cancel_requested=0 WHERE id=?`)
    .run(selectedEncoder.id, selectedEncoder.kind, job.id);
  addJobEvent(job.id, video.id, 'started', 'probe', 1, `${workerId} · ${selectedEncoder.label}`);

  updateJob(job.id, 'probe', 1);
  const info = await probe(inputPath);
  db.prepare('UPDATE videos SET source_width=?,source_height=?,duration_seconds=?,updated_at=? WHERE id=?')
    .run(info.width, info.height, Math.round(info.duration), now(), video.id);

  const videoDir = storage.localPath('transcoded',video.id);
  rmSync(videoDir, { recursive: true, force: true });
  mkdirSync(videoDir, { recursive: true });
  db.prepare('DELETE FROM video_variants WHERE video_id=?').run(video.id);

  updateJob(job.id, 'thumbnails', 4);
  await generateThumbnailCandidates(video, inputPath, info, videoDir);
  addJobEvent(job.id, video.id, 'thumbnails', 'thumbnails', 4, 'Кадры для выбора обложки подготовлены');

  const variants = selectPresets(info);
  let encoder = selectedEncoder;
  let fallbackUsed = false;

  for (let i = 0; i < variants.length; i++) {
    if (isCancelRequested(job.id)) throw new JobCancelledError();
    try {
      await transcodeVariant(job, inputPath, info, variants[i], i, variants.length, encoder);
    } catch (error) {
      if (error instanceof JobCancelledError) throw error;
      if (encoder.kind !== 'gpu') throw error;

      const technical = error instanceof FFmpegError ? error.technical : String(error);
      addJobEvent(job.id, video.id, 'encoder_fallback', `transcode-${variants[i].quality}p`, normalizeProgress((i / variants.length) * 100), `${encoder.label} не справился. Fallback → CPU · x264\n${technical.slice(-1600)}`);
      console.warn(`[transcoder] ${encoder.label} failed for ${video.id}; fallback to libx264`);
      fallbackUsed = true;
      encoder = CPU_ENCODER;
      db.prepare(`UPDATE processing_jobs SET encoder_name=?,encoder_kind='cpu',fallback_used=1,technical_error=? WHERE id=?`)
        .run(CPU_ENCODER.id, technical.slice(-8000), job.id);

      await withCpuFallbackSlot(() => transcodeVariant(job, inputPath, info, variants[i], i, variants.length, CPU_ENCODER));
    }
  }

  if (isCancelRequested(job.id)) throw new JobCancelledError();
  updateJob(job.id, 'packaging', 98);
  createMaster(video.id, info, variants);
  const masterUrl = storage.publicUrl('transcoded',video.id,'master.m3u8');
  const finished = now();
  const moderation = db.prepare('SELECT moderation_state FROM videos WHERE id=?').get(video.id) as any;
  const moderationState = String(moderation?.moderation_state || 'active');
  const finalStatus = moderationState === 'removed' ? 'blocked' : 'published';
  db.prepare(`UPDATE videos SET video_url=?,hls_master_url=?,status=?,processing_stage='ready',processing_progress=100,processing_error=NULL,published_at=?,updated_at=? WHERE id=?`)
    .run(masterUrl, masterUrl, finalStatus, finished, finished, video.id);
  db.prepare(`UPDATE processing_jobs SET status='completed',stage='ready',progress=100,worker_id=?,completed_at=?,error=NULL,cancel_requested=0,fallback_used=? WHERE id=?`)
    .run(workerId, finished, fallbackUsed ? 1 : 0, job.id);
  addJobEvent(job.id, video.id, 'completed', 'ready', 100, `Готово · ${fallbackUsed ? 'CPU fallback' : selectedEncoder.label}`);

  if (moderationState === 'active') {
    notify(video.creator_id, 'video_ready', `Видео «${video.title}» обработано и доступно в нескольких качествах.`, { targetType: 'video', targetId: video.id });
    const creator = db.prepare('SELECT username,display_name FROM users WHERE id=?').get(video.creator_id) as any;
    const followers = db.prepare('SELECT follower_id FROM follows WHERE creator_id=?').all(video.creator_id) as Array<{ follower_id: string }>;
    for (const follower of followers) {
      const author = creator ? `${creator.display_name} (@${creator.username})` : 'Автор';
      notify(follower.follower_id, 'new_video', `${author} выпустил «${video.title}».`, { actorId: video.creator_id, targetType: 'video', targetId: video.id });
    }
  }
}

function claimNext(workerId: string, lastCreatorId: string | null): Job | null {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare(`
      SELECT pj.id,pj.video_id,pj.creator_id,pj.attempts
      FROM processing_jobs pj
      WHERE pj.status='queued' AND pj.cancel_requested=0
      ORDER BY
        (SELECT COUNT(*) FROM processing_jobs active WHERE active.creator_id=pj.creator_id AND active.status='processing') ASC,
        CASE WHEN ? IS NOT NULL AND pj.creator_id=? THEN 1 ELSE 0 END ASC,
        pj.priority DESC,
        pj.queued_at ASC
      LIMIT 1
    `).get(lastCreatorId, lastCreatorId) as any;
    if (!row) { db.exec('COMMIT'); return null; }
    const changed = db.prepare(`UPDATE processing_jobs SET status='processing',stage='starting',progress=0,attempts=attempts+1,worker_id=?,started_at=?,completed_at=NULL,error=NULL,technical_error='' WHERE id=? AND status='queued'`)
      .run(workerId, now(), row.id) as any;
    db.exec('COMMIT');
    return Number(changed.changes || 0) === 1 ? row as Job : null;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function markCancelled(job: Job) {
  const stamp = now();
  const video = db.prepare('SELECT moderation_state FROM videos WHERE id=?').get(job.video_id) as any;
  const finalStatus = String(video?.moderation_state || 'active') === 'removed' ? 'blocked' : 'published';
  db.prepare(`UPDATE processing_jobs SET status='cancelled',stage='cancelled',cancel_requested=0,worker_id=NULL,completed_at=?,error=NULL WHERE id=?`)
    .run(stamp, job.id);
  db.prepare(`UPDATE videos SET video_url=original_video_url,status=?,processing_stage='cancelled',processing_error=NULL,updated_at=? WHERE id=?`)
    .run(finalStatus, stamp, job.video_id);
  addJobEvent(job.id, job.video_id, 'cancelled', 'cancelled', 0, 'Обработка отменена; исходник сохранён');
}

async function workerLoop(index: number) {
  const workerId = `local-${process.pid}-${index}`;
  let lastCreatorId: string | null = null;
  while (true) {
    let job: Job | null = null;
    try {
      job = claimNext(workerId, lastCreatorId);
    } catch (error) {
      console.error(`[transcoder] Worker ${workerId} не смог взять задачу из очереди:`, error);
      await new Promise(resolvePromise => setTimeout(resolvePromise, 1500));
      continue;
    }
    if (!job) {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 1200));
      continue;
    }
    lastCreatorId = job.creator_id;
    try {
      await processJob(job, workerId);
    } catch (error: any) {
      if (error instanceof JobCancelledError || isCancelRequested(job.id)) {
        markCancelled(job);
        continue;
      }

      const technical = error instanceof FFmpegError ? error.technical : String(error?.stack || error?.message || error).slice(-8000);
      const friendly = error?.code === 'ENOENT'
        ? 'FFmpeg/FFprobe не найден. Установи FFmpeg или укажи FFMPEG_PATH и FFPROBE_PATH.'
        : error instanceof FFmpegError
          ? `${error.encoder}: обработка не завершилась. Технические подробности доступны в Studio.`
          : String(error?.message || error).slice(0, 800);

      db.prepare(`UPDATE processing_jobs SET status='failed',stage='failed',error=?,technical_error=?,completed_at=?,cancel_requested=0 WHERE id=?`)
        .run(friendly, technical, now(), job.id);
      addJobEvent(job.id, job.video_id, 'failed', 'failed', 0, `${friendly}\n${technical.slice(-1800)}`);
      const video = db.prepare('SELECT creator_id,title,original_video_url,moderation_state FROM videos WHERE id=?').get(job.video_id) as any;
      if (video) {
        const finalStatus = String(video.moderation_state || 'active') === 'removed' ? 'blocked' : 'published';
        db.prepare(`UPDATE videos SET video_url=original_video_url,status=?,processing_stage='source-only',processing_progress=100,processing_error=?,updated_at=? WHERE id=?`)
          .run(finalStatus, friendly, now(), job.video_id);
        notify(video.creator_id, 'processing_warning', `«${video.title}» опубликовано в исходном качестве: ${friendly}`, { targetType: 'video', targetId: job.video_id });
      }
    }
  }
}

export function getTranscoderRuntimeInfo() {
  return {
    ready: transcoderReady,
    encoderId: selectedEncoder.id,
    encoderLabel: selectedEncoder.label,
    encoderKind: selectedEncoder.kind,
    workers: effectiveWorkers,
    requestedEncoder,
    requestedWorkers
  };
}

export async function startTranscodeWorkers() {
  db.prepare(`UPDATE processing_jobs SET status='queued',stage='queued',progress=0,worker_id=NULL,started_at=NULL,cancel_requested=0 WHERE status='processing'`).run();
  selectedEncoder = await detectEncoder();
  effectiveWorkers = workerCountFor(selectedEncoder);
  transcoderReady = true;
  console.log(`Video encoder: ${selectedEncoder.label} (${selectedEncoder.id})`);
  console.log(`Transcode workers: ${effectiveWorkers}${selectedEncoder.kind === 'gpu' ? ' (GPU mode)' : ' (CPU mode)'}`);
  for (let i = 1; i <= effectiveWorkers; i++) void workerLoop(i);
  return { workers: effectiveWorkers, encoder: selectedEncoder };
}
