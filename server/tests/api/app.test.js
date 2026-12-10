// Developer API tests for the application skeleton: envelope, request IDs, error mapping,
// security headers, CORS and body handling. (Not independent QA — see qa/README.md.)
import request from 'supertest';
import { z } from 'zod';
import { AppError } from '../../src/lib/errors.js';
import { ok } from '../../src/lib/response.js';
import { validate } from '../../src/middleware/validate.js';
import { buildTestApp, TEST_ORIGIN } from '../helpers/testApp.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SECRET = 'Sup3rS3cretPw';

function probeRoutes(router) {
  router.post('/__test/echo', (req, res) => ok(res, req.body));
  router.get('/__test/query', (req, res) => ok(res, req.query));
  router.post(
    '/__test/validate',
    validate({ body: z.strictObject({ amount: z.number().int().positive() }) }),
    (req, res) => ok(res, req.validated.body),
  );
  router.get(
    '/__test/items/:id',
    validate({ params: z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/) }) }),
    (req, res) => ok(res, req.validated.params),
  );
  router.get('/__test/rate-limited', () => {
    throw AppError.rateLimited(4.5);
  });
  router.get('/__test/ip', (req, res) => ok(res, { ip: req.ip }));
  router.get('/__test/now', (req, res) => ok(res, { now: req.app.locals.clock.now() }));
  router.get('/__test/app-error', () => {
    throw AppError.conflict('Already exists', { field: 'email' });
  });
  router.get('/__test/crash', () => {
    throw new Error(`driver blew up at mongodb+srv://app:${SECRET}@cluster0.ab12c.mongodb.net`);
  });
  router.get('/__test/async-crash', async () => {
    await Promise.resolve();
    throw new Error('async failure with internal detail');
  });
  router.get('/__test/duplicate', () => {
    const message = 'E11000 duplicate key error dup key: { email: "victim@example.com" }';
    throw Object.assign(new Error(message), { name: 'MongoServerError', code: 11000 });
  });
  router.get('/__test/cast', () => {
    const message = 'Cast to ObjectId failed for value "zzz" (type string)';
    throw Object.assign(new Error(message), { name: 'CastError', path: '_id' });
  });
}

const { app, logLines } = buildTestApp({ extendRoutes: probeRoutes });

describe('GET /api/v1/health (liveness)', () => {
  it('returns 200 with the success envelope', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({
      success: true,
      data: { status: 'ok', timestamp: expect.any(String) },
    });
    expect(Number.isNaN(Date.parse(res.body.data.timestamp))).toBe(false);
  });
});

describe('GET /api/v1/health/ready (readiness)', () => {
  it('is ready with no checks configured', async () => {
    const res = await request(buildTestApp().app).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ status: 'ready', checks: {} });
  });

  it('reports each passing check as up', async () => {
    const { app: readyApp } = buildTestApp({ readinessChecks: { database: async () => true } });
    const res = await request(readyApp).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ status: 'ready', checks: { database: 'up' } });
  });

  it.each([
    ['returns false', async () => false],
    ['throws', async () => Promise.reject(new Error(`mongodb://u:${SECRET}@h`))],
    ['hangs past the timeout', () => new Promise(() => {})],
  ])('returns 503 when a check %s, without leaking detail', async (_label, check) => {
    const { app: notReadyApp } = buildTestApp({
      readinessChecks: { database: check },
      checkTimeoutMs: 50,
    });
    const res = await request(notReadyApp).get('/api/v1/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service is not ready',
        details: { checks: { database: 'down' } },
      },
      requestId: expect.any(String),
    });
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
  });
});

