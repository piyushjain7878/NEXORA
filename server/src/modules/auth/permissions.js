// Role-to-permission matrix (docs/api/auth.md section 6).
//
// Routes check permissions, never role names. Authorization is deny by default:
//   * a role that is not in the matrix has no permissions at all;
//   * a permission that is not granted explicitly is refused;
//   * anything that is not a plain string (undefined, arrays, objects, prototype keys such as
//     "__proto__" or "constructor") is refused.
//
// AUDITOR is deliberately absent. It is reserved in roles.js and nothing can assign it, but until it
// is introduced on purpose a user holding it gets no permissions. Adding it later means one new
// entry below; no caller changes.
import { ROLES } from './roles.js';

export const PERMISSIONS = Object.freeze({
  SELF_PROFILE_READ: 'self:profile:read',
  SELF_PASSWORD_CHANGE: 'self:password:change',
  SELF_SESSION_READ: 'self:session:read',
  SELF_SESSION_REVOKE: 'self:session:revoke',
  AUDIT_READ: 'audit:read',
  USER_READ_ANY: 'user:read:any',
  SESSION_REVOKE_ANY: 'session:revoke:any',
  USER_MANAGE: 'user:manage',
});

/** Every permission the application knows. */
export const ALL_PERMISSIONS = Object.freeze(Object.values(PERMISSIONS));

/** Permissions that also need an unused step-up grant at the time of use (section 6, "+step-up"). */
export const STEP_UP_PERMISSIONS = Object.freeze([
  PERMISSIONS.SESSION_REVOKE_ANY,
  PERMISSIONS.USER_MANAGE,
]);

const SELF_SERVICE = Object.freeze([
  PERMISSIONS.SELF_PROFILE_READ,
  PERMISSIONS.SELF_PASSWORD_CHANGE,
  PERMISSIONS.SELF_SESSION_READ,
  PERMISSIONS.SELF_SESSION_REVOKE,
]);

// A null-prototype object, so a role name such as "__proto__" or "toString" can never resolve to
// something inherited.
const MATRIX = Object.freeze(
  Object.assign(Object.create(null), {
    [ROLES.CUSTOMER]: SELF_SERVICE,
    [ROLES.ADMIN]: Object.freeze([
      ...SELF_SERVICE,
      PERMISSIONS.AUDIT_READ,
      PERMISSIONS.USER_READ_ANY,
      PERMISSIONS.SESSION_REVOKE_ANY,
      PERMISSIONS.USER_MANAGE,
    ]),
  }),
);

const NONE = Object.freeze([]);

/**
 * The permissions of a role, as a frozen array in a stable order. Unknown roles get none.
 * @param {unknown} role the role stored in the database (never one claimed by a client)
 * @returns {readonly string[]}
 */
export function permissionsForRole(role) {
  if (typeof role !== 'string' || !Object.hasOwn(MATRIX, role)) return NONE;
  return MATRIX[role];
}

/**
 * True only when the role is known and the permission is granted to it explicitly.
 * @param {unknown} role
 * @param {unknown} permission
 */
export function hasPermission(role, permission) {
  if (typeof permission !== 'string') return false;
  return permissionsForRole(role).includes(permission);
}

/** True when using the permission also needs a fresh step-up grant. */
export function requiresStepUp(permission) {
  return typeof permission === 'string' && STEP_UP_PERMISSIONS.includes(permission);
}
