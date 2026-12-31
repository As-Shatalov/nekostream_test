import type { DatabaseSync } from 'node:sqlite';

/** Synchronous SQLite transaction. Never await inside work. */
export function inTransaction<T>(db:DatabaseSync,mode:'read'|'write',work:()=>T):T {
  db.exec(mode==='write'?'BEGIN IMMEDIATE':'BEGIN');
  try {
    const result=work();
    db.exec('COMMIT');
    return result;
  }catch(error){db.exec('ROLLBACK');throw error;}
}
