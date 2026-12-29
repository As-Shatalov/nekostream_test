import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export function databasePath(env:NodeJS.ProcessEnv=process.env) {
  return resolve(env.DATABASE_FILE || './data/nekostream.db');
}

export function openDatabase(file=databasePath()) {
  if(file!==':memory:') mkdirSync(dirname(resolve(file)),{recursive:true});
  const db=new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    return db;
  } catch(error) {
    db.close();
    throw error;
  }
}
