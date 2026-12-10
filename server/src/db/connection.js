// MongoDB connection management.
//
// NEXORA moves money with multi-document transactions, which MongoDB only supports on replica sets
// and sharded clusters. connectDatabase() therefore inspects the deployment right after connecting
// and refuses to continue on a standalone server, instead of failing later in the middle of a
// financial operation. MongoDB Atlas (every tier, including M0) is a replica set.
import mongoose from 'mongoose';
import { describeErrorSafely } from '../lib/redact.js';

// Query hardening, applied globally (ADR 0002 / docs/security.md):
//   strictQuery    — filter paths not in the schema are dropped rather than passed to MongoDB.
//   sanitizeFilter — query operators ($ne, $gt, $where…) inside filter values are neutralised by
//                    wrapping them in $eq, so user input can never become an operator. Code that
//                    genuinely needs an operator on user input must opt in explicitly with
//                    mongoose.trusted().
mongoose.set('strictQuery', true);
mongoose.set('sanitizeFilter', true);

export class DatabaseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DatabaseError';
  }
}

/**
 * Describe the connected deployment using the `hello` command (allowed on every Atlas tier).
 * @param {import('mongoose').Connection} [connection]
 */
export async function inspectDeployment(connection = mongoose.connection) {
  const hello = await connection.db.command({ hello: 1 });
  let kind = 'standalone';
  if (hello.setName) kind = 'replicaSet';
  else if (hello.msg === 'isdbgrid') kind = 'sharded';

  // Sessions are a prerequisite for transactions; logicalSessionTimeoutMinutes is reported only
  // when the deployment supports them.
  const supportsSessions = typeof hello.logicalSessionTimeoutMinutes === 'number';
  return {
    kind,
    replicaSetName: hello.setName ?? null,
    supportsTransactions: kind !== 'standalone' && supportsSessions,
  };
}

/** Best-effort server version; Atlas may restrict buildInfo on some tiers. */
export async function serverVersion(connection = mongoose.connection) {
  try {
    const info = await connection.db.command({ buildInfo: 1 });
    return typeof info.version === 'string' ? info.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Connect and verify transaction support. Errors never contain the connection string.
 * @param {{ uri: string, dbName: string }} mongo
 * @param {{ serverSelectionTimeoutMS?: number }} [options]
 */
export async function connectDatabase({ uri, dbName }, { serverSelectionTimeoutMS = 10_000 } = {}) {
  try {
    await mongoose.connect(uri, {
      dbName,
      appName: 'nexora-api',
      retryWrites: true,
      writeConcern: { w: 'majority' },
      serverSelectionTimeoutMS,
    });
  } catch (err) {
    await mongoose.disconnect().catch(() => {});
    throw new DatabaseError(`Could not connect to MongoDB: ${describeErrorSafely(err)}`);
  }

  const deployment = await inspectDeployment();
  if (!deployment.supportsTransactions) {
    await mongoose.disconnect();
    throw new DatabaseError(
      `MongoDB deployment is a ${deployment.kind} without transaction support. NEXORA requires ` +
        'a replica set or sharded cluster (MongoDB Atlas qualifies).',
    );
  }
  return deployment;
}

/**
 * Readiness check: connected and answering a ping.
 * @param {import('mongoose').Connection} [connection]
 */
export async function isDatabaseReady(connection = mongoose.connection) {
  if (connection.readyState !== mongoose.ConnectionStates.connected) return false;
  const reply = await connection.db.command({ ping: 1 });
  return reply.ok === 1;
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
}
