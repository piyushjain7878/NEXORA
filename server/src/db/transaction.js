// The single entry point for atomic multi-document work. Every money-moving service uses it.
//
//   const result = await withTransaction(async (session) => {
//     await Account.updateOne({ ... }, { ... }, { session });
//     await LedgerEntry.create([{ ... }], { session });
//     return something;
//   });
//
// Guarantees and rules:
//   * All writes made with `session` commit together or not at all.
//   * Snapshot reads + majority writes: the work sees one consistent view and, once committed,
//     survives a primary failover.
//   * Transient errors (write conflicts between concurrent transactions, failovers) are retried
//     automatically by the driver, so `work` MAY RUN MORE THAN ONCE. It must not have side effects
//     outside the database — no emails, sockets or HTTP calls inside it. Do those after it returns.
//   * Every operation inside must pass `{ session }`, or it silently runs outside the transaction.
import mongoose from 'mongoose';

export const TRANSACTION_OPTIONS = Object.freeze({
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  readPreference: 'primary',
});

/**
 * @template T
 * @param {(session: import('mongoose').ClientSession) => Promise<T>} work
 * @param {{ connection?: import('mongoose').Connection }} [options]
 * @returns {Promise<T>} the value returned by `work` on the attempt that committed
 */
export async function withTransaction(work, { connection = mongoose.connection } = {}) {
  let result;
  // connection.transaction() wraps the driver's session.withTransaction() (commit, abort, retry)
  // and also resets Mongoose document state between retries.
  await connection.transaction(
    async (session) => {
      result = await work(session);
    },
    { ...TRANSACTION_OPTIONS },
  );
  return result;
}
