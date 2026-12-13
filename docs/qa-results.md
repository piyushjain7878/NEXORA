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

## Spec change record — 2026-12-12 — ROT-005 and ROT-006 wording (no behaviour change)

This is **not a test run**.

- Directed by: the project owner, 2026-12-12. Applied by: Claude Code.
- **QA-AUTH-ROT-005, QA-AUTH-ROT-006** (`server/qa/specs/auth-tokens-rotation.md`): the expected
  results said "same as ROT-004". After the 2026-12-10 decision, ROT-004 is the non-revoking `409`
  case, so the text contradicted the frozen tests. Both now spell out the reuse response:
  `401 UNAUTHENTICATED`, cookie cleared, session revoked, one high-severity
  `refresh_token_reuse` event, and the newest token and its access token rejected. This is exactly
  what the frozen tests assert.
- Test files, expected behaviour and freeze status: unchanged.

## Run 2 — 2026-12-12 — Batch 1.A (housekeeping): pre-implementation baseline

- Commit: uncommitted. The working tree is the Batch 1.A documentation changes plus the contract
  text for the default invalid-credentials message (`server/src/lib/errors.js`), on top of
  `fa75e3a` on `feature/phase-1-auth`. The commit is recorded in
  `docs/claude-code-activity-log.md`.
- Command: `npm run test:qa`
- Suites / tests: 1 suite passed, 5 failed; **2 passed, 118 failed, 120 total**. (85 auth test
  definitions; `test.each` expands them to 118 Jest tests.)
- Scenarios exercised: all five Phase 1 area files and the harness self-check.
- Failures: all 118 auth tests. **Root cause: the Phase 1 endpoints are not implemented yet.**
  113 fail on their first request with `404` (no `/auth/*` or `/admin/*` route); 5 fail because
  `src/modules/auth/admin-bootstrap.js`, which `qa.bootstrapAdmin` loads, does not exist yet. No
  failure points at a defect in existing code. Fix: Batches 1.B–1.G. Re-run: after each of them.
- Spec changes: ROT-005 and ROT-006 wording only (record above).
- Notes: the same 2 passed / 118 failed result was observed before any Batch 1.A change. Batch 1.A
  does not reduce the failures and does not try to.

## Run 3 — 2026-12-12 — Batch 1.B (admin bootstrap and permissions)

- Commit: uncommitted Batch 1.B changes on top of `0799f31` (`feature/phase-1-auth`). The commit
  is recorded in `docs/claude-code-activity-log.md`.
- Command: `npm run test:qa`
- Suites / tests: 1 suite passed, 5 failed; **2 passed, 118 failed, 120 total** (unchanged).
- Scenarios exercised: all five Phase 1 area files and the harness self-check.
- Failures: all 118 auth tests. **All 118 now fail at an HTTP request that gets `404`**, because no
  `/auth/*` or `/admin/*` route exists yet. The 5 failures that Run 2 attributed to the missing
  `admin-bootstrap.js` are gone: `qa.bootstrapAdmin` now runs. For example, QA-AUTH-RBAC-008 now
  passes its first checks:
  - the weak password is rejected;
  - there is no `system_bootstrap` document and no ADMIN;
  - the valid bootstrap succeeds.

  It then stops at the admin's sign-in (`404`). No failure points at a defect in Batch 1.B code.
  Fix: Batches 1.C–1.G.

- **Harness defect, present since Run 1 of Batch 1 and not reported until now:**
  `qa/tests/auth/brute-force.test.js` also reports "Test suite failed to run", with
  `MongooseError: Connection operation buffering timed out after 10000ms` in its `afterAll`
  (`qa.stop()` → `dropDatabase`).
  - Cause: the file starts nested QA apps (around lines 410 and 450). Their `stop()` calls
    `disconnectDatabase()`, which closes the single shared Mongoose connection. The outer app's
    final `stop()` then waits for a connection that no longer exists.
  - It does not change the test counts, and it is not caused by any implementation code.
  - It will keep that file red after every scenario passes, unless the harness is changed.
  - It sits in `qa/support/http.js` and `qa/tests/`, so it is **reported to the QA owner, not
    fixed by Claude Code**.
  - Correction: the Run 2 entry above did not mention this error. The raw output of Run 2 (and of
    the pre-1.A baseline) contains it too.
