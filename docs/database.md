# Database design

## Current state (end of Batch 0)

No application collections exist yet. Batch 0 provides the database foundation:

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

## Planned collections

This is the intended shape, to be specified in each batch's plan and contract. It is a plan, not a
description of existing code.

- **users** (Batch 1): identity, Argon2id password hash, role, status, lockout counters, MFA
  settings. Unique index on normalised email.
- **sessions** (Batch 1): one per refresh-token family; stores only a hash of the current refresh
  token, rotation counter, expiry, revocation reason. Indexes on user and expiry (TTL).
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
- **audit_logs** (Batch 1 onward): append-only security and administrative events with actor,
  action, target, request ID and timestamp.
- **notifications** (Batch 6): per-user in-app notifications with read state.

System accounts (for example the cash/settlement account that balances deposits and withdrawals)
are ordinary accounts flagged as system-owned, so every money movement is double-entry.
