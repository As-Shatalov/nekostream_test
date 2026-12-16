import { closeSync, openSync, readSync } from 'node:fs';

// A container's magic bytes are at the beginning of the file. Do not read the
// entire upload: videos can be gigabytes in size.
const SIGNATURE_BYTES = 16;

/** Read at most 16 bytes of an uploaded file and always close its descriptor. */
export function readFileSignature(path: string): Buffer {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(SIGNATURE_BYTES);
    const bytesRead = readSync(fd, head, 0, SIGNATURE_BYTES, 0);
    return head.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

/** Lightweight container check. FFprobe still validates the actual media later. */
export function looksLikeVideo(path: string): boolean {
  const head = readFileSignature(path);
  const ascii = head.toString('ascii');
  const mp4 = ascii.slice(4, 8) === 'ftyp';
  const webm = head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
  const hls = head.toString('utf8').includes('#EXTM3U');
  return mp4 || webm || hls;
}

/** JPEG/PNG/WebP checks shared by images stored on disk and uploaded buffers. */
export function looksLikeImageBuffer(buffer: Buffer): boolean {
  const head = buffer.subarray(0, SIGNATURE_BYTES);
  const png = head.length >= 8 && head[0] === 0x89 && head.toString('ascii', 1, 4) === 'PNG';
  const jpg = head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const webp = head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP';
  return png || jpg || webp;
}

export function looksLikeImage(path: string): boolean {
  return looksLikeImageBuffer(readFileSignature(path));
}
