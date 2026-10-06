import 'dotenv/config';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { db, now, notify, uid } from './db.ts';

const uploadsDir = resolve('./data/uploads');
const mediaDir = resolve('./data/transcoded');
mkdirSync(mediaDir, { recursive: true });

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const configuredWorkers = Math.max(1, Math.min(4, Number(process.env.TRANSCODE_WORKERS || 1)));

type Probe = { width: number; height: number; duration: number; fps: number };
type Job = { id: string; video_id: string; creator_id: string; attempts: number };

type VariantPreset = {
  /** Quality is the target short edge in pixels (360/480/720/1080). */
  quality: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
};

// Conservative H.264 ladder inspired by MediaCMS/PeerTube-style VOD profiles.
// We keep 1080p as the default ceiling for a local single-machine worker.
const presets: VariantPreset[] = [
  { quality: 360, videoBitrateKbps: 650, audioBitrateKbps: 96 },
  { quality: 480, videoBitrateKbps: 1100, audioBitrateKbps: 128 },
  { quality: 720, videoBitrateKbps: 2500, audioBitrateKbps: 128 },
  { quality: 1080, videoBitrateKbps: 4500, audioBitrateKbps: 160 },
  { quality: 1440, videoBitrateKbps: 9000, audioBitrateKbps: 192 },
  { quality: 2160, videoBitrateKbps: 18000, audioBitrateKbps: 192 }
];

const maxTranscodeHeight = Math.max(240, Math.min(2160, Number(process.env.MAX_TRANSCODE_HEIGHT || 1080)));
const segmentSeconds = Math.max(2, Math.min(10, Number(process.env.HLS_SEGMENT_SECONDS || 4)));
const x264Preset = process.env.X264_PRESET || 'veryfast';

function run(command: string, args: string[]) {
  return new Promise<{ stdout: string; stderr: string }>((resolvePromise, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', chunk => { stdout += String(chunk); });
    child.stderr?.on('data', chunk => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolvePromise({ stdout, stderr });
      else reject(new Error(`${command} завершился с кодом ${code}: ${stderr.slice(-1500)}`));
    });
  });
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


function thumbnailNeedsGeneration(video: any) {
  const value = String(video.thumbnail_url || '').trim();
  if (!value || value === '/video-placeholder.svg' || value.startsWith('https://picsum.photos/')) return true;

  if (value.startsWith('/uploads/')) {
    return !existsSync(join(uploadsDir, basename(value)));
  }

  if (value.startsWith(`/media/${video.id}/`)) {
    return !existsSync(join(mediaDir, video.id, basename(value)));
  }

  // User-provided remote thumbnails are preserved. The client has its own
  // local fallback if that remote host later becomes unavailable.
  return false;
}

async function ensureVideoPoster(video: any, inputPath: string, probeInfo: Probe, videoDir: string) {
  if (!thumbnailNeedsGeneration(video)) return;

  const posterPath = join(videoDir, 'poster.jpg');
  const seekSeconds = probeInfo.duration > 2
    ? Math.min(Math.max(1, probeInfo.duration * 0.1), probeInfo.duration - 0.25)
    : 0;

  try {
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error',
      '-ss', seekSeconds.toFixed(3),
      '-i', inputPath,
      '-map', '0:v:0',
      '-frames:v', '1',
      '-an', '-sn', '-dn',
      '-q:v', '3',
      '-y', posterPath
    ]);

    if (!existsSync(posterPath)) throw new Error('FFmpeg не создал poster.jpg');

    db.prepare('UPDATE videos SET thumbnail_url=?,updated_at=? WHERE id=?')
      .run(`/media/${video.id}/poster.jpg`, now(), video.id);
  } catch (error) {
    // A poster is useful UX, but it must not make an otherwise valid video fail
    // transcoding. The frontend will use /video-placeholder.svg as a fallback.
    console.warn(`[transcoder] Не удалось создать обложку для video ${video.id}:`, error);
  }
}

function normalizeProgress(value: unknown, fallback = 0) {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return Math.max(0, Math.min(100, Math.round(fallback)));
  return Math.max(0, Math.min(100, Math.round(numeric)));
}

function updateJob(jobId: string, stage: string, progress: number, error: string | null = null) {
  // Progress is telemetry. A malformed FFmpeg progress line must never be able to
  // crash the API process. Reuse the last persisted value when input is NaN/Infinity.
  try {
    const current = db.prepare('SELECT video_id,progress FROM processing_jobs WHERE id=?').get(jobId) as any;
    if (!current) return;
    const safeProgress = normalizeProgress(progress, Number(current.progress) || 0);
    db.prepare('UPDATE processing_jobs SET stage=?,progress=?,error=? WHERE id=?')
      .run(stage, safeProgress, error, jobId);
    db.prepare('UPDATE videos SET processing_stage=?,processing_progress=?,processing_error=?,updated_at=? WHERE id=?')
      .run(stage, safeProgress, error, now(), current.video_id);
  } catch (dbError) {
    console.error(`[transcoder] Не удалось обновить прогресс job ${jobId}:`, dbError);
  }
}

