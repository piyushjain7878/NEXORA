# NEXORA

**Digital banking and financial transaction management — an educational MERN simulation.**

> **Disclaimer.** NEXORA is a software-engineering technical assessment project. It simulates
> digital banking workflows for learning and demonstration only. It does not process real money,
> connect to any payment network, or hold any banking licence or certification. Do not enter real
> personal or financial data.

---

## Problem Statement

Educational and prototype banking apps often store balances as floating-point floats, mutate a
single `balance` column without an audit trail, and trust client-side checks for transfers and
sessions. That breaks under rounding errors, double-submitted requests, concurrent debits, or token
theft.

**NEXORA** solves these core engineering problems in a single, understandable MERN application:

- Eliminating floating-point drift by representing all INR amounts strictly as **integer paise**.
- Making every balance change accountable through a **balanced double-entry ledger** and live
  **reconciliation**.
- Guaranteeing **no partial transfers**, **no overdrafts under concurrency**, and **no duplicate
  charges on retries** via MongoDB multi-document transactions, conditional debits, and
  lease-protected idempotency keys.
- Hardening authentication and sessions with **in-memory access tokens**, **rotating HttpOnly refresh
  cookies with reuse detection**, **brute-force cooldowns**, **deny-by-default RBAC**, and
  **single-use step-up verification**.

---

## Features & Functionality

### Customer Banking Portal (`/app`)

- **Registration & Sign-In:** Public customer registration (`202` uniform response) with NIST-style
  passphrase validation and offline NCSC top-100k blocklist.
- **Accounts & Balances:** Open up to 3 savings accounts; first account receives a simulated opening
  credit (default ₹10,000.00, configurable via `SIMULATION_OPENING_CREDIT_PAISE`).
- **Statements & History:** Paginated account statements with running `balanceAfterPaise`,
  counterparty display names, and masked account numbers (`••••1234`).
- **Payees (Beneficiaries):** Save up to 50 external NEXORA customer accounts by 12-digit account
  number (masked and shortened display), rename, or remove.
- **Internal Transfers:** Review-and-confirm transfers to saved payees or between own accounts,
  protected by per-attempt `Idempotency-Key` headers and safe network-failure retries.
- **In-App Notifications:** Polled every 30 s while visible for transfers, deposits, reversals, and
  account freeze/unfreeze events; unread badge and mark-read/mark-all-read controls.
- **Session & Security Controls:** 15-minute cross-tab inactivity auto-lock, manual lock/unlock,
  active session list with individual revocation, sign-out everywhere, and step-up password change.

### Admin Operations Console (`/admin`)

- **Operations Overview:** Live counts of customers, ledger journals, reconciliation status, open
  risk flags, and security events.
- **Customer & Account Monitoring:** Search customers by email prefix, inspect accounts and balances,
  **freeze/unfreeze** accounts, and post **simulated deposits** (both step-up protected).
- **Transaction Monitor & Reversals:** Filter journals by type or account, inspect risk badges, and
  post **compensating reversal journals** (step-up + idempotency protected; refuses if payee lacks
  funds).
- **Risk Flags Queue:** Review transfers flagged by four explainable rules (`HIGH_VALUE`,
  `NEW_PAYEE`, `DRAINS_BALANCE`, `RAPID_TRANSFERS`) without blocking transfers.
- **Ledger Reconciliation:** Recompute journal balance, entry completeness, account cached-balance
  accuracy, and system-wide zero-sum invariant from raw `ledger_entries`.
- **Security Event Explorer:** Filter the append-only `security_events` audit log by event type or
  user ID and inspect scrubbed event details.

---

## Technology Stack

- **Runtime:** Node.js (`>=22`), ES Modules (`"type": "module"`) across monorepo workspaces
- **Backend API:** Express 5, Mongoose 9, Zod 4, `argon2`, `jose`, `helmet`, `cors`, `cookie-parser`,
  `pino` / `pino-http`
- **Database:** MongoDB Atlas (replica set required for multi-document snapshot transactions);
  `mongodb-memory-server` replica set for automated tests and local demo mode
- **Frontend:** React 19, React Router 7, Vite 8, Tailwind CSS 4
- **Testing & Quality:** Jest 30, Supertest, Node built-in `node:test`, ESLint 10, Prettier 3

---

## Application Architecture

NEXORA is structured as a **modular monolith** ([ADR 0001](docs/adr/0001-modular-monolith.md)) so
multi-document financial transactions execute inside one database and process without distributed
transaction overhead:

