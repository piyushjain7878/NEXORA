# QA scenarios — Authentication: logout, session revocation, lock/unlock, step-up, password change

- **Module:** Authentication & sessions, Phase 1, Area D (logout, logout-all, session revocation,
  server lock and unlock, step-up verification, password change)
- **Contract:** [`docs/api/auth.md`](../../../docs/api/auth.md), approved 2026-12-10 (sections 1,
  3, 4.4–4.10, 5, 7, 8)
- **Requirements covered:** owner Phase 1 brief: session revocation (individual and all devices);
  logout revokes the current session; expired, revoked or invalid refresh tokens are rejected;
  15-minute auto-lock enforced by the server, where a lock is not expiry and unlocking needs the
  password; step-up for sensitive operations, distinct from ordinary authentication; the
  password-change workflow
- **Spec owner:** project owner
- **Designed by:** separate QA session
- **Designed without access to `server/src`:** yes
- **Date:** 2026-12-10

## Conventions used in these scenarios

- QA app: `startQaApp({ trustProxy: 1, authRateLimitPerMinute: 10000, startTime:
'2027-01-01T00:00:00.000Z' })`. The clock is frozen and only moves when advanced. Each user has
  its own `X-Forwarded-For` address.
- A "device" is a separate login with its own `nexora_rt` value. Cookie endpoints (`refresh`,
  `logout`, `lock`, `unlock`) are sent with the allowed `Origin` and `X-Nexora-Client: web`.
- "Cleared" means a `Set-Cookie: nexora_rt=…; Max-Age=0` header in the response (section 3).
- Passwords: P1 = current, P2 = new, PW = a wrong password. All satisfy section 2 unless stated.

## Scenarios

### QA-AUTH-REV-001 — Logout revokes the current session immediately

- **Category:** functional
- **Requirement:** auth.md §4.4, §3 (cookie cleared on logout), §5; owner: logout revokes the
  current session
- **Preconditions:** registered customer U with one session S (access token A, refresh cookie R).
- **Steps:**
  1. `POST /auth/logout` with cookie R.
  2. `GET /auth/me` with `Bearer A`.
  3. `POST /auth/refresh` with cookie R.
  4. Variant: new session S′ with cookie R0; refresh once (R0 → R1); `POST /auth/logout` with R0
     (the token just rotated from); then refresh with R1.
- **Expected result:** step 1 `204`, empty body, `nexora_rt` cleared; `auth_sessions[S].revokedAt`
  set. Step 2 `401 UNAUTHENTICATED`. Step 3 `401 UNAUTHENTICATED`, cookie cleared. Variant:
  logout `204`, S′ revoked, refresh with R1 `401 UNAUTHENTICATED`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REV-002 — Logout with no cookie or an unknown cookie still returns 204

- **Category:** edge
- **Requirement:** auth.md §4.4 ("always returns 204 and clears `nexora_rt`")
- **Preconditions:** customer U with live session S (an unrelated bystander).
- **Steps:**
  1. `POST /auth/logout` with CSRF headers and no cookie.
  2. `POST /auth/logout` with `nexora_rt=<random 43-char base64url value>`.
  3. `GET /auth/me` with S's access token.
- **Expected result:** steps 1 and 2 each give `204` and clear `nexora_rt`. Step 3 `200` (no
  unrelated session revoked).
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REV-003 — Logout-all from device 1 revokes every session of the user

- **Category:** functional
- **Requirement:** auth.md §4.5; owner: logout from all devices
- **Preconditions:** U has sessions D1 and D2; another user V has session DV.
- **Steps:**
  1. `POST /auth/logout-all` with D1's bearer token.
  2. `GET /auth/me` with D1's and D2's access tokens.
  3. `POST /auth/refresh` with D1's and D2's cookies.
  4. `GET /auth/me` with DV's access token.
