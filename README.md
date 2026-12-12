# NEXORA

**Digital banking and financial transaction management — an educational simulation.**

> **Disclaimer.** NEXORA is a software-engineering assessment project. It simulates banking
> workflows for learning and demonstration only. It does not process real money, connect to any
> payment network, or hold any banking licence or certification. Do not enter real personal or
> financial data.

## Status

Developed in reviewed batches on the `feature/phase-1-auth` branch (local commits; see
[`docs/roadmap.md`](docs/roadmap.md)). Built and verified with automated checks:

- **Authentication and sessions:** registration, sign-in, rotating refresh cookies with reuse
  detection, lock/unlock, step-up, password change, session management, brute-force throttling,
  audit log, deny-by-default permissions.
- **Financial core:** accounts, a double-entry append-only ledger with reconciliation, idempotent
  transfers with atomic no-overdraft debits, statements, beneficiaries; staff freeze, simulated
  deposit and compensating reversal (step-up protected).
- **Risk flags and notifications:** four explainable risk rules with reason codes (flag, never
  block) and a staff review queue; in-app customer notifications.
- **Web portals:** customer banking portal (`/app`) and operations console (`/admin`).

What is **not** built, and what has not been verified, is listed in
[`docs/limitations.md`](docs/limitations.md). This is not a production system and makes no claim of
regulatory compliance.

## Try it locally (no Atlas needed)

```bash
npm install
DEMO_ADMIN_EMAIL=ops@nexora.test DEMO_ADMIN_PASSWORD='choose-a-15+-character-password' npm run demo
npm run dev:client          # in a second terminal, then open http://localhost:5173
```

The demo API runs on a temporary in-memory database (everything is lost when it stops) and never
reads `server/.env`. Register a customer, open an account (it receives a simulated ₹10,000), add a
second customer as a payee and transfer. Sign in with the demo admin email and password for the
operations console. A walkthrough for presenting it is in
[`docs/demo-script.md`](docs/demo-script.md).

## Screenshots

Captured from the running application by `npm run verify:browser` (headless Chrome, production
build, 2026-12-13). The data in them comes from that run.

| Customer dashboard                                                | Transfer review                                             |
| ----------------------------------------------------------------- | ----------------------------------------------------------- |
| ![Customer dashboard](docs/screenshots/04-customer-dashboard.png) | ![Transfer review](docs/screenshots/07-transfer-review.png) |
| **Operations overview**                                           | **Risk flags**                                              |
| ![Operations overview](docs/screenshots/17-admin-overview.png)    | ![Risk flags](docs/screenshots/25-admin-risk-flags.png)     |

More in [`docs/screenshots/`](docs/screenshots/), including mobile layouts and the lock screen.

## Technology

- **Runtime:** Node.js 22, ES Modules throughout
- **API:** Express 5, Mongoose, Zod
- **Database:** MongoDB Atlas — a replica set, required for multi-document transactions
- **Client:** React, Vite, React Router, Tailwind CSS
- **Testing:** Jest, Supertest, in-memory MongoDB replica set
- **Money:** INR only, stored as integer paise — never floating point

## Repository layout

```
NEXORA/
├── server/   Express API (modular monolith: one folder per feature module)
├── client/   React app: customer banking portal (/app) and operations console (/admin)
└── docs/     Architecture, ADRs, API contracts, security, testing, limitations, roadmap
```

## Prerequisites

- Node.js 22 (`nvm use` reads `.nvmrc`)
- A MongoDB Atlas cluster (any tier, including the free M0, is a replica set and supports
  transactions), with this machine's IP in **Network Access**

No local MongoDB installation is required. The automated tests start a temporary in-memory
replica set; on first run this downloads a test-only `mongod` binary into the project's
`node_modules/.cache`.

## Getting started (with MongoDB Atlas)

```bash
npm install
cp server/.env.example server/.env   # then fill in your own values — never commit this file
# AUTH_SECRET is required. This writes a fresh random one straight into server/.env and never
# prints it. It refuses to replace a secret that is already set (rotating it signs everyone out).
node -e "const fs=require('node:fs'),f='server/.env',t=fs.readFileSync(f,'utf8');if(/^AUTH_SECRET=\S/m.test(t)){console.log('AUTH_SECRET is already set; nothing changed.');process.exit()}const s=require('node:crypto').randomBytes(48).toString('base64url');fs.writeFileSync(f,t.replace(/^AUTH_SECRET=.*\r?\n?/m,'').replace(/\n*$/,'\n')+'AUTH_SECRET='+s+'\n');console.log('AUTH_SECRET written to server/.env (value not shown).')"
npm run db:check                     # read-only: confirms connection and transaction support
npm run dev                          # API + client together
```

## Scripts (run from the repository root)

- `npm run dev` — start API and client together (`dev:server` / `dev:client` for one)
- `npm run lint` — ESLint across the monorepo
- `npm run format:check` — Prettier check (`npm run format` to fix)
- `npm test` — developer test suite (in-memory database, never touches Atlas)
- `npm run test:qa` — independent QA suite (black-box, in-memory database)
- `npm run test:client` — client unit tests only (money handling, session manager)
- `npm run build` — production build of the client
- `npm run demo` — local demo API on an **ephemeral in-memory database** (never reads
  `server/.env`, never touches Atlas). It creates an administrator and prints its email and
  password once; set `DEMO_ADMIN_PASSWORD` to choose it. Run `npm run dev:client` beside it and open
  http://localhost:5173.
- `npm run verify:journeys` — with the demo and the client dev server running, runs the customer
  and admin journeys and edge cases through the web client's own API, session and money modules
  (needs `DEMO_ADMIN_EMAIL` and `DEMO_ADMIN_PASSWORD`). Never point it at a real deployment.
- `npm run verify:browser` — same prerequisites; drives the real app in headless Google Chrome
  (set `CHROME_PATH` if it is not in the default macOS location), checks rendering, the console,
  both journeys, mobile layout, lock and inactivity, multi-tab refresh, and refreshes
  `docs/screenshots/`. Each run registers two customers; the API allows 10 registrations per IP
  per hour, so restart the demo between many runs. `NEXORA_WEB_ORIGIN` selects the client
  (default http://localhost:5173; use http://localhost:4173 with `vite preview` of the build).
- `npm run db:check` — read-only Atlas preflight: connection, replica set, transaction support
- `npm run db:check:write` — writes: proves commit and rollback in a temporary, self-deleting
  collection
- `npm run seed:admin` — writes: creates the first administrator, once. Interactive only: it
  prompts for email and name, then for the password twice without showing it, shows the target
  database and asks for confirmation. There are no default admin credentials, and every later run
  refuses without changing anything.

Run the commands from the repository root. Never paste the secret into chat, an issue or a
screenshot. If it is ever exposed, delete the `AUTH_SECRET` line from `server/.env` and run the
command again: the new secret signs everyone out and invalidates device cookies.

## Documentation

Documentation lives in [`docs/`](docs/): [architecture](docs/architecture.md),
[security](docs/security.md), APIs ([auth](docs/api/auth.md), [banking](docs/api/banking.md),
[conventions](docs/api/conventions.md)), [testing](docs/testing-strategy.md),
[QA results](docs/qa-results.md), [limitations](docs/limitations.md),
[roadmap](docs/roadmap.md), [decision records](docs/adr/) and the
[demo script](docs/demo-script.md). AI-assisted work is
recorded in [`docs/code0-activity-log.md`](docs/code0-activity-log.md) (Code0) and
[`docs/claude-code-activity-log.md`](docs/claude-code-activity-log.md) (Claude Code).
