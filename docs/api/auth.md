# Authentication and sessions API (Phase 1)

- **Status:** contract, approved for implementation on 2026-12-10. The code is not built yet.
- **Scope:** customer registration, login, sessions, refresh-token rotation, logout, auto-lock,
  step-up verification, password change, permissions, a minimal admin surface, and the security
  audit log.
- **Audience:** frontend developers and the independent QA author. QA scenarios are designed from
  this document and the owner's Phase 1 brief, not from the implementation
  ([ADR 0005](../adr/0005-independent-qa.md)).

Everything here follows [`conventions.md`](conventions.md): base path `/api/v1`, the response
envelope, strict request schemas, and stable error codes. The numbers in this document are the
contract. A change to them is a contract change and is recorded in this file.

## 1. Policy values

**Access token:**

- lifetime: **300 s** (5 minutes);
- never later than the session's absolute expiry.

**Refresh token (session) lifetimes:**

- **Idle lifetime: 24 h**, measured from the last login, refresh or unlock. Each of these sets it
  to `min(now + 24 h, absolute expiry)`.
- **Absolute lifetime: 7 days** from login. Nothing ever extends it.

**Auto-lock:**

- **Server lock: 15 minutes** after the last recorded activity.
- Activity is recorded with **60 s** granularity. A session is therefore guaranteed active at
  14 minutes of inactivity and guaranteed locked at 16 minutes.

**Concurrent-refresh grace:**

- **10 s**, once per rotation (section 4.3).

**Step-up:**

- A successful step-up is valid for **300 s**.
- Step-up and unlock share one per-session failure counter. The **5th consecutive failure
  revokes the session**.

**Login delays (cooldowns):** after _f_ consecutive failures on a key, the next attempt on that
key is accepted only once `delay(f)` has passed since the last failure. Earlier attempts get
`429` and their password is **not checked**.

| _f_ (failures) | Wait before next attempt |
| -------------- | ------------------------ |
| 1–2            | none                     |
| 3              | 2 s                      |
| 4              | 5 s                      |
| 5              | 15 s                     |
| 6              | 30 s                     |
| 7 or more      | 60 s (maximum)           |

- **No permanent lockout.** The longest wait is 60 s.
- **Decay:** a key's failure count resets to 0 when 15 minutes have passed since its last failure.
- **Success:** a successful login resets the key that was used (A or B below). It does not reset
  the IP key (C).

**Throttling keys:** a login attempt must pass every key that applies to it.

- **A. Email, unrecognised device.**
  - Key: the normalised email.
  - Applies when the request has no valid device cookie for that account.
  - Uses the table above.
  - Applies identically whether or not an account exists for the email.
- **B. Email, recognised device.**
  - Key: the normalised email plus the device ID.
  - Applies when the request has a valid device cookie (`nexora_dev`) issued to **that same
    account**.
  - Uses the table above, counted separately from A.
- **C. Client IP**, counting failures across all emails:

  | _f_ (failures) | Wait before next attempt |
  | -------------- | ------------------------ |
  | 1–9            | none                     |
  | 10–19          | 2 s                      |
  | 20–29          | 15 s                     |
  | 30 or more     | 60 s                     |

  Same decay rule.

**Other limits:**

- **Registration:** 10 accepted registration requests per client IP per rolling hour.
- **Coarse limiter:** 60 requests per minute per client IP across all `/auth/*` endpoints.

## 2. Input rules

**Email:**

- A string of at most 254 characters in normal email format.
- It is **normalised** for lookup and throttling: Unicode NFKC, trimmed, then lowercased. So
  `Alice@Example.com`, `alice@example.com` and the full-width `ａｌｉｃｅ@example.com` are the
  same identifier.
- The display copy is stored trimmed, as typed.

**fullName:**

- 1–100 characters after trimming.
- No control characters.

**Password, at registration and password change:**

- Unicode NFKC normalisation is applied first. The length is counted in Unicode code points after
  normalisation.
- **15–128 characters.** A longer password is rejected, **never truncated**. Spaces are allowed
  and are not trimmed.
