# Claude Code activity log

A factual record of what Claude Code (Anthropic's AI coding agent) contributed to NEXORA, what the
project owner verified independently, and the outcome. It covers Claude Code only. Earlier work by
Code0 stays in [`code0-activity-log.md`](code0-activity-log.md) and is not reattributed here.
Entries are added as they happen and are not rewritten afterwards.

Claude Code follows the QA ownership rules in [`server/qa/README.md`](../server/qa/README.md) and
the 2026-12-12 amendment to [ADR 0005](adr/0005-independent-qa.md): it never changes a QA expected
result, test or support seam to make a failing test pass.

Fields:

- **Asked:** what the project owner requested.
- **Claude Code contributed:** what Claude Code produced or found.
- **Independently verified:** what the project owner checked themselves, and how. Left open until
  the owner has done it; Claude Code does not fill this in on the owner's behalf.
- **Outcome:** what happened as a result.

---

## Activity 1 — Repository audit before continuing Phase 1

- **Date:** 2026-12-12
- **Asked:** read the whole repository and audit it before any change: status, missing
  functionality, defects, correction order, dependency risks, batches and security concerns.
- **Claude Code contributed:**
  - Read every tracked file. Exceptions: `package-lock.json` (generated); the 99,840-line password
    list (checked by size and SHA-256 only, which matches `data/README.md`); `server/.env`, of
    which only key names were checked, never values.
  - Ran the existing checks without changing anything: lint and Prettier passed, the developer
    suite passed (13 suites, 262 tests), and the independent QA suite gave 2 passed and 118 failed
    of 120, every failure traced to missing Phase 1 code.
  - Reported defects D1–D7:
    - D1: `AUTH_SECRET` missing from the local configuration;
    - D2: the invalid-credentials default message differed from the contract;
    - D3: the admin bootstrap module is missing;
    - D4: the `seed:admin` script is missing;
    - D5: ROT-005 and ROT-006 wording contradicted the frozen tests;
    - D6: documentation statuses and test counts were stale;
    - D7: the README's secret command printed the secret.
  - Flagged implementation risks for Batch 1, for example: global `sanitizeFilter` also
    neutralises operators written in service code, so trusted operators need `mongoose.trusted()`;
    token expiry checks must read the injected clock, not real time.
  - Proposed Batch 1 steps 1.A–1.I.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** the owner approved Batch 1.A only.

## Activity 2 — Batch 1.A: housekeeping

- **Date:** 2026-12-12
- **Asked:** fix D2, D5, D6 and D7; create this log; extend the QA ownership rules to every AI
  coding agent. No authentication routes, no QA test or expected-result changes, no changes to
  `server/.env`, no push.
- **Claude Code contributed:**
  - **D2:** `AppError.invalidCredentials()` now defaults to the contract text
    `Email or password is incorrect.`
  - **D5:** ROT-005 and ROT-006 expected results now spell out the reuse response the frozen tests
    assert. This was a wording change only, logged in the spec, in `phase-1-auth.md` and in
    `qa-results.md`.
  - **D6:** brought the status lines and test counts up to date in the README, `roadmap.md` (plus
    a mapping of the five project phases onto batches 0–9), the `auth.md` status line,
    `limitations.md`, `testing-strategy.md` and `architecture.md`.
  - **D7:** the README now has a command that writes `AUTH_SECRET` straight into `server/.env`,
    never prints it, and refuses to replace an existing one. Tested only on a throwaway copy of
    `.env.example` in a temporary folder, which was deleted; the value was never displayed. The
    real `server/.env` was not touched.
  - **QA ownership:** the rules in `server/qa/README.md`, `testing-strategy.md` and
    `limitations.md` now bind every AI coding agent. ADR 0005 gained a dated amendment, with its
    original text kept.
  - Recorded the QA run honestly (`qa-results.md`, Run 2): 2 passed, 118 failed, the same as
    before the batch.
- **Not done (by instruction):** D1 is for the owner to run with the README command. D3 and D4
  are Batch 1.B.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** one local commit on `feature/phase-1-auth`, not pushed.

## Activity 3 — Batch 1.B: admin bootstrap and permissions

- **Date:** 2026-12-12
- **Recorded first:** the Batch 1.A commit of Activity 2 is `0799f31`. It is local only and the
  owner has approved it.
- **Asked:** implement `admin-bootstrap.js` and `npm run seed:admin`:
  - hidden password input, entered twice;
  - the existing Argon2id hasher and audit service;
  - no default credentials;
  - once only and atomic;
  - an explicit, deny-by-default CUSTOMER/ADMIN permission matrix, with no AUDITOR yet;
  - developer tests.

  No auth routes, and no changes to QA tests or expected results.

- **Claude Code contributed:**
  - `bootstrapAdmin()`:
    - validates first, with no database access, using the shared email and name rules and the
      existing password policy;
    - hashes outside the transaction;
    - writes the ADMIN user, credential, `system_bootstrap` marker and `admin_bootstrap` event in
      one transaction;
    - maps racing runs and an existing email to clear refusals;
    - records refused repeats as `blocked` events without personal data.
  - `npm run seed:admin`:
    - refuses without a terminal;
    - shows the target database;
    - reads the password twice in raw mode with no echo;
    - reports a policy problem before the confirmation;
    - writes only after an explicit `yes`.

    Terminal input is a small built-in module with no new dependency.

  - `permissions.js`: the frozen contract matrix, deny by default, and the step-up permissions.
    `PUBLIC_REGISTRATION_ROLE` is CUSTOMER.
  - Changed the audit service so the bootstrap works without `AUTH_SECRET`. It can now be created
    without an IP-hash key, and then refuses any event that carries an IP.
  - 83 new developer tests.
  - Found and reported a pre-existing teardown defect in the QA brute-force file, which Claude Code
    did not fix. Corrected its own earlier omission of it in `qa-results.md`.
- **Not done:**
  - `seed:admin` was not run against Atlas or the real `server/.env`.
  - `AUTH_SECRET` was not touched.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** one local commit on `feature/phase-1-auth`, not pushed.

## Activity 4 — Sprint A: authentication API

- **Date:** 2026-12-12
- **Recorded first:** the Batch 1.B commit of Activity 3 is `2968ccb`. It is local only and the
  owner has approved it.
- **Asked:** implement every Phase 1 auth endpoint from `docs/api/auth.md` in one sprint, test
  continuously, and stop at the milestone with a report.
- **Claude Code contributed:**
  - `tokens.js`, `cookies.js`: access JWTs, refresh tokens (stored as hashes), signed device
    cookies, cookie flags.
  - `throttle.js`: keys A, B and C with decay and leases; registration limit; coarse limiter.
  - `session.rules.js`, `auth.service.js`: register, login, refresh rotation with grace and reuse
    detection, logout, logout-all, lock, unlock, activity, step-up, password change, sessions.
  - `auth.middleware.js`, `auth.routes.js`, `admin.routes.js`, `auth.context.js`: Origin and CSRF
    checks, bearer authentication, deny-by-default authorization, the admin endpoints, wiring in
    `createApp`, and the hasher warm-up at startup.
  - Request schemas for login, unlock, step-up, password change and the admin endpoints.
  - 19 new developer tests (unit and integration).
- **Not done:** no frontend page uses the API yet. `AUTH_SECRET` was not touched. The QA harness
  teardown defect is still reported, not fixed.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** one local commit on `feature/phase-1-auth`, not pushed.

## Activity 5 — Sprint B: financial core

- **Date:** 2026-12-12
- **Recorded first:** the Sprint A commit of Activity 4 is `8059017`. It is local only; the owner
  accepted it subject to final review.
- **Asked:** accounts, double-entry ledger, transfers with idempotency and concurrency protection,
  history and beneficiaries, with developer tests of the financial invariants.
- **Claude Code contributed:**
  - Models: `accounts`, `journals`, `ledger_entries` (append-only), `beneficiaries`,
    `idempotency_keys`, with indexes created at startup.
  - `ledger.service.js`: balanced two-line journals posted inside the caller's transaction, with
    an atomic no-overdraft debit, and a reconciliation report.
  - Idempotency: claim, execute and complete in one transaction; replay and mismatch handling.
  - Accounts, transfers, beneficiaries, and admin customers, transactions, reconciliation, freeze,
    deposit and reversal endpoints; a separate banking permission matrix.
  - 39 new developer tests, including concurrent transfers, racing duplicate keys and rollback.
- **Not done:** `npm run db:check` against Atlas (needs the owner's confirmation and
  `AUTH_SECRET`). No frontend yet.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** one local commit on `feature/phase-1-auth`, not pushed.

## Activity 6 — Sprint C: web portals and end-to-end integration

- **Date:** 2026-12-13
- **Recorded first:** the Sprint B commit of Activity 5 is `24c0122`, local only.
- **Asked:** a professional customer portal and operations console wired to the real API, with
  in-memory tokens, refresh handling, lock screen, step-up, idempotent transfers and verified
  journeys.
- **Claude Code contributed:**
  - Client foundation: session manager (`lib/session.js`), money parsing and formatting in integer
    paise with BigInt (`lib/money.js`), API helper additions, UI kit, app shell, role guards, lock
    screen, data hooks; 17 client unit tests.
  - Customer portal: dashboard, accounts and statements, payees, transfers, history, security
    settings. Operations console: overview, customers, transaction monitor, reconciliation,
    security events, with a step-up dialog for protected actions.
  - `npm run demo` (in-memory demo API) and `npm run verify:journeys` (49 end-to-end checks).
- **Defect caught by a client test:** after unlocking, loading the profile was refused as
  "locked" because the state had not yet changed; fixed in the session manager.
- **Not done:** no browser click-through (no browser tools were available in this session); no
  component tests. Missing endpoints are listed in `limitations.md`, not invented.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** local commits on `feature/phase-1-auth`, not pushed.

## Activity 7 — Final hardening and assessment preparation

- **Date:** 2026-12-13
- **Recorded first:** the Sprint C commits of Activity 6 are `6e4e870`, `3048f4f` and `e61fe6d`,
  local only.
- **Asked:** browser verification, a security and configuration review, small safe assessment
  gaps (risk flags, notifications), full verification, submission documentation.
- **Claude Code contributed:**
  - `npm run verify:browser`: drives the real app in headless Google Chrome over the DevTools
    protocol (no new dependency), with a test-only clock for the inactivity lock; screenshots in
    `docs/screenshots/`.
  - **Defect D1 found by the browser check and fixed:** a wrong step-up password was retried after
    a refresh, then ended the session, doubling the server's failure count. Regression test added.
  - Smaller defects found in the browser and fixed: missing favicon, misleading lock-screen
    wording, a notification badge that stayed stale, cramped admin transaction table, a plural,
    rate-limit waits shown in seconds.
  - Security review: no secrets or demo passwords tracked; live probes of CORS, Origin and
    client-header checks and cookie flags; step-up tests added for status change and reversal.
  - Risk flags (four explainable rules, reason codes, review queue) and in-app notifications,
    both written inside the money transaction; 16 new developer tests.
  - Documentation: README (local demo, screenshots), demo script, API, architecture, security,
    limitations, testing strategy, roadmap; root-cause analysis of the QA teardown defect.
- **Not done:** the Atlas transaction check (needs the owner's approval of the database); no
  Firefox/Safari, physical device or screen-reader testing; the QA teardown defect is left to its
  owner.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** local commits on `feature/phase-1-auth`, not pushed.

## Activity 8 — Atlas re-check

- **Date:** 2026-12-13
- **Recorded first:** the owner pushed `feature/phase-1-auth` and merged it into `main` as pull
  request #1 (15 commits, up to `bdb943c`).
- **Asked:** run the read-only Atlas transaction capability check; then, with the owner's
  approval and the database name kept as configured, the write proof and every local check.
- **Claude Code contributed:** ran `npm run db:check` once the owner had configured
  `server/.env` (Claude Code did not read, write or print that file). The first runs failed on a
  missing `AUTH_SECRET`, then the Atlas IP allow-list, then the database user's password; the
  owner fixed each. Result: connected, replica set, MongoDB 8.0, transactions supported, no data
  written. `db:check:write` then passed: rollback observed, committed insert kept, aborted insert
  absent, scratch collection dropped.
- **Re-run locally on the same code:** lint, format:check and build pass; `npm test` 419/419
  server and 18/18 client; `npm run test:qa` 120/120 tests with the known brute-force teardown
  failure; `verify:journeys` 56/56; `verify:browser` 61/61 (its refreshed screenshots were
  discarded in favour of the committed set).
- **Not done:** `seed:admin` and the banking API have not been run against Atlas.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** documentation update, one local commit, not pushed.

## Activity 9 — The real application against Atlas

- **Date:** 2026-12-13
- **Asked:** bootstrap the admin, run the real app on Atlas, browser journeys, a restart
  persistence check, access boundaries, and the full local suite.
- **Owner did:** ran `npm run seed:admin` (it refuses to run without an interactive terminal, so
  Claude Code could not) and supplied the admin sign-in for the browser runs. `server/.env` was not
  read or changed.
- **Claude Code contributed:**
  - Stopped the in-memory demo; started `npm run dev`. Health checks reported the database up,
    directly and through the client proxy.
  - `verify:browser` against Atlas. Run 1: 59/61; both failures traced from the server log and a
    replay. (1) Two single reads took 4.1 s and 8.9 s on the free Atlas tier, beyond the script's
    10 s wait for History; the same request otherwise took about 250 ms. (2) A script race: it
    waited for "NEW_PAYEE", which the rules legend always shows, then read the table before it
    loaded. Script fixed (waits for the flag row; 30 s for History); no app change. Run 2 stopped
    on 429 from the default 60/min coarse auth limit. Run 3, with
    `AUTH_RATE_LIMIT_PER_MINUTE=600` given on the command line: 61/61.
  - Persistence: an API snapshot (customers, balances, every movement, journal count,
    reconciliation) before a full stop, and again after `npm run dev` restarted with normal
    settings: identical. Then a browser check on the restarted app: customer balance and full
    history, admin customer list and balanced reconciliation, route and API boundaries (401
    without a token, 403 for a customer on admin APIs, 404 for another customer's statement):
    13/13.
  - Final local suite: lint, format:check and build pass; `npm test` 419/419 server and 18/18
    client; `npm run test:qa` 120/120 tests with the known brute-force teardown failure.
- **Not done:** no Atlas load or failover testing; the test data written by the runs (six
  `@example.com` customers and their journals) remains in the development database.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** one local commit, not pushed.