- **Backend request pipeline (`server/src/app.js`):**
  `requestId` → `pino-http` (secret scrubbing) → `helmet` → strict `cors` → `express.json`
  (100 kB limit) → `cookieParser` → `/api/v1` feature routers (`validate` → `authenticateBearer` /
  `csrfGuard` → `authorize` → service) → `notFound` → centralized `errorHandler`.
- **Frontend architecture (`client/src/`):**
  Single-origin Vite proxy (`/api` → API server) keeps refresh cookies first-party.
  `SessionProvider` + `lib/session.js` manage in-memory access tokens, Web Lock + single-flight
  refresh coordination, and `BroadcastChannel` multi-tab sync. `/app/*` and `/admin/*` are lazy-loaded
  separate bundles behind `RequireRole` guards.

---

## Folder Structure

```text
NEXORA/
├── package.json                  # npm workspaces root scripts (dev, demo, lint, test, build)
├── eslint.config.js              # Monorepo lint rules + QA black-box import boundary
├── client/                       # @nexora/client — React 19 + Vite + Tailwind CSS
│   ├── scripts/                  # verify-journeys.js, browser-check.js (headless Chrome CDP)
│   └── src/
│       ├── App.jsx               # Router + lazy role-isolated customer/admin portals
│       ├── auth/                 # SessionProvider, RequireRole, LockScreen, useApi hooks
│       ├── components/           # AppShell, ui.jsx primitives, HealthStatus, Wordmark
│       ├── lib/                  # api.js, session.js, money.js, format.js + unit tests
│       ├── pages/                # Landing, AuthPages, SecuritySettings, NotFound
│       └── portals/
│           ├── customer/         # Dashboard, Accounts, Transfer, Beneficiaries, Notifications
│           └── admin/            # AdminPortal, Customers, Transactions, RiskFlags, Oversight, StepUpDialog
├── server/                       # @nexora/server — Express 5 + Mongoose 9 API
│   ├── .env.example              # Required environment variable template
│   ├── scripts/                  # demo-server.js, check-db.js, seed-admin.js
│   ├── qa/                       # Independent black-box QA specs, support harness, and tests
│   ├── tests/                    # Developer unit, API, and integration test suites
│   └── src/
│       ├── app.js, server.js     # App factory and process entry point with graceful shutdown
│       ├── config/env.js         # Zod-validated frozen configuration (never logs secrets)
│       ├── db/                   # connection.js, query.js, transaction.js, selfCheck.js
│       ├── lib/                  # clock, errors, httpHeaders, logger, money, redact, response, terminal
│       ├── middleware/           # errorHandler, notFound, requestId, validate
│       └── modules/
│           ├── health/           # /health and /health/ready
│           ├── auth/             # Auth routes/services, token lifecycle, throttle, RBAC, audit, bootstrap
│           ├── accounts/         # Customer accounts, statements, banking routes, admin operations
│           ├── ledger/           # Double-entry journals, immutable entries, reconciliation
│           ├── transfers/        # Internal & beneficiary transfers
│           ├── beneficiaries/    # Saved payees
│           ├── idempotency/      # Lease-protected idempotency keys & replay
│           ├── risk/             # Four explainable transfer risk rules & review queue
│           └── notifications/    # Transactional & status-change in-app notifications
└── docs/                         # Architecture, ADRs, API contracts, security, testing, AI logs
```

---

## Database Design Overview

Every collection uses `strict: 'throw'` and startup-ensured indexes:

- **Identity & Security:** `users` (unique `emailNormalized`), `user_credentials` (Argon2id hash,
  `select: false`), `auth_sessions` (UUID `_id`, `currentGeneration`, lock/expiry/step-up state),
  `refresh_tokens` (SHA-256 `tokenHash`, unique `(sessionId, generation)`), `auth_throttles`
  (HMAC-keyed counters and leases), `security_events` (append-only audit log), `system_bootstrap`
  (unique `"admin"` marker).
- **Financial & Operations:** `accounts` (12-digit `accountNumber`, `ownerSlot` `1..3`, cached
  `balancePaise`, `version`, plus system `funding` account), `journals` (unique `reference`, unique
  partial `reversalOfJournalId`, append-only), `ledger_entries` (immutable debit/credit lines with
  `balanceAfterPaise`), `beneficiaries` (unique `(ownerUserId, accountId)`), `idempotency_keys`
  (24 h TTL), `risk_flags` (unique `journalId`), `notifications` (`userId`, `readAt`).

See [`docs/database.md`](docs/database.md) for indexes and design rules.

---

## API Overview

