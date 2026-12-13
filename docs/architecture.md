# Architecture

NEXORA is an educational digital-banking simulation built on the MERN stack. This document
describes the current modular monolith architecture across the API server and web client.

## Shape: a modular monolith

One deployable API server and one web client, in one repository managed with npm workspaces:

```
NEXORA/
├── server/   Express 5 API, Mongoose 9, Zod 4          (workspace @nexora/server)
├── client/   React 19, React Router 7, Vite 8, Tailwind 4 (workspace @nexora/client)
└── docs/     architecture, ADRs, API contracts, security, testing, limitations, roadmap
```

Why a monolith and not services: see [ADR 0001](adr/0001-modular-monolith.md). In short, money
movement needs atomic multi-document transactions, which are simple inside one process and one
database and hard across services. Modularity comes from folder boundaries instead.

## Server

### Layout

```
server/
├── src/
│   ├── server.js            process entry: config → database → HTTP → graceful shutdown
│   ├── app.js               createApp(): builds the Express app; no I/O, so tests drive it in-process
│   ├── config/env.js        Zod-validated environment → frozen config object
│   ├── db/
│   │   ├── connection.js    connect, verify transaction support, readiness ping, query hardening
│   │   ├── query.js         shared ObjectId, trusted `$in`, and regex-escape helpers
│   │   ├── transaction.js   withTransaction(): the only way to do atomic multi-document work
│   │   └── selfCheck.js     preflight and transaction proof behind npm run db:check
│   ├── lib/                 cross-cutting, framework-free: errors, response, money, logger, redact,
│   │                        clock (injectable time source), httpHeaders, terminal (prompts)
│   ├── middleware/          requestId, validate, notFound, errorHandler
│   └── modules/             one folder per feature
│       ├── health/          GET /api/v1/health, GET /api/v1/health/ready
│       ├── auth/            authentication, sessions, RBAC, throttling, audit log, admin bootstrap
│       │   ├── models/      users, user_credentials, auth_sessions, refresh_tokens,
│       │   │                auth_throttles, security_events, system_bootstrap
│       │   ├── password/    policy (NIST-style), offline blocklist, Argon2id hasher + limiter
│       │   ├── data/        bundled NCSC top-100k password list
│       │   ├── keys.js      per-purpose keys derived from AUTH_SECRET (HKDF)
│       │   ├── audit.js     the only writer of security_events; scrubs secrets
│       │   ├── email.js     email normalisation
│       │   ├── session.rules.js         session state, expiry, lock, step-up & secret checks
│       │   ├── auth.token-lifecycle.js  session start, refresh rotation, logout, lock, unlock
│       │   ├── auth.service.js          register, login, bearer auth, sessions, step-up, password
│       │   ├── admin.auth.service.js    security-event queries & admin session revocation
│       │   ├── auth.routes.js           /api/v1/auth endpoints
│       │   ├── admin.routes.js          /api/v1/admin auth & audit endpoints
│       │   ├── auth.schemas.js          Zod request schemas
│       │   ├── roles.js                 CUSTOMER, ADMIN, reserved AUDITOR
│       │   ├── permissions.js           role-to-permission matrix, deny by default
│       │   ├── admin-bootstrap.js       one-time first admin, in one transaction
│       │   └── seed-admin-cli.js        prompts behind npm run seed:admin
│       ├── accounts/        customer accounts, statements, banking routes/schemas/views, admin ops
│       ├── ledger/          double-entry journals, immutable ledger_entries, reconciliation
│       ├── transfers/       internal customer & own-account transfers
│       ├── beneficiaries/   saved payees
│       ├── idempotency/     idempotency_keys claim, lease & replay
│       ├── risk/            explainable transfer risk rules & staff review queue
│       └── notifications/   in-app customer notifications
├── scripts/
│   ├── check-db.js          Atlas connectivity and transaction check (read-only by default)
│   ├── demo-server.js       in-memory replica-set demo API (`npm run demo`)
│   └── seed-admin.js        npm run seed:admin: interactive, one-time first administrator
├── tests/                   developer tests (unit, api, integration)
└── qa/                      independent QA harness (see ADR 0005)
```

### Feature modules

Each feature lives in `src/modules/<feature>/` and keeps HTTP routing thin and business rules inside services:

- `<feature>.routes.js`: Express router, path definitions, auth/permission middleware, `validate(...)`
- `<feature>.service.js`: business rules and transactions; no Express objects
- `<feature>.model.js` / `models/`: Mongoose schema, indexes
- `<feature>.schemas.js`: Zod request schemas (strict objects)

Rules: routes never query models directly; services never see `req`/`res` (except `req` metadata passed to `audit.record`); modules talk to each other through services or shared `db`/`lib` helpers, never by reaching into another module's private internals.

### Request lifecycle

Middleware order in `createApp()` (`server/src/app.js`), and why:

1. **requestId**: assigns or accepts an `X-Request-Id` first, so every later log line and every
   response (including CORS preflights and errors) carries it.
2. **pino-http**: one structured log line per request, tagged with the request ID, secrets redacted.
3. **helmet**: security headers on every response.
4. **cors**: exact-origin allowlist from `CLIENT_ORIGIN`, credentials allowed.
5. **express.json**: JSON bodies only, 100 kB limit, object or array roots only.
6. **cookie-parser**: ready for the refresh-token cookie (Batch 1).
7. **`/api/v1` router**: feature routes, each with its own `validate(...)`.
8. **notFound**: anything unmatched becomes a `NOT_FOUND` error.
9. **errorHandler**: the only place an error becomes an HTTP response.

