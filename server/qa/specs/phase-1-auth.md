# QA scenarios: Phase 1 authentication and sessions (index)

- **Module:** Authentication and sessions (Phase 1)
- **Contract:** [`docs/api/auth.md`](../../../docs/api/auth.md), as committed in `bea761d` and
  revised with the owner's decisions of 2026-12-10, in the same commit as this freeze.
- **Requirements covered:** the owner's Phase 1 brief, steps 2–8.
- **Spec owner:** the project owner.
- **Designed by:** separate QA sessions (Code0's Test Writer specialist). There were five
  sessions, one per area, and each saw only the contract and the spec template.
- **Designed without access to `server/src`:** yes. The implementation did not exist when the
  scenarios were written.
- **Date:** 2026-12-10.
- **Status:** **Approved and frozen** (owner, 2026-12-10).

Code0 wrote this index and the QA support layer. Each area file is the QA session's output, stored
verbatim apart from these changes:

- formatting by Prettier (whitespace only);
- one lint-only edit (see the change log);
- the scenarios the owner changed by decision on 2026-12-10, which Code0 edited exactly as directed
  and recorded in the change log below.

Code0 made no other change to any scenario or expected result.

## Freeze rule

The expected results in the five area files and their tests are **frozen**.

- They are never changed to fit how the implementation behaves.
- If the implementation fails a frozen test, the implementation is fixed.
- An expected result may change only if the owner decides that the requirement itself was wrong.
  Every such change is recorded in the change log below and in `docs/qa-results.md`.
- Independent QA policy: ADR 0005.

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

## Resolved questions (owner decisions, 2026-12-10)

The QA sessions raised these questions. The owner resolved all of them on 2026-12-10, and the
contract (`docs/api/auth.md`) now states each answer. ADR 0006 records the reasoning.

1. **Concurrent refresh (ROT-003, ROT-004, ROT-005, ROT-008): changed.**
   - Any number of presentations of the just-replaced token inside `[rotatedAt, rotatedAt + 10 s)`
     get `409 REFRESH_CONFLICT`. They receive no token, no cookie change and no revocation.
   - Exactly one request rotates, and no second successor is ever issued.
   - At exactly 10 s or later, or for any older generation, a presentation is reuse: the whole
     family is revoked and a `high` event is recorded.
   - Grace covers only the just-replaced generation.
   - The frontend coordinates refreshes.
   - Trade-off accepted: replay detection is less conclusive inside the window.
2. **Password over 1,024 characters at login, step-up or unlock:** `400`. 129–1,024 characters is
   an ordinary failed attempt (`401`). Setting a password over 128 characters is `400`.
   REG-004 is unchanged.
3. **Descending and keyboard sequences:** blocked only when they appear in the offline blocklist.
   No scenario changes.
4. **Boundaries:**
   - anything with an expiry time is expired when `now >= expiresAt`, so decay at exactly 15:00
     counts as decayed;
   - the grace window **excludes** exactly 10,000 ms (ROT-003 and ROT-005 were adjusted to this);
   - `Retry-After` is the longest wait;
   - a `429` never counts and never extends a wait.
5. **Gaps for follow-up scenarios** (not covered in the frozen set): the timing of a new versus a
   duplicate registration, atomic counting at the second failure, key B's own ladder, the
   registration limit of 10 per hour per IP, and `503` when the hashing queue is full. These may be
   added as **new** scenarios; adding them does not change frozen ones.
6. **Clearing a cookie:** `Max-Age=0`, as specified. Any `401 UNAUTHENTICATED` from a cookie
   endpoint clears the cookie; a `409` never does.
7. **Area D:**
   - **`GET /auth/sessions`:** `data` is the array itself.
   - **Rejected password change and step-up:** a rejected (`400`) password change does not consume
     the step-up. STEP-004 is unchanged.
   - **`429` attempts:** they do not count as failures.
   - **Locked and idle-expired at once:** `401 UNAUTHENTICATED`.
   - **`session_revoked.sessionId`:** the revoked session.
8. **Area E:**
   - **CSRF-005: changed.** A login never revokes another user's session because of a refresh
     cookie it carried. The browser's cookie is replaced, a fresh session is created, and the
     replaced cookie can no longer reach the other session from that browser. An incoming cookie
     is never proof of identity.
     - If the cookie belongs to the **same** user, that user's earlier session is revoked, as
       before (area E fixation scenario).
   - **RBAC-006: changed.** Step-up grants are single-use for every protected operation,
     including admin revoke. Each request is processed in this order: authenticate, check the
     permission, validate the request, accept and consume the grant, perform the operation.
     - A `400` or a `403 FORBIDDEN` never consumes the grant.
     - A later failure, such as an unknown user (`404`) or a wrong `currentPassword`, does
       consume it.
   - **`admin_sessions_revoked`:** `userId` is the actor and `details.targetUserId` is the target.
   - **`csrf_rejected`:** its outcome is `blocked`.
   - **Exact counts:** one `authz_denied` event per denied request.
   - **The stricter choices are confirmed:**
     - `Origin` must match exactly;
     - `X-Nexora-Client` must be exactly `web`;
     - a failed-policy bootstrap does not use up the one-time bootstrap;
     - events have no `ip`, `body` or `headers` keys;
     - `Max-Age` at login is 86400.

## Change log

Only the spec owner changes a scenario. Record every change here and in `docs/qa-results.md`.

- 2026-12-10: areas A, B and C stored verbatim from the QA sessions, as Draft.
- 2026-12-10: areas D and E stored verbatim, as Draft.
- 2026-12-10: one lint-only edit by Code0 in `tests/auth/sessions-lock-stepup.test.js`
  (QA-AUTH-LOCK-006). `24 * HOUR + 1 * MIN` became `24 * HOUR + MIN`, because ESLint's
  `no-implicit-coercion` rule rejects `1 *`. The value is identical and no expected result
  changed. Recorded for the owner's review.
- 2026-12-10, **owner decision**, applied by Code0 as directed (area C,
  `auth-tokens-rotation.md` and `tests/auth/tokens-rotation.test.js`):
  - **ROT-003:** the late presentation moves to R + 10 s − 1 ms, and still expects `409`. The
    window is `[R, R + 10 s)`.
  - **ROT-004:** repeated replays inside the window now stay `409`, with no revocation, no reuse
    event and no cookie change. Previously the second replay counted as reuse.
  - **ROT-005:** the reuse presentation is at exactly R + 10 s.
  - **ROT-008:** ten parallel refreshes now give one `200` and nine `409` responses. Exactly one
    cookie is issued and one successor stored, nothing is revoked, and a late `409` is followed by
    a successful rotation of the winner's token. Previously the session was revoked.
- 2026-12-10, **owner decision**, applied by Code0 as directed (area E,
  `auth-rbac-csrf-audit.md` and `tests/auth/rbac-csrf-audit.test.js`):
  - **RBAC-006:** the step-up is single-use, and a spent grant gives `403 STEP_UP_REQUIRED`. A
    `404` for an unknown user consumes the grant.
  - **CSRF-005:** another user's planted cookie is replaced, not revoked. That user's session
    stays valid and can still refresh from its own client.
- 2026-12-10: **all 78 scenarios approved and frozen** by the owner, with the changes above.
- 2026-12-12, **owner direction, wording only**, applied by Claude Code (area C,
  `auth-tokens-rotation.md`): the expected results of **ROT-005** and **ROT-006** said "same as
  ROT-004". Since the 2026-12-10 decision, ROT-004 is the non-revoking `409` case, so the
  reference contradicted the frozen tests. Both now spell out the reuse response that the frozen
  tests already assert. No test file, expected behaviour or freeze status changed.
