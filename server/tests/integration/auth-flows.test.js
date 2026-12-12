// Developer integration tests for the auth API: cases the independent QA suite does not exercise
// (concurrency limits, registration limit, disabled accounts, cookie/bearer separation, overload).
// Fast Argon2 parameters keep it quick. (Not independent QA.)
import mongoose from 'mongoose';
import request from 'supertest';
import { connectDatabase, disconnectDatabase } from '../../src/db/connection.js';
import { ensureAuthIndexes } from '../../src/modules/auth/models/index.js';
import { createPasswordHasher } from '../../src/modules/auth/password/hasher.js';
import { testDatabaseName, testDatabaseUri } from '../helpers/db.js';
import { buildTestApp, TEST_ORIGIN } from '../helpers/testApp.js';

const FAST = { memoryCost: 1024, timeCost: 1, parallelism: 1 };
const PASSWORD = 'Velvet harbour lantern 2731';
const WRONG = 'Quiet copper meadow 9184';
const START = Date.parse('2027-01-01T00:00:00.000Z');

let now = START;
const clock = { now: () => now };
let app;

function build(overrides = {}) {
  return buildTestApp({
    clock,
    passwordHasher: createPasswordHasher({ params: FAST }),
    configOverrides: {
      MONGODB_URI: testDatabaseUri(),
      TRUST_PROXY: '1',
      AUTH_RATE_LIMIT_PER_MINUTE: '100000',
    },
    ...overrides,
  }).app;
}

const api = () => request(app);
const register = (email, ip = '10.0.0.1', password = PASSWORD) =>
  api()
    .post('/api/v1/auth/register')
    .set('X-Forwarded-For', ip)
    .send({ email, fullName: 'Dev Tester', password });
const login = (email, password = PASSWORD, ip = '10.0.0.2') =>
  api().post('/api/v1/auth/login').set('X-Forwarded-For', ip).send({ email, password });
