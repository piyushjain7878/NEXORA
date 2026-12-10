# ADR 0002 — MongoDB Atlas and multi-document transactions

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** project owner (use the existing Atlas cluster; in-memory replica set for tests)

## Context

Every financial operation writes several documents that must change together: account balances,
ledger entries, the transaction record and its idempotency key. MongoDB guarantees atomicity across
documents only inside a multi-document transaction, and transactions are only available on replica
sets and sharded clusters, not on a standalone server. No MongoDB or Docker is installed on the
development machine, and none is to be installed.

## Decision

- **Development** uses the project owner's existing MongoDB Atlas cluster. Every Atlas tier,
  including the free M0, is a replica set. The connection string lives only in `server/.env`
  (gitignored).
- **Automated tests** use `mongodb-memory-server`'s `MongoMemoryReplSet`: a single-member replica
  set started per test run. Its test-only `mongod` binary is cached in `node_modules/.cache`.
  The test setup overwrites `MONGODB_URI` unconditionally, and test helpers refuse any address that
  is not the local in-memory server, so tests can never reach Atlas.
- **Startup check.** After connecting, the server runs `hello` and refuses to start unless the
  deployment is a replica set or sharded cluster with sessions.
- **One transaction helper.** All atomic work goes through `withTransaction()`
  (`server/src/db/transaction.js`): snapshot read concern, majority write concern, primary reads,
  automatic retry of transient errors.
- **Query hardening.** `strictQuery` and `sanitizeFilter` are set globally.
- **Atlas safety procedure.** `npm run db:check` is read-only. `npm run db:check:write` proves
  commit and rollback in a uniquely named scratch collection that it refuses to reuse and always
  drops. Both run only after the owner confirms `server/.env` and the target database.

## Consequences

- Atomicity across documents is available everywhere the code runs, including tests, so the
  concurrency and rollback behaviour that matters most is actually tested.
- Because the driver retries transactions, transaction bodies may run more than once; they must
  have no side effects outside the database (notifications are sent after commit).
- Every operation in a transaction must pass the session, or it silently runs outside it. A
  developer test documents this rule.
- Writes use majority acknowledgement, which is slower than `w: 1` but survives a primary failover.
- Development depends on network access to Atlas (and the machine's IP in Atlas Network Access).
