# Testing strategy

NEXORA has two test suites with different authors and different purposes. Keeping them apart is a
deliberate decision: see [ADR 0005](adr/0005-independent-qa.md).

## The two suites

### Developer tests (`server/tests/`, `npm test`)

- Written alongside the implementation by the AI coding agent doing the work (Code0 up to
  commit `fa75e3a`; Claude Code from Batch 1.A), and reviewed by the project owner.
- Prove that plumbing and units behave as designed: configuration, money arithmetic, error
  mapping, middleware, the database layer.
- **Not independent evidence.** They share the implementation's assumptions, so a misunderstood
  requirement could be reproduced in both.

### Independent QA (`server/qa/`, `npm run test:qa`)

- Scenarios designed by the project owner, or by a separate QA session that sees only the
  requirements and the reviewed API contract, never `server/src`.
- Black-box: tests reach the application only over HTTP, through `qa/support/`. ESLint fails if a
  QA test imports implementation code.
- No AI coding agent (Code0 or Claude Code) edits a QA expected result to make a test pass. Only
  the project owner can change one, and every change is logged. Every run is appended to
  [`qa-results.md`](qa-results.md), failures included.
- Details and the scenario template: [`server/qa/README.md`](../server/qa/README.md).

## Test infrastructure

- **Jest 30 with native ES modules** (run with `--experimental-vm-modules`). Because `jest.mock`
  does not work with ES modules, the code takes its dependencies as arguments
  (`createApp({ config, logger, readinessChecks })`) and tests pass their own.
- **Supertest** drives the Express app in-process, without opening a port.
- **In-memory MongoDB replica set** (`mongodb-memory-server`), started once per run by
  `server/tests/setup/globalSetup.js` and shared by both suites. It is a real `mongod` (version
  8.3.16, cached in `node_modules/.cache/mongodb-memory-server`), so transactions, indexes and
  write conflicts behave as they do on Atlas. Each test file that needs MongoDB uses its own
  database.
- **Atlas is unreachable from tests.** The setup overwrites `MONGODB_URI`, and the helpers refuse
  any address other than `127.0.0.1`.

## What the developer suite covers (updated 2026-12-13)

- **Server developer suite (`server/tests/`):** **21 suites, 422 tests**, covering unit, API, and integration scenarios:
  - Phase 0 & 1 foundations (`money`, `env`, `redact`, `logger`, `errors-response`, `auth-keys`, `password-policy`, `password-hasher`, `permissions`, `seed-admin-cli`, `app`, `database`, `database-guards`, `auth-models`, `audit`, `admin-bootstrap`).
  - Sprint A auth API (`auth-tokens-throttle.test.js`, `auth-flows.test.js`): concurrent login throttling leases, registration limits, disabled accounts, cookie/bearer isolation, refresh concurrency, step-up & unlock flows.
  - Sprint B financial core (`banking.test.js`): opening credit, accounts, double-entry ledger invariants, concurrent transfers, idempotency replay/mismatch/conflict, reversals, freeze/unfreeze, beneficiaries, and reconciliation.
  - Final hardening (`risk-rules.test.js`, `risk-notifications.test.js`): four risk rules in integer paise, transactional flag/notification writes, staff review queue, customer notification read states, and step-up checks.
- **Client unit suite (`client/src/**/*.test.js`):** **6 suites, 22 tests** (`money.test.js`, `session.test.js`, `format.test.js`).

- **Unit**
  - `money.test.js`: parsing (Western and Indian grouping, rejection of signs, exponents, third
    decimals, malformed grouping, non-strings), exactness where floats fail, the safe-integer
    boundary, formatting, round trips, overflow.
  - `env.test.js`: valid configuration, defaults, multiple origins, missing and invalid keys,
    and that rejected values never appear in error messages.
  - `redact.test.js`, `logger.test.js`: connection strings, credentials and Atlas hosts removed
    from text, log fields and nested error causes.
  - `errors-response.test.js`: error codes, statuses and the response envelope.
  - `auth-keys.test.js`: one independent key per purpose derived from `AUTH_SECRET`, keyed hashes.
  - `password-policy.test.js`: length in code points after NFKC, repeats, ascending runs, email
    local part, service name, the blocklist and its reduced forms, the submitted-password schema.
  - `password-hasher.test.js`: the Argon2id profile, salting, verification, dummy verification,
    and the concurrency limiter including fail-fast `503`.
  - `permissions.test.js`: the matrix equals contract section 6, and the step-up permissions.
    Deny by default: AUDITOR, unknown or differently cased roles, non-strings, prototype keys,
    unknown permissions and wildcards all get nothing. Returned lists are frozen, and public
    registration produces CUSTOMER.
  - `seed-admin-cli.test.js`: the terminal reader through fake streams: no echo for hidden
    input, raw mode restored, backspace, Ctrl-U, escape sequences, pasted lines, Ctrl-C and Ctrl-D,
    refusal without a terminal. The `seed:admin` flow:
    - refusal before any prompt once bootstrapped;
    - a policy failure reported before the confirmation;
    - mismatched passwords;
    - no write without an explicit `yes`;
    - the password never printed.
