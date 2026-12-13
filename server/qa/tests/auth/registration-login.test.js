// Area A: registration, password policy, login and enumeration.
// Designed from docs/api/auth.md (approved 2026-12-10) and the owner's brief, without server/src.
import { API, startQaApp } from '../../support/http.js';

const T = 60_000;
const NAME = 'Quinn Tester';
// 30 distinct ASCII characters: no sequential runs, no repeats, no list words, no local parts used.
const ALPHA = 'Tq7#Vm2!Lx9@Pz4$Wk8%Rb3&Hn6*Jc';
// Astral-plane emoji (2 UTF-16 units each) with non-consecutive code points.
const EMOJI = ['🦊', '🌵', '🎻', '🚲', '🍉', '🧭', '🐙', '🪁', '🌋', '🎲'];
const ACCEPTED = {
  success: true,
  data: {
    status: 'accepted',
    message: 'If this email address can be registered, the account is ready. Please sign in.',
  },
};
const VOLATILE_HEADERS =
  /^(date|etag|content-length|x-request-id|request-id|x-response-time|(x-)?ratelimit-reset)$/i;

let qa;
let ipSeq = 0;

const cp = (s) => [...s].length;
const asciiPw = (n, offset = 0) =>
  Array.from({ length: n }, (_, i) => ALPHA[(i + offset) % ALPHA.length]).join('');
const mixedPw = (n) =>
  Array.from({ length: n }, (_, i) =>
    i % 2 ? EMOJI[(i >> 1) % EMOJI.length] : ALPHA[(i >> 1) % ALPHA.length],
  ).join('');
const nowMs = () => new Date(qa.clock.now()).getTime();
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function nextIp() {
  ipSeq += 1;
  return `10.${(ipSeq >> 16) & 255}.${(ipSeq >> 8) & 255}.${ipSeq & 255}`;
}

const post = (path, body) =>
  qa.request().post(`${API}${path}`).set('X-Forwarded-For', nextIp()).send(body);
const register = (body) => post('/auth/register', { fullName: NAME, ...body });
const login = (email, password) => post('/auth/login', { email, password });
const countUsers = (emailNormalized) => qa.db.count('users', { emailNormalized });

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => k !== 'requestId')
        .map(([k, v]) => [k, stable(v)]),
    );
  }
  return value;
}

const stableHeaders = (headers) =>
  Object.fromEntries(Object.entries(headers).filter(([k]) => !VOLATILE_HEADERS.test(k)));

function expectAccepted(res) {
  expect(res.status).toBe(202);
  expect(stable(res.body)).toEqual(ACCEPTED);
  expect(res.headers['set-cookie']).toBeUndefined();
}

function expectValidationError(res) {
  expect(res.status).toBe(400);
  expect(res.body.success).toBe(false);
  expect(res.body.error.code).toBe('VALIDATION_ERROR');
}

function expectPolicyRejection(res, password, path = 'body.password') {
  expectValidationError(res);
  expect(res.body.error.details.map((d) => d.path)).toContain(path);
  expect(JSON.stringify(res.body)).not.toContain(password);
}

function expectInvalidCredentials(res) {
  expect(res.status).toBe(401);
  expect(res.body.success).toBe(false);
  expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  expect(res.body.error.message).toBe('Email or password is incorrect.');
  expect(res.headers['set-cookie']).toBeUndefined();
}

beforeAll(async () => {
  qa = await startQaApp({
    label: 'auth-registration',
    trustProxy: 1,
    authRateLimitPerMinute: 10000,
    startTime: '2027-01-01T00:00:00.000Z',
  });
});

afterAll(async () => {
  await qa.stop();
});

beforeEach(() => qa.reset());

