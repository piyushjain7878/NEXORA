// Banking permissions (Sprint B). Same rules as the Phase 1 matrix (permissions.js): routes check
// permissions, never role names; deny by default; unknown roles and non-strings get nothing.
//
// Kept as a separate matrix on purpose: the Phase 1 contract fixes the exact list GET /auth/me
// returns (QA-AUTH-RBAC-007), so these are not reported there until the contract and its QA
// expectations are updated by their owners.
//
// Separation of duties: customers act only on their own accounts; ADMIN has no customer banking
// of its own and acts on any account only through audited, step-up-protected admin endpoints.
import { ROLES } from '../auth/roles.js';

export const BANKING_PERMISSIONS = Object.freeze({
  ACCOUNT_OPEN_OWN: 'account:open:own',
  ACCOUNT_READ_OWN: 'account:read:own',
  TRANSFER_CREATE_OWN: 'transfer:create:own',
  BENEFICIARY_MANAGE_OWN: 'beneficiary:manage:own',
  NOTIFICATION_READ_OWN: 'notification:read:own',
  LEDGER_READ_ANY: 'ledger:read:any',
  ACCOUNT_MANAGE_ANY: 'account:manage:any',
  LEDGER_POST_ANY: 'ledger:post:any',
  LEDGER_REVERSE_ANY: 'ledger:reverse:any',
});

const MATRIX = Object.freeze(
  Object.assign(Object.create(null), {
    [ROLES.CUSTOMER]: Object.freeze([
      BANKING_PERMISSIONS.ACCOUNT_OPEN_OWN,
      BANKING_PERMISSIONS.ACCOUNT_READ_OWN,
      BANKING_PERMISSIONS.TRANSFER_CREATE_OWN,
      BANKING_PERMISSIONS.BENEFICIARY_MANAGE_OWN,
      BANKING_PERMISSIONS.NOTIFICATION_READ_OWN,
    ]),
    [ROLES.ADMIN]: Object.freeze([
      BANKING_PERMISSIONS.LEDGER_READ_ANY,
      BANKING_PERMISSIONS.ACCOUNT_MANAGE_ANY,
      BANKING_PERMISSIONS.LEDGER_POST_ANY,
      BANKING_PERMISSIONS.LEDGER_REVERSE_ANY,
    ]),
  }),
);

export function bankingPermissionsForRole(role) {
  if (typeof role !== 'string' || !Object.hasOwn(MATRIX, role)) return Object.freeze([]);
  return MATRIX[role];
}

export function hasBankingPermission(role, permission) {
  if (typeof permission !== 'string') return false;
  return bankingPermissionsForRole(role).includes(permission);
}
