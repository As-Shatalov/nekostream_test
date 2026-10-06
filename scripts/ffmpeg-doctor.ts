import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';

type EncoderCandidate = { id: string; label: string; args: string[] };

function run(bin: string, args: string[], label: string) {
  const result = spawnSync(bin, args, {
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    timeout: 20_000
  });

  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${label}: код ${result.status}\n${String(result.stderr || '').slice(-2500)}`);
  return `${result.stdout || ''}${result.stderr || ''}`;
}

function assertIncludes(haystack: string, needle: string, label: string) {
  if (!haystack.includes(needle)) throw new Error(`${label}: не найден ${needle}`);
}

function testEncoder(candidate: EncoderCandidate) {
  try {
    run(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=0.7',
      '-an', '-vf', 'format=yuv420p',
      ...candidate.args,
      '-frames:v', '15', '-f', 'null', '-'
    ], `Тест ${candidate.label}`);
    return true;
  } catch (error) {
    console.log(`  ✕ ${candidate.label}: найден в FFmpeg, но реальный encode не стартовал`);
    console.log(`    ${String(error).split('\n')[0]}`);
    return false;
  }
}

console.log('NekoStream FFmpeg doctor');
console.log('------------------------');

const ffmpegVersion = run(ffmpeg, ['-version'], 'FFmpeg');
const ffprobeVersion = run(ffprobe, ['-version'], 'FFprobe');
console.log(`✓ ${ffmpegVersion.split(/\r?\n/)[0]}`);
console.log(`✓ ${ffprobeVersion.split(/\r?\n/)[0]}`);

const encoders = run(ffmpeg, ['-hide_banner', '-encoders'], 'Список энкодеров');
assertIncludes(encoders, 'libx264', 'H.264 encoder');
assertIncludes(encoders, ' aac ', 'AAC encoder');
console.log('✓ libx264 доступен');
console.log('✓ AAC доступен');

const candidates: EncoderCandidate[] = [
  { id: 'h264_nvenc', label: 'NVIDIA NVENC', args: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-profile:v', 'high', '-pix_fmt', 'yuv420p'] },
  { id: 'h264_qsv', label: 'Intel Quick Sync', args: ['-c:v', 'h264_qsv', '-preset', 'faster', '-profile:v', 'main', '-pix_fmt', 'nv12'] },
  { id: 'h264_amf', label: 'AMD AMF', args: ['-c:v', 'h264_amf', '-pix_fmt', 'nv12'] }
];

console.log('\nАппаратные энкодеры:');
let recommended = 'libx264';
for (const candidate of candidates) {
  if (!encoders.includes(candidate.id)) {
    console.log(`  · ${candidate.label}: не найден`);
    continue;
  }
  const ok = testEncoder(candidate);
  if (ok) {
    console.log(`  ✓ ${candidate.label}: реальный encode прошёл`);
    if (recommended === 'libx264') recommended = candidate.id;
  }
}

const work = mkdtempSync(join(tmpdir(), 'nekostream-ffmpeg-'));
try {
  const playlist = join(work, 'index.m3u8');
  const segment = join(work, 'seg_%03d.ts');
  run(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=2',
    '-map', '0:v:0', '-map', '1:a:0',
    '-vf', 'scale=-2:480:flags=lanczos,setsar=1',
    '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'main', '-pix_fmt', 'yuv420p',
    '-b:v', '1100k', '-maxrate', '1650k', '-bufsize', '1650k',
    '-g', '120', '-keyint_min', '120', '-sc_threshold', '0',
    '-force_key_frames', 'expr:gte(t,n_forced*4)',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
    '-hls_time', '4', '-hls_list_size', '0', '-hls_playlist_type', 'vod',
    '-hls_flags', 'independent_segments',
    '-hls_segment_filename', segment,
    playlist
  ], 'Тестовый HLS encode');

  const probe = run(ffprobe, [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,pix_fmt,codec_name',
    '-of', 'default=noprint_wrappers=1',
    playlist
  ], 'Проверка HLS результата');

  assertIncludes(probe, 'width=854', 'Ширина тестового 480p');
  assertIncludes(probe, 'height=480', 'Высота тестового 480p');
  console.log('\n✓ тест 1280×720 → 854×480 HLS прошёл');
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nРекомендация NekoStream: VIDEO_ENCODER=auto → ${recommended}`);
console.log(recommended === 'libx264'
  ? 'TRANSCODE_WORKERS=auto даст 1 worker, чтобы не жарить CPU.'
  : 'TRANSCODE_WORKERS=auto даст до 2 параллельных GPU workers. При сбое GPU включится сериализованный CPU fallback.');
console.log('\nFFmpeg готов к работе с NekoStream.');
