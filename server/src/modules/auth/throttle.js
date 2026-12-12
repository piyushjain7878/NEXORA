// Brute-force protection and rate limits (docs/api/auth.md section 1).
//
// Login keys (every key that applies must pass):
//   A  normalised email, when the request has no valid device cookie for that account
//   B  normalised email + device ID, when it has one (the owner's own devices keep working while
//      an attacker cools key A down)
//   C  client IP, across all emails
// After f consecutive failures on a key, the next attempt is accepted only once delay(f) has
// passed since the last failure; an earlier attempt gets 429 and its password is NOT checked.
// A key's count decays to 0 fifteen minutes after its last failure. No permanent lockout.
//
// State lives in auth_throttles (MongoDB), so every API instance shares it. Document IDs are
// "<scope>:<HMAC>", never an email or IP in clear. Updates use atomic pipeline updates on the
// driver collection (our own filters, no user-supplied operators).
//
// Concurrent attempts on one key are admitted one at a time through a short lease, so parallel
// requests can never evaluate more passwords than the table allows. Leases use real time, not the
// injected clock: they guard against a crashed request, they are not a policy rule.
import { randomUUID } from 'node:crypto';
import { AppError } from '../../lib/errors.js';
import { keyedHash } from './keys.js';
import { AuthThrottle, THROTTLE_SCOPES } from './models/index.js';

export const DECAY_MS = 15 * 60_000;
const EMAIL_DELAYS_S = [0, 0, 0, 2, 5, 15, 30];
export const REGISTRATION_LIMIT = 10;
export const REGISTRATION_WINDOW_MS = 60 * 60_000;
const LEASE_MS = 10_000;
const LEASE_WAIT_MS = 5_000;
const LEASE_POLL_MS = 10;

/** Wait after f consecutive failures on an email key (A or B), or a session secret counter. */
export const emailDelayMs = (f) => (f >= 7 ? 60 : EMAIL_DELAYS_S[f]) * 1000;

/** Wait after f consecutive failures on the IP key (C). */
export const ipDelayMs = (f) => (f >= 30 ? 60 : f >= 20 ? 15 : f >= 10 ? 2 : 0) * 1000;

/** Failures still counting at `nowMs` (0 once DECAY_MS has passed since the last failure). */
export function effectiveFailures(failures, lastFailureAt, nowMs) {
  if (!failures || !lastFailureAt) return 0;
  return nowMs >= new Date(lastFailureAt).getTime() + DECAY_MS ? 0 : failures;
}

/** Milliseconds until the next attempt is allowed; 0 when it is allowed now. */
export function remainingWaitMs({ failures, lastFailureAt }, nowMs, delayMs) {
  const f = effectiveFailures(failures, lastFailureAt, nowMs);
  if (f === 0) return 0;
  return Math.max(0, new Date(lastFailureAt).getTime() + delayMs(f) - nowMs);
}

/** Whole seconds, rounded up, for Retry-After. */
export const toRetryAfter = (ms) => Math.max(1, Math.ceil(ms / 1000));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{ clock: import('../../lib/clock.js').Clock, throttleKey: Buffer }} deps
 */
