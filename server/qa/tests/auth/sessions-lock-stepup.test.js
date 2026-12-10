import { createHash, randomUUID } from 'node:crypto';
import { API, startQaApp } from '../../support/http.js';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TIMEOUT = 60000;

const PASSWORD = 'Quiet orchid ladder 47 river';
const NEW_PASSWORD = 'Copper falcon meadow 83 drift';
const THIRD_PASSWORD = 'Velvet canyon summit 29 pebble';
const WRONG_PASSWORD = 'Definitely not the right one 0';

let qa;
let seq = 0;

beforeAll(async () => {
  qa = await startQaApp({
    label: 'auth-sessions',
    trustProxy: 1,
    authRateLimitPerMinute: 10000,
    startTime: '2027-01-01T00:00:00.000Z',
  });
});

afterAll(async () => {
  await qa?.stop();
});

beforeEach(async () => {
  await qa.reset();
});

// ---------- helpers ----------

function setCookies(res) {
  const raw = res.headers['set-cookie'];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function rtHeader(res) {
  return setCookies(res).find((c) => c.startsWith('nexora_rt='));
}

function rtValue(res) {
  const header = rtHeader(res);
  return header ? header.split(';')[0].slice('nexora_rt='.length) : undefined;
}

function rtCleared(res) {
  const header = rtHeader(res);
  return Boolean(header) && /;\s*max-age=0\s*(;|$)/i.test(header);
}

function sha256(value) {
  return createHash('sha256').update(decodeURIComponent(value)).digest('hex');
}

function nowMs() {
  return qa.clock.now().getTime();
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function expectError(res, status, code) {
  expect(res.status).toBe(status);
  expect(res.body.success).toBe(false);
  expect(res.body.error.code).toBe(code);
}

function expectNoContent(res) {
  expect(res.status).toBe(204);
  expect(res.text).toBeFalsy();
}

async function newUser(tag) {
  seq += 1;
  const user = {
    email: `${tag}${seq}@example.test`,
    fullName: `QA ${tag} ${seq}`,
    password: PASSWORD,
    ip: `10.44.${Math.floor(seq / 200)}.${(seq % 200) + 1}`,
  };
  const res = await qa
    .request()
    .post(`${API}/auth/register`)
    .set('X-Forwarded-For', user.ip)
    .send({ email: user.email, fullName: user.fullName, password: user.password });
  expect(res.status).toBe(202);
  return user;
}

function attemptLogin(user, password, userAgent = 'QA-Agent/1.0') {
  return qa
    .request()
    .post(`${API}/auth/login`)
    .set('X-Forwarded-For', user.ip)
    .set('User-Agent', userAgent)
    .send({ email: user.email, password });
}

async function login(user, { password = user.password, userAgent = 'QA-Agent/1.0' } = {}) {
  const res = await attemptLogin(user, password, userAgent);
  expect(res.status).toBe(200);
  const rt = rtValue(res);
  expect(rt).toBeTruthy();
  return {
    user,
    userId: res.body.data.user.id,
    sessionId: res.body.data.session.id,
    accessToken: res.body.data.accessToken,
    rt,
  };
}

function bearer(method, path, session, token = session.accessToken) {
  return qa
    .request()
    [method](`${API}${path}`)
    .set('X-Forwarded-For', session.user.ip)
    .set('Authorization', `Bearer ${token}`);
}

function cookieCall(path, user, rt) {
  const req = qa
    .request()
    .post(`${API}${path}`)
    .set('X-Forwarded-For', user.ip)
    .set('Origin', qa.allowedOrigin)
    .set('X-Nexora-Client', 'web');
  return rt === undefined ? req : req.set('Cookie', `nexora_rt=${rt}`);
}

const me = (s, token) => bearer('get', '/auth/me', s, token);
const refresh = (s, rt = s.rt) => cookieCall('/auth/refresh', s.user, rt);
const logout = (s, rt = s.rt) => cookieCall('/auth/logout', s.user, rt);
const lock = (s) => cookieCall('/auth/lock', s.user, s.rt);
const unlock = (s, password) => cookieCall('/auth/unlock', s.user, s.rt).send({ password });
const stepUp = (s, password) => bearer('post', '/auth/step-up', s).send({ password });
const changePassword = (s, currentPassword, newPassword) =>
  bearer('post', '/auth/password', s).send({ currentPassword, newPassword });
const deleteSession = (s, id) => bearer('delete', `/auth/sessions/${id}`, s);

async function refreshOk(s) {
  const res = await refresh(s);
  expect(res.status).toBe(200);
  s.accessToken = res.body.data.accessToken;
  s.rt = rtValue(res);
  expect(s.rt).toBeTruthy();
  return res;
}

async function expectRevokedEverywhere(s) {
  expectError(await me(s), 401, 'UNAUTHENTICATED');
  const r = await refresh(s);
  expectError(r, 401, 'UNAUTHENTICATED');
  expect(rtCleared(r)).toBe(true);
}

async function sessionDoc(id) {
  return qa.db.findOne('auth_sessions', { _id: id });
}

function sessionList(res) {
  return Array.isArray(res.body.data) ? res.body.data : res.body.data.sessions;
}

// ---------- logout and revocation ----------

describe('logout and session revocation', () => {
  test(
    'QA-AUTH-REV-001 — logout revokes the current session immediately',
    async () => {
      const u = await newUser('revlogout');
      const s = await login(u);

      const out = await logout(s);
      expectNoContent(out);
      expect(rtCleared(out)).toBe(true);
      expect((await sessionDoc(s.sessionId)).revokedAt).toBeTruthy();

      await expectRevokedEverywhere(s);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-REV-001 — logout with the token just rotated from revokes the session',
    async () => {
      const u = await newUser('revrotated');
      const s = await login(u);
      const rotatedFrom = s.rt;
      await refreshOk(s);

      const out = await logout(s, rotatedFrom);
      expectNoContent(out);
      expect(rtCleared(out)).toBe(true);
      expect((await sessionDoc(s.sessionId)).revokedAt).toBeTruthy();
      await expectRevokedEverywhere(s);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-REV-002 — logout with no cookie or an unknown cookie still returns 204',
    async () => {
      const u = await newUser('revnocookie');
      const bystander = await login(u);

      const none = await cookieCall('/auth/logout', u);
      expectNoContent(none);
      expect(rtCleared(none)).toBe(true);

      const unknownRt = Buffer.from(randomUUID() + randomUUID())
        .toString('base64url')
        .slice(0, 43);
      const unknown = await cookieCall('/auth/logout', u, unknownRt);
      expectNoContent(unknown);
      expect(rtCleared(unknown)).toBe(true);

      expect((await me(bystander)).status).toBe(200);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-REV-003 — logout-all from device 1 revokes every session of the user',
    async () => {
      const u = await newUser('revall');
      const other = await newUser('revallother');
      const d1 = await login(u, { userAgent: 'QA-Device-One' });
      const d2 = await login(u, { userAgent: 'QA-Device-Two' });
      const dv = await login(other);

      const res = await bearer('post', '/auth/logout-all', d1);
      expectNoContent(res);
      expect(rtCleared(res)).toBe(true);

      await expectRevokedEverywhere(d1);
      await expectRevokedEverywhere(d2);
      expect((await sessionDoc(d1.sessionId)).revokedAt).toBeTruthy();
      expect((await sessionDoc(d2.sessionId)).revokedAt).toBeTruthy();

      expect((await me(dv)).status).toBe(200);
    },
    TIMEOUT,
  );

  test(
    "QA-AUTH-REV-004 — session list shows only the caller's live sessions, without secrets",
    async () => {
      const u = await newUser('revlist');
      const other = await newUser('revlistother');
      const d0 = await login(u, { userAgent: 'QA-Old-Device' });
      qa.clock.advance(25 * HOUR);

      const t1 = nowMs();
      const d1 = await login(u, { userAgent: 'QA-Device-One' });
      qa.clock.advance(60 * SEC);
      const longUa = `Mozilla/5.0 QA ${'x'.repeat(250)}`.slice(0, 250);
      const d2 = await login(u, { userAgent: longUa });
      qa.clock.advance(60 * SEC);
      const d3 = await login(u, { userAgent: 'QA-Device-Three' });
      expectNoContent(await logout(d3));
      const dv = await login(other);

      const res1 = await bearer('get', '/auth/sessions', d1);
      expect(res1.status).toBe(200);
      const list1 = sessionList(res1);
      expect(list1.map((e) => e.id)).toEqual([d2.sessionId, d1.sessionId]);
      for (const entry of list1) {
        expect(Object.keys(entry).sort()).toEqual(
          ['absoluteExpiresAt', 'createdAt', 'current', 'id', 'lastActiveAt', 'userAgent'].sort(),
        );
      }
      const e1 = list1.find((e) => e.id === d1.sessionId);
      const e2 = list1.find((e) => e.id === d2.sessionId);
      expect(e1.current).toBe(true);
      expect(e2.current).toBe(false);
      expect(e1.createdAt).toBe(iso(t1));
      expect(e1.absoluteExpiresAt).toBe(iso(t1 + 7 * DAY));
      expect(e1.userAgent).toBe('QA-Device-One');
      expect(e2.userAgent).toBe(longUa.slice(0, 200));

      const res2 = await bearer('get', '/auth/sessions', d2);
      expect(res2.status).toBe(200);
      const list2 = sessionList(res2);
      expect(list2.find((e) => e.id === d2.sessionId).current).toBe(true);
      expect(list2.find((e) => e.id === d1.sessionId).current).toBe(false);

      const body = JSON.stringify([res1.body, res2.body]);
      for (const s of [d0, d1, d2, d3, dv]) {
        expect(body).not.toContain(s.rt);
        expect(body).not.toContain(sha256(s.rt));
      }
      expect(body).not.toContain(u.ip);
      expect(body).not.toContain(dv.sessionId);
      expect(body).not.toContain(d0.sessionId);
      expect(body).not.toContain(d3.sessionId);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-REV-005 — deleting a session that is not the caller’s to delete gives 404',
    async () => {
      const u = await newUser('revdel');
      const v = await newUser('revdelother');
      const d1 = await login(u);
      const d2 = await login(u);
      const dv = await login(v);

      expectError(await deleteSession(d1, dv.sessionId), 404, 'NOT_FOUND');
      expectError(await deleteSession(d1, randomUUID()), 404, 'NOT_FOUND');
      expectError(await deleteSession(d1, 'not-a-uuid'), 404, 'NOT_FOUND');
      expectNoContent(await deleteSession(d1, d2.sessionId));
      expectError(await deleteSession(d1, d2.sessionId), 404, 'NOT_FOUND');

      expect((await sessionDoc(dv.sessionId)).revokedAt ?? null).toBeNull();
      expect((await me(dv)).status).toBe(200);
      await refreshOk(dv);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-REV-006 — revoking your own other session, then the current session',
    async () => {
      const u = await newUser('revown');
      const d1 = await login(u);
      const d2 = await login(u);

      expectNoContent(await deleteSession(d1, d2.sessionId));
      await expectRevokedEverywhere(d2);
      expect((await me(d1)).status).toBe(200);

      expectNoContent(await deleteSession(d1, d1.sessionId));
      await expectRevokedEverywhere(d1);

      expect((await sessionDoc(d1.sessionId)).revokedAt).toBeTruthy();
      expect((await sessionDoc(d2.sessionId)).revokedAt).toBeTruthy();
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-REV-007 — Area D audit events are recorded and contain no secrets',
    async () => {
      const u = await newUser('auditd');
      const d1 = await login(u, { userAgent: 'QA-Audit-One' });
      const d2 = await login(u, { userAgent: 'QA-Audit-Two' });
      const d3 = await login(u, { userAgent: 'QA-Audit-Three' });
      const secrets = [PASSWORD, NEW_PASSWORD, WRONG_PASSWORD, u.ip];
      const track = (...sessions) => {
        for (const s of sessions) {
          secrets.push(s.accessToken, s.rt, decodeURIComponent(s.rt), sha256(s.rt));
        }
      };
      track(d1, d2, d3);

      expectNoContent(await deleteSession(d1, d2.sessionId));
      expectNoContent(await lock(d1));
      expectError(await unlock(d1, WRONG_PASSWORD), 401, 'INVALID_CREDENTIALS');
      const un = await unlock(d1, PASSWORD);
      expect(un.status).toBe(200);
      d1.accessToken = un.body.data.accessToken;
      d1.rt = rtValue(un);
      track(d1);

      expectError(await stepUp(d1, WRONG_PASSWORD), 401, 'INVALID_CREDENTIALS');
      expect((await stepUp(d1, PASSWORD)).status).toBe(200);
      expectNoContent(await changePassword(d1, PASSWORD, NEW_PASSWORD));
      expectNoContent(await logout(d1));

      const d4 = await login(u, { password: NEW_PASSWORD });
      track(d4);
      expectNoContent(await bearer('post', '/auth/logout-all', d4));

      const all = await qa.db.find('security_events', {});
      const mine = all.filter((e) => String(e.userId) === d1.userId);
      const types = mine.map((e) => e.type);

      const expected = [
        ['session_revoked', 'success', null],
        ['session_locked', 'success', d1.sessionId],
        ['unlock_failure', 'failure', d1.sessionId],
        ['session_unlocked', 'success', d1.sessionId],
        ['step_up_failure', 'failure', d1.sessionId],
        ['step_up_success', 'success', d1.sessionId],
        ['password_changed', 'success', d1.sessionId],
        ['logout', 'success', d1.sessionId],
        ['logout_all', 'success', d4.sessionId],
      ];
      for (const [type, outcome, sessionId] of expected) {
        expect(types).toContain(type);
        const event = mine.find((e) => e.type === type);
        expect(event.outcome).toBe(outcome);
        if (sessionId) expect(String(event.sessionId)).toBe(sessionId);
      }

      const dump = JSON.stringify(all);
      for (const secret of secrets) {
        expect(dump.includes(secret)).toBe(false);
      }
    },
    TIMEOUT,
  );
});

// ---------- lock and unlock ----------

describe('server lock and unlock', () => {
  test(
    'QA-AUTH-LOCK-001 — activity keeps a session active; 16 minutes without activity locks it',
    async () => {
      const u = await newUser('lockidle');
      const s = await login(u);

      qa.clock.advance(14 * MIN);
      await refreshOk(s);
      expect((await me(s)).status).toBe(200);

      qa.clock.advance(14 * MIN);
      await refreshOk(s);
      expect((await me(s)).status).toBe(200);

      qa.clock.advance(13 * MIN);
      await refreshOk(s);
      qa.clock.advance(3 * MIN);

      expectError(await me(s), 401, 'SESSION_LOCKED');
      const r = await refresh(s);
      expectError(r, 401, 'SESSION_LOCKED');
      expect(rtCleared(r)).toBe(false);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-LOCK-002 — refresh calls alone do not count as activity',
    async () => {
      const u = await newUser('lockrefresh');
      const s = await login(u);

      for (let i = 0; i < 3; i += 1) {
        qa.clock.advance(4 * MIN);
        await refreshOk(s);
      }
      qa.clock.advance(4 * MIN);

      expectError(await me(s), 401, 'SESSION_LOCKED');
      const r = await refresh(s);
      expectError(r, 401, 'SESSION_LOCKED');
      expect(rtCleared(r)).toBe(false);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-LOCK-003 — POST /auth/lock locks the session immediately',
    async () => {
      const u = await newUser('lockexplicit');
      const s = await login(u);

      expectNoContent(await lock(s));
      const doc = await sessionDoc(s.sessionId);
      expect(doc.lockedAt).toBeTruthy();
      expect(doc.revokedAt ?? null).toBeNull();

      expectError(await me(s), 401, 'SESSION_LOCKED');
      expectError(await bearer('post', '/auth/activity', s), 401, 'SESSION_LOCKED');
      const r = await refresh(s);
      expectError(r, 401, 'SESSION_LOCKED');
      expect(rtCleared(r)).toBe(false);

      expectNoContent(await cookieCall('/auth/lock', u));
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-LOCK-004 — unlocking with the correct password restores the session',
    async () => {
      const u = await newUser('lockunlock');
      const s = await login(u);
      qa.clock.advance(10 * MIN);
      expectNoContent(await lock(s));
      const oldRt = s.rt;

      const res = await unlock(s, PASSWORD);
      expect(res.status).toBe(200);
      expect(typeof res.body.data.accessToken).toBe('string');
      expect(res.body.data.accessTokenExpiresAt).toBe(iso(nowMs() + 300 * SEC));
      const newRt = rtValue(res);
      expect(newRt).toBeTruthy();
      expect(newRt).not.toBe(oldRt);
      expect(rtCleared(res)).toBe(false);
      expect((await sessionDoc(s.sessionId)).lockedAt ?? null).toBeNull();

      s.accessToken = res.body.data.accessToken;
      s.rt = newRt;
      const meRes = await me(s);
      expect(meRes.status).toBe(200);
      expect(meRes.body.data.session.idleExpiresAt).toBe(iso(nowMs() + 24 * HOUR));
      await refreshOk(s);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-LOCK-005 — wrong unlock passwords: 401, cooldown 429, 5th failure revokes',
    async () => {
      const u = await newUser('lockwrong');
      const s = await login(u);
      expectNoContent(await lock(s));

      for (let i = 0; i < 3; i += 1) {
        expectError(await unlock(s, WRONG_PASSWORD), 401, 'INVALID_CREDENTIALS');
      }
      const cooldown = await unlock(s, PASSWORD);
      expectError(cooldown, 429, 'RATE_LIMITED');
      expect(Number(cooldown.headers['retry-after'])).toBe(2);
      expectError(await refresh(s), 401, 'SESSION_LOCKED');

      qa.clock.advance(2 * SEC);
      expectError(await unlock(s, WRONG_PASSWORD), 401, 'INVALID_CREDENTIALS');
      qa.clock.advance(5 * SEC);
      const fifth = await unlock(s, WRONG_PASSWORD);
      expectError(fifth, 401, 'UNAUTHENTICATED');
      expect(rtCleared(fifth)).toBe(true);
      expect((await sessionDoc(s.sessionId)).revokedAt).toBeTruthy();

      qa.clock.advance(60 * SEC);
      expectError(await unlock(s, PASSWORD), 401, 'UNAUTHENTICATED');
      expectError(await refresh(s), 401, 'UNAUTHENTICATED');
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-LOCK-006 — a locked session can be unlocked just before its idle expiry',
    async () => {
      const u = await newUser('lockbefore');
      const s = await login(u);
      expectNoContent(await lock(s));
      qa.clock.advance(23 * HOUR + 59 * MIN);

      const res = await unlock(s, PASSWORD);
      expect(res.status).toBe(200);
      s.accessToken = res.body.data.accessToken;
      s.rt = rtValue(res);
      expect((await me(s)).status).toBe(200);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-LOCK-006 — a locked session past its 24 h idle expiry cannot be unlocked',
    async () => {
      const u = await newUser('lockafter');
      const s = await login(u);
      expectNoContent(await lock(s));
      qa.clock.advance(24 * HOUR + MIN);

      expectError(await unlock(s, PASSWORD), 401, 'UNAUTHENTICATED');
      const r = await refresh(s);
      expectError(r, 401, 'UNAUTHENTICATED');
      expect(rtCleared(r)).toBe(true);
    },
    TIMEOUT,
  );
});

// ---------- step-up and password change ----------

describe('step-up and password change', () => {
  test(
    'QA-AUTH-STEP-001 — password change without step-up is refused; login is not step-up',
    async () => {
      const u = await newUser('stepnone');
      const s = await login(u);

      const meRes = await me(s);
      expect(meRes.status).toBe(200);
      expect(meRes.body.data.session.stepUpValidUntil).toBeNull();

      expectError(await changePassword(s, PASSWORD, NEW_PASSWORD), 403, 'STEP_UP_REQUIRED');
      expectError(await stepUp(s, WRONG_PASSWORD), 401, 'INVALID_CREDENTIALS');
      expectError(await changePassword(s, PASSWORD, NEW_PASSWORD), 403, 'STEP_UP_REQUIRED');

      const fresh = await login(u);
      expectError(await changePassword(fresh, PASSWORD, NEW_PASSWORD), 403, 'STEP_UP_REQUIRED');

      expect((await attemptLogin(u, PASSWORD)).status).toBe(200);
      expectError(await attemptLogin(u, NEW_PASSWORD), 401, 'INVALID_CREDENTIALS');
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-STEP-002 — step-up lasts 300 s, for its own session only',
    async () => {
      const u = await newUser('stepwindow');
      const d1 = await login(u);
      const d2 = await login(u);
      const t0 = nowMs();

      const su = await stepUp(d1, PASSWORD);
      expect(su.status).toBe(200);
      expect(su.body.data.stepUpValidUntil).toBe(iso(t0 + 300 * SEC));
      expect((await me(d1)).body.data.session.stepUpValidUntil).toBe(iso(t0 + 300 * SEC));

      expectError(await changePassword(d2, PASSWORD, NEW_PASSWORD), 403, 'STEP_UP_REQUIRED');

      qa.clock.advance(301 * SEC);
      await refreshOk(d1);
      expectError(await changePassword(d1, PASSWORD, NEW_PASSWORD), 403, 'STEP_UP_REQUIRED');

      expect((await attemptLogin(u, PASSWORD)).status).toBe(200);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-STEP-003 — successful password change',
    async () => {
      const u = await newUser('stepchange');
      const d1 = await login(u, { userAgent: 'QA-Change-One' });
      const d2 = await login(u, { userAgent: 'QA-Change-Two' });

      expect((await stepUp(d1, PASSWORD)).status).toBe(200);
      qa.clock.advance(60 * SEC);

      expectNoContent(await changePassword(d1, PASSWORD, NEW_PASSWORD));

      await expectRevokedEverywhere(d2);
      expect((await sessionDoc(d2.sessionId)).revokedAt).toBeTruthy();

      expect((await me(d1)).status).toBe(200);
      await refreshOk(d1);
      expect((await me(d1)).status).toBe(200);
      expect((await sessionDoc(d1.sessionId)).revokedAt ?? null).toBeNull();

      expectError(await changePassword(d1, NEW_PASSWORD, THIRD_PASSWORD), 403, 'STEP_UP_REQUIRED');

      expectError(await attemptLogin(u, PASSWORD), 401, 'INVALID_CREDENTIALS');
      expect((await attemptLogin(u, NEW_PASSWORD)).status).toBe(200);
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-STEP-004 — rejected password changes leave everything unchanged',
    async () => {
      const u = await newUser('stepreject');
      const s = await login(u);
      const localPart = u.email.split('@')[0];
      expect((await stepUp(s, PASSWORD)).status).toBe(200);

      const same = await changePassword(s, PASSWORD, PASSWORD);
      expectError(same, 400, 'VALIDATION_ERROR');

      const policyFailures = [
        'short phrase',
        'Gentle nexora morning tide',
        'Harbor abcdefgh lantern',
        `Seaside ${localPart} quiet hill`,
        'Amber kettle '.repeat(10).slice(0, 129),
      ];
      for (const newPassword of policyFailures) {
        const res = await changePassword(s, PASSWORD, newPassword);
        expectError(res, 400, 'VALIDATION_ERROR');
        expect((res.body.error.details ?? []).map((d) => d.path)).toContain('body.newPassword');
      }

      expectError(
        await changePassword(s, WRONG_PASSWORD, NEW_PASSWORD),
        401,
        'INVALID_CREDENTIALS',
      );

      expect((await me(s)).status).toBe(200);
      expect((await attemptLogin(u, PASSWORD)).status).toBe(200);
      expectError(await attemptLogin(u, NEW_PASSWORD), 401, 'INVALID_CREDENTIALS');
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-STEP-005 — five wrong step-up passwords revoke the session',
    async () => {
      const u = await newUser('stepfive');
      const s = await login(u);

      for (let i = 0; i < 3; i += 1) {
        expectError(await stepUp(s, WRONG_PASSWORD), 401, 'INVALID_CREDENTIALS');
      }
      const cooldown = await stepUp(s, PASSWORD);
      expectError(cooldown, 429, 'RATE_LIMITED');
      expect(Number(cooldown.headers['retry-after'])).toBe(2);
      expect((await me(s)).body.data.session.stepUpValidUntil).toBeNull();

      qa.clock.advance(2 * SEC);
      expectError(await stepUp(s, WRONG_PASSWORD), 401, 'INVALID_CREDENTIALS');
      qa.clock.advance(5 * SEC);
      expectError(await stepUp(s, WRONG_PASSWORD), 401, 'UNAUTHENTICATED');

      expect((await sessionDoc(s.sessionId)).revokedAt).toBeTruthy();
      await expectRevokedEverywhere(s);

      qa.clock.advance(60 * SEC);
      expectError(await stepUp(s, PASSWORD), 401, 'UNAUTHENTICATED');
    },
    TIMEOUT,
  );

  test(
    'QA-AUTH-STEP-005 — step-up and unlock failures share one per-session counter',
    async () => {
      const u = await newUser('stepshared');
      const s = await login(u);

      for (let i = 0; i < 3; i += 1) {
        expectError(await stepUp(s, WRONG_PASSWORD), 401, 'INVALID_CREDENTIALS');
      }
      expectNoContent(await lock(s));

      qa.clock.advance(2 * SEC);
      expectError(await unlock(s, WRONG_PASSWORD), 401, 'INVALID_CREDENTIALS');
      qa.clock.advance(5 * SEC);
      const fifth = await unlock(s, WRONG_PASSWORD);
      expectError(fifth, 401, 'UNAUTHENTICATED');
      expect(rtCleared(fifth)).toBe(true);
      expect((await sessionDoc(s.sessionId)).revokedAt).toBeTruthy();
    },
    TIMEOUT,
  );
});