- No composition rules: no required digits, symbols or mixed case.
- **Rejected** (case-insensitively) if any of these apply:
  - it appears in the bundled offline breach-derived list (the NCSC top 100,000);
  - it matches a list entry once leading and trailing digits and symbols are stripped and
    repeated characters collapsed;
  - it is a single repeated character;
  - it contains a run of 8 or more sequential characters (for example `abcdefgh`, `12345678`);
  - it contains the email's local part (when that is 3 or more characters);
  - it contains `nexora`.
- A policy failure gives `400 VALIDATION_ERROR` with `details[].path` set to `body.password`, or
  `body.newPassword` for a password change.

**Password at login, step-up and unlock:**

- Any string of 1–1024 characters.
- Policy rules are **not** applied, and a wrong or over-long password is simply a failed attempt.

**Unknown fields:** rejected with `400 VALIDATION_ERROR`. That includes `role`, `status`,
`permissions` and `isAdmin` at registration.

## 3. Cookies, headers and CSRF

**Cookies:**

- **`nexora_rt`: the refresh token.**
  - Opaque random value with 256 bits of entropy.
  - Flags: `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/v1/auth`.
  - `Max-Age` is the number of seconds until the earlier of the idle and absolute expiry.
  - It changes on every successful refresh and unlock.
  - It is cleared (`Max-Age=0`) on logout, logout-all, reuse detection, and any refresh against a
    revoked or expired session.
- **`nexora_dev`: the recognised-device marker.**
  - A signed value bound to one user ID.
  - Flags: `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/v1/auth`, `Max-Age` 180 days.
  - Set on every successful login.
  - Not cleared on logout.
  - It is not a credential. It only selects throttling key B.
- **Secure flag outside production.** `COOKIE_SECURE=false` drops the `Secure` flag. That is
  allowed only when `NODE_ENV` is `development` or `test`, and the QA app runs with it.

**CSRF protection on cookie endpoints.** These endpoints are `refresh`, `logout`, `lock` and
`unlock`. They are processed only if **both** of these hold:

- the `Origin` header is present and exactly equals an allowed client origin;
- the header `X-Nexora-Client: web` is present.

Otherwise the response is `403 FORBIDDEN` and a `csrf_rejected` audit event is recorded.

**Login and registration** are rejected with `403 FORBIDDEN` if an `Origin` header is present and
not allowed. They are allowed without `Origin`, for non-browser clients.

**Every other endpoint** authenticates with `Authorization: Bearer <accessToken>` only. Cookies are
never accepted as authentication there.

`X-Nexora-Client` is added to the CORS allowed request headers. Every `429` carries a `Retry-After`
header: whole seconds, rounded up.

## 4. Endpoints

All paths are under `/api/v1`.

### 4.1 `POST /auth/register` (public)

Request: `{ "email", "fullName", "password" }`.

**`202`.** Always the same body, whether the account was created now or the email was already
registered:

```json
{
  "success": true,
  "data": {
    "status": "accepted",
    "message": "If this email address can be registered, the account is ready. Please sign in."
  }
}
```

- The new account always has the role **CUSTOMER**.
- No session or cookie is created. The client signs in separately.
- A duplicate registration changes nothing: not the existing password, name or role.

**Other responses:**

- `400 VALIDATION_ERROR`: a field or the password policy failed. The same rules apply whether
  the email exists or not.
- `403 FORBIDDEN`: a disallowed `Origin`.
- `429 RATE_LIMITED`.

### 4.2 `POST /auth/login` (public)

Request: `{ "email", "password" }`.

**`200`:**

```json
{
  "success": true,
  "data": {
    "accessToken": "<JWT>",
    "accessTokenExpiresAt": "2026-12-10T12:05:00.000Z",
    "user": { "id": "<24 hex>", "email": "...", "fullName": "...", "role": "CUSTOMER" },
    "session": { "id": "<uuid>", "absoluteExpiresAt": "2026-12-17T12:00:00.000Z" }
  }
}
```

