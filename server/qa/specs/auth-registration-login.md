# QA scenarios — Authentication: registration, password policy, login, enumeration (Area A)

- **Module:** Authentication & sessions (Phase 1), Area A
- **Contract:** [docs/api/auth.md](../../../docs/api/auth.md), reviewed as approved on 2026-12-10
- **Requirements covered:** owner Phase 1 brief — public registration is CUSTOMER only; NIST-style
  passwords 15–128, no composition rules, offline blocklist, never truncated; generic auth errors
  that never reveal account existence, including through timing
- **Spec owner:** project owner
- **Designed by:** separate QA session
- **Designed without access to `server/src`:** yes
- **Date:** 2026-12-10

## Scenarios

### QA-AUTH-REG-001 — Password length boundaries at 14/15/128/129 code points (ASCII)

- **Category:** edge
- **Requirement:** auth.md §2 Password (15–128 characters), §4.1
- **Preconditions:** empty database; each request from a distinct client IP
- **Steps:**
  1. `POST /api/v1/auth/register` with a valid email and an ASCII password of 14, 15, 128 and 129
     code points (no runs, repeats, list words or email local part), one email per length.
  2. For accepted lengths, `POST /api/v1/auth/login` with the same password.
- **Expected result:** 14 and 129 → `400 VALIDATION_ERROR`, `details[].path` contains
  `body.password`, the body does not echo the password, no `users` document. 15 and 128 → `202`
  with the exact §4.1 body, no `Set-Cookie`, exactly one `users` document, and login → `200`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REG-002 — Length counts code points, not UTF-16 units (emoji)

- **Category:** edge
- **Requirement:** auth.md §2 (length counted in Unicode code points after NFKC)
- **Preconditions:** empty database
- **Steps:**
  1. Register passwords mixing ASCII and astral-plane emoji: 14 cp (21 UTF-16 units), 15 cp (22),
     128 cp (192), 129 cp (193).
  2. Log in with the 128-cp password; then with its first 127 code points; then with its first 128
     UTF-16 units.
- **Expected result:** 14 cp → 400, 15 cp → 202, 128 cp → 202, 129 cp → 400 (policy error on
  `body.password`). Login with the full 128-cp password → 200; both truncated forms →
  `401 INVALID_CREDENTIALS`.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REG-003 — NFKC is applied before the length is counted

- **Category:** edge
- **Requirement:** auth.md §2 (NFKC first, then count)
- **Preconditions:** empty database
- **Steps:**
  1. Register `U+FB01 'ﬁ'` + 13 ASCII (14 cp raw, 15 cp after NFKC).
  2. Log in with the exact string typed at registration.
  3. Register `'e' + U+0301` + 13 ASCII (15 cp raw, 14 cp after NFKC).
  4. Register `'ﬁ'` + 127 ASCII (128 cp raw, 129 cp after NFKC).
- **Expected result:** step 1 → 202; step 2 → 200; steps 3 and 4 → `400 VALIDATION_ERROR` on
  `body.password` and no user created.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REG-004 — An over-long password is rejected, never truncated

- **Category:** security
- **Requirement:** auth.md §2 ("rejected, never truncated"), §4.2
- **Preconditions:** empty database
- **Steps:**
  1. Register `trunc@example.com` with a 129-cp password P129.
  2. Log in as `trunc@example.com` with the first 128 cp of P129.
  3. Register `exact128@example.com` with a 128-cp password P128; log in with P128 + one extra
     character, then with P128.
  4. Register `exact128@example.com` again with a different 129-cp password, then log in with P128.
- **Expected result:** 1 → 400 on `body.password`, no `users`/`user_credentials` documents;
  2 → `401 INVALID_CREDENTIALS`; 3 → 401 then 200; 4 → 400 (not 202), the stored hash is unchanged
  and P128 still logs in.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REG-005 — Breached, common, contextual and patterned passwords are blocked

- **Category:** security
- **Requirement:** auth.md §2 rejection rules; owner brief (offline blocklist, no composition rules)
- **Preconditions:** empty database; email `marigold.tester@example.com`
- **Steps:**
  1. Register that email with each of: `passwordpassword`, `PASSWORDpassword`,
     `password123456789`, full-width `ｐａｓｓｗｏｒｄｐａｓｓｗｏｒｄ`, `2024passwordpassword!!`,
     `qqqqqqqqqqqqqqqq`, `Zt!qabcdefghWm#k`, `Wm#k12345678Zt!q`, `Vx#MariGold.Tester!9k`,
     `Tq7#Vm2!NEXORA@Pz4$`.
  2. Register it with a compliant password; then retry two blocked passwords for the now-existing
     email.
  3. Control: register `control@example.com` with all-lowercase `zt!qabcdefg#wm9kp` (a
     7-character run, no digits/upper case requirement).
- **Expected result:** every step-1 and step-2 retry → `400 VALIDATION_ERROR` on `body.password`
  (same for existing and new email), body does not echo the password; the compliant registration
  → 202. Control → 202 and logs in (no composition rules; a 7-run is allowed).
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REG-006 — Unknown fields are rejected; public registration is always CUSTOMER

