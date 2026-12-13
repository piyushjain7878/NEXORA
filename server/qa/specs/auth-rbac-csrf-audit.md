# QA scenarios — Authentication: RBAC, admin bootstrap, CSRF/Origin, session fixation, audit log

- **Module:** Authentication & sessions (Phase 1) — Area E: RBAC and privilege escalation, admin
  bootstrap, CSRF and Origin, session fixation, security audit log
- **Contract:** `docs/api/auth.md`, approved 2026-12-10 (sections 3, 4.1, 4.2, 4.3, 4.4, 4.6, 4.7,
  4.9, 4.11, 5, 6, 7, 8)
- **Requirements covered:** owner Phase 1 brief: roles CUSTOMER/ADMIN; no public admin registration;
  first admin only via `npm run seed:admin`, once; centralised permission-based authorization with
  no customer escalation; step-up for admin operations; Secure/HttpOnly cookies with CSRF
  protection; session fixation prevented; audit coverage with no secrets in records
- **Spec owner:** project owner
- **Designed by:** separate QA session
- **Designed without access to `server/src`:** yes
- **Date:** 2026-12-10

## Scenarios

Scenario IDs are permanent: never reuse or renumber an ID. Retire a scenario by marking it
**Withdrawn** with a reason, rather than deleting it.

Categories: functional, negative, edge, security, concurrency, regression.

### QA-AUTH-RBAC-001 — admin routes refuse callers without a valid token

- **Category:** negative
- **Requirement:** auth.md §4.11 (no valid token: 401), §5 (`401 UNAUTHENTICATED`)
- **Preconditions:** one registered customer exists (used as a target ID).
- **Steps:**
  1. `GET /admin/security-events` with no `Authorization` header.
  2. `POST /admin/users/:customerId/sessions/revoke` with no `Authorization` header.
  3. Repeat both with `Authorization: Bearer not-a-jwt`.
- **Expected result:** every request gets `401`, `error.code` `UNAUTHENTICATED`; the customer's
  sessions are not revoked.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-RBAC-002 — a customer is denied admin routes and authz_denied is recorded cleanly

- **Category:** security
- **Requirement:** auth.md §4.11 (customer: `403 FORBIDDEN` plus `authz_denied`), §6, §7
- **Preconditions:** customer C (signed in) and customer V (signed in, the victim).
- **Steps:**
  1. C calls `GET /admin/security-events` with C's bearer token.
  2. C calls `POST /admin/users/:V/sessions/revoke` with C's bearer token.
  3. Read `security_events` of type `authz_denied` for C's userId.
- **Expected result:** both get `403 FORBIDDEN`. Exactly two `authz_denied` events are recorded
  for C. None contains C's access token, password, refresh-cookie value or the text `Bearer `,
  and none has a key named password, token, cookie, authorization, headers or body. V's sessions
  are untouched and V's `/auth/me` is still `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-RBAC-003 — a customer with a fresh step-up still cannot use admin permissions

- **Category:** security
- **Requirement:** auth.md §4.9, §4.11, §6 (step-up is not a permission; routes check permissions)
- **Preconditions:** customer C and victim V, both signed in.
- **Steps:**
  1. C calls `POST /auth/step-up` with the correct password, which returns `200`.
  2. C calls `POST /admin/users/:V/sessions/revoke`, then `POST /admin/users/:C/sessions/revoke`.
  3. C calls `GET /admin/security-events`.
- **Expected result:** all three admin calls get `403 FORBIDDEN` (not `STEP_UP_REQUIRED`, not
  `200`). V's and C's sessions stay unrevoked.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-RBAC-004 — admin lists security events, paginated and newest first

- **Category:** functional
- **Requirement:** auth.md §4.11 (`audit:read`, paginated, newest first, item shape), §6
- **Preconditions:** admin bootstrapped with `bootstrapAdmin` and signed in. The clock advances
  1 s between actions. A customer registers and signs in, then one failed login follows.