function variantGeometry(probeInfo: Probe, preset: VariantPreset) {
  const portrait = probeInfo.height > probeInfo.width;
  const shortEdge = Math.min(probeInfo.width, probeInfo.height);
  const quality = Math.min(preset.quality, shortEdge);

  // Borrow the proven PeerTube/Owncast pattern: fix one axis and use -2 for
  // the other one. FFmpeg then preserves DAR and guarantees an even dimension.
  // Do NOT combine -2 with force_original_aspect_ratio=decrease: on some inputs
  // that combination can resolve to odd widths such as 853x480.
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
  // HLS BANDWIDTH should be an upper-ish bound, not only the nominal video bitrate.
  // Leave room for AAC and muxing overhead.
  return Math.round((preset.videoBitrateKbps * 1.12 + preset.audioBitrateKbps + 32) * 1000);
}

function createMaster(videoId: string, probeInfo: Probe, variants: VariantPreset[]) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-INDEPENDENT-SEGMENTS'];
  for (const preset of variants) {
    const geometry = variantGeometry(probeInfo, preset);
    lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${variantBandwidth(preset)},RESOLUTION=${geometry.width}x${geometry.height},NAME="${geometry.quality}p"`);
    lines.push(`${geometry.quality}p/index.m3u8`);
  }
  const dir = join(mediaDir, videoId);
  writeFileSync(join(dir, 'master.m3u8'), `${lines.join('\n')}\n`, 'utf8');
}

async function transcodeVariant(job: Job, inputPath: string, probeInfo: Probe, preset: VariantPreset, index: number, total: number) {
  const geometry = variantGeometry(probeInfo, preset);
  const variantDir = join(mediaDir, job.video_id, `${geometry.quality}p`);
  mkdirSync(variantDir, { recursive: true });
  const playlist = join(variantDir, 'index.m3u8');
  const segment = join(variantDir, 'seg_%05d.ts');
  const stage = `transcode-${geometry.quality}p`;
  updateJob(job.id, stage, Math.round(index / total * 100));

  const gop = Math.max(1, Math.round(probeInfo.fps * segmentSeconds));
  const maxRate = Math.round(preset.videoBitrateKbps * 1.5);
  const bufferSize = Math.round(preset.videoBitrateKbps * 1.5);

  await new Promise<void>((resolvePromise, reject) => {
    const args = [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', inputPath,

      // Be explicit about stream selection. "?" makes audio optional for silent videos.
      '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1',

      '-vf', geometry.scale,
      '-c:v', 'libx264', '-preset', x264Preset, '-profile:v', 'main', '-pix_fmt', 'yuv420p',

      // MediaCMS-style constrained VBR: a stable target with headroom for complex scenes.
      '-b:v', `${preset.videoBitrateKbps}k`,
      '-maxrate', `${maxRate}k`,
      '-bufsize', `${bufferSize}k`,

      // Align GOP/keyframes to HLS segment boundaries (same idea used by Owncast).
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
    let stderr = '';
    let buffer = '';
    child.stderr?.on('data', chunk => { stderr += String(chunk); });
    child.stdout?.on('data', chunk => {
      buffer += String(chunk);
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const [key, value] = line.split('=', 2);
        if (key === 'out_time_us') {
          const micros = Number(value);
          if (!Number.isFinite(micros) || micros < 0 || !Number.isFinite(probeInfo.duration) || probeInfo.duration <= 0) continue;
          const seconds = micros / 1_000_000;
          const ratio = seconds / probeInfo.duration;
          if (!Number.isFinite(ratio)) continue;
          const local = Math.max(0, Math.min(1, ratio));
          updateJob(job.id, stage, ((index + local) / total) * 100);
        }
      }
    });
    child.on('error', reject);
    child.on('close', code => code === 0
      ? resolvePromise()
      : reject(new Error(`FFmpeg ${geometry.quality}p завершился с кодом ${code}: ${stderr.slice(-2200)}`)));
  });

  db.prepare(`
    INSERT INTO video_variants (id,video_id,height,width,bitrate,url,codec,created_at)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(video_id,height) DO UPDATE SET width=excluded.width,bitrate=excluded.bitrate,url=excluded.url,codec=excluded.codec,created_at=excluded.created_at
  `).run(
    uid(),
    job.video_id,
    geometry.height,
    geometry.width,
    variantBandwidth(preset),
    `/media/${job.video_id}/${geometry.quality}p/index.m3u8`,
    'h264',
    now()
  );
}

function selectPresets(probeInfo: Probe) {
  const sourceShortEdge = Math.min(probeInfo.width, probeInfo.height);
  const ceiling = Math.min(sourceShortEdge, maxTranscodeHeight);
  const allowed = presets.filter(p => p.quality <= ceiling);
  if (allowed.length) return allowed;

  // Very small sources still get one stream, without upscaling.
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
  const inputPath = join(uploadsDir, basename(sourceUrl));
  if (!existsSync(inputPath)) throw new Error('Исходный файл исчез из uploads');

  updateJob(job.id, 'probe', 1);
  const info = await probe(inputPath);
  db.prepare('UPDATE videos SET source_width=?,source_height=?,duration_seconds=?,updated_at=? WHERE id=?')
    .run(info.width, info.height, Math.round(info.duration), now(), video.id);

  const videoDir = join(mediaDir, video.id);
  rmSync(videoDir, { recursive: true, force: true });
  mkdirSync(videoDir, { recursive: true });
  db.prepare('DELETE FROM video_variants WHERE video_id=?').run(video.id);

  await ensureVideoPoster(video, inputPath, info, videoDir);

  const variants = selectPresets(info);
  for (let i = 0; i < variants.length; i++) await transcodeVariant(job, inputPath, info, variants[i], i, variants.length);

  updateJob(job.id, 'packaging', 98);
  createMaster(video.id, info, variants);
  const masterUrl = `/media/${video.id}/master.m3u8`;
  const finished = now();
  const moderation = db.prepare('SELECT moderation_state FROM videos WHERE id=?').get(video.id) as any;
  const moderationState = String(moderation?.moderation_state || 'active');
  const finalStatus = moderationState === 'removed' ? 'blocked' : 'published';
  db.prepare(`UPDATE videos SET video_url=?,hls_master_url=?,status=?,processing_stage='ready',processing_progress=100,processing_error=NULL,published_at=?,updated_at=? WHERE id=?`)
    .run(masterUrl, masterUrl, finalStatus, finished, finished, video.id);
  db.prepare(`UPDATE processing_jobs SET status='completed',stage='ready',progress=100,worker_id=?,completed_at=?,error=NULL WHERE id=?`)
    .run(workerId, finished, job.id);

  // Restricted/removed videos finish processing quietly but are not announced as public releases.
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
      WHERE pj.status='queued'
      ORDER BY
        (SELECT COUNT(*) FROM processing_jobs active WHERE active.creator_id=pj.creator_id AND active.status='processing') ASC,
        CASE WHEN ? IS NOT NULL AND pj.creator_id=? THEN 1 ELSE 0 END ASC,
        pj.priority DESC,
        pj.queued_at ASC
      LIMIT 1
    `).get(lastCreatorId, lastCreatorId) as any;
    if (!row) { db.exec('COMMIT'); return null; }
    const changed = db.prepare(`UPDATE processing_jobs SET status='processing',stage='starting',progress=0,attempts=attempts+1,worker_id=?,started_at=? WHERE id=? AND status='queued'`)
      .run(workerId, now(), row.id) as any;
    db.exec('COMMIT');
    return Number(changed.changes || 0) === 1 ? row as Job : null;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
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
      const message = error?.code === 'ENOENT'
        ? 'FFmpeg/FFprobe не найден. Установи FFmpeg или укажи FFMPEG_PATH и FFPROBE_PATH.'
        : String(error?.message || error).slice(0, 1800);
      db.prepare(`UPDATE processing_jobs SET status='failed',stage='failed',error=?,completed_at=? WHERE id=?`).run(message, now(), job.id);
      const video = db.prepare('SELECT creator_id,title,original_video_url FROM videos WHERE id=?').get(job.video_id) as any;
      // Graceful local fallback: keep the source watchable instead of losing the upload.
      if (video) {
        db.prepare(`UPDATE videos SET video_url=original_video_url,status='published',processing_stage='source-only',processing_progress=100,processing_error=?,updated_at=? WHERE id=?`)
          .run(message, now(), job.video_id);
        notify(video.creator_id, 'processing_warning', `«${video.title}» опубликовано в исходном качестве: ${message}`, { targetType: 'video', targetId: job.video_id });
      }
    }
  }
}

export function startTranscodeWorkers() {
  // Recover jobs left in processing after a crash/restart.
  db.prepare(`UPDATE processing_jobs SET status='queued',stage='queued',progress=0,worker_id=NULL,started_at=NULL WHERE status='processing'`).run();
  for (let i = 1; i <= configuredWorkers; i++) void workerLoop(i);
  return configuredWorkers;
}
