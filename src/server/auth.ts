import 'dotenv/config';
import type { NextFunction, Request, Response } from 'express';
import { jwtVerify, SignJWT } from 'jose';
import { accounts, now, uid, publicUser } from './db.ts';
import { createAccountService } from './modules/auth/service.ts';
import { resolveJwtSecret } from './jwt-secret.ts';

export const accountService = createAccountService({accounts,now,uid});

const { key: secret, ephemeral } = resolveJwtSecret();
if (ephemeral) {
  console.warn('[security] JWT_SECRET is not configured. Using a random, in-memory development key; sessions will expire on server restart. Set JWT_SECRET in .env to persist logins.');
}

export async function signUser(userId: string) {
  return new SignJWT({ sub: userId, typ: 'session' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(secret);
}

// Keep the legacy middleware return contract while other route modules migrate.
export async function optionalUser(req: Request): Promise<ReturnType<typeof publicUser>> {
  const token = req.cookies?.nekostream_token;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] });
    if (!payload.sub || payload.typ !== 'session') return null;
    return await accountService.sessionAccount(String(payload.sub));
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
