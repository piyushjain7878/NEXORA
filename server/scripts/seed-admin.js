// npm run seed:admin — create the first administrator, once (docs/api/auth.md section 6).
//
// Interactive only: it refuses to run without a terminal, so it cannot be scripted with a password
// on the command line, in an environment variable or in a file. There are no default credentials.
// It prompts for email and full name, then for the password twice without echoing it.
//
// Writes to the database configured in server/.env. It shows the database name and asks for
// confirmation before writing. Every later run refuses and changes nothing.
//
// Never prints the connection string or the password: errors pass through describeErrorSafely.
import { ConfigError, loadDotenvFile, loadEnv } from '../src/config/env.js';
import { connectDatabase, disconnectDatabase } from '../src/db/connection.js';
import { systemClock } from '../src/lib/clock.js';
import { describeErrorSafely } from '../src/lib/redact.js';
import { bootstrapAdmin, isAdminBootstrapped } from '../src/modules/auth/admin-bootstrap.js';
import { ensureAuthIndexes } from '../src/modules/auth/models/index.js';
import { EXIT, runSeedAdmin } from '../src/modules/auth/seed-admin-cli.js';

const print = (line = '') => process.stdout.write(`${line}\n`);

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    print('seed:admin must be run in an interactive terminal. Nothing was changed.');
    return EXIT.REFUSED;
  }

  loadDotenvFile();
  const config = loadEnv();

  await connectDatabase(config.mongo);
  try {
    await ensureAuthIndexes();
    return await runSeedAdmin({
      input: process.stdin,
      output: process.stdout,
      databaseName: config.mongo.dbName,
      isBootstrapped: isAdminBootstrapped,
      bootstrap: (details) => bootstrapAdmin({ ...details, clock: systemClock }),
    });
  } finally {
    await disconnectDatabase();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    print(err instanceof ConfigError ? err.message : `FAILED: ${describeErrorSafely(err)}`);
    process.exitCode = EXIT.REFUSED;
  });
