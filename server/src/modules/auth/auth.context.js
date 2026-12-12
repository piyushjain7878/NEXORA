// Everything the auth module needs per application instance, built once in createApp():
// derived keys, the audit service, the password hasher, throttling and the coarse limiter.
import { createAuditService } from './audit.js';
import { deriveAuthKeys } from './keys.js';
import { createPasswordHasher } from './password/hasher.js';
import { createCoarseLimiter, createThrottle } from './throttle.js';

/**
 * @param {{ config: ReturnType<import('../../config/env.js').loadEnv>,
 *   clock: import('../../lib/clock.js').Clock, hasher?: ReturnType<typeof createPasswordHasher> }} deps
 */
export function createAuthContext({ config, clock, hasher }) {
  const keys = deriveAuthKeys(config.auth.secret);
  return Object.freeze({
    clock,
    keys,
    cookieSecure: config.auth.cookieSecure,
    clientOrigins: config.clientOrigins,
    audit: createAuditService({ clock, ipHashKey: keys.ipHash }),
    hasher: hasher ?? createPasswordHasher(),
    throttle: createThrottle({ clock, throttleKey: keys.throttleKey }),
    coarseLimiter: createCoarseLimiter({ clock, limit: config.auth.rateLimitPerMinute }),
  });
}
