# Security

Security decisions, informed by the OWASP ASVS and the OWASP API Security Top 10. This document
separates what is **in place** (implemented and covered by developer tests) from what is
**planned** (with the batch that delivers it). Nothing in the planned list should be assumed to
work yet.

## In place (Batch 0)

### Secrets and configuration

- Secrets live only in `server/.env`, which is gitignored from the first commit (all `.env*`
  files except `.env.example`, plus `*.pem` and `*.key`).
- Configuration is validated at startup. Error messages name the key and the rule, never the
  value (a malformed connection string can still contain a password). _Tested._
- Tests never read `server/.env` and can only reach the local in-memory database.

### Logging without leaking

- Key-based redaction of `Authorization`, `Cookie`, `Set-Cookie` and fields such as `password`,
  `passwordHash`, `token`, `accessToken`, `refreshToken`, `secret`, `mfaSecret`, `otp`, `uri`
  and `MONGODB_URI`, at the top level and nested. _Tested._
- Free-text scrubbing of MongoDB connection strings, `user:password@` segments and Atlas
  hostnames in every error message, stack and nested cause. _Tested._
- **Found and fixed during Batch 0:** pino-http replaces the logger's error serializer, so errors
  logged through the per-request logger bypassed scrubbing and a connection string with its
  password reached the log. A developer test caught it; the scrubbing serializer is now passed to
  pino-http as well, and the test remains as a regression guard.
- Database connection failures and the `db:check` script report problems without the URI,
  username, password or cluster hostname. _Tested._

### Error handling (OWASP API8: Security misconfiguration)

- One central error handler. Unexpected errors return a generic 500 with no stack trace or
  internal message; full details go to the logs under the request ID. _Tested._