describe('request IDs', () => {
  it('generates a UUID and returns it in the X-Request-Id header', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['x-request-id']).toMatch(UUID);
  });

  it('keeps a well-formed incoming request ID', async () => {
    const res = await request(app).get('/api/v1/health').set('X-Request-Id', 'gateway-abc12345');
    expect(res.headers['x-request-id']).toBe('gateway-abc12345');
  });

  const UNSAFE_IDS = ['short', 'has spaces in it', '<script>alert(1)</script>', 'x'.repeat(65)];
  it.each(UNSAFE_IDS)('replaces unsafe incoming ID %p with a UUID', async (incoming) => {
    const res = await request(app).get('/api/v1/health').set('X-Request-Id', incoming);
    expect(res.headers['x-request-id']).toMatch(UUID);
  });

  it('puts the same ID in error bodies', async () => {
    const res = await request(app).get('/api/v1/nope');
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });
});

describe('error envelope and mapping', () => {
  it('returns 404 NOT_FOUND for unknown routes, inside and outside /api/v1', async () => {
    for (const path of ['/api/v1/does-not-exist', '/totally/unknown']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Route not found' },
        requestId: expect.any(String),
      });
    }
  });

  it('passes an AppError through with its code, message and details', async () => {
    const res = await request(app).get('/api/v1/__test/app-error');
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({
      code: 'CONFLICT',
      message: 'Already exists',
      details: { field: 'email' },
    });
  });

  const CRASH_PATHS = ['/api/v1/__test/crash', '/api/v1/__test/async-crash'];
  it.each(CRASH_PATHS)('hides unexpected errors behind a generic 500 (%s)', async (path) => {
    const res = await request(app).get(path);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    const raw = JSON.stringify(res.body);
    expect(raw).not.toMatch(/blew up|internal detail|stack|\n\s+at /);
    expect(raw).not.toContain(SECRET);
  });

  it('logs unexpected errors with the request ID and scrubs secrets from the log', async () => {
    const res = await request(app).get('/api/v1/__test/crash');
    const entry = logLines.find(
      (line) => line.msg === 'Unhandled error' && line.requestId === res.headers['x-request-id'],
    );
    expect(entry).toBeDefined();
    expect(entry.err.message).toContain('driver blew up');
    expect(JSON.stringify(entry)).not.toContain(SECRET);
  });

  it('maps a duplicate-key error to 409 without echoing the duplicate value', async () => {
    const res = await request(app).get('/api/v1/__test/duplicate');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(JSON.stringify(res.body)).not.toContain('victim@example.com');
  });

  it('maps a Mongoose CastError to 400 without echoing the bad value', async () => {
    const res = await request(app).get('/api/v1/__test/cast');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('zzz');
  });
});

