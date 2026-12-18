/**
 * Optional external phone verification provider.
 *
 * The server is deliberately DISABLED until Twilio credentials and a separate
 * HMAC key are configured. Never issue or accept OTPs locally in production.
 * No E.164 numbers are logged or stored in SQLite.
 *
 * APIs: https://www.twilio.com/docs/lookup/v2-api
 *       https://www.twilio.com/docs/verify/api/verification
 *       https://www.twilio.com/docs/verify/api/verification-check
 */
export type PhoneLookupResult = { e164: string; countryIso2: string };

export interface PhoneVerificationProvider {
  lookup(e164: string): Promise<PhoneLookupResult>;
  start(e164: string): Promise<void>;
  check(e164: string, code: string): Promise<boolean>;
}

export class PhoneProviderError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'PhoneProviderError';
  }
}

export function validE164(value: unknown): value is string {
  return typeof value === 'string' && /^\+[1-9]\d{6,14}$/.test(value);
}

type PhoneProviderEnvironment = {
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_VERIFY_SERVICE_SID?: string;
  PHONE_HASH_SECRET?: string;
};

/** A partial setup never turns SMS on or falls back to a test bypass. */
export function phoneProviderConfigured(env: PhoneProviderEnvironment = process.env): boolean {
  return (
    !!env.TWILIO_ACCOUNT_SID?.match(/^AC[a-f\d]{32}$/i) &&
    !!env.TWILIO_AUTH_TOKEN &&
    !!env.TWILIO_VERIFY_SERVICE_SID?.match(/^VA[a-f\d]{32}$/i) &&
    !!env.PHONE_HASH_SECRET && env.PHONE_HASH_SECRET.length >= 32 &&
    !env.PHONE_HASH_SECRET.startsWith('CHANGE_ME')
  );
}

export function createTwilioPhoneProvider(env: PhoneProviderEnvironment = process.env): PhoneVerificationProvider | null {
  if (!phoneProviderConfigured(env)) return null;

  const accountSid = env.TWILIO_ACCOUNT_SID!;
  const authToken = env.TWILIO_AUTH_TOKEN!;
  const serviceSid = env.TWILIO_VERIFY_SERVICE_SID!;
  const authorization = 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  const verifyUrl = `https://verify.twilio.com/v2/Services/${serviceSid}`;

  async function twilioRequest(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        headers: {
          Authorization: authorization,
          ...((init?.headers ?? {}) as Record<string, string>)
        },
        signal: AbortSignal.timeout(12_000)
      });
    } catch {
      throw new PhoneProviderError(502, 'Сервис подтверждения телефона временно недоступен');
    }
    if (!response.ok) {
      // Upstream JSON can contain the phone number and credentials in URLs.
      // Do not leak it or print it to the application log.
      throw new PhoneProviderError(502, 'Сервис подтверждения телефона вернул ошибку');
    }
    try {
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object') throw new Error('Empty response');
      return body as Record<string, unknown>;
    } catch {
      throw new PhoneProviderError(502, 'Некорректный ответ сервиса подтверждения');
    }
  }

  return {
    async lookup(e164) {
      if (!validE164(e164)) throw new PhoneProviderError(400, 'Укажи номер в международном формате +XXXXXXXX');
      const body = await twilioRequest(`https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(e164)}`);
      const number = body.phone_number;
      const country = body.country_code;
      if (body.valid !== true || !validE164(number) || !/^[A-Z]{2}$/.test(String(country))) {
        throw new PhoneProviderError(400, 'Номер телефона не прошёл проверку формата и страны');
      }
      return { e164: number, countryIso2: String(country) };
    },
    async start(e164) {
      const data = new URLSearchParams({ To: e164, Channel: 'sms' });
      const body = await twilioRequest(`${verifyUrl}/Verifications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: data
      });
      if (body.status !== 'pending') {
        throw new PhoneProviderError(502, 'Не удалось отправить код подтверждения');
      }
    },
    async check(e164, code) {
      const data = new URLSearchParams({ To: e164, Code: code });
      const body = await twilioRequest(`${verifyUrl}/VerificationCheck`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: data
      });
      return body.status === 'approved';
    }
  };
}
