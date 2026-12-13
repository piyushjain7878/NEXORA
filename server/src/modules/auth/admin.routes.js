// /api/v1/admin routes for Phase 1 (docs/api/auth.md section 4.11): the security audit log and
// revocation of another user's sessions. Every route: bearer authentication, then a permission
// from the matrix (deny by default), then validation, then (where required) the step-up grant.
import { Router } from 'express';
import { ok } from '../../lib/response.js';
import { validate } from '../../middleware/validate.js';
import { createAdminAuthService, toEventView } from './admin.auth.service.js';
import { authenticateBearer, authorize } from './auth.middleware.js';
import { securityEventsQuerySchema, userIdParamsSchema } from './auth.schemas.js';
import { PERMISSIONS } from './permissions.js';

export { toEventView };

/**
 * @param {ReturnType<import('./auth.context.js').createAuthContext>} ctx
 * @param {ReturnType<import('./auth.service.js').createAuthService>} service
 */
export function adminAuthRoutes(ctx, service) {
  const router = Router();
  const bearer = authenticateBearer(ctx, service);
  const adminAuth = createAdminAuthService(ctx);

  router.get(
    '/security-events',
    bearer,
    authorize(ctx, PERMISSIONS.AUDIT_READ),
    validate({ query: securityEventsQuerySchema }),
    async (req, res) => {
      const { items, meta } = await adminAuth.listSecurityEvents(req.validated.query);
      ok(res, items, { meta });
    },
  );

  router.post(
    '/users/:userId/sessions/revoke',
    bearer,
    authorize(ctx, PERMISSIONS.SESSION_REVOKE_ANY),
    validate({ params: userIdParamsSchema }),
    async (req, res) => {
      ok(res, await adminAuth.revokeUserSessions(req.auth, req.validated.params.userId, req));
    },
  );

  return router;
}