It sets `nexora_rt` and `nexora_dev`. Each login creates a **new** session with a new ID and a
new refresh token. If the request carried a valid `nexora_rt`, that earlier session is revoked.

**`401 INVALID_CREDENTIALS`:** message `"Email or password is incorrect."`. The body, status and
headers are identical when:

- the email is unknown;
- the password is wrong;
- the account is disabled.

**Other responses:**

- `400 VALIDATION_ERROR`
- `403 FORBIDDEN`: a disallowed `Origin`.
- `429 RATE_LIMITED` with `Retry-After`: a cooldown or the coarse limit. The body is identical
  for existing and unknown emails.
- `503 SERVICE_UNAVAILABLE`: the password-hashing queue is full (overload protection).

### 4.3 `POST /auth/refresh` (cookie, CSRF-guarded)

No body.

**`200`:** `{ accessToken, accessTokenExpiresAt }`, plus a **new** `nexora_rt`. The idle expiry
moves to `min(now + 24 h, absolute expiry)`. The absolute expiry never changes.

**`401 UNAUTHENTICATED`** (clears `nexora_rt`) when the cookie is:

- missing or unknown;
- for a revoked session;
- past its idle or absolute expiry.

**`401 SESSION_LOCKED`:** the session is locked (section 4.6). The cookie is kept, and the client
must unlock.

**`409 REFRESH_CONFLICT`:** the presented token is the one rotated **most recently**, its rotation
was **at most 10 s ago**, and this is the **first** time it has been presented since then. No
tokens are returned and nothing is revoked. The client retries once with the current cookie.

**Reuse.** These cases count as reuse:

- presenting a rotated token again after the 10 s window;
- presenting it a second time within the window;
- presenting any older token.

On reuse:

- the **whole session is revoked**, including its newest token;
- the response is `401 UNAUTHENTICATED` and `nexora_rt` is cleared;
- a `refresh_token_reuse` event of severity `high` is recorded.

**Concurrency:**

- Of any number of concurrent refreshes with the same current token, **exactly one** succeeds.
- At most one valid successor token ever exists.
- The others get `409` or `401` as above.

### 4.4 `POST /auth/logout` (cookie, CSRF-guarded)

- Revokes the session that owns the presented `nexora_rt`: its current token or the token it just
  rotated from.
- Always returns `204` and clears `nexora_rt`, even with no cookie or an unknown cookie.
- Access tokens of the revoked session are rejected immediately afterwards.

### 4.5 `POST /auth/logout-all` (bearer)

- Revokes **every** session of the user, including the current one.
- Returns `204` and clears `nexora_rt`.

### 4.6 Lock, activity and unlock

**Server lock:**

- **Activity.** Every successful bearer-authenticated request counts as activity, including
  `POST /auth/activity`. Login and unlock set it as well. A refresh does **not** count.
- **When a session is locked.** It is locked when 15 minutes pass without recorded activity, or
  when the client calls `POST /auth/lock`.
- **Effect of a lock:**
  - bearer requests return `401 SESSION_LOCKED`;
  - refresh returns `401 SESSION_LOCKED`.
- **A lock is not expiry.** The session can still be unlocked until its idle or absolute
  expiry.

**`POST /auth/activity`** (bearer): `204`. The frontend sends it at most once a minute while the
user is active.

**`POST /auth/lock`** (cookie, CSRF-guarded): locks the session that owns the cookie. It always
returns `204`.

**`POST /auth/unlock`** (cookie, CSRF-guarded). Request: `{ "password" }`.

- **`200`:** `{ accessToken, accessTokenExpiresAt }` and a new `nexora_rt`. The lock is cleared,
  activity is recorded, and the idle expiry is extended.
- **`401 INVALID_CREDENTIALS`:** a wrong password. This counts toward the per-session failure
  counter.
- **5th consecutive failure:** the session is revoked, the response is `401 UNAUTHENTICATED`, and
  `nexora_rt` is cleared.
- **`401 UNAUTHENTICATED`:** the session is unknown, revoked or expired.
- **`429 RATE_LIMITED`:** the per-session cooldown, using the table in section 1.