All endpoints live under `/api/v1` and use a consistent JSON envelope (`{ success, data, meta? }` or
`{ success: false, error: { code, message, details? }, requestId }`).

- **Health:** `GET /health`, `GET /health/ready`
- **Auth & Sessions:** `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`,
  `POST /auth/logout`, `POST /auth/lock`, `POST /auth/unlock`, `POST /auth/logout-all`,
  `POST /auth/activity`, `GET /auth/me`, `GET /auth/sessions`, `DELETE /auth/sessions/:sessionId`,
  `POST /auth/step-up`, `POST /auth/password`
- **Customer Banking:** `POST/GET /accounts`, `GET /accounts/:accountId`,
  `GET /accounts/:accountId/transactions`, `POST /transfers` (requires `Idempotency-Key`),
  `POST/GET /beneficiaries`, `PATCH/DELETE /beneficiaries/:beneficiaryId`, `GET /notifications`,
  `POST /notifications/read-all`, `POST /notifications/:notificationId/read`
- **Admin Operations:** `GET /admin/customers`, `GET /admin/transactions`,
  `GET /admin/ledger/reconciliation`, `PATCH /admin/accounts/:accountId/status` (step-up),
  `POST /admin/accounts/:accountId/deposits` (step-up + `Idempotency-Key`),
  `POST /admin/transactions/:journalId/reversal` (step-up + `Idempotency-Key`),
  `GET /admin/risk-flags`, `POST /admin/risk-flags/:flagId/review`, `GET /admin/security-events`,
  `POST /admin/users/:userId/sessions/revoke` (step-up)

Contracts: [`docs/api/conventions.md`](docs/api/conventions.md),
[`docs/api/auth.md`](docs/api/auth.md), [`docs/api/banking.md`](docs/api/banking.md).

---

## Security Implementation

- **Token & Session Lifecycle:** 5-minute HS256 access JWT held in client closure memory only (zero
  `localStorage` / `sessionStorage` / `document.cookie` token storage); refresh token in an
  `HttpOnly`, `SameSite=Strict` cookie (`Secure` in production) with 24-hour sliding idle expiry and
  7-day absolute lifetime.
- **Rotation & Concurrency:** SHA-256 refresh hashes rotated via compare-and-swap on session
  generation inside a transaction; 10-second concurrent-refresh grace window (`409 REFRESH_CONFLICT`,
  coordinated on client via Web Locks + single-flight + 1 retry); reuse outside grace revokes the
  session and logs a high-severity `refresh_token_reuse` event.
- **Passwords & Throttling:** Argon2id (`19 MiB`, `t=2`, `p=1`) with semaphore concurrency limiter
  and dummy-hash timing equalization; 15–128 char NIST-style policy + offline NCSC 100k blocklist;
  leased MongoDB brute-force cooldowns on email, signed device cookie, and IP keys (`A`, `B`, `C`),
  plus per-session 5-failure revocation on unlock/step-up/password change.
- **Authorization & Hardening:** Customer-only public registration; interactive-only one-time
  `npm run seed:admin`; deny-by-default permission matrices; single-use 5-minute step-up grants;
  `Origin` + `X-Nexora-Client: web` CSRF defence on cookie endpoints; strict Zod schemas; Mongoose
  `strictQuery` + `sanitizeFilter`; key + regex secret scrubbing on all logs and errors.

Details: [`docs/security.md`](docs/security.md).

---

## Financial Transaction Design

- **INR Integer Paise Only:** Amounts are validated as positive safe integers (`1..100,000,000`
  paise per transfer/deposit). Client input is parsed with `BigInt` string arithmetic
  (`client/src/lib/money.js`), never `parseFloat`.
- **Atomic Double-Entry Ledger:** `postJournal()` runs inside `withTransaction()` (`snapshot` read
  concern, `majority` write concern), locks accounts in deterministic ID order, enforces conditional
  no-overdraft debits (`availableBalance >= amountPaise`), updates cached `balancePaise` + `version`,
  and inserts balanced `Journal` and `LedgerEntry` records atomically alongside risk flags and
  notifications.
- **Idempotency & Reversals:** Money-moving endpoints require `Idempotency-Key` (scoped per user +
  request fingerprint, 24 h retention). Reversals post mirror-image compensating journals without
  mutating posted records (`Journal` and `LedgerEntry` block updates/deletes in Mongoose).

---

## Installation & Environment Configuration

### Prerequisites

