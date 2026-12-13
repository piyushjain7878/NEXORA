// QA-AUTH-BF: brute-force protection and rate limiting (docs/api/auth.md §1, §2, §3, §4.2, §7).
// Designed from the contract and the owner's brief only, without reading server/src or server/tests.
import { API, startQaApp } from '../../support/http.js';

const START = '2027-01-01T00:00:00.000Z';
const PASSWORD = 'Quiet harbour lantern drifts 73';
const WRONG = 'Not the right passphrase 41';
const GENERIC_MESSAGE = 'Email or password is incorrect.';
const MINUTE = 60_000;
const SLOW = 60_000;
const VOLATILE_HEADERS = new Set(['date', 'etag', 'x-request-id', 'request-id', 'content-length']);
const VOLATILE_FIELDS = new Set(['requestId', 'timestamp']);

// Contract §1: seconds to wait before the next attempt after f consecutive failures.
const emailWait = (f) => (f >= 7 ? 60 : [0, 0, 0, 2, 5, 15, 30][f]);
const ipWait = (f) => (f >= 30 ? 60 : f >= 20 ? 15 : f >= 10 ? 2 : 0);

let ipSeq = 0;
const nextIp = () => {
  ipSeq += 1;
  return `10.77.${Math.floor(ipSeq / 200)}.${(ipSeq % 200) + 1}`;
};

function login(app, { email, password, ip, cookie, agent }) {
  let req = (agent ?? app.request()).post(`${API}/auth/login`).send({ email, password });
  if (ip) req = req.set('X-Forwarded-For', ip);
  if (cookie) req = req.set('Cookie', cookie);
  return req;
}

async function register(app, email, ip = nextIp()) {
  const res = await app
    .request()
    .post(`${API}/auth/register`)
    .set('X-Forwarded-For', ip)
    .send({ email, fullName: 'Brute Force Target', password: PASSWORD });
  expect(res.status).toBe(202);
}

const errorOf = (res) => res.body?.error ?? {};

function expectInvalid(res) {
  expect(res.status).toBe(401);
  expect(errorOf(res).code).toBe('INVALID_CREDENTIALS');
  expect(errorOf(res).message).toBe(GENERIC_MESSAGE);
}

function expectThrottled(res, seconds) {
  expect(res.status).toBe(429);
  expect(errorOf(res).code).toBe('RATE_LIMITED');
  expect(res.headers['retry-after']).toBe(String(seconds));
}

function expectSignedIn(res) {
  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);
  expect(typeof res.body.data.accessToken).toBe('string');
}

function setCookies(res) {
  return [res.headers['set-cookie'] ?? []].flat();
}

function deviceCookie(res) {
  const raw = setCookies(res).find((c) => c.startsWith('nexora_dev='));
  expect(raw).toBeDefined();
  return raw.split(';')[0];
}

function stripVolatile(value) {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !VOLATILE_FIELDS.has(key))
        .map(([key, v]) => [key, stripVolatile(v)]),
    );
  }
  return value;
}

function stableHeaders(res) {
  return Object.fromEntries(
    Object.entries(res.headers).filter(([key]) => !VOLATILE_HEADERS.has(key.toLowerCase())),
  );
}

function expectIndistinguishable(a, b) {
  expect(b.status).toBe(a.status);
  expect(stripVolatile(b.body)).toEqual(stripVolatile(a.body));
  expect(stableHeaders(b)).toEqual(stableHeaders(a));
}

// Asserts a cooldown of exactly `seconds`: 429 now, still 429 one millisecond before it ends.
// Leaves the clock exactly at the end of the wait.
async function expectCooldown(app, send, seconds) {
  expectThrottled(await send(), seconds);
  await app.clock.advance(seconds * 1000 - 1);
  expectThrottled(await send(), 1);
  await app.clock.advance(1);
}

// Takes a key from `from` to `to` consecutive failures, checking the exact wait before each one.
async function driveFailures(app, send, { from = 0, to, waitFor }) {
  for (let f = from; f < to; f += 1) {
    const wait = waitFor(f);
    if (wait > 0) await expectCooldown(app, send, wait);
    expectInvalid(await send());
  }
}