- **Expected result:** step 1 `204`, `nexora_rt` cleared. Step 2 both `401 UNAUTHENTICATED`.
  Step 3 both `401 UNAUTHENTICATED` with the cookie cleared. `revokedAt` set on D1 and D2. Step 4
  `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REV-004 — Session list shows only the caller's live sessions, without secrets

- **Category:** security
- **Requirement:** auth.md §4.8 (GET), §1 (idle lifetime)
- **Preconditions:** at T0 U logs in as D0. Clock advanced 25 h (D0 is idle-expired). At T1 U
  logs in as D1 (UA `QA-Device-One`); +60 s as D2 (UA of 250 chars); +60 s as D3, which then
  logs out. Another user V has session DV.
- **Steps:**
  1. `GET /auth/sessions` with D1's token.
  2. `GET /auth/sessions` with D2's token.
- **Expected result:** `200`. The list is exactly [D2, D1], newest first (not D0, D3 or DV). Each
  entry has exactly the keys `id, createdAt, lastActiveAt, absoluteExpiresAt, userAgent, current`.
  In step 1 `current` is true only for D1; in step 2 only for D2. D1 `createdAt` = T1 and
  `absoluteExpiresAt` = T1 + 7 days. D2 `userAgent` is the first 200 characters of the UA sent.
  The body contains no IP address, no refresh-token value and no token hash.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REV-005 — Deleting a session that is not the caller's to delete gives 404

- **Category:** security
- **Requirement:** auth.md §4.8 (DELETE `404` cases)
- **Preconditions:** U has sessions D1 and D2; V has session DV.
- **Steps:** with D1's token, `DELETE /auth/sessions/:id` for:
  1. DV's ID;
  2. a random UUID;
  3. `not-a-uuid`;
  4. D2's ID (expect `204`), then D2's ID again.
  5. Then, as V: `GET /auth/me` and `POST /auth/refresh`.
- **Expected result:** steps 1–3 and the second call in step 4 each give `404 NOT_FOUND`. DV's
  `revokedAt` stays unset. Step 5: `200` and `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REV-006 — Revoking your own other session, then the current session

- **Category:** functional
- **Requirement:** auth.md §4.8 ("Revoking the current session is allowed"); owner: individual
  session revocation
- **Preconditions:** U has sessions D1 and D2.
- **Steps:**
  1. With D1's token, `DELETE /auth/sessions/{D2}`.
  2. D2: `GET /auth/me` and refresh. D1: `GET /auth/me`.
  3. With D1's token, `DELETE /auth/sessions/{D1}`.
  4. D1: `GET /auth/me` and refresh.
- **Expected result:** step 1 `204`. Step 2: D2 gets `401 UNAUTHENTICATED` for both (refresh
  clears the cookie); D1 gets `200`. Step 3 `204`. Step 4 `401 UNAUTHENTICATED` for both. Both
  sessions have `revokedAt` set.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REV-007 — Area D audit events are recorded and contain no secrets

- **Category:** security
- **Requirement:** auth.md §7 (event types, never-stored list), §8
- **Preconditions:** U has sessions D1, D2 and D3.
- **Steps:**
  1. D1 deletes D2.
  2. D1 locks, unlocks with PW (fails), then unlocks with P1.
  3. D1 steps up with PW (fails), then with P1, then changes the password from P1 to P2.
  4. D1 logs out.
  5. U logs in as D4 with P2 and calls `POST /auth/logout-all`.
  6. Read `security_events`.
- **Expected result:** for U there are events `session_revoked`, `session_locked`,
  `unlock_failure`, `session_unlocked`, `step_up_failure`, `step_up_success`, `password_changed`,
  `logout` and `logout_all`. The two failure events have `outcome: failure`; the others have
  `outcome: success`. Lock, unlock, step-up, password-change and logout events carry
  `sessionId` = D1; `logout_all` carries D4. No event (serialised) contains P1, P2, PW, any access
  token, any refresh-cookie value, any SHA-256 hash of a refresh-cookie value, or U's raw IP.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-LOCK-001 — Activity keeps a session active; 16 minutes without activity locks it

- **Category:** functional
- **Requirement:** auth.md §1 (15 min lock, 60 s granularity), §4.6; owner: server-enforced lock
- **Preconditions:** U logs in at T0 (login counts as activity).
- **Steps:**
  1. At T0+14 min: refresh, then `GET /auth/me` (activity).
  2. +14 min (28 min): refresh, then `GET /auth/me`.
  3. +13 min: refresh only.
  4. +3 min (16 min since the last activity): `GET /auth/me` with the token from step 3, then
     refresh.
- **Expected result:** steps 1–3 all `200`. Step 4: bearer gives `401 SESSION_LOCKED`; refresh
  gives `401 SESSION_LOCKED` and does **not** clear `nexora_rt`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-LOCK-002 — Refresh calls alone do not count as activity

- **Category:** negative
- **Requirement:** auth.md §4.6 ("A refresh does **not** count")
- **Preconditions:** U logs in at T0.
- **Steps:**
  1. Refresh at T0+4, +8 and +12 min.
  2. At T0+16 min: `GET /auth/me` with the token from 12 min, then refresh.
