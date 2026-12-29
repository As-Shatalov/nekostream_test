import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { fail, cleanText } from '../../http/helpers.ts';

export function registerAuthRoutes(app: Express, deps: Pick<RouteDependencies, 'db' | 'now' | 'uid' | 'publicUser' | 'optionalUser' | 'signUser' | 'setAuthCookie' | 'authLimit'>) {
  const { db, now, uid, publicUser, optionalUser, signUser, setAuthCookie, authLimit } = deps;
app.post('/api/auth/register', authLimit, async (req, res) => {
  try {
    const data = z.object({
      email: z.string().email(),
      username: z.string().min(3).max(24).regex(/^[a-zA-Z0-9_]+$/, 'Логин: только латиница, цифры и _'),
      displayName: z.string().min(2).max(40),
      password: z.string().min(8).max(100)
    }).parse(req.body);
    const id = uid();
    db.prepare('INSERT INTO users (id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)')
      .run(id, data.email.toLowerCase(), data.username.toLowerCase(), cleanText(data.displayName, 40), await bcrypt.hash(data.password, 12), now());
    setAuthCookie(res, await signUser(id));
    res.status(201).json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id)) });
  } catch (error) {
    fail(res, error, String(error).includes('UNIQUE') ? 409 : 400);
  }
});

app.post('/api/auth/login', authLimit, async (req, res) => {
  try {
    const data = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const row = db.prepare('SELECT * FROM users WHERE email=?').get(data.email.toLowerCase()) as any;
    if (!row || !(await bcrypt.compare(data.password, row.password_hash))) return res.status(401).json({ error: 'Неверная почта или пароль' });
    if (row.banned_at) return res.status(403).json({ error: 'Аккаунт заблокирован' });
    setAuthCookie(res, await signUser(row.id));
    res.json({ user: publicUser(row) });
  } catch (error) { fail(res, error); }
});

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie('nekostream_token', { path: '/' });
  res.json({ ok: true });
});
app.get('/api/auth/me', async (req, res) => res.json({ user: await optionalUser(req) }));
}