- Node.js `>=22` (`nvm use` reads `.nvmrc`)
- A MongoDB Atlas cluster (any tier, including M0, provides a replica set for transactions) with
  your machine's IP in Atlas **Network Access** (not needed for `npm run demo` or automated tests,
  which use an in-memory replica set)

### Try Locally Without Atlas (In-Memory Demo)

```bash
npm install
npm run demo                # demo API on ephemeral in-memory DB (default: admin@nexora.test / frigacloudnexus12345)
npm run dev:client          # in a second terminal, then open http://localhost:5173
```

The demo API runs on a temporary in-memory replica set (data resets when stopped) and never reads
`server/.env`. Register customers in the UI (first account receives simulated ₹10,000.00), or sign
in at `/login` with `admin@nexora.test` / `frigacloudnexus12345` (override with `DEMO_ADMIN_EMAIL` /
`DEMO_ADMIN_PASSWORD`) to open `/admin`. Walkthrough: [`docs/demo-script.md`](docs/demo-script.md).

### Run Against MongoDB Atlas

```bash
npm install
cp server/.env.example server/.env   # fill in MONGODB_URI, MONGODB_DB_NAME, etc. — never commit .env
# Generate AUTH_SECRET directly into server/.env without printing it (refuses to overwrite an existing one):
node -e "const fs=require('node:fs'),f='server/.env',t=fs.readFileSync(f,'utf8');if(/^AUTH_SECRET=\S/m.test(t)){console.log('AUTH_SECRET is already set; nothing changed.');process.exit()}const s=require('node:crypto').randomBytes(48).toString('base64url');fs.writeFileSync(f,t.replace(/^AUTH_SECRET=.*\r?\n?/m,'').replace(/\n*$/,'\n')+'AUTH_SECRET='+s+'\n');console.log('AUTH_SECRET written to server/.env (value not shown).')"
npm run db:check                     # read-only preflight: confirms replica set & transaction support
npm run seed:admin                   # interactive, one-time creation of the first ADMIN user
npm run dev                          # starts API (:4000) and client (:5173) together
```

Never print, paste, or commit `server/.env` or `AUTH_SECRET`. Rotating `AUTH_SECRET` signs out all
sessions and invalidates device cookies.

---

## How to Run Tests & Verification Scripts

Run from the repository root:

- `npm run lint` — ESLint across all workspaces (including the QA `no-restricted-imports` boundary)
- `npm run format:check` — Prettier formatting check (`npm run format` to format)
- `npm test` — All developer tests: `@nexora/server` (21 suites, 422 tests on in-memory replica
  set) + `@nexora/client` (6 suites, 22 tests via `node --test`)
- `npm run test:client` — Client unit tests only
- `npm run test:qa` — Independent black-box QA suite (6 suites, 120 tests; note the known owner-held
  teardown timeout in `brute-force.test.js` `afterAll` documented in
  [`docs/qa-results.md`](docs/qa-results.md))
- `npm run build` — Production Vite client build (`client/dist/`)
- `npm run verify:journeys` — End-to-end journey verification using client modules against a running
  demo stack (`DEMO_ADMIN_PASSWORD=... npm run verify:journeys`)
- `npm run verify:browser` — Headless Google Chrome verification (desktop + mobile rendering, console
  errors, lock screen, multi-tab refresh, screenshots) against a running demo stack
  (`DEMO_ADMIN_EMAIL=... DEMO_ADMIN_PASSWORD=... npm run verify:browser`)
- `npm run db:check` / `npm run db:check:write` — Atlas preflight and temporary-collection
  transaction commit/rollback proof

---

## Screenshots & Demonstration

Captured from the running production build by `npm run verify:browser` (headless Google Chrome,
2026-12-13). See [`docs/screenshots/`](docs/screenshots/) for all 25 desktop and mobile captures and
[`docs/demo-script.md`](docs/demo-script.md) for the live demonstration script.

| Customer dashboard                                                | Transfer review                                             |
| ----------------------------------------------------------------- | ----------------------------------------------------------- |
| ![Customer dashboard](docs/screenshots/04-customer-dashboard.png) | ![Transfer review](docs/screenshots/07-transfer-review.png) |
| **Operations overview**                                           | **Risk flags**                                              |
| ![Operations overview](docs/screenshots/17-admin-overview.png)    | ![Risk flags](docs/screenshots/25-admin-risk-flags.png)     |

---

## Known Limitations

- **Educational simulation only:** INR only, no external payment rails, no real KYC/regulatory
  compliance.
- **Single API process:** Coarse per-IP auth rate limiter is in-memory per process; multi-instance
  deployment would require a shared store such as Redis.
