import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { cleanText } from '../../http/helpers.ts';

export function createBugEvents({db,uid,now}:Pick<RouteDependencies,'db'|'uid'|'now'>) {
function bugEvents(bugId: string) {
  return db.prepare(`
    SELECT e.*,u.display_name actor_name,u.username actor_username
    FROM bug_report_events e
    LEFT JOIN users u ON u.id=e.actor_id
    WHERE e.bug_report_id=?
    ORDER BY e.created_at ASC
  `).all(bugId);
}

function addBugEvent(options: {
  bugId: string;
  actorId?: string | null;
  eventType: string;
  fromStatus?: string;
  toStatus?: string;
  message?: string;
  createdAt?: string;
}) {
  db.prepare(`INSERT INTO bug_report_events (id,bug_report_id,actor_id,event_type,from_status,to_status,message,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(uid(), options.bugId, options.actorId || null, options.eventType, options.fromStatus || '', options.toStatus || '', cleanText(options.message || '', 4000), options.createdAt || now());
}
return {bugEvents,addBugEvent};
}
