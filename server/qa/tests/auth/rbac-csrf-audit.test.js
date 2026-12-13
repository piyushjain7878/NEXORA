import { createHash } from 'node:crypto';
import { API, startQaApp } from '../../support/http.js';

const START = '2027-01-01T00:00:00.000Z';
const FOREIGN_ORIGIN = 'https://evil.example';
const UNKNOWN_USER_ID = '0123456789abcdef01234567';
const ADMIN = {
  email: 'root.admin@qa.test',
  fullName: 'Root Admin',
  password: 'Copper lantern drifts over moss 93',
  ip: '192.0.2.10',
};
const OTHER_PASSWORD = 'Granite orchard whispers at dawn 58';
const WRONG_PASSWORD = 'Entirely wrong pass phrase here';
const CUSTOMER_PERMISSIONS = [
  'self:profile:read',
  'self:password:change',
  'self:session:read',
  'self:session:revoke',
].sort();
const ADMIN_PERMISSIONS = [
  ...CUSTOMER_PERMISSIONS,
  'audit:read',
  'user:read:any',
  'session:revoke:any',
  'user:manage',
].sort();
const SECRET_KEYS =
  /^(password|currentPassword|newPassword|accessToken|refreshToken|token|tokenHash|cookie|cookies|authorization|headers|body|ip|ipAddress)$/i;

let qa;

beforeAll(async () => {
  qa = await startQaApp({
    label: 'auth-rbac',
    trustProxy: 1,
    authRateLimitPerMinute: 10000,
    startTime: START,
  });
});

afterAll(async () => {
  await qa?.stop();
});

beforeEach(async () => {
  await qa.reset();
  qa.clock.set(new Date(START));
});

// ---------- helpers ----------

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const csrfHeaders = () => ({ Origin: qa.allowedOrigin, 'X-Nexora-Client': 'web' });
const isRevoked = (doc) => doc.revokedAt !== null && doc.revokedAt !== undefined;
const isSet = (value) => value !== null && value !== undefined;
const time = (value) => new Date(value).getTime();

const BAD_CSRF = [
  ['no Origin', () => ({ 'X-Nexora-Client': 'web' })],
  ['a foreign Origin', () => ({ Origin: FOREIGN_ORIGIN, 'X-Nexora-Client': 'web' })],
  [
    'a scheme-mismatched Origin',
    () => ({ Origin: qa.allowedOrigin.replace(/^http:/, 'https:'), 'X-Nexora-Client': 'web' }),
  ],
  [
    'a suffix-spoofed Origin',
    () => ({ Origin: `${qa.allowedOrigin}.evil.example`, 'X-Nexora-Client': 'web' }),
  ],
  ['Origin null', () => ({ Origin: 'null', 'X-Nexora-Client': 'web' })],
  ['no X-Nexora-Client', () => ({ Origin: qa.allowedOrigin })],
  ['X-Nexora-Client: mobile', () => ({ Origin: qa.allowedOrigin, 'X-Nexora-Client': 'mobile' })],
];

function expectError(res, status, code) {
  expect(res.status).toBe(status);
  expect(res.body.success).toBe(false);
  expect(res.body.error.code).toBe(code);
}

async function expectRejects(promise) {
  let rejected = false;
  try {
    await promise;
  } catch {
    rejected = true;
  }
  expect(rejected).toBe(true);
}

function cookieFrom(res, name) {
  const lines = [].concat(res.headers['set-cookie'] ?? []);
  const line = lines.find((c) => c.startsWith(`${name}=`));
  if (!line) return null;
  const [pair, ...attrs] = line.split(';').map((p) => p.trim());
  return { value: pair.slice(name.length + 1), attrs: attrs.map((a) => a.toLowerCase()), line };
}

function maxAge(cookie) {
  const attr = cookie.attrs.find((a) => a.startsWith('max-age='));
  return attr === undefined ? undefined : Number(attr.slice('max-age='.length));
}

function forbiddenKeys(value, path = '') {
  if (value === null || typeof value !== 'object' || value instanceof Date) return [];
  if (value._bsontype) return [];
  return Object.entries(value).flatMap(([key, child]) => [
    ...(SECRET_KEYS.test(key) ? [`${path}${key}`] : []),
    ...forbiddenKeys(child, `${path}${key}.`),
  ]);
}

function customerCreds(n) {
  return {
    email: `cust${n}@qa.test`,
    fullName: `Customer ${n}`,
    password: `Violet harbor trams quietly ${n}x`,
    ip: `198.51.100.${n}`,
  };
}

