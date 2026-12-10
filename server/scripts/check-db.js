// MongoDB (Atlas) connectivity check.
//
//   npm run db:check         READ-ONLY. Connects and reports database name, deployment type,
//                            server version and transaction support. Writes nothing.
//   npm run db:check:write   WRITES. Additionally proves commit + rollback in a temporary
//                            collection named _nexora_txcheck_<timestamp>, which is always
//                            dropped afterwards. Run only after confirming the target database.
//
// Never prints the connection string, username, password or cluster hostname: every error is
// passed through redactSecrets before it is shown.
import { ConfigError, loadDotenvFile, loadEnv } from '../src/config/env.js';
import { connectDatabase, disconnectDatabase } from '../src/db/connection.js';
import { runPreflight, runTransactionProof } from '../src/db/selfCheck.js';
import { describeErrorSafely } from '../src/lib/redact.js';

const WRITE_MODE = process.argv.includes('--write');

const print = (line = '') => process.stdout.write(`${line}\n`);
const yesNo = (value) => (value ? 'yes' : 'no');

function hintFor(err) {
  const text = `${err?.name ?? ''} ${err?.message ?? ''}`;
  if (/ServerSelection|timed out|ENOTFOUND|ECONNREFUSED|querySrv/i.test(text)) {
    return 'Hint: check Atlas → Network Access (is this machine’s IP allowed?) and the cluster address.';
  }
  if (/auth|credential/i.test(text)) {
    return 'Hint: authentication failed — check the database user and password in MONGODB_URI.';
  }
  return null;
}

async function main() {
  print(`NEXORA database check — ${WRITE_MODE ? 'WRITE MODE (transaction proof)' : 'read-only'}`);
  print('');

  loadDotenvFile();
  const config = loadEnv();

  await connectDatabase(config.mongo);
  try {
    const preflight = await runPreflight();
    print(`Connected:               yes`);
    print(`Database:                ${preflight.databaseName}`);
    const replicaSet = preflight.replicaSetName
      ? ` (replica set "${preflight.replicaSetName}")`
      : '';
    print(`Deployment:              ${preflight.kind}${replicaSet}`);
    print(`MongoDB server version:  ${preflight.serverVersion}`);
    print(`Transactions supported:  ${yesNo(preflight.supportsTransactions)}`);
    print('');

    if (!WRITE_MODE) {
      print('Read-only check complete. No data was written.');
      return preflight.supportsTransactions;
    }

    print(`Running transaction proof in database "${preflight.databaseName}"…`);
    const report = await runTransactionProof();
    print(`Scratch collection:      ${report.collectionName}`);
    print(`Rollback observed:       ${yesNo(report.rollbackObserved)}`);
    print(`Committed insert kept:   ${yesNo(report.committedInsertVisible)}`);
    print(`Aborted insert absent:   ${yesNo(report.abortedInsertAbsent)}`);
    print(`Scratch collection dropped: ${yesNo(report.collectionDropped)}`);
    if (!report.collectionDropped) {
      print(`ACTION NEEDED: drop collection "${report.collectionName}" manually in Atlas.`);
    }
    print('');
    print(report.passed ? 'RESULT: PASS' : 'RESULT: FAIL');
    return report.passed;
  } finally {
    await disconnectDatabase();
  }
}

main()
  .then((passed) => {
    process.exitCode = passed ? 0 : 1;
  })
  .catch((err) => {
    if (err instanceof ConfigError) {
      print(err.message);
    } else {
      print(`FAILED: ${describeErrorSafely(err)}`);
      const hint = hintFor(err);
      if (hint) print(hint);
    }
    process.exitCode = 1;
  });
