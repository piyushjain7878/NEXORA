// Developer integration tests for the security audit service. (Not independent QA.)
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../../src/db/connection.js';
import { withTransaction } from '../../src/db/transaction.js';
import {
  createAuditService,
  scrubDetails,
  truncateUserAgent,
} from '../../src/modules/auth/audit.js';
import { deriveAuthKeys } from '../../src/modules/auth/keys.js';
import { ensureAuthIndexes, SecurityEvent } from '../../src/modules/auth/models/index.js';
import { testDatabaseName, testDatabaseUri } from '../helpers/db.js';

const AT = Date.parse('2027-01-01T00:00:00.000Z');
const keys = deriveAuthKeys(randomBytes(48).toString('base64url'));
const audit = createAuditService({ clock: { now: () => AT }, ipHashKey: keys.ipHash });

function fakeReq({ ip = '203.0.113.9', userAgent = 'Mozilla/5.0 test' } = {}) {
  return { id: 'req-123', ip, get: (name) => (name === 'user-agent' ? userAgent : undefined) };
}

beforeAll(async () => {
  await connectDatabase({ uri: testDatabaseUri(), dbName: testDatabaseName('audit') });
  await ensureAuthIndexes();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await disconnectDatabase();
});

beforeEach(async () => {
  await mongoose.connection.db.collection('security_events').deleteMany({});
});

describe('createAuditService.record', () => {
  it('stores the event with clock time, request ID, keyed IP hash and user agent', async () => {
    const userId = new mongoose.Types.ObjectId();
    await audit.record({
      type: 'login_success',
      outcome: 'success',
      userId,
      sessionId: 'sess-1',
      req: fakeReq(),
      details: { method: 'password' },
    });
    const [event] = await mongoose.connection.db.collection('security_events').find().toArray();
    expect(event).toMatchObject({
      type: 'login_success',
      outcome: 'success',
      severity: 'info',
      sessionId: 'sess-1',
      requestId: 'req-123',
      userAgent: 'Mozilla/5.0 test',
      details: { method: 'password' },
    });
    expect(String(event.userId)).toBe(String(userId));
    expect(event.at.getTime()).toBe(AT);
    expect(event.ipHash).toBe(audit.hashIp('203.0.113.9'));
    expect(JSON.stringify(event)).not.toContain('203.0.113.9');
  });

  it('works without a request', async () => {
    const event = await audit.record({ type: 'admin_bootstrap', outcome: 'success' });
    expect(event.requestId).toBeNull();
    expect(event.ipHash).toBeNull();
    expect(event.userAgent).toBeNull();
  });

  it('never stores secrets passed in details', async () => {
    await audit.record({
      type: 'login_failure',
      outcome: 'failure',
      req: fakeReq(),
      details: {
        reason: 'invalid_credentials',
        password: 'Hunter2Hunter2Hunter2',
        newPassword: 'x',
        refreshToken: 'rt',
        tokenHash: 'abc',
        cookie: 'nexora_rt=1',
        ip: '198.51.100.7',
        headers: { authorization: 'Bearer x' },
        body: { password: 'y' },
        nested: { accessToken: 'at', keep: 1 },
      },
    });
    const [event] = await mongoose.connection.db.collection('security_events').find().toArray();
    expect(event.details).toEqual({ reason: 'invalid_credentials', nested: { keep: 1 } });
    const text = JSON.stringify(event);
    for (const secret of ['Hunter2', 'nexora_rt', '198.51.100.7', 'Bearer']) {
      expect(text).not.toContain(secret);
    }
  });

  it('writes inside a transaction and rolls back with it', async () => {
    await expect(
      withTransaction(async (session) => {
        await audit.record({ type: 'logout', outcome: 'success', dbSession: session });
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await SecurityEvent.countDocuments({})).toBe(0);
  });

  it('propagates write failures instead of hiding them', async () => {
    await expect(audit.record({ type: 'not_a_type', outcome: 'success' })).rejects.toThrow(/type/);
  });
});

describe('createAuditService without an IP hash key (request-less callers)', () => {
  const requestless = createAuditService({ clock: { now: () => AT } });

  it('records an event that has no request, with a null IP hash', async () => {
    await requestless.record({ type: 'admin_bootstrap', outcome: 'success' });
    const [event] = await mongoose.connection.db.collection('security_events').find().toArray();
    expect(event).toMatchObject({ type: 'admin_bootstrap', ipHash: null, requestId: null });
  });

  it('refuses an event that carries a client IP, so an IP is never stored unhashed', async () => {
    await expect(
      requestless.record({ type: 'login_success', outcome: 'success', req: fakeReq() }),
    ).rejects.toThrow(/IP hash key/);
    expect(await SecurityEvent.countDocuments({})).toBe(0);
  });

  it('still rejects a missing clock or a key that is not a Buffer', () => {
    expect(() => createAuditService({ ipHashKey: keys.ipHash })).toThrow(TypeError);
    expect(() => createAuditService({ clock: { now: () => AT }, ipHashKey: 'secret' })).toThrow(
      TypeError,
    );
  });
});

describe('helpers', () => {
  it('truncates user agents to 200 code points', () => {
    expect(truncateUserAgent('a'.repeat(500))).toHaveLength(200);
    expect(truncateUserAgent('')).toBeNull();
    expect(truncateUserAgent(undefined)).toBeNull();
  });

  it('keeps ObjectIds as strings and drops functions', () => {
    const id = new mongoose.Types.ObjectId();
    expect(scrubDetails({ targetUserId: id, fn: () => 1 })).toEqual({
      targetUserId: id.toHexString(),
    });
  });
});
