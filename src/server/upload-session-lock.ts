/**
 * Serializes operations on one upload session within this Node.js process.
 * Different sessions are independent and may run concurrently.
 * Production with multiple API instances requires a shared/distributed lock.
 */
const sessionTails = new Map<string, Promise<void>>();

export async function withUploadSessionLock<T>(sessionId: string, work: () => Promise<T> | T): Promise<T> {
  const previous = sessionTails.get(sessionId);
  let release!: () => void;
  const tail = new Promise<void>(resolve => { release = resolve; });
  sessionTails.set(sessionId, tail);

  try {
    if (previous) await previous;
    return await work();
  } finally {
    if (sessionTails.get(sessionId) === tail) sessionTails.delete(sessionId);
    release();
  }
}
