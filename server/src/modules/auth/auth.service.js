// Authentication and session service (docs/api/auth.md section 4). No Express objects except the
// request, which is passed through only to supply audit context (request ID, IP, user agent) and
// cookies. Responses and cookies are written by auth.routes.js.
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../lib/errors.js';
import { truncateUserAgent } from './audit.js';
import { DEVICE_COOKIE, readCookie, REFRESH_COOKIE } from './cookies.js';
import { normalizeEmail } from './email.js';
import { AuthSession, RefreshToken, User, UserCredential } from './models/index.js';
import { normalizePassword } from './password/policy.js';
import { permissionsForRole } from './permissions.js';
import { PUBLIC_REGISTRATION_ROLE } from './roles.js';
import {
  activeStepUp,
  assertSecretCooldown,
  consumeStepUp,
  isExpired,
  isLive,
  isLocked,
  issueAccessToken,
  nextIdleExpiry,
  recordSecretFailure,
  REFRESH_GRACE_MS,
  revokeSession,
  STEP_UP_TTL_MS,
} from './session.rules.js';
import { toRetryAfter } from './throttle.js';
import {
  hashRefreshToken,
  isRefreshTokenFormat,
  isSessionId,
  newDeviceId,
  newRefreshToken,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  signDeviceCookie,
  verifyDeviceCookie,
} from './tokens.js';

const ms = (date) => new Date(date).getTime();

export function publicUser(user) {
  return { id: String(user._id), email: user.email, fullName: user.fullName, role: user.role };
}

/**
 * @param {ReturnType<import('./auth.context.js').createAuthContext>} ctx
 */