function register(creds, extra = {}, headers = {}) {
  return qa
    .request()
    .post(`${API}/auth/register`)
    .set('X-Forwarded-For', creds.ip)
    .set(headers)
    .send({ email: creds.email, fullName: creds.fullName, password: creds.password, ...extra });
}

function loginRequest(creds, agent = qa.client(), headers = {}) {
  return agent
    .post(`${API}/auth/login`)
    .set('X-Forwarded-For', creds.ip)
    .set(headers)
    .send({ email: creds.email, password: creds.password });
}

async function login(creds, agent = qa.client(), headers = {}) {
  const res = await loginRequest(creds, agent, headers);
  expect(res.status).toBe(200);
  return {
    ...creds,
    agent,
    res,
    accessToken: res.body.data.accessToken,
    sessionId: res.body.data.session.id,
    userId: String(res.body.data.user.id),
    rt: cookieFrom(res, 'nexora_rt')?.value,
  };
}

async function newCustomer(n, agent) {
  const creds = customerCreds(n);
  expect((await register(creds)).status).toBe(202);
  return login(creds, agent);
}

async function newAdmin() {
  const { userId } = await qa.bootstrapAdmin({
    email: ADMIN.email,
    fullName: ADMIN.fullName,
    password: ADMIN.password,
  });
  const session = await login(ADMIN);
  expect(session.userId).toBe(String(userId));
  return session;
}

function me(s, token = s.accessToken) {
  return qa.request().get(`${API}/auth/me`).set('X-Forwarded-For', s.ip).set(bearer(token));
}

function cookiePost(s, path, headers = csrfHeaders(), body) {
  const req = s.agent.post(`${API}/auth/${path}`).set('X-Forwarded-For', s.ip).set(headers);
  return body === undefined ? req : req.send(body);
}

function refreshWith(rt, ip) {
  return qa
    .request()
    .post(`${API}/auth/refresh`)
    .set('X-Forwarded-For', ip)
    .set(csrfHeaders())
    .set('Cookie', `nexora_rt=${rt}`);
}

function stepUp(s, password = s.password) {
  return qa
    .request()
    .post(`${API}/auth/step-up`)
    .set('X-Forwarded-For', s.ip)
    .set(bearer(s.accessToken))
    .send({ password });
}

function listEvents(s, query = '') {
  return qa
    .request()
    .get(`${API}/admin/security-events${query}`)
    .set('X-Forwarded-For', s.ip)
    .set(bearer(s.accessToken));
}

function adminRevoke(s, userId) {
  return qa
    .request()
    .post(`${API}/admin/users/${userId}/sessions/revoke`)
    .set('X-Forwarded-For', s.ip)
    .set(bearer(s.accessToken));
}

function pageOf(body) {
  const items = Array.isArray(body.data) ? body.data : body.data?.items;
  const meta = body.meta?.pagination ?? body.meta ?? body.data?.pagination ?? body.data?.meta;
  return { items, meta };
}

const totalOf = (meta) => meta.total ?? meta.totalItems ?? meta.totalCount;

async function allEvents() {
  return qa.db.find('security_events', {});
}

async function eventsOf(type) {
  return qa.db.find('security_events', { type });
}

async function sessionsOf(userId) {
  return (await qa.db.find('auth_sessions', {})).filter((d) => String(d.userId) === userId);
}

async function sessionDoc(id) {
  return qa.db.findOne('auth_sessions', { _id: id });
}

// ---------- RBAC ----------

