import 'dotenv/config';
import type { NextFunction, Request, Response } from 'express';
import { jwtVerify, SignJWT } from 'jose';
import { db, publicUser } from './db.ts';

const rawSecret = process.env.JWT_SECRET || 'dev-only-change-this-secret-please-32chars';
if (process.env.NODE_ENV === 'production' && rawSecret.length < 32) {
  throw new Error('JWT_SECRET must contain at least 32 characters in production');
}
const secret = new TextEncoder().encode(rawSecret);

export async function signUser(userId: string) {
  return new SignJWT({ sub: userId, typ: 'session' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(secret);
}

export async function optionalUser(req: Request) {
  const token = req.cookies?.nekostream_token;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] });
    if (!payload.sub || payload.typ !== 'session') return null;
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(String(payload.sub));
    return publicUser(row);
  } catch {
    return null;
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = await optionalUser(req);
  if (!user) return res.status(401).json({ error: 'Нужна авторизация' });
  if (user.banned_at) return res.status(403).json({ error: 'Аккаунт заблокирован' });
  if (user.suspended_until && new Date(user.suspended_until) > new Date()) {
    return res.status(403).json({ error: `Аккаунт временно ограничен до ${user.suspended_until}` });
  }
  (req as any).user = user;
  next();
}

export function requireRole(...roles: Array<'moderator' | 'admin'>) {
  return [
    requireAuth,
    (req: Request, res: Response, next: NextFunction) => {
      const user = (req as any).user;
      if (!roles.includes(user.role)) return res.status(403).json({ error: 'Недостаточно прав' });
      next();
    }
  ];
}

export function setAuthCookie(res: Response, token: string) {
  res.cookie('nekostream_token', token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/'
  });
}
