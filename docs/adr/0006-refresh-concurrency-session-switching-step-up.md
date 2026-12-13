# ADR 0006: Refresh concurrency, browser account switching and single-use step-up

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** the project owner, during review of the Phase 1 independent QA scenarios
  (stage 1.1)

## Context

The independent QA sessions tested the draft Phase 1 contract (`docs/api/auth.md`) and found three
places where the literal text either conflicted with the brief or left room for an unsafe reading.

1. **Parallel refreshes.** The draft treated a second presentation of a just-rotated refresh token
   within 10 s as reuse. Ten tabs refreshing at once would therefore revoke the session, including
   the winner's new token. The brief says: "Do not incorrectly classify legitimate concurrent
   requests as token reuse."
2. **A refresh cookie at login.** The draft revoked "the session of the incoming `nexora_rt`" at
   login. Read literally, this means that a cookie planted by someone else, or left behind by
   another user of a shared browser, lets one person's login end another person's valid session.
3. **Step-up.** Only password change consumed a step-up grant. One admin step-up therefore
   authorised any number of admin revocations for 300 s.

## Decision

### 1. Refresh grace window

**The window.**

- The window is `[rotatedAt, rotatedAt + 10 s)`.
- It applies only to the just-replaced token: generation `currentGeneration − 1`.

**Inside the window:**

- **Any number** of presentations of that token get `409 REFRESH_CONFLICT`.
- Each such response returns no token.
- It does not set or clear the cookie.
- It revokes nothing.
- It records a `refresh_race` event.

**Rotation.**

- Exactly one request rotates. Rotation is a compare-and-swap on `currentGeneration` inside a
  transaction.
- No second successor is ever issued.

**What counts as reuse.** Each of these revokes the whole session family and records a
`refresh_token_reuse` event of severity `high`:

- the just-replaced token presented at **10 s or later**;
- any older generation presented at any time.

**Frontend coordination.**

- Within a tab, refreshes are single-flight.
- Across tabs, a Web Lock serialises them.
- On `409`, the client retries once.

### 2. Account switching in one browser

- **An incoming refresh cookie is never proof of identity.**
- Login authenticates only from the submitted credentials, then always creates a fresh session and
  sets a new `nexora_rt`. The new cookie replaces the old one, because it has the same name and
  path.
- **If the replaced cookie belonged to the same user**, that user's earlier session is revoked.
  This prevents session fixation and orphaned sessions.
- **If it belonged to another user**, that session is **not** revoked. The browser simply no
  longer holds its cookie, so that browser can no longer refresh it. Its owner can end it with
  logout-all or session revocation from their own client.
- **If it is unknown or planted**, it is ignored.

### 3. Single-use step-up

Every step-up grant is single-use for every protected operation, including admin session
revocation. Each request is processed in this fixed order:

1. Authenticate.
2. Check the permission (`403 FORBIDDEN`).
3. Validate the request (`400`).
4. Accept and consume the grant atomically (`403 STEP_UP_REQUIRED` when there is none).
5. Perform the operation.

How the grant is affected:

- **Steps 1–3:** a failure leaves the grant intact.
- **Step 4 onwards:** a failure, such as an unknown target user or a wrong `currentPassword`, still
  spends it. A spent grant can never be replayed.

### 4. Boundaries

- Anything with an expiry time is expired when `now >= expiresAt`.
- At login, step-up and unlock:
  - a password over 1,024 characters gets `400`;
  - a password of 129–1,024 characters is an ordinary failed attempt.

## Consequences

- **Concurrency.** Legitimate concurrency, such as many tabs, a slow network or retries, never
  signs the user out.
- **Weaker replay detection inside the window (accepted trade-off).** A thief who replays a stolen
  refresh token within 10 s of a legitimate rotation is **not** detected as reuse. It receives
  nothing, because a `409` carries no tokens. Replay detection is therefore less conclusive during
  the grace period. These limits apply:
  - the window is short;
  - it covers one generation only;
  - every `409` is logged as `refresh_race`;
  - any presentation outside the window still revokes the family.
- **Lost response.** If the winning `200` is lost in transit, the browser keeps the replaced
  cookie. A retry within 10 s gets `409`; a later one counts as reuse and ends the session. The
  user signs in again. This is the safe failure.
- **Account switching.**
  - One user's login can no longer be used to sign someone else out.
  - The other user's session stays alive on the server until its expiry, or until that user revokes
    it.
  - It cannot be reached from the switched browser, because its cookie has been replaced.
- **Step-up.**
  - Each step-up-protected action needs a fresh password confirmation, which adds friction for
    admins who revoke many users in a row. Accepted for a banking context.
  - Validating before consuming the grant means that typing mistakes caught by validation do not
    cost the user a step-up.
- **Evidence.** The changed QA scenarios are ROT-003, ROT-004, ROT-005, ROT-008, RBAC-006 and
  CSRF-005. They are logged in `server/qa/specs/phase-1-auth.md`, and all 78 scenarios were then
  frozen.