export function createAuthService(ctx) {
  const { clock, audit, hasher, throttle, keys } = ctx;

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
      return startSession(user, { req, sameUserDevice: deviceId });
    });
  }

  async function startSession(user, { req, sameUserDevice }) {
    const nowMs = clock.now();
    const now = new Date(nowMs);
    const absoluteExpiresAt = new Date(nowMs + SESSION_ABSOLUTE_MS);
    const session = {
      _id: randomUUID(),
      userId: user._id,
      createdAt: now,
      authenticatedAt: now,
      absoluteExpiresAt,
      idleExpiresAt: new Date(Math.min(nowMs + SESSION_IDLE_MS, absoluteExpiresAt.getTime())),
      lastActivityAt: now,
      currentGeneration: 0,
      userAgent: truncateUserAgent(req.get('user-agent')) ?? '',
      ipHash: audit.hashIp(req.ip),
    };
    const refreshToken = newRefreshToken();
    const previous = readCookie(req, REFRESH_COOKIE);

    await withTransaction(async (dbSession) => {
      // An incoming refresh cookie is never proof of identity (auth.md 4.2). Only a live session
      // of the SAME user is retired; another user's session is left alone.
      if (isRefreshTokenFormat(previous)) {
        const old = await RefreshToken.findOne({ tokenHash: hashRefreshToken(previous) })
          .session(dbSession)
          .lean();
        if (old && String(old.userId) === String(user._id)) {
          const revoked = await revokeSession(ctx, {
            sessionId: old.sessionId,
            reason: 'replaced_by_login',
            dbSession,
          });
          if (revoked) {
            await audit.record({
              type: 'session_revoked',
              outcome: 'success',
              userId: user._id,
              sessionId: old.sessionId,
              req,
              details: { reason: 'replaced_by_login' },
              dbSession,
            });
          }
        }
      }
      await AuthSession.create([session], { session: dbSession });
      await RefreshToken.create(
        [
          {
            tokenHash: hashRefreshToken(refreshToken),
            sessionId: session._id,
            userId: user._id,
            generation: 0,
            issuedAt: now,
          },
        ],
        { session: dbSession },
      );
      await audit.record({
        type: 'login_success',
        outcome: 'success',
        userId: user._id,
        sessionId: session._id,
        req,
        dbSession,
      });
    });

    const access = await issueAccessToken(ctx, session, nowMs);
    const deviceCookie = signDeviceCookie(keys.deviceCookie, {
      deviceId: sameUserDevice ?? newDeviceId(),
      userId: String(user._id),
    });
    return {
      body: {
        accessToken: access.accessToken,
        accessTokenExpiresAt: access.expiresAt.toISOString(),
        user: publicUser(user),
        session: { id: session._id, absoluteExpiresAt: absoluteExpiresAt.toISOString() },
      },
      refreshToken,
      refreshMaxAgeMs: ms(session.idleExpiresAt) - nowMs,
      deviceCookie,
    };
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
    if (nowMs - ms(session.lastActivityAt) >= 60_000) {
      await AuthSession.updateOne(
        { _id: session._id, revokedAt: null, lockedAt: null },
        { $set: { lastActivityAt: new Date(nowMs) } },
      );
    }
    return { user, session, permissions: permissionsForRole(user.role) };
  }

  // ---------- refresh-cookie endpoints ----------

  /**
   * Find the session a refresh cookie belongs to and classify the token.
   * kind: invalid | dead | current | grace | reuse
   */
  async function classifyCookie(raw, dbSession, nowMs) {
    if (!isRefreshTokenFormat(raw)) return { kind: 'invalid' };
    const query = RefreshToken.findOne({ tokenHash: hashRefreshToken(raw) });
    const token = await (dbSession ? query.session(dbSession) : query).lean();
    if (!token) return { kind: 'invalid' };
    const sQuery = AuthSession.findById(token.sessionId);
    const session = await (dbSession ? sQuery.session(dbSession) : sQuery).lean();
    if (!session || session.revokedAt || isExpired(session, nowMs)) {
      return { kind: 'dead', token, session };
    }
    if (token.generation === session.currentGeneration) return { kind: 'current', token, session };
    if (
      token.generation === session.currentGeneration - 1 &&
      token.rotatedAt &&
      nowMs < ms(token.rotatedAt) + REFRESH_GRACE_MS
    ) {
      return { kind: 'grace', token, session };
    }
    return { kind: 'reuse', token, session };
  }

  async function revokeForReuse({ token, session, req, dbSession }) {
    await revokeSession(ctx, { sessionId: session._id, reason: 'refresh_token_reuse', dbSession });
    await audit.record({
      type: 'refresh_token_reuse',
      outcome: 'blocked',
      severity: 'high',
      userId: token.userId,
      sessionId: session._id,
      req,
      details: {
        presentedGeneration: token.generation,
        currentGeneration: session.currentGeneration,
      },
      dbSession,
    });
  }

  /**
   * Rotate the current token inside a transaction: compare-and-swap on currentGeneration, mark
   * the old token rotated, store the successor. Returns the updated session or null on a lost race.
   */
  async function rotate({ token, session, dbSession, nowMs, extraSet = {} }) {
    const now = new Date(nowMs);
    const idleExpiresAt = nextIdleExpiry(session, nowMs);
    const generation = session.currentGeneration + 1;
    const cas = await AuthSession.updateOne(
      { _id: session._id, currentGeneration: session.currentGeneration, revokedAt: null },
      { $set: { currentGeneration: generation, idleExpiresAt, ...extraSet } },
      { session: dbSession },
    );
    if (cas.modifiedCount !== 1) return null;
    await RefreshToken.updateOne(
      { _id: token._id },
      { $set: { rotatedAt: now } },
      { session: dbSession },
    );
    const refreshToken = newRefreshToken();
    await RefreshToken.create(
      [
        {
          tokenHash: hashRefreshToken(refreshToken),
          sessionId: session._id,
          userId: session.userId,
          generation,
          issuedAt: now,
        },
      ],
      { session: dbSession },
    );
    return {
      refreshToken,
      session: { ...session, ...extraSet, currentGeneration: generation, idleExpiresAt },
    };
  }

  async function issueAfterRotation(rotated, nowMs) {
    const access = await issueAccessToken(ctx, rotated.session, nowMs);
    return {
      body: {
        accessToken: access.accessToken,
        accessTokenExpiresAt: access.expiresAt.toISOString(),
      },
      refreshToken: rotated.refreshToken,
      refreshMaxAgeMs: ms(rotated.session.idleExpiresAt) - nowMs,
    };
  }

  /**
   * POST /auth/refresh. Returns { result } on success, or { error, clearCookie } to send.
   */
  async function refresh(req) {
    const raw = readCookie(req, REFRESH_COOKIE);
    const outcome = await withTransaction(async (dbSession) => {
      const nowMs = clock.now();
      const found = await classifyCookie(raw, dbSession, nowMs);
      switch (found.kind) {
        case 'invalid':
        case 'dead':
          return { kind: 'unauthenticated', found };
        case 'grace':
          await audit.record({
            type: 'refresh_race',
            outcome: 'blocked',
            severity: 'info',
            userId: found.token.userId,
            sessionId: found.session._id,
            req,
            dbSession,
          });
          return { kind: 'conflict' };
        case 'reuse':
          await revokeForReuse({ ...found, req, dbSession });
          return { kind: 'unauthenticated' };
        default:
          break;
      }
      if (isLocked(found.session, nowMs)) return { kind: 'locked' };
      const rotated = await rotate({ ...found, dbSession, nowMs });
      if (!rotated) return { kind: 'conflict' };
      await audit.record({
        type: 'token_rotated',
        outcome: 'success',
        userId: found.token.userId,
        sessionId: found.session._id,
        req,
        dbSession,
      });
      return { kind: 'rotated', rotated, nowMs };
    });

    if (outcome.kind === 'rotated') {
      return { result: await issueAfterRotation(outcome.rotated, outcome.nowMs) };
    }
    if (outcome.kind === 'conflict') return { error: AppError.refreshConflict() };
    if (outcome.kind === 'locked') return { error: AppError.sessionLocked() };
    await audit.record({
      type: 'refresh_failure',
      outcome: 'failure',
      userId: outcome.found?.token?.userId ?? null,
      sessionId: outcome.found?.session?._id ?? null,
      req,
    });
    return { error: AppError.unauthenticated(), clearCookie: true };
  }

  /** POST /auth/logout: revoke the session owning the cookie (current or just-replaced token). */
  async function logout(req) {
    const nowMs = clock.now();
    const found = await classifyCookie(readCookie(req, REFRESH_COOKIE), null, nowMs);
    if (found.session && !found.session.revokedAt) {
      const g = found.token.generation;
      const current = found.session.currentGeneration;
      if (g === current || g === current - 1) {
        const revoked = await revokeSession(ctx, {
          sessionId: found.session._id,
          reason: 'logout',
        });
        if (revoked) {
          await audit.record({
            type: 'logout',
            outcome: 'success',
            userId: found.session.userId,
            sessionId: found.session._id,
            req,
          });
        }
      }
    }
  }

  /** POST /auth/lock: lock the session owning the cookie. Always succeeds. */
  async function lock(req) {
    const nowMs = clock.now();
    const found = await classifyCookie(readCookie(req, REFRESH_COOKIE), null, nowMs);
    if (found.kind !== 'current' && found.kind !== 'grace') return;
    const result = await AuthSession.updateOne(
      { _id: found.session._id, revokedAt: null, lockedAt: null },
      { $set: { lockedAt: new Date(nowMs) } },
    );
    if (result.modifiedCount === 1) {
      await audit.record({
        type: 'session_locked',
        outcome: 'success',
        userId: found.session.userId,
        sessionId: found.session._id,
        req,
      });
    }
  }

  /** POST /auth/unlock. Returns { result } or { error, clearCookie }. */
  async function unlock(req, password) {
    const nowMs = clock.now();
    const found = await classifyCookie(readCookie(req, REFRESH_COOKIE), null, nowMs);
    if (found.kind === 'invalid' || found.kind === 'dead') {
      return { error: AppError.unauthenticated(), clearCookie: true };
    }
    if (found.kind === 'grace') return { error: AppError.refreshConflict() };
    if (found.kind === 'reuse') {
      await revokeForReuse({ ...found, req });
      return { error: AppError.unauthenticated(), clearCookie: true };
    }

    const { session, token } = found;
    assertSecretCooldown(session, nowMs);
    const credential = await UserCredential.findOne({ userId: session.userId })
      .select('+passwordHash')
      .lean();
    const verified = credential ? await hasher.verify(credential.passwordHash, password) : false;
    if (!verified) {
      const { revoked } = await recordSecretFailure(ctx, { session, type: 'unlock_failure', req });
      if (revoked) return { error: AppError.unauthenticated(), clearCookie: true };
      return { error: AppError.invalidCredentials() };
    }

    const now = new Date(nowMs);
    const rotated = await withTransaction(async (dbSession) => {
      const result = await rotate({
        token,
        session,
        dbSession,
        nowMs,
        extraSet: {
          lockedAt: null,
          lastActivityAt: now,
          secretFailures: 0,
          secretLastFailureAt: null,
        },
      });
      if (result) {
        await audit.record({
          type: 'session_unlocked',
          outcome: 'success',
          userId: session.userId,
          sessionId: session._id,
          req,
          dbSession,
        });
      }
      return result;
    });
    if (!rotated) return { error: AppError.refreshConflict() };
    return { result: await issueAfterRotation(rotated, nowMs) };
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
    const credential = await UserCredential.findOne({ userId: user._id })
      .select('+passwordHash')
      .lean();
    const verified = credential ? await hasher.verify(credential.passwordHash, password) : false;
    if (!verified) {
      const { revoked } = await recordSecretFailure(ctx, { session, type: 'step_up_failure', req });
      throw revoked ? AppError.unauthenticated() : AppError.invalidCredentials();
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

    const credential = await UserCredential.findOne({ userId: user._id })
      .select('+passwordHash')
      .lean();
    const verified = credential
      ? await hasher.verify(credential.passwordHash, currentPassword)
      : false;
    if (!verified) {
      const { revoked } = await recordSecretFailure(ctx, {
        session,
        type: 'password_change_failure',
        req,
      });
      throw revoked ? AppError.unauthenticated() : AppError.invalidCredentials();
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
    refresh,
    logout,
    lock,
    unlock,
    me,
    logoutAll,
    listSessions,
    revokeOwnSession,
    stepUp,
    changePassword,
  });
}
