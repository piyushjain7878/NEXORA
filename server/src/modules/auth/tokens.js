// Token primitives (docs/api/auth.md sections 1 and 3).
//
//   Access token  HS256 JWT { sub, sid, iat, exp }, 300 s, never past the session's absolute
//                 expiry. Verified against the injected clock, HS256 only (no "none", no RS/HS
//                 confusion). It carries no role: authorization reads the role from the database.
//   Refresh token 32 random bytes (256 bits), base64url. Only its SHA-256 hex is stored.
//   Device cookie "<deviceId>.<userId>.<HMAC>": binds a device ID to one account. It is not a
//                 credential; it only selects throttling key B.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';

export const ACCESS_TOKEN_TTL_MS = 300_000;
export const SESSION_IDLE_MS = 24 * 60 * 60_000;
export const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60_000;
export const DEVICE_COOKIE_MAX_AGE_MS = 180 * 24 * 60 * 60_000;

const REFRESH_TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const SESSION_ID_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USER_ID_FORMAT = /^[0-9a-f]{24}$/;
const DEVICE_ID_FORMAT = /^[A-Za-z0-9_-]{22}$/;

export const isSessionId = (value) => typeof value === 'string' && SESSION_ID_FORMAT.test(value);

/**
 * Sign an access token. The expiry is rounded DOWN to a whole second, so the value reported to
 * the client is exactly the moment the token stops working.
 * @returns {Promise<{ accessToken: string, expiresAt: Date }>}
 */
export async function signAccessToken(key, { userId, sessionId, nowMs, absoluteExpiresAt }) {
  const expMs = Math.min(nowMs + ACCESS_TOKEN_TTL_MS, absoluteExpiresAt.getTime());
  const exp = Math.floor(expMs / 1000);
  const accessToken = await new SignJWT({ sid: sessionId })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(String(userId))
    .setIssuedAt(Math.floor(nowMs / 1000))
    .setExpirationTime(exp)
    .sign(key);
  return { accessToken, expiresAt: new Date(exp * 1000) };
}

/**
 * Verify an access token. Returns { userId, sessionId } or null for anything invalid: bad
 * signature, other algorithm, malformed, expired (now >= exp) or missing claims.
 */
export async function verifyAccessToken(key, token, nowMs) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['HS256'],
      currentDate: new Date(nowMs),
      requiredClaims: ['sub', 'sid', 'exp'],
    });
    if (nowMs >= payload.exp * 1000) return null;
    if (!USER_ID_FORMAT.test(String(payload.sub)) || !isSessionId(payload.sid)) return null;
    return { userId: payload.sub, sessionId: payload.sid };
  } catch {
    return null;
  }
}

export function newRefreshToken() {
  return randomBytes(32).toString('base64url');
}

export function isRefreshTokenFormat(value) {
  return typeof value === 'string' && REFRESH_TOKEN_FORMAT.test(value);
}

/** Lowercase hex SHA-256 of the cookie value: the only form stored. */
export function hashRefreshToken(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function deviceSignature(key, deviceId, userId) {
  return createHmac('sha256', key).update(`${deviceId}.${userId}`, 'utf8').digest('base64url');
}

export function newDeviceId() {
  return randomBytes(16).toString('base64url');
}

export function signDeviceCookie(key, { deviceId, userId }) {
  return `${deviceId}.${userId}.${deviceSignature(key, deviceId, String(userId))}`;
}

/** Returns { deviceId, userId } for a genuine device cookie, otherwise null. */
export function verifyDeviceCookie(key, value) {
  if (typeof value !== 'string' || value.length > 200) return null;
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const [deviceId, userId, signature] = parts;
  if (!DEVICE_ID_FORMAT.test(deviceId) || !USER_ID_FORMAT.test(userId)) return null;
  const expected = Buffer.from(deviceSignature(key, deviceId, userId));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return { deviceId, userId };
}