describe('Auth brute-force protection (QA-AUTH-BF)', () => {
  let qa;

  beforeAll(async () => {
    qa = await startQaApp({
      label: 'auth-bruteforce',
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
  });

  test(
    'QA-AUTH-BF-001 cooldown ladder matches the contract table exactly',
    async () => {
      await register(qa, 'ladder@example.com');
      const ip = nextIp();
      const send = () => login(qa, { email: 'ladder@example.com', password: WRONG, ip });

      // Failures 1-2: no wait; 3: 2 s; 4: 5 s; 5: 15 s; 6: 30 s; 7+: 60 s. IP key C stays below 10.
      await driveFailures(qa, send, { to: 9, waitFor: emailWait });
      await expectCooldown(qa, send, 60);
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-002 correct password during a cooldown is refused unchecked and keeps the count',
    async () => {
      await register(qa, 'cool@example.com');
      const ip = nextIp();
      const attempt = (password) => login(qa, { email: 'cool@example.com', password, ip });
      await driveFailures(qa, () => attempt(WRONG), { to: 3, waitFor: emailWait });

      const blocked = await attempt(PASSWORD);
      expectThrottled(blocked, 2);
      expect(blocked.body.data).toBeUndefined();
      expect(setCookies(blocked).join('\n')).not.toMatch(/nexora_(rt|dev)=/);
      expect(await qa.db.count('auth_sessions', {})).toBe(0);

      await qa.clock.advance(2000);
      expectInvalid(await attempt(WRONG));
      expectThrottled(await attempt(PASSWORD), 5);
      await qa.clock.advance(5000);
      expectSignedIn(await attempt(PASSWORD));
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-003 an unknown email gets the identical ladder and identical responses',
    async () => {
      await register(qa, 'known@example.com');
      const knownIp = nextIp();
      const unknownIp = nextIp();
      const both = async () => {
        const known = await login(qa, { email: 'known@example.com', password: WRONG, ip: knownIp });
        const unknown = await login(qa, {
          email: 'ghost@example.com',
          password: WRONG,
          ip: unknownIp,
        });
        expectIndistinguishable(known, unknown);
        return known;
      };

      await driveFailures(qa, both, { to: 7, waitFor: emailWait });
      await expectCooldown(qa, both, 60);
      expect(await qa.db.count('users', { emailNormalized: 'ghost@example.com' })).toBe(0);
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-004 failure count decays 15 minutes after the last failure',
    async () => {
      await register(qa, 'decay@example.com');
      const ip = nextIp();
      const send = () => login(qa, { email: 'decay@example.com', password: WRONG, ip });
      await driveFailures(qa, send, { to: 3, waitFor: emailWait });

      // 1 ms short of 15 minutes: not decayed, so this is failure 4.
      await qa.clock.advance(15 * MINUTE - 1);
      expectInvalid(await send());
      expectThrottled(await send(), 5);

      // 15 minutes after that last failure: decayed, so the next failure counts as the first.
      await qa.clock.advance(15 * MINUTE);
      await driveFailures(qa, send, { to: 3, waitFor: emailWait });
      expectThrottled(await send(), 2);
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-005 a successful login resets the key it used',
    async () => {
      await register(qa, 'reset@example.com');
      const ip = nextIp();
      const attempt = (password) => login(qa, { email: 'reset@example.com', password, ip });
      const wrong = () => attempt(WRONG);

      await driveFailures(qa, wrong, { to: 4, waitFor: emailWait });
      await qa.clock.advance(5000);
      expectSignedIn(await attempt(PASSWORD));

      await driveFailures(qa, wrong, { to: 3, waitFor: emailWait });
      expectThrottled(await wrong(), 2);
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-006 IP key C tiers at 10, 20 and 30 failures across many emails',
    async () => {
      await register(qa, 'owner@example.com');
      const ip = nextIp();
      let n = 0;
      const spray = () => {
        n += 1;
        return login(qa, { email: `spray${n}@example.com`, password: WRONG, ip });
      };
      const owner = (sourceIp) =>
        login(qa, { email: 'owner@example.com', password: PASSWORD, ip: sourceIp });

      await driveFailures(qa, spray, { to: 31, waitFor: ipWait });

      // Every key must pass: the IP cooldown refuses even the right password, unchecked.
      expectThrottled(await owner(ip), 60);
      // The spray does not lock the owner out from elsewhere.
      expectSignedIn(await owner(nextIp()));

      // A success does not reset key C.
      await qa.clock.advance(MINUTE);
      expectSignedIn(await owner(ip));
      expectInvalid(await spray());
      expectThrottled(await spray(), 60);
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-007 failures from many IPs on one email still hit the email key',
    async () => {
      await register(qa, 'target@example.com');
      const fromNewIp = (password) =>
        login(qa, { email: 'target@example.com', password, ip: nextIp() });

      await driveFailures(qa, () => fromNewIp(WRONG), { to: 7, waitFor: emailWait });
      expectThrottled(await fromNewIp(PASSWORD), 60);
      await expectCooldown(qa, () => fromNewIp(WRONG), 60);
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-008 email variants (case, whitespace, full-width) share one key',
    async () => {
      await register(qa, 'alice@example.com');
      const as = (email, password = WRONG) => login(qa, { email, password, ip: nextIp() });

      expectInvalid(await as('Alice@Example.com'));
      expectInvalid(await as('  alice@example.com  '));
      expectInvalid(await as('ａｌｉｃｅ@example.com'));
      expectThrottled(await as('ALICE@EXAMPLE.COM'), 2);
      expectThrottled(await as('alice@example.com', PASSWORD), 2);

      await qa.clock.advance(2000);
      expectInvalid(await as('ALICE@example.com'));
      expectThrottled(await as('ａｌｉｃｅ@ｅｘａｍｐｌｅ.ｃｏｍ'), 5);
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-010 the owner recognised device logs in while key A is cooling down',
    async () => {
      await register(qa, 'owner@example.com');
      const ownerIp = nextIp();
      const attackerIp = nextIp();
      const device = qa.client();
      const ownerOnDevice = () =>
        login(qa, { agent: device, email: 'owner@example.com', password: PASSWORD, ip: ownerIp });

      const first = await ownerOnDevice();
      expectSignedIn(first);
      deviceCookie(first);

      const attack = () =>
        login(qa, { email: 'owner@example.com', password: WRONG, ip: attackerIp });
      await driveFailures(qa, attack, { to: 7, waitFor: emailWait });
      expectThrottled(await attack(), 60);

      // Key B (email + this account's device) was never touched by the attacker.
      expectSignedIn(await ownerOnDevice());

      // A key-B success does not reset key A, and without the cookie the owner is on key A.
      expectThrottled(await attack(), 60);
      expectThrottled(
        await login(qa, { email: 'owner@example.com', password: PASSWORD, ip: ownerIp }),
        60,
      );
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-011 a device cookie issued to another account does not give a fresh key',
    async () => {
      await register(qa, 'victim@example.com');
      await register(qa, 'mallory@example.com');
      const ip = nextIp();
      const mallorysLogin = await login(qa, {
        email: 'mallory@example.com',
        password: PASSWORD,
        ip,
      });
      expectSignedIn(mallorysLogin);
      const malloryDevice = deviceCookie(mallorysLogin);
      const onVictim = (password, cookie) =>
        login(qa, { email: 'victim@example.com', password, ip, cookie });

      await driveFailures(qa, () => onVictim(WRONG), { to: 3, waitFor: emailWait });
      expectThrottled(await onVictim(WRONG, malloryDevice), 2);
      expectThrottled(await onVictim(PASSWORD, malloryDevice), 2);
      expectThrottled(await onVictim(WRONG, 'nexora_dev=forged-device-value'), 2);

      await qa.clock.advance(2000);
      expectInvalid(await onVictim(WRONG, malloryDevice));
      expectThrottled(await onVictim(WRONG), 5);
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-013 no permanent lockout: after the 60 s cap the correct password works',
    async () => {
      await register(qa, 'patient@example.com');
      const before = await qa.db.findOne('users', { emailNormalized: 'patient@example.com' });
      const attempt = (password) =>
        login(qa, { email: 'patient@example.com', password, ip: nextIp() });

      await driveFailures(qa, () => attempt(WRONG), { to: 12, waitFor: emailWait });
      expectThrottled(await attempt(PASSWORD), 60);
      await qa.clock.advance(MINUTE - 1);
      expectThrottled(await attempt(PASSWORD), 1);
      await qa.clock.advance(1);
      expectSignedIn(await attempt(PASSWORD));

      const after = await qa.db.findOne('users', { emailNormalized: 'patient@example.com' });
      expect(after.status).toBe(before.status);
    },
    SLOW,
  );

  test(
    'QA-AUTH-BF-014 failures and throttles are audited without secrets',
    async () => {
      await register(qa, 'audited@example.com');
      const ip = '203.0.113.7';
      const attempt = (email, password) => login(qa, { email, password, ip });

      for (let i = 0; i < 3; i += 1) expectInvalid(await attempt('audited@example.com', WRONG));
      expectThrottled(await attempt('audited@example.com', PASSWORD), 2);
      expectInvalid(await attempt('nobody@example.com', WRONG));

      const failures = await qa.db.find('security_events', { type: 'login_failure' });
      const throttled = await qa.db.find('security_events', { type: 'login_throttled' });
      expect(failures).toHaveLength(4);
      expect(throttled).toHaveLength(1);
      for (const event of failures) expect(event.outcome).toBe('failure');
      expect(throttled[0].outcome).toBe('blocked');
      for (const event of [...failures, ...throttled]) {
        expect(typeof event.ipHash).toBe('string');
        expect(event.ipHash).not.toContain(ip);
        expect(['info', 'warning', 'high']).toContain(event.severity);
      }

      const everything = JSON.stringify(await qa.db.find('security_events', {}));
      expect(everything).not.toContain(WRONG);
      expect(everything).not.toContain(PASSWORD);
      expect(everything).not.toContain(ip);
    },
    SLOW,
  );

  describe('with trustProxy 0 (production default)', () => {
    let direct;

    beforeAll(async () => {
      direct = await startQaApp({
        label: 'auth-bruteforce-noproxy',
        trustProxy: 0,
        authRateLimitPerMinute: 10000,
        startTime: START,
      });
    });

    afterAll(async () => {
      await direct?.stop();
    });

    beforeEach(async () => {
      await direct.reset();
    });

    test(
      'QA-AUTH-BF-009 rotating X-Forwarded-For does not escape the IP key',
      async () => {
        let n = 0;
        const spray = () => {
          n += 1;
          return login(direct, {
            email: `rotate${n}@example.com`,
            password: WRONG,
            ip: `203.0.113.${n}`,
          });
        };

        await driveFailures(direct, spray, { to: 10, waitFor: ipWait });
        await expectCooldown(direct, spray, 2);
      },
      SLOW,
    );
  });

  describe('coarse limiter', () => {
    let coarse;

    beforeAll(async () => {
      coarse = await startQaApp({
        label: 'auth-bruteforce-coarse',
        trustProxy: 1,
        authRateLimitPerMinute: 5,
        startTime: START,
      });
    });

    afterAll(async () => {
      await coarse?.stop();
    });

    beforeEach(async () => {
      await coarse.reset();
    });

    test(
      'QA-AUTH-BF-012 coarse limiter allows 5 /auth requests per minute per IP, then recovers',
      async () => {
        const ip = '198.51.100.50';
        const loginAs = (n, sourceIp = ip) =>
          login(coarse, { email: `coarse${n}@example.com`, password: WRONG, ip: sourceIp });
        const registerAs = (n) =>
          coarse
            .request()
            .post(`${API}/auth/register`)
            .set('X-Forwarded-For', ip)
            .send({ email: `newcomer${n}@example.com`, fullName: 'New Comer', password: PASSWORD });

        expectInvalid(await loginAs(1));
        expect((await registerAs(1)).status).toBe(202);
        expectInvalid(await loginAs(2));
        expect((await registerAs(2)).status).toBe(202);
        expectInvalid(await loginAs(3));

        for (const res of [await loginAs(4), await registerAs(3)]) {
          expect(res.status).toBe(429);
          expect(errorOf(res).code).toBe('RATE_LIMITED');
          expect(res.headers['retry-after']).toMatch(/^\d+$/);
          expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
          expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(60);
        }

        expectInvalid(await loginAs(5, '198.51.100.51'));
        await coarse.clock.advance(MINUTE);
        expectInvalid(await loginAs(6));
      },
      SLOW,
    );
  });
});
