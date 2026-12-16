import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { appendFile, readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storeUploadChunk, ChunkUploadError, type ChunkSession } from '../src/server/upload-chunks.ts';
import { withUploadSessionLock } from '../src/server/upload-session-lock.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

function fixture(totalBytes = 10, id = 'upload-1') {
  const directory = mkdtempSync(join(tmpdir(), 'nekostream-chunk-'));
  const path = join(directory, id + '.part');
  writeFileSync(path, Buffer.alloc(0));
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE upload_sessions (id TEXT PRIMARY KEY, status TEXT NOT NULL, file_size INTEGER NOT NULL, received_bytes INTEGER NOT NULL, temp_name TEXT NOT NULL, updated_at TEXT NOT NULL)');
  db.prepare('INSERT INTO upload_sessions VALUES (?,?,?,?,?,?)').run(id, 'uploading', totalBytes, 0, id + '.part', '2026-01-01');
  const row = () => db.prepare('SELECT * FROM upload_sessions WHERE id=?').get(id) as ChunkSession | undefined;
  const progress = (size:number) => db.prepare('UPDATE upload_sessions SET received_bytes=?,updated_at=? WHERE id=?').run(size,'2026-12-16',id);
  const options = (offset: number, chunk: Buffer, append?: (path: string, chunk: Buffer) => Promise<void>) => ({
    sessionId: id,
    offset,
    chunk,
    maxChunkBytes: 8,
    loadSession: () => row() || null,
    filePath: () => path,
    saveProgress: progress,
    ...(append ? { append } : {})
  });
  const clean = () => { db.close(); rmSync(directory, { force: true, recursive: true }); };
  return { id, db, path, row, options, clean };
}

async function checkFailure(work: Promise<unknown>, code: number, expectedOffset?: number) {
  await assert.rejects(work, (err: unknown) => {
    assert.ok(err instanceof ChunkUploadError);
    assert.equal(err.status, code);
    if (expectedOffset !== undefined) assert.equal(err.expectedOffset, expectedOffset);
    return true;
  });
}

test('two simultaneous writes for same offset append only once and report expected offset', async () => {
  const f = fixture(10);
  try {
    const entered = deferred(), release = deferred();
    const appendSlow = async (path:string, chunk:Buffer) => {
      entered.resolve();
      await release.promise;
      await appendFile(path,chunk);
    };
    const first = storeUploadChunk(f.options(0,Buffer.from('abcde'),appendSlow));
    await entered.promise;
    const second = storeUploadChunk(f.options(0,Buffer.from('abcde')));
    release.resolve();
    const accepted = await first;
    assert.equal(accepted.kind,'stored');
    await checkFailure(second,409,5);
    assert.equal((await readFile(f.path)).toString(), 'abcde');
    assert.equal(f.row()?.received_bytes, 5);
  } finally { f.clean(); }
});

test('valid sequential chunks form the exact original bytes', async () => {
  const f=fixture(11);
  try {
    const first=await storeUploadChunk(f.options(0,Buffer.from('hello')));
    assert.equal(first.kind,'stored');
    assert.equal(first.kind==='stored' && first.complete,false);
    const second=await storeUploadChunk(f.options(5,Buffer.from(' world')));
    assert.equal(second.kind==='stored' && second.complete,true);
    assert.equal((await readFile(f.path)).toString(),'hello world');
    assert.equal(f.row()?.received_bytes,11);
  } finally{f.clean();}
});

test('lost response and repeated chunk does not duplicate bytes', async () => {
  const f=fixture(5);
  try {
    await storeUploadChunk(f.options(0,Buffer.from('hello')));
    await checkFailure(storeUploadChunk(f.options(0,Buffer.from('hello'))),409,5);
    assert.equal((await readFile(f.path)).toString(),'hello');
  } finally{f.clean();}
});

test('partial write failure stores actual progress and retry resumes at that position', async () => {
  const f=fixture(5);
  try {
    const failing = async (path:string, chunk:Buffer) => {
      await appendFile(path,chunk.subarray(0,2));
      throw new Error('simulated I/O failure after 2 bytes');
    };
    await assert.rejects(storeUploadChunk(f.options(0,Buffer.from('hello'),failing)),/simulated I\/O failure/);
    assert.equal(f.row()?.received_bytes,2);
    assert.equal(statSync(f.path).size,2);
    const result=await storeUploadChunk(f.options(2,Buffer.from('llo')));
    assert.equal(result.kind==='stored' && result.complete,true);
    assert.equal((await readFile(f.path)).toString(),'hello');
  } finally{f.clean();}
});