### 4.7 `GET /auth/me` (bearer)

**`200`:**

```json
{
  "success": true,
  "data": {
    "user": {
      "id": "...",
      "email": "...",
      "fullName": "...",
      "role": "CUSTOMER",
      "permissions": ["self:profile:read", "..."]
    },
    "session": {
      "id": "<uuid>",
      "authenticatedAt": "...",
      "idleExpiresAt": "...",
      "absoluteExpiresAt": "...",
      "stepUpValidUntil": null
    }
  }
}
```

### 4.8 Sessions (bearer)

**`GET /auth/sessions`: `200`.**

- Lists the caller's sessions that are not revoked and not expired, newest first.
- Each entry: `{ id, createdAt, lastActiveAt, absoluteExpiresAt, userAgent, current }`.
- `userAgent` is truncated to 200 characters.
- Token hashes and IPs are never returned.

**`DELETE /auth/sessions/:sessionId`:**

- **`204`:** the session was revoked.
- **`404 NOT_FOUND`:** the session does not exist, belongs to another user, is already revoked, or
  the ID is malformed.
- Revoking the current session is allowed.

### 4.9 Step-up (bearer)

**`POST /auth/step-up`.** Request: `{ "password" }`.

- **`200`:** `{ stepUpValidUntil }` (now + 300 s).
- **`401 INVALID_CREDENTIALS`.** Failures share the per-session counter with unlock. The **5th
  consecutive failure** revokes the session and returns `401 UNAUTHENTICATED`.
- **`429 RATE_LIMITED`:** the per-session cooldown.

**Operations that require step-up** return `403 STEP_UP_REQUIRED` when there has been no
successful step-up in the last 300 s. Phase 1 has two:

- password change;
- admin session revocation.

Later phases add high-value transfers, beneficiary changes and MFA settings. Some operations
**consume** the step-up: after one use, the next operation needs a new step-up. In Phase 1,
password change consumes it.

### 4.10 `POST /auth/password` (bearer, step-up required)

Request: `{ "currentPassword", "newPassword" }`.

**`204`.** On success:

- the password is replaced;
- **every other session** of the user is revoked; the current session stays signed in;
- the step-up is consumed.

**Other responses:**

- `400 VALIDATION_ERROR`: `newPassword` fails the policy, or equals the current password.
- `401 INVALID_CREDENTIALS`: `currentPassword` is wrong. This counts toward the per-session
  failure counter.
- `403 STEP_UP_REQUIRED`.

### 4.11 Admin (bearer)

**`GET /admin/security-events?type=&userId=&page=&pageSize=`**

- Requires the permission `audit:read`.
- **`200`:** a paginated list, newest first. Items are
  `{ id, type, outcome, severity, userId, sessionId, requestId, at, details }`.
- `details` never contains passwords, tokens, cookies, token hashes or full IP addresses.

**`POST /admin/users/:userId/sessions/revoke`**

- Requires the permission `session:revoke:any` **and** a step-up within the last 300 s.
- **`200`:** `{ revokedCount }`.
- **`404`:** the user is unknown.

**Responses for callers without access:**

- no valid token: `401`;
- a customer (missing permission): `403 FORBIDDEN`, and an `authz_denied` event is recorded.

## 5. Errors used by this API

- `400 VALIDATION_ERROR`
- `401 UNAUTHENTICATED`: no valid token or session, or the session is expired or revoked.
- `401 INVALID_CREDENTIALS`: wrong email or password, or a wrong password at step-up or unlock.
- `401 SESSION_LOCKED`
- `403 FORBIDDEN`: missing permission, or a CSRF or `Origin` rejection.
- `403 STEP_UP_REQUIRED`
- `404 NOT_FOUND`
- `409 REFRESH_CONFLICT`
- `429 RATE_LIMITED`: with `Retry-After`.
- `503 SERVICE_UNAVAILABLE`

An access token that is expired, malformed, signed with another key or algorithm, or whose
session is revoked gives `401 UNAUTHENTICATED`. Authorization uses the **role stored in the
database** at the time of the request, never a role claimed in the token.

