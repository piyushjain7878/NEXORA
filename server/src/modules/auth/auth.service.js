// Authentication and session service (docs/api/auth.md section 4). No Express objects except the
// request, which is passed through only to supply audit context (request ID, IP, user agent) and
// cookies. Responses and cookies are written by auth.routes.js.
import mongoose from 'mongoose';
import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../lib/errors.js';
import { createCookieSessionActions, publicUser } from './auth.token-lifecycle.js';
import { DEVICE_COOKIE, readCookie } from './cookies.js';
import { normalizeEmail } from './email.js';
import { AuthSession, User, UserCredential } from './models/index.js';
import { normalizePassword } from './password/policy.js';
import { permissionsForRole } from './permissions.js';
import { PUBLIC_REGISTRATION_ROLE } from './roles.js';
import {
  activeStepUp,
  ACTIVITY_GRANULARITY_MS,
  assertSecretCooldown,
  consumeStepUp,
  isExpired,
  isLive,
  isLocked,
  ms,
  revokeSession,
  STEP_UP_TTL_MS,
  verifySessionSecret,
} from './session.rules.js';
import { toRetryAfter } from './throttle.js';
import { isSessionId, verifyDeviceCookie } from './tokens.js';

export { publicUser };

/**
 * @param {ReturnType<import('./auth.context.js').createAuthContext>} ctx
 */
