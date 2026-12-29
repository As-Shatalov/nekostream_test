import type { Request, Response, NextFunction } from 'express';
import { isIP } from 'node:net';

export function createOriginGuard(config:{allowedOrigins:ReadonlySet<string>;allowLanOriginsInDev:boolean}) {
const {allowedOrigins,allowLanOriginsInDev}=config;
function isPrivateIPv4(hostname: string) {
  if (isIP(hostname) !== 4) return false;

  const parts = hostname.split('.').map(Number);
  const [a, b] = parts;

  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;

  return false;
}

function isDevelopmentOriginAllowed(origin: string) {
  if (!allowLanOriginsInDev) return false;

  try {
    const url = new URL(origin);

    // Development UI is intentionally HTTP. Production origins must still be
    // explicitly listed in APP_ORIGINS.
    if (url.protocol !== 'http:') return false;

    if (['localhost', '127.0.0.1', '::1'].includes(url.hostname)) return true;
    return isPrivateIPv4(url.hostname);
  } catch {
    return false;
  }
}
function originGuard(req: Request, res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  const origin = req.get('origin');
  if (!origin) return next(); // CLI/local scripts have no Origin header.

  try {
    // Same-origin requests remain valid even behind a reverse proxy that
    // preserves the public Host header.
    if (new URL(origin).host === req.get('host')) return next();
  } catch {
    return res.status(403).json({ error: 'Некорректный Origin запроса' });
  }

  if (allowedOrigins.has(origin) || isDevelopmentOriginAllowed(origin)) return next();

  console.warn(`[security] blocked origin: ${origin} ${req.method} ${req.originalUrl}`);
  return res.status(403).json({ error: 'Origin запроса не разрешён' });
}
return originGuard;
}
