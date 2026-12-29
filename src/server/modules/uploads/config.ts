import 'dotenv/config';
import { extname } from 'node:path';

export const MAX_VIDEO_UPLOAD_BYTES = Math.max(64 * 1024 * 1024, Number(process.env.MAX_VIDEO_UPLOAD_BYTES || 1024 * 1024 * 1024) || 1024 * 1024 * 1024);
export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
export const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export function safeUploadExtension(file: Express.Multer.File) {
  const original = extname(file.originalname).toLowerCase();
  if (file.fieldname === 'video') {
    if (file.mimetype === 'video/mp4') return '.mp4';
    if (file.mimetype === 'video/webm') return '.webm';
    if (['application/x-mpegURL', 'application/vnd.apple.mpegurl'].includes(file.mimetype)) return '.m3u8';
    if (file.mimetype === 'application/octet-stream' && ['.mp4', '.webm', '.m3u8'].includes(original)) return original;
    return '.bin';
  }
  if (file.mimetype === 'image/png') return '.png';
  if (file.mimetype === 'image/webp') return '.webp';
  return '.jpg';
}

export function safeVideoExtensionFromMetadata(fileName: string, mimeType: string) {
  const original = extname(fileName).toLowerCase();
  if (mimeType === 'video/mp4') return '.mp4';
  if (mimeType === 'video/webm') return '.webm';
  if (['application/x-mpegURL', 'application/vnd.apple.mpegurl'].includes(mimeType)) return '.m3u8';
  if (mimeType === 'application/octet-stream' && ['.mp4', '.webm', '.m3u8'].includes(original)) return original;
  throw new Error('Допустимы MP4, WebM или HLS');
}
