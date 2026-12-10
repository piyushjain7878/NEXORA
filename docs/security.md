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

## Planned

- **Batch 1: authentication and sessions (OWASP API2, ASVS V2/V3)**
  - Argon2id password hashing; generic login errors that do not reveal whether an email exists.
  - Short-lived access JWT (algorithm pinned) plus a rotating refresh token in an `httpOnly`,
    `Secure`, `SameSite=Strict` cookie, stored only as a hash; reuse of an old refresh token
    revokes the whole session family.
  - Logout and logout-everywhere; session listing.
  - Rate limiting per IP and per account, with lockout and backoff (brute force, and Argon2 CPU
    cost as a denial-of-service lever).
  - Role-based access control (customer, admin) enforced on the server for every route.
  - Security audit log.
- **Batch 2–3: object-level authorization (OWASP API1)**
  - Every account, transaction and beneficiary lookup filtered by owner; other customers'
    resources answer `NOT_FOUND`. Dedicated tests per endpoint.
- **Batch 3: duplicate transactions**
  - Mandatory `Idempotency-Key` on money movement.
- **Batch 5: multi-factor authentication**
  - TOTP enrolment, recovery codes, step-up verification for high-value transfers.
- **Batch 6: real-time channel**
  - Socket.IO authenticated at handshake; users join only their own room; events sent after
    commit.
- **Batch 9: review**
  - Security review pass across the whole codebase and dependency audit.

## Known gaps

See [`limitations.md`](limitations.md). In particular: the development dependency tree reported
18 moderate vulnerabilities at install time that have not been audited yet, and rate limiting
(Batch 1) will be per process until a shared store is introduced.
