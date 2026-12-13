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

## Financial, risk and notification collections (Sprint B & hardening)

Implemented in `server/src/modules/`:

- **accounts** (`accounts/account.model.js`): `accountNumber` (12 random digits), `kind` (`customer` | `system`), `ownerUserId`, `ownerSlot` (`1..3`, unique per customer via partial index), `systemCode` (unique `"funding"`), `type`, `status` (`active` | `frozen` | `closed`), `currency` (`INR`), cached `balancePaise`, `holdPaise`, `version`. The cached balance is updated only by `ledger.service.js` inside the same transaction as the ledger entries that justify it.
- **journals** (`ledger/ledger.models.js`): one per financial event (`opening_credit`, `deposit`, `transfer`, `reversal`), with unique `reference` (`NXT...`), `amountPaise`, `fromAccountId`, `toAccountId`, `initiatedByUserId`, `reversalOfJournalId` (unique partial index allowing at most one reversal per journal), `lineCount`, `postedAt`. Append-only in Mongoose.
- **ledger_entries** (`ledger/ledger.models.js`): immutable double-entry lines (`journalId`, `lineNo`, `accountId`, `side`: `debit` | `credit`, `amountPaise`, `currency`, `balanceAfterPaise`, `counterpartyAccountId`, `postedAt`). Indexes on `(accountId, postedAt desc, _id desc)` for statements and unique `(journalId, lineNo)`. Append-only in Mongoose.
- **idempotency_keys** (`idempotency/idempotencyKey.model.js`): `_id` (`<userId>:<sha256(key)>`), `userId`, `fingerprint`, `status` (`processing` | `completed`), `leaseId`, `leaseUntil`, stored `responseStatus` / `responseBody` / `responseError`, `expiresAt` (24-hour TTL index `ttl_expiry`).
- **beneficiaries** (`beneficiaries/beneficiary.model.js`): `ownerUserId`, `accountId`, `nickname`. Unique index on `(ownerUserId, accountId)`; index on `(ownerUserId, createdAt desc)`.
- **risk_flags** (`risk/riskFlag.model.js`): `journalId` (unique index `uniq_journal`), `reference`, `accountId`, `userId`, `amountPaise`, `score`, `level` (`low` | `medium` | `high`), `reasons` (`[{ code, message }]`), `status` (`open` | `reviewed`), `reviewedByUserId`, `reviewedAt`, `reviewNote`, `createdAt`. Index on `(status, createdAt desc)`.
- **notifications** (`notifications/notification.model.js`): `userId`, `type`, `accountId`, `accountNumberMasked`, `journalId`, `reference`, `amountPaise`, `counterpartyName`, `readAt`, `createdAt`. Indexes on `(userId, createdAt desc)` and `(userId, readAt)`.

System accounts (such as the `funding` account that balances opening credits and simulated deposits) are ordinary `accounts` documents with `kind: 'system'`, so every money movement is double-entry and all account balances always sum to zero.