Express itself is hardened in `createApp()`: `x-powered-by` off, the `simple` query parser (no
nested objects from query strings), and `trust proxy` set from `TRUST_PROXY` (default `0`: off,
so `X-Forwarded-For` is ignored until a proxy is deliberately configured). `createApp()` also takes
an injectable `clock`, which every expiry, delay and lock rule reads, so tests can move time
without sleeping.

### Configuration

`config/env.js` declares every environment variable once, validates it with Zod at startup and
returns a frozen object. Nothing else reads `process.env`. Invalid configuration stops the process
with a message that names the key and the broken rule, never the value. `server/.env` is
gitignored; `server/.env.example` lists every key without values.

### Errors and responses

- Every endpoint responds with one envelope (see [`api/conventions.md`](api/conventions.md)).
- Expected failures are `AppError`s with a stable code and a client-safe message.
- Known library errors (malformed JSON, oversized body, Mongoose cast/validation errors, duplicate
  keys) are translated into `AppError`s without echoing the offending value.
- Everything else is an unexpected fault: logged in full (secrets scrubbed) and answered with a
  generic 500.

### Logging

pino, structured JSON (pretty-printed in development). Two layers keep secrets out of logs:
key-based redaction (auth headers, cookies, passwords, tokens, secrets, connection strings) and a
text scrubber applied to every error message, stack and nested cause. The scrubber is installed on
both the root logger and pino-http, because pino-http otherwise replaces the error serializer.

### Data access and transactions

- MongoDB Atlas in development, an in-memory replica set in tests ([ADR 0002](adr/0002-atlas-and-transactions.md)).
- The server refuses to start unless the deployment supports multi-document transactions.
- `withTransaction(work)` runs `work(session)` with snapshot reads and majority writes, retrying
  automatically on transient errors (write conflicts, failovers). Consequence: `work` may run more
  than once, so it must have no side effects outside the database.
- Query hardening is global: `strictQuery` and `sanitizeFilter` (operators inside user-supplied
  values are neutralised).
- Money is always integer paise ([ADR 0003](adr/0003-money-integer-paise.md)).

## Client

```
client/src/
├── main.jsx, App.jsx        router: /, /login, /register, /app/* and /admin/* (lazy, behind
│                            a role guard), 404; everything inside <SessionProvider>
├── lib/
│   ├── api.js               envelope-aware fetch client, ApiError (code, details, Retry-After)
│   ├── session.js           session manager: in-memory access token, cookie refresh
│   │                        (single-flight + Web Lock + one 409 retry), lock/unlock, step-up,
│   │                        logout, cross-tab BroadcastChannel; framework-free and unit-tested
│   ├── money.js             rupee text → integer paise (BigInt parse), INR formatting
│   └── format.js            dates, account numbers, idempotency keys
├── auth/                    SessionProvider (15-minute inactivity lock), RequireRole guard,
│                            LockScreen, data hooks (useApiResource, useMutation)
├── components/              UI kit (ui.jsx), AppShell (sidebar / mobile drawer)
├── pages/                   Landing, sign-in/registration, security settings, 404
└── portals/
    ├── customer/            dashboard, accounts + statements, transfer, payees, history,
    │                        notifications
    └── admin/               overview, customers, transaction monitor, risk flags,
                             reconciliation, security events, step-up dialog
```

- **Two workspaces, one app.** Each portal is its own lazy bundle, loaded only after the role
  guard passes: a customer never downloads the operations console (verified in the browser
  check). The guard is for experience only; the API enforces every permission itself.
- **Tokens.** The access token lives in a JavaScript closure in `session.js` and is never written
  to any storage; the refresh token is an HttpOnly cookie the page cannot read. A reload restores
  the session through the cookie.
- **One origin in development.** Vite proxies `/api` to the API server (`vite` and `vite
preview`), so the browser sees one origin and cookies stay first-party.
- **Money in the browser** is entered as text, parsed to integer paise without floating point and
  sent as an integer; every displayed amount is formatted from paise.

## Notifications and risk flags (added 2026-12-13)

- Written by the transfer, deposit and reversal services **inside the money transaction**, so
  they are exactly-once and roll back with it (`modules/notifications/`, `modules/risk/`).
- Risk rules are a pure function (`risk.rules.js`); flags inform staff and never block.
- Notifications are delivered by polling (30 s while the tab is visible). A push channel
  (Socket.IO) was planned but is not built; see [`limitations.md`](limitations.md).
- Redis/BullMQ are not used. They become justified only with multiple API instances (shared rate
  limits) or long-running jobs.

## Decision records

- [ADR 0001](adr/0001-modular-monolith.md): modular monolith
- [ADR 0002](adr/0002-atlas-and-transactions.md): MongoDB Atlas and multi-document transactions
- [ADR 0003](adr/0003-money-integer-paise.md): money as integer paise
- [ADR 0004](adr/0004-javascript-esm-zod.md): JavaScript ES modules with Zod
- [ADR 0005](adr/0005-independent-qa.md): independent QA, separate from developer tests
- [ADR 0006](adr/0006-refresh-concurrency-session-switching-step-up.md): refresh concurrency,
  browser account switching and single-use step-up
