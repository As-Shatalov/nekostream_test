import type { DatabaseSync } from 'node:sqlite';
import type { AccountRepository, AccountRow, NewAccount } from './types.ts';

/** SQL adapter; the service depends on the asynchronous repository contract, not SQLite. */
export function createAccountRepository(db:DatabaseSync):AccountRepository {
  return {
    async findById(id:string) {
      return (db.prepare('SELECT * FROM users WHERE id=?').get(id) as AccountRow|undefined) ?? null;
    },
    async findByEmail(email:string) {
      return (db.prepare('SELECT * FROM users WHERE email=?').get(email) as AccountRow|undefined) ?? null;
    },
    async insert(account:NewAccount) {
      db.prepare('INSERT INTO users (id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)')
        .run(account.id,account.email,account.username,account.display_name,account.password_hash,account.created_at);
    }
  };
}
