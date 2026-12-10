// Auth keys, derived from the one AUTH_SECRET with HKDF-SHA256.
//
// Each purpose gets its own independent 256-bit key, so a key used in one place (for example the
// IP hash stored in audit events) can never be used to forge something in another (an access
// token). The labels are versioned: changing one rotates only that key.
import { createHmac, hkdfSync } from 'node:crypto';

const LABELS = Object.freeze({
  accessToken: 'nexora/access-token/v1',
  deviceCookie: 'nexora/device-cookie/v1',
  throttleKey: 'nexora/throttle-key/v1',
  ipHash: 'nexora/ip-hash/v1',
});

const SALT = Buffer.from('nexora/auth-keys', 'utf8');

/**
 * @param {string} secret AUTH_SECRET (base64url, validated by config/env.js)
 * @returns {Readonly<Record<keyof typeof LABELS, Buffer>>}
 */
export function deriveAuthKeys(secret) {
  const ikm = Buffer.from(secret, 'base64url');
  if (ikm.length < 32) throw new TypeError('AUTH_SECRET must decode to at least 32 bytes');
  const keys = {};
  for (const [name, info] of Object.entries(LABELS)) {
    keys[name] = Buffer.from(hkdfSync('sha256', ikm, SALT, info, 32));
  }
  return Object.freeze(keys);
}

/**
 * Keyed hash (HMAC-SHA256, lowercase hex). Used where a value must be comparable but must not be
 * stored or logged in clear: client IPs, throttle subjects.
 * @param {Buffer} key
 * @param {string} value
 */
export function keyedHash(key, value) {
  return createHmac('sha256', key).update(value, 'utf8').digest('hex');
}
