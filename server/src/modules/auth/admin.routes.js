// /api/v1/admin routes for Phase 1 (docs/api/auth.md section 4.11): the security audit log and
// revocation of another user's sessions. Every route: bearer authentication, then a permission
// from the matrix (deny by default), then validation, then (where required) the step-up grant.
import { Router } from 'express';
import mongoose from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { ok } from '../../lib/response.js';
import { validate } from '../../middleware/validate.js';
import { authenticateBearer, authorize } from './auth.middleware.js';
import { securityEventsQuerySchema, userIdParamsSchema } from './auth.schemas.js';
import { AuthSession, SecurityEvent, User } from './models/index.js';
import { PERMISSIONS } from './permissions.js';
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
 * @param {ReturnType<import('./auth.service.js').createAuthService>} service
 */
export function adminAuthRoutes(ctx, service) {
  const router = Router();
  const bearer = authenticateBearer(ctx, service);

  router.get(
    '/security-events',
    bearer,
    authorize(ctx, PERMISSIONS.AUDIT_READ),
    validate({ query: securityEventsQuerySchema }),
    async (req, res) => {
      const { type, userId, page, pageSize } = req.validated.query;
      const filter = {};
      if (type) filter.type = type;
      if (userId) filter.userId = new mongoose.Types.ObjectId(userId);
      const [items, totalItems] = await Promise.all([
        SecurityEvent.find(filter)
          .sort({ at: -1, _id: -1 })
          .skip((page - 1) * pageSize)
          .limit(pageSize)
          .lean(),
        SecurityEvent.countDocuments(filter),
      ]);
      ok(res, items.map(toEventView), {
        meta: { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) },
      });
    },
  );

  router.post(
    '/users/:userId/sessions/revoke',
    bearer,
    authorize(ctx, PERMISSIONS.SESSION_REVOKE_ANY),
    validate({ params: userIdParamsSchema }),
    async (req, res) => {
      await consumeStepUp(ctx, req.auth.session._id); // spent even if the user is unknown
      const targetUserId = new mongoose.Types.ObjectId(req.validated.params.userId);
      if (!(await User.exists({ _id: targetUserId }))) throw AppError.notFound('User not found');

      const now = new Date(ctx.clock.now());
      const result = await AuthSession.updateMany(
        {
          userId: targetUserId,
          revokedAt: null,
          absoluteExpiresAt: mongoose.trusted({ $gt: now }),
          idleExpiresAt: mongoose.trusted({ $gt: now }),
        },
        { $set: { revokedAt: now, revokedReason: 'admin_revoked' } },
      );
      await ctx.audit.record({
        type: 'admin_sessions_revoked',
        outcome: 'success',
        severity: 'warning',
        userId: req.auth.user._id,
        sessionId: req.auth.session._id,
        req,
        details: { targetUserId: String(targetUserId), revokedCount: result.modifiedCount },
      });
      ok(res, { revokedCount: result.modifiedCount });
    },
  );

  return router;
}
