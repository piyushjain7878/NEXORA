import { ConfigError, loadEnv } from '../../src/config/env.js';

const VALID = Object.freeze({
  NODE_ENV: 'test',
  PORT: '4100',
  MONGODB_URI: 'mongodb+srv://user:s3cr3t-pa55@cluster0.example.mongodb.net/?retryWrites=true',
  MONGODB_DB_NAME: 'nexora_test',
  CLIENT_ORIGIN: 'http://localhost:5173',
  LOG_LEVEL: 'silent',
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
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.mongo)).toBe(true);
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
});