export function createAuthService(ctx) {
  const { clock, audit, hasher, throttle, keys } = ctx;
  const cookieSessions = createCookieSessionActions(ctx);

  // ---------- registration ----------

  async function register({ email, fullName, password }, req) {
    const wait = await throttle.admitRegistration(req.ip);
    if (wait > 0) throw AppError.rateLimited(toRetryAfter(wait));

    const emailNormalized = normalizeEmail(email);
    // Hash before looking at the database, so a duplicate takes as long as a new account.
    const passwordHash = await hasher.hash(normalizePassword(password));

    let createdId = null;
    try {
      createdId = await withTransaction(async (session) => {
        if (await User.exists({ emailNormalized }).session(session)) return null;
        const at = new Date(clock.now());
        const id = new mongoose.Types.ObjectId();
        await User.create(
          [
            {
              _id: id,
              email: email.trim(),
              emailNormalized,
              fullName: fullName.trim(),
              role: PUBLIC_REGISTRATION_ROLE,
              status: 'active',
              createdAt: at,
              updatedAt: at,
            },
          ],
          { session },
        );
        await UserCredential.create(
          [{ userId: id, passwordHash, passwordChangedAt: at, updatedAt: at }],
          { session },
        );
        await audit.record({
          type: 'register',
          outcome: 'success',
          userId: id,
          req,
          dbSession: session,
        });
        return id;
      });
    } catch (err) {
      if (err?.code !== 11000) throw err; // a concurrent registration of the same email
    }
    if (!createdId) {
      // Nothing changes for an existing email; the response is identical (auth.md 4.1).
      await audit.record({
        type: 'register',
        outcome: 'failure',
        req,
        details: { reason: 'not_created' },
      });
    }
  }

  // ---------- login ----------

  async function login({ email, password }, req) {
    const emailNormalized = normalizeEmail(email);
    const user = await User.findOne({ emailNormalized }).lean();
    const device = verifyDeviceCookie(keys.deviceCookie, readCookie(req, DEVICE_COOKIE));
    const deviceId = device && user && device.userId === String(user._id) ? device.deviceId : null;
    const throttleKeys = throttle.loginKeys({ emailNormalized, deviceId, ip: req.ip });

    async function refuseIfCooling() {
      const wait = await throttle.cooldownMs(throttleKeys);
      if (wait === 0) return;
      await audit.record({
        type: 'login_throttled',
        outcome: 'blocked',
        severity: 'warning',
        userId: user?._id ?? null,
        req,
      });
      throw AppError.rateLimited(toRetryAfter(wait));
    }

    await refuseIfCooling();
    return throttle.withLeases(throttleKeys, async () => {
      await refuseIfCooling(); // a concurrent attempt may have failed meanwhile
      const credential =
        user && user.status === 'active'
          ? await UserCredential.findOne({ userId: user._id }).select('+passwordHash').lean()
          : null;
      // Unknown email, disabled account and wrong password all cost one Argon2 verification.
      const verified = credential
        ? await hasher.verify(credential.passwordHash, password)
        : await hasher.verifyDummy(password);
      if (!verified) {
        await throttle.recordFailure(throttleKeys);
        await audit.record({
          type: 'login_failure',
          outcome: 'failure',
          severity: 'warning',
          userId: user?._id ?? null,
          req,
        });
        throw AppError.invalidCredentials();
      }
      await throttle.resetAfterSuccess(throttleKeys);
      return cookieSessions.startSession(user, { req, sameUserDevice: deviceId });
    });
  }

  // ---------- bearer authentication ----------

  /** Resolve the access token to { user, session, permissions } or throw 401. */
  async function authenticate(req, claims) {
    const nowMs = clock.now();
    const session = await AuthSession.findById(claims.sessionId).lean();
    if (!session || String(session.userId) !== claims.userId || !isLive(session, nowMs)) {
      throw AppError.unauthenticated();
    }
    const user = await User.findById(claims.userId).lean();
    if (!user || user.status !== 'active') throw AppError.unauthenticated();
    if (isLocked(session, nowMs)) throw AppError.sessionLocked();

    // Activity, at 60 s granularity (auth.md 1, 4.6).
    if (nowMs - ms(session.lastActivityAt) >= ACTIVITY_GRANULARITY_MS) {
      await AuthSession.updateOne(
        { _id: session._id, revokedAt: null, lockedAt: null },
        { $set: { lastActivityAt: new Date(nowMs) } },
      );
    }
    return { user, session, permissions: permissionsForRole(user.role) };
  }

  // ---------- bearer endpoints ----------

  function me({ user, session, permissions }) {
    const nowMs = clock.now();
    return {
      user: { ...publicUser(user), permissions: [...permissions] },
      session: {
        id: session._id,
        authenticatedAt: new Date(session.authenticatedAt).toISOString(),
        idleExpiresAt: new Date(session.idleExpiresAt).toISOString(),
        absoluteExpiresAt: new Date(session.absoluteExpiresAt).toISOString(),
        stepUpValidUntil: activeStepUp(session, nowMs)?.toISOString() ?? null,
      },
    };
  }

  async function logoutAll({ user, session }, req) {
    const now = new Date(clock.now());
    const result = await AuthSession.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: 'logout_all' } },
    );
    await audit.record({
      type: 'logout_all',
      outcome: 'success',
      userId: user._id,
      sessionId: session._id,
      req,
      details: { revokedCount: result.modifiedCount },
    });
  }

  async function listSessions({ user, session: current }) {
    const nowMs = clock.now();
    const sessions = await AuthSession.find({ userId: user._id, revokedAt: null })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    return sessions
      .filter((s) => !isExpired(s, nowMs))
      .map((s) => ({
        id: s._id,
        createdAt: new Date(s.createdAt).toISOString(),
        lastActiveAt: new Date(s.lastActivityAt).toISOString(),
        absoluteExpiresAt: new Date(s.absoluteExpiresAt).toISOString(),
        userAgent: s.userAgent ?? '',
        current: s._id === current._id,
      }));
  }

  async function revokeOwnSession({ user }, sessionId, req) {
    if (!isSessionId(sessionId)) throw AppError.notFound('Session not found');
    const target = await AuthSession.findOne({ _id: sessionId, userId: user._id }).lean();
    if (!target || target.revokedAt) throw AppError.notFound('Session not found');
    const revoked = await revokeSession(ctx, { sessionId, reason: 'user_revoked' });
    if (!revoked) throw AppError.notFound('Session not found');
    await audit.record({
      type: 'session_revoked',
      outcome: 'success',
      userId: user._id,
      sessionId,
      req,
      details: { reason: 'user_revoked' },
    });
  }

  async function stepUp({ user, session }, password, req) {
    const nowMs = clock.now();
    assertSecretCooldown(session, nowMs);
    const check = await verifySessionSecret(ctx, {
      userId: user._id,
      session,
      password,
      failureType: 'step_up_failure',
      req,
    });
    if (!check.ok) {
      throw check.revoked ? AppError.unauthenticated() : AppError.invalidCredentials();
    }
    const stepUpValidUntil = new Date(nowMs + STEP_UP_TTL_MS);
    const result = await AuthSession.updateOne(
      { _id: session._id, revokedAt: null },
      { $set: { stepUpValidUntil, secretFailures: 0, secretLastFailureAt: null } },
    );
    if (result.modifiedCount !== 1 && result.matchedCount !== 1) throw AppError.unauthenticated();
    await audit.record({
      type: 'step_up_success',
      outcome: 'success',
      userId: user._id,
      sessionId: session._id,
      req,
    });
    return { stepUpValidUntil: stepUpValidUntil.toISOString() };
  }

  /** POST /auth/password, after authentication, permission and validation. */
  async function changePassword({ user, session }, { currentPassword, newPassword }, req) {
    const nowMs = clock.now();
    assertSecretCooldown(session, nowMs);
    await consumeStepUp(ctx, session._id); // spent from here on, whatever happens next

    const check = await verifySessionSecret(ctx, {
      userId: user._id,
      session,
      password: currentPassword,
      failureType: 'password_change_failure',
      req,
    });
    if (!check.ok) {
      throw check.revoked ? AppError.unauthenticated() : AppError.invalidCredentials();
    }

    const passwordHash = await hasher.hash(normalizePassword(newPassword));
    await withTransaction(async (dbSession) => {
      const at = new Date(clock.now());
      await UserCredential.updateOne(
        { userId: user._id },
        { $set: { passwordHash, passwordChangedAt: at, updatedAt: at } },
        { session: dbSession },
      );
      const others = await AuthSession.updateMany(
        { userId: user._id, revokedAt: null, _id: mongoose.trusted({ $ne: session._id }) },
        { $set: { revokedAt: at, revokedReason: 'password_changed' } },
        { session: dbSession },
      );
      await audit.record({
        type: 'password_changed',
        outcome: 'success',
        userId: user._id,
        sessionId: session._id,
        req,
        details: { otherSessionsRevoked: others.modifiedCount },
        dbSession,
      });
    });
  }

  return Object.freeze({
    register,
    login,
    authenticate,
    refresh: cookieSessions.refresh,
    logout: cookieSessions.logout,
    lock: cookieSessions.lock,
    unlock: cookieSessions.unlock,
    me,
    logoutAll,
    listSessions,
    revokeOwnSession,
    stepUp,
    changePassword,
  });
}
