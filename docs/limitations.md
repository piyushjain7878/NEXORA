# Known limitations

An honest list of what NEXORA does not do, does not do yet, or does with a known trade-off. It is
updated whenever a batch lands.

## By design

- **Simulation only.** NEXORA does not process real money, connect to payment networks or hold any
  banking licence or certification. It must not be used with real personal or financial data.
- **One currency.** Only INR is supported. The data model stores a currency on every money record
  so more can be added, but conversion and multi-currency accounts are out of scope.
- **Single API process.** The design is a modular monolith ([ADR 0001](adr/0001-modular-monolith.md)).
  Running several API instances would need shared state for rate limiting (for example Redis),
  which is not introduced until it is needed.

## Current state (Batch 1 in progress, updated 2026-12-13)

- **Browser verification is automated, in one browser.** `npm run verify:browser` drives the real
  client in headless Google Chrome (desktop 1366×900 and mobile 390×844) and checks rendering,
  the console, both journeys, the lock screen, a 15-minute inactivity lock on a test-only clock,
  multi-tab refresh and sign-out. It has not been run in Firefox or Safari, on a physical phone,
  or with a screen reader, and it does not measure accessibility or performance.
- **The real 15-minute timer has not been waited out in real time**; the browser check advances
  a test-only clock inside the page instead.
- **Missing endpoints the client works around, and does not invent:**
  - No server-side filters on account statements (type, direction, date): history offers an
    account selector and pagination only.
  - No "sign out other sessions" endpoint: the security page revokes each other session with
    `DELETE /auth/sessions/:id`, one by one.
  - No single-customer admin endpoint: the customer overview is an expandable row of
    `GET /admin/customers`.
  - No list of recipients other than saved beneficiaries and the customer's own accounts:
    transfers to anyone else go through adding a beneficiary first.
- **The dashboard's recent activity is assembled in the browser** from page 1 of each account's
  statement, because there is no cross-account activity endpoint.
- **Admin dashboard counts come from `meta.totalItems`** of the list endpoints; there is no metrics
  endpoint.
- **Risk rules are simple and fixed.** Four rules with fixed thresholds (see
  [`api/banking.md`](api/banking.md#risk-flags-added-2026-12-13)); no device, location or
  behavioural signals, no machine learning, no per-customer limits. Flags never block a transfer.
- **Notifications are polled, not pushed** (every 30 s while the tab is visible). There is no
  Socket.IO channel, no email or SMS, and freeze/unfreeze notifications are written after the
  status change rather than in a transaction.
- **Registration limit affects demos.** The API accepts 10 registrations per IP per rolling hour
  (contract rule). Repeated demo runs from one machine hit it; restart `npm run demo` (fresh
  in-memory database) to reset it.
- **Financial core tested only by developer tests.** No independent QA scenarios exist yet for
  accounts, transfers or beneficiaries. Transactions are proven on the local in-memory replica
  set. On Atlas (2026-12-13): `db:check` and `db:check:write` passed, and the real app
  (`npm run dev`) passed the full browser check and a restart-persistence check. The Atlas cluster
  is a free shared tier: one run saw single reads take 4–9 s, against 100–250 ms normally.
- **Banking permissions are not listed by `GET /auth/me`.** The Phase 1 contract fixes that list
  (QA-AUTH-RBAC-007); they live in a separate matrix until the contract and its QA are updated.
- **Ledger immutability is enforced in the application only**, like the audit log: the Mongoose
  models refuse updates and deletes, but a database user with write access could bypass them.
- **Beneficiary lookup confirms that an account number exists** and shows a short payee name.
  Account numbers are 12 random digits and there is no per-user lookup limit (not built).
- **No transfer limits beyond ₹10,00,000 per transfer**, no daily limits and no step-up for
  customer transfers (not built). Risk rules flag transfers for review but never block them.
- **Reversal needs the payee's funds.** A reversal never overdraws; if the payee has spent the
  money it is refused, and a frozen payee account must be unfrozen first.
- **The coarse auth rate limiter is in memory, per process.** With several API instances, each
  counts separately. The brute-force throttle and registration limit are in MongoDB and shared.
- **A QA harness teardown defect.** In `server/qa/tests/auth/brute-force.test.js`, the nested QA
  apps close the shared database connection, so the file's final teardown times out. This error
  has been present since the first Batch 1 QA run, and the file will keep failing on it even when
  every scenario passes. Fixing it is the QA owner's decision.
- **`seed:admin` has been run once against the development Atlas database, by the owner.** Its
  automated tests use the in-memory replica set and simulated terminals.
- **The reserved AUDITOR role has no permissions** until it is introduced deliberately. The
  contract table's AUDITOR column describes that future role.
- **18 moderate advisories accepted in development dependencies** (audit of 2026-12-10, not
  re-run since; a fresh audit is part of Batch 9). `npm audit` reports 18
  moderate findings, all from `glob` and `minimatch` inside the Jest test runner's dependency
  tree. Production dependencies report none (`npm audit --omit=dev`), and the affected packages
  are not in the production tree or the client bundle. The fix npm offers (downgrading Jest with
  `npm audit fix --force`) was deliberately not applied. This is a managed risk, not an absence of
  risk: development tooling runs on the developer's machine with full permissions. Details,
  advisories, the decision and the conditions for revisiting it are in
  [`security.md`](security.md#dependency-audit).
- **No continuous integration.** Checks run only when someone runs them locally. (Git history
  exists: `main` is published; Batch 1 work is on a local feature branch.)

## Testing

- **QA independence is procedural.** The import boundary is enforced by ESLint. Who writes the
  scenarios, and the rule that no AI coding agent (Code0 or Claude Code) changes an expected result
  to make a test pass, are process rules, auditable through git history and
  [`qa-results.md`](qa-results.md).
- **A separate QA session is still an AI model.** Its independence comes from not seeing the
  implementation and from the owner's review.
- **QA runs in-process** against an in-memory database, not against a deployed environment.
- **Jest's ES module support is experimental.** It works reliably here, but relies on a Node.js
  flag and rules out module mocking.

## Operational

- **Development depends on Atlas being reachable**, including this machine's IP being in Atlas
  Network Access.
- **`verify:browser` exceeds the default coarse auth limit** (`AUTH_RATE_LIMIT_PER_MINUTE=60`): it
  signs several tabs in within seconds and gets 429. Run the API with a higher value given on the
  command line (for example `AUTH_RATE_LIMIT_PER_MINUTE=600 npm run dev`); `server/.env` is not
  overridden by it. Both scripts write test customers (`@example.com`) to the configured database.
- **`trust proxy` is off by default (`TRUST_PROXY=0`).** If the API is ever deployed behind a
  reverse proxy, set `TRUST_PROXY` to the exact number of proxy hops. Otherwise client IPs, and
  therefore the IP rate limits, will be wrong. Setting it too high lets clients spoof their IP
  with `X-Forwarded-For`.
- **No automatic cleanup of expired auth records.** There are no TTL indexes, because expiry
  follows the application clock (see `database.md`). Expired sessions, refresh-token records and
  throttle documents therefore stay in the database until a cleanup job is added.
- **The audit log is append-only at the application layer only.** The Mongoose model refuses
  updates and deletes. A database user with write access could still change `security_events`;
  a restricted database role would be needed to prevent that.
- **`AUTH_SECRET` is required by every entry point** that loads the configuration, including
  `npm run db:check`. Rotating it invalidates every session and device cookie.
- **Hot system account (from Batch 2).** Every deposit and withdrawal will touch the same system
  cash account, so those transactions conflict and are retried one after another. Acceptable at
  simulation scale; a high-volume design would shard or batch that account.