- **Category:** security
- **Requirement:** auth.md §2 Unknown fields, §4.1, §6 role assignment
- **Preconditions:** an ADMIN created through `bootstrapAdmin`
- **Steps:**
  1. Register a valid body plus, one at a time: `role:'ADMIN'`, `role:'CUSTOMER'`,
     `status:'active'`, `permissions:['audit:read']`, `isAdmin:true`, `nickname:'x'`.
  2. Register the same email with a valid body and no extra fields; log in.
- **Expected result:** every step-1 request → `400 VALIDATION_ERROR` with no user created. Step 2
  → 202; the stored `users.role` is `CUSTOMER`; login `data.user.role` is `CUSTOMER`; exactly one
  ADMIN exists (the bootstrap one).
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REG-007 — Duplicate registration: identical 202, nothing changes

- **Category:** security
- **Requirement:** auth.md §4.1 (same body; duplicate changes nothing), §2 email normalisation
- **Preconditions:** `dup@example.com` registered with P1 and name "Original Name"
- **Steps:**
  1. Register `DUP@Example.com` with P2 and name "Attacker Name".
  2. Log in with P2, then with P1.
- **Expected result:** both registrations → 202 with identical bodies and no `Set-Cookie`; one
  `users` document; `fullName`, `role` and `passwordHash` unchanged; P2 → 401, P1 → 200.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-REG-008 — Passwords are stored only as salted Argon2id

- **Category:** security
- **Requirement:** auth.md §8 (`$argon2id$`), §7 (no passwords in events)
- **Preconditions:** empty database
- **Steps:**
  1. Register two users with the same password P.
  2. Read `user_credentials`, `users` and `security_events`.
- **Expected result:** two credentials, each `passwordHash` starts `$argon2id$`; the hashes differ
  (per-user salt); P does not appear in any document of the three collections.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-LOGIN-001 — Successful login response shape and cookies

- **Category:** functional
- **Requirement:** auth.md §4.2, §1 (access 300 s, absolute 7 days), §3 cookies
- **Preconditions:** a registered customer
- **Steps:**
  1. `POST /api/v1/auth/login` with correct credentials (no `Origin`).
- **Expected result:** `200`, `success: true`; `data` has exactly `accessToken` (three-part JWT,
  not `alg: none`), `accessTokenExpiresAt` = login time + 300 s (ISO, ms), `user` with exactly
  `{ id (24 hex), email, fullName, role: 'CUSTOMER' }`, `session` with exactly
  `{ id (UUID), absoluteExpiresAt = login time + 7 d }`. `Set-Cookie` has `nexora_rt` and
  `nexora_dev`, both `HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth`. The body contains neither
  the password, a hash nor the refresh-token value. An `auth_sessions` document with that `_id`
  belongs to the user.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-LOGIN-002 — Unknown email and wrong password are indistinguishable

- **Category:** security
- **Requirement:** auth.md §4.2 (401 body, status and headers identical); owner brief
- **Preconditions:** `known@example.com` registered; each attempt from a fresh IP
- **Steps:**
  1. Log in with `unknown@example.com` + any password.
  2. Log in with `known@example.com` + a wrong password.
  3. Log in with `known@example.com` + a wrong 1,024-character password.
- **Expected result:** all → `401 INVALID_CREDENTIALS`, message `"Email or password is
incorrect."`, no `Set-Cookie`; bodies identical (after removing `requestId`); header sets
  identical except `Date`, `ETag`, `Content-Length`, request-id and rate-limit-reset headers.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-LOGIN-003 — Normalised email equivalence at login

- **Category:** functional
- **Requirement:** auth.md §2 Email (NFKC, trim, lowercase)
- **Preconditions:** `alice@example.com` registered with P
- **Steps:**
  1. Log in with P as `ALICE@EXAMPLE.COM`, `Alice@Example.com`, `  alice@example.com  `,
     `ａｌｉｃｅ@example.com`, `ＡＬＩＣＥ@Example.com`.
  2. Log in as `Alice@Example.com` with a wrong password.
  3. Register `ａｌｉｃｅ@example.com` with P2; log in with P2.
- **Expected result:** every step-1 login → 200 with the same `user.id`; step 2 → 401;
  step 3 → 202, still one `users` document, P2 → 401.
- **Status:** Approved, frozen 2026-12-10

### QA-AUTH-LOGIN-004 — No timing side channel between unknown email and wrong password

- **Category:** security
- **Requirement:** owner brief (no existence leak through timing); auth.md §4.2
- **Preconditions:** 10 registered users; `trustProxy: 1`; every attempt uses a distinct email and
  IP so no throttling key reaches a delay
- **Steps:**
  1. Discard one warm-up attempt per group.
  2. Interleave 9 wrong-password logins on existing emails and 9 logins on unknown emails,
     alternating order per round; time each end-to-end.
- **Expected result:** every attempt → 401. With median times K and U:
  `|K − U| < 150 ms` **and** `(max+5)/(min+5) < 3`. Medians of 9 resist GC/scheduler outliers;
  the 150 ms bound tolerates CI noise; the ratio catches the classic bug (skipping the hash for
  unknown users is typically a ≥10× gap even when test Argon2 parameters are cheap); +5 ms
  smoothing stops two very fast medians from failing on jitter.
- **Status:** Approved, frozen 2026-12-10

## Change log

- 2026-12-10 — QA-AUTH-REG-001…008, QA-AUTH-LOGIN-001…004 — created (Draft) by separate QA
  session; pending owner approval
- 2026-12-10 — all scenarios — approved and frozen by the owner, no changes