describe('Area A: registration and password policy', () => {
  test(
    'QA-AUTH-REG-001 password length boundaries at 14, 15, 128 and 129 code points',
    async () => {
      const cases = [
        [14, false],
        [15, true],
        [128, true],
        [129, false],
      ];
      for (const [n, accepted] of cases) {
        const email = `len${n}@example.com`;
        const password = asciiPw(n);
        expect(cp(password)).toBe(n);
        const res = await register({ email, password });
        if (accepted) {
          expectAccepted(res);
          expect(await countUsers(email)).toBe(1);
          expect((await login(email, password)).status).toBe(200);
        } else {
          expectPolicyRejection(res, password);
          expect(await countUsers(email)).toBe(0);
        }
      }
    },
    T,
  );

  test(
    'QA-AUTH-REG-002 length counts code points, not UTF-16 units, for emoji passwords',
    async () => {
      const pws = [mixedPw(14), mixedPw(15), mixedPw(128), mixedPw(129)];
      expect(pws.map(cp)).toEqual([14, 15, 128, 129]);
      expect(pws.map((p) => p.length)).toEqual([21, 22, 192, 193]);
      const [p14, p15, p128, p129] = pws;

      expectPolicyRejection(await register({ email: 'emoji14@example.com', password: p14 }), p14);
      expect(await countUsers('emoji14@example.com')).toBe(0);
      expectAccepted(await register({ email: 'emoji15@example.com', password: p15 }));
      expect((await login('emoji15@example.com', p15)).status).toBe(200);
      expectAccepted(await register({ email: 'emoji128@example.com', password: p128 }));
      expectPolicyRejection(
        await register({ email: 'emoji129@example.com', password: p129 }),
        p129,
      );
      expect(await countUsers('emoji129@example.com')).toBe(0);

      expect((await login('emoji128@example.com', p128)).status).toBe(200);
      const first127cp = [...p128].slice(0, 127).join('');
      expectInvalidCredentials(await login('emoji128@example.com', first127cp));
      expectInvalidCredentials(await login('emoji128@example.com', p128.slice(0, 128)));
    },
    T,
  );

  test(
    'QA-AUTH-REG-003 NFKC normalisation is applied before the length is counted',
    async () => {
      const lig14 = '\uFB01' + asciiPw(13); // 14 raw, 15 after NFKC ('ﬁ' -> 'fi')
      const comb15 = 'e\u0301' + asciiPw(13); // 15 raw, 14 after NFKC (-> 'é')
      const lig128 = '\uFB01' + asciiPw(127); // 128 raw, 129 after NFKC
      expect([lig14, comb15, lig128].map(cp)).toEqual([14, 15, 128]);
      expect([lig14, comb15, lig128].map((p) => cp(p.normalize('NFKC')))).toEqual([15, 14, 129]);

      expectAccepted(await register({ email: 'nfkc14@example.com', password: lig14 }));
      expect((await login('nfkc14@example.com', lig14)).status).toBe(200);
      expectPolicyRejection(
        await register({ email: 'nfkc15@example.com', password: comb15 }),
        comb15,
      );
      expect(await countUsers('nfkc15@example.com')).toBe(0);
      expectPolicyRejection(
        await register({ email: 'nfkc128@example.com', password: lig128 }),
        lig128,
      );
      expect(await countUsers('nfkc128@example.com')).toBe(0);
    },
    T,
  );

  test(
    'QA-AUTH-REG-004 a 129-character password is rejected and never truncated',
    async () => {
      const p129 = asciiPw(129);
      expectPolicyRejection(await register({ email: 'trunc@example.com', password: p129 }), p129);
      expect(await countUsers('trunc@example.com')).toBe(0);
      expect(await qa.db.count('user_credentials', {})).toBe(0);
      expectInvalidCredentials(await login('trunc@example.com', p129.slice(0, 128)));

      const email = 'exact128@example.com';
      const p128 = asciiPw(128);
      expectAccepted(await register({ email, password: p128 }));
      const user = await qa.db.findOne('users', { emailNormalized: email });
      const before = await qa.db.findOne('user_credentials', { userId: user._id });
      expectInvalidCredentials(await login(email, p128 + 'Q'));
      expect((await login(email, p128)).status).toBe(200);

      const other129 = asciiPw(129, 7);
      expectPolicyRejection(await register({ email, password: other129 }), other129);
      const after = await qa.db.findOne('user_credentials', { userId: user._id });
      expect(after.passwordHash).toBe(before.passwordHash);
      expect((await login(email, p128)).status).toBe(200);
    },
    T,
  );

  test(
    'QA-AUTH-REG-005 breached, common, contextual and patterned passwords are rejected',
    async () => {
      const email = 'marigold.tester@example.com';
      const blocked = [
        'passwordpassword',
        'PASSWORDpassword',
        'password123456789',
        'ｐａｓｓｗｏｒｄｐａｓｓｗｏｒｄ',
        '2024passwordpassword!!',
        'qqqqqqqqqqqqqqqq',
        'Zt!qabcdefghWm#k',
        'Wm#k12345678Zt!q',
        'Vx#MariGold.Tester!9k',
        'Tq7#Vm2!NEXORA@Pz4$',
      ];
      for (const password of blocked) {
        expect(cp(password.normalize('NFKC'))).toBeGreaterThanOrEqual(15);
        expectPolicyRejection(await register({ email, password }), password);
      }
      expect(await countUsers(email)).toBe(0);

      expectAccepted(await register({ email, password: asciiPw(20) }));
      for (const password of ['passwordpassword', 'Vx#MariGold.Tester!9k']) {
        expectPolicyRejection(await register({ email, password }), password);
      }

      const control = 'zt!qabcdefg#wm9kp'; // 7-char run, no upper case or composition
      expectAccepted(await register({ email: 'control@example.com', password: control }));
      expect(await countUsers('control@example.com')).toBe(1);
      expect((await login('control@example.com', control)).status).toBe(200);
    },
    T,
  );

  test(
    'QA-AUTH-REG-006 unknown fields such as role give 400 and stored users are always CUSTOMER',
    async () => {
      await qa.bootstrapAdmin({
        email: 'root.admin@example.com',
        fullName: 'Root Admin',
        password: asciiPw(24, 5),
      });
      const email = 'role.probe@example.com';
      const password = asciiPw(20);
      const extras = [
        { role: 'ADMIN' },
        { role: 'CUSTOMER' },
        { status: 'active' },
        { permissions: ['audit:read'] },
        { isAdmin: true },
        { nickname: 'x' },
      ];
      for (const extra of extras) {
        expectValidationError(await register({ email, password, ...extra }));
        expect(await countUsers(email)).toBe(0);
      }

      expectAccepted(await register({ email, password }));
      const user = await qa.db.findOne('users', { emailNormalized: email });
      expect(user.role).toBe('CUSTOMER');
      const res = await login(email, password);
      expect(res.status).toBe(200);
      expect(res.body.data.user.role).toBe('CUSTOMER');
      expect(await qa.db.count('users', { role: 'ADMIN' })).toBe(1);
    },
    T,
  );

  test(
    'QA-AUTH-REG-007 duplicate registration gives an identical 202 and changes nothing',
    async () => {
      const email = 'dup@example.com';
      const p1 = asciiPw(20);
      const p2 = asciiPw(20, 11);
      const first = await register({ email, fullName: 'Original Name', password: p1 });
      expectAccepted(first);
      const userBefore = await qa.db.findOne('users', { emailNormalized: email });
      const credBefore = await qa.db.findOne('user_credentials', { userId: userBefore._id });

      const second = await register({
        email: 'DUP@Example.com',
        fullName: 'Attacker Name',
        password: p2,
      });
      expectAccepted(second);
      expect(second.status).toBe(first.status);
      expect(stable(second.body)).toEqual(stable(first.body));

      expect(await countUsers(email)).toBe(1);
      const userAfter = await qa.db.findOne('users', { emailNormalized: email });
      const credAfter = await qa.db.findOne('user_credentials', { userId: userBefore._id });
      expect(userAfter.fullName).toBe('Original Name');
      expect(userAfter.role).toBe('CUSTOMER');
      expect(credAfter.passwordHash).toBe(credBefore.passwordHash);

      expectInvalidCredentials(await login(email, p2));
      expect((await login(email, p1)).status).toBe(200);
    },
    T,
  );

  test(
    'QA-AUTH-REG-008 passwords are stored only as salted Argon2id hashes',
    async () => {
      const password = asciiPw(22, 3);
      expectAccepted(await register({ email: 'hash.one@example.com', password }));
      expectAccepted(await register({ email: 'hash.two@example.com', password }));

      const creds = await qa.db.find('user_credentials', {});
      expect(creds).toHaveLength(2);
      for (const c of creds) expect(c.passwordHash.startsWith('$argon2id$')).toBe(true);
      expect(creds[0].passwordHash).not.toBe(creds[1].passwordHash);

      for (const coll of ['user_credentials', 'users', 'security_events']) {
        const docs = await qa.db.find(coll, {});
        expect(JSON.stringify(docs)).not.toContain(password);
      }
    },
    T,
  );
});

