# Roadmap

NEXORA is built in reviewed batches. Each batch is planned, approved by the project owner,
implemented, verified and reported before the next begins. The time budget is 72 hours from
receipt of the assessment; estimates assume roughly 55–60 working hours.

From Batch 1, every batch follows the same sequence: publish the API contract, the QA owner designs
scenarios independently, implement, run the developer and QA suites, and log the results in
[`qa-results.md`](qa-results.md).

## Batches

0. **Foundation** (est. 3.5 h). _Status: complete (verified 2026-12-10)._ Workspace and
   tooling, configuration, logging, errors and envelope, money library, database layer and
   transaction helper, developer test harness, independent QA harness, client scaffold,
   documentation.
1. **Identity and sessions** (est. 6 h). _Status: not started._ User model, Argon2id, access JWT
   plus rotating hashed refresh cookie with reuse detection, logout and logout-everywhere, RBAC,
   rate limiting and lockout, security audit log.
2. **Accounts and ledger core** (est. 6 h). _Status: not started._ Accounts, system accounts,
   journals and immutable ledger entries, balanced-posting invariant, deposits and withdrawals,
   object-level authorization.
3. **Transfers** (est. 6 h). _Status: not started._ Beneficiaries, internal transfers,
   idempotency keys, per-transaction and daily limits (IST day boundary), transaction lifecycle,
   concurrency tests.
4. **Integrity and risk** (est. 5 h). _Status: not started._ Reversals through compensating
   journals, rule-based risk scoring, reconciliation.
5. **MFA** (est. 3 h). _Status: not started._ TOTP, recovery codes, step-up for high-value
   transfers.
6. **Notifications and admin API** (est. 6 h). _Status: not started._ In-app notifications,
   authenticated Socket.IO, administrative operations, analytics aggregations.
7. **Frontend foundation and customer portal** (est. 10 h). _Status: not started._ Design system,
   authentication flows, dashboard, accounts, statements, beneficiaries, transfer confirmation,
   charts.
8. **Admin console** (est. 6 h). _Status: not started._ Operations dashboard, review queue,
   reconciliation, audit explorer, analytics.
9. **Hardening and submission** (est. 4 h). _Status: not started._ Security review, full QA
   regression run, seed data, final documentation, limitations, Code0 activity log.

## Cut-lines

If time runs short, these are reduced first, in this order:

1. Analytics depth (fewer charts).
2. Socket.IO real-time updates (fall back to polling).
3. MFA recovery codes.
4. Number of risk rules.

Never cut: the ledger, transfers, idempotency, concurrency control, role-based and object-level
authorization, and the QA process.

## Batch 0 completion checklist

- [x] Workspace, tooling and repository hygiene
- [x] Server configuration and core libraries
- [x] Express application skeleton and health endpoints
- [x] Database layer, test harness and Atlas check script
- [x] Independent QA harness and workflow
- [x] Client scaffold
- [x] Documentation set
- [x] Offline verification (lint, format, tests, QA, build) — 2026-12-10: all passed
- [x] Atlas verification — 2026-12-10: read-only check (replica set, MongoDB 8.0, transactions
      supported), write check PASS (scratch collection dropped), `npm run dev` started API and
      client
