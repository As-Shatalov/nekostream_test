import type { DatabaseSync } from 'node:sqlite';
import { now, uid } from './values.ts';

export function createNotificationRepository(db:DatabaseSync) {
const notify = (userId: string, type: string, message: string, options: { actorId?: string | null; targetType?: string | null; targetId?: string | null; context?: Record<string, unknown> } = {}) => {
  db.prepare(`
    INSERT INTO notifications (id,user_id,type,message,read_at,created_at,actor_id,target_type,target_id,context_json)
    VALUES (?,?,?,?,NULL,?,?,?,?,?)
  `).run(
    uid(), userId, type, message.slice(0, 500), now(),
    options.actorId ?? null, options.targetType ?? null, options.targetId ?? null,
    JSON.stringify(options.context || {})
  );
};
return {notify};
}
