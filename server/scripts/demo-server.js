// Local demo backend: the real NEXORA API on a throwaway in-memory MongoDB replica set.
//
//   npm run demo            (from the repository root; then `npm run dev:client` in another tab)
//
// For end-to-end checks and demos without Atlas. It never reads server/.env and never connects to
// a real database:
//   * MongoDB is a single-member in-memory replica set (transactions work); all data is lost on exit.
//   * AUTH_SECRET is generated randomly in memory for this process only and never printed.
//   * One ADMIN is bootstrapped through the real bootstrapAdmin(). Its email and password are
//     printed once, because the database they belong to disappears when this process stops.
//     Set DEMO_ADMIN_EMAIL / DEMO_ADMIN_PASSWORD to choose them.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { connectDatabase, disconnectDatabase, isDatabaseReady } from '../src/db/connection.js';
import { createLogger } from '../src/lib/logger.js';
import { ensureBankingIndexes } from '../src/modules/accounts/banking.indexes.js';
import { bootstrapAdmin } from '../src/modules/auth/admin-bootstrap.js';
import { createAuditService } from '../src/modules/auth/audit.js';
import { ensureAuthIndexes } from '../src/modules/auth/models/index.js';

const print = (line = '') => process.stdout.write(`${line}\n`);

async function main() {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });

  const config = loadEnv({
    NODE_ENV: 'development',
    PORT: process.env.PORT ?? '4000',
    MONGODB_URI: replSet.getUri(),
    MONGODB_DB_NAME: 'nexora_demo',
    CLIENT_ORIGIN: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173,http://localhost:4173',
    LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
    AUTH_SECRET: randomBytes(48).toString('base64url'),
    COOKIE_SECURE: 'false',
    TRUST_PROXY: '0',
    AUTH_RATE_LIMIT_PER_MINUTE: process.env.AUTH_RATE_LIMIT_PER_MINUTE ?? '60',
  });
  const logger = createLogger({ level: config.logLevel, pretty: true });

  await connectDatabase(config.mongo);
  await ensureAuthIndexes();
  await ensureBankingIndexes();

  const app = createApp({ config, logger, readinessChecks: { database: isDatabaseReady } });
  const { hasher } = app.locals.auth;
  await hasher.warmUp();

  const adminEmail = process.env.DEMO_ADMIN_EMAIL ?? 'admin@nexora.test';
  const adminPassword =
    process.env.DEMO_ADMIN_PASSWORD ?? `demo-${randomBytes(12).toString('base64url')}-ops`;
  await bootstrapAdmin({
    email: adminEmail,
    fullName: 'Demo Operations Admin',
    password: adminPassword,
    logger,
    audit: createAuditService({ clock: app.locals.clock }),
    hasher,
  });

  const server = createServer(app);
  await new Promise((resolve) => server.listen(config.port, resolve));

  print('');
  print('NEXORA demo API (in-memory database, data is lost on exit)');
  print(`  API:            http://localhost:${config.port}/api/v1`);
  print(`  Demo admin:     ${adminEmail}`);
  print(`  Admin password: ${adminPassword}`);
  print('  Customers:      register in the web client');
  print('');

  async function stop() {
    server.close();
    await disconnectDatabase();
    await replSet.stop();
    process.exit(0);
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch((err) => {
  print(`Demo server failed to start: ${err?.message ?? err}`);
  process.exit(1);
});
