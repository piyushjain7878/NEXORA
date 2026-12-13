// QA support: the ONLY bridge between independent QA tests and the application.
//
// QA tests are black-box. They may import from this folder, never from server/src (ESLint enforces
// this). This module starts the real application in-process — real middleware, real database
// layer — on a fresh database inside the in-memory replica set, and hands tests an HTTP client.
// Tests then interact purely through HTTP requests and responses, as an external client would.
//
// The seams below (clock, client IP, read-only database inspection, admin bootstrap) exist so that
// time-based and multi-client scenarios can be tested without sleeping or spoofing. They contain
// NO expected results: every expectation lives in the QA tests and specs, which Code0 does not
// author (see qa/README.md and docs/api/auth.md section 9).
//
// It never connects to Atlas: the database URI comes from the in-memory replica set started by
// the shared Jest global setup, and anything that is not a loopback URI is refused.
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { connectDatabase, disconnectDatabase, isDatabaseReady } from '../../src/db/connection.js';
import { createLogger } from '../../src/lib/logger.js';
import { testDatabaseUri } from '../../tests/helpers/db.js';

/** Versioned API base path, as published in docs/api/conventions.md. */
export const API = '/api/v1';

const QA_CLIENT_ORIGIN = 'http://localhost:5173';
const DEFAULT_START_TIME = '2027-01-01T00:00:00.000Z';

function toEpochMs(value) {
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(ms)) throw new TypeError('clock: not a valid date or timestamp');
  return ms;
}

/**
 * Start the application for one QA test file.
 *
 *   const qa = await startQaApp({ label: 'auth' });   // in beforeAll
 *   const client = qa.client();                       // a fresh "browser": own cookie jar
 *   const res = await client.get(`${API}/health`);
 *   await qa.reset();                                 // between scenarios: empty database
 *   await qa.stop();                                  // in afterAll
 *
 * @param {object} [options]
 * @param {string} [options.label] keeps each file's database separate
 * @param {0|1} [options.trustProxy] 0 = production default (X-Forwarded-For ignored);
 *   1 = the client IP is taken from X-Forwarded-For, to simulate many clients
 * @param {number} [options.authRateLimitPerMinute] coarse per-IP limit on /auth/* (default 60,
 *   the production value); raise it in files that are not about the coarse limiter
 * @param {string|number|Date} [options.startTime] initial value of the controllable clock
 */
export async function startQaApp({
  label = 'qa',
  trustProxy = 0,
  authRateLimitPerMinute = 60,
  startTime = DEFAULT_START_TIME,
} = {}) {
  const uri = testDatabaseUri();
  const dbName = `nexora_qa_${label.replace(/[^A-Za-z0-9_-]/g, '_')}_${process.pid}`;

  const config = loadEnv({
    NODE_ENV: 'test',
    MONGODB_URI: uri,
    MONGODB_DB_NAME: dbName,
    CLIENT_ORIGIN: QA_CLIENT_ORIGIN,
    LOG_LEVEL: 'silent',
    // A fresh random secret per run: QA never sees or depends on a real key.
    AUTH_SECRET: randomBytes(48).toString('base64url'),
    // Supertest talks plain HTTP and would not send Secure cookies back.
    COOKIE_SECURE: 'false',
    TRUST_PROXY: String(trustProxy),
    AUTH_RATE_LIMIT_PER_MINUTE: String(authRateLimitPerMinute),
  });
  const logger = createLogger({ level: 'silent' });

  // Controllable clock. The application reads `appClock.now()` (epoch ms) for every expiry,
  // delay, decay and lock rule; QA tests move it with set()/advance() instead of sleeping.
  const initialMs = toEpochMs(startTime);
  let currentMs = initialMs;
  const appClock = { now: () => currentMs };
  const clock = {
    now: () => new Date(currentMs),
    set(value) {
      currentMs = toEpochMs(value);
    },
    advance(ms) {
      if (!Number.isFinite(ms)) throw new TypeError('clock.advance: ms must be a number');
      currentMs += ms;
    },
  };

  await connectDatabase(config.mongo);

  // The app is rebuilt by reset(), so per-process state (such as the coarse in-memory limiter)
  // never leaks from one scenario into the next.
  let app;
  async function buildApp() {
    app = createApp({
      config,
      logger,
      clock: appClock,
      readinessChecks: { database: isDatabaseReady },
    });
    // Create the indexes of every model the app registered (unique emails, token hashes, TTLs…),
    // so uniqueness behaves as it does in a real deployment.
    await Promise.all(
      Object.values(mongoose.connection.models).map((model) => model.createIndexes()),
    );
  }
  await buildApp();

  const collection = (name) => mongoose.connection.db.collection(name);

  return {
    /** A new HTTP client with its own cookie jar (like a separate browser session). */
    client: () => request.agent(app),

    /** A plain HTTP client with no cookie jar, for hand-crafted Cookie headers. */
    request: () => request(app),

    /** The browser origin the application trusts, for CORS, Origin and CSRF scenarios. */
    allowedOrigin: QA_CLIENT_ORIGIN,

    /** The controllable clock: now() → Date, set(isoOrDateOrMs), advance(ms). */
    clock,

    /** Read-only database inspection, for evidence. Returns plain documents. */
    db: {
      find: (name, filter = {}) => collection(name).find(filter).toArray(),
      findOne: (name, filter = {}) => collection(name).findOne(filter),
      count: (name, filter = {}) => collection(name).countDocuments(filter),
    },

    /**
     * Run the same admin bootstrap routine as `npm run seed:admin`, without the terminal prompt.
     * Resolves { userId }; rejects if an administrator was already bootstrapped.
     */
    async bootstrapAdmin({ email, fullName, password }) {
      const { bootstrapAdmin } = await import('../../src/modules/auth/admin-bootstrap.js');
      return bootstrapAdmin({ email, fullName, password, clock: appClock, logger });
    },

    /** Empty the database, put the clock back to startTime and clear per-process state. */
    async reset() {
      const collections = await mongoose.connection.db.collections();
      await Promise.all(collections.map((c) => c.deleteMany({})));
      currentMs = initialMs;
      await buildApp();
    },

    async stop() {
      await mongoose.connection.dropDatabase();
      await disconnectDatabase();
    },
  };
}