- **Steps:**
  1. `GET /admin/security-events?page=1&pageSize=50`.
  2. `GET …?page=1&pageSize=2` and `GET …?page=2&pageSize=2`.
  3. `GET …?type=login_success`, then `GET …?userId=<adminId>`.
- **Expected result:**
  - Every call gets `200`.
  - The full list is ordered by `at`, newest first. Its first item is the `login_failure`. It
    includes `admin_bootstrap`, `register`, `login_success` and `login_failure`.
  - Each item has `id, type, outcome, severity, userId, sessionId, requestId, at, details`.
  - Page metadata reports `page` and `pageSize` as requested, and a total equal to the full count.
  - Pages 1 and 2 are the first two and the next two items of the full list, with no overlap.
  - The type filter returns only `login_success` items (exactly 2). The userId filter returns only
    the admin's events.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-RBAC-005 — admin session revocation requires a current step-up

- **Category:** security
- **Requirement:** auth.md §4.9 (`403 STEP_UP_REQUIRED`, 300 s validity), §4.11, §6
- **Preconditions:** admin signed in without a step-up. Customer T is signed in.
- **Steps:**
  1. Admin calls `POST /admin/users/:T/sessions/revoke`.
  2. Admin steps up (`200`). The clock advances 301 s. Admin refreshes (CSRF headers) to get a new
     access token.
  3. Admin calls `POST /admin/users/:T/sessions/revoke` again.
- **Expected result:** steps 1 and 3 both get `403 STEP_UP_REQUIRED`. T's sessions remain
  unrevoked in `auth_sessions`, and T's `/auth/me` is `200` after step 1.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-RBAC-006 — admin revocation with step-up kills the target's sessions; unknown user gives 404

- **Category:** functional
- **Requirement:** auth.md §4.11 (`200 { revokedCount }`, `404`), §4.3, §5, §7
  (`admin_sessions_revoked`)
- **Preconditions:** admin signed in. Customer T has two sessions (two browsers). Customer B is
  signed in as a bystander.
- **Steps:**
  1. Admin steps up, then calls `POST /admin/users/:T/sessions/revoke`.
  2. Call `/auth/me` with each of T's access tokens, and refresh with each of T's cookies.
  3. Revoke T again **without** a new step-up.
  4. Step up, then revoke T again.
  5. Step up, then revoke `0123456789abcdef01234567` (an unknown user); then revoke T once more
     without a new step-up.
- **Expected result:**
  - Step 1 gets `200`, `data` `{ revokedCount: 2 }`.
  - Every call in step 2 gets `401 UNAUTHENTICATED`, and all of T's `auth_sessions` have
    `revokedAt` set.
  - B's and the admin's `/auth/me` are still `200`.
  - Exactly one `admin_sessions_revoked` event names T.
  - Step 3 gets `403 STEP_UP_REQUIRED`: the grant from step 1 was single-use (owner decision
    2026-12-10).
  - Step 4 gets `200 { revokedCount: 0 }`.
  - Step 5: the unknown user gets `404 NOT_FOUND`, and the follow-up gets `403 STEP_UP_REQUIRED`.
    A grant accepted for authorization is spent even when the operation then fails.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-RBAC-007 — /auth/me reports exactly the role's permissions

- **Category:** security
- **Requirement:** auth.md §4.7, §6 (permission matrix)
- **Preconditions:** one customer and the bootstrapped admin, both signed in.
- **Steps:**
  1. `GET /auth/me` as the customer.
  2. `GET /auth/me` as the admin.
- **Expected result:**
  - Customer: `role` `CUSTOMER`, permissions exactly `self:profile:read`, `self:password:change`,
    `self:session:read` and `self:session:revoke`. No `audit:read`, `user:read:any`,
    `session:revoke:any` or `user:manage`.
  - Admin: `role` `ADMIN`, permissions exactly all eight from §6.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-RBAC-008 — admin bootstrap succeeds once and only once