## 6. Roles and permissions

Routes check permissions, never role names.

| Permission             | CUSTOMER | ADMIN          | AUDITOR (reserved, not assignable) |
| ---------------------- | -------- | -------------- | ---------------------------------- |
| `self:profile:read`    | yes      | yes            | yes                                |
| `self:password:change` | yes      | yes            | yes                                |
| `self:session:read`    | yes      | yes            | yes                                |
| `self:session:revoke`  | yes      | yes            | yes                                |
| `audit:read`           | no       | yes            | yes                                |
| `user:read:any`        | no       | yes            | yes                                |
| `session:revoke:any`   | no       | yes (+step-up) | no                                 |
| `user:manage`          | no       | yes (+step-up) | no                                 |

**How roles are assigned:**

- Public registration always produces CUSTOMER.
- No Phase 1 endpoint can change a role.
- The first ADMIN is created only by `npm run seed:admin`:
  - it requires an interactive terminal;
  - it prompts for the password twice without echoing it;
  - it applies the same password policy;
  - it succeeds **once**, and every later run fails without changing anything.

## 7. Security audit events

Events are stored in `security_events` and never updated or deleted by the application. Fields:

- `type`
- `outcome`: `success`, `failure` or `blocked`.
- `severity`: `info`, `warning` or `high`.
- `userId`
- `sessionId`
- `requestId`
- `at`
- `ipHash`
- `userAgent`
- `details`

**Event types:**

- **Registration and login:** `register`, `login_success`, `login_failure`, `login_throttled`,
  `suspicious_login`.
- **Refresh:** `token_rotated`, `refresh_failure`, `refresh_race`, `refresh_token_reuse`
  (severity `high`).
- **Sign-out and session revocation:** `logout`, `logout_all`, `session_revoked`,
  `admin_sessions_revoked`.
- **Lock and unlock:** `session_locked`, `session_unlocked`, `unlock_failure`.
- **Step-up and password change:** `step_up_success`, `step_up_failure`, `password_changed`,
  `password_change_failure`.
- **Authorization and CSRF:** `authz_denied`, `csrf_rejected`.
- **Bootstrap:** `admin_bootstrap`.

**Never stored in any event:** passwords, access or refresh tokens, cookie values, token hashes,
or raw IP addresses (they are stored as keyed hashes).

## 8. Observable storage (for QA evidence)

QA may read, never write, these collections through the QA support layer:

- **`users`:** `email`, `emailNormalized`, `fullName`, `role`, `status`.
- **`user_credentials`:** `userId`, `passwordHash`. The hash is an Argon2id string
  starting `$argon2id$`.
- **`auth_sessions`:**
  - `_id` (UUID), `userId`;
  - `authenticatedAt`, `absoluteExpiresAt`, `idleExpiresAt`;
  - `lastActivityAt`, `lockedAt`;
  - `revokedAt`, `revokedReason`;
  - `currentGeneration`.
- **`refresh_tokens`:** `tokenHash`, `sessionId`, `generation`, `rotatedAt`.
  - No document contains the plaintext refresh token.
  - `tokenHash` is the lowercase hex SHA-256 of the cookie value.
- **`security_events`:** as in section 7.
- **`system_bootstrap`:** at most one document, with `_id: "admin"`.

## 9. QA support seams

These are test-only and are provided by `server/qa/support`. They contain no expected results.

- **Clock.** QA starts the app with a controllable clock and can set or advance time. Every
  expiry, delay, decay and lock rule in this document reads that clock.
- **Client IP.**
  - The QA app can start with `trustProxy: 1`. Each request's IP is then taken from
    `X-Forwarded-For`, so QA can simulate many IPs.
  - With the production default (`trustProxy: 0`), `X-Forwarded-For` is ignored and the socket
    address is used.
- **Admin bootstrap.** A support helper runs the same bootstrap routine as `npm run seed:admin`,
  without the terminal prompt.
- **Read-only database inspection** of the collections in section 8.
- **Coarse limiter.** Its limit can be raised for scenarios that are not about it.