export function createThrottle({ clock, throttleKey }) {
  const collection = () => AuthThrottle.collection;
  const idFor = (scope, subject) => `${scope}:${keyedHash(throttleKey, `${scope}|${subject}`)}`;

  /**
   * The keys a login attempt must pass.
   * @param {{ emailNormalized: string, deviceId?: string | null, ip?: string }} subject
   */
  function loginKeys({ emailNormalized, deviceId, ip }) {
    const keys = [];
    if (deviceId) {
      const id = idFor(THROTTLE_SCOPES.LOGIN_DEVICE, `${emailNormalized}|${deviceId}`);
      keys.push({
        id,
        scope: THROTTLE_SCOPES.LOGIN_DEVICE,
        delayMs: emailDelayMs,
        resettable: true,
      });
    } else {
      const id = idFor(THROTTLE_SCOPES.LOGIN_EMAIL, emailNormalized);
      keys.push({
        id,
        scope: THROTTLE_SCOPES.LOGIN_EMAIL,
        delayMs: emailDelayMs,
        resettable: true,
      });
    }
    if (ip) {
      const id = idFor(THROTTLE_SCOPES.LOGIN_IP, ip);
      keys.push({ id, scope: THROTTLE_SCOPES.LOGIN_IP, delayMs: ipDelayMs, resettable: false });
    }
    return keys;
  }

  /** The longest remaining wait across the keys, in ms (0 when every key admits the attempt). */
  async function cooldownMs(keys) {
    const now = clock.now();
    const docs = await collection()
      .find({ _id: { $in: keys.map((k) => k.id) } })
      .toArray();
    const byId = new Map(docs.map((d) => [d._id, d]));
    let longest = 0;
    for (const key of keys) {
      const doc = byId.get(key.id);
      if (doc) longest = Math.max(longest, remainingWaitMs(doc, now, key.delayMs));
    }
    return longest;
  }

  async function tryLease(key, leaseId) {
    const realNow = new Date();
    try {
      await collection().updateOne(
        { _id: key.id, $or: [{ leaseUntil: null }, { leaseUntil: { $lte: realNow } }] },
        {
          $set: { leaseId, leaseUntil: new Date(realNow.getTime() + LEASE_MS) },
          $setOnInsert: {
            scope: key.scope,
            failures: 0,
            lastFailureAt: null,
            hits: [],
            updatedAt: new Date(clock.now()),
          },
        },
        { upsert: true },
      );
      return true;
    } catch (err) {
      if (err?.code === 11000) return false; // held by another attempt
      throw err;
    }
  }

  async function release(keys, leaseId) {
    await Promise.all(
      keys.map((key) =>
        collection().updateOne(
          { _id: key.id, leaseId },
          { $set: { leaseId: null, leaseUntil: null } },
        ),
      ),
    );
  }

  /**
   * Run `task` while holding every key's lease, one attempt per key at a time.
   * @template T
   * @param {Array<{ id: string, scope: string }>} keys
   * @param {() => Promise<T>} task
   */
  async function withLeases(keys, task) {
    const ordered = [...keys].sort((a, b) => (a.id < b.id ? -1 : 1));
    const leaseId = randomUUID();
    const deadline = Date.now() + LEASE_WAIT_MS;
    for (;;) {
      const held = [];
      let ok = true;
      for (const key of ordered) {
        if (await tryLease(key, leaseId)) held.push(key);
        else {
          ok = false;
          break;
        }
      }
      if (ok) break;
      await release(held, leaseId);
      if (Date.now() >= deadline) throw AppError.rateLimited(1);
      await sleep(LEASE_POLL_MS);
    }
    try {
      return await task();
    } finally {
      await release(ordered, leaseId);
    }
  }

  /** Count one failure on each key, with decay applied atomically. */
  async function recordFailure(keys) {
    const now = new Date(clock.now());
    const decayCutoff = new Date(now.getTime() - DECAY_MS);
    await Promise.all(
      keys.map((key) =>
        collection().updateOne(
          { _id: key.id },
          [
            {
              $set: {
                scope: key.scope,
                failures: {
                  $cond: [
                    { $gt: [{ $ifNull: ['$lastFailureAt', new Date(0)] }, decayCutoff] },
                    { $add: [{ $ifNull: ['$failures', 0] }, 1] },
                    1,
                  ],
                },
                lastFailureAt: now,
                hits: { $ifNull: ['$hits', []] },
                leaseId: { $ifNull: ['$leaseId', null] },
                leaseUntil: { $ifNull: ['$leaseUntil', null] },
                updatedAt: now,
              },
            },
          ],
          { upsert: true },
        ),
      ),
    );
  }

  /** A successful login resets the key it used (A or B), never the IP key. */
  async function resetAfterSuccess(keys) {
    const now = new Date(clock.now());
    await Promise.all(
      keys
        .filter((key) => key.resettable)
        .map((key) =>
          collection().updateOne(
            { _id: key.id },
            { $set: { failures: 0, lastFailureAt: null, updatedAt: now } },
          ),
        ),
    );
  }

  /**
   * Admit one registration for this IP, at most REGISTRATION_LIMIT per rolling hour.
   * @returns {Promise<number>} 0 when admitted, otherwise ms until a slot frees up
   */
  async function admitRegistration(ip) {
    const nowMs = clock.now();
    const now = new Date(nowMs);
    const cutoff = new Date(nowMs - REGISTRATION_WINDOW_MS);
    const before = await collection().findOneAndUpdate(
      { _id: idFor(THROTTLE_SCOPES.REGISTER_IP, ip ?? 'unknown') },
      [
        {
          $set: {
            hits: {
              $filter: { input: { $ifNull: ['$hits', []] }, cond: { $gt: ['$$this', cutoff] } },
            },
          },
        },
        {
          $set: {
            hits: {
              $cond: [
                { $lt: [{ $size: '$hits' }, REGISTRATION_LIMIT] },
                { $concatArrays: ['$hits', [now]] },
                '$hits',
              ],
            },
            scope: THROTTLE_SCOPES.REGISTER_IP,
            failures: { $ifNull: ['$failures', 0] },
            lastFailureAt: { $ifNull: ['$lastFailureAt', null] },
            leaseId: { $ifNull: ['$leaseId', null] },
            leaseUntil: { $ifNull: ['$leaseUntil', null] },
            updatedAt: now,
          },
        },
      ],
      { upsert: true, returnDocument: 'before' },
    );
    const inWindow = (before?.hits ?? [])
      .map((d) => new Date(d).getTime())
      .filter((t) => t > cutoff.getTime())
      .sort((a, b) => a - b);
    if (inWindow.length < REGISTRATION_LIMIT) return 0;
    return Math.max(1, inWindow[0] + REGISTRATION_WINDOW_MS - nowMs);
  }

  return Object.freeze({
    loginKeys,
    cooldownMs,
    withLeases,
    recordFailure,
    resetAfterSuccess,
    admitRegistration,
  });
}

/**
 * Coarse per-IP limiter across all /auth/* endpoints: `limit` requests per fixed 60 s window.
 * Every request counts, including refused ones. In memory, per process (documented limitation).
 */
export function createCoarseLimiter({ clock, limit, windowMs = 60_000 }) {
  let currentWindow = -1;
  let counts = new Map();
  return function coarseLimiter(req, _res, next) {
    const now = clock.now();
    const window = Math.floor(now / windowMs);
    if (window !== currentWindow) {
      currentWindow = window;
      counts = new Map();
    }
    const ip = req.ip ?? 'unknown';
    const count = (counts.get(ip) ?? 0) + 1;
    counts.set(ip, count);
    if (count > limit) {
      next(AppError.rateLimited(toRetryAfter((window + 1) * windowMs - now)));
      return;
    }
    next();
  };
}
