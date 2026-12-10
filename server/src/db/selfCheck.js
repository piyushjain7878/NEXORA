// Database self-checks used by `npm run db:check` / `npm run db:check:write`, kept separate from
// the script so the exact same code is exercised by the developer tests against the in-memory
// replica set before it is ever pointed at Atlas.
import mongoose from 'mongoose';
import { inspectDeployment, serverVersion } from './connection.js';
import { withTransaction } from './transaction.js';

export const SCRATCH_COLLECTION_PREFIX = '_nexora_txcheck_';

/** Read-only: report what we are connected to. Writes nothing. */
export async function runPreflight(connection = mongoose.connection) {
  const deployment = await inspectDeployment(connection);
  return {
    databaseName: connection.db.databaseName,
    serverVersion: await serverVersion(connection),
    ...deployment,
  };
}

class IntentionalAbort extends Error {
  constructor() {
    super('Intentional abort (transaction rollback check)');
    this.name = 'IntentionalAbort';
  }
}

/**
 * Prove commit and rollback on a throwaway collection, then drop it.
 *
 *   1. create `<prefix><timestamp>` (refuse if it already exists)
 *   2. transaction A: insert { check: 'commit' }, commit
 *   3. transaction B: insert { check: 'abort' }, throw → rollback
 *   4. verify exactly one document remains and it is the committed one
 *   5. drop the collection (always, even on failure)
 *
 * @param {import('mongoose').Connection} [connection]
 * @param {{ collectionName?: string }} [options]
 */
export async function runTransactionProof(
  connection = mongoose.connection,
  { collectionName = `${SCRATCH_COLLECTION_PREFIX}${Date.now()}` } = {},
) {
  if (!collectionName.startsWith(SCRATCH_COLLECTION_PREFIX)) {
    throw new Error(`Scratch collection name must start with ${SCRATCH_COLLECTION_PREFIX}`);
  }

  const { db } = connection;
  const filter = { name: collectionName };
  const existing = await db.listCollections(filter, { nameOnly: true }).toArray();
  if (existing.length > 0) {
    throw new Error(`Refusing to run: collection ${collectionName} already exists`);
  }

  const report = {
    collectionName,
    committedInsertVisible: false,
    abortedInsertAbsent: false,
    rollbackObserved: false,
    collectionDropped: false,
    passed: false,
  };

  await db.createCollection(collectionName);
  const collection = db.collection(collectionName);
  try {
    await withTransaction(
      async (session) => {
        await collection.insertOne({ check: 'commit', at: new Date() }, { session });
      },
      { connection },
    );

    try {
      await withTransaction(
        async (session) => {
          await collection.insertOne({ check: 'abort', at: new Date() }, { session });
          throw new IntentionalAbort();
        },
        { connection },
      );
    } catch (err) {
      if (!(err instanceof IntentionalAbort)) throw err;
      report.rollbackObserved = true;
    }

    const docs = await collection.find({}, { projection: { _id: 0, check: 1 } }).toArray();
    report.committedInsertVisible = docs.some((d) => d.check === 'commit');
    report.abortedInsertAbsent = !docs.some((d) => d.check === 'abort');
    report.passed =
      report.rollbackObserved &&
      report.committedInsertVisible &&
      report.abortedInsertAbsent &&
      docs.length === 1;
  } finally {
    try {
      await collection.drop();
      report.collectionDropped = true;
    } catch {
      report.collectionDropped = false;
    }
  }

  report.passed = report.passed && report.collectionDropped;
  return report;
}