- Duplicate-key and cast errors never echo the offending value (avoids leaking, for example,
  another customer's email). _Tested._

### HTTP hardening

- `helmet` security headers (CSP, HSTS, `X-Content-Type-Options`, frame options, referrer policy)
  on every response, including errors; `X-Powered-By` removed. _Tested._
- CORS allows only the exact configured origins, with credentials. _Tested._
- JSON bodies are limited to 100 kB and must have an object or array root. _Tested._
- `trust proxy` is off. It must be configured deliberately before any rate limiting relies on the
  client IP, or clients could spoof `X-Forwarded-For`.
- Incoming `X-Request-Id` values are accepted only if short and plain (no log injection). _Tested._

### Input validation and injection (OWASP API3, API8; NoSQL injection)

- Request schemas are strict Zod objects: unknown keys are rejected, which blocks mass assignment
  such as a client sending `"role": "ADMIN"`. _Tested._
- The query-string parser never builds nested objects, so `?field[$ne]=x` cannot become an
  operator. _Tested._
- Mongoose `sanitizeFilter` neutralises operators inside filter values, and `strictQuery` drops
  unknown filter paths. _Tested._

### Data integrity foundations

- The server will not start without transaction support. _Tested._
- Atomic work goes through one transaction helper; concurrent read-modify-write transactions lose
  no updates. _Tested._
- Money is integer paise only, with overflow detection. _Tested._

### Admin bootstrap and permission matrix (Batch 1.B, implemented 2026-12-12)

These are implemented and covered by developer tests. No HTTP route uses them yet: they become
reachable from Batch 1.C onward.

- **No default or hardcoded admin.** The only way to create an ADMIN is `npm run seed:admin`
  (`server/scripts/seed-admin.js`), which runs `bootstrapAdmin()`
  (`server/src/modules/auth/admin-bootstrap.js`). The QA harness calls the same routine.
- **Interactive only.** The command refuses to run without a terminal, so a password can never be
  passed in arguments, environment variables or files. The password is read twice in raw mode with
  no echo at all (not even asterisks). It is never printed or logged, and never placed in an error
  message or audit event. Ctrl-C cancels cleanly and restores the terminal.
- **Same policy as registration**, checked before any database access. A rejected password, email
  or name writes nothing.
- **Atomic and once only.** The ADMIN user, the Argon2id credential, the `system_bootstrap` marker
  (`_id: "admin"`) and the `admin_bootstrap` audit event are written in one transaction.
  - A failure in any of these writes rolls all of them back, so the one-time opportunity is still
    available afterwards.
  - Concurrent runs are settled by the marker's unique `_id`.
  - An existing account with the same email is never promoted.
- **A refused repeat is audited** as an `admin_bootstrap` event with outcome `blocked` and severity
  `warning`. It stores no email, name or password.
- **No `AUTH_SECRET` needed.** The audit service may now be created without an IP-hash key for
  callers that have no request. Such a service refuses any event that carries a client IP, so an
  IP is never stored unhashed or silently dropped.
- **Deny-by-default permissions** (`server/src/modules/auth/permissions.js`):
  - one frozen matrix for CUSTOMER and ADMIN, exactly as in contract section 6;
  - unknown roles, unknown permissions, non-strings and prototype keys such as `__proto__` are
    refused;
  - `session:revoke:any` and `user:manage` are marked as needing a step-up.
- **Public registration produces CUSTOMER only** (`PUBLIC_REGISTRATION_ROLE`).
- **AUDITOR:** the reserved AUDITOR role is deliberately **not** in the matrix yet, so a user
  holding it would get no permissions at all. This differs from the AUDITOR column of the contract
  table, which describes the future role. Nothing can assign AUDITOR, so the difference cannot be
  observed.

## Phase 1 design: authentication and sessions (approved 2026-12-10, API implemented 2026-12-12)

This phase covers OWASP API2 and ASVS V2, V3 and V4. The binding values and behaviour are in the
contract [`api/auth.md`](api/auth.md). This section records **why** the design looks the way it
does, and in particular where it deliberately differs from a literal reading of the brief. It
describes a design, **not** implemented behaviour: each item moves to "In place" only once it is
implemented and tested.

**Decisions taken by the owner:**

- Access JWT lasts 5 minutes and is held in memory only.
- Refresh token: a 24-hour sliding idle limit and a 7-day absolute limit.
- The frontend auto-locks after 15 minutes.
- Login delays: 3 failures → 2 s, 4 → 5 s, 5 → 15 s, 6 → 30 s, 7 or more → 60 s. No permanent
  lockout.
- Passwords: 15–128 characters, no composition rules, an offline blocklist, never truncated.
- Roles: CUSTOMER and ADMIN, plus a reserved AUDITOR role.
- The first admin is created only through `seed:admin`.

**Safer variants adopted during design review.** The owner reviewed and approved each one.

- **The delay is a cooldown, not a held request.** An attempt that comes too early gets an
  immediate `429` with `Retry-After`, before the password is checked. Holding sockets open for
  60 s would let an attacker exhaust the server.
- **Recognised-device key.** A signed device cookie bound to the user ID gives the account owner's
  own devices a separate throttling key. An attacker who fails repeatedly against an email cannot
  keep the owner locked out on devices they have used before. The user-ID binding stops an
  attacker from using a device cookie from their own account to get a fresh key.
- **Per-request session check.** Every bearer request re-reads the session and the user, so
  revocation and role changes take effect immediately, not up to 5 minutes later. Roles always
  come from the database, never from the token.
- **The server enforces the auto-lock too.** The frontend timer alone could be bypassed by
  reloading the page. The server locks a session after 15 minutes without recorded activity, and
  unlocking needs the password.
- **Refresh grace for concurrent tabs.** Tabs that refresh at the same moment would otherwise look
  like token theft.
  - Within `[rotatedAt, rotatedAt + 10 s)`, the just-replaced token may be presented any number of
    times. Each presentation gets `409` with no tokens, no cookie change and no revocation.
  - At 10 s or later, or for any older token, a presentation is reuse and revokes the whole
    session family.
  - No path ever returns a second valid successor token.
  - Accepted trade-off: replay detection is less conclusive inside the window. See
    [ADR 0006](adr/0006-refresh-concurrency-session-switching-step-up.md).
- **An incoming refresh cookie is never proof of identity.** Logging in to a different account in
  the same browser replaces the cookie and creates a fresh session. It never revokes the other
  user's session ([ADR 0006](adr/0006-refresh-concurrency-session-switching-step-up.md)).
- **Uniform registration response.** Without an email channel, "email already registered" would
  reveal which accounts exist. Registration therefore always answers `202` with the same body.
- **Shared throttle state in MongoDB.** Redis is not installed, and no local installs are allowed.
  MongoDB is shared by every instance, so throttle counters there work across instances. A
  `ThrottleStore` interface keeps Redis a drop-in later. The coarse per-IP flood limiter is in
  memory and per process.

**Other protections in the design:**

- Argon2id (m = 19 MiB, t = 2, p = 1), with a concurrency limiter against CPU exhaustion.
- A dummy hash for unknown emails, so timing does not reveal account existence.
- Refresh tokens are stored only as SHA-256 hashes, with rotation inside a transaction
  (compare-and-swap on the session generation).
- CSRF defence on cookie endpoints: `SameSite=Strict`, an exact `Origin` match, and a custom
  header that forces a preflight.
- A new session ID on every login, so a session cannot be fixed in advance.
- Strict schemas, which reject `role` at registration.
- Permission-based authorization from a single role-to-permission matrix.
- **Step-up verification.**
  - A grant is valid for 300 s and is **single-use for every protected operation**.
  - It is consumed only after authentication, the permission check and request validation have
    passed ([ADR 0006](adr/0006-refresh-concurrency-session-switching-step-up.md)).
  - The session is revoked after 5 failed step-up or unlock attempts.
- An append-only security audit log that never stores secrets or raw IPs.

**Limitations that remain after Phase 1** (see [`limitations.md`](limitations.md)):

- Step-up is password-only until MFA in Batch 5.
- There is no password reset, because there is no email channel.
- There is no CAPTCHA.
- IP-based limits depend on `TRUST_PROXY` being set correctly.
- The audit log is append-only by application convention only.
- The auto-lock relies on the client reporting activity.

### Implementation notes (Sprint A, implemented 2026-12-12)

- **Access tokens:** HS256 only, verified against the injected clock; the payload holds only the
  user and session IDs. The role is always read from the database, so a role change takes effect
  on the next request.
- **Refresh tokens:** only a SHA-256 hash is stored. Rotation is a compare-and-swap on the
  session's generation inside a MongoDB transaction, so concurrent refreshes give one `200` and
  `409` for the rest; reuse outside the grace window revokes the session.
- **Bearer and cookie are kept apart:** bearer endpoints never read the refresh cookie, and cookie
  endpoints never accept a bearer token. Cookie endpoints require an allowed `Origin` **and**
  `X-Nexora-Client: web`.
- **Throttling** state is keyed by an HMAC of the email, device or IP, never stored in clear.
  Concurrent login attempts on one key are admitted one at a time (a lease), so parallel requests
  cannot check more passwords than the cooldown table allows. A developer test sends 12 parallel
  wrong passwords and verifies exactly 3 are checked.
- **Step-up grants** are spent with a single atomic update, so of two concurrent protected
  requests at most one succeeds.
- **Uniform failures:** an unknown email, a disabled account and a wrong password all cost one
  Argon2 verification and return the same `401` without cookies. A duplicate registration is
  hashed first and returns the same `202`.

## Web client and end-to-end hardening (Sprint C, reviewed 2026-12-13)

- **Token storage.** The access token (5 minutes) is held only in memory; the refresh token is an
  HttpOnly, `SameSite=Strict` cookie scoped to `/api/v1/auth` (`Secure` in production; the
  configuration refuses `COOKIE_SECURE=false` when `NODE_ENV=production`). A unit test scans the
  client source for any use of `localStorage`, `sessionStorage`, `indexedDB` or
  `document.cookie`, and the browser check confirms after sign-in that web storage holds no
  token and `document.cookie` shows no auth cookie. (The production bundle contains the word
  `sessionStorage` only inside react-router's own view-transition code, which stores no token.)
- **Cookie endpoints and CSRF.** Refresh, logout, lock and unlock require an allowed `Origin`
  and `X-Nexora-Client: web`. Probed live on 2026-12-13: a foreign Origin, a missing Origin and a
  missing header are each refused with `403`; a CORS preflight from a foreign origin receives no
  `Access-Control-Allow-Origin`.
- **Refresh concurrency.** One refresh at a time per page (single-flight) and per browser (Web
  Lock `nexora-refresh`); a `409 REFRESH_CONFLICT` is retried once. Verified in Chrome with three
  tabs opened at once and with access tokens expiring in three tabs at once: every refresh `200`,
  no reuse detected.
- **Inactivity.** After 15 minutes without input in any tab the client locks every tab and calls
  `POST /auth/lock`; the server applies its own idle rule as well. Verified in Chrome with a
  test-only clock (activity in one tab keeps the others unlocked).
- **Role isolation.** Customer routes, admin routes and their bundles are separated in the client;
  the API refuses cross-role calls (`403`) and other customers' objects (`404`).
- **Step-up.** Freeze/unfreeze, simulated deposit and reversal each require a fresh single-use
  grant (developer tests for all three). Password change requires one too.
- **Defect fixed (D1, 2026-12-13).** The client treated a `401 INVALID_CREDENTIALS` from step-up
  like an expired token: it refreshed, sent the same wrong password a second time and then signed
  the user out. That doubled the server's failure count (the session was revoked after the third
  mistake instead of the fifth). Now only token/session 401s are retried; a regression test
  covers it.
- **Demo credentials.** `npm run demo` runs strictly against an ephemeral in-memory database
  (never Atlas or `server/.env`) and bootstraps one demo admin (`DEMO_ADMIN_EMAIL` /
  `DEMO_ADMIN_PASSWORD`, defaulting to `admin@nexora.test` / `frigacloudnexus12345` for local
  evaluation). No demo credentials exist in `server/src/`, the client bundle, or `seed:admin`
  (which has no default credentials and requires interactive terminal input).

## Planned

- **Done in Sprint B:** object-level authorization (owner-filtered lookups, `NOT_FOUND` for
  other customers' resources) and mandatory `Idempotency-Key` on every money movement.
- **Batch 5: multi-factor authentication**
  - TOTP enrolment, recovery codes, step-up verification for high-value transfers.
- **Batch 6: real-time channel**
  - Socket.IO authenticated at handshake; users join only their own room; events sent after
    commit.
- **Batch 9: review**
  - Security review pass across the whole codebase, and a fresh dependency audit (see
    [Dependency audit](#dependency-audit)).

## Dependency audit

### Audit of 2026-12-10

- **Production dependencies:** `npm audit --omit=dev` reports **0 vulnerabilities** (116
  production packages).
- **Full tree, including development dependencies:** `npm audit` reports **18 moderate**, 0 low,
  0 high, 0 critical.

All 18 come from **two root packages inside the Jest test runner's dependency tree**: `glob` and
`minimatch`. The other 16 entries are Jest packages listed only because they depend, directly or
indirectly, on those two.

**Root packages and advisories**

- **`glob`** (affected range reported by npm: `<=14.0.5`). Installed copies:
  - `glob@13.0.7` via `jest@30.5.2 → @jest/core → @jest/reporters`, and also used by
    `jest-config` and `jest-runtime`.
  - `glob@10.5.0` via
    `jest@30.5.2 → @jest/core → @jest/transform → babel-plugin-istanbul@8.0.0 → test-exclude@7.0.2`.
  - Advisories:
    - [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4): AbortSignal
      cancellation bypass allows post-timeout filesystem traversal (`>=9.0.0 <13.0.7`; applies
      to the 10.5.0 copy).
    - [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c): `ignore`
      patterns lack the `braceExpandMax` limit applied to `pattern` (`>=13.0.5 <=14.0.5`;
      applies to the 13.0.7 copy).
    - [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g): absolute
      `ignore` pattern silently bypassed when the `root`/`cwd` path contains braces
      (`<=14.0.5`; applies to both copies).
- **`minimatch`** (affected range reported by npm: `7.0.0 - 11.0.7`). Installed copies:
  - `minimatch@10.2.6` via `glob@13.0.7` and via `test-exclude@7.0.2`.
  - `minimatch@9.0.9` via `glob@10.5.0` (inside `test-exclude`).
  - Advisories:
    - [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249): potential
      denial of service via globparts amplification (`>=7.0.0 <11.0.1`).
    - [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4):
      `minimatch.escape()` output matches more or less than the literal input
      (`>=7.4.0 <=11.0.7`).
  - Another copy in the tree, `minimatch@11.0.12`, is outside the affected range and is not
    flagged.

**Jest packages flagged only through those two (16):** `jest`, `jest-cli`, `@jest/core`,
`@jest/reporters`, `@jest/transform`, `@jest/expect`, `@jest/globals`, `jest-config`,
`jest-circus`, `jest-runner`, `jest-runtime`, `jest-snapshot`, `jest-resolve-dependencies`,
`babel-jest`, `babel-plugin-istanbul`, `test-exclude`. All are reported for `jest >=30.5.0`;
the project uses `jest@30.5.2`.

### Is any of this in production?

No. This was checked, not assumed:

- `jest` is declared only in `server/package.json` under `devDependencies`.
- `npm ls --omit=dev --all` contains no `jest`, `glob`, `minimatch`, `test-exclude` or
  `istanbul` package.
- No file in `server/src` or `server/scripts` imports `jest`, `@jest/*`, `glob` or `minimatch`.
- The client production build (`client/dist`) contains no code from these packages.

A production install (`npm ci --omit=dev`) therefore does not include them, and they never run
when the API serves requests.

### Remediation options considered

1. **`npm audit fix --force`.** npm's suggested fix moves `jest` from 30.5.2 to 30.4.2 (an older
   release, marked as a breaking change). **Not taken:** it swaps a tested version for an
   untested one, and our ES-module test setup has only been verified on 30.5.2.
2. **npm `overrides`** forcing `glob` and `minimatch` to patched versions inside Jest's tree.
   **Not taken now:** the patched majors may not be API-compatible with what Jest expects, so the
   test runner could break in subtle ways.
3. **Wait for an upstream Jest release** that depends on patched versions, then upgrade
   normally. **Chosen**, together with option 4.
4. **Accept and document the risk** for development use, with the revisit conditions below.
   **Chosen.**

### Decision

- **Decided:** 2026-12-10, by the project owner (option (a): record, do not downgrade, do not
  run `npm audit fix --force`).
- **Justification:**
  - Every affected package is a development dependency of the test runner, absent from the
    production dependency tree and from the client bundle.
  - The vulnerable code paths need attacker-controlled glob patterns, `ignore` patterns or
    directory names. In this project the patterns come only from our own Jest configuration,
    and Jest scans only this repository's files.
  - The available automatic fix trades a moderate, hard-to-reach risk for an untested change to
    the tool that produces our test evidence.

### What this does not mean

Development dependencies are **not risk-free**. They run with the developer's full user
permissions on the development machine, and in CI if CI is added. In particular:

- The denial-of-service advisories could still make a test run hang or slow down if a crafted
  pattern or directory name reached Jest, for example from an untrusted pull request.
- The `ignore`-bypass advisories could make the test tooling read files it was meant to skip.
- Development dependencies are a supply-chain risk in their own right: a compromised package
  would run on this machine whatever its audit status.

So: run tests only against trusted code, keep `node_modules` out of version control, and do not
run the test suite on untrusted contributions without isolation.

### Revisit the decision when any of these happens

- A Jest release depends on patched `glob` (`>14.0.5`) and `minimatch` (`>11.0.7`). Then upgrade
  Jest and re-run both test suites.
- `npm audit` reports any **high** or **critical** finding, in any dependency.
- Any affected package appears in `npm audit --omit=dev`, or in the production tree.
- Continuous integration is added (the test runner would then process pull-request content).
- Untrusted contributors gain write access, or test inputs come from outside the repository.
- Before final submission (Batch 9), as part of the security review: re-run `npm audit` and
  `npm audit --omit=dev` and update this section.

## Known gaps

See [`limitations.md`](limitations.md). In particular, rate limiting (Batch 1) will be per process
until a shared store is introduced.
