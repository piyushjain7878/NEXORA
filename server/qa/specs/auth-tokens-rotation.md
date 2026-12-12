# QA scenarios — Authentication: tokens, expiry and refresh rotation (Area C)

- **Module:** Authentication & sessions, Phase 1 — Area C (access tokens, session expiry, refresh
  rotation, reuse, concurrency)
- **Contract:** `docs/api/auth.md`, approved 2026-12-10 (sections 1, 3, 4.2–4.4, 5, 7, 8)
- **Requirements covered:** owner Phase 1 brief — 5-minute access JWT; 24 h sliding / 7-day
  absolute refresh lifetime; rotation on every refresh with hashed storage; reuse detection
  revokes the session; safe concurrent refresh; HttpOnly + SameSite cookies
- **Spec owner:** project owner
- **Designed by:** separate QA session (independent QA author)
- **Designed without access to `server/src`:** yes
- **Date:** 2026-12-10

## Scenarios

### QA-AUTH-TOK-001 — Access token is accepted at 299 s and rejected at 301 s

- **Category:** edge
- **Requirement:** auth.md §1 (access token lifetime 300 s), §4.2, §5
- **Preconditions:** registered CUSTOMER; QA clock frozen at login time T
- **Steps:**
  1. `POST /auth/login` at T.
  2. `GET /auth/me` with the Bearer token at T, T+299 s and T+301 s.
- **Expected result:** `accessTokenExpiresAt` = T+300 s exactly; `/auth/me` returns 200 at T and
  T+299 s; at T+301 s it returns `401 UNAUTHENTICATED`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-TOK-002 — Tampered, foreign-key and `alg: none` access tokens are rejected

- **Category:** security
- **Requirement:** auth.md §5 (malformed / other key / other algorithm → 401)
- **Preconditions:** a signed-in user with a valid access token (control: `/auth/me` → 200)
- **Steps:**
  1. Re-encode the payload with `exp` pushed 1 day later and keep the original signature.
  2. Re-sign header+payload with HS256 and a random 32-byte key.
  3. Set `alg` to `none`, `None`, `NONE` with an empty signature.
  4. `GET /auth/me` with each token (built with node:crypto + base64url, no JWT library).
- **Expected result:** every forged token → `401 UNAUTHENTICATED`; the original token still → 200.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-TOK-003 — A role claimed in a forged token is ignored

- **Category:** security
- **Requirement:** auth.md §5 (authorisation uses the DB role, never a token claim), §6, §4.11
- **Preconditions:** a signed-in CUSTOMER
- **Steps:**
  1. Forge tokens claiming `role: ADMIN`, `roles: [ADMIN]` and admin permissions (a: original
     signature kept; b: re-signed with a random key).
  2. `GET /admin/security-events` and `GET /auth/me` with each forged token.
  3. `GET /admin/security-events` and `GET /auth/me` with the genuine token.
- **Expected result:** forged → `401 UNAUTHENTICATED` on both endpoints. Genuine → admin endpoint
  `403 FORBIDDEN`; `/auth/me` reports role `CUSTOMER` without `audit:read`; `users.role` stays
  `CUSTOMER`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-TOK-004 — Refresh cookie attributes on login and refresh

- **Category:** security
- **Requirement:** auth.md §3 (`nexora_rt` flags, `Max-Age`), §4.2, §4.3
- **Preconditions:** QA app with `COOKIE_SECURE=false` (the `Secure` flag is not asserted)
- **Steps:**
  1. `POST /auth/login`; inspect the `Set-Cookie` header for `nexora_rt`.
  2. Advance 1 h; `POST /auth/refresh`; inspect the new `nexora_rt`.
- **Expected result:** exactly one `nexora_rt` per response; `HttpOnly`; `SameSite=Strict`;
  `Path=/api/v1/auth`; `Max-Age=86400` (idle 24 h is earlier than the absolute 7 d, and never
  more than 24 h); value at least 43 characters (256 bits).
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-TOK-005 — Idle expiry: no refresh for over 24 h gives 401 and a cleared cookie

- **Category:** edge
- **Requirement:** auth.md §1 (idle 24 h), §4.3, §4.6 (a lock is not expiry), §8
- **Preconditions:** signed in at T. No activity is sent, so the session **deliberately locks**
  at 15 min.
- **Steps:**
  1. Read `auth_sessions.idleExpiresAt`.
  2. At T+24 h−1 s: `POST /auth/refresh` with the login cookie.
  3. At T+24 h+1 s: `POST /auth/refresh` with the same cookie.
