// Builds an in-process app for developer API tests, with a logger whose output can be inspected.
import { randomBytes } from 'node:crypto';
import { createApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/lib/logger.js';

export const TEST_ORIGIN = 'http://localhost:5173';

export function testConfig(overrides = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/unused',
    MONGODB_DB_NAME: 'nexora_test',
    CLIENT_ORIGIN: TEST_ORIGIN,
    LOG_LEVEL: 'info',
    AUTH_SECRET: TEST_AUTH_SECRET,
    COOKIE_SECURE: 'false',
    ...overrides,
  });
}

/** A random per-run secret, so no test depends on a fixed key. */
export const TEST_AUTH_SECRET = randomBytes(48).toString('base64url');

/** A logger that records each JSON log line in `lines` instead of writing to stdout. */
export function captureLogger() {
  const lines = [];
  const destination = { write: (chunk) => lines.push(JSON.parse(chunk)) };
  return { logger: createLogger({ level: 'info', destination }), lines };
}

export function buildTestApp({
  readinessChecks,
  checkTimeoutMs,
  extendRoutes,
  configOverrides,
  clock,
  passwordHasher,
} = {}) {
  const { logger, lines } = captureLogger();
  const app = createApp({
    config: testConfig(configOverrides),
    logger,
    clock,
    readinessChecks,
    checkTimeoutMs,
    extendRoutes,
    passwordHasher,
  });
  return { app, logLines: lines };
}
