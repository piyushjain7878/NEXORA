// Developer tests for auth key derivation. (Not independent QA.)
import { randomBytes } from 'node:crypto';
import { deriveAuthKeys, keyedHash } from '../../src/modules/auth/keys.js';

const secret = randomBytes(48).toString('base64url');

describe('deriveAuthKeys', () => {
  it('derives a separate 32-byte key per purpose', () => {
    const keys = deriveAuthKeys(secret);
    const values = Object.values(keys).map((k) => k.toString('hex'));
    expect(Object.keys(keys).sort()).toEqual(
      ['accessToken', 'deviceCookie', 'ipHash', 'throttleKey'].sort(),
    );
    for (const key of Object.values(keys)) expect(key).toHaveLength(32);
    expect(new Set(values).size).toBe(values.length);
    expect(values).not.toContain(Buffer.from(secret, 'base64url').toString('hex'));
  });

  it('is deterministic for one secret and different for another', () => {
    expect(deriveAuthKeys(secret).accessToken).toEqual(deriveAuthKeys(secret).accessToken);
    const other = randomBytes(48).toString('base64url');
    expect(deriveAuthKeys(other).accessToken).not.toEqual(deriveAuthKeys(secret).accessToken);
  });

  it('refuses a short secret', () => {
    expect(() => deriveAuthKeys(randomBytes(16).toString('base64url'))).toThrow(TypeError);
  });
});

describe('keyedHash', () => {
  it('is lowercase hex SHA-256 HMAC, stable per key, and hides the input', () => {
    const { ipHash } = deriveAuthKeys(secret);
    const h = keyedHash(ipHash, '203.0.113.9');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(keyedHash(ipHash, '203.0.113.9')).toBe(h);
    expect(keyedHash(deriveAuthKeys(secret).throttleKey, '203.0.113.9')).not.toBe(h);
    expect(h).not.toContain('203');
  });
});
