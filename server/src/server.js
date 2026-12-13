// Process entry point: load configuration, start the HTTP server, shut down gracefully.
import { createServer } from 'node:http';
import { createApp } from './app.js';
import { ConfigError, loadDotenvFile, loadEnv } from './config/env.js';
import { connectDatabase, disconnectDatabase, isDatabaseReady } from './db/connection.js';
import { createLogger } from './lib/logger.js';
import { describeErrorSafely } from './lib/redact.js';
import { ensureBankingIndexes } from './modules/accounts/banking.indexes.js';
import { ensureAuthIndexes } from './modules/auth/models/index.js';

const SHUTDOWN_GRACE_MS = 10_000;

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

async function main() {
  loadDotenvFile();
  const config = loadEnv();
  const logger = createLogger({
    level: config.logLevel,
    pretty: config.nodeEnv === 'development',
  });

  // Refuses to start without a transaction-capable deployment (see db/connection.js).
  const deployment = await connectDatabase(config.mongo);
  logger.info({ deployment: deployment.kind }, 'Connected to MongoDB');

  // Unique emails, unique token hashes and one-time bootstrap rely on these indexes, so they must
  // exist before the first request is served.
  await ensureAuthIndexes();
  await ensureBankingIndexes();

  const app = createApp({ config, logger, readinessChecks: { database: isDatabaseReady } });
  // Compute the dummy hash now, so the first login for an unknown email is not measurably faster.
  await app.locals.auth.hasher.warmUp();
  const server = createServer(app);
  await listen(server, config.port);
  logger.info({ port: config.port, env: config.nodeEnv }, 'NEXORA API listening');

  let shuttingDown = false;
  async function shutdown(reason, exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ reason }, 'Shutting down');

    // If in-flight requests do not finish in time, exit anyway.
    const forceExit = setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    forceExit.unref();

    try {
      await close(server);
      logger.info('HTTP server closed');
      await disconnectDatabase();
      logger.info('MongoDB connection closed');
    } catch (err) {
      logger.error({ err }, 'Error during shutdown');
      exitCode = 1;
    }
    process.exitCode = exitCode;
  }

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'Unhandled promise rejection');
    shutdown('unhandledRejection', 1);
  });
  process.on('uncaughtException', (err) => {
    // State is unknown after an uncaught exception: log and exit immediately.
    logger.fatal({ err }, 'Uncaught exception');
    process.exit(1);
  });
}

main().catch((err) => {
  // Configuration errors already name the bad keys without their values; anything else is
  // scrubbed of connection strings before it is printed.
  const message =
    err instanceof ConfigError ? err.message : `Startup failed: ${describeErrorSafely(err)}`;
  console.error(message);
  process.exit(1);
});
