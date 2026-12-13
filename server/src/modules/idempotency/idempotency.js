// Idempotency for money-moving requests (docs/api/conventions.md "Idempotency").
//
//   1. Claim: insert { status: processing, leaseId } for (user, key). If it already exists:
//        different request fingerprint      → 422 UNPROCESSABLE
//        completed                          → replay the stored response, execute nothing
//        processing, lease still running    → 409 CONFLICT
//        processing, lease expired (crash)  → take the claim over
//   2. Execute in ONE transaction: the money movement AND the switch to "completed" with the
//      stored response. The switch is conditional on our leaseId, so if the claim was taken over
//      the transaction aborts. Money moves if and only if the key is completed.
//   3. A deterministic business refusal (insufficient funds, inactive account…) is stored too, so
//      a retry gets the same answer. Anything unexpected releases the claim so the client may
//      retry safely: nothing was committed.
import { createHash, randomUUID } from 'node:crypto';
import { withTransaction } from '../../db/transaction.js';
import { AppError, isAppError } from '../../lib/errors.js';
import { ok } from '../../lib/response.js';
import { IdempotencyKey } from './idempotencyKey.model.js';

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000;
const LEASE_MS = 30_000;
const KEY_FORMAT = /^[A-Za-z0-9_-]{8,128}$/;
const STORED_ERROR_CODES = new Set([
  'INSUFFICIENT_FUNDS',
  'UNPROCESSABLE',
  'NOT_FOUND',
  'VALIDATION_ERROR',
]);

/** The Idempotency-Key header, or 400. */
export function readIdempotencyKey(req) {
  const key = req.get(IDEMPOTENCY_HEADER);
  if (typeof key !== 'string' || !KEY_FORMAT.test(key)) {
    const message =
      key === undefined
        ? 'The Idempotency-Key header is required'
        : 'Idempotency-Key must be 8-128 characters: letters, digits, - or _';
    throw AppError.validation('Request validation failed', [
      { path: 'headers.idempotency-key', message },
    ]);
  }
  return key;
}

/** Deterministic JSON: object keys sorted, so field order never changes the fingerprint. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function requestFingerprint(operation, payload) {
  return createHash('sha256')
    .update(`${operation}\n${canonical(payload)}`)
    .digest('hex');
}

function recordId(userId, key) {
  return `${String(userId)}:${createHash('sha256').update(key, 'utf8').digest('hex')}`;
}

function replay(doc) {
  if (doc.responseError) {
    const { code, message, details } = doc.responseError;
    throw new AppError(code, message, details === undefined ? {} : { details });
  }
  return { status: doc.responseStatus, body: doc.responseBody, replayed: true };
}

async function claim({ id, userId, fingerprint, clock }) {
  const leaseId = randomUUID();
  const nowMs = clock.now();
  const collection = IdempotencyKey.collection;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await collection.insertOne({
        _id: id,
        userId,
        fingerprint,
        status: 'processing',
        leaseId,
        leaseUntil: new Date(Date.now() + LEASE_MS),
        responseStatus: null,
        responseBody: null,
        responseError: null,
        createdAt: new Date(nowMs),
        completedAt: null,
        expiresAt: new Date(nowMs + IDEMPOTENCY_TTL_MS),
      });
      return { leaseId };
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
    const existing = await collection.findOne({ _id: id });
    if (!existing) continue; // expired and removed in between
    if (existing.expiresAt.getTime() <= nowMs) {
      await collection.deleteOne({ _id: id, expiresAt: existing.expiresAt });
      continue;
    }
    if (existing.fingerprint !== fingerprint) {
      throw AppError.unprocessable(
        'This Idempotency-Key was already used for a different request. Use a new key.',
      );
    }
    if (existing.status === 'completed') return { replay: replay(existing) };
    if (existing.leaseUntil && existing.leaseUntil.getTime() > Date.now()) {
      throw AppError.conflict('A request with this Idempotency-Key is still being processed');
    }
    const takeover = await collection.updateOne(
      { _id: id, status: 'processing', leaseId: existing.leaseId },
      { $set: { leaseId, leaseUntil: new Date(Date.now() + LEASE_MS) } },
    );
    if (takeover.modifiedCount === 1) return { leaseId };
  }
  throw AppError.conflict('A request with this Idempotency-Key is still being processed');
}

class LeaseLostError extends Error {}

/**
 * Run a money-moving operation at most once per (user, key).
 * @param {object} args
 * @param {{ now(): number }} args.clock
 * @param {unknown} args.userId
 * @param {string} args.key raw Idempotency-Key header
 * @param {string} args.fingerprint requestFingerprint(operation, body)
 * @param {() => Promise<void>} [args.beforeExecute] runs once, after the claim and before the
 *   transaction (e.g. consuming a step-up grant). Its errors release the claim.
 * @param {(dbSession) => Promise<{ status: number, body: unknown }>} args.execute runs inside
 *   the transaction; may run more than once (transaction retries), so database writes only.
 * @returns {Promise<{ status: number, body: unknown, replayed: boolean }>}
 */
export async function runIdempotent({ clock, userId, key, fingerprint, beforeExecute, execute }) {
  const id = recordId(userId, key);
  const claimed = await claim({ id, userId, fingerprint, clock });
  if (claimed.replay) return claimed.replay;
  const { leaseId } = claimed;
  const collection = IdempotencyKey.collection;

  const release = () => collection.deleteOne({ _id: id, leaseId, status: 'processing' });

  try {
    if (beforeExecute) await beforeExecute();
  } catch (err) {
    await release();
    throw err;
  }

  try {
    const result = await withTransaction(async (dbSession) => {
      const outcome = await execute(dbSession);
      const done = await collection.updateOne(
        { _id: id, leaseId, status: 'processing' },
        {
          $set: {
            status: 'completed',
            responseStatus: outcome.status,
            responseBody: outcome.body,
            completedAt: new Date(clock.now()),
            leaseId: null,
            leaseUntil: null,
          },
        },
        { session: dbSession },
      );
      if (done.modifiedCount !== 1) throw new LeaseLostError();
      return outcome;
    });
    return { ...result, replayed: false };
  } catch (err) {
    if (err instanceof LeaseLostError) {
      throw AppError.conflict('A request with this Idempotency-Key is still being processed');
    }
    if (isAppError(err) && STORED_ERROR_CODES.has(err.code)) {
      await collection.updateOne(
        { _id: id, leaseId, status: 'processing' },
        {
          $set: {
            status: 'completed',
            responseStatus: err.status,
            responseError: {
              code: err.code,
              message: err.message,
              ...(err.details === undefined ? {} : { details: err.details }),
            },
            completedAt: new Date(clock.now()),
            leaseId: null,
            leaseUntil: null,
          },
        },
      );
    } else {
      await release();
    }
    throw err;
  }
}

/** Send an idempotent result in the standard envelope (body = data), marking replays. */
export function sendIdempotent(res, { status, body, replayed }) {
  if (replayed) res.set('Idempotent-Replayed', 'true');
  ok(res, body, { status });
}
