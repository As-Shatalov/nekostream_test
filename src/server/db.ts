import { createAccountRepository } from './modules/auth/repository.ts';
import { openDatabase } from './database/connection.ts';
import { initializeSchema } from './database/migrations.ts';
import { createTagRepository } from './database/tags.ts';
import { createNotificationRepository } from './database/notifications.ts';
import { createDatabaseSeeder } from './database/seed.ts';

export { now, uid, slugify } from './database/values.ts';
export { publicUser } from './database/users.ts';

// Compatibility facade: existing scripts, auth, workers and routes share one connection.
export const db = openDatabase();
export const accounts = createAccountRepository(db);
const tags = createTagRepository(db);
export const { ensureTag, setVideoTags, getVideoTags } = tags;
export const { notify } = createNotificationRepository(db);
export const { seedIfEmpty } = createDatabaseSeeder(db,tags);

try {
  initializeSchema(db);
  seedIfEmpty();
} catch(error) {
  db.close();
  throw error;
}