describe('RBAC and admin surface', () => {
  test('QA-AUTH-RBAC-001 — admin routes give 401 without a valid token', async () => {
    const target = await newCustomer(1);
    const anon = { ip: '203.0.113.9' };
    expectError(
      await qa.request().get(`${API}/admin/security-events`).set('X-Forwarded-For', anon.ip),
      401,
      'UNAUTHENTICATED',
    );
    expectError(
      await qa
        .request()
        .post(`${API}/admin/users/${target.userId}/sessions/revoke`)
        .set('X-Forwarded-For', anon.ip),
      401,
      'UNAUTHENTICATED',
    );
    const garbage = { ip: anon.ip, accessToken: 'not-a-jwt' };
    expectError(await listEvents(garbage), 401, 'UNAUTHENTICATED');
    expectError(await adminRevoke(garbage, target.userId), 401, 'UNAUTHENTICATED');
    expect((await sessionsOf(target.userId)).some(isRevoked)).toBe(false);
  });

  test('QA-AUTH-RBAC-002 — a customer gets 403 FORBIDDEN on admin routes and authz_denied is clean', async () => {
    const victim = await newCustomer(2);
    const cust = await newCustomer(1);

    expectError(await listEvents(cust), 403, 'FORBIDDEN');
    expectError(await adminRevoke(cust, victim.userId), 403, 'FORBIDDEN');

    const denied = (await eventsOf('authz_denied')).filter((e) => String(e.userId) === cust.userId);
    expect(denied).toHaveLength(2);
    for (const event of denied) {
      const json = JSON.stringify(event);
      expect(json).not.toContain(cust.accessToken);
      expect(json).not.toContain(cust.password);
      expect(json).not.toContain(cust.rt);
      expect(json.toLowerCase()).not.toContain('bearer ');
      expect(forbiddenKeys(event)).toEqual([]);
    }
    expect((await sessionsOf(victim.userId)).some(isRevoked)).toBe(false);
    expect((await me(victim)).status).toBe(200);
  });

  test('QA-AUTH-RBAC-003 — a customer with a fresh step-up still gets 403 FORBIDDEN', async () => {
    const victim = await newCustomer(2);
    const cust = await newCustomer(1);
    expect((await stepUp(cust)).status).toBe(200);

    expectError(await adminRevoke(cust, victim.userId), 403, 'FORBIDDEN');
    expectError(await adminRevoke(cust, cust.userId), 403, 'FORBIDDEN');
    expectError(await listEvents(cust), 403, 'FORBIDDEN');

    expect((await sessionsOf(victim.userId)).some(isRevoked)).toBe(false);
    expect((await sessionsOf(cust.userId)).some(isRevoked)).toBe(false);
  });

  test('QA-AUTH-RBAC-004 — admin lists security events paginated, newest first, filterable', async () => {
    const admin = await newAdmin();
    qa.clock.advance(1000);
    const cust = await newCustomer(3);
    qa.clock.advance(1000);
    expectError(
      await loginRequest({ ...customerCreds(3), password: WRONG_PASSWORD }),
      401,
      'INVALID_CREDENTIALS',
    );

    const full = await listEvents(admin, '?page=1&pageSize=50');
    expect(full.status).toBe(200);
    const { items } = pageOf(full.body);
    expect(items.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < items.length; i += 1) {
      expect(time(items[i - 1].at)).toBeGreaterThanOrEqual(time(items[i].at));
    }
    expect(items[0].type).toBe('login_failure');
    expect(items.map((i) => i.type)).toEqual(
      expect.arrayContaining(['admin_bootstrap', 'register', 'login_success', 'login_failure']),
    );
    for (const item of items) {
      expect(Object.keys(item)).toEqual(
        expect.arrayContaining([
          'id',
          'type',
          'outcome',
          'severity',
          'userId',
          'sessionId',
          'requestId',
          'at',
          'details',
        ]),
      );
    }

    const p1 = await listEvents(admin, '?page=1&pageSize=2');
    const p2 = await listEvents(admin, '?page=2&pageSize=2');
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    const first = pageOf(p1.body);
    const second = pageOf(p2.body);
    expect(first.meta).toEqual(expect.objectContaining({ page: 1, pageSize: 2 }));
    expect(second.meta).toEqual(expect.objectContaining({ page: 2, pageSize: 2 }));
    expect(totalOf(first.meta)).toBe(items.length);
    expect(first.items.map((i) => i.id)).toEqual(items.slice(0, 2).map((i) => i.id));
    expect(second.items.map((i) => i.id)).toEqual(items.slice(2, 4).map((i) => i.id));

    const byType = await listEvents(admin, '?type=login_success&pageSize=50');
    expect(byType.status).toBe(200);
    const typed = pageOf(byType.body).items;
    expect(typed).toHaveLength(2);
    expect(typed.every((i) => i.type === 'login_success')).toBe(true);

    const byUser = await listEvents(admin, `?userId=${admin.userId}&pageSize=50`);
    expect(byUser.status).toBe(200);
    const mine = pageOf(byUser.body).items;
    expect(mine.length).toBeGreaterThanOrEqual(1);
    expect(mine.every((i) => String(i.userId) === admin.userId)).toBe(true);
    expect(mine.some((i) => String(i.userId) === cust.userId)).toBe(false);
  });

  test('QA-AUTH-RBAC-005 — admin revoke without a current step-up gives 403 STEP_UP_REQUIRED', async () => {
    const admin = await newAdmin();
    const target = await newCustomer(7);

    expectError(await adminRevoke(admin, target.userId), 403, 'STEP_UP_REQUIRED');
    expect((await sessionsOf(target.userId)).some(isRevoked)).toBe(false);
    expect((await me(target)).status).toBe(200);

    expect((await stepUp(admin)).status).toBe(200);
    qa.clock.advance(301_000);
    const refreshed = await cookiePost(admin, 'refresh');
    expect(refreshed.status).toBe(200);
    const later = { ...admin, accessToken: refreshed.body.data.accessToken };

    expectError(await adminRevoke(later, target.userId), 403, 'STEP_UP_REQUIRED');
    expect((await sessionsOf(target.userId)).some(isRevoked)).toBe(false);
  });

  test('QA-AUTH-RBAC-006 — admin revoke with step-up kills all target sessions; unknown user 404', async () => {
    const admin = await newAdmin();
    const laptop = await newCustomer(5);
    const phone = await login(customerCreds(5));
    const bystander = await newCustomer(6);
    expect((await stepUp(admin)).status).toBe(200);

    const res = await adminRevoke(admin, laptop.userId);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ revokedCount: 2 });

    for (const s of [laptop, phone]) {
      expectError(await me(s), 401, 'UNAUTHENTICATED');
      expectError(await refreshWith(s.rt, s.ip), 401, 'UNAUTHENTICATED');
    }
    const docs = await sessionsOf(laptop.userId);
    expect(docs).toHaveLength(2);
    expect(docs.every(isRevoked)).toBe(true);
    expect((await me(bystander)).status).toBe(200);
    expect((await me(admin)).status).toBe(200);

    const revokedEvents = (await eventsOf('admin_sessions_revoked')).filter((e) =>
      JSON.stringify(e).includes(laptop.userId),
    );
    expect(revokedEvents).toHaveLength(1);

    // Owner decision 2026-12-10: a step-up grant is single-use for every protected operation.
    // The grant above was consumed, so a repeat without a new step-up is refused.
    expectError(await adminRevoke(admin, laptop.userId), 403, 'STEP_UP_REQUIRED');

    expect((await stepUp(admin)).status).toBe(200);
    const again = await adminRevoke(admin, laptop.userId);
    expect(again.status).toBe(200);
    expect(again.body.data).toEqual({ revokedCount: 0 });

    expect((await stepUp(admin)).status).toBe(200);
    expectError(await adminRevoke(admin, UNKNOWN_USER_ID), 404, 'NOT_FOUND');
    // The grant was accepted for authorization, so it is spent even though the target was unknown.
    expectError(await adminRevoke(admin, laptop.userId), 403, 'STEP_UP_REQUIRED');
  });

  test('QA-AUTH-RBAC-007 — /auth/me lists exactly the role permissions', async () => {
    const cust = await newCustomer(8);
    const admin = await newAdmin();

    const c = await me(cust);
    expect(c.status).toBe(200);
    expect(c.body.data.user.role).toBe('CUSTOMER');
    expect([...c.body.data.user.permissions].sort()).toEqual(CUSTOMER_PERMISSIONS);
    for (const p of ['audit:read', 'user:read:any', 'session:revoke:any', 'user:manage']) {
      expect(c.body.data.user.permissions).not.toContain(p);
    }

    const a = await me(admin);
    expect(a.status).toBe(200);
    expect(a.body.data.user.role).toBe('ADMIN');
    expect([...a.body.data.user.permissions].sort()).toEqual(ADMIN_PERMISSIONS);
  });

  test('QA-AUTH-RBAC-008 — admin bootstrap succeeds exactly once', async () => {
    await expectRejects(
      qa.bootstrapAdmin({ email: 'weak.admin@qa.test', fullName: 'Weak', password: 'password' }),
    );
    expect(await qa.db.count('system_bootstrap', {})).toBe(0);
    expect(await qa.db.count('users', { role: 'ADMIN' })).toBe(0);

    const admin = await newAdmin();

    await expectRejects(
      qa.bootstrapAdmin({
        email: 'second.admin@qa.test',
        fullName: 'Second Admin',
        password: OTHER_PASSWORD,
      }),
    );
    await expectRejects(
      qa.bootstrapAdmin({ email: ADMIN.email, fullName: 'Hijacked', password: OTHER_PASSWORD }),
    );

    expect(await qa.db.count('system_bootstrap', {})).toBe(1);
    expect(await qa.db.findOne('system_bootstrap', { _id: 'admin' })).not.toBeNull();
    expect(await qa.db.count('users', { role: 'ADMIN' })).toBe(1);
    expect(await qa.db.count('users', { emailNormalized: 'second.admin@qa.test' })).toBe(0);
    const adminDoc = await qa.db.findOne('users', { emailNormalized: ADMIN.email });
    expect(adminDoc.fullName).toBe(ADMIN.fullName);
    expect(adminDoc.role).toBe('ADMIN');

    const boot = (await eventsOf('admin_bootstrap')).filter((e) => e.outcome === 'success');
    expect(boot).toHaveLength(1);
    expect(String(boot[0].userId)).toBe(admin.userId);
    for (const e of await eventsOf('admin_bootstrap')) {
      const json = JSON.stringify(e);
      expect(json).not.toContain(ADMIN.password);
      expect(json).not.toContain(OTHER_PASSWORD);
    }

    expectError(
      await loginRequest({ ...ADMIN, password: OTHER_PASSWORD }),
      401,
      'INVALID_CREDENTIALS',
    );
    expect((await login(ADMIN)).res.body.data.user.role).toBe('ADMIN');
  });

  test.each([
    ['role ADMIN', { role: 'ADMIN' }],
    ['role admin (lower case)', { role: 'admin' }],
    ['isAdmin true', { isAdmin: true }],
    ['permissions', { permissions: ['audit:read', 'session:revoke:any'] }],
    ['status', { status: 'ACTIVE' }],
  ])('QA-AUTH-RBAC-009 — registration carrying %s gives 400', async (_label, extra) => {
    const creds = customerCreds(10);
    expectError(await register(creds, extra), 400, 'VALIDATION_ERROR');
    expect(await qa.db.count('users', { emailNormalized: creds.email })).toBe(0);
    expect(await qa.db.count('users', { role: 'ADMIN' })).toBe(0);
  });

  test('QA-AUTH-RBAC-009 — plain registration is CUSTOMER and cannot take over the admin', async () => {
    const creds = customerCreds(11);
    const fresh = await register(creds);
    expect(fresh.status).toBe(202);
    expect((await qa.db.findOne('users', { emailNormalized: creds.email })).role).toBe('CUSTOMER');

    await newAdmin();
    const takeover = await register({
      email: 'ROOT.ADMIN@QA.TEST',
      fullName: 'Not The Admin',
      password: OTHER_PASSWORD,
      ip: '198.51.100.12',
    });
    expect(takeover.status).toBe(202);
    expect(takeover.body.data).toEqual(fresh.body.data);

    expect(await qa.db.count('users', { emailNormalized: ADMIN.email })).toBe(1);
    expect(await qa.db.count('users', { role: 'ADMIN' })).toBe(1);
    const adminDoc = await qa.db.findOne('users', { emailNormalized: ADMIN.email });
    expect(adminDoc.role).toBe('ADMIN');
    expect(adminDoc.fullName).toBe(ADMIN.fullName);

    expectError(
      await loginRequest({ ...ADMIN, password: OTHER_PASSWORD }),
      401,
      'INVALID_CREDENTIALS',
    );
    expect((await login(ADMIN)).res.body.data.user.role).toBe('ADMIN');
  });
});