describe('request body handling', () => {
  it('accepts JSON within the limit', async () => {
    const res = await request(app).post('/api/v1/__test/echo').send({ hello: 'world' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ hello: 'world' });
  });

  it('rejects malformed JSON with 400 INVALID_JSON', async () => {
    const res = await request(app)
      .post('/api/v1/__test/echo')
      .set('Content-Type', 'application/json')
      .send('{"amount": 10,');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('rejects non-object JSON roots (strict mode)', async () => {
    const res = await request(app)
      .post('/api/v1/__test/echo')
      .set('Content-Type', 'application/json')
      .send('"just a string"');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('rejects bodies over 100 kB with 413 PAYLOAD_TOO_LARGE', async () => {
    const blob = 'x'.repeat(110 * 1024);
    const res = await request(app).post('/api/v1/__test/echo').send({ blob });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('does not build nested objects from the query string (operator injection)', async () => {
    const res = await request(app).get('/api/v1/__test/query?amount[$gt]=0&owner=me');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ 'amount[$gt]': '0', owner: 'me' });
  });
});

describe('validate middleware', () => {
  it('passes valid input through on req.validated', async () => {
    const res = await request(app).post('/api/v1/__test/validate').send({ amount: 500 });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ amount: 500 });
  });

  it('rejects unknown keys (mass-assignment defence)', async () => {
    const body = { amount: 500, role: 'ADMIN' };
    const res = await request(app).post('/api/v1/__test/validate').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual([
      { path: 'body', message: expect.stringContaining('role') },
    ]);
  });

  const BAD_BODIES = [
    { amount: 10.5 },
    { amount: -1 },
    { amount: '500' },
    { amount: { $gt: 0 } },
    {},
  ];
  it.each(BAD_BODIES)('rejects invalid body %j with field-level details', async (body) => {
    const res = await request(app).post('/api/v1/__test/validate').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details[0].path).toBe('body.amount');
  });

  it('validates route params', async () => {
    const good = await request(app).get('/api/v1/__test/items/0123456789abcdef01234567');
    expect(good.status).toBe(200);
    const bad = await request(app).get('/api/v1/__test/items/not-an-id');
    expect(bad.status).toBe(400);
    expect(bad.body.error.details[0].path).toBe('params.id');
  });
});

describe('security headers', () => {
  it('sets helmet headers and hides the framework', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it('sets the same headers on error responses', async () => {
    const res = await request(app).get('/api/v1/nope');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('CORS', () => {
  it('allows the configured client origin with credentials', async () => {
    const res = await request(app).get('/api/v1/health').set('Origin', TEST_ORIGIN);
    expect(res.headers['access-control-allow-origin']).toBe(TEST_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-expose-headers']).toContain('X-Request-Id');
  });

  it('does not grant access to other origins', async () => {
    const res = await request(app).get('/api/v1/health').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers preflight for the allowed origin, including Idempotency-Key', async () => {
    const res = await request(app)
      .options('/api/v1/__test/echo')
      .set('Origin', TEST_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,idempotency-key');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-headers']).toContain('Idempotency-Key');
  });

  it('allows the X-Nexora-Client header in preflight', async () => {
    const res = await request(app)
      .options('/api/v1/__test/echo')
      .set('Origin', TEST_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,x-nexora-client');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-headers']).toContain('X-Nexora-Client');
  });
});

describe('rate-limit errors', () => {
  it('sends 429 RATE_LIMITED with a Retry-After header in whole seconds', async () => {
    const res = await request(app).get('/api/v1/__test/rate-limited');
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('sends no Retry-After on other errors', async () => {
    const res = await request(app).get('/api/v1/__test/app-error');
    expect(res.headers['retry-after']).toBeUndefined();
  });
});

describe('client IP and proxies', () => {
  it('ignores X-Forwarded-For by default (TRUST_PROXY=0)', async () => {
    const res = await request(app).get('/api/v1/__test/ip').set('X-Forwarded-For', '203.0.113.9');
    expect(res.body.data.ip).not.toBe('203.0.113.9');
  });

  it('takes the client IP from one trusted proxy hop when TRUST_PROXY=1', async () => {
    const { app: proxied } = buildTestApp({
      extendRoutes: probeRoutes,
      configOverrides: { TRUST_PROXY: '1' },
    });
    const res = await request(proxied)
      .get('/api/v1/__test/ip')
      .set('X-Forwarded-For', '198.51.100.1, 203.0.113.9');
    expect(res.body.data.ip).toBe('203.0.113.9');
  });
});

describe('clock injection', () => {
  it('uses the system clock by default', async () => {
    const before = Date.now();
    const res = await request(app).get('/api/v1/__test/now');
    expect(res.body.data.now).toBeGreaterThanOrEqual(before);
    expect(res.body.data.now).toBeLessThanOrEqual(Date.now());
  });

  it('uses an injected clock', async () => {
    const fixed = Date.parse('2030-01-01T00:00:00.000Z');
    const { app: timed } = buildTestApp({ extendRoutes: probeRoutes, clock: { now: () => fixed } });
    const res = await request(timed).get('/api/v1/__test/now');
    expect(res.body.data.now).toBe(fixed);
  });

  it('refuses an object that is not a clock', () => {
    expect(() => buildTestApp({ clock: { now: 5 } })).toThrow(TypeError);
  });
});
