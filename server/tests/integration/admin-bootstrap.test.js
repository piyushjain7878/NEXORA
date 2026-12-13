// Developer integration tests for the one-time admin bootstrap, against the in-memory replica set.
// (Not independent QA: the QA scenario is QA-AUTH-RBAC-008.)
import { jest } from '@jest/globals';
import argon2 from 'argon2';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../../src/db/connection.js';
import {
  ADMIN_BOOTSTRAP_ERRORS,
  AdminBootstrapError,
  bootstrapAdmin,
  isAdminBootstrapped,
} from '../../src/modules/auth/admin-bootstrap.js';
import { ensureAuthIndexes } from '../../src/modules/auth/models/index.js';
import { createPasswordHasher } from '../../src/modules/auth/password/hasher.js';
import { testDatabaseName, testDatabaseUri } from '../helpers/db.js';

const AT = Date.parse('2027-01-01T00:00:00.000Z');
const clock = { now: () => AT };
const FAST = { memoryCost: 1024, timeCost: 1, parallelism: 1 };

const ADMIN = {
  email: 'Root.Admin@Example.com',
  fullName: 'Root Admin',
  password: 'Velvet harbour lantern 2731',
};
const OTHER_PASSWORD = 'Quiet copper meadow 9184';

const COLLECTIONS = ['users', 'user_credentials', 'system_bootstrap', 'security_events'];
const col = (name) => mongoose.connection.db.collection(name);

function fastHasher() {
  const hasher = createPasswordHasher({ params: FAST });
  return { hash: jest.fn((password) => hasher.hash(password)) };
}

const run = (overrides = {}) =>
  bootstrapAdmin({ ...ADMIN, clock, hasher: fastHasher(), ...overrides });

async function counts() {
  const out = {};
  for (const name of COLLECTIONS) out[name] = await col(name).countDocuments({});
  return out;
}

const NOTHING = { users: 0, user_credentials: 0, system_bootstrap: 0, security_events: 0 };

async function expectRefusal(promise, code) {
  const err = await promise.then(
    () => {
      throw new Error('expected the bootstrap to be refused');
    },
    (e) => e,
  );
  expect(err).toBeInstanceOf(AdminBootstrapError);
  expect(err.code).toBe(code);
  return err;
}

beforeAll(async () => {
  await connectDatabase({ uri: testDatabaseUri(), dbName: testDatabaseName('admin_bootstrap') });
  await ensureAuthIndexes();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await disconnectDatabase();
});

beforeEach(async () => {
  await Promise.all(COLLECTIONS.map((name) => col(name).deleteMany({})));
});

describe('bootstrapAdmin: success', () => {
  it('creates the admin, credential, marker and audit event, with production hashing', async () => {
    expect(await isAdminBootstrapped()).toBe(false);
    const { userId } = await bootstrapAdmin({ ...ADMIN, clock });
    expect(await isAdminBootstrapped()).toBe(true);

    const user = await col('users').findOne({});
    expect(user).toMatchObject({
      _id: userId,
      email: 'Root.Admin@Example.com',
      emailNormalized: 'root.admin@example.com',
      fullName: 'Root Admin',
      role: 'ADMIN',
      status: 'active',
    });
    expect(user.createdAt.getTime()).toBe(AT);

    const credential = await col('user_credentials').findOne({ userId });
    expect(credential.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await argon2.verify(credential.passwordHash, ADMIN.password)).toBe(true);

    expect(await col('system_bootstrap').findOne({})).toEqual({
      _id: 'admin',
      userId,
      at: new Date(AT),
    });

    const events = await col('security_events').find({}).toArray();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'admin_bootstrap',
      outcome: 'success',
      userId,
      ipHash: null,
      requestId: null,
    });

    for (const name of COLLECTIONS) {
      const json = JSON.stringify(await col(name).find({}).toArray());
      expect(json).not.toContain(ADMIN.password);
    }
  });

  it('normalises the email for lookup and keeps the trimmed display copy', async () => {
    await run({ email: '  ＲＯＯＴ@Example.COM ', fullName: '  Root  ' });
    const user = await col('users').findOne({});
    expect(user.emailNormalized).toBe('root@example.com');
    expect(user.email).toBe('ＲＯＯＴ@Example.COM');
    expect(user.fullName).toBe('Root');
  });

  it('hashes the NFKC form of the password', async () => {
    const { userId } = await run({ password: 'ﬁne harbour lantern 2731' });
    const { passwordHash } = await col('user_credentials').findOne({ userId });
    expect(await argon2.verify(passwordHash, 'fine harbour lantern 2731')).toBe(true);
  });

  it('logs the user id only: no email, name or password', async () => {
    const logger = { info: jest.fn(), warn: jest.fn() };
    await run({ logger });
    await expectRefusal(run({ logger }), ADMIN_BOOTSTRAP_ERRORS.ALREADY_BOOTSTRAPPED);
    const logged = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls]);
    expect(logger.info).toHaveBeenCalledTimes(1);
    for (const secretish of [ADMIN.password, 'root.admin', 'Root Admin']) {
      expect(logged.toLowerCase()).not.toContain(secretish.toLowerCase());
    }
  });
});

