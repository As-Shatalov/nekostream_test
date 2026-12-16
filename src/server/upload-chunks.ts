import { statSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { withUploadSessionLock } from './upload-session-lock.ts';

export type ChunkSession = {
  id: string;
  status: string;
  file_size: number;
  received_bytes: number;
  temp_name: string;
};

export class ChunkUploadError extends Error {
  readonly status: number;
  readonly expectedOffset?: number;
  constructor(status: number, message: string, expectedOffset?: number) {
    super(message);
    this.name = 'ChunkUploadError';
    this.status = status;
    this.expectedOffset = expectedOffset;
  }
}

export type ChunkUploadResult<T extends ChunkSession> =
  | { kind: 'completed'; session: T }
  | { kind: 'stored'; id: string; receivedBytes: number; fileSize: number; complete: boolean };

export type ChunkUploadOptions<T extends ChunkSession> = {
  sessionId: string;
  offset: number;
  chunk: Buffer;
  maxChunkBytes: number;
  loadSession: () => T | null;
  filePath: (session: T) => string;
  saveProgress: (receivedBytes: number) => void;
  // Test seam for partial writes and transport failures.
  append?: (filePath: string, data: Buffer) => Promise<void>;
};

function sizeOnDisk(path: string): number {
  try {
    return statSync(path).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ChunkUploadError(409, 'Временный файл загрузки отсутствует. Начни загрузку заново.');
    }
    throw error;
  }
}

/**
 * Atomically validates the next offset, appends one chunk, and persists the
 * actual file size for a single Node.js process. Retry can resume from the
 * on-disk prefix even after a partially completed failed append.
 */
export async function storeUploadChunk<T extends ChunkSession>(options: ChunkUploadOptions<T>): Promise<ChunkUploadResult<T>> {
  return withUploadSessionLock(options.sessionId, async () => {
    // Fetch after acquiring the lock: an earlier request may have finished.
    const session = options.loadSession();
    if (!session) throw new ChunkUploadError(404, 'Сессия загрузки не найдена');
    if (session.status === 'completed') return { kind: 'completed', session };
    if (session.status !== 'uploading') {
      throw new ChunkUploadError(409, `Загрузка находится в состоянии ${session.status}`);
    }

    if (!Number.isSafeInteger(options.offset) || options.offset < 0) {
      throw new ChunkUploadError(400, 'Некорректное смещение чанка');
    }
    const path = options.filePath(session);
    const actualSize = sizeOnDisk(path);
    if (actualSize !== Number(session.received_bytes)) options.saveProgress(actualSize);
    if (actualSize > Number(session.file_size)) {
      throw new ChunkUploadError(409, 'Размер временного файла больше ожидаемого');
    }
    if (options.offset !== actualSize) {
      throw new ChunkUploadError(409, 'Смещение устарело', actualSize);
    }
    if (options.chunk.length === 0) throw new ChunkUploadError(400, 'Пустой чанк');
    if (options.chunk.length > options.maxChunkBytes) throw new ChunkUploadError(413, 'Чанк слишком большой');
    if (actualSize + options.chunk.length > Number(session.file_size)) {
      throw new ChunkUploadError(413, 'Чанк выходит за заявленный размер файла');
    }

    // Preserve the actual progress even when appendFile throws after a partial
    // write. The next request resumes from this exact on-disk offset.
    let writtenSize: number = actualSize;
    try {
      await (options.append ?? appendFile)(path, options.chunk);
    } finally {
      writtenSize = sizeOnDisk(path);
      options.saveProgress(writtenSize);
    }
    if (writtenSize !== actualSize + options.chunk.length) {
      throw new ChunkUploadError(409, 'Длина сохранённого чанка не совпадает с ожидаемой', writtenSize);
    }
    return {
      kind: 'stored',
      id: session.id,
      receivedBytes: writtenSize,
      fileSize: Number(session.file_size),
      complete: writtenSize === Number(session.file_size)
    };
  });
}
