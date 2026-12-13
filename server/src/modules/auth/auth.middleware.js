// Auth middleware (docs/api/auth.md sections 3, 4.9 and 5).
import { AppError } from '../../lib/errors.js';
import { CLIENT_HEADER, CLIENT_HEADER_VALUE } from '../../lib/httpHeaders.js';
import { hasPermission } from './permissions.js';
import { verifyAccessToken } from './tokens.js';

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/;

async function reject(ctx, req, reason) {
  await ctx.audit.record({
    type: 'csrf_rejected',
    outcome: 'blocked',
    severity: 'warning',
    req,
    details: { reason, route: req.baseUrl + req.path },
  });
  throw AppError.forbidden('Request refused');
}

/** Login and registration: refuse a present Origin that is not allowed (absent is fine). */
export function requireAllowedOrigin(ctx) {
  return async function allowedOrigin(req, _res, next) {
    const origin = req.get('origin');
    if (origin !== undefined && !ctx.clientOrigins.includes(origin)) {
      await reject(ctx, req, 'origin_not_allowed');
    }
    next();
  };
}

/**
 * Cookie endpoints (refresh, logout, lock, unlock): the Origin must be present and exactly an
 * allowed origin, AND the custom client header must be present. A cross-site form cannot set the
 * header, and a cross-origin script cannot send it without a preflight that only allowed origins
 * pass.
 */
export function csrfGuard(ctx) {
  return async function csrf(req, _res, next) {
    const origin = req.get('origin');
    if (origin === undefined || !ctx.clientOrigins.includes(origin)) {
      await reject(ctx, req, origin === undefined ? 'origin_missing' : 'origin_not_allowed');
    }
    if (req.get(CLIENT_HEADER) !== CLIENT_HEADER_VALUE) {
      await reject(ctx, req, 'client_header_missing');
    }
    next();
  };
}

/**
 * Bearer authentication: a valid access token for a live, unlocked session of an active user.
 * Cookies are never accepted here. Sets req.auth = { user, session, permissions }.
 */
export function authenticateBearer(ctx, service) {
  return async function bearer(req, _res, next) {
    const match = BEARER.exec(req.get('authorization') ?? '');
    if (!match) throw AppError.unauthenticated();
    const claims = await verifyAccessToken(ctx.keys.accessToken, match[1], ctx.clock.now());
    if (!claims) throw AppError.unauthenticated();
    req.auth = await service.authenticate(req, claims);
    next();
  };
}

/**
 * Deny by default: the role stored in the database must hold the permission.
 * @param {(role: unknown, permission: string) => boolean} [check] the matrix to consult
 *   (the Phase 1 matrix by default; banking routes pass hasBankingPermission)
 */
export function authorize(ctx, permission, check = hasPermission) {
  return async function authorizeMiddleware(req, _res, next) {
    const auth = req.auth;
    if (!auth || !check(auth.user.role, permission)) {
      await ctx.audit.record({
        type: 'authz_denied',
        outcome: 'blocked',
        severity: 'warning',
        userId: auth?.user?._id ?? null,
        sessionId: auth?.session?._id ?? null,
        req,
        details: { permission, method: req.method, route: req.baseUrl + req.route?.path },
      });
      throw AppError.forbidden();
    }
    next();
  };
}