describe('bootstrapAdmin: invalid input writes nothing and does not use up the bootstrap', () => {
  it.each([
    ['a common password', { password: 'Passwordpassword' }, 'password'],
    ['a short password', { password: 'short pass' }, 'password'],
    ['a 129-character password', { password: 'x7'.repeat(64) + 'q' }, 'password'],
    ['a lone surrogate', { password: `Velvet harbour \uD800 lantern` }, 'password'],
    ['a single repeated character', { password: 'z'.repeat(20) }, 'password'],
    ['an ascending run', { password: 'harbour abcdefgh 2731' }, 'password'],
    ['the email local part', { password: 'xx root.admin xx 2731' }, 'password'],
    ['the service name', { password: 'velvet NEXORA lantern 2731' }, 'password'],
    ['a non-string password', { password: 123456789012345 }, 'password'],
    ['an invalid email', { email: 'root.admin@' }, 'email'],
    ['a non-string email', { email: ['root@example.com'] }, 'email'],
    ['an empty name', { fullName: '   ' }, 'fullName'],
    ['a name with a control character', { fullName: 'Root\u0007Admin' }, 'fullName'],
    ['a 101-character name', { fullName: 'n'.repeat(101) }, 'fullName'],
  ])('refuses %s', async (_label, overrides, field) => {
    const hasher = fastHasher();
    const err = await expectRefusal(
      run({ ...overrides, hasher }),
      ADMIN_BOOTSTRAP_ERRORS.INVALID_INPUT,
    );
    expect(err.field).toBe(field);
    if (typeof overrides.password === 'string') {
      expect(err.message).not.toContain(overrides.password);
    }
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(await counts()).toEqual(NOTHING);

    await run();
    expect(await isAdminBootstrapped()).toBe(true);
  });

  it('refuses a call with no arguments', async () => {
    await expectRefusal(bootstrapAdmin(), ADMIN_BOOTSTRAP_ERRORS.INVALID_INPUT);
    expect(await counts()).toEqual(NOTHING);
  });
});