- Spec changes: none. No QA test, spec or support file changed.

## Run 4 — 2026-12-12 — Sprint A (authentication API)

- Commit: Sprint A changes on top of `2968ccb` (`feature/phase-1-auth`). The commit is recorded in
  `docs/claude-code-activity-log.md`.
- Command: `npm run test:qa`
- Suites / tests: 5 suites passed, 1 failed; **120 passed, 0 failed, 120 total**.
- Scenarios exercised: all five Phase 1 area files and the harness self-check.
- Failures: no test fails. `qa/tests/auth/brute-force.test.js` is still reported as a failed suite
  **only** because of the harness teardown defect described in Run 3 (`MongooseError: Connection
operation buffering timed out after 10000ms` in `afterAll`, `qa.stop()` → `dropDatabase`). Every
  test in that file passes. The defect stays with the QA owner; it is not fixed or hidden here.
- Spec changes: none. No QA test, spec or support file changed.

## Run 5 — 2026-12-12 — Sprint B (financial core)

- Commit: Sprint B changes on top of `8059017` (`feature/phase-1-auth`). The commit is recorded in
  `docs/claude-code-activity-log.md`.
- Command: `npm run test:qa`
- Suites / tests: 5 suites passed, 1 failed; **120 passed, 0 failed, 120 total** (unchanged).
- Scenarios exercised: all five Phase 1 area files and the harness self-check. There are no QA
  scenarios for the financial core yet; it is covered by developer tests only.
- Failures: no test fails. `qa/tests/auth/brute-force.test.js` is still reported as a failed suite
  only because of the harness teardown defect described in Run 3. It stays with the QA owner.
- Spec changes: none. No QA test, spec or support file changed.

## Run 6 — 2026-12-13 — Sprint C (web portals)

- Commit: Sprint C changes on top of `24c0122` (`feature/phase-1-auth`). The commits are recorded
  in `docs/claude-code-activity-log.md`.
- Command: `npm run test:qa`
- Suites / tests: 5 suites passed, 1 failed; **120 passed, 0 failed, 120 total** (unchanged).
- Failures: no test fails. `qa/tests/auth/brute-force.test.js` is still reported as a failed suite
  only because of the harness teardown defect described in Run 3. It stays with the QA owner.
- Spec changes: none. No QA test, spec or support file changed.
- Not QA: the end-to-end journey check (`npm run verify:journeys`, 49/49) is a developer check
  written by the same agent that wrote the client, so it is not independent evidence.

## Run 7 — 2026-12-13 — Final hardening (risk flags, notifications, client fixes)

- Commit: changes on top of `e61fe6d`, committed as `32dfd84` and `662607c`
  (`feature/phase-1-auth`), plus the documentation commit recording this run.
- Command: `npm run test:qa`
- Suites / tests: 5 suites passed, 1 failed; **120 passed, 0 failed, 120 total** (unchanged).
- Failures: no test fails. `qa/tests/auth/brute-force.test.js` is still reported as a failed suite
  only because of the harness teardown defect (Run 3). It stays with the QA owner.
- **Root cause of the teardown defect (read-only investigation, nothing changed).** Every QA app
  started by `startQaApp()` in one test file shares mongoose's single global connection. The
  brute-force file starts two nested apps (`direct`, `coarse`); each nested `afterAll` calls
  `stop()`, which runs `mongoose.disconnect()` and closes that shared connection. The outer
  `afterAll` then calls `qa.stop()` → `mongoose.connection.dropDatabase()` on a closed
  connection, which mongoose buffers until it times out after 10 s. Suggested fix for the QA owner
  (in `qa/support/http.js`, owner's approval needed): count started apps and disconnect only
  when the last one stops, dropping each app's own database with
  `mongoose.connection.useDb(dbName).dropDatabase()`. No expected result changes.
- Spec changes: none. No QA test, spec or support file changed.
- Not QA (developer checks by the same agent): `npm run verify:journeys` 56/56 and
  `npm run verify:browser` 61/61 (headless Chrome, production build, separate in-memory demo
  stack).
