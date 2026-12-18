import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { verifiedPhoneCountryHint, type HomeRegion } from './region-policy.ts';
import { validE164, type PhoneVerificationProvider } from './phone-provider.ts';

/**
 * Region identity is separate from authentication, legal residence and
 * physical data location. No plain phone number, OTP, or reversible phone
 * data is saved in this database.
 */

const TTL_MS = 10 * 60_000;
const COOLDOWN_MS = 60_000;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_SENDS_PER_HOUR = 5;
const MAX_SENDS_PER_DAY = 12;
const MAX_SENDS_PER_PHONE_PER_HOUR = 4;
const MAX_CODE_ATTEMPTS = 5;

export class PhoneIdentityError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'PhoneIdentityError';
  }
}

export function ensurePhoneRegionSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_phone_identities (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      phone_fingerprint TEXT NOT NULL UNIQUE,
      country_iso2 TEXT NOT NULL,
      last4 TEXT NOT NULL,
      verified_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pending_phone_verifications (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      phone_fingerprint TEXT NOT NULL,
      country_iso2 TEXT NOT NULL,
      last4 TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      sent_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS phone_otp_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      phone_fingerprint TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_phone_otp_events_user_time ON phone_otp_events(user_id,created_at);
    CREATE INDEX IF NOT EXISTS idx_phone_otp_events_phone_time ON phone_otp_events(phone_fingerprint,created_at);
    CREATE TABLE IF NOT EXISTS user_residence_claims (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      country_iso2 TEXT NOT NULL,
      declared_at TEXT NOT NULL
    );
  `);
}

type PhoneIdentityDeps = {
  db: DatabaseSync;
  provider: PhoneVerificationProvider | null;
  fingerprintSecret: string | undefined;
  nowMs?: () => number;
};

type PendingVerification = {
  phone_fingerprint: string;
  country_iso2: string;
  last4: string;
  expires_at: number;
  sent_at: number;
  attempts: number;
};

export function createPhoneRegionService(deps: PhoneIdentityDeps) {
  const { db, provider } = deps;
  const clock = deps.nowMs ?? Date.now;
  const enabled = !!provider && !!deps.fingerprintSecret && deps.fingerprintSecret.length >= 32;

  function stamp() { return new Date(clock()).toISOString(); }
  function fingerprint(e164: string) {
    if (!enabled) throw new PhoneIdentityError(503, 'Подтверждение телефона пока не настроено');
    return createHmac('sha256', deps.fingerprintSecret!).update(e164).digest('hex');
  }
  function requireProvider(): PhoneVerificationProvider {
    if (!enabled || !provider) throw new PhoneIdentityError(503, 'Подтверждение телефона пока не настроено');
    return provider;
  }
  function requireUser(userId: string) {
    if (!db.prepare('SELECT id FROM users WHERE id=?').get(userId)) {
      throw new PhoneIdentityError(401, 'Требуется вход в аккаунт');
    }
  }

  return {
    enabled,

    status(userId: string) {
      requireUser(userId);
      const phone = db.prepare(`SELECT country_iso2,last4,verified_at
        FROM user_phone_identities WHERE user_id=?`).get(userId) as
        { country_iso2: string; last4: string; verified_at: string } | undefined;
      const residence = db.prepare('SELECT country_iso2,declared_at FROM user_residence_claims WHERE user_id=?')
        .get(userId) as { country_iso2: string; declared_at: string } | undefined;
      const user = db.prepare('SELECT home_region,region_source,account_storage_zone FROM users WHERE id=?')
        .get(userId) as { home_region: string; region_source: string; account_storage_zone: string };
      return {
        phoneVerificationAvailable: enabled,
        phoneVerified: !!phone,
        phoneLast4: phone?.last4 ?? null,
        phoneCountryIso2: phone?.country_iso2 ?? null,
        phoneVerifiedAt: phone?.verified_at ?? null,
        homeRegion: user.home_region,
        regionSource: user.region_source,
        accountStorageZone: user.account_storage_zone,
        residenceCountryIso2: residence?.country_iso2 ?? null,
        residenceDeclaredAt: residence?.declared_at ?? null,
        // A self-declared country does not prove place of residence.
        residenceVerified: false,
        regionalDataRoutingActive: false
      };
    },

    async start(userId: string, phoneE164: string) {
      const verifier = requireProvider();
      requireUser(userId);
      if (!validE164(phoneE164)) {
        throw new PhoneIdentityError(400, 'Укажи номер в формате +XXXXXXXX без пробелов');
      }
      const time = clock();
      // Keep at most one day of rate-limit metadata; never retain it forever.
      db.prepare('DELETE FROM phone_otp_events WHERE created_at<?').run(time - DAY_MS);
      // Prevent repeated SMS requests even when an external provider fails.
      const userHour = (db.prepare('SELECT COUNT(*) c FROM phone_otp_events WHERE user_id=? AND created_at>=?')
        .get(userId, time - HOUR_MS) as { c: number }).c;
      const userDay = (db.prepare('SELECT COUNT(*) c FROM phone_otp_events WHERE user_id=? AND created_at>=?')
        .get(userId, time - DAY_MS) as { c: number }).c;
      const pending = db.prepare('SELECT sent_at FROM pending_phone_verifications WHERE user_id=?')
        .get(userId) as { sent_at: number } | undefined;
      if (pending && time - pending.sent_at < COOLDOWN_MS) {
        throw new PhoneIdentityError(429, 'Повтори запрос кода не раньше чем через минуту');
      }
      if (userHour >= MAX_SENDS_PER_HOUR || userDay >= MAX_SENDS_PER_DAY) {
        throw new PhoneIdentityError(429, 'Превышен лимит отправки SMS. Попробуй позже');
      }

      // The Lookup API resolves the entire international number, including
      // countries sharing one prefix (+7 RU/KZ, +1 NANP).
      const lookup = await verifier.lookup(phoneE164);
      if (!validE164(lookup.e164) || !/^[A-Z]{2}$/.test(lookup.countryIso2)) {
        throw new PhoneIdentityError(400, 'Не удалось определить страну номера');
      }
      const region: HomeRegion = verifiedPhoneCountryHint(lookup.countryIso2, true);
      if (region === 'UNASSIGNED') {
        throw new PhoneIdentityError(400, 'Страна номера не поддерживается для автоматического определения');
      }
      const hash = fingerprint(lookup.e164);
      const existing = db.prepare('SELECT user_id FROM user_phone_identities WHERE phone_fingerprint=?')
        .get(hash) as { user_id: string } | undefined;
      if (existing && existing.user_id !== userId) {
        throw new PhoneIdentityError(409, 'Этот номер уже привязан к другому аккаунту');
      }
      const phoneHour = (db.prepare('SELECT COUNT(*) c FROM phone_otp_events WHERE phone_fingerprint=? AND created_at>=?')
        .get(hash, time - HOUR_MS) as { c: number }).c;
      if (phoneHour >= MAX_SENDS_PER_PHONE_PER_HOUR) {
        throw new PhoneIdentityError(429, 'Для этого номера временно исчерпан лимит SMS');
      }
      db.prepare('INSERT INTO phone_otp_events (user_id,phone_fingerprint,created_at) VALUES (?,?,?)')
        .run(userId, hash, time);
      await verifier.start(lookup.e164);
      db.prepare(`INSERT INTO pending_phone_verifications
        (user_id,phone_fingerprint,country_iso2,last4,expires_at,sent_at,attempts)
        VALUES (?,?,?,?,?,?,0)
        ON CONFLICT(user_id) DO UPDATE SET
          phone_fingerprint=excluded.phone_fingerprint,
          country_iso2=excluded.country_iso2,
          last4=excluded.last4,
          expires_at=excluded.expires_at,
          sent_at=excluded.sent_at,
          attempts=0`)
        .run(userId, hash, lookup.countryIso2, lookup.e164.slice(-4), time + TTL_MS, time);
      return { sent: true, expiresInSeconds: TTL_MS / 1000, phoneLast4: lookup.e164.slice(-4) };
    },

    async confirm(userId: string, phoneE164: string, code: string) {
      const verifier = requireProvider();
      requireUser(userId);
      if (!validE164(phoneE164) || !/^[0-9]{4,10}$/.test(code)) {
        throw new PhoneIdentityError(400, 'Укажи телефон и цифровой код подтверждения');
      }
      const time = clock();
      const pending = db.prepare('SELECT * FROM pending_phone_verifications WHERE user_id=?')
        .get(userId) as PendingVerification | undefined;
      if (!pending || pending.expires_at <= time) {
        throw new PhoneIdentityError(410, 'Срок действия кода истёк. Запроси новый');
      }
      if (pending.phone_fingerprint !== fingerprint(phoneE164)) {
        throw new PhoneIdentityError(400, 'Подтверди тот же номер, на который отправляли код');
      }
      if (pending.attempts >= MAX_CODE_ATTEMPTS) {
        throw new PhoneIdentityError(429, 'Слишком много попыток. Запроси новый код');
      }
      db.prepare('UPDATE pending_phone_verifications SET attempts=attempts+1 WHERE user_id=?').run(userId);
      const approved = await verifier.check(phoneE164, code);
      if (!approved) throw new PhoneIdentityError(400, 'Код неверный или срок его действия истёк');

      const region = verifiedPhoneCountryHint(pending.country_iso2, true);
      if (region === 'UNASSIGNED') {
        throw new PhoneIdentityError(400, 'Невозможно определить регион номера');
      }
      // A transaction ensures a number cannot be bound to two users and that
      // account region changes only after the external provider approved it.
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = db.prepare('SELECT phone_fingerprint,expires_at FROM pending_phone_verifications WHERE user_id=?')
          .get(userId) as { phone_fingerprint: string; expires_at: number } | undefined;
        if (!current || current.phone_fingerprint !== pending.phone_fingerprint || current.expires_at <= clock()) {
          throw new PhoneIdentityError(409, 'Запрос подтверждения изменился. Начни заново');
        }
        const used = db.prepare('SELECT user_id FROM user_phone_identities WHERE phone_fingerprint=?')
          .get(current.phone_fingerprint) as { user_id: string } | undefined;
        if (used && used.user_id !== userId) throw new PhoneIdentityError(409, 'Номер уже привязан к другому аккаунту');
        db.prepare(`INSERT INTO user_phone_identities (user_id,phone_fingerprint,country_iso2,last4,verified_at)
          VALUES (?,?,?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET
            phone_fingerprint=excluded.phone_fingerprint,
            country_iso2=excluded.country_iso2,
            last4=excluded.last4,
            verified_at=excluded.verified_at`)
          .run(userId, current.phone_fingerprint, pending.country_iso2, pending.last4, stamp());
        db.prepare("UPDATE users SET home_region=?,region_source='verified_phone' WHERE id=?")
          .run(region,userId);
        db.prepare('DELETE FROM pending_phone_verifications WHERE user_id=?').run(userId);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return this.status(userId);
    },

    unlinkPhone(userId: string) {
      requireUser(userId);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM pending_phone_verifications WHERE user_id=?').run(userId);
        db.prepare('DELETE FROM phone_otp_events WHERE user_id=?').run(userId);
        db.prepare('DELETE FROM user_phone_identities WHERE user_id=?').run(userId);
        // Keep independently verified/manual region decisions intact; only
        // revoke a region that came from this now-removed phone.
        db.prepare(`UPDATE users SET home_region='UNASSIGNED',region_source='unverified'
          WHERE id=? AND region_source='verified_phone'`).run(userId);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return this.status(userId);
    },

    declareResidence(userId: string, countryIso2: string | null) {
      requireUser(userId);
      if (countryIso2 === null) {
        db.prepare('DELETE FROM user_residence_claims WHERE user_id=?').run(userId);
        return this.status(userId);
      }
      if (!/^[A-Z]{2}$/.test(countryIso2) || ['ZZ', 'XX', 'EU'].includes(countryIso2)) {
        throw new PhoneIdentityError(400, 'Укажи двухбуквенный код страны ISO (например, RU, DE, KZ)');
      }
      db.prepare(`INSERT INTO user_residence_claims (user_id,country_iso2,declared_at) VALUES (?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET country_iso2=excluded.country_iso2,declared_at=excluded.declared_at`)
        .run(userId,countryIso2,stamp());
      return this.status(userId);
    }
  };
}