- **Expected result:** step 1 all `200`. Step 2: `401 SESSION_LOCKED` for both; the cookie is
  not cleared.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-LOCK-003 — POST /auth/lock locks the session immediately

- **Category:** functional
- **Requirement:** auth.md §4.6 (`POST /auth/lock`); owner: frontend auto-lock backed by the
  server
- **Preconditions:** U has session S.
- **Steps:**
  1. `POST /auth/lock` with S's cookie.
  2. `GET /auth/me` and `POST /auth/activity` with S's token.
  3. Refresh with S's cookie.
  4. `POST /auth/lock` with no cookie.
- **Expected result:** step 1 `204`; `lockedAt` set, `revokedAt` unset. Step 2: both
  `401 SESSION_LOCKED` (activity cannot bypass the lock). Step 3 `401 SESSION_LOCKED`, cookie
  kept. Step 4 `204`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-LOCK-004 — Unlocking with the correct password restores the session

- **Category:** functional
- **Requirement:** auth.md §4.6 (`POST /auth/unlock` `200`), §1 (idle lifetime), §3 (cookie
  changes on unlock)
- **Preconditions:** U logs in at T0. At T0+10 min, S is locked with `POST /auth/lock`.
- **Steps:**
  1. `POST /auth/unlock` `{ password: P1 }` with S's cookie.
  2. `GET /auth/me` with the new token.
  3. Refresh with the new cookie.
- **Expected result:** step 1 `200`. `accessToken` is a string; `accessTokenExpiresAt` = now +
  300 s. A new `nexora_rt` is set, differs from the old one and is not cleared. `lockedAt` is
  cleared. Step 2 `200` with `session.idleExpiresAt` = T0+10 min + 24 h. Step 3 `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-LOCK-005 — Wrong unlock passwords: 401, cooldown 429, 5th failure revokes

- **Category:** security
- **Requirement:** auth.md §4.6 (`401`, 5th failure, `429`), §1 (cooldown table, shared counter),
  §3 (`Retry-After`)
- **Preconditions:** U's session S is locked.
- **Steps:**
  1. Unlock with PW three times.
  2. Immediately unlock with P1.
  3. Refresh.
  4. +2 s: unlock with PW.
  5. +5 s: unlock with PW.
  6. +60 s: unlock with P1, then refresh.
- **Expected result:** step 1 `401 INVALID_CREDENTIALS` each time. Step 2 `429 RATE_LIMITED`
  with `Retry-After: 2`; the password is not checked. Step 3 `401 SESSION_LOCKED` (still
  locked). Step 4 `401 INVALID_CREDENTIALS`. Step 5 `401 UNAUTHENTICATED`, cookie cleared,
  `revokedAt` set. Step 6 both `401 UNAUTHENTICATED`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-LOCK-006 — A lock is not expiry, but expiry ends the chance to unlock

- **Category:** edge
- **Requirement:** auth.md §4.6 ("A lock is not expiry"), §1 (idle 24 h), §4.3
- **Preconditions:** U logs in at T0 and locks immediately.
- **Steps:**
  1. (a) Advance 23 h 59 min; unlock with P1; `GET /auth/me` with the new token.
  2. (b) Separate run: advance 24 h + 1 min; unlock with P1; refresh.
- **Expected result:** (a) `200`, then `200`. (b) unlock `401 UNAUTHENTICATED`; refresh
  `401 UNAUTHENTICATED` (not `SESSION_LOCKED`) with the cookie cleared.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-STEP-001 — Password change without step-up is refused; login is not step-up

- **Category:** security
- **Requirement:** auth.md §4.9 (`403 STEP_UP_REQUIRED`), §4.7, §4.10; owner: step-up distinct
  from ordinary authentication
- **Preconditions:** U freshly logged in (session S).
- **Steps:**
  1. `GET /auth/me`.
  2. `POST /auth/password` `{ currentPassword: P1, newPassword: P2 }`.
  3. Step up with PW, then repeat step 2.
  4. Log in again (session S2, fresh authentication); repeat step 2 with S2.
  5. Log in with P1, and with P2.
- **Expected result:** step 1 `stepUpValidUntil: null`. Steps 2–4: the failed step-up gives
  `401 INVALID_CREDENTIALS`; every password change gives `403 STEP_UP_REQUIRED`. Step 5: P1 `200`,
  P2 `401 INVALID_CREDENTIALS` (password unchanged).
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-STEP-002 — Step-up lasts 300 s, for its own session only

- **Category:** edge
- **Requirement:** auth.md §1 (300 s), §4.9 (`200 { stepUpValidUntil }`), §4.7
- **Preconditions:** U has sessions D1 and D2, logged in at T0.
- **Steps:**
  1. D1: `POST /auth/step-up { password: P1 }`.
  2. D1: `GET /auth/me`.
  3. D2: change password P1 → P2.
  4. Advance 301 s; D1 refreshes and changes password P1 → P2.
  5. Log in with P1.
- **Expected result:** step 1 `200`, `stepUpValidUntil` = T0 + 300 s. Step 2 shows the same
  value. Step 3 `403 STEP_UP_REQUIRED`. Step 4 `403 STEP_UP_REQUIRED`. Step 5 `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-STEP-003 — Successful password change

