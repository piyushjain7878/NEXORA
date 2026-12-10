/**
 * Independent QA — Area C: access tokens, session expiry, refresh rotation, reuse, concurrency.
 * Scenarios: QA-AUTH-TOK-001…007, QA-AUTH-ROT-001…009.
 * Source of truth: docs/api/auth.md §1, §3, §4.2–4.4, §5, §7, §8.
 * Designed without access to server/src or server/tests.
 */
import crypto from 'node:crypto';

import { API, startQaApp } from '../../support/http.js';

const PASSWORD = 'violet harbour lantern drift';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RT = 'nexora_rt';
const COOKIE_PATH = '/api/v1/auth';
const LONG_TIMEOUT = 300_000;

let qa;
let seq = 0;

beforeAll(async () => {
  qa = await startQaApp({
    label: 'auth-tokens',
    trustProxy: 0,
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

const nowMs = () => new Date(qa.clock.now()).getTime();
const advance = async (ms) => {
  await qa.clock.advance(ms);
};
const errorCode = (res) => res.body?.error?.code;
const sha256Hex = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const b64json = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
const decodePart = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

function parseSetCookies(res) {
  const raw = res.headers['set-cookie'] ?? [];
  const lines = Array.isArray(raw) ? raw : [raw];
  return lines.map((line) => {
    const [pair, ...attrs] = line.split(';').map((s) => s.trim());
    const eq = pair.indexOf('=');
    const cookie = { name: pair.slice(0, eq), value: pair.slice(eq + 1), attrs: {}, flags: [] };
    for (const attr of attrs) {
      const i = attr.indexOf('=');
      if (i === -1) cookie.flags.push(attr.toLowerCase());
      else cookie.attrs[attr.slice(0, i).toLowerCase()] = attr.slice(i + 1);
    }
    return cookie;
  });
}

/** The single nexora_rt Set-Cookie of a response, or undefined. */
function rtCookieOf(res) {
  const all = parseSetCookies(res).filter((c) => c.name === RT);
  expect(all.length).toBeLessThanOrEqual(1);
  return all[0];
}

const maxAge = (cookie) => Number(cookie.attrs['max-age']);
const isLiveCookie = (cookie) => cookie !== undefined && maxAge(cookie) > 0 && cookie.value !== '';

function expectCleared(res) {
  const cookie = rtCookieOf(res);
  expect(cookie).toBeDefined();
  expect(cookie.attrs['max-age']).toBe('0');
  expect(cookie.attrs.path).toBe(COOKIE_PATH);
}

function expectRtAttributes(cookie, expectedMaxAge) {
  expect(cookie).toBeDefined();
  expect(cookie.flags).toContain('httponly');
  expect(cookie.attrs.samesite?.toLowerCase()).toBe('strict');
  expect(cookie.attrs.path).toBe(COOKIE_PATH);
  expect(maxAge(cookie)).toBe(expectedMaxAge);
  expect(maxAge(cookie)).toBeLessThanOrEqual(DAY / SECOND);
  expect(cookie.value.length).toBeGreaterThanOrEqual(43);
}

async function signIn() {
  seq += 1;
  const email = `tok.user${seq}@example.com`;
  const reg = await qa
    .request()
    .post(`${API}/auth/register`)
    .send({ email, fullName: 'Token Tester', password: PASSWORD });
  expect(reg.status).toBe(202);
  const loginAt = nowMs();
  const res = await qa
    .request()
    .post(`${API}/auth/login`)
    .set('Origin', qa.allowedOrigin)
    .send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  const cookie = rtCookieOf(res);
  expect(isLiveCookie(cookie)).toBe(true);
  return {
    email,
    res,
    loginAt,
    rt: cookie.value,
    accessToken: res.body.data.accessToken,
    sessionId: res.body.data.session.id,
    userId: res.body.data.user.id,
  };
}

function refresh(rt) {
  const req = qa
    .request()
    .post(`${API}/auth/refresh`)
    .set('Origin', qa.allowedOrigin)
    .set('X-Nexora-Client', 'web');
  return rt === undefined ? req : req.set('Cookie', `${RT}=${rt}`);
}

async function rotate(rt) {
  const res = await refresh(rt);
  expect(res.status).toBe(200);
  const cookie = rtCookieOf(res);
  expect(isLiveCookie(cookie)).toBe(true);
  return { res, rt: cookie.value, accessToken: res.body.data.accessToken };
}

const me = (token) => qa.request().get(`${API}/auth/me`).set('Authorization', `Bearer ${token}`);
const activity = (token) =>
  qa.request().post(`${API}/auth/activity`).set('Authorization', `Bearer ${token}`);
const adminEvents = (token) =>
  qa.request().get(`${API}/admin/security-events`).set('Authorization', `Bearer ${token}`);

async function expectUnauthenticated(reqPromise) {
  const res = await reqPromise;
  expect(res.status).toBe(401);
  expect(errorCode(res)).toBe('UNAUTHENTICATED');
  return res;
}

function splitJwt(token) {
  const [h, p, s] = token.split('.');
  return { h, p, s, header: decodePart(h), payload: decodePart(p) };
}

function hs256(header, payload, key) {
  const signingInput = `${b64json(header)}.${b64json(payload)}`;
  const sig = crypto.createHmac('sha256', key).update(signingInput).digest('base64url');
  return `${signingInput}.${sig}`;
}

const reuseEvents = (sessionId) =>
  qa.db.find('security_events', { type: 'refresh_token_reuse', sessionId });

async function expectNotRevoked(sessionId) {
  const session = await qa.db.findOne('auth_sessions', { _id: sessionId });
  expect(session).toBeTruthy();
  expect(session.revokedAt ?? null).toBeNull();
  expect(await reuseEvents(sessionId)).toHaveLength(0);
}

/** Asserts a reuse response and every consequence required by auth.md §4.3. */
async function expectReuse(res, { sessionId, newestRt, newestAccess }) {
  expect(res.status).toBe(401);
  expect(errorCode(res)).toBe('UNAUTHENTICATED');
  expect(res.body?.data?.accessToken).toBeUndefined();
  expectCleared(res);

  const session = await qa.db.findOne('auth_sessions', { _id: sessionId });
  expect(session.revokedAt).toBeTruthy();

  const events = await reuseEvents(sessionId);
  expect(events).toHaveLength(1);
  expect(events[0].severity).toBe('high');

  const newest = await expectUnauthenticated(refresh(newestRt));
  expectCleared(newest);
  await expectUnauthenticated(me(newestAccess));
}

// ---------- QA-AUTH-TOK ----------

test('QA-AUTH-TOK-001 access token is accepted at 299 s and rejected at 301 s', async () => {
  const s = await signIn();
  expect(Date.parse(s.res.body.data.accessTokenExpiresAt)).toBe(s.loginAt + 300 * SECOND);
  expect((await me(s.accessToken)).status).toBe(200);

  await advance(299 * SECOND);
  expect((await me(s.accessToken)).status).toBe(200);

  await advance(2 * SECOND);
  await expectUnauthenticated(me(s.accessToken));
});

test('QA-AUTH-TOK-002 a token with a tampered payload is rejected', async () => {
  const s = await signIn();
  expect((await me(s.accessToken)).status).toBe(200);
  const { h, s: sig, payload } = splitJwt(s.accessToken);
  const tampered = `${h}.${b64json({ ...payload, exp: (payload.exp ?? 0) + DAY / SECOND })}.${sig}`;
  await expectUnauthenticated(me(tampered));
  expect((await me(s.accessToken)).status).toBe(200);
});

test('QA-AUTH-TOK-002 a token signed with a different key is rejected', async () => {
  const s = await signIn();
  const { header, payload } = splitJwt(s.accessToken);
  const foreign = hs256({ ...header, alg: 'HS256' }, payload, crypto.randomBytes(32));
  await expectUnauthenticated(me(foreign));
  expect((await me(s.accessToken)).status).toBe(200);
});

test('QA-AUTH-TOK-002 an alg:none token is rejected', async () => {
  const s = await signIn();
  const { header, payload } = splitJwt(s.accessToken);
  for (const alg of ['none', 'None', 'NONE']) {
    const unsigned = `${b64json({ ...header, alg })}.${b64json(payload)}.`;
    await expectUnauthenticated(me(unsigned));
  }
  expect((await me(s.accessToken)).status).toBe(200);
});

test('QA-AUTH-TOK-003 a role claimed in a forged token is ignored', async () => {
  const s = await signIn();
  const { h, s: sig, header, payload } = splitJwt(s.accessToken);
  const adminClaims = {
    ...payload,
    role: 'ADMIN',
    roles: ['ADMIN'],
    permissions: ['audit:read', 'session:revoke:any', 'user:manage'],
  };
  const keptSignature = `${h}.${b64json(adminClaims)}.${sig}`;
  const reSigned = hs256({ ...header, alg: 'HS256' }, adminClaims, crypto.randomBytes(32));

  for (const forged of [keptSignature, reSigned]) {
    await expectUnauthenticated(adminEvents(forged));
    await expectUnauthenticated(me(forged));
  }

  const genuineAdmin = await adminEvents(s.accessToken);
  expect(genuineAdmin.status).toBe(403);
  expect(errorCode(genuineAdmin)).toBe('FORBIDDEN');

  const profile = await me(s.accessToken);
  expect(profile.status).toBe(200);
  expect(profile.body.data.user.role).toBe('CUSTOMER');
  expect(profile.body.data.user.permissions).not.toContain('audit:read');

  const user = await qa.db.findOne('users', { emailNormalized: s.email });
  expect(user.role).toBe('CUSTOMER');
});

test('QA-AUTH-TOK-004 refresh cookie is HttpOnly, SameSite=Strict, scoped and capped at 24 h', async () => {
  const s = await signIn();
  expectRtAttributes(rtCookieOf(s.res), DAY / SECOND);

  await activity(s.accessToken);
  await advance(10 * MINUTE);
  const r1 = await rotate(s.rt);
  expectRtAttributes(rtCookieOf(r1.res), DAY / SECOND);
});

test('QA-AUTH-TOK-005 no refresh for over 24 h gives 401 and a cleared cookie', async () => {
  // No activity is sent: the session deliberately locks at 15 min (auth.md §4.6).
  const s = await signIn();
  const session = await qa.db.findOne('auth_sessions', { _id: s.sessionId });
  expect(new Date(session.idleExpiresAt).getTime()).toBe(s.loginAt + DAY);

  await advance(DAY - SECOND);
  const locked = await refresh(s.rt);
  expect(locked.status).toBe(401);
  expect(errorCode(locked)).toBe('SESSION_LOCKED');
  const kept = rtCookieOf(locked);
  expect(kept === undefined || (kept.value === s.rt && maxAge(kept) > 0)).toBe(true);

  await advance(2 * SECOND);
  const expired = await expectUnauthenticated(refresh(s.rt));
  expect(expired.body?.data?.accessToken).toBeUndefined();
  expectCleared(expired);
});

test(
  'QA-AUTH-TOK-006 refresh extends idle but never absolute; session dies at 7 days',
  async () => {
    const s = await signIn();
    const absolute = s.loginAt + 7 * DAY;
    expect(Date.parse(s.res.body.data.session.absoluteExpiresAt)).toBe(absolute);

    let rt = s.rt;
    let token = s.accessToken;
    let rotations = 0;
    const maxAges = [];
    const problems = [];

    const step = async () => {
      const now = nowMs();
      const res = await refresh(rt);
      if (res.status !== 200) {
        problems.push(`+${(now - s.loginAt) / MINUTE} min: ${res.status} ${errorCode(res)}`);
        return false;
      }
      const cookie = rtCookieOf(res);
      const expectedMaxAge = Math.min(DAY, absolute - now) / SECOND;
      if (!isLiveCookie(cookie)) {
        problems.push(`+${(now - s.loginAt) / MINUTE} min: no new cookie`);
        return false;
      }
      if (maxAge(cookie) !== expectedMaxAge) {
        problems.push(`+${(now - s.loginAt) / MINUTE} min: Max-Age ${maxAge(cookie)}`);
      }
      if (cookie.value === rt) problems.push(`+${(now - s.loginAt) / MINUTE} min: not rotated`);
      const expectedAccessExp = Math.min(now + 300 * SECOND, absolute);
      if (Date.parse(res.body.data.accessTokenExpiresAt) !== expectedAccessExp) {
        problems.push(`+${(now - s.loginAt) / MINUTE} min: access exp beyond policy`);
      }
      maxAges.push(maxAge(cookie));
      rt = cookie.value;
      token = res.body.data.accessToken;
      rotations += 1;
      const act = await activity(token); // keeps the session unlocked (refresh is not activity)
      if (act.status !== 204)
        problems.push(`+${(now - s.loginAt) / MINUTE} min: activity ${act.status}`);
      return true;
    };

    while (nowMs() + 10 * MINUTE < absolute) {
      await advance(10 * MINUTE);
      if (!(await step())) break;
    }
    expect(problems).toEqual([]);
    expect(rotations).toBe(1007);
    expect(maxAges.slice(-3)).toEqual([1800, 1200, 600]);

    await advance(9 * MINUTE); // absolute − 1 min
    expect(await step()).toBe(true);
    expect(problems).toEqual([]);
    expect(maxAges.at(-1)).toBe(60);

    const session = await qa.db.findOne('auth_sessions', { _id: s.sessionId });
    expect(new Date(session.absoluteExpiresAt).getTime()).toBe(absolute);
    expect(new Date(session.idleExpiresAt).getTime()).toBe(absolute);

    await advance(2 * MINUTE); // absolute + 1 min
    await expectUnauthenticated(me(token));
    const dead = await expectUnauthenticated(refresh(rt));
    expectCleared(dead);
  },
  LONG_TIMEOUT,
);

test('QA-AUTH-TOK-007 missing, unknown or garbage refresh cookie gives 401', async () => {
  const s = await signIn();
  const lastChar = s.rt.at(-1) === 'A' ? 'B' : 'A';
  const candidates = [
    undefined,
    '',
    'garbage',
    crypto.randomBytes(32).toString('base64url'),
    'a'.repeat(1000),
    `${s.rt.slice(0, -1)}${lastChar}`,
    sha256Hex(s.rt),
  ];
  for (const value of candidates) {
    const res = await expectUnauthenticated(refresh(value));
    expect(res.body?.data?.accessToken).toBeUndefined();
    expectCleared(res);
  }
  await rotate(s.rt);
});

// ---------- QA-AUTH-ROT ----------

test('QA-AUTH-ROT-001 every refresh returns a different cookie value', async () => {
  const s = await signIn();
  const values = [s.rt];
  let rt = s.rt;
  for (let i = 0; i < 5; i += 1) {
    await advance(MINUTE);
    const next = await rotate(rt);
    expect(next.rt).not.toBe(rt);
    values.push(next.rt);
    rt = next.rt;
  }
  expect(new Set(values).size).toBe(6);
});

test('QA-AUTH-ROT-002 refresh_tokens stores sha256-hex hashes and never the plaintext', async () => {
  const s = await signIn();
  await advance(MINUTE);
  const r1 = await rotate(s.rt);
  await advance(MINUTE);
  const r2 = await rotate(r1.rt);

  const docs = await qa.db.find('refresh_tokens', { sessionId: s.sessionId });
  expect(docs.length).toBeGreaterThanOrEqual(1);
  for (const doc of docs) expect(doc.tokenHash).toMatch(/^[0-9a-f]{64}$/);

  const session = await qa.db.findOne('auth_sessions', { _id: s.sessionId });
  const current = docs.filter((d) => d.tokenHash === sha256Hex(r2.rt));
  expect(current).toHaveLength(1);
  expect(current[0].generation).toBe(session.currentGeneration);

  const dump = JSON.stringify([
    await qa.db.find('refresh_tokens', {}),
    await qa.db.find('auth_sessions', {}),
    await qa.db.find('security_events', {}),
  ]);
  for (const value of [s.rt, r1.rt, r2.rt]) expect(dump).not.toContain(value);
});

test('QA-AUTH-ROT-003 replaying the previous token within 10 s gives 409', async () => {
  const s = await signIn();
  await advance(MINUTE);
  const r1 = await rotate(s.rt);

  // Owner decision 2026-12-10: the window is [rotation, rotation + 10 s); exactly 10 s is reuse.
  await advance(10 * SECOND - 1);
  const replay = await refresh(s.rt);
  expect(replay.status).toBe(409);
  expect(errorCode(replay)).toBe('REFRESH_CONFLICT');
  expect(replay.body?.data?.accessToken).toBeUndefined();
  expect(rtCookieOf(replay)).toBeUndefined();

  await expectNotRevoked(s.sessionId);
  expect((await me(r1.accessToken)).status).toBe(200);
  await rotate(r1.rt);
  await expectNotRevoked(s.sessionId);
});

test('QA-AUTH-ROT-004 repeated replays inside the 10 s window stay 409 and revoke nothing', async () => {
  const s = await signIn();
  const r1 = await rotate(s.rt);

  // Owner decision 2026-12-10: any number of presentations of the just-replaced token within
  // the window get 409, never revoke, and never clear the cookie.
  await advance(2 * SECOND);
  const first = await refresh(s.rt);
  expect(first.status).toBe(409);
  expect(errorCode(first)).toBe('REFRESH_CONFLICT');
  expect(rtCookieOf(first)).toBeUndefined();

  await advance(SECOND);
  const second = await refresh(s.rt);
  expect(second.status).toBe(409);
  expect(errorCode(second)).toBe('REFRESH_CONFLICT');
  expect(second.body?.data?.accessToken).toBeUndefined();
  expect(rtCookieOf(second)).toBeUndefined();

  await expectNotRevoked(s.sessionId);
  expect(await reuseEvents(s.sessionId)).toHaveLength(0);
  expect((await me(r1.accessToken)).status).toBe(200);
  await rotate(r1.rt);
  await expectNotRevoked(s.sessionId);
});

test('QA-AUTH-ROT-005 replaying the previous token at exactly 10 s is reuse', async () => {
  const s = await signIn();
  const r1 = await rotate(s.rt);

  // Owner decision 2026-12-10: at exactly 10 s or later the replay is treated as reuse.
  await advance(10 * SECOND);
  const replay = await refresh(s.rt);
  await expectReuse(replay, {
    sessionId: s.sessionId,
    newestRt: r1.rt,
    newestAccess: r1.accessToken,
  });
});

test('QA-AUTH-ROT-006 replaying a token two generations old is reuse', async () => {
  const s = await signIn();
  const r1 = await rotate(s.rt);
  const r2 = await rotate(r1.rt);

  const replay = await refresh(s.rt);
  await expectReuse(replay, {
    sessionId: s.sessionId,
    newestRt: r2.rt,
    newestAccess: r2.accessToken,
  });
});

test('QA-AUTH-ROT-007 two concurrent refreshes give one 200 and one 409, no reuse', async () => {
  const s = await signIn();
  const results = await Promise.all([refresh(s.rt), refresh(s.rt)]);

  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  const winner = results.find((r) => r.status === 200);
  const loser = results.find((r) => r.status === 409);
  expect(errorCode(loser)).toBe('REFRESH_CONFLICT');
  expect(rtCookieOf(loser)).toBeUndefined();

  await expectNotRevoked(s.sessionId);
  const winnerCookie = rtCookieOf(winner);
  expect(isLiveCookie(winnerCookie)).toBe(true);
  expect((await me(winner.body.data.accessToken)).status).toBe(200);
  await rotate(winnerCookie.value);
  await expectNotRevoked(s.sessionId);
});

test('QA-AUTH-ROT-008 ten parallel refreshes: one 200, nine 409, one successor, no revocation', async () => {
  const s = await signIn();
  const v0Doc = await qa.db.findOne('refresh_tokens', { tokenHash: sha256Hex(s.rt) });
  expect(v0Doc).toBeTruthy();

  const results = await Promise.all(Array.from({ length: 10 }, () => refresh(s.rt)));

  // Owner decision 2026-12-10: legitimate parallel refreshes within the grace window never end
  // the session. Exactly one rotates; every other request gets 409 with no token and no cookie.
  const ok = results.filter((r) => r.status === 200);
  expect(ok).toHaveLength(1);
  const others = results.filter((r) => r.status !== 200);
  expect(others).toHaveLength(9);
  for (const r of others) {
    expect(r.status).toBe(409);
    expect(errorCode(r)).toBe('REFRESH_CONFLICT');
    expect(r.body?.data?.accessToken).toBeUndefined();
    expect(rtCookieOf(r)).toBeUndefined();
  }

  const issued = results.map((r) => rtCookieOf(r)).filter(isLiveCookie);
  expect(issued).toHaveLength(1);
  const winnerRt = issued[0].value;
  expect(winnerRt).not.toBe(s.rt);

  const newer = (await qa.db.find('refresh_tokens', { sessionId: s.sessionId })).filter(
    (d) => d.generation > v0Doc.generation,
  );
  expect(newer).toHaveLength(1);

  await expectNotRevoked(s.sessionId);
  expect(await reuseEvents(s.sessionId)).toHaveLength(0);

  // Still inside the window: the old token is still only a conflict; the winner rotates.
  const late = await refresh(s.rt);
  expect(late.status).toBe(409);
  expect(errorCode(late)).toBe('REFRESH_CONFLICT');
  expect(rtCookieOf(late)).toBeUndefined();
  await rotate(winnerRt);
  await expectNotRevoked(s.sessionId);
});

test('QA-AUTH-ROT-009 token_rotated events are recorded and hold no token material', async () => {
  const s = await signIn();
  await advance(MINUTE);
  const r1 = await rotate(s.rt);
  await advance(MINUTE);
  const r2 = await rotate(r1.rt);

  const rotated = await qa.db.find('security_events', {
    type: 'token_rotated',
    sessionId: s.sessionId,
  });
  expect(rotated).toHaveLength(2);
  for (const e of rotated) {
    expect(e.outcome).toBe('success');
    expect(String(e.userId)).toBe(s.userId);
  }

  const dump = JSON.stringify(await qa.db.find('security_events', {}));
  const refreshValues = [s.rt, r1.rt, r2.rt];
  const accessTokens = [s.accessToken, r1.accessToken, r2.accessToken];
  const forbidden = [
    ...refreshValues,
    ...refreshValues.map(sha256Hex),
    ...accessTokens,
    ...accessTokens.map((t) => t.split('.')[2]),
  ];
  for (const value of forbidden) expect(dump).not.toContain(value);
});
