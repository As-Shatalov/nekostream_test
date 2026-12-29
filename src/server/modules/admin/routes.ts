import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';
import { z } from 'zod';
import { normalizeBugClientContext, hydrateBugReport } from '../bugs/context.ts';
import { createBugEvents } from '../bugs/events.ts';

export function registerAdminRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'requireRole'|'now'|'uid'|'audit'|'notify'|'slugify'|'requestTranscodeCancel'>) {
const {db,requireRole,now,uid,audit,notify,slugify,requestTranscodeCancel}=deps;
const {bugEvents,addBugEvent}=createBugEvents({db,uid,now});
// ADMIN
app.get('/api/admin/dashboard', ...requireRole('admin'), (_req, res) => {
  const scalar = (sql: string) => Number((db.prepare(sql).get() as any).c || 0);
  res.json({
    users: scalar('SELECT COUNT(*) c FROM users'),
    videos: scalar('SELECT COUNT(*) c FROM videos'),
    views: scalar('SELECT COALESCE(SUM(views),0) c FROM videos'),
    reports: scalar("SELECT COUNT(*) c FROM reports WHERE status='open'"),
    live: scalar("SELECT COUNT(*) c FROM streams WHERE status='live'"),
    queued: scalar("SELECT COUNT(*) c FROM processing_jobs WHERE status='queued'"),
    processing: scalar("SELECT COUNT(*) c FROM processing_jobs WHERE status='processing'"),
    failed: scalar("SELECT COUNT(*) c FROM processing_jobs WHERE status='failed'"),
    bugs: scalar("SELECT COUNT(*) c FROM bug_reports WHERE status IN ('open','triaged','in_progress')")
  });
});
app.get('/api/admin/users', ...requireRole('admin'), (_req, res) => res.json({ users: db.prepare(`SELECT id,email,username,display_name,avatar_url,role,suspended_until,banned_at,created_at FROM users ORDER BY created_at DESC`).all() }));
app.patch('/api/admin/users/:id/role', ...requireRole('admin'), (req, res) => {
  try {
    const actor = (req as any).user;
    const { role } = z.object({ role: z.enum(['user', 'moderator', 'admin']) }).parse(req.body);
    if (actor.id === routeParam(req, 'id') && role !== 'admin') return res.status(400).json({ error: 'Нельзя снять admin с самого себя через UI' });
    db.prepare('UPDATE users SET role=? WHERE id=?').run(role, routeParam(req, 'id'));
    audit(actor.id, 'admin.role.change', 'user', routeParam(req, 'id'), { role });
    res.json({ ok: true });
  } catch (error) { fail(res, error); }
});
app.patch('/api/admin/users/:id/ban', ...requireRole('admin'), (req, res) => {
  const actor = (req as any).user;
  if (actor.id === routeParam(req, 'id')) return res.status(400).json({ error: 'Самобан — эффектно, но запрещено' });
  const row = db.prepare('SELECT banned_at FROM users WHERE id=?').get(routeParam(req, 'id')) as any;
  const banned = !row?.banned_at;
  db.prepare('UPDATE users SET banned_at=? WHERE id=?').run(banned ? now() : null, routeParam(req, 'id'));
  audit(actor.id, banned ? 'admin.ban' : 'admin.unban', 'user', routeParam(req, 'id'));
  res.json({ banned });
});
app.get('/api/admin/audit', ...requireRole('admin'), (_req, res) => res.json({ logs: db.prepare(`SELECT a.*,u.display_name actor_name FROM audit_logs a JOIN users u ON u.id=a.actor_id ORDER BY a.created_at DESC LIMIT 200`).all() }));
app.get('/api/admin/bugs', ...requireRole('admin'), (_req, res) => {
  const bugs = (db.prepare(`
    SELECT b.*,u.display_name reporter_name,u.username reporter_username,u.email reporter_email
    FROM bug_reports b
    JOIN users u ON u.id=b.reporter_id
    ORDER BY
      CASE b.status WHEN 'open' THEN 0 WHEN 'triaged' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END,
      CASE b.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
      b.created_at DESC
    LIMIT 200
  `).all() as any[]).map(hydrateBugReport);
  res.json({ bugs });
});

app.get('/api/admin/bugs/:id', ...requireRole('admin'), (req, res) => {
  const bug = hydrateBugReport(db.prepare(`
    SELECT b.*,u.display_name reporter_name,u.username reporter_username,u.email reporter_email
    FROM bug_reports b
    JOIN users u ON u.id=b.reporter_id
    WHERE b.id=?
  `).get(routeParam(req, 'id')));
  if (!bug) return res.status(404).json({ error: 'Баг-репорт не найден' });
  res.json({ bug, events: bugEvents(bug.id) });
});
app.patch('/api/admin/bugs/:id', ...requireRole('admin'), (req, res) => {
  try {
    const actor = (req as any).user;
    const data = z.object({
      status: z.enum(['open', 'triaged', 'in_progress', 'resolved', 'closed']),
      notes: z.string().max(4000).default(''),
      fixedInVersion: z.string().max(32).default(''),
      linkedCommit: z.string().max(80).default('')
    }).parse(req.body);
    const bug = db.prepare('SELECT * FROM bug_reports WHERE id=?').get(routeParam(req, 'id')) as any;
    if (!bug) return res.status(404).json({ error: 'Баг-репорт не найден' });
    const stamp = now();
    const notes = cleanText(data.notes, 4000);
    const fixedInVersion = cleanText(data.fixedInVersion, 32);
    const linkedCommit = cleanText(data.linkedCommit, 80);
    db.prepare('UPDATE bug_reports SET status=?,admin_notes=?,fixed_in_version=?,linked_commit=?,updated_at=? WHERE id=?')
      .run(data.status, notes, fixedInVersion, linkedCommit, stamp, bug.id);

    const changes: string[] = [];
    if (bug.status !== data.status) changes.push(`Статус: ${bug.status} → ${data.status}`);
    if ((bug.admin_notes || '') !== notes && notes) changes.push(notes);
    if ((bug.fixed_in_version || '') !== fixedInVersion && fixedInVersion) changes.push(`Исправлено в версии ${fixedInVersion}`);
    if ((bug.linked_commit || '') !== linkedCommit && linkedCommit) changes.push(`Commit: ${linkedCommit}`);
    addBugEvent({
      bugId: bug.id,
      actorId: actor.id,
      eventType: 'admin_update',
      fromStatus: bug.status,
      toStatus: data.status,
      message: changes.join(' · ') || 'Данные баг-репорта обновлены',
      createdAt: stamp
    });
    audit(actor.id, 'admin.bug.update', 'bug_report', bug.id, { status: data.status, fixedInVersion, linkedCommit });
    if (bug.reporter_id) {
      const suffix = fixedInVersion ? ` Исправление отмечено для версии ${fixedInVersion}.` : '';
      notify(bug.reporter_id, 'bug_report_updated', `Статус баг-репорта «${bug.title}» изменён на ${data.status}.${suffix}`, { actorId: actor.id, targetType: 'bug_report', targetId: bug.id });
    }
    res.json({ ok: true });
  } catch (error) { fail(res, error); }
});
app.get('/api/admin/processing', ...requireRole('admin'), (_req, res) => {
  const jobs = db.prepare(`SELECT pj.*,v.title,u.display_name creator_name FROM processing_jobs pj JOIN videos v ON v.id=pj.video_id JOIN users u ON u.id=pj.creator_id ORDER BY CASE pj.status WHEN 'processing' THEN 0 WHEN 'queued' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END,pj.queued_at DESC LIMIT 200`).all();
  res.json({ jobs });
});
app.post('/api/admin/processing/:id/retry', ...requireRole('admin'), (req, res) => {
  const actor = (req as any).user;
  const job = db.prepare('SELECT * FROM processing_jobs WHERE id=?').get(routeParam(req, 'id')) as any;
  if (!job) return res.status(404).json({ error: 'Задание не найдено' });
  const stamp = now();
  db.prepare(`UPDATE processing_jobs SET status='queued',stage='queued',progress=0,error=NULL,technical_error='',encoder_name='',encoder_kind='',fallback_used=0,cancel_requested=0,worker_id=NULL,started_at=NULL,completed_at=NULL,queued_at=? WHERE id=?`).run(stamp, job.id);
  db.prepare(`UPDATE videos SET status='processing',processing_stage='queued',processing_progress=0,processing_error=NULL,updated_at=? WHERE id=?`).run(stamp, job.video_id);
  db.prepare(`INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)`).run(uid(), job.id, job.video_id, 'retry', 'queued', 0, `Admin ${actor.username} повторил задачу`, stamp);
  audit(actor.id, 'admin.processing.retry', 'video', job.video_id, { jobId: job.id });
  res.json({ ok: true });
});

app.post('/api/admin/processing/:id/cancel', ...requireRole('admin'), (req, res) => {
  const actor = (req as any).user;
  const job = db.prepare('SELECT * FROM processing_jobs WHERE id=?').get(routeParam(req, 'id')) as any;
  if (!job) return res.status(404).json({ error: 'Задание не найдено' });
  if (!['queued', 'processing'].includes(String(job.status))) return res.status(409).json({ error: 'Это задание уже нельзя отменить' });
  if (job.status === 'queued') {
    const stamp = now();
    db.prepare(`UPDATE processing_jobs SET status='cancelled',stage='cancelled',cancel_requested=0,completed_at=?,worker_id=NULL WHERE id=?`).run(stamp, job.id);
    const moderated = db.prepare('SELECT moderation_state FROM videos WHERE id=?').get(job.video_id) as any;
    const finalStatus = String(moderated?.moderation_state || 'active') === 'removed' ? 'blocked' : 'published';
    db.prepare(`UPDATE videos SET video_url=original_video_url,status=?,processing_stage='cancelled',processing_error=NULL,updated_at=? WHERE id=?`).run(finalStatus, stamp, job.video_id);
    db.prepare(`INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)`).run(uid(), job.id, job.video_id, 'cancelled', 'cancelled', Number(job.progress || 0), `Отменено администратором @${actor.username}`, stamp);
  } else {
    requestTranscodeCancel(job.id);
  }
  audit(actor.id, 'admin.processing.cancel', 'video', job.video_id, { jobId: job.id });
  res.json({ ok: true });
});

app.get('/api/admin/categories', ...requireRole('admin'), (_req, res) => res.json({ categories: db.prepare('SELECT * FROM categories ORDER BY sort_order,name').all() }));
app.post('/api/admin/categories', ...requireRole('admin'), (req, res) => {
  try {
    const actor = (req as any).user;
    const data = z.object({ name: z.string().min(2).max(40), description: z.string().max(300).default('') }).parse(req.body);
    const name = cleanText(data.name, 40); const id = uid();
    const order = Number((db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 n FROM categories').get() as any).n || 0);
    db.prepare('INSERT INTO categories (id,slug,name,description,active,sort_order,created_at) VALUES (?,?,?,?,1,?,?)').run(id, slugify(name), name, cleanText(data.description, 300), order, now());
    audit(actor.id, 'admin.category.create', 'category', id, { name });
    res.status(201).json({ category: db.prepare('SELECT * FROM categories WHERE id=?').get(id) });
  } catch (error) { fail(res, error); }
});
app.patch('/api/admin/categories/:id', ...requireRole('admin'), (req, res) => {
  try {
    const actor = (req as any).user;
    const data = z.object({ name: z.string().min(2).max(40), description: z.string().max(300).default(''), active: z.boolean() }).parse(req.body);
    const old = db.prepare('SELECT * FROM categories WHERE id=?').get(routeParam(req, 'id')) as any;
    if (!old) return res.status(404).json({ error: 'Категория не найдена' });
    const name = cleanText(data.name, 40);
    db.prepare('UPDATE categories SET name=?,slug=?,description=?,active=? WHERE id=?').run(name, slugify(name), cleanText(data.description, 300), data.active ? 1 : 0, routeParam(req, 'id'));
    if (old.name !== name) db.prepare('UPDATE videos SET category=? WHERE category=?').run(name, old.name);
    audit(actor.id, 'admin.category.update', 'category', routeParam(req, 'id'), { oldName: old.name, name, active: data.active });
    res.json({ ok: true });
  } catch (error) { fail(res, error); }
});

}
