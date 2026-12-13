// Session creation and refresh-cookie lifecycle: login session creation, token classification,
// compare-and-swap rotation with grace window and reuse detection, logout, lock and unlock.
import { randomUUID } from 'node:crypto';
import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../lib/errors.js';
import { truncateUserAgent } from './audit.js';
import { readCookie, REFRESH_COOKIE } from './cookies.js';
import { AuthSession, RefreshToken } from './models/index.js';
import {
  assertSecretCooldown,
  isExpired,
  isLocked,
  issueAccessToken,
  ms,
  nextIdleExpiry,
  REFRESH_GRACE_MS,
  revokeSession,
  verifySessionSecret,
} from './session.rules.js';
import {
  hashRefreshToken,
  isRefreshTokenFormat,
  newDeviceId,
  newRefreshToken,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  signDeviceCookie,
} from './tokens.js';

export function publicUser(user) {
  return { id: String(user._id), email: user.email, fullName: user.fullName, role: user.role };
}

/**
 * @param {ReturnType<import('./auth.context.js').createAuthContext>} ctx
 */
export function createCookieSessionActions(ctx) {
  const { clock, audit, keys } = ctx;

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
    const check = await verifySessionSecret(ctx, {
      userId: session.userId,
      session,
      password,
      failureType: 'unlock_failure',
      req,
    });
    if (!check.ok) {
      if (check.revoked) return { error: AppError.unauthenticated(), clearCookie: true };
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

  return Object.freeze({ startSession, refresh, logout, lock, unlock });
}