describe('bootstrapAdmin: only once', () => {
  it('refuses every later run without changing anything, and records the attempts', async () => {
    const { userId } = await run();
    const before = await col('user_credentials').findOne({ userId });

    const hasher = fastHasher();
    await expectRefusal(
      run({
        email: 'second.admin@example.com',
        fullName: 'Second',
        password: OTHER_PASSWORD,
        hasher,
      }),
      ADMIN_BOOTSTRAP_ERRORS.ALREADY_BOOTSTRAPPED,
    );
    await expectRefusal(
      run({ fullName: 'Hijacked', password: OTHER_PASSWORD, hasher }),
      ADMIN_BOOTSTRAP_ERRORS.ALREADY_BOOTSTRAPPED,
    );
    expect(hasher.hash).not.toHaveBeenCalled();

    expect(await col('users').countDocuments({ role: 'ADMIN' })).toBe(1);
    expect(await col('users').countDocuments({ emailNormalized: 'second.admin@example.com' })).toBe(
      0,
    );
    expect((await col('users').findOne({ _id: userId })).fullName).toBe('Root Admin');
    expect(await col('user_credentials').findOne({ userId })).toEqual(before);
    expect(await col('system_bootstrap').countDocuments({})).toBe(1);

    const events = await col('security_events').find({ type: 'admin_bootstrap' }).toArray();
    expect(events.filter((e) => e.outcome === 'success')).toHaveLength(1);
    const blocked = events.filter((e) => e.outcome === 'blocked');
    expect(blocked).toHaveLength(2);
    for (const event of blocked) {
      expect(event).toMatchObject({
        severity: 'warning',
        userId: null,
        details: { reason: 'already_bootstrapped' },
      });
      const json = JSON.stringify(event);
      expect(json).not.toContain(OTHER_PASSWORD);
      expect(json).not.toContain('second.admin');
    }
  });

  it('lets exactly one of several concurrent runs succeed', async () => {
    const attempts = await Promise.allSettled(
      [1, 2, 3, 4, 5].map((n) => run({ email: `admin${n}@example.com`, fullName: `Admin ${n}` })),
    );
    const won = attempts.filter((a) => a.status === 'fulfilled');
    const lost = attempts.filter((a) => a.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(4);
    for (const { reason } of lost) {
      expect(reason).toBeInstanceOf(AdminBootstrapError);
      expect(reason.code).toBe(ADMIN_BOOTSTRAP_ERRORS.ALREADY_BOOTSTRAPPED);
    }
    expect(await col('users').countDocuments({ role: 'ADMIN' })).toBe(1);
    expect(await col('user_credentials').countDocuments({})).toBe(1);
    expect(await col('system_bootstrap').countDocuments({})).toBe(1);
    expect(
      await col('security_events').countDocuments({ type: 'admin_bootstrap', outcome: 'success' }),
    ).toBe(1);
  });
});

describe('bootstrapAdmin: an existing account', () => {
  it('never promotes an existing customer, and leaves the bootstrap available', async () => {
    const customerId = new mongoose.Types.ObjectId();
    await col('users').insertOne({
      _id: customerId,
      email: 'root.admin@example.com',
      emailNormalized: 'root.admin@example.com',
      fullName: 'A Customer',
      role: 'CUSTOMER',
      status: 'active',
      createdAt: new Date(AT),
      updatedAt: new Date(AT),
    });

    await expectRefusal(run(), ADMIN_BOOTSTRAP_ERRORS.EMAIL_TAKEN);
    const customer = await col('users').findOne({ _id: customerId });
    expect(customer.role).toBe('CUSTOMER');
    expect(customer.fullName).toBe('A Customer');
    expect(await counts()).toEqual({ ...NOTHING, users: 1 });

    await run({ email: 'ops.lead@example.com' });
    expect(await col('users').countDocuments({ role: 'ADMIN' })).toBe(1);
  });
});

describe('bootstrapAdmin: atomicity', () => {
  it('rolls everything back when the audit event cannot be written', async () => {
    const audit = {
      record: jest.fn(async () => {
        throw new Error('audit store unavailable');
      }),
    };
    await expect(run({ audit })).rejects.toThrow('audit store unavailable');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'admin_bootstrap', dbSession: expect.anything() }),
    );
    expect(await counts()).toEqual(NOTHING);
    expect(await isAdminBootstrapped()).toBe(false);

    await run();
    expect(await isAdminBootstrapped()).toBe(true);
  });

  it('rolls the user back when the credential cannot be written', async () => {
    const hasher = { hash: async () => 'not-an-argon2-hash' };
    await expect(run({ hasher })).rejects.toThrow(/passwordHash/);
    expect(await counts()).toEqual(NOTHING);

    await run();
    expect(await isAdminBootstrapped()).toBe(true);
  });

  it('requires a clock', async () => {
    await expect(run({ clock: {} })).rejects.toThrow(TypeError);
    expect(await counts()).toEqual(NOTHING);
  });
});
