# Database design

## Foundation (Batch 0)

Batch 0 provides the database foundation:

- **Deployment:** MongoDB Atlas (replica set) for development; a single-member in-memory replica
  set for tests. The server refuses to start on a deployment without transaction support. See
  [ADR 0002](adr/0002-atlas-and-transactions.md).
- **Connection:** majority write concern, retryable writes, 10-second server selection timeout,
  database name from `MONGODB_DB_NAME`.
- **Transactions:** `withTransaction()` with snapshot read concern, majority write concern and
  primary reads; transient errors are retried automatically.
- **Query hardening:** `strictQuery` (unknown filter paths dropped) and `sanitizeFilter` (operators
  in user-supplied values neutralised; a `{ $ne: ... }` object on a string field is rejected as a
  cast error). Code that genuinely needs an operator on user input must opt in with
  `mongoose.trusted()`, which is a review flag.
- **Scratch data:** `npm run db:check:write` creates and drops one collection named
  `_nexora_txcheck_<timestamp>`. The `_nexora_txcheck_` prefix is reserved for this purpose.

## Design rules for every collection

- Money fields are integer paise with a `currency` field (`'INR'`). See
  [ADR 0003](adr/0003-money-integer-paise.md).
- Every query that serves a customer filters by the owner (for example `{ _id, ownerId }`), so a
  guessed ID cannot read another customer's data.
- Indexes are declared in the schema next to the queries that need them, and each is justified in
  this document when added.
- Posted financial records are never updated or deleted. Corrections are new records.
- Timestamps (`createdAt`, `updatedAt`) are stored in UTC.

## Auth collections (Phase 1)

Defined in `server/src/modules/auth/models/`. The server creates every collection and index at
startup (`ensureAuthIndexes()`), before it serves a request. Every schema uses `strict: 'throw'`,
so a write containing an unknown field fails rather than being silently dropped. Timestamps come
from the injected clock (`lib/clock.js`), not from the database.

- **users:** `email`, `emailNormalized`, `fullName`, `role` (CUSTOMER, ADMIN or the reserved
  AUDITOR), `status`.
  - Unique index on `emailNormalized` (one account per email).
  - Index on `role` (admin counts).
- **user_credentials:** `userId`, `passwordHash` (Argon2id PHC string, `select: false`),
  `passwordChangedAt`.
  - Unique index on `userId`.
  - Kept apart from `users`, so no user query can load a hash by accident.
- **auth_sessions:** `_id` is a random UUID. It also holds the expiry times, the lock, the
  revocation, the generation counter (`currentGeneration`), the single-use step-up grant
  (`stepUpValidUntil`) and the per-session failure counter for step-up and unlock.
  - Index on `(userId, createdAt desc)`, which serves session listing and revoke-all.
- **refresh_tokens:** `tokenHash` (SHA-256 hex, never the token), `sessionId`, `generation`,
  `issuedAt`, `rotatedAt`.
  - Unique index on `tokenHash`.
  - Unique index on `(sessionId, generation)`. The database itself therefore refuses a second
    successor token.
- **auth_throttles:** `_id` is `<scope>:<HMAC-SHA256>` of the email, the device or the IP, so no
  email or IP is stored in clear. Each document holds the failure count, the last failure, the
  registration hits and a short lease that serialises concurrent attempts.
- **security_events:** the append-only audit log.
  - Indexes on `at`, `(type, at)`, `(userId, at)` and `(sessionId, at)`. They serve the admin
    filters and per-session evidence.
  - Every Mongoose update and delete path on the model throws.
- **system_bootstrap:** at most one document, `_id: "admin"`. The unique `_id` makes a second admin
  bootstrap fail, even when two runs race.

**No TTL indexes.** Expiry rules read the injected clock, and a TTL monitor that deletes on real
time could remove documents that the application still treats as live. The trade-off is that
expired sessions, tokens and throttle records are kept until a cleanup job exists (see
[`limitations.md`](limitations.md)).

## Planned collections

This is the intended shape, to be specified in each batch's plan and contract. It is a plan, not a
description of existing code.

- **accounts** (Batch 2): owner, account number, type, status, `currency`, cached `balancePaise`,
  version. Unique account number; index on owner. The cached balance is updated only inside the
  same transaction as the ledger entries that justify it.
- **journals** (Batch 2): one per financial event (deposit, withdrawal, transfer, reversal), with
  lifecycle status, references to the original journal for reversals, and the initiating user.
- **ledger_entries** (Batch 2): immutable double-entry lines (journal, account, debit or credit,
  `amountPaise`, `currency`). Every posted journal's debits equal its credits. Indexes on account
  plus time (statements) and on journal.
- **idempotency_keys** (Batch 3): user, key, request fingerprint, status, stored response, expiry.
  Unique index on `(userId, key)`; TTL index on expiry.
- **beneficiaries** (Batch 3): owner and payee account reference; unique per owner and payee.
- **audit_logs** (Batch 2 onward): append-only administrative and financial events with actor,
  action, target, request ID and timestamp. Security events already have their own
  `security_events` collection (Phase 1).
- **notifications** (Batch 6): per-user in-app notifications with read state.

System accounts (for example the cash/settlement account that balances deposits and withdrawals)
are ordinary accounts flagged as system-owned, so every money movement is double-entry.
