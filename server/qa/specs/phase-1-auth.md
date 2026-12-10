# QA scenarios: Phase 1 authentication and sessions (index)

- **Module:** Authentication and sessions (Phase 1)
- **Contract:** [`docs/api/auth.md`](../../../docs/api/auth.md), as committed in `bea761d`
  (2026-12-10).
- **Requirements covered:** the owner's Phase 1 brief, steps 2–8.
- **Spec owner:** the project owner.
- **Designed by:** separate QA sessions (Code0's Test Writer specialist). There were five
  sessions, one per area, and each saw only the contract and the spec template.
- **Designed without access to `server/src`:** yes. The implementation did not exist when the
  scenarios were written.
- **Date:** 2026-12-10.
- **Status:** **Draft. Awaiting the owner's review and approval of the expected results.**

Code0 wrote this index and the QA support layer. Code0 did not write or change any scenario or
expected result. Each area file is the QA session's output, stored verbatim; the only change is
formatting by Prettier (whitespace only).

## Area specs

- **A. Registration, password policy, login and enumeration.**
  [`auth-registration-login.md`](auth-registration-login.md), tested by
  `tests/auth/registration-login.test.js`.
- **B. Brute-force protection and rate limiting.** [`auth-bruteforce.md`](auth-bruteforce.md),
  tested by `tests/auth/brute-force.test.js`.
- **C. Tokens, session expiry, rotation, reuse and concurrency.**
  [`auth-tokens-rotation.md`](auth-tokens-rotation.md), tested by
  `tests/auth/tokens-rotation.test.js`.
- **D. Logout, revocation, lock and unlock, step-up and password change.**
  [`auth-sessions-lock-stepup.md`](auth-sessions-lock-stepup.md), tested by
  `tests/auth/sessions-lock-stepup.test.js`.
- **E. RBAC, escalation, bootstrap, CSRF, fixation and audit.**
  [`auth-rbac-csrf-audit.md`](auth-rbac-csrf-audit.md), tested by
  `tests/auth/rbac-csrf-audit.test.js`.

## Coverage of the owner's QA list

- **Password validation boundaries; weak and common passwords:** area A.
- **Authentication failures; account enumeration:** areas A and B.
- **Brute-force protection:** area B.
- **Refresh rotation and reuse; concurrent refresh:** area C.
- **Expired sessions; absolute expiry:** area C, plus area D for lock versus expiry.
- **Revoked sessions; logout from all devices:** area D.
- **Unauthorised admin access; privilege escalation:** areas E and A, plus area C for forged role
  claims.
- **CSRF and session security:** area E, plus area C for cookie attributes.
- **Step-up authentication:** area D, plus area E for admin step-up.

## Open questions for the owner

The QA sessions raised these. In every case the tests currently assert the **stricter** reading of
the contract. Only the owner may change a scenario. Any change goes in the area file and in the
change log below.

1. **Concurrent refresh with more than two requests (area C, ROT-008).**
   - Contract section 4.3 says the second presentation of a just-rotated token within 10 s counts
     as reuse.
   - So 10 truly parallel refreshes revoke the session, and even the winner's new token stops
     working. The test asserts exactly that.
   - This conflicts with the brief: "Do not incorrectly classify legitimate concurrent requests as
     token reuse."
   - _Code0's view, for the owner to decide:_ change section 4.3 so that **any number** of
     presentations of the just-rotated token within 10 s get `409` and none revokes. Reuse would
     still be detected after 10 s, and for older tokens. No path would ever return a second valid
     token, so security is unchanged.
2. **Login password over 1,024 characters (area A).** Should it be `400` or `401`? Only 1,024 is
   tested, and it expects `401`.
3. **Sequential runs (area A).** Should descending runs (`87654321`) and keyboard runs
   (`qwertyui`) also be blocked? They are not asserted today.
4. **Exact boundaries (areas B and C).** The QA sessions chose these readings:
   - decay at exactly 15:00 after the last failure counts as decayed;
   - the 10 s grace window includes exactly 10,000 ms;
   - when several throttling keys are cooling down at once, `Retry-After` is the longest wait;
   - a `429` never extends the wait.
5. **Gaps suggested for follow-up scenarios** (not covered today):
   - the timing of a new versus a duplicate registration;
   - atomic counting of parallel wrong passwords at the second failure;
   - key B's own ladder;
   - the registration limit of 10 per hour per IP;
   - `503` when the hashing queue is full.
6. **Clearing a cookie (area C).** The test requires a `Max-Age=0` attribute, as contract
   section 3 says. This is not a dispute; it is recorded so the implementation follows it.

7. **Area D.**
   - **Response shape.** Is `GET /auth/sessions` `data` the list itself, or `{ sessions: [...] }`?
     The test accepts both.
   - **Failed requests and step-up.** Does a rejected (`400`) password change consume the step-up?
     The test assumes it does not.
   - **Do `429` attempts count as failures** for unlock and step-up? The test assumes they do not.
   - **Locked and idle-expired at once.** The test expects `401 UNAUTHENTICATED` rather than
     `SESSION_LOCKED`.
   - **Session ID on `session_revoked`.** Is it the caller's session or the revoked one? Not
     asserted.

8. **Area E.**
   - **A cookie planted from another user.** Should a login that carries another user's valid
     `nexora_rt` revoke that other user's session? The test (CSRF-005) asserts the literal
     reading of section 4.2: yes. Please confirm this is intended.
   - **Admin revoke and step-up.** Admin revocation does not consume the step-up, because only
     password change does. A second revoke therefore returns `200 { revokedCount: 0 }`.
   - **Event fields.** Is `userId` on `admin_sessions_revoked` the actor or the target? The test
     accepts the target ID anywhere in the event. What `outcome` does `csrf_rejected` carry? The
     test only asserts that it is not `success`.
   - **Exact counts.** One `authz_denied` event per denied request.
   - **Stricter choices made:**
     - `Origin` must match exactly, so a different scheme, a suffix-spoofed host or `null` are all
       rejected;
     - `X-Nexora-Client` must be exactly `web`;
     - a failed-policy bootstrap must not use up the one-time bootstrap;
     - audit events must have no keys named `ip`, `body` or `headers`;
     - `Max-Age` at login must be exactly 86400.

## Change log

Only the spec owner changes a scenario. Record every change here and in `docs/qa-results.md`.

- 2026-12-10: areas A, B and C stored verbatim from the QA sessions, as Draft.
- 2026-12-10: areas D and E stored verbatim, as Draft.
- 2026-12-10: one lint-only edit by Code0 in `tests/auth/sessions-lock-stepup.test.js`
  (QA-AUTH-LOCK-006). `24 * HOUR + 1 * MIN` became `24 * HOUR + MIN`, because ESLint's
  `no-implicit-coercion` rule rejects `1 *`. The value is identical and no expected result
  changed. Recorded for the owner's review.
