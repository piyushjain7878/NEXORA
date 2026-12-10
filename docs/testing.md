# Testing strategy

NEXORA has two test suites with different authors and different purposes. Keeping them apart is a
deliberate decision: see [ADR 0005](adr/0005-independent-qa.md).

## The two suites

### Developer tests (`server/tests/`, `npm test`)

- Written by Code0 alongside the implementation.
- Prove that plumbing and units behave as designed: configuration, money arithmetic, error
  mapping, middleware, the database layer.
- **Not independent evidence.** They share the implementation's assumptions, so a misunderstood
  requirement could be reproduced in both.

### Independent QA (`server/qa/`, `npm run test:qa`)

- Scenarios designed by the project owner, or by a separate QA session that sees only the
  requirements and the reviewed API contract, never `server/src`.
- Black-box: tests reach the application only over HTTP, through `qa/support/`. ESLint fails if a
  QA test imports implementation code.
- Code0 never edits a QA expected result. Every run is appended to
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

## What the developer suite covers (end of Batch 0)

8 suites, 153 tests.

- **Unit**
  - `money.test.js`: parsing (Western and Indian grouping, rejection of signs, exponents, third
    decimals, malformed grouping, non-strings), exactness where floats fail, the safe-integer
    boundary, formatting, round trips, overflow.
  - `env.test.js`: valid configuration, defaults, multiple origins, missing and invalid keys,
    and that rejected values never appear in error messages.
  - `redact.test.js`, `logger.test.js`: connection strings, credentials and Atlas hosts removed
    from text, log fields and nested error causes.
  - `errors-response.test.js`: error codes, statuses and the response envelope.
- **API** (`app.test.js`): health and readiness (including failing, throwing and hanging checks),
  request IDs, 404s, error mapping without leaks, malformed and oversized bodies, flat query
  parsing, strict validation (mass assignment), security headers, CORS and preflight.
- **Integration** (`database.test.js`, `database-guards.test.js`): transaction support detection,
  commit, rollback, rollback not covering session-less writes, 10 concurrent read-modify-write
  transactions with no lost updates, operator neutralisation, the `db:check` preflight and
  transaction proof (including refusal to touch an existing collection), refusal of a standalone
  server, and connection errors without credentials.

The independent QA suite currently contains only a harness self-check (2 tests), which is not a
QA scenario. Independent scenarios begin with Batch 1.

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

- The client has no automated tests yet. A client test runner is planned with the design system
  (Batch 7).
- `server/src/server.js` (process startup and shutdown) and `server/scripts/check-db.js` are not
  exercised by the automated suites. The code behind the script (`db/selfCheck.js`) is.
- No continuous integration is configured.
