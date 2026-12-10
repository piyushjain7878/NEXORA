# QA results log

Append-only record of every independent QA run (`npm run test:qa`), as required by
[ADR 0005](adr/0005-independent-qa.md).

Rules:

- Add a new entry for every run that is reported. Never edit or delete an earlier entry; if an
  entry turns out to be wrong, add a correction entry that references it.
- Record failures exactly as observed, with the root cause, the fix and the re-run result.
- Changes to a scenario's expected result are recorded here too, with who approved them.

Entry format:

```
## Run N — YYYY-MM-DD — <batch / purpose>

- Commit: <hash, or "uncommitted" with a description of the working tree>
- Command: npm run test:qa
- Suites / tests: <passed> passed, <failed> failed, <total> total
- Scenarios exercised: <spec files and IDs>
- Failures: <ID — observed vs expected — root cause — fix — re-run result>, or "none"
- Spec changes: <ID — change — approved by>, or "none"
- Notes: anything a reviewer should know
```

---

## Run 1 — 2026-12-10 — Batch 0: harness self-check only

- Commit: uncommitted (no commits on `main` yet; Batch 0 foundation in the working tree)
- Command: `npm run test:qa`
- Suites / tests: 1 suite, 2 passed, 0 failed, 2 total
- Scenarios exercised: none. Only `qa/tests/_harness.selfcheck.test.js` ran, which proves the
  runner works (in-memory database starts, app boots through `qa/support`, HTTP round-trips to the
  health endpoints).
- Failures: none
- Spec changes: none (no specs exist yet)
- Notes: **This is not independent QA evidence.** The self-check was written by Code0 in Batch 0.
  Independent scenarios begin with Batch 1, designed by the QA owner from the reviewed contract.
  The import boundary was also verified: a deliberate `server/src` import added to a QA test made
  `npm run lint` fail with `no-restricted-imports`; the probe was then removed and lint passed.

## Spec change record — 2026-12-10 — Phase 1: expected results approved and frozen

This is **not a test run**, and no QA tests were executed for this entry. The Phase 1 auth tests
have not run yet, because the implementation does not exist.

- Scenarios: 78 across five area specs in `server/qa/specs/auth-*.md`, with 85 tests in
  `server/qa/tests/auth/`.
- Approved by: the project owner, 2026-12-10. All 78 scenarios are now **Approved and frozen**.
- Spec changes, each directed by the owner and applied by Code0 exactly as directed:
  - **QA-AUTH-ROT-003:** the late presentation is at R + 10 s − 1 ms, and `409` is still
    expected. The window is `[R, R + 10 s)`.
  - **QA-AUTH-ROT-004:**
    - Before: the second replay inside the window was reuse, so the session was revoked.
    - Now: repeated replays inside the window stay `409`, nothing is revoked, and there is no reuse
      event.
  - **QA-AUTH-ROT-005:** reuse is now asserted at exactly R + 10 s.
  - **QA-AUTH-ROT-008:**
    - Before: 10 parallel refreshes revoked the session.
    - Now: exactly one `200` and nine `409` responses. One cookie and one successor are issued,
      nothing is revoked, and the winner's token keeps working.
  - **QA-AUTH-RBAC-006:**
    - Before: admin revoke did not consume the step-up, so a repeat gave `200 { revokedCount: 0 }`.
    - Now: the step-up is single-use. A repeat gives `403 STEP_UP_REQUIRED`, and a `404` for an
      unknown user also consumes the grant.
  - **QA-AUTH-CSRF-005:**
    - Before: another user's planted cookie caused that user's session to be revoked.
    - Now: that session is not revoked. The browser cookie is replaced, and the other session can
      still refresh from its own client.
- Rationale: [ADR 0006](adr/0006-refresh-concurrency-session-switching-step-up.md). The full list
  of resolved questions is in `server/qa/specs/phase-1-auth.md`.
- From now on, frozen expected results are not changed to suit the implementation.
