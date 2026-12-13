// Roles. Routes never check role names: they check permissions (see docs/api/auth.md section 6
// and the role-to-permission matrix in permissions.js).

export const ROLES = Object.freeze({
  CUSTOMER: 'CUSTOMER',
  ADMIN: 'ADMIN',
  // Reserved for a read-only auditor. Stored values may use it, but nothing in Phase 1 assigns it.
  AUDITOR: 'AUDITOR',
});

/** Every value the role field may hold. */
export const ALL_ROLES = Object.freeze(Object.values(ROLES));

/**
 * The only role public registration may produce. Registration never takes a role from the
 * request; ADMIN comes only from the one-time bootstrap (admin-bootstrap.js, `npm run seed:admin`).
 */
export const PUBLIC_REGISTRATION_ROLE = ROLES.CUSTOMER;