- **Expected result:** `idleExpiresAt` = T+24 h. Step 2 → `401 SESSION_LOCKED`, cookie kept (not
  cleared, not changed). Step 3 → `401 UNAUTHENTICATED`, `nexora_rt` cleared (`Max-Age=0`,
  `Path=/api/v1/auth`), no access token.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-TOK-006 — Refresh extends idle, never absolute; session dies at 7 days

- **Category:** edge
- **Requirement:** auth.md §1 (idle `min(now+24 h, absolute)`, absolute 7 d, access token never
  beyond absolute), §3 (`Max-Age`), §4.3
- **Preconditions:** signed in at T; activity kept up (`POST /auth/activity` after every refresh,
  so the session never locks)
- **Steps:**
  1. Every 10 min until T+7 d−10 min (1,007 times): `POST /auth/refresh`, then `POST
/auth/activity` with the new token.
  2. At T+7 d−1 min: refresh and send activity again.
  3. At T+7 d+1 min: `GET /auth/me` with the last token; refresh with the last cookie.
- **Expected result:** `session.absoluteExpiresAt` = T+7 d at login and is unchanged in the DB at
  the end. Every refresh in steps 1–2 → 200 with a new cookie whose `Max-Age` = `min(86400,
(absolute − now)/1000)`. The last three in step 1 are 1800, 1200 and 600, and step 2 is 60.
  `accessTokenExpiresAt` = `min(now+300 s, absolute)`, so step 2 = T+7 d. `idleExpiresAt` =
  absolute after step 2. Step 3: `/auth/me` → 401; refresh → `401 UNAUTHENTICATED` with the
  cookie cleared.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-TOK-007 — Missing, unknown or garbage refresh cookie gives 401

- **Category:** negative
- **Requirement:** auth.md §4.3 (missing or unknown → 401, clears cookie)
- **Preconditions:** one signed-in user (to build near-miss values)
- **Steps:** `POST /auth/refresh` (valid Origin and X-Nexora-Client) with: no cookie; an empty
  value; `garbage`; 32 random bytes base64url; 1,000 × `a`; the real token with its last
  character changed; the sha256 hex of the real token.
- **Expected result:** each → `401 UNAUTHENTICATED`, `nexora_rt` cleared, no access token. The
  real session is unaffected: its cookie still refreshes with 200.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-ROT-001 — Every refresh returns a different cookie value

- **Category:** functional
- **Requirement:** auth.md §3 (changes on every successful refresh), §4.3
- **Preconditions:** signed in
- **Steps:** five refreshes, 1 min apart, each with the newest cookie.
- **Expected result:** all five → 200; the login value plus the 5 refresh values are 6 distinct
  values.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-ROT-002 — Only sha256-hex hashes are stored, never the plaintext

- **Category:** security
- **Requirement:** auth.md §8 (`tokenHash` = lowercase hex SHA-256 of the cookie value; no
  plaintext), §7
- **Preconditions:** signed in, then 2 refreshes (3 cookie values)
- **Steps:** read `refresh_tokens` (for the session), `auth_sessions` and `security_events`.
- **Expected result:** every `tokenHash` matches `^[0-9a-f]{64}$`; exactly one document has
  `tokenHash` = sha256(current cookie), and its `generation` = `auth_sessions.currentGeneration`;
  none of the three plaintext values appears anywhere in the three collections.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-ROT-003 — Replaying the previous token once within 10 s gives 409 REFRESH_CONFLICT

- **Category:** concurrency
- **Requirement:** auth.md §1 (10 s grace), §4.3 (409)
- **Preconditions:** signed in (cookie v0); refreshed to v1 at time R
- **Steps:** at R+10 s−1 ms (the window is [R, R+10 s); owner decision 2026-12-10),
  `POST /auth/refresh` with v0.
- **Expected result:** `409 REFRESH_CONFLICT`; no `accessToken`; no `nexora_rt` Set-Cookie. The
  session is not revoked; v1's access token → `/auth/me` 200; v1 still refreshes with 200; no
  `refresh_token_reuse` event.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-ROT-004 — Repeated replays inside the window stay 409 and revoke nothing

- **Category:** concurrency
- **Requirement:** auth.md §4.3 (any number of presentations of the just-replaced token within
  the window get `409`; owner decision 2026-12-10)
- **Preconditions:** v0 → v1 at R
- **Steps:** at R+2 s, refresh with v0; at R+3 s, refresh with v0 again.
- **Expected result:** both replays → `409 REFRESH_CONFLICT`, no `accessToken`, no `nexora_rt`
  Set-Cookie (the cookie is neither replaced nor cleared). The session is not revoked; no
  `refresh_token_reuse` event; v1's access token → `/auth/me` 200; v1 still refreshes with 200.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-ROT-005 — Replaying the previous token at exactly 10 s is reuse

