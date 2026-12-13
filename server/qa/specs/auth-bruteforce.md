# QA scenarios — Authentication: brute-force protection and rate limiting

- **Module:** Authentication & sessions (Phase 1), Area B
- **Contract:** `docs/api/auth.md`, reviewed 2026-12-10 (§1, §3, §4.2, §7)
- **Requirements covered:** owner Phase 1 brief: progressive delays, independent IP and account keys,
  generic responses, decay/reset, security logging, no permanent lockout, lockout-DoS protection
- **Spec owner:** project owner
- **Designed by:** separate QA session
- **Designed without access to `server/src`:** yes
- **Date:** 2026-12-10

## Scenarios

### QA-AUTH-BF-001 — Cooldown ladder matches the contract table exactly

- **Category:** security
- **Requirement:** auth.md §1 "Login delays", key A; §3 `Retry-After`; §4.2 `429`
- **Preconditions:** registered user `ladder@example.com`; one client IP; clock frozen
- **Steps:**
  1. POST /auth/login with a wrong password 9 times. Before each attempt after failure f, first
     attempt immediately, then advance the clock to 1 ms before delay(f) and attempt again, then
     advance 1 ms more and make the real attempt.
  2. After failure 9, repeat the cooldown probe.
- **Expected result:** after failures 1–2, the next attempt is accepted at once (`401`). The waits
  after failures 3, 4, 5, 6 and 7+ are exactly 2, 5, 15, 30 and 60 s. Each early attempt gets `429
RATE_LIMITED` with `Retry-After` = the full wait in whole seconds. At 1 ms before the end, it is
  still `429` with `Retry-After: 1`. At the end of the wait the attempt is accepted. The cap stays
  at 60 s.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-002 — Correct password during a cooldown is refused unchecked and keeps the count

- **Category:** security
- **Requirement:** auth.md §1 ("their password is not checked")
- **Preconditions:** registered user; 3 failures on key A
- **Steps:**
  1. Log in with the correct password during the 2 s cooldown.
  2. Advance 2 s, then send a wrong password. Next, send the correct password immediately.
  3. Advance 5 s, then send the correct password.
