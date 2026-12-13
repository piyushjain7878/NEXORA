// Administrative auth operations (docs/api/auth.md section 4.11): querying the security audit
// log and revoking another user's active sessions.
import mongoose from 'mongoose';
import { toObjectId } from '../../db/query.js';
import { AppError } from '../../lib/errors.js';
import { pageMeta } from '../../lib/response.js';
import { AuthSession, SecurityEvent, User } from './models/index.js';
import { consumeStepUp } from './session.rules.js';

export function toEventView(event) {
  return {
    id: String(event._id),
    type: event.type,
    outcome: event.outcome,
    severity: event.severity,
    userId: event.userId ? String(event.userId) : null,
    sessionId: event.sessionId ?? null,
    requestId: event.requestId ?? null,
    at: new Date(event.at).toISOString(),
    details: event.details ?? {},
  };
}

/**
 * @param {ReturnType<import('./auth.context.js').createAuthContext>} ctx
 */
export function createAdminAuthService(ctx) {
  const { clock, audit } = ctx;

  async function listSecurityEvents({ type, userId, page, pageSize }) {
    const filter = {};
    if (type) filter.type = type;
    if (userId) filter.userId = toObjectId(userId);
    const [items, totalItems] = await Promise.all([
      SecurityEvent.find(filter)
        .sort({ at: -1, _id: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      SecurityEvent.countDocuments(filter),
    ]);
    return {
      items: items.map(toEventView),
      meta: pageMeta(page, pageSize, totalItems),
    };
  }

  async function revokeUserSessions(auth, userId, req) {
    // Spent even if the target user is unknown (docs/api/auth.md / QA-AUTH-RBAC-006).
    await consumeStepUp(ctx, auth.session._id);
    const targetUserId = toObjectId(userId);
    if (!(await User.exists({ _id: targetUserId }))) throw AppError.notFound('User not found');

    const now = new Date(clock.now());
    const result = await AuthSession.updateMany(
      {
        userId: targetUserId,
        revokedAt: null,
        absoluteExpiresAt: mongoose.trusted({ $gt: now }),
        idleExpiresAt: mongoose.trusted({ $gt: now }),
      },
      { $set: { revokedAt: now, revokedReason: 'admin_revoked' } },
    );
    await audit.record({
      type: 'admin_sessions_revoked',
      outcome: 'success',
      severity: 'warning',
      userId: auth.user._id,
      sessionId: auth.session._id,
      req,
      details: { targetUserId: String(targetUserId), revokedCount: result.modifiedCount },
    });
    return { revokedCount: result.modifiedCount };
  }

  return Object.freeze({ listSecurityEvents, revokeUserSessions });
}