const bearer = (method, path, token) =>
  api()[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`);
const rtOf = (res) =>
  [res.headers['set-cookie'] ?? []]
    .flat()
    .find((c) => c.startsWith('nexora_rt='))
    ?.split(';')[0];

beforeAll(async () => {
  await connectDatabase({ uri: testDatabaseUri(), dbName: testDatabaseName('auth_flows') });
  await ensureAuthIndexes();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await disconnectDatabase();
});

beforeEach(async () => {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
  now = START;
  app = build();
});

describe('login throttling under concurrency', () => {
  it('never checks more passwords in parallel than the cooldown table allows', async () => {
    expect((await register('race@example.com')).status).toBe(202);
    const results = await Promise.all(
      Array.from({ length: 12 }, () => login('race@example.com', WRONG)),
    );
    const statuses = results.map((r) => r.status);
    // Failures 1 and 2 have no wait; the 3rd failure starts a 2 s cooldown, so at most 3 attempts
    // are evaluated and the rest are refused unchecked.
    expect(statuses.filter((s) => s === 401)).toHaveLength(3);
    expect(statuses.filter((s) => s === 429)).toHaveLength(9);
    const failures = await mongoose.connection.db
      .collection('security_events')
      .countDocuments({ type: 'login_failure' });
    expect(failures).toBe(3);
  });
});

describe('registration', () => {
  it('admits 10 validated registrations per IP per rolling hour; 400s do not count', async () => {
    for (let i = 0; i < 3; i += 1) {
      expect((await register(`bad${i}@example.com`, '10.9.9.9', 'short')).status).toBe(400);
    }
    for (let i = 0; i < 10; i += 1) {
      expect((await register(`user${i}@example.com`, '10.9.9.9')).status).toBe(202);
    }
    const refused = await register('user10@example.com', '10.9.9.9');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBe(3600);
    expect((await register('other@example.com', '10.9.9.8')).status).toBe(202);
    now += 60 * 60_000;
    expect((await register('user10@example.com', '10.9.9.9')).status).toBe(202);
  });
});

describe('disabled accounts', () => {
  it('answer exactly like a wrong password', async () => {
    await register('gone@example.com');
    await mongoose.connection.db
      .collection('users')
      .updateOne({ emailNormalized: 'gone@example.com' }, { $set: { status: 'disabled' } });
    const disabled = await login('gone@example.com', PASSWORD, '10.1.1.1');
    const unknown = await login('nobody@example.com', PASSWORD, '10.1.1.2');
    expect(disabled.status).toBe(401);
    expect(disabled.body.error).toEqual(unknown.body.error);
    expect(disabled.headers['set-cookie']).toBeUndefined();
  });
});

describe('cookie and bearer separation', () => {
  it('never accepts the refresh cookie as authentication on bearer endpoints', async () => {
    await register('sep@example.com');
    const res = await login('sep@example.com');
    const rt = rtOf(res);
    const viaCookie = await api().get('/api/v1/auth/me').set('Cookie', rt);
    expect(viaCookie.status).toBe(401);
    expect(viaCookie.body.error.code).toBe('UNAUTHENTICATED');
    expect((await bearer('get', '/auth/me', res.body.data.accessToken)).status).toBe(200);
  });

  it('refuses a refresh token presented in the Authorization header', async () => {
    await register('sep2@example.com');
    const res = await login('sep2@example.com');
    const value = rtOf(res).split('=')[1];
    expect((await bearer('get', '/auth/me', value)).status).toBe(401);
  });
});

describe('step-up grants', () => {
  it('are spent by at most one of two concurrent protected requests', async () => {
    await register('grant@example.com');
    const s = await login('grant@example.com');
    const token = s.body.data.accessToken;
    expect((await bearer('post', '/auth/step-up', token).send({ password: PASSWORD })).status).toBe(
      200,
    );
    const change = (newPassword) =>
      bearer('post', '/auth/password', token).send({ currentPassword: PASSWORD, newPassword });
    const [a, b] = await Promise.all([
      change('Granite orchard whispers 5812'),
      change('Silver meadow lanterns 7391'),
    ]);
    expect([a.status, b.status].sort()).toEqual([204, 403]);
    const refused = a.status === 403 ? a : b;
    expect(refused.body.error.code).toBe('STEP_UP_REQUIRED');
  });

  it('are not consumed by a validation failure', async () => {
    await register('keep@example.com');
    const s = await login('keep@example.com');
    const token = s.body.data.accessToken;
    await bearer('post', '/auth/step-up', token).send({ password: PASSWORD });
    const bad = await bearer('post', '/auth/password', token).send({
      currentPassword: PASSWORD,
      newPassword: 'short',
    });
    expect(bad.status).toBe(400);
    const good = await bearer('post', '/auth/password', token).send({
      currentPassword: PASSWORD,
      newPassword: 'Granite orchard whispers 5812',
    });
    expect(good.status).toBe(204);
  });
});

describe('overload protection', () => {
  it('answers 503 when the password-hashing queue is full', async () => {
    app = build({
      passwordHasher: createPasswordHasher({ params: FAST, maxConcurrent: 1, maxQueue: 0 }),
    });
    // Different emails and IPs, so no throttle lease serialises them: only the hasher limits.
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => login(`busy${i}@example.com`, WRONG, `10.5.0.${i}`)),
    );
    expect(results.map((r) => r.status)).toContain(503);
    for (const r of results.filter((x) => x.status === 503)) {
      expect(r.body.error.code).toBe('SERVICE_UNAVAILABLE');
    }
  });
});

describe('CSRF guard', () => {
  it('records a csrf_rejected event and changes nothing', async () => {
    await register('csrf@example.com');
    const res = await login('csrf@example.com');
    const refused = await api()
      .post('/api/v1/auth/refresh')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', rtOf(res));
    expect(refused.status).toBe(403);
    const events = await mongoose.connection.db
      .collection('security_events')
      .find({ type: 'csrf_rejected' })
      .toArray();
    expect(events).toHaveLength(1);
    expect(events[0].details.reason).toBe('client_header_missing');
  });
});
