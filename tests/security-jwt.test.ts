import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { resolveJwtSecret } from '../src/server/jwt-secret.ts';

const LEGACY_SECRET = 'dev-only-change-this-secret-please-32chars';
const STRONG_SECRET = '8Iq3Nv0T5FEuxHZ9G4QWKvoaQfFge6h1e8Bc2zVvL5aZtfeBq7hcJfFsYj0pDbmM';

test('production refuses to run without an explicit signing key', () => {
  assert.throws(() => resolveJwtSecret({ NODE_ENV: 'production' }), /JWT_SECRET is required/);
  assert.throws(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: '' }), /JWT_SECRET is required/);
});

test('rejects publicly known secret, even when configured explicitly', () => {
  for (const mode of ['production', 'development']) {
    assert.throws(() => resolveJwtSecret({ NODE_ENV: mode, JWT_SECRET: LEGACY_SECRET }), /publicly known/);
  }
});

test('rejects short or whitespace-only signing secrets', () => {
  assert.throws(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'too-short' }), /32 characters/);
  assert.throws(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: '    ' }), /whitespace/);
  assert.throws(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: ` ${STRONG_SECRET}` }), /whitespace/);
  assert.throws(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: `${STRONG_SECRET} ` }), /whitespace/);
});

test('accepts a configured strong key and keeps it stable between calls', () => {
  const first = resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: STRONG_SECRET });
  const second = resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: STRONG_SECRET });
  assert.equal(first.ephemeral, false);
  assert.equal(second.ephemeral, false);
  assert.deepEqual(first.key, new TextEncoder().encode(STRONG_SECRET));
  assert.deepEqual(first.key, second.key);
});

test('development without JWT_SECRET creates a new random key for each launch', () => {
  const first = resolveJwtSecret({ NODE_ENV: 'development' });
  const second = resolveJwtSecret({ NODE_ENV: 'development' });
  assert.equal(first.ephemeral, true);
  assert.equal(second.ephemeral, true);
  assert.equal(first.key.byteLength, 32);
  assert.equal(second.key.byteLength, 32);
  assert.notDeepEqual(first.key, second.key);
});

test('new random development key does not validate signatures made with the old public key', () => {
  const { key } = resolveJwtSecret({ NODE_ENV: 'development' });
  const message = 'sample-header.sample-payload';
  const oldSignature = createHmac('sha256', LEGACY_SECRET).update(message).digest('hex');
  const newSignature = createHmac('sha256', key).update(message).digest('hex');
  assert.notEqual(newSignature, oldSignature);
});
