import type { Request, Response } from 'express';
import { z } from 'zod';

/**
 * Express 5 path parameters may be typed as string | string[] because wildcard
 * parameters can contain multiple path segments. NekoStream routes use scalar
 * parameters, so normalize them in one place before passing values to SQLite
 * or other functions that require a plain string.
 */
export function routeParam(req: Request, name: string): string {
  const value = req.params[name];

  // These routes use scalar parameters such as :id and :username.
  // Express 5 types also account for wildcard params (string[]), so narrow
  // explicitly before values reach SQLite or other scalar-only APIs.
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Invalid route parameter: ${name}`);
  }

  return value;
}

export function fail(res: Response, error: unknown, code = 400) {
  const message = error instanceof z.ZodError
    ? error.issues[0]?.message
    : error instanceof Error
      ? error.message
      : 'Ошибка запроса';
  return res.status(code).json({ error: message });
}

export function cleanText(value: string, max = 10_000) {
  return value.normalize('NFKC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}