- **Expected result:** step 1 gets `429` with `Retry-After: 2`: no `data`, no `nexora_rt` or
  `nexora_dev` cookie, and no `auth_sessions` document. Step 2 gets `401`, then `429` with
  `Retry-After: 5`, so the counter reached 4 and was not reset. Step 3 gets `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-003 — Unknown email gets an identical ladder and identical responses

- **Category:** security
- **Requirement:** auth.md §1 key A ("identically whether or not an account exists"), §4.2
- **Preconditions:** `known@example.com` registered; `ghost@example.com` not registered; each is
  attacked from its own IP
- **Steps:** 1. Drive both emails in lockstep through 7 failures and the 60 s cooldown, as in
  BF-001.
- **Expected result:** at every step both get the same status, the same body (ignoring request
  IDs), the same headers (ignoring date, etag, request ID, content-length) and the same
  `Retry-After`. A `401` says `"Email or password is incorrect."`. No user is created for the
  unknown email.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-004 — Failure count decays 15 minutes after the last failure

- **Category:** edge
- **Requirement:** auth.md §1 "Decay"
- **Preconditions:** registered user; 3 failures at time T
- **Steps:**
  1. Advance to T + 15 min − 1 ms. Send a wrong password, then attempt again immediately.
  2. Advance 15 min from that last failure. Send a wrong password 3 times, then attempt again.
- **Expected result:** step 1 gets `401` (failure 4, not decayed), then `429` with
  `Retry-After: 5`. Step 2 gets `401` 3 times, all accepted at once, then `429` with
  `Retry-After: 2`. The count restarted at 1.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-005 — A successful login resets the key it used

- **Category:** functional
- **Requirement:** auth.md §1 "Success"
- **Preconditions:** registered user; no device cookie (key A)
- **Steps:**
  1. Make 4 failures, wait 5 s, then log in with the correct password.
  2. Send a wrong password 3 times, then attempt again.
- **Expected result:** step 1 ends with `200`. Step 2 gets `401` 3 times with no wait, then `429`
  with `Retry-After: 2`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-006 — IP key C tiers at 10, 20 and 30 failures across many emails

- **Category:** security
- **Requirement:** auth.md §1 key C; "Success" (does not reset C); "a login attempt must pass every
  key"
- **Preconditions:** `owner@example.com` registered; one spraying IP; each attempt uses a new email
- **Steps:**
  1. Make 31 single-attempt failures from one IP, probing each cooldown as in BF-001.
  2. The owner logs in with the correct password from the spraying IP, then from a fresh IP.
  3. Advance 60 s. The owner logs in from the spraying IP, then one more spray failure, then a
     probe.
- **Expected result:** failures 1–9 have no wait. The wait is 2 s after failures 10–19, 15 s after
  20–29 and 60 s after 30+, each exact. In step 2, the spraying IP gets `429` with
  `Retry-After: 60` and the password is not checked; the fresh IP gets `200`, so the account is not
  locked out. In step 3: `200`, `401`, then `429` with `Retry-After: 60`, so success did not reset
  C.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-007 — Failures from many IPs on one email still hit the email key

- **Category:** security
- **Requirement:** auth.md §1 key A
- **Preconditions:** registered `target@example.com`; every request comes from a new IP
- **Steps:**
  1. Make 7 failures, each from a different IP, probing each cooldown as in BF-001.
  2. From another new IP, log in with the correct password.
- **Expected result:** the ladder matches BF-001 even though no IP repeats. Step 2 gets `429` with
  `Retry-After: 60`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-008 — Email variants share one throttling key

- **Category:** edge
- **Requirement:** auth.md §2 "Email" normalisation (NFKC, trim, lowercase), §1 key A
- **Preconditions:** `alice@example.com` registered; each request from a new IP
- **Steps:**
  1. Send wrong passwords as `Alice@Example.com`, `  alice@example.com  ` and the full-width
     `ａｌｉｃｅ@example.com`.
  2. Attempt as `ALICE@EXAMPLE.COM` (wrong password), then as `alice@example.com` (correct
     password).
  3. Advance 2 s. Send a wrong password as `ALICE@example.com`, then attempt as
     `ａｌｉｃｅ@ｅｘａｍｐｌｅ.ｃｏｍ`.
- **Expected result:** step 1 gets `401` 3 times. Step 2 gets `429` with `Retry-After: 2` both
  times. Step 3 gets `401`, then `429` with `Retry-After: 5`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-009 — With trustProxy 0, rotating X-Forwarded-For does not escape key C

- **Category:** security
- **Requirement:** auth.md §9 "Client IP", §1 key C
- **Preconditions:** app started with `trustProxy: 0`
- **Steps:**
  1. Make 10 failures. Each uses a new email and a different `X-Forwarded-For`.
  2. Attempt with an 11th email and another new `X-Forwarded-For`.
- **Expected result:** failures 1–10 get `401`. Step 2 gets `429` with `Retry-After: 2`, and it is
  still `429` at 1 ms before the 2 s end. All requests count against the one socket IP.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-010 — The owner's recognised device logs in while key A is cooling down

- **Category:** security
- **Requirement:** auth.md §1 keys A and B, §3 `nexora_dev`; owner brief: lockout-DoS protection
- **Preconditions:** `owner@example.com` registered; the owner logged in earlier from a
  cookie-keeping client and holds `nexora_dev`
- **Steps:**
  1. An attacker on another IP, with no cookie, makes 7 failures.
  2. The attacker attempts again.
  3. The owner's client (with its cookies) logs in with the correct password.
  4. The attacker attempts again. The owner tries once more with no cookie.
- **Expected result:** step 2 gets `429` with `Retry-After: 60`. Step 3 gets `200`. Step 4 gets
  `429` with `Retry-After: 60` for both, because a key-B success does not reset key A.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-011 — A device cookie issued to another account does not give a fresh key

- **Category:** security
- **Requirement:** auth.md §1 key B ("issued to **that same account**")
- **Preconditions:** `victim@` and `mallory@` registered; mallory has logged in and holds her own
  `nexora_dev`
- **Steps:**
  1. Make 3 failures on the victim with no cookie.
  2. Attempt on the victim with mallory's cookie, using a wrong password and then the correct one.
  3. Attempt with a forged `nexora_dev` cookie.
  4. Advance 2 s. Send a wrong password with mallory's cookie, then attempt with no cookie.
- **Expected result:** steps 2–3 get `429` with `Retry-After: 2`. Step 4 gets `401`, then `429`
  with `Retry-After: 5`: the attempt that carried mallory's cookie counted on key A.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-012 — The coarse limiter allows N /auth requests per minute per IP, then recovers

- **Category:** security
- **Requirement:** auth.md §1 "Coarse limiter", §3 `Retry-After`, §9 (configurable limit)
- **Preconditions:** separate app with `authRateLimitPerMinute: 5`
- **Steps:**
  1. From one IP, send 5 requests mixing login and register.
  2. Send a 6th (login) and a 7th (register).
  3. Send a login from a second IP.
  4. Advance 60 s, then send a login from the first IP.
- **Expected result:** step 1 gets `401` or `202`. Step 2 gets `429 RATE_LIMITED`, each with an
  integer `Retry-After` of 1–60. Step 3 gets `401` (the limit is per IP). Step 4 gets `401`, so the
  limiter recovered.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-013 — No permanent lockout: after the 60 s cap the correct password works

- **Category:** security
- **Requirement:** auth.md §1 ("No permanent lockout")
- **Preconditions:** registered user; every request from a new IP
- **Steps:**
  1. Make 12 failures, checking each wait.
  2. Log in with the correct password at once, at 60 s − 1 ms, and at 60 s.
- **Expected result:** after failures 7–12 the wait stays exactly 60 s. Step 2 gets `429` with
  `Retry-After: 60`, then `429` with `Retry-After: 1`, then `200`. The user's `status` is
  unchanged.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-BF-014 — Failures and throttles are audited without secrets

- **Category:** security
- **Requirement:** auth.md §7 (types, outcomes, "never stored")
- **Preconditions:** `audited@example.com` registered; client IP `203.0.113.7`
- **Steps:**
  1. Send 3 wrong passwords, then the correct password during the cooldown.
  2. Send 1 wrong password for an unknown email.
  3. Read `security_events`.
- **Expected result:** exactly 4 `login_failure` events (outcome `failure`) and exactly 1
  `login_throttled` event (outcome `blocked`). Every event has a string `ipHash` that does not
  contain the raw IP, and a severity of `info`, `warning` or `high`. No event anywhere contains the
  wrong password, the correct password or the raw IP.
- **Status:** Approved, frozen 2026-12-10

## Change log

- 2026-12-10 — QA-AUTH-BF-001…014 — created (Draft) by separate QA session
- 2026-12-10 — all scenarios — approved and frozen by the owner, no changes
