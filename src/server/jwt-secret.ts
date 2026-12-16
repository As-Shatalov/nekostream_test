import { randomBytes } from 'node:crypto';

// This value was used by older NekoStream versions and must never be accepted again.
const LEGACY_DEVELOPMENT_SECRET = 'dev-only-change-this-secret-please-32chars';
const MIN_SECRET_LENGTH = 32;

type JwtEnvironment = Partial<Pick<NodeJS.ProcessEnv, 'JWT_SECRET' | 'NODE_ENV'>>;

export type JwtSecretResolution = {
  key: Uint8Array;
  ephemeral: boolean;
};

/** Resolve an HMAC signing key without ever falling back to a public constant. */
export function resolveJwtSecret(env: JwtEnvironment = process.env): JwtSecretResolution {
  const configured = env.JWT_SECRET;

  if (configured && configured.length > 0) {
    if (configured !== configured.trim()) {
      throw new Error('JWT_SECRET must not have leading or trailing whitespace');
    }
    if (configured === LEGACY_DEVELOPMENT_SECRET) {
      throw new Error('JWT_SECRET is a publicly known legacy default; generate a new random secret');
    }
    if (configured.length < MIN_SECRET_LENGTH) {
      throw new Error(`JWT_SECRET must contain at least ${MIN_SECRET_LENGTH} characters`);
    }
    return { key: new TextEncoder().encode(configured), ephemeral: false };
  }

  if (env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET is required in production. Generate a random secret and set it in .env');
  }

  // Developers can start without configuring .env, but all sessions will expire on restart.
  return { key: randomBytes(32), ephemeral: true };
}
