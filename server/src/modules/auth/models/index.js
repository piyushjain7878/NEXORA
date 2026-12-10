// Auth data models. Importing this module registers every auth model with Mongoose.
import { AuthSession } from './authSession.model.js';
import { AuthThrottle } from './authThrottle.model.js';
import { RefreshToken } from './refreshToken.model.js';
import { SecurityEvent } from './securityEvent.model.js';
import { SystemBootstrap } from './systemBootstrap.model.js';
import { User } from './user.model.js';
import { UserCredential } from './userCredential.model.js';

export { SESSION_REVOKED_REASONS } from './authSession.model.js';
export { THROTTLE_SCOPES } from './authThrottle.model.js';
export { EVENT_OUTCOMES, EVENT_SEVERITIES, SECURITY_EVENT_TYPES } from './securityEvent.model.js';
export { BOOTSTRAP_IDS } from './systemBootstrap.model.js';
export { USER_STATUSES } from './user.model.js';
export {
  AuthSession,
  AuthThrottle,
  RefreshToken,
  SecurityEvent,
  SystemBootstrap,
  User,
  UserCredential,
};

export const AUTH_MODELS = Object.freeze([
  AuthSession,
  AuthThrottle,
  RefreshToken,
  SecurityEvent,
  SystemBootstrap,
  User,
  UserCredential,
]);

/**
 * Create every auth collection and index. Run at startup, before the first request, so that
 * uniqueness is enforced from the start and no transaction ever has to create a collection.
 */
export async function ensureAuthIndexes() {
  await Promise.all(AUTH_MODELS.map((model) => model.createIndexes()));
}
