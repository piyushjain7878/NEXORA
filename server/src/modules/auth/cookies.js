// Auth cookies (docs/api/auth.md section 3). Both are HttpOnly, SameSite=Strict and scoped to
// /api/v1/auth, so the browser sends them only to the auth endpoints and never exposes them to
// scripts. Secure unless COOKIE_SECURE=false (development and test only, enforced in config).
import { DEVICE_COOKIE_MAX_AGE_MS } from './tokens.js';

export const REFRESH_COOKIE = 'nexora_rt';
export const DEVICE_COOKIE = 'nexora_dev';
export const AUTH_COOKIE_PATH = '/api/v1/auth';

function baseOptions(secure) {
  return { httpOnly: true, secure, sameSite: 'strict', path: AUTH_COOKIE_PATH };
}

/**
 * @param {import('express').Response} res
 * @param {string} value
 * @param {number} maxAgeMs time until the earlier of the idle and absolute expiry
 */
export function setRefreshCookie(res, { value, maxAgeMs, secure }) {
  res.cookie(REFRESH_COOKIE, value, { ...baseOptions(secure), maxAge: Math.max(0, maxAgeMs) });
}

/** Max-Age=0 on the same name and path, so the browser deletes it. */
export function clearRefreshCookie(res, { secure }) {
  res.cookie(REFRESH_COOKIE, '', { ...baseOptions(secure), maxAge: 0 });
}

export function setDeviceCookie(res, { value, secure }) {
  res.cookie(DEVICE_COOKIE, value, { ...baseOptions(secure), maxAge: DEVICE_COOKIE_MAX_AGE_MS });
}

export const readCookie = (req, name) => {
  const value = req.cookies?.[name];
  return typeof value === 'string' ? value : undefined;
};
