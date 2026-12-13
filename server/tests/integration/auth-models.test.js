// Developer integration tests for the auth data models and their indexes, on the in-memory
// replica set. (Not independent QA — see qa/README.md.)
import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../../src/db/connection.js';
import {
  AuthSession,
  AuthThrottle,
  ensureAuthIndexes,
  RefreshToken,
  SecurityEvent,
  SystemBootstrap,
  User,
  UserCredential,
} from '../../src/modules/auth/models/index.js';
import { testDatabaseName, testDatabaseUri } from '../helpers/db.js';

const AT = new Date('2027-01-01T00:00:00.000Z');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function newUser(overrides = {}) {
  return {
    email: 'Ada@Example.com',
    emailNormalized: 'ada@example.com',
    fullName: 'Ada Lovelace',
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function newSession(userId) {
  return {
    userId,
    createdAt: AT,
    authenticatedAt: AT,
    absoluteExpiresAt: new Date(AT.getTime() + 7 * 24 * 3600_000),
    idleExpiresAt: new Date(AT.getTime() + 24 * 3600_000),
    lastActivityAt: AT,
  };
}

beforeAll(async () => {
  await connectDatabase({ uri: testDatabaseUri(), dbName: testDatabaseName('auth_models') });
  await ensureAuthIndexes();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await disconnectDatabase();
});

beforeEach(async () => {
  // Native driver: SecurityEvent refuses deletes through Mongoose by design.
  const { db } = mongoose.connection;
  await Promise.all(
    [
      'users',
      'user_credentials',
      'auth_sessions',
      'refresh_tokens',
      'auth_throttles',
      'security_events',
      'system_bootstrap',
    ].map((name) => db.collection(name).deleteMany({})),
  );
});

describe('ensureAuthIndexes', () => {
  it('creates every auth collection', async () => {
    const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'users',
        'user_credentials',
        'auth_sessions',
        'refresh_tokens',
        'auth_throttles',
        'security_events',
        'system_bootstrap',
      ]),
    );
  });

  it('creates no TTL index (expiry follows the injected clock, not real time)', async () => {
    for (const model of [AuthSession, RefreshToken, AuthThrottle, SecurityEvent]) {
      const indexes = await model.collection.indexes();
      expect(indexes.some((i) => i.expireAfterSeconds !== undefined)).toBe(false);
    }
  });
});