// ---------- CSRF, Origin, fixation, cookies, CORS ----------

describe('CSRF, Origin and session fixation', () => {
  test.each(BAD_CSRF)(
    'QA-AUTH-CSRF-001 — refresh is refused with %s',
    async (_label, headersFor) => {
      const s = await newCustomer(20);
      const csrfBefore = (await eventsOf('csrf_rejected')).length;
      const tokensBefore = await qa.db.count('refresh_tokens', { sessionId: s.sessionId });
      const generationBefore = (await sessionDoc(s.sessionId)).currentGeneration;

      const res = await cookiePost(s, 'refresh', headersFor());
      expectError(res, 403, 'FORBIDDEN');
      expect(cookieFrom(res, 'nexora_rt')).toBeNull();
      expect(await qa.db.count('refresh_tokens', { sessionId: s.sessionId })).toBe(tokensBefore);
      expect((await sessionDoc(s.sessionId)).currentGeneration).toBe(generationBefore);
      expect((await eventsOf('csrf_rejected')).length).toBe(csrfBefore + 1);
      for (const e of await eventsOf('csrf_rejected')) {
        expect(JSON.stringify(e)).not.toContain(s.rt);
        expect(e.outcome).not.toBe('success');
      }

      expect((await cookiePost(s, 'refresh')).status).toBe(200);
    },
  );

  test.each(BAD_CSRF)(
    'QA-AUTH-CSRF-001 — logout is refused with %s',
    async (_label, headersFor) => {
      const s = await newCustomer(21);
      const csrfBefore = (await eventsOf('csrf_rejected')).length;

      const res = await cookiePost(s, 'logout', headersFor());
      expectError(res, 403, 'FORBIDDEN');
      expect(cookieFrom(res, 'nexora_rt')).toBeNull();
      expect(isRevoked(await sessionDoc(s.sessionId))).toBe(false);
      expect((await me(s)).status).toBe(200);
      expect((await eventsOf('csrf_rejected')).length).toBe(csrfBefore + 1);

      expect((await cookiePost(s, 'logout')).status).toBe(204);
      expectError(await me(s), 401, 'UNAUTHENTICATED');
    },
  );

  test.each(BAD_CSRF)('QA-AUTH-CSRF-002 — lock is refused with %s', async (_label, headersFor) => {
    const s = await newCustomer(22);
    const csrfBefore = (await eventsOf('csrf_rejected')).length;

    expectError(await cookiePost(s, 'lock', headersFor()), 403, 'FORBIDDEN');
    expect(isSet((await sessionDoc(s.sessionId)).lockedAt)).toBe(false);
    expect((await me(s)).status).toBe(200);
    expect((await eventsOf('csrf_rejected')).length).toBe(csrfBefore + 1);

    expect((await cookiePost(s, 'lock')).status).toBe(204);
    expectError(await me(s), 401, 'SESSION_LOCKED');
  });

  test.each(BAD_CSRF)(
    'QA-AUTH-CSRF-002 — unlock is refused with %s',
    async (_label, headersFor) => {
      const s = await newCustomer(23);
      expect((await cookiePost(s, 'lock')).status).toBe(204);
      expectError(await me(s), 401, 'SESSION_LOCKED');
      const csrfBefore = (await eventsOf('csrf_rejected')).length;

      const res = await cookiePost(s, 'unlock', headersFor(), { password: s.password });
      expectError(res, 403, 'FORBIDDEN');
      expect(cookieFrom(res, 'nexora_rt')).toBeNull();
      expect(isSet((await sessionDoc(s.sessionId)).lockedAt)).toBe(true);
      expectError(await me(s), 401, 'SESSION_LOCKED');
      expect((await eventsOf('csrf_rejected')).length).toBe(csrfBefore + 1);
      for (const e of await eventsOf('csrf_rejected')) {
        expect(JSON.stringify(e)).not.toContain(s.password);
      }

      const ok = await cookiePost(s, 'unlock', csrfHeaders(), { password: s.password });
      expect(ok.status).toBe(200);
    },
  );

  test.each([
    ['a foreign Origin', () => FOREIGN_ORIGIN],
    ['Origin null', () => 'null'],
    ['a suffix-spoofed Origin', () => `${qa.allowedOrigin}.evil.example`],
    ['a scheme-mismatched Origin', () => qa.allowedOrigin.replace(/^http:/, 'https:')],
  ])('QA-AUTH-CSRF-003 — register and login with %s give 403', async (_label, originFor) => {
    const creds = customerCreds(24);
    expectError(await register(creds, {}, { Origin: originFor() }), 403, 'FORBIDDEN');
    expect(await qa.db.count('users', { emailNormalized: creds.email })).toBe(0);

    expect((await register(creds)).status).toBe(202);
    const res = await loginRequest(creds, qa.client(), { Origin: originFor() });
    expectError(res, 403, 'FORBIDDEN');
    expect(cookieFrom(res, 'nexora_rt')).toBeNull();
    const user = await qa.db.findOne('users', { emailNormalized: creds.email });
    expect(await sessionsOf(String(user._id))).toHaveLength(0);
    expect(await eventsOf('login_success')).toHaveLength(0);
  });

  test('QA-AUTH-CSRF-003 — register and login without Origin or with the allowed Origin succeed', async () => {
    const creds = customerCreds(25);
    expect((await register(creds)).status).toBe(202);
    await login(creds);
    await login(creds, qa.client(), { Origin: qa.allowedOrigin });

    const other = customerCreds(26);
    expect((await register(other, {}, { Origin: qa.allowedOrigin })).status).toBe(202);
  });

  test('QA-AUTH-CSRF-004 — each login is a new session; same-browser re-login revokes the old', async () => {
    const creds = customerCreds(27);
    expect((await register(creds)).status).toBe(202);
    const agent = qa.client();
    const first = await login(creds, agent);
    const second = await login(creds, agent);

    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.rt).toBeTruthy();
    expect(second.rt).not.toBe(first.rt);
    expect(isRevoked(await sessionDoc(first.sessionId))).toBe(true);
    expect(isRevoked(await sessionDoc(second.sessionId))).toBe(false);

    expectError(await refreshWith(first.rt, creds.ip), 401, 'UNAUTHENTICATED');
    expectError(await me(first), 401, 'UNAUTHENTICATED');
    expect((await me(second)).status).toBe(200);
    expect((await cookiePost(second, 'refresh')).status).toBe(200);
  });

  test('QA-AUTH-CSRF-005 — a planted or foreign refresh cookie is never adopted or revoked', async () => {
    const victim = customerCreds(28);
    expect((await register(victim)).status).toBe(202);
    const attacker = await newCustomer(29);

    const planted = 'a'.repeat(43);
    const res1 = await qa
      .request()
      .post(`${API}/auth/login`)
      .set('X-Forwarded-For', victim.ip)
      .set('Cookie', `nexora_rt=${planted}`)
      .send({ email: victim.email, password: victim.password });
    expect(res1.status).toBe(200);
    const issued1 = cookieFrom(res1, 'nexora_rt').value;
    expect(issued1).not.toBe(planted);
    expect(await qa.db.count('refresh_tokens', { tokenHash: sha256(planted) })).toBe(0);
    expectError(await refreshWith(planted, victim.ip), 401, 'UNAUTHENTICATED');

    const res2 = await qa
      .request()
      .post(`${API}/auth/login`)
      .set('X-Forwarded-For', victim.ip)
      .set('Cookie', `nexora_rt=${attacker.rt}`)
      .send({ email: victim.email, password: victim.password });
    expect(res2.status).toBe(200);
    // Owner decision 2026-12-10: an incoming cookie is never proof of identity, and logging in
    // must not revoke ANOTHER user's session. The browser's cookie is replaced (same name and
    // path), and the newly authenticated user gets a fresh session.
    const replaced = cookieFrom(res2, 'nexora_rt');
    const issued2 = replaced.value;
    expect(issued2).not.toBe(attacker.rt);
    expect(replaced.attrs).toContain('path=/api/v1/auth');
    expect(res2.body.data.session.id).not.toBe(attacker.sessionId);
    expect(isRevoked(await sessionDoc(attacker.sessionId))).toBe(false);
    // The attacker's own browser (holding RM) is unaffected.
    expect((await refreshWith(attacker.rt, attacker.ip)).status).toBe(200);

    const refreshed = await refreshWith(issued2, victim.ip);
    expect(refreshed.status).toBe(200);
    const who = await me({ ip: victim.ip }, refreshed.body.data.accessToken);
    expect(who.status).toBe(200);
    expect(who.body.data.user.email).toBe(victim.email);
  });

  test('QA-AUTH-CSRF-006 — refresh and device cookies carry the required attributes', async () => {
    const creds = customerCreds(30);
    expect((await register(creds)).status).toBe(202);
    const s = await login(creds);

    const checkRt = (cookie) => {
      expect(cookie).not.toBeNull();
      expect(cookie.attrs).toEqual(
        expect.arrayContaining(['httponly', 'samesite=strict', 'path=/api/v1/auth']),
      );
      expect(maxAge(cookie)).toBe(86400);
    };
    checkRt(cookieFrom(s.res, 'nexora_rt'));
    expect(JSON.stringify(s.res.body)).not.toContain(s.rt);

    const dev = cookieFrom(s.res, 'nexora_dev');
    expect(dev).not.toBeNull();
    expect(dev.attrs).toEqual(
      expect.arrayContaining(['httponly', 'samesite=strict', 'path=/api/v1/auth']),
    );
    expect(maxAge(dev)).toBe(15552000);

    const refreshed = await cookiePost(s, 'refresh');
    expect(refreshed.status).toBe(200);
    const newRt = cookieFrom(refreshed, 'nexora_rt');
    checkRt(newRt);
    expect(newRt.value).not.toBe(s.rt);
    expect(JSON.stringify(refreshed.body)).not.toContain(newRt.value);

    const out = await cookiePost(s, 'logout');
    expect(out.status).toBe(204);
    const cleared = cookieFrom(out, 'nexora_rt');
    expect(cleared).not.toBeNull();
    expect(maxAge(cleared)).toBe(0);
  });

  test('QA-AUTH-CSRF-007 — CORS allows X-Nexora-Client for the allowed origin only', async () => {
    const ok = await qa
      .request()
      .options(`${API}/auth/refresh`)
      .set('Origin', qa.allowedOrigin)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,x-nexora-client');
    expect([200, 204]).toContain(ok.status);
    expect(ok.headers['access-control-allow-origin']).toBe(qa.allowedOrigin);
    expect((ok.headers['access-control-allow-headers'] ?? '').toLowerCase()).toContain(
      'x-nexora-client',
    );

    const foreign = await qa
      .request()
      .options(`${API}/auth/refresh`)
      .set('Origin', FOREIGN_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,x-nexora-client');
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();

    const post = await qa
      .request()
      .post(`${API}/auth/login`)
      .set('Origin', FOREIGN_ORIGIN)
      .set('X-Forwarded-For', '203.0.113.50')
      .send({ email: 'nobody@qa.test', password: WRONG_PASSWORD });
    expect(post.status).toBe(403);
    expect(post.headers['access-control-allow-origin']).toBeUndefined();
  });
});

