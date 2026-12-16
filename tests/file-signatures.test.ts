import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { looksLikeImage, looksLikeImageBuffer, looksLikeVideo, readFileSignature } from '../src/server/file-signatures.ts';

function temporaryFile(contents: Buffer, run: (path: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'nekostream-signatures-'));
  const path = join(directory, 'upload.bin');
  try {
    writeFileSync(path, contents);
    run(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('reads exactly 16 bytes from a longer file without including the rest', () => {
  temporaryFile(Buffer.from('0123456789abcdefEXTRA BYTES'), path => {
    assert.equal(readFileSignature(path).toString('ascii'), '0123456789abcdef');
  });
});

test('handles short and empty files without inventing padding', () => {
  temporaryFile(Buffer.from('abc'), path => {
    assert.equal(readFileSignature(path).toString('ascii'), 'abc');
    assert.equal(readFileSignature(path).length, 3);
    assert.equal(looksLikeVideo(path), false);
    assert.equal(looksLikeImage(path), false);
  });
  temporaryFile(Buffer.alloc(0), path => {
    assert.equal(readFileSignature(path).length, 0);
    assert.equal(looksLikeVideo(path), false);
    assert.equal(looksLikeImage(path), false);
  });
});

test('recognizes MP4, WebM and HLS as before', () => {
  for (const header of [
    Buffer.from('0000ftypisom'),
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x86]),
    Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\n')
  ]) {
    temporaryFile(header, path => assert.equal(looksLikeVideo(path), true));
  }
});

test('rejects unknown video signatures', () => {
  for (const header of [Buffer.from('not a video'), Buffer.from('RIFFxxxxAVI ')]) {
    temporaryFile(header, path => assert.equal(looksLikeVideo(path), false));
  }
});

test('recognizes PNG, JPEG and WebP from disk and memory', () => {
  for (const header of [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from('RIFF1234WEBPVP8 ')
  ]) {
    temporaryFile(header, path => assert.equal(looksLikeImage(path), true));
    assert.equal(looksLikeImageBuffer(header), true);
  }
});

test('rejects unknown image signatures', () => {
  const header = Buffer.from('not an image');
  temporaryFile(header, path => assert.equal(looksLikeImage(path), false));
  assert.equal(looksLikeImageBuffer(header), false);
});

test('large sparse upload still reads at most 16 bytes, regardless of file size', () => {
  const size = process.platform === 'win32' ? 8 * 1024 * 1024 : 1024 * 1024 * 1024;
  temporaryFile(Buffer.from('0000ftypisom0000'), path => {
    truncateSync(path, size);
    assert.equal(statSync(path).size, size);
    assert.equal(readFileSignature(path).length, 16);
    assert.equal(looksLikeVideo(path), true);
  });
});

test('missing files throw an error rather than being accepted as media', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nekostream-signatures-'));
  try {
    assert.throws(() => readFileSignature(join(directory, 'missing.mp4')), { code: 'ENOENT' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