describe('Area A: login and enumeration', () => {
  test(
    'QA-AUTH-LOGIN-001 successful login returns the contract shape and cookies',
    async () => {
      const email = 'shape@example.com';
      const password = asciiPw(20);
      expectAccepted(await register({ email, fullName: 'Shape Probe', password }));

      const before = nowMs();
      const res = await login(email, password);
      const after = nowMs();
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      const d = res.body.data;
      expect(Object.keys(d).sort()).toEqual(
        ['accessToken', 'accessTokenExpiresAt', 'session', 'user'].sort(),
      );

      const parts = d.accessToken.split('.');
      expect(parts).toHaveLength(3);
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      expect(String(header.alg).toLowerCase()).not.toBe('none');

      const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
      expect(d.accessTokenExpiresAt).toMatch(iso);
      const accessExp = Date.parse(d.accessTokenExpiresAt);
      expect(accessExp).toBeGreaterThanOrEqual(before + 300_000 - 1000);
      expect(accessExp).toBeLessThanOrEqual(after + 300_000);

      expect(Object.keys(d.user).sort()).toEqual(['email', 'fullName', 'id', 'role']);
      expect(d.user.id).toMatch(/^[0-9a-f]{24}$/);
      expect(d.user).toMatchObject({ email, fullName: 'Shape Probe', role: 'CUSTOMER' });

      expect(Object.keys(d.session).sort()).toEqual(['absoluteExpiresAt', 'id']);
      expect(d.session.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      expect(d.session.absoluteExpiresAt).toMatch(iso);
      const absExp = Date.parse(d.session.absoluteExpiresAt);
      expect(absExp).toBeGreaterThanOrEqual(before + 7 * 86_400_000 - 1000);
      expect(absExp).toBeLessThanOrEqual(after + 7 * 86_400_000);

      const cookies = res.headers['set-cookie'] ?? [];
      const rt = cookies.find((c) => c.startsWith('nexora_rt='));
      const dev = cookies.find((c) => c.startsWith('nexora_dev='));
      for (const c of [rt, dev]) {
        expect(c).toBeDefined();
        expect(c).toMatch(/;\s*HttpOnly/i);
        expect(c).toMatch(/;\s*SameSite=Strict/i);
        expect(c).toMatch(/;\s*Path=\/api\/v1\/auth(;|$)/i);
      }
      const rtValue = rt.split(';')[0].slice('nexora_rt='.length);
      expect(rtValue.length).toBeGreaterThan(0);
      const body = JSON.stringify(res.body);
      for (const secret of [rtValue, password, '$argon2']) expect(body).not.toContain(secret);

      const session = await qa.db.findOne('auth_sessions', { _id: d.session.id });
      expect(session).toBeTruthy();
      expect(String(session.userId)).toBe(d.user.id);
    },
    T,
  );

  test(
    'QA-AUTH-LOGIN-002 unknown email and wrong password give identical status, body and headers',
    async () => {
      const password = asciiPw(20);
      expectAccepted(await register({ email: 'known@example.com', password }));

      const unknown = await login('unknown@example.com', password);
      const wrong = await login('known@example.com', asciiPw(20, 9));
      const wrongLong = await login('known@example.com', asciiPw(1024, 4));

      for (const res of [unknown, wrong, wrongLong]) expectInvalidCredentials(res);
      expect(stable(wrong.body)).toEqual(stable(unknown.body));
      expect(stable(wrongLong.body)).toEqual(stable(unknown.body));
      expect(stableHeaders(wrong.headers)).toEqual(stableHeaders(unknown.headers));
      expect(stableHeaders(wrongLong.headers)).toEqual(stableHeaders(unknown.headers));
    },
    T,
  );

  test(
    'QA-AUTH-LOGIN-003 normalised email variants (case, whitespace, full-width) log in',
    async () => {
      const password = asciiPw(20);
      expectAccepted(await register({ email: 'alice@example.com', password }));
      const ids = new Set();
      const variants = [
        'ALICE@EXAMPLE.COM',
        'Alice@Example.com',
        '  alice@example.com  ',
        'ａｌｉｃｅ@example.com',
        'ＡＬＩＣＥ@Example.com',
      ];
      for (const email of variants) {
        const res = await login(email, password);
        expect(res.status).toBe(200);
        ids.add(res.body.data.user.id);
      }
      expect(ids.size).toBe(1);

      expectInvalidCredentials(await login('Alice@Example.com', asciiPw(20, 9)));

      const p2 = asciiPw(20, 17);
      expectAccepted(await register({ email: 'ａｌｉｃｅ@example.com', password: p2 }));
      expect(await countUsers('alice@example.com')).toBe(1);
      expectInvalidCredentials(await login('alice@example.com', p2));
    },
    T,
  );

  test('QA-AUTH-LOGIN-004 median timing of unknown email vs wrong password does not leak existence', async () => {
    const N = 9;
    const password = asciiPw(20);
    const wrong = asciiPw(20, 13);
    const known = [];
    for (let i = 0; i <= N; i += 1) {
      const email = `timing.known${i}@example.com`;
      expectAccepted(await register({ email, password }));
      known.push(email);
    }
    const unknown = Array.from({ length: N + 1 }, (_, i) => `timing.unknown${i}@example.com`);

    const timed = async (email) => {
      const t0 = process.hrtime.bigint();
      const res = await login(email, wrong);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      expectInvalidCredentials(res);
      return ms;
    };

    await timed(known[0]); // warm-up, discarded
    await timed(unknown[0]);
    const k = [];
    const u = [];
    for (let i = 1; i <= N; i += 1) {
      if (i % 2) {
        k.push(await timed(known[i]));
        u.push(await timed(unknown[i]));
      } else {
        u.push(await timed(unknown[i]));
        k.push(await timed(known[i]));
      }
    }

    const medianKnownMs = median(k);
    const medianUnknownMs = median(u);
    const diffMs = Math.abs(medianKnownMs - medianUnknownMs);
    const ratio =
      (Math.max(medianKnownMs, medianUnknownMs) + 5) /
      (Math.min(medianKnownMs, medianUnknownMs) + 5);
    expect({
      medianKnownMs,
      medianUnknownMs,
      diffMs,
      ratio,
      ok: diffMs < 150 && ratio < 3,
    }).toMatchObject({ ok: true });
  }, 180_000);
});
