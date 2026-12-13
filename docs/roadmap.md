# Roadmap

NEXORA is built in reviewed batches. Each batch is planned, approved by the project owner,
implemented, verified and reported before the next begins. The time budget is 72 hours from
receipt of the assessment; estimates assume roughly 55–60 working hours.

From Batch 1, every batch follows the same sequence: publish the API contract, the QA owner designs
scenarios independently, implement, run the developer and QA suites, and log the results in
[`qa-results.md`](qa-results.md).

## Batches (original plan vs. current delivered state)

Initial planning divided work into Batches 0–9; from Sprint A onwards, delivery was consolidated into reviewed sprints on `feature/phase-1-auth` (detailed under [Batch 1 progress](#batch-1-progress)):

0. **Foundation** (est. 3.5 h). _Status: complete (verified 2026-12-10)._ Workspace and
   tooling, configuration, logging, errors and envelope, money library, database layer and
   transaction helper, developer test harness, independent QA harness, client scaffold,
   documentation.
1. **Identity and sessions** (est. 6 h). _Status: complete (Sprint A, 2026-12-12)._
   User model, Argon2id, access JWT plus rotating hashed refresh cookie with reuse detection,
   logout and logout-everywhere, RBAC, rate limiting and lockout, security audit log.
2. **Accounts and ledger core** (est. 6 h). _Status: complete for savings accounts, opening credit, deposits & double-entry ledger (Sprint B, 2026-12-12); withdrawals not in scope._
3. **Transfers** (est. 6 h). _Status: complete for internal transfers, beneficiaries, idempotency keys & concurrency tests (Sprint B, 2026-12-12); daily IST limits not built._
4. **Integrity and risk** (est. 5 h). _Status: complete (Sprint B + final hardening, 2026-12-12–13)._ Compensating reversals, reconciliation, and 4 rule-based risk flags with staff review queue.
5. **MFA** (est. 3 h). _Status: deferred (not built; password-based step-up is used)._
6. **Notifications and admin API** (est. 6 h). _Status: complete with polling (2026-12-13); Socket.IO push & analytics aggregations not built._
7. **Frontend foundation and customer portal** (est. 10 h). _Status: complete (Sprint C, 2026-12-13)._ Design system, authentication flows, dashboard, accounts, statements, beneficiaries, transfer confirmation.
8. **Admin console** (est. 6 h). _Status: complete (Sprint C + final hardening, 2026-12-13)._ Operations dashboard, customer management, transaction monitor, risk review queue, reconciliation, security events.
9. **Hardening and submission** (est. 4 h). _Status: complete / ongoing assessment polish (2026-12-13)._ Security review, Atlas verification, browser checks, safe refactoring, and documentation.

## Mapping to the project phases

The owner also tracks the work as five phases. The numbered batches above stay the unit of
planning, review and reporting; this table only cross-references them.

| Phase | Scope                                                                                                                                                                                                          | Batches                                                                                                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Configuration and infrastructure verification, authentication, sessions, refresh rotation, RBAC, failed-login protection, CSRF and cookie security, step-up, audit events, frontend authentication integration | 0 (foundation, complete); 1; the authentication flows of 7, brought forward as step 1.I                                            |
| 2     | Accounts, double-entry ledger, transaction engine, idempotency, concurrency protection, reconciliation                                                                                                         | 2; 3 (transfers, idempotency, concurrency); the reconciliation part of 4                                                           |
| 3     | Beneficiaries, risk evaluation, transaction operations, notifications, administrative console                                                                                                                  | 3 (beneficiaries); 4 (risk scoring, reversals); 5 (MFA); 6 (notifications and the admin API that the console uses)                 |
| 4     | Complete customer and operations UI, independent QA, security hardening, regression testing                                                                                                                    | 7; 8; the review and regression parts of 9                                                                                         |
| 5     | Deployment, GitHub documentation, demonstration, final submission                                                                                                                                              | the documentation and submission parts of 9. **Deployment is not yet planned in any batch** and needs its own plan before Phase 5. |

## Batch 1 progress

Batch 1 is delivered in small reviewed steps, each its own commit.

- **Done** (contract and QA, commits `bea761d`, `1f4b696`, `e6cd459`): the API contract
  [`api/auth.md`](api/auth.md), ADR 0006, and 78 independent QA scenarios, approved and frozen.
- **Done** (foundations, commits `e3699d6`, `fa75e3a`): configuration, injected clock, error
  codes, the seven auth data models and indexes, key derivation, password policy with the offline
  blocklist, Argon2id hasher with a concurrency limit, and the audit service, with developer tests.
- **Done, 1.A — housekeeping** (commit `0799f31`): contract text for the invalid-credentials
  message, ROT-005/006 wording, stale documentation, a secret-setup command that never prints the
  secret, the Claude Code activity log, and QA ownership rules for every AI coding agent.
- **Done, 1.B — admin bootstrap and permissions:** the one-time, transactional admin bootstrap
  behind `npm run seed:admin` (interactive, hidden password entered twice), and the deny-by-default
  CUSTOMER/ADMIN permission matrix. No route uses either yet.
- **Done, Sprint A (former 1.C–1.G) — authentication API:** access tokens, refresh cookies with
  rotation, grace window and reuse detection, Origin and CSRF checks, register, login, bearer
  middleware, `/auth/me`, logout, logout-all, sessions list and revoke, lock, unlock, activity,
  step-up, password change, brute-force throttling (keys A, B, C with leases), registration limit,
  coarse limiter, deny-by-default authorization, and the two admin endpoints. All 120 independent
  QA tests pass (see [`qa-results.md`](qa-results.md), Run 4).
- **Done, Sprint B — financial core:** accounts, double-entry append-only ledger with
  reconciliation, idempotent internal transfers with atomic no-overdraft debits, statements,
  beneficiaries, and admin customers, transaction monitor, freeze, deposit and reversal
  ([`api/banking.md`](api/banking.md)).
- **Done, Sprint C — web portals:** sign-in, registration, lock screen and session handling
  (in-memory access token, cookie refresh, single-flight with Web Locks, one 409 retry,
  cross-tab sync, 15-minute inactivity lock); customer dashboard, accounts and statements,
  payees, transfers with per-attempt idempotency keys, history and security settings; operations
  overview, customers with freeze and deposit, transaction monitor with reversal, reconciliation
  and the security-event log, with step-up for protected actions. Verified by
  `npm run verify:journeys` and, from 2026-12-13, in headless Chrome by `npm run verify:browser`.
- **Done, final hardening (2026-12-13):** browser verification, security and configuration
  review, a client defect fix (step-up wrong password), basic transfer risk flags with reason
  codes and a staff review queue, and in-app customer notifications.
- **Not built:** MFA, a push channel for notifications, operations metrics endpoint, transfer
  limits beyond the per-transfer maximum (see [`limitations.md`](limitations.md)).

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
- [x] Atlas re-check after the banking code — 2026-12-13: `db:check` (replica set, MongoDB 8.0,
      transactions supported) and `db:check:write` PASS (scratch collection dropped)
- [x] Real app on Atlas — 2026-12-13: owner ran `seed:admin`; `npm run dev` passed
      `verify:browser` 61/61; after a full stop and restart, balances, movements, customers and
      reconciliation were unchanged and visible in the UI (13/13 checks, access boundaries included)