describe('users', () => {
  it('defaults to an active CUSTOMER', async () => {
    const user = await User.create(newUser());
    expect(user.role).toBe('CUSTOMER');
    expect(user.status).toBe('active');
  });

  it('enforces a unique normalised email', async () => {
    await User.create(newUser());
    await expect(User.create(newUser({ email: 'ADA@example.com' }))).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('accepts only known roles', async () => {
    await expect(User.create(newUser({ role: 'SUPERUSER' }))).rejects.toThrow(/role/);
  });

  it('rejects fields that are not in the schema', async () => {
    await expect(User.create(newUser({ isAdmin: true }))).rejects.toThrow(/isAdmin/);
  });
});

describe('user_credentials', () => {
  it('stores only Argon2id hashes and never selects the hash by default', async () => {
    const user = await User.create(newUser());
    await UserCredential.create({
      userId: user._id,
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2g',
      passwordChangedAt: AT,
      updatedAt: AT,
    });
    const plain = await UserCredential.findOne({ userId: user._id });
    expect(plain.passwordHash).toBeUndefined();
    const withHash = await UserCredential.findOne({ userId: user._id }).select('+passwordHash');
    expect(withHash.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it('refuses a value that is not an Argon2id hash', async () => {
    const user = await User.create(newUser());
    await expect(
      UserCredential.create({
        userId: user._id,
        passwordHash: 'plaintext-password',
        passwordChangedAt: AT,
        updatedAt: AT,
      }),
    ).rejects.toThrow(/passwordHash/);
  });

  it('allows one credential document per user', async () => {
    const user = await User.create(newUser());
    const doc = {
      userId: user._id,
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA',
      passwordChangedAt: AT,
      updatedAt: AT,
    };
    await UserCredential.create(doc);
    await expect(UserCredential.create(doc)).rejects.toMatchObject({ code: 11000 });
  });
});

describe('auth_sessions', () => {
  it('uses a random UUID as the session ID and starts unrevoked at generation 0', async () => {
    const user = await User.create(newUser());
    const session = await AuthSession.create(newSession(user._id));
    expect(session._id).toMatch(UUID);
    expect(session.currentGeneration).toBe(0);
    expect(session.revokedAt).toBeNull();
    expect(session.lockedAt).toBeNull();
    expect(session.stepUpValidUntil).toBeNull();
    expect(session.secretFailures).toBe(0);
    const stored = await mongoose.connection.db
      .collection('auth_sessions')
      .findOne({ _id: session._id });
    expect(typeof stored._id).toBe('string');
  });

  it('accepts only known revocation reasons', async () => {
    const user = await User.create(newUser());
    await expect(
      AuthSession.create({ ...newSession(user._id), revokedAt: AT, revokedReason: 'whim' }),
    ).rejects.toThrow(/revokedReason/);
  });
});

describe('refresh_tokens', () => {
  async function tokenDoc(overrides = {}) {
    const user = await User.create(
      newUser({ emailNormalized: `${randomBytes(4).toString('hex')}@x.io` }),
    );
    return {
      tokenHash: sha256(randomBytes(32)),
      sessionId: 'session-1',
      userId: user._id,
      generation: 0,
      issuedAt: AT,
      ...overrides,
    };
  }

  it('accepts only lowercase SHA-256 hex hashes', async () => {
    await expect(RefreshToken.create(await tokenDoc({ tokenHash: 'not-a-hash' }))).rejects.toThrow(
      /tokenHash/,
    );
  });

  it('enforces unique token hashes', async () => {
    const doc = await tokenDoc();
    await RefreshToken.create(doc);
    await expect(RefreshToken.create({ ...doc, generation: 1 })).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('allows only one token per session generation (no second successor)', async () => {
    await RefreshToken.create(await tokenDoc({ generation: 1 }));
    await expect(RefreshToken.create(await tokenDoc({ generation: 1 }))).rejects.toMatchObject({
      code: 11000,
    });
  });
});

describe('auth_throttles', () => {
  it('accepts only scoped HMAC keys', async () => {
    await expect(
      AuthThrottle.create({
        _id: 'login_email:ada@example.com',
        scope: 'login_email',
        updatedAt: AT,
      }),
    ).rejects.toThrow(/_id/);
    const ok = await AuthThrottle.create({
      _id: `login_ip:${sha256('203.0.113.9')}`,
      scope: 'login_ip',
      updatedAt: AT,
    });
    expect(ok.failures).toBe(0);
  });
});

describe('security_events (append-only)', () => {
  async function anEvent() {
    return SecurityEvent.create({
      type: 'login_failure',
      outcome: 'failure',
      severity: 'info',
      at: AT,
      details: { reason: 'invalid_credentials' },
    });
  }

  it('stores an event with defaults', async () => {
    const event = await anEvent();
    expect(event.userId).toBeNull();
    expect(event.sessionId).toBeNull();
    expect(event.details).toEqual({ reason: 'invalid_credentials' });
  });

  it('accepts only known event types', async () => {
    await expect(
      SecurityEvent.create({ type: 'made_up', outcome: 'success', severity: 'info', at: AT }),
    ).rejects.toThrow(/type/);
  });

  it.each([
    ['updateOne', () => SecurityEvent.updateOne({}, { $set: { severity: 'high' } })],
    ['updateMany', () => SecurityEvent.updateMany({}, { $set: { severity: 'high' } })],
    ['findOneAndUpdate', () => SecurityEvent.findOneAndUpdate({}, { $set: { severity: 'high' } })],
    ['replaceOne', () => SecurityEvent.replaceOne({}, { type: 'logout' })],
    ['deleteOne', () => SecurityEvent.deleteOne({})],
    ['deleteMany', () => SecurityEvent.deleteMany({})],
    ['findOneAndDelete', () => SecurityEvent.findOneAndDelete({})],
  ])('refuses %s', async (_name, operation) => {
    await anEvent();
    await expect(operation()).rejects.toThrow(/append-only/);
    expect(await SecurityEvent.countDocuments({})).toBe(1);
  });

  it('refuses to re-save or delete a loaded event', async () => {
    const event = await anEvent();
    event.severity = 'high';
    await expect(event.save()).rejects.toThrow(/append-only/);
    await expect(event.deleteOne()).rejects.toThrow(/append-only/);
    const stored = await SecurityEvent.findById(event._id);
    expect(stored.severity).toBe('info');
  });
});

describe('system_bootstrap', () => {
  it('allows the admin bootstrap record only once', async () => {
    const user = await User.create(newUser());
    await SystemBootstrap.create({ _id: 'admin', userId: user._id, at: AT });
    await expect(
      SystemBootstrap.create({ _id: 'admin', userId: user._id, at: AT }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('accepts only known bootstrap IDs', async () => {
    const user = await User.create(newUser());
    await expect(
      SystemBootstrap.create({ _id: 'other', userId: user._id, at: AT }),
    ).rejects.toThrow(/_id/);
  });
});
