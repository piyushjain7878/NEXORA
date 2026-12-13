// Developer tests for token primitives, cooldown arithmetic and the coarse limiter. (Not QA.)
import { randomBytes } from 'node:crypto';
import { SignJWT } from 'jose';
import { deriveAuthKeys } from '../../src/modules/auth/keys.js';
import {
  createCoarseLimiter,
  effectiveFailures,
  emailDelayMs,
  ipDelayMs,
  remainingWaitMs,
  toRetryAfter,
} from '../../src/modules/auth/throttle.js';
import {
  hashRefreshToken,
  isRefreshTokenFormat,
  newRefreshToken,
  signAccessToken,
  signDeviceCookie,
  verifyAccessToken,
  verifyDeviceCookie,
} from '../../src/modules/auth/tokens.js';

const keys = deriveAuthKeys(randomBytes(48).toString('base64url'));
const T0 = Date.parse('2027-01-01T00:00:00.000Z');
const USER = '0123456789abcdef01234567';
const SID = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b';

describe('access tokens', () => {
  const sign = (nowMs = T0, absolute = T0 + 7 * 86_400_000) =>
    signAccessToken(keys.accessToken, {
      userId: USER,
      sessionId: SID,
      nowMs,
      absoluteExpiresAt: new Date(absolute),
    });

  it('lasts 300 s: valid 1 ms before, invalid exactly at expiry', async () => {
    const { accessToken, expiresAt } = await sign();
    expect(expiresAt.getTime()).toBe(T0 + 300_000);
    expect(await verifyAccessToken(keys.accessToken, accessToken, T0 + 299_999)).toEqual({
      userId: USER,
      sessionId: SID,
    });
    expect(await verifyAccessToken(keys.accessToken, accessToken, T0 + 300_000)).toBeNull();
  });

  it('never outlives the absolute session expiry', async () => {
    const { expiresAt } = await sign(T0, T0 + 60_000);
    expect(expiresAt.getTime()).toBe(T0 + 60_000);
  });

  it('rounds a non-whole-second expiry down, never up', async () => {
    const { expiresAt } = await sign(T0 + 750);
    expect(expiresAt.getTime()).toBe(T0 + 300_000);
  });

  it('carries no role and rejects other keys, algorithms and garbage', async () => {
    const { accessToken } = await sign();
    const payload = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url'));
    expect(Object.keys(payload).sort()).toEqual(['exp', 'iat', 'sid', 'sub']);

    const otherKey = deriveAuthKeys(randomBytes(48).toString('base64url')).accessToken;
    expect(await verifyAccessToken(otherKey, accessToken, T0)).toBeNull();
    const hs512 = await new SignJWT({ sid: SID })
      .setProtectedHeader({ alg: 'HS512' })
      .setSubject(USER)
      .setExpirationTime(Math.floor(T0 / 1000) + 300)
      .sign(keys.accessToken);
    expect(await verifyAccessToken(keys.accessToken, hs512, T0)).toBeNull();
    for (const junk of ['', 'a.b.c', 'x'.repeat(5000), undefined, 42]) {
      expect(await verifyAccessToken(keys.accessToken, junk, T0)).toBeNull();
    }
  });
});

describe('refresh tokens and device cookies', () => {
  it('generates 256-bit base64url tokens and stores only a sha256 hex', () => {
    const token = newRefreshToken();
    expect(isRefreshTokenFormat(token)).toBe(true);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(hashRefreshToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRefreshToken(token)).not.toContain(token);
    expect(isRefreshTokenFormat('a'.repeat(44))).toBe(false);
  });

  it('binds a device cookie to one account and rejects tampering', () => {
    const value = signDeviceCookie(keys.deviceCookie, { deviceId: 'A'.repeat(22), userId: USER });
    expect(verifyDeviceCookie(keys.deviceCookie, value)).toEqual({
      deviceId: 'A'.repeat(22),
      userId: USER,
    });
    const swapped = value.replace(USER, 'fedcba9876543210fedcba98');
    expect(verifyDeviceCookie(keys.deviceCookie, swapped)).toBeNull();
    expect(verifyDeviceCookie(keys.accessToken, value)).toBeNull();
    expect(verifyDeviceCookie(keys.deviceCookie, 'forged-device-value')).toBeNull();
  });
});

describe('cooldown arithmetic (auth.md section 1)', () => {
  it('follows the email and IP tables', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(emailDelayMs)).toEqual([
      0, 0, 2000, 5000, 15000, 30000, 60000, 60000,
    ]);
    expect([9, 10, 19, 20, 29, 30, 99].map(ipDelayMs)).toEqual([
      0, 2000, 2000, 15000, 15000, 60000, 60000,
    ]);
  });

  it('decays exactly 15 minutes after the last failure', () => {
    const last = new Date(T0);
    expect(effectiveFailures(5, last, T0 + 15 * 60_000 - 1)).toBe(5);
    expect(effectiveFailures(5, last, T0 + 15 * 60_000)).toBe(0);
  });

  it('ends a cooldown when now >= lastFailureAt + delay, rounding Retry-After up', () => {
    const state = { failures: 3, lastFailureAt: new Date(T0) };
    expect(remainingWaitMs(state, T0, emailDelayMs)).toBe(2000);
    expect(remainingWaitMs(state, T0 + 1999, emailDelayMs)).toBe(1);
    expect(remainingWaitMs(state, T0 + 2000, emailDelayMs)).toBe(0);
    expect(toRetryAfter(1)).toBe(1);
    expect(toRetryAfter(2000)).toBe(2);
    expect(toRetryAfter(2001)).toBe(3);
  });
});

describe('coarse limiter', () => {
  it('allows `limit` requests per IP per fixed window, counts refusals, then recovers', () => {
    let now = T0;
    const limiter = createCoarseLimiter({ clock: { now: () => now }, limit: 2 });
    const run = (ip) => {
      let error;
      limiter({ ip }, {}, (err) => {
        error = err;
      });
      return error;
    };
    expect(run('a')).toBeUndefined();
    expect(run('a')).toBeUndefined();
    const refused = run('a');
    expect(refused.code).toBe('RATE_LIMITED');
    expect(refused.retryAfterSeconds).toBe(60);
    expect(run('b')).toBeUndefined();
    now += 30_000;
    expect(run('a').retryAfterSeconds).toBe(30);
    now += 30_000;
    expect(run('a')).toBeUndefined();
  });
});
