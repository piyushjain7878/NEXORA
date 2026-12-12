// /api/v1/auth routes (docs/api/auth.md section 4). Thin HTTP layer: validation, cookies and the
// response envelope; the rules live in auth.service.js.
import { Router } from 'express';
import { toValidationDetails, validate } from '../../middleware/validate.js';
import { AppError } from '../../lib/errors.js';
import { ok } from '../../lib/response.js';
import {
  authenticateBearer,
  authorize,
  csrfGuard,
  requireAllowedOrigin,
} from './auth.middleware.js';
import {
  changePasswordSchema,
  loginSchema,
  passwordOnlySchema,
  registerSchema,
} from './auth.schemas.js';
import { clearRefreshCookie, setDeviceCookie, setRefreshCookie } from './cookies.js';
import { PERMISSIONS } from './permissions.js';

const REGISTER_ACCEPTED = Object.freeze({
  status: 'accepted',
  message: 'If this email address can be registered, the account is ready. Please sign in.',
});

const noContent = (res) => res.status(204).end();

/**
 * @param {ReturnType<import('./auth.context.js').createAuthContext>} ctx
 * @param {ReturnType<import('./auth.service.js').createAuthService>} service
 */
export function authRoutes(ctx, service) {
  const router = Router();
  const secure = ctx.cookieSecure;
  const bearer = authenticateBearer(ctx, service);
  const csrf = csrfGuard(ctx);
  const origin = requireAllowedOrigin(ctx);
  const can = (permission) => authorize(ctx, permission);

  function sendRotated(res, outcome) {
    if (outcome.error) {
      if (outcome.clearCookie) clearRefreshCookie(res, { secure });
      throw outcome.error;
    }
    const { result } = outcome;
    setRefreshCookie(res, { value: result.refreshToken, maxAgeMs: result.refreshMaxAgeMs, secure });
    ok(res, result.body);
  }

  // Coarse per-IP limit across every /auth endpoint; refused requests count too.
  router.use(ctx.coarseLimiter);

  router.post('/register', origin, validate({ body: registerSchema }), async (req, res) => {
    await service.register(req.validated.body, req);
    ok(res, REGISTER_ACCEPTED, { status: 202 });
  });

  router.post('/login', origin, validate({ body: loginSchema }), async (req, res) => {
    const result = await service.login(req.validated.body, req);
    setRefreshCookie(res, { value: result.refreshToken, maxAgeMs: result.refreshMaxAgeMs, secure });
    setDeviceCookie(res, { value: result.deviceCookie, secure });
    ok(res, result.body);
  });

  router.post('/refresh', csrf, async (req, res) => {
    sendRotated(res, await service.refresh(req));
  });

  router.post('/logout', csrf, async (req, res) => {
    await service.logout(req);
    clearRefreshCookie(res, { secure });
    noContent(res);
  });

  router.post('/lock', csrf, async (req, res) => {
    await service.lock(req);
    noContent(res);
  });

  router.post('/unlock', csrf, validate({ body: passwordOnlySchema }), async (req, res) => {
    sendRotated(res, await service.unlock(req, req.validated.body.password));
  });

  router.post('/logout-all', bearer, async (req, res) => {
    await service.logoutAll(req.auth, req);
    clearRefreshCookie(res, { secure });
    noContent(res);
  });

  router.post('/activity', bearer, (_req, res) => noContent(res));

  router.get('/me', bearer, can(PERMISSIONS.SELF_PROFILE_READ), (req, res) => {
    ok(res, service.me(req.auth));
  });

  router.get('/sessions', bearer, can(PERMISSIONS.SELF_SESSION_READ), async (req, res) => {
    ok(res, await service.listSessions(req.auth));
  });

  router.delete(
    '/sessions/:sessionId',
    bearer,
    can(PERMISSIONS.SELF_SESSION_REVOKE),
    async (req, res) => {
      await service.revokeOwnSession(req.auth, req.params.sessionId, req);
      noContent(res);
    },
  );

  router.post('/step-up', bearer, validate({ body: passwordOnlySchema }), async (req, res) => {
    ok(res, await service.stepUp(req.auth, req.validated.body.password, req));
  });

  // Order (auth.md 4.9): authenticate, permission, validate, then consume the step-up grant.
  router.post('/password', bearer, can(PERMISSIONS.SELF_PASSWORD_CHANGE), async (req, res) => {
    const parsed = changePasswordSchema(req.auth.user.emailNormalized).safeParse(req.body ?? {});
    if (!parsed.success) {
      throw AppError.validation(
        'Request validation failed',
        toValidationDetails(parsed.error.issues, 'body'),
      );
    }
    await service.changePassword(req.auth, parsed.data, req);
    noContent(res);
  });

  return router;
}
