# NEXORA

**Digital banking and financial transaction management — an educational simulation.**

> **Disclaimer.** NEXORA is a software-engineering assessment project. It simulates banking
> workflows for learning and demonstration only. It does not process real money, connect to any
> payment network, or hold any banking licence or certification. Do not enter real personal or
> financial data.

## Status

Under active development in reviewed batches. See [`docs/roadmap.md`](docs/roadmap.md) for the
batch plan and what is complete. Only what is listed as complete there should be assumed to work.

- **Batch 0 — Foundation** (workspace, config, database layer, test harnesses, docs): complete
  (verified 2026-12-10).
- **Batch 1 — Identity and sessions** (Phase 1 authentication): in progress on the
  `feature/phase-1-auth` branch. The contract, the frozen independent QA scenarios, the auth data
  models, key derivation, password policy, Argon2id hasher, audit service, permission matrix and
  the one-time admin bootstrap (`npm run seed:admin`) exist. The authentication API (Sprint A),
  the financial core (Sprint B) and the customer and operations web portals (Sprint C) are built;
  see the roadmap for what each covers and how it was verified.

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

## Getting started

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
  (needs `DEMO_ADMIN_PASSWORD`). Never point it at a real deployment.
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

Documentation lives in [`docs/`](docs/) and is filled in as each batch lands. AI-assisted work is
recorded in [`docs/code0-activity-log.md`](docs/code0-activity-log.md) (Code0) and
[`docs/claude-code-activity-log.md`](docs/claude-code-activity-log.md) (Claude Code).
