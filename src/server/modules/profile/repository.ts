import type { DatabaseSync } from 'node:sqlite';
import type { AccountRow } from '../auth/types.ts';
import type { ProfileRepository, ProfileImages } from './types.ts';

export function createProfileRepository(db:DatabaseSync):ProfileRepository {
  return {
    async update(userId,fields) {
      // Read the previous media and update the row together. No await inside
      // the SQLite transaction; the caller performs media cleanup after commit.
      db.exec('BEGIN IMMEDIATE');
      try {
        const previous=(db.prepare('SELECT avatar_url,banner_url FROM users WHERE id=?').get(userId) as ProfileImages|undefined)??null;
        db.prepare('UPDATE users SET display_name=?,bio=?,avatar_url=?,banner_url=?,comment_name_mode=? WHERE id=?')
          .run(fields.display_name,fields.bio,fields.avatar_url,fields.banner_url,fields.comment_name_mode,userId);
        const account=(db.prepare('SELECT * FROM users WHERE id=?').get(userId) as AccountRow|undefined)??null;
        db.exec('COMMIT');
        return {previous,account};
      }catch(error){db.exec('ROLLBACK');throw error;}
    }
  };
}