test('stale database position after restart syncs with actual file length', async () => {
  const f=fixture(5);
  try {
    writeFileSync(f.path,'he');
    assert.equal(f.row()?.received_bytes,0);
    await checkFailure(storeUploadChunk(f.options(0,Buffer.from('hello'))),409,2);
    assert.equal(f.row()?.received_bytes,2);
    await storeUploadChunk(f.options(2,Buffer.from('llo')));
    assert.equal((await readFile(f.path)).toString(),'hello');
  } finally{f.clean();}
});

test('other upload sessions proceed while a slow write is in flight', async () => {
  const entered=deferred(), release=deferred();
  const first=withUploadSessionLock('session-a',async()=>{entered.resolve();await release.promise;return 'A';});
  await entered.promise;
  const second=await withUploadSessionLock('session-b',async()=> 'B');
  assert.equal(second,'B');
  release.resolve();
  assert.equal(await first,'A');
});

test('completion waits for the final chunk and later writes see completed status', async () => {
  const f=fixture(5);
  try {
    const entered=deferred(),release=deferred();
    const writing=storeUploadChunk(f.options(0,Buffer.from('hello'),async(path,chunk)=>{
      entered.resolve(); await release.promise;await appendFile(path,chunk);
    }));
    await entered.promise;
    let completionReached=false;
    const finalize=withUploadSessionLock(f.id,async()=>{
      completionReached=true;
      assert.equal(statSync(f.path).size,5);
      f.db.prepare('UPDATE upload_sessions SET status=? WHERE id=?').run('completed',f.id);
    });
    assert.equal(completionReached,false);
    release.resolve();
    await writing;
    await finalize;
    const retry=await storeUploadChunk(f.options(0,Buffer.from('hello')));
    assert.equal(retry.kind,'completed');
    assert.equal((await readFile(f.path)).toString(),'hello');
  } finally{f.clean();}
});

test('cancellation waits for a chunk, then further writes are rejected', async () => {
  const f=fixture(9);
  try {
    const entered=deferred(),release=deferred();
    const writing=storeUploadChunk(f.options(0,Buffer.from('abcd'),async(path,chunk)=>{
      entered.resolve(); await release.promise;await appendFile(path,chunk);
    }));
    await entered.promise;
    let cancelled=false;
    const cancel=withUploadSessionLock(f.id,async()=>{
      cancelled=true;
      f.db.prepare('UPDATE upload_sessions SET status=? WHERE id=?').run('cancelled',f.id);
      unlinkSync(f.path);
    });
    assert.equal(cancelled,false);
    release.resolve();
    await writing;
    await cancel;
    await checkFailure(storeUploadChunk(f.options(4,Buffer.from('more'))),409);
  } finally{f.clean();}
});

test('rejected operation releases lock to let the next request proceed', async () => {
  const f=fixture(5);
  try {
    await assert.rejects(withUploadSessionLock(f.id, async()=>{throw new Error('boom');}),/boom/);
    const result=await storeUploadChunk(f.options(0,Buffer.from('hello')));
    assert.equal(result.kind,'stored');
    assert.equal(f.row()?.received_bytes,5);
  } finally{f.clean();}
});

test('invalid offset, empty, oversized and over-total chunks do not modify file', async () => {
  const f=fixture(5);
  try {
    await checkFailure(storeUploadChunk(f.options(-1,Buffer.from('abc'))),400);
    await checkFailure(storeUploadChunk(f.options(0.5,Buffer.from('abc'))),400);
    await checkFailure(storeUploadChunk(f.options(0,Buffer.alloc(0))),400);
    await checkFailure(storeUploadChunk(f.options(0,Buffer.from('123456789'))),413);
    await checkFailure(storeUploadChunk(f.options(0,Buffer.from('123456'))),413);
    await checkFailure(storeUploadChunk(f.options(3,Buffer.from('abc'))),409,0);
    assert.equal(statSync(f.path).size,0);
  } finally{f.clean();}
});

test('missing temp file is not silently recreated', async () => {
  const f=fixture(5);
  try {
    unlinkSync(f.path);
    await checkFailure(storeUploadChunk(f.options(0,Buffer.from('hello'))),409);
    assert.equal(f.row()?.received_bytes,0);
  } finally{f.clean();}
});

test('no upload session cannot write anything', async () => {
  const f=fixture(5);
  try {
    f.db.prepare('DELETE FROM upload_sessions WHERE id=?').run(f.id);
    await checkFailure(storeUploadChunk(f.options(0,Buffer.from('hello'))),404);
    assert.equal(statSync(f.path).size,0);
  } finally{f.clean();}
});

test('unexpected externally-added bytes are rejected without further append', async () => {
  const f=fixture(3);
  try {
    writeFileSync(f.path,'already-too-long');
    await checkFailure(storeUploadChunk(f.options(16,Buffer.from('a'))),409);
    assert.equal(f.row()?.received_bytes,16);
    assert.equal((await readFile(f.path)).toString(),'already-too-long');
  } finally{f.clean();}
});