- **API** (`app.test.js`): health and readiness (including failing, throwing and hanging checks),
  request IDs, 404s, error mapping without leaks, malformed and oversized bodies, flat query
  parsing, strict validation (mass assignment), security headers, CORS and preflight.
- **Integration** (`database.test.js`, `database-guards.test.js`): transaction support detection,
  commit, rollback, rollback not covering session-less writes, 10 concurrent read-modify-write
  transactions with no lost updates, operator neutralisation, the `db:check` preflight and
  transaction proof (including refusal to touch an existing collection), refusal of a standalone
  server, and connection errors without credentials.
- **Integration, auth** (`auth-models.test.js`, `audit.test.js`): every auth collection and index,
  no TTL indexes, uniqueness (email, credential, token hash, session generation, admin bootstrap),
  strict schemas, the append-only security log, and audit events without secrets or raw IPs.
  The audit service without an IP-hash key records request-less events and refuses events that
  carry an IP.
- **Integration, admin bootstrap** (`admin-bootstrap.test.js`):
  - the full record set with production Argon2id;
  - email and NFKC password normalisation;
  - 14 invalid inputs that write nothing and leave the bootstrap available;
  - repeated runs refused without changes and audited without secrets;
  - five concurrent runs with exactly one winner;
  - an existing customer's email is never promoted;
  - rollback of every write when the audit event or the credential fails;
  - logs carry the user ID only.

## What the independent QA suite contains (updated 2026-12-13)

- A harness self-check (2 tests), written in Batch 0. It is not a QA scenario.
- **Phase 1 authentication:** 78 scenarios in five area specs (`server/qa/specs/auth-*.md`),
  approved and frozen on 2026-12-10. They are automated as 85 test definitions in
  `server/qa/tests/auth/`. Some definitions run once per input (`test.each`), so Jest reports
  **118** auth tests, or **120** including the self-check.
- **Observed result:** **120/120 tests pass** across all 6 files (`npm run test:qa`).
- **Known harness defect:** `brute-force.test.js` still reports a suite teardown error (`MongooseError: Connection operation buffering timed out after 10000ms` in `afterAll`) because its nested QA apps disconnect the shared Mongoose connection; every test inside the file passes, and fixing the QA harness stays with the QA owner (see [`qa-results.md`](qa-results.md), Runs 3–7).
- **Gap:** Independent QA scenarios have not yet been written for the Sprint B financial core endpoints (covered by developer integration tests and end-to-end checks).

## Test categories required by the brief

From Batch 1 each batch's QA scenarios are expected to cover:

- **Functional:** the documented happy paths.
- **Negative:** invalid input, missing fields, wrong types, unknown fields.
- **Edge cases:** boundaries (zero, maximum amounts, limits reached exactly), empty lists.
- **Security:** unauthenticated and wrong-role access, another customer's resources, injection
  payloads, token reuse.
- **Concurrency:** parallel transfers from one account, duplicate submissions with and without
  idempotency keys.
- **Regression:** every fixed defect gets a scenario that would have caught it.

## Client and end-to-end checks (added 2026-12-13)

- **Client unit tests** (`npm run test:client`, `node:test`, part of `npm test`): money parsing and
  formatting, and the session manager against a scripted fake API (refresh single-flight, Web
  Lock, 409 retry, lock/unlock, revocation, step-up wrong password, no browser storage).
- **Journey check** (`npm run verify:journeys`): the client's own API, session and money modules
  against a running demo stack through the Vite proxy (customer and admin journeys, edge cases,
  notifications, risk flags).
- **Browser check** (`npm run verify:browser`): headless Google Chrome over the DevTools protocol,
  no extra dependency; renders the production build or the dev server, clicks and types like a
  user, records console errors and API statuses, and saves the screenshots in
  `docs/screenshots/`.
- These are developer checks written by the same agent that wrote the client; they are not
  independent QA.

## Running

From the repository root:

```bash
npm test            # developer suite
npm run test:qa     # independent QA suite
npm run lint        # includes the QA import boundary
npm run format:check
npm run build       # client production build
```

The first run downloads the test-only `mongod` binary (about 100 MB) and needs network access.

## Not yet covered

- Client React component rendering tests (e.g. Testing Library) are not added; UI flows are exercised end-to-end by `npm run verify:browser` against headless Google Chrome.
- `server/src/server.js` (process startup and shutdown) and `server/scripts/check-db.js` are not
  exercised by the automated Jest suites. The code behind the script (`db/selfCheck.js`) is.
- Independent QA scenarios for the financial core (accounts, transfers, beneficiaries, admin banking) are not yet written.
- No continuous integration is configured.
