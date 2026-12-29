import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';
import { z } from 'zod';
import { existsSync, rmSync, statSync } from 'node:fs';
import { normalizeBugClientContext, hydrateBugReport } from '../bugs/context.ts';
import { createBugEvents } from '../bugs/events.ts';
import multer from 'multer';
import { safeUploadExtension } from '../uploads/config.ts';
import { looksLikeImage } from '../../file-signatures.ts';

export function registerBugsRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'requireAuth'|'bugReportLimit'|'storage'|'now'|'uid'|'notify'|'appVersion'>) {
const {db,requireAuth,bugReportLimit,storage,now,uid,notify,appVersion}=deps;
const bugMediaDir=storage.directory('bug-reports');
const APP_VERSION=appVersion;
const {bugEvents,addBugEvent}=createBugEvents({db,uid,now});
const bugScreenshotStorage = multer.diskStorage({
  destination: bugMediaDir,
  filename: (_req, file, callback) => callback(null, `${Date.now()}-${uid()}${safeUploadExtension(file)}`)
});
const bugScreenshotUpload = multer({
  storage: bugScreenshotStorage,
  limits: { fileSize: 6 * 1024 * 1024, files: 1, fields: 30 },
  fileFilter: (_req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      callback(new Error('Скриншот должен быть JPEG, PNG или WebP'));
      return;
    }
    callback(null, true);
  }
});

// BUG REPORTS
app.post('/api/bug-reports', bugReportLimit, requireAuth, bugScreenshotUpload.single('screenshot'), (req, res) => {
  const screenshot = req.file;
  const cleanup = () => {
    if (screenshot?.path && existsSync(screenshot.path)) rmSync(screenshot.path, { force: true });
  };
  try {
    const user = (req as any).user;
    let parsedClientContext: unknown = req.body.clientContext;
    if (typeof parsedClientContext === 'string' && parsedClientContext.trim()) {
      try { parsedClientContext = JSON.parse(parsedClientContext); }
      catch { parsedClientContext = {}; }
    }
    const data = z.object({
      title: z.string().min(4).max(120),
      description: z.string().min(10).max(6000),
      steps: z.string().max(6000).default(''),
      expected: z.string().max(3000).default(''),
      actual: z.string().max(3000).default(''),
      severity: z.enum(['low', 'normal', 'high', 'critical']).default('normal'),
      pageUrl: z.string().max(500).default(''),
      userAgent: z.string().max(500).default(''),
      consoleLog: z.string().max(8000).default('')
    }).parse(req.body);
    if (screenshot && !looksLikeImage(screenshot.path)) throw new Error('Файл скриншота не похож на JPEG/PNG/WebP');

    const id = uid();
    const createdAt = now();
    const clientContext = normalizeBugClientContext(
      parsedClientContext ?? { userAgent: data.userAgent },
      req.get('user-agent') || ''
    );
    const screenshotUrl = screenshot ? storage.publicUrl('bug-reports',screenshot.filename) : '';
    let transactionOpen = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      transactionOpen = true;
      db.prepare(`
        INSERT INTO bug_reports (
          id,reporter_id,title,description,steps,expected,actual,severity,page_url,user_agent,client_context,
          screenshot_url,console_log,app_version,status,created_at,updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'open',?,?)
      `).run(
        id,
        user.id,
        cleanText(data.title, 120),
        cleanText(data.description, 6000),
        cleanText(data.steps, 6000),
        cleanText(data.expected, 3000),
        cleanText(data.actual, 3000),
        data.severity,
        cleanText(data.pageUrl, 500),
        clientContext.userAgent,
        JSON.stringify(clientContext),
        screenshotUrl,
        cleanText(data.consoleLog, 8000),
        APP_VERSION,
        createdAt,
        createdAt
      );
      addBugEvent({ bugId: id, actorId: user.id, eventType: 'created', toStatus: 'open', message: 'Баг-репорт создан', createdAt });
      notify(user.id, 'bug_report_created', `Баг-репорт «${cleanText(data.title, 120)}» зарегистрирован.`, { targetType: 'bug_report', targetId: id });
      db.exec('COMMIT');
      transactionOpen = false;
    } catch (error) {
      if (transactionOpen) db.exec('ROLLBACK');
      throw error;
    }
    res.status(201).json({ id, status: 'open' });
  } catch (error) {
    cleanup();
    fail(res, error);
  }
});

app.get('/api/me/bug-reports', requireAuth, (req, res) => {
  const user = (req as any).user;
  const bugs = (db.prepare(`
    SELECT id,title,description,steps,expected,actual,severity,page_url,user_agent,client_context,
           screenshot_url,console_log,app_version,fixed_in_version,linked_commit,status,admin_notes,created_at,updated_at
    FROM bug_reports
    WHERE reporter_id=?
    ORDER BY created_at DESC
    LIMIT 50
  `).all(user.id) as any[]).map(row => {
    const bug = hydrateBugReport(row);
    return { ...bug, events: bugEvents(bug.id) };
  });
  res.json({ bugs });
});

app.get('/api/me/bug-reports/:id', requireAuth, (req, res) => {
  const user = (req as any).user;
  const bug = hydrateBugReport(db.prepare(`
    SELECT id,title,description,steps,expected,actual,severity,page_url,user_agent,client_context,
           screenshot_url,console_log,app_version,fixed_in_version,linked_commit,status,admin_notes,created_at,updated_at
    FROM bug_reports
    WHERE id=? AND reporter_id=?
  `).get(routeParam(req, 'id'), user.id));
  if (!bug) return res.status(404).json({ error: 'Баг-репорт не найден' });
  res.json({ bug, events: bugEvents(bug.id) });
});

}