- **Category:** security
- **Requirement:** auth.md §4.3 (reuse: at exactly 10 s after the rotation or later)
- **Preconditions:** v0 → v1 at R
- **Steps:** at exactly R+10 s, refresh with v0 (first presentation).
- **Expected result:** `401 UNAUTHENTICATED`, `nexora_rt` cleared (`Max-Age=0`,
  `Path=/api/v1/auth`), no `accessToken`. The session is revoked (`revokedAt` set) and exactly one
  `refresh_token_reuse` event of severity `high` is recorded for it. The newest token v1 then gets
  `401 UNAUTHENTICATED` with its cookie cleared, and v1's access token gets `401 UNAUTHENTICATED`
  on `/auth/me`. (This is the reuse response. It is not ROT-004, which is a `409` that revokes
  nothing.)
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-ROT-006 — Replaying a token two generations old is reuse

- **Category:** security
- **Requirement:** auth.md §4.3 (reuse: any older token)
- **Preconditions:** v0 → v1 → v2, back to back with no clock advance
- **Steps:** immediately refresh with v0.
- **Expected result:** the same reuse response as ROT-005, with v2 as the newest token, even
  though v1's rotation was 0 s ago: `401 UNAUTHENTICATED` with `nexora_rt` cleared, the session
  revoked, exactly one high-severity `refresh_token_reuse` event, and v2 and its access token
  rejected with `401 UNAUTHENTICATED`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-ROT-007 — Two concurrent refreshes: one 200, one 409, no reuse

- **Category:** concurrency
- **Requirement:** auth.md §4.3 (concurrency; legitimate race is not reuse)
- **Preconditions:** signed in with v0
- **Steps:** send two refreshes with v0 in parallel.
- **Expected result:** statuses {200, 409 REFRESH_CONFLICT}; the 409 sets no cookie. The session is
  not revoked; no `refresh_token_reuse` event; the winner's cookie refreshes with 200 and its access
  token → `/auth/me` 200.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-ROT-008 — Ten parallel refreshes: one 200, nine 409, one successor, no revocation

- **Category:** concurrency
- **Requirement:** auth.md §4.3 (exactly one succeeds; no second valid successor; any number of
  parallel presentations within the window get `409` and never revoke; owner decision 2026-12-10)
- **Preconditions:** signed in with v0
- **Steps:**
  1. Send 10 refreshes with v0 in parallel.
  2. Without advancing the clock, refresh with v0, then with the winner's cookie.
- **Expected result:** exactly one 200, and only one new non-cleared `nexora_rt` value across all
  10 responses. The other 9 are all `409 REFRESH_CONFLICT`, each with no `accessToken` and no
  `nexora_rt` Set-Cookie. `refresh_tokens` holds exactly one document newer than v0's generation.
  The session is not revoked and no `refresh_token_reuse` event exists. In step 2, v0 → `409`
  (no cookie) and the winner → `200`; the session is still not revoked.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-ROT-009 — token_rotated events are recorded and contain no token material

- **Category:** security
- **Requirement:** auth.md §7 (event types; never store tokens, cookie values or token hashes)
- **Preconditions:** signed in, then 2 refreshes
- **Steps:** read `security_events`.
- **Expected result:** exactly 2 `token_rotated` events with this `sessionId`, outcome `success`,
  `userId` = the user. The serialized `security_events` collection contains none of: the 3 refresh
  values, their sha256 hashes, the 3 access tokens or their signature segments.
- **Status:** Approved, frozen 2026-12-10

## Change log

- 2026-12-10 — QA-AUTH-TOK-001…007, QA-AUTH-ROT-001…009 — created (Draft) by independent QA
  author, Area C
- 2026-12-10 — QA-AUTH-ROT-003, ROT-004, ROT-005, ROT-008 — changed by owner decision (grace window `[R, R + 10 s)`, any number of in-window presentations give 409, no revocation); applied by Code0 as directed. See phase-1-auth.md and ADR 0006.
- 2026-12-10 — all scenarios — approved and frozen by the owner
- 2026-12-12 — QA-AUTH-ROT-005, QA-AUTH-ROT-006 — **wording only**, directed by the owner and
  applied by Claude Code. Both said "same as ROT-004", but the 2026-12-10 decision turned ROT-004
  into the non-revoking `409` case, so the reference had become contradictory. The expected
  results are now written out as the reuse response that the frozen tests already assert
  (`expectReuse` in `tests/auth/tokens-rotation.test.js`). No test file and no expected behaviour
  changed.
