// Developer tests for the role-to-permission matrix. (Not independent QA.)
import {
  ALL_PERMISSIONS,
  hasPermission,
  PERMISSIONS,
  permissionsForRole,
  requiresStepUp,
  STEP_UP_PERMISSIONS,
} from '../../src/modules/auth/permissions.js';
import { PUBLIC_REGISTRATION_ROLE, ROLES } from '../../src/modules/auth/roles.js';
import { User } from '../../src/modules/auth/models/index.js';

const SELF = [
  'self:password:change',
  'self:profile:read',
  'self:session:read',
  'self:session:revoke',
];
const ADMIN_ONLY = ['audit:read', 'session:revoke:any', 'user:manage', 'user:read:any'];

describe('the matrix matches docs/api/auth.md section 6', () => {
  it('knows exactly the eight contract permissions', () => {
    expect([...ALL_PERMISSIONS].sort()).toEqual([...SELF, ...ADMIN_ONLY].sort());
  });

  it('gives CUSTOMER the self-service permissions only', () => {
    expect([...permissionsForRole(ROLES.CUSTOMER)].sort()).toEqual(SELF);
    for (const permission of ADMIN_ONLY) {
      expect(hasPermission(ROLES.CUSTOMER, permission)).toBe(false);
    }
  });

  it('gives ADMIN every permission', () => {
    expect([...permissionsForRole(ROLES.ADMIN)].sort()).toEqual([...SELF, ...ADMIN_ONLY].sort());
    for (const permission of ALL_PERMISSIONS) {
      expect(hasPermission(ROLES.ADMIN, permission)).toBe(true);
    }
  });

  it('marks exactly session:revoke:any and user:manage as needing a step-up', () => {
    expect([...STEP_UP_PERMISSIONS].sort()).toEqual(['session:revoke:any', 'user:manage']);
    expect(requiresStepUp(PERMISSIONS.USER_MANAGE)).toBe(true);
    expect(requiresStepUp(PERMISSIONS.AUDIT_READ)).toBe(false);
    expect(requiresStepUp(undefined)).toBe(false);
  });
});

describe('deny by default', () => {
  it('gives the reserved AUDITOR role nothing until it is introduced on purpose', () => {
    expect(permissionsForRole(ROLES.AUDITOR)).toEqual([]);
    for (const permission of ALL_PERMISSIONS) {
      expect(hasPermission(ROLES.AUDITOR, permission)).toBe(false);
    }
  });

  it.each([
    ['lower-case role', 'admin'],
    ['padded role', ' ADMIN'],
    ['unknown role', 'SUPERUSER'],
    ['empty role', ''],
    ['undefined', undefined],
    ['null', null],
    ['array', ['ADMIN']],
    ['object', { role: 'ADMIN' }],
    ['prototype key __proto__', '__proto__'],
    ['prototype key constructor', 'constructor'],
    ['prototype key toString', 'toString'],
    ['prototype key hasOwnProperty', 'hasOwnProperty'],
  ])('grants nothing to a %s', (_label, role) => {
    expect(permissionsForRole(role)).toEqual([]);
    for (const permission of ALL_PERMISSIONS) {
      expect(hasPermission(role, permission)).toBe(false);
    }
  });

  it.each([
    ['unknown permission', 'audit:write'],
    ['wildcard', '*'],
    ['prefix', 'audit'],
    ['different case', 'AUDIT:READ'],
    ['undefined', undefined],
    ['array', ['audit:read']],
    ['prototype key', 'constructor'],
  ])('refuses an %s even for ADMIN', (_label, permission) => {
    expect(hasPermission(ROLES.ADMIN, permission)).toBe(false);
  });

  it('cannot be widened by mutating a returned list', () => {
    const customer = permissionsForRole(ROLES.CUSTOMER);
    expect(Object.isFrozen(customer)).toBe(true);
    expect(() => customer.push('audit:read')).toThrow(TypeError);
    expect(Object.isFrozen(permissionsForRole('nobody'))).toBe(true);
    expect(hasPermission(ROLES.CUSTOMER, 'audit:read')).toBe(false);
  });
});

describe('role assignment', () => {
  it('makes public registration produce CUSTOMER, which is also the stored default', () => {
    expect(PUBLIC_REGISTRATION_ROLE).toBe(ROLES.CUSTOMER);
    expect(new User({}).role).toBe(ROLES.CUSTOMER);
  });
});
