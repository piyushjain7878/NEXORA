// Roles. Routes never check role names: they check permissions (see docs/api/auth.md section 6;
// the role-to-permission matrix is added in stage 1.5).

export const ROLES = Object.freeze({
  CUSTOMER: 'CUSTOMER',
  ADMIN: 'ADMIN',
  // Reserved for a read-only auditor. Stored values may use it, but nothing in Phase 1 assigns it.
  AUDITOR: 'AUDITOR',
});

/** Every value the role field may hold. */
export const ALL_ROLES = Object.freeze(Object.values(ROLES));