- **Category:** security
- **Requirement:** auth.md §6 (seed:admin: same policy, succeeds once, later runs change nothing),
  §7 (`admin_bootstrap`), §8 (`system_bootstrap`)
- **Preconditions:** empty database.
- **Steps:**
  1. `bootstrapAdmin` with password `password` (fails the policy).
  2. `bootstrapAdmin` with a valid admin, then sign in.
  3. `bootstrapAdmin` with a different email. Then `bootstrapAdmin` with the same email, a new name
     and a new password.
  4. Sign in as the admin with the new password.
- **Expected result:**
  - Step 1 rejects, leaving no `system_bootstrap` document and no ADMIN.
  - Both step 3 calls reject.
  - Afterwards:
    - exactly one `system_bootstrap` document (`_id: "admin"`) and exactly one user with role
      ADMIN;
    - the second email does not exist, and the admin's name is unchanged;
    - exactly one successful `admin_bootstrap` event exists, for the admin's userId, with no
      password in it.
  - Step 4 gets `401 INVALID_CREDENTIALS`; the original password still works.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-RBAC-009 — public registration can never produce or take over an admin

- **Category:** security
- **Requirement:** auth.md §2 (unknown fields rejected, incl. role/status/permissions/isAdmin),
  §4.1, §6
- **Preconditions:** none, then the bootstrapped admin for the takeover step.
- **Steps:**
  1. `POST /auth/register` with an extra `role: "ADMIN"`, `role: "admin"`, `isAdmin: true`,
     `permissions: [...]` or `status: "ACTIVE"` (one test each).
  2. A plain registration.
  3. Register `ROOT.ADMIN@QA.TEST` (the admin's email, different case) with another password.
- **Expected result:**
  - Step 1 gets `400 VALIDATION_ERROR`; no user is created and no ADMIN exists.
  - Step 2 gets `202`, and the stored role is `CUSTOMER`.
  - Step 3 gets `202` with the same body as a fresh registration. Afterwards there is still one
    admin user, with role ADMIN and its name unchanged. The attacker's password gets
    `401 INVALID_CREDENTIALS`, and the original password signs in as `ADMIN`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-CSRF-001 — refresh and logout refuse requests without the CSRF conditions

- **Category:** security
- **Requirement:** auth.md §3 (Origin exactly allowed AND `X-Nexora-Client: web`, else
  `403 FORBIDDEN` plus `csrf_rejected`), §4.3, §4.4
- **Preconditions:** a signed-in customer whose cookie jar holds `nexora_rt`.
- **Steps:**
  1. `POST /auth/refresh` (then, separately, `POST /auth/logout`) with the jar's cookie and each
     of these header sets:
     - no Origin;
     - a foreign Origin;
     - the allowed Origin with `https:` in place of `http:`;
     - the allowed Origin with `.evil.example` appended;
     - `Origin: null`;
     - no `X-Nexora-Client`;
     - `X-Nexora-Client: mobile`.
  2. Retry with the correct headers.
- **Expected result:** each request in step 1 gets `403 FORBIDDEN` and no `nexora_rt` Set-Cookie,
  and `csrf_rejected` grows by exactly 1.
  - Refresh: no new `refresh_tokens` document, and the jar's cookie still refreshes (`200`) in
    step 2.
  - Logout: the session is not revoked and the access token still works. Then a correct logout
    gets `204` and the token gets `401`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-CSRF-002 — lock and unlock refuse requests without the CSRF conditions

- **Category:** security
- **Requirement:** auth.md §3, §4.6
- **Preconditions:** a signed-in customer. For unlock, the session has been locked with correct
  headers.
- **Steps:**
  1. `POST /auth/lock` with each bad header set from QA-AUTH-CSRF-001.
  2. `POST /auth/unlock` with the correct password and each bad header set.
  3. Retry each with correct headers.
- **Expected result:** each request in steps 1 and 2 gets `403 FORBIDDEN`, and `csrf_rejected`
  grows by 1.
  - Lock: `lockedAt` stays empty, and `/auth/me` is still `200`.
  - Unlock: there is no `nexora_rt` Set-Cookie and `lockedAt` stays set. `/auth/me` is still
    `401 SESSION_LOCKED`.
  - The correct-header retries succeed: lock `204`, unlock `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-CSRF-003 — login and registration enforce Origin only when present

- **Category:** security
- **Requirement:** auth.md §3 (login/registration: a present but disallowed Origin gives 403; no
  Origin is allowed), §4.1, §4.2
- **Preconditions:** none.
- **Steps:**
  1. Register with each bad Origin: foreign, `null`, suffix-spoofed, scheme-mismatched.
  2. Register with no Origin. Then log in with each bad Origin and valid credentials.
  3. Log in with no Origin, then with the allowed Origin.
- **Expected result:** in step 1 every request gets `403 FORBIDDEN` and no user is created. In
  step 2, registration gets `202`; every login gets `403 FORBIDDEN`, with no `nexora_rt`, no
  `auth_sessions` document and no `login_success`. In step 3, both logins get `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-CSRF-004 — every login creates a new session; re-login in the same browser revokes the old one

- **Category:** security
- **Requirement:** auth.md §4.2 (new session ID and token each login; a valid `nexora_rt` on
  the request revokes that session), §4.3, §5
- **Preconditions:** a registered customer and one cookie jar.
- **Steps:**
  1. Log in (session S1, cookie R1, token A1).
  2. Log in again with the same jar (S2, R2, A2).
  3. Refresh with R1. Call `/auth/me` with A1 and with A2. Refresh with the jar.
- **Expected result:**
  - S2 ≠ S1 and R2 ≠ R1, and S1 has `revokedAt` set.
  - R1 refresh gets `401 UNAUTHENTICATED`, and A1 gets `401 UNAUTHENTICATED`.
  - A2 gets `200`, and the jar refresh gets `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-CSRF-005 — a planted or foreign refresh cookie is never adopted or revoked (fixation)

- **Category:** security
- **Requirement:** auth.md §3 (`nexora_rt` is server-generated), §4.2 (an incoming cookie is never
  proof of identity; another user's session is never revoked at login; owner decision
  2026-12-10), §8 (`tokenHash` is the SHA-256 of the cookie)
- **Preconditions:** victim V registered. Attacker M registered and signed in (cookie RM).
- **Steps:**
  1. V logs in with a request carrying `nexora_rt=<attacker-chosen value>`.
  2. V logs in with a request carrying `nexora_rt=RM`.
  3. Refresh with the planted value and with RM. Refresh with V's new cookie, then call
     `/auth/me` with the new access token.
- **Expected result:**
  - Both logins get `200` and issue a `nexora_rt` different from the planted value and from RM,
    with `Path=/api/v1/auth`, so the browser's cookie is replaced.
  - No `refresh_tokens` document hashes to the planted value, and the planted value gets
    `401 UNAUTHENTICATED`.
  - V's new session ID differs from M's.
  - **M's session is not revoked**, and RM still refreshes with `200` from M's own browser.
    Logging into one account never revokes another user's session.
  - V's new cookie gets `200`, and `/auth/me` is V.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-CSRF-006 — refresh and device cookies carry the required attributes

- **Category:** security
- **Requirement:** auth.md §3 (cookie flags, Max-Age, cleared on logout; Secure dropped only in
  test)
- **Preconditions:** a registered customer. The QA app runs with `COOKIE_SECURE=false`.
- **Steps:**
  1. Log in. Inspect `Set-Cookie` and the body.
  2. Refresh. Inspect `Set-Cookie`.
  3. Log out. Inspect `Set-Cookie`.
- **Expected result:**
  - `nexora_rt`: `HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth`, `Max-Age=86400` at login
    and after refresh.
  - `nexora_dev`: `HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth`, `Max-Age=15552000`.
  - The refresh-token value never appears in a response body.
  - Logout sets `nexora_rt` with `Max-Age=0`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-CSRF-007 — CORS allows the web client's header only for the allowed origin

- **Category:** security
- **Requirement:** auth.md §3 (`X-Nexora-Client` in CORS allowed headers; only allowed origins)
- **Preconditions:** none.
- **Steps:**
  1. `OPTIONS /auth/refresh` from the allowed Origin, with `Access-Control-Request-Method: POST`
     and `Access-Control-Request-Headers: content-type,x-nexora-client`.
  2. The same preflight from `https://evil.example`.
  3. `POST /auth/login` from `https://evil.example`.
- **Expected result:**
  1. `200` or `204`. `Access-Control-Allow-Origin` equals the allowed origin exactly, and
     `Access-Control-Allow-Headers` includes `x-nexora-client`.
  2. No `Access-Control-Allow-Origin` header.
  3. `403`, with no `Access-Control-Allow-Origin` header.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-AUD-001 — a full sign-in journey is fully audited

- **Category:** functional
- **Requirement:** auth.md §7 (event types and fields), owner brief (audit coverage)
- **Preconditions:** empty database. The clock advances 1 s between steps.
- **Steps:**
  1. Register.
  2. Log in with a wrong password.
  3. Log in.
  4. Refresh.
  5. Log out.
  6. Read `security_events`.
- **Expected result:**
  - Exactly one each of `register`, `login_success`, `token_rotated` and `logout` carries the
    user's ID. The last three carry the session's ID.
  - At least one `login_failure` (outcome `failure`) exists. `login_success` has outcome
    `success`.
  - Events are in journey order.
  - Every event has:
    - `outcome` in {success, failure, blocked};
    - `severity` in {info, warning, high};
    - a string `requestId` and an `at`;
    - an `ipHash` that is not the raw IP.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-AUD-002 — no security event contains a secret or a raw IP

- **Category:** security
- **Requirement:** auth.md §7 (never stored: passwords, tokens, cookie values, token hashes, raw
  IPs), §8
- **Preconditions:** a customer from IP `198.51.100.77`.
- **Steps:**
  1. Register.
  2. Fail a login with password W.
  3. Log in (A1, R1, device cookie D).
  4. Refresh (A2, R2).
  5. Fail a step-up with W2, then step up successfully.
  6. Lock, then unlock (A3, R3).
  7. Call an admin route (denied).
  8. Refresh from a foreign Origin (CSRF rejected).
  9. Log out.
  10. Dump all `security_events`.
- **Expected result:**
  - Events of all eleven journey types are present, and `sha256(R1)` is among the stored
    `tokenHash` values. This shows the check below is not vacuous.
  - No event's serialised form contains any of these:
    - the password, W or W2;
    - A1, A2 or A3;
    - R1, R2, R3 or D;
    - any stored `tokenHash`;
    - `198.51.100.77`.
  - No event has a key named password, token, cookie, authorization, headers, body or ip.
- **Status:** Approved, frozen 2026-12-10

## Change log

Only the spec owner changes a scenario. Record every change here and in `docs/qa-results.md`.

- 2026-12-10 — QA-AUTH-RBAC-001…009, QA-AUTH-CSRF-001…007, QA-AUTH-AUD-001…002 — initial draft
  from auth.md (2026-12-10) and the owner's Phase 1 brief; separate QA session
- 2026-12-10 — QA-AUTH-RBAC-006 (single-use step-up), QA-AUTH-CSRF-005 (another user's planted cookie is replaced, never revoked) — changed by owner decision; applied by Code0 as directed. See phase-1-auth.md and ADR 0006.
- 2026-12-10 — all scenarios — approved and frozen by the owner