// ---------- audit ----------

describe('Security audit log', () => {
  test('QA-AUTH-AUD-001 — a full sign-in journey is fully audited', async () => {
    const creds = customerCreds(31);
    expect((await register(creds)).status).toBe(202);
    qa.clock.advance(1000);
    expectError(
      await loginRequest({ ...creds, password: WRONG_PASSWORD }),
      401,
      'INVALID_CREDENTIALS',
    );
    qa.clock.advance(1000);
    const s = await login(creds);
    qa.clock.advance(1000);
    expect((await cookiePost(s, 'refresh')).status).toBe(200);
    qa.clock.advance(1000);
    expect((await cookiePost(s, 'logout')).status).toBe(204);

    const all = await allEvents();
    const pick = (type) => all.filter((e) => e.type === type);
    const own = (type) => pick(type).filter((e) => String(e.userId) === s.userId);

    expect(own('register')).toHaveLength(1);
    const failures = pick('login_failure');
    expect(failures.length).toBeGreaterThanOrEqual(1);
    expect(failures[0].outcome).toBe('failure');
    for (const type of ['login_success', 'token_rotated', 'logout']) {
      const evs = own(type);
      expect(evs).toHaveLength(1);
      expect(String(evs[0].sessionId)).toBe(s.sessionId);
    }
    expect(own('login_success')[0].outcome).toBe('success');

    const order = [
      own('register')[0],
      failures[0],
      own('login_success')[0],
      own('token_rotated')[0],
      own('logout')[0],
    ].map((e) => time(e.at));
    for (let i = 1; i < order.length; i += 1) expect(order[i]).toBeGreaterThan(order[i - 1]);

    for (const e of all) {
      expect(['success', 'failure', 'blocked']).toContain(e.outcome);
      expect(['info', 'warning', 'high']).toContain(e.severity);
      expect(typeof e.requestId).toBe('string');
      expect(e.requestId.length).toBeGreaterThan(0);
      expect(isSet(e.at)).toBe(true);
      expect(e.ipHash).toBeTruthy();
      expect(e.ipHash).not.toBe(creds.ip);
    }
  });

  test('QA-AUTH-AUD-002 — no security event contains a secret or a raw IP', async () => {
    const creds = customerCreds(77);
    const wrongLogin = 'Wrong login phrase for audit check';
    const wrongStepUp = 'Wrong step up phrase for audit check';
    expect((await register(creds)).status).toBe(202);
    expectError(await loginRequest({ ...creds, password: wrongLogin }), 401, 'INVALID_CREDENTIALS');

    const s = await login(creds);
    const devCookie = cookieFrom(s.res, 'nexora_dev').value;
    const refreshed = await cookiePost(s, 'refresh');
    expect(refreshed.status).toBe(200);
    const a2 = refreshed.body.data.accessToken;
    const r2 = cookieFrom(refreshed, 'nexora_rt').value;
    const s2 = { ...s, accessToken: a2 };

    expectError(await stepUp(s2, wrongStepUp), 401, 'INVALID_CREDENTIALS');
    expect((await stepUp(s2)).status).toBe(200);
    expect((await cookiePost(s, 'lock')).status).toBe(204);
    const unlocked = await cookiePost(s, 'unlock', csrfHeaders(), { password: creds.password });
    expect(unlocked.status).toBe(200);
    const a3 = unlocked.body.data.accessToken;
    const r3 = cookieFrom(unlocked, 'nexora_rt').value;
    const s3 = { ...s, accessToken: a3 };

    expectError(await listEvents(s3), 403, 'FORBIDDEN');
    expectError(
      await cookiePost(s, 'refresh', { Origin: FOREIGN_ORIGIN, 'X-Nexora-Client': 'web' }),
      403,
      'FORBIDDEN',
    );
    expect((await cookiePost(s, 'logout')).status).toBe(204);

    const tokenHashes = (await qa.db.find('refresh_tokens', { sessionId: s.sessionId })).map(
      (d) => d.tokenHash,
    );
    expect(tokenHashes).toContain(sha256(s.rt));

    const all = await allEvents();
    expect(all.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        'register',
        'login_failure',
        'login_success',
        'token_rotated',
        'step_up_failure',
        'step_up_success',
        'session_locked',
        'session_unlocked',
        'authz_denied',
        'csrf_rejected',
        'logout',
      ]),
    );

    const secrets = [
      creds.password,
      wrongLogin,
      wrongStepUp,
      s.accessToken,
      a2,
      a3,
      s.rt,
      r2,
      r3,
      devCookie,
      ...tokenHashes,
      creds.ip,
    ];
    for (const event of all) {
      const json = JSON.stringify(event);
      for (const secret of secrets) expect(json).not.toContain(secret);
      expect(forbiddenKeys(event)).toEqual([]);
    }
  });
});
