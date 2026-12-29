import { z } from 'zod';
import { cleanText } from '../../http/helpers.ts';

type BugClientContext = {
  deviceType: string;
  os: string;
  browser: string;
  platform: string;
  screen: string;
  viewport: string;
  language: string;
  timezone: string;
  userAgent: string;
};

export function normalizeBugClientContext(input: unknown, requestUserAgent = ''): BugClientContext {
  const parsed = z.object({
    deviceType: z.string().max(32).optional(),
    os: z.string().max(80).optional(),
    browser: z.string().max(80).optional(),
    platform: z.string().max(80).optional(),
    screen: z.string().max(40).optional(),
    viewport: z.string().max(40).optional(),
    language: z.string().max(40).optional(),
    timezone: z.string().max(80).optional(),
    userAgent: z.string().max(500).optional()
  }).safeParse(input);

  const value = parsed.success ? parsed.data : {};
  return {
    deviceType: cleanText(value.deviceType || 'unknown', 32),
    os: cleanText(value.os || 'unknown', 80),
    browser: cleanText(value.browser || 'unknown', 80),
    platform: cleanText(value.platform || '', 80),
    screen: cleanText(value.screen || '', 40),
    viewport: cleanText(value.viewport || '', 40),
    language: cleanText(value.language || '', 40),
    timezone: cleanText(value.timezone || '', 80),
    // Trust the HTTP header for the raw UA. Client-provided UA is used only as a fallback.
    userAgent: cleanText(requestUserAgent || value.userAgent || '', 500)
  };
}

export function parseBugClientContext(raw: unknown): BugClientContext {
  try {
    return normalizeBugClientContext(typeof raw === 'string' ? JSON.parse(raw) : raw);
  } catch {
    return normalizeBugClientContext({});
  }
}

export function hydrateBugReport(row: any) {
  if (!row) return row;
  return { ...row, client_context: parseBugClientContext(row.client_context) };
}