- **Category:** functional
- **Requirement:** auth.md §4.10 (`204` effects); owner: password-change workflow
- **Preconditions:** U has sessions D1 and D2. D1 stepped up at T0; the clock is at T0+60 s.
- **Steps:**
  1. D1: `POST /auth/password { currentPassword: P1, newPassword: P2 }`.
  2. D2: `GET /auth/me` and refresh.
  3. D1: `GET /auth/me`, refresh, `GET /auth/me`.
  4. D1: change password P2 → P3.
  5. Log in with P1, then with P2.
- **Expected result:** step 1 `204`, empty body. Step 2 `401 UNAUTHENTICATED` for both, D2's
  cookie cleared, D2 `revokedAt` set. Step 3 all `200`; D1 not revoked. Step 4
  `403 STEP_UP_REQUIRED` (step-up consumed). Step 5: P1 `401 INVALID_CREDENTIALS`, P2 `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-STEP-004 — Rejected password changes leave everything unchanged

- **Category:** negative
- **Requirement:** auth.md §4.10 (`400`, `401`), §2 (policy, `details[].path`)
- **Preconditions:** U has session S with a valid step-up.
- **Steps:** `POST /auth/password` with `currentPassword: P1` and `newPassword` set to:
  1. P1 (same as current);
  2. 12 characters;
  3. a phrase containing `nexora`;
  4. a phrase containing `abcdefgh`;
  5. a phrase containing the email local part;
  6. 129 characters.
  7. Then `currentPassword: PW`, `newPassword: P2`.
  8. Then `GET /auth/me`; log in with P1 and with P2.
- **Expected result:** steps 1–6 `400 VALIDATION_ERROR`; steps 2–6 include
  `details[].path = body.newPassword`. Step 7 `401 INVALID_CREDENTIALS` (the 400s did not consume
  the step-up). Step 8: `200`; P1 `200`; P2 `401`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-STEP-005 — Five wrong step-up passwords revoke the session (counter shared with unlock)

- **Category:** security
- **Requirement:** auth.md §4.9 (`401`, 5th failure, `429`), §1 (shared counter, cooldown table)
- **Preconditions:** U has session S.
- **Steps:**
  1. (a) Step up with PW three times.
  2. Immediately step up with P1; then `GET /auth/me`.
  3. +2 s: step up with PW. +5 s: step up with PW.
  4. `GET /auth/me`, refresh; +60 s, step up with P1.
  5. (b) Fresh session: step up with PW three times; lock; +2 s unlock with PW; +5 s unlock with
     PW.
- **Expected result:** (a) step 1 `401 INVALID_CREDENTIALS` ×3. Step 2 `429 RATE_LIMITED` with
  `Retry-After: 2`; `stepUpValidUntil` stays `null`. Step 3: `401 INVALID_CREDENTIALS`, then
  `401 UNAUTHENTICATED`; `revokedAt` set. Step 4 all `401 UNAUTHENTICATED`, cookie cleared.
  (b) `401 INVALID_CREDENTIALS` ×3; lock `204`; 4th failure `401 INVALID_CREDENTIALS`; 5th
  `401 UNAUTHENTICATED`, cookie cleared, session revoked.
- **Status:** Approved, frozen 2026-12-10

## Change log

- 2026-12-10 — QA-AUTH-REV-001…007, QA-AUTH-LOCK-001…006, QA-AUTH-STEP-001…005 — created from
  auth.md (approved 2026-12-10) by a separate QA session; pending the spec owner's approval
- 2026-12-10 — all scenarios — approved and frozen by the owner, no changes
