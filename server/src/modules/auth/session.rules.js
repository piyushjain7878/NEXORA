// Session state rules shared by every auth operation (docs/api/auth.md sections 1 and 4).
// Pure functions of a session document and "now" from the injected clock.
import mongoose from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { AuthSession, UserCredential } from './models/index.js';
import { signAccessToken, SESSION_IDLE_MS } from './tokens.js';
import { emailDelayMs, remainingWaitMs, toRetryAfter, DECAY_MS } from './throttle.js';

export const LOCK_AFTER_MS = 15 * 60_000;
export const ACTIVITY_GRANULARITY_MS = 60_000;
export const REFRESH_GRACE_MS = 10_000;
export const STEP_UP_TTL_MS = 300_000;
export const SECRET_FAILURE_LIMIT = 5;

export const ms = (date) => (date ? new Date(date).getTime() : null);

/** Past its idle or absolute expiry (now >= expiresAt). */
export const isExpired = (session, nowMs) =>
  nowMs >= ms(session.absoluteExpiresAt) || nowMs >= ms(session.idleExpiresAt);

/** Live = exists, not revoked, not expired. A locked session is still live. */
export const isLive = (session, nowMs) =>
  Boolean(session) && !session.revokedAt && !isExpired(session, nowMs);

/** Locked explicitly, or 15 minutes after the last recorded activity. */
export const isLocked = (session, nowMs) =>
  Boolean(session.lockedAt) || nowMs >= ms(session.lastActivityAt) + LOCK_AFTER_MS;

export const nextIdleExpiry = (session, nowMs) =>
  new Date(Math.min(nowMs + SESSION_IDLE_MS, ms(session.absoluteExpiresAt)));

/** Refresh cookie lifetime: until the earlier of the idle and absolute expiry. */
export const refreshMaxAgeMs = (session, nowMs) =>
  Math.min(ms(session.idleExpiresAt), ms(session.absoluteExpiresAt)) - nowMs;

/** The step-up grant, if still usable. */
export const activeStepUp = (session, nowMs) =>
  session.stepUpValidUntil && nowMs < ms(session.stepUpValidUntil)
    ? new Date(session.stepUpValidUntil)
    : null;

export async function issueAccessToken(ctx, session, nowMs) {
  return signAccessToken(ctx.keys.accessToken, {
    userId: session.userId,
    sessionId: session._id,
    nowMs,
    absoluteExpiresAt: new Date(session.absoluteExpiresAt),
  });
}

/** 429 when the per-session step-up/unlock counter is cooling down. */
export function assertSecretCooldown(session, nowMs) {
  const wait = remainingWaitMs(
    { failures: session.secretFailures, lastFailureAt: session.secretLastFailureAt },
    nowMs,
    emailDelayMs,
  );
  if (wait > 0) throw AppError.rateLimited(toRetryAfter(wait));
}

/**
 * Count one wrong step-up / unlock / current password on the session. The 5th consecutive failure
 * revokes the session.
 * @returns {Promise<{ revoked: boolean }>}
 */
export async function recordSecretFailure(ctx, { session, type, req }) {
  const now = new Date(ctx.clock.now());
  const cutoff = new Date(now.getTime() - DECAY_MS);
  const updated = await AuthSession.collection.findOneAndUpdate(
    { _id: session._id, revokedAt: null },
    [
      {
        $set: {
          secretFailures: {
            $cond: [
              { $gt: [{ $ifNull: ['$secretLastFailureAt', new Date(0)] }, cutoff] },
              { $add: [{ $ifNull: ['$secretFailures', 0] }, 1] },
              1,
            ],
          },
          secretLastFailureAt: now,
        },
      },
    ],
    { returnDocument: 'after' },
  );
  await ctx.audit.record({
    type,
    outcome: 'failure',
    severity: 'warning',
    userId: session.userId,
    sessionId: session._id,
    req,
  });
  if (!updated) return { revoked: true };
  if (updated.secretFailures >= SECRET_FAILURE_LIMIT) {
    await revokeSession(ctx, { sessionId: session._id, reason: 'secret_failures' });
    await ctx.audit.record({
      type: 'session_revoked',
      outcome: 'success',
      severity: 'high',
      userId: session.userId,
      sessionId: session._id,
      req,
      details: { reason: 'secret_failures' },
    });
    return { revoked: true };
  }
  return { revoked: false };
}

/**
 * Verify a user's password for unlock / step-up / password change, recording any failure on the
 * session counter and revoking the session on the 5th consecutive failure.
 */
export async function verifySessionSecret(ctx, { userId, session, password, failureType, req }) {
  const credential = await UserCredential.findOne({ userId }).select('+passwordHash').lean();
  const verified = credential ? await ctx.hasher.verify(credential.passwordHash, password) : false;
  if (verified) return { ok: true, revoked: false };
  const { revoked } = await recordSecretFailure(ctx, { session, type: failureType, req });
  return { ok: false, revoked };
}

/** Revoke one session if it is not revoked yet. Returns true when this call revoked it. */
export async function revokeSession(ctx, { sessionId, reason, dbSession }) {
  const now = new Date(ctx.clock.now());
  const result = await AuthSession.updateOne(
    { _id: sessionId, revokedAt: null },
    { $set: { revokedAt: now, revokedReason: reason } },
    dbSession ? { session: dbSession } : {},
  );
  return result.modifiedCount === 1;
}

/**
 * Atomically accept and spend the session's step-up grant (single use, auth.md 4.9 step 4).
 * Of two concurrent requests sharing one grant, at most one gets it.
 */
export async function consumeStepUp(ctx, sessionId) {
  const now = new Date(ctx.clock.now());
  const result = await AuthSession.updateOne(
    {
      _id: sessionId,
      revokedAt: null,
      stepUpValidUntil: mongoose.trusted({ $gt: now }),
    },
    { $set: { stepUpValidUntil: null } },
  );
  if (result.modifiedCount !== 1) throw AppError.stepUpRequired();
}