- **Deferred features:** MFA/TOTP, Socket.IO push notifications (currently 30 s visible-tab polling),
  daily transfer limits, server-side statement filters, and scheduled TTL cleanup for expired auth
  records are not implemented.
- **QA & testing boundaries:** Independent QA covers Phase 1 auth (120 tests) but not Sprint B
  banking endpoints yet; `brute-force.test.js` has a known harness teardown timeout in
  `qa/support/http.js` left for the QA owner; browser checks target headless Chrome only.

Full list: [`docs/limitations.md`](docs/limitations.md).

---

## AI Development Experience & Genuine Code0 Contributions

NEXORA was developed iteratively with clear, separate audit trails for each AI coding assistant:
Code0 ([`docs/code0-activity-log.md`](docs/code0-activity-log.md)), Claude Code
([`docs/claude-code-activity-log.md`](docs/claude-code-activity-log.md)), and Antigravity
([`docs/antigravity-activity-log.md`](docs/antigravity-activity-log.md)).

### Genuine Code0 Activities (from `docs/code0-activity-log.md`)

1. **Workspace inspection & architecture proposal (2026-12-10)**
   - **Task performed:** Inspect the empty initialized repository (`main`, Node 22.14, npm 10.9, no
     local MongoDB/Docker/Redis) and propose architecture, dependencies, batch order, and risks.
   - **How Code0 assisted:** Identified early that MongoDB multi-document transactions require a
     replica set, proposed the modular monolith, double-entry ledger + cached balance design, session
     design, and raised four architectural decisions for the developer.
   - **Independently verified:** The developer reviewed the report and decided on MongoDB Atlas +
     in-memory replica set for tests, JavaScript ESM with Zod, INR integer paise, and a 72-hour
     budget.
   - **Final outcome:** Decisions recorded in [ADR 0002](docs/adr/0002-atlas-and-transactions.md)–[ADR 0004](docs/adr/0004-javascript-esm-zod.md) and carried into the Batch 0 plan.

2. **Batch 0 architecture & roadmap plan (2026-12-10)**
   - **Task performed:** Produce the complete Batch 0 plan (architecture, API conventions, money
     library, database layer, test harness, client scaffold, 72-hour roadmap) for approval before
     coding.
   - **How Code0 assisted:** Authored the full foundation blueprint, Atlas `db:check` design, risk
     register, and verification command list.
   - **Independently verified:** The developer reviewed the plan and identified three gaps (missing
     independent QA separation, missing `npm run dev`, and missing Atlas credential/safety guardrails).
   - **Final outcome:** Plan sent back for revision before approval.

3. **Plan revision for independent QA & Atlas safety (2026-12-10)**
   - **Task performed:** Revise the Batch 0 plan to address the three developer-identified gaps.
   - **How Code0 assisted:** Designed the isolated independent QA workflow (`server/qa/`, ESLint
     import boundary, owner-controlled expected results, append-only `qa-results.md`), split
     `db:check` into read-only preflight vs. gated scratch-collection write proof with URI/credential
     scrubbing, and added `npm run dev`.
   - **Independently verified:** The developer reviewed and approved revision 2 of the plan.
   - **Final outcome:** Formalized in [ADR 0005](docs/adr/0005-independent-qa.md) and
     [ADR 0002](docs/adr/0002-atlas-and-transactions.md).

4. **Batch 0 foundation implementation (2026-12-10)**
   - **Task performed:** Implement the approved Batch 0 workspace, Express skeleton, database layer,
     money library, QA harness, client scaffold, and documentation set.
   - **How Code0 assisted:** Built the foundation modules, 153 developer tests, and 2 QA harness
     self-checks; caught and fixed a `pino-http` error-serializer secret-scrubbing bypass via a
     regression test, and corrected an operator-injection test expectation (`CastError` rather than
     empty match) against observed Mongoose `sanitizeFilter` behaviour.
   - **Independently verified:** Recorded as pending owner verification in
     [`docs/code0-activity-log.md`](docs/code0-activity-log.md) (later batches and full-repo checks
     were subsequently executed in the repository).
   - **Final outcome:** Established the foundation commit history carried forward into Phase 1 and
     Sprints A–C.

_(Subsequent authentication, financial core, web portal, and Atlas integration work was carried out
by Claude Code and is documented separately in
[`docs/claude-code-activity-log.md`](docs/claude-code-activity-log.md); final architecture audit,
safe refactoring, and documentation alignment were carried out by Antigravity and are documented in
[`docs/antigravity-activity-log.md`](docs/antigravity-activity-log.md).)_
