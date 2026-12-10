// QA support: the ONLY bridge between independent QA tests and the application.
//
// QA tests are black-box. They may import from this folder, never from server/src (ESLint enforces
// this). This module starts the real application in-process — real middleware, real database
// layer — on a fresh database inside the in-memory replica set, and hands tests an HTTP client.
// Tests then interact purely through HTTP requests and responses, as an external client would.
//
// It never connects to Atlas: the database URI comes from the in-memory replica set started by
// the shared Jest global setup, and anything that is not a loopback URI is refused.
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

/**
 * Start the application for one QA test file.
 *
 *   const qa = await startQaApp({ label: 'auth' });   // in beforeAll
 *   const client = qa.client();                       // a fresh "browser": own cookie jar
 *   const res = await client.get(`${API}/health`);
 *   await qa.reset();                                 // between scenarios: empty database
 *   await qa.stop();                                  // in afterAll
 *
 * @param {{ label?: string }} [options] label keeps each file's database separate
 */
export async function startQaApp({ label = 'qa' } = {}) {
  const uri = testDatabaseUri();
  const dbName = `nexora_qa_${label.replace(/[^A-Za-z0-9_-]/g, '_')}_${process.pid}`;

  const config = loadEnv({
    NODE_ENV: 'test',
    MONGODB_URI: uri,
    MONGODB_DB_NAME: dbName,
    CLIENT_ORIGIN: QA_CLIENT_ORIGIN,
    LOG_LEVEL: 'silent',
  });
  const logger = createLogger({ level: 'silent' });

  await connectDatabase(config.mongo);
  const app = createApp({ config, logger, readinessChecks: { database: isDatabaseReady } });

  return {
    /** A new HTTP client with its own cookie jar (like a separate browser session). */
    client: () => request.agent(app),

    /** The browser origin the application trusts for CORS, for CORS scenarios. */
    allowedOrigin: QA_CLIENT_ORIGIN,

    /** Remove all data so the next scenario starts from an empty database. */
    async reset() {
      const collections = await mongoose.connection.db.collections();
      await Promise.all(collections.map((collection) => collection.deleteMany({})));
    },

    async stop() {
      await mongoose.connection.dropDatabase();
      await disconnectDatabase();
    },
  };
}
