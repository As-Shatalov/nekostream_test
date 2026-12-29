import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import type { Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { PhoneIdentityError } from '../../phone-identity.ts';
import { PhoneProviderError } from '../../phone-provider.ts';
import { withUploadSessionLock } from '../../upload-session-lock.ts';

function phoneIdentityFailure(res: Response, error: unknown) {
  if (error instanceof PhoneIdentityError || error instanceof PhoneProviderError) {
    return res.status(error.status).json({ error: error.message });
  }
  // Never log the user's phone, verification code or upstream credentials.
  console.error('[identity] Unexpected phone verification error');
  return res.status(500).json({ error: 'Ошибка сервиса подтверждения. Попробуй позже' });
}

export function registerIdentityRoutes(app: Express, deps: Pick<RouteDependencies, 'db' | 'phoneRegionService' | 'requireAuth' | 'phoneSmsLimit' | 'writeLimit'>) {
  const { db, phoneRegionService, requireAuth, phoneSmsLimit, writeLimit } = deps;
// Region identity: phone ownership is verified by an external provider,
// residency is a separate self-declared field. Neither routes media/storage.
app.get('/api/me/region', requireAuth, (req, res) => {
  try {
    res.json(phoneRegionService.status((req as any).user.id));
  } catch (error) { phoneIdentityFailure(res, error); }
});
app.post('/api/me/region/phone/start', phoneSmsLimit, requireAuth, async (req, res) => {
  try {
    const { phoneE164 } = z.object({
      phoneE164: z.string().regex(/^\+[1-9]\d{6,14}$/)
    }).strict().parse(req.body);
    const userId = (req as any).user.id;
    const result = await withUploadSessionLock('phone-identity:' + userId,
      () => phoneRegionService.start(userId, phoneE164));
    res.json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Укажи номер в формате +XXXXXXXX без пробелов' });
    phoneIdentityFailure(res, error);
  }
});
app.post('/api/me/region/phone/confirm', phoneSmsLimit, requireAuth, async (req, res) => {
  try {
    const { phoneE164, code } = z.object({
      phoneE164: z.string().regex(/^\+[1-9]\d{6,14}$/),
      code: z.string().regex(/^\d{4,10}$/)
    }).strict().parse(req.body);
    const userId = (req as any).user.id;
    const result = await withUploadSessionLock('phone-identity:' + userId,
      () => phoneRegionService.confirm(userId, phoneE164, code));
    res.json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Номер или код имеет неверный формат' });
    phoneIdentityFailure(res, error);
  }
});
app.delete('/api/me/region/phone', writeLimit, requireAuth, async (req, res) => {
  try {
    const { password } = z.object({ password: z.string().min(1).max(200) }).strict().parse(req.body);
    const userId = (req as any).user.id;
    const user = db.prepare('SELECT password_hash FROM users WHERE id=?').get(userId) as { password_hash: string } | undefined;
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(403).json({ error: 'Пароль аккаунта не подошёл' });
    }
    const result = await withUploadSessionLock('phone-identity:' + userId,
      () => phoneRegionService.unlinkPhone(userId));
    res.json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Для удаления телефона нужен пароль аккаунта' });
    phoneIdentityFailure(res, error);
  }
});
app.patch('/api/me/region/residence', writeLimit, requireAuth, async (req, res) => {
  try {
    const { countryIso2 } = z.object({ countryIso2: z.string().regex(/^[A-Z]{2}$/).nullable() })
      .strict().parse(req.body);
    const userId = (req as any).user.id;
    const result = await withUploadSessionLock('phone-identity:' + userId,
      () => phoneRegionService.declareResidence(userId, countryIso2));
    res.json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Укажи ISO-код страны из двух букв или очисти поле' });
    phoneIdentityFailure(res, error);
  }
});
}
