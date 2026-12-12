import { ConfigError, loadEnv } from '../../src/config/env.js';

const VALID = Object.freeze({
  NODE_ENV: 'test',
  PORT: '4100',
  MONGODB_URI: 'mongodb+srv://user:s3cr3t-pa55@cluster0.example.mongodb.net/?retryWrites=true',
  MONGODB_DB_NAME: 'nexora_test',
  CLIENT_ORIGIN: 'http://localhost:5173',
  LOG_LEVEL: 'silent',
  // 32 bytes of zeros, base64url: valid length. Never a real key.
  AUTH_SECRET: Buffer.alloc(32).toString('base64url'),
});

function loadExpectingError(source) {
  try {
    loadEnv(source);
  } catch (err) {
    return err;
  }
  throw new Error('expected loadEnv to throw');
}

describe('loadEnv', () => {
  it('returns a frozen, typed config for valid input', () => {
    const config = loadEnv(VALID);
    expect(config).toEqual({
      nodeEnv: 'test',
      isProduction: false,
      isTest: true,
      port: 4100,
      mongo: { uri: VALID.MONGODB_URI, dbName: 'nexora_test' },
      clientOrigins: ['http://localhost:5173'],
      logLevel: 'silent',
      trustProxy: 0,
      auth: { secret: VALID.AUTH_SECRET, cookieSecure: true, rateLimitPerMinute: 60 },
      banking: { openingCreditPaise: 1_000_000 },
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.mongo)).toBe(true);
    expect(Object.isFrozen(config.auth)).toBe(true);
  });

  it('applies defaults for optional keys', () => {
    const { NODE_ENV: _n, PORT: _p, LOG_LEVEL: _l, ...required } = VALID;
    const config = loadEnv(required);
    expect(config.nodeEnv).toBe('development');
    expect(config.port).toBe(4000);
    expect(config.logLevel).toBe('info');
  });

  it('accepts several comma-separated client origins', () => {
    const config = loadEnv({
      ...VALID,
      CLIENT_ORIGIN: 'http://localhost:5173, https://nexora.example',
    });
    expect(config.clientOrigins).toEqual(['http://localhost:5173', 'https://nexora.example']);
  });

  it('reports every missing required key by name', () => {
    const err = loadExpectingError({});
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.problems).toEqual(
      expect.arrayContaining([
        'MONGODB_URI: is required',
        'MONGODB_DB_NAME: is required',
        'CLIENT_ORIGIN: is required',
        'AUTH_SECRET: is required',
      ]),
    );
  });

  it.each([
    ['NODE_ENV', 'staging'],
    ['PORT', '70000'],
    ['PORT', 'abc'],
    ['MONGODB_URI', 'postgres://user:pw@host/db'],
    ['MONGODB_DB_NAME', 'bad name with spaces'],
    ['CLIENT_ORIGIN', 'http://localhost:5173/'],
    ['CLIENT_ORIGIN', 'http://localhost:5173/app'],
    ['CLIENT_ORIGIN', 'ftp://files.example'],
    ['LOG_LEVEL', 'verbose'],
    ['AUTH_SECRET', Buffer.alloc(31).toString('base64url')],
    ['AUTH_SECRET', 'not+base64url/=='],
    ['COOKIE_SECURE', 'yes'],
    ['COOKIE_SECURE', '0'],
    ['TRUST_PROXY', '-1'],
    ['TRUST_PROXY', '11'],
    ['TRUST_PROXY', '1.5'],
    ['AUTH_RATE_LIMIT_PER_MINUTE', '0'],
  ])('rejects invalid %s', (key, value) => {
    const err = loadExpectingError({ ...VALID, [key]: value });
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.problems.some((p) => p.startsWith(`${key}:`))).toBe(true);
  });

  it('never includes a rejected value in the error message', () => {
    const leakyUri = 'not-a-mongo-uri://admin:Sup3rS3cretPw@db.internal';
    const err = loadExpectingError({ ...VALID, MONGODB_URI: leakyUri });
    expect(err.message).toContain('MONGODB_URI');
    expect(err.message).not.toContain('Sup3rS3cretPw');
    expect(err.message).not.toContain('admin');
    expect(JSON.stringify(err.problems)).not.toContain('Sup3rS3cretPw');
  });

  it('reads the auth settings', () => {
    const config = loadEnv({
      ...VALID,
      COOKIE_SECURE: 'false',
      TRUST_PROXY: '2',
      AUTH_RATE_LIMIT_PER_MINUTE: '1000',
    });
    expect(config.trustProxy).toBe(2);
    expect(config.auth.cookieSecure).toBe(false);
    expect(config.auth.rateLimitPerMinute).toBe(1000);
  });

  it.each(['development', 'test'])('allows COOKIE_SECURE=false when NODE_ENV=%s', (nodeEnv) => {
    const config = loadEnv({ ...VALID, NODE_ENV: nodeEnv, COOKIE_SECURE: 'false' });
    expect(config.auth.cookieSecure).toBe(false);
  });

  it('refuses COOKIE_SECURE=false in production', () => {
    const err = loadExpectingError({ ...VALID, NODE_ENV: 'production', COOKIE_SECURE: 'false' });
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.problems).toEqual([
      'COOKIE_SECURE: may be false only when NODE_ENV is development or test',
    ]);
  });

  it('never includes a rejected AUTH_SECRET in the error message', () => {
    const shortSecret = 'ShortButSecretValue123';
    const err = loadExpectingError({ ...VALID, AUTH_SECRET: shortSecret });
    expect(err.problems.some((p) => p.startsWith('AUTH_SECRET:'))).toBe(true);
    expect(err.message).not.toContain(shortSecret);
  });
});
