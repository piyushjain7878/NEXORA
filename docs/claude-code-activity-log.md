# Claude Code activity log

A factual record of what Claude Code (Anthropic's AI coding agent) contributed to NEXORA, what the
project owner verified independently, and the outcome. It covers Claude Code only. Earlier work by
Code0 stays in [`code0-activity-log.md`](code0-activity-log.md) and is not reattributed here.
Entries are added as they happen and are not rewritten afterwards.

Claude Code follows the QA ownership rules in [`server/qa/README.md`](../server/qa/README.md) and
the 2026-12-12 amendment to [ADR 0005](adr/0005-independent-qa.md): it never changes a QA expected
result, test or support seam to make a failing test pass.

Fields:

- **Asked:** what the project owner requested.
- **Claude Code contributed:** what Claude Code produced or found.
- **Independently verified:** what the project owner checked themselves, and how. Left open until
  the owner has done it; Claude Code does not fill this in on the owner's behalf.
- **Outcome:** what happened as a result.

---

## Activity 1 — Repository audit before continuing Phase 1

- **Date:** 2026-12-12
- **Asked:** read the whole repository and audit it before any change: status, missing
  functionality, defects, correction order, dependency risks, batches and security concerns.
- **Claude Code contributed:**
  - Read every tracked file. Exceptions: `package-lock.json` (generated); the 99,840-line password
    list (checked by size and SHA-256 only, which matches `data/README.md`); `server/.env`, of
    which only key names were checked, never values.
  - Ran the existing checks without changing anything: lint and Prettier passed, the developer
    suite passed (13 suites, 262 tests), and the independent QA suite gave 2 passed and 118 failed
    of 120, every failure traced to missing Phase 1 code.
  - Reported defects D1–D7:
    - D1: `AUTH_SECRET` missing from the local configuration;
    - D2: the invalid-credentials default message differed from the contract;
    - D3: the admin bootstrap module is missing;
    - D4: the `seed:admin` script is missing;
    - D5: ROT-005 and ROT-006 wording contradicted the frozen tests;
    - D6: documentation statuses and test counts were stale;
    - D7: the README's secret command printed the secret.
  - Flagged implementation risks for Batch 1, for example: global `sanitizeFilter` also
    neutralises operators written in service code, so trusted operators need `mongoose.trusted()`;
    token expiry checks must read the injected clock, not real time.
  - Proposed Batch 1 steps 1.A–1.I.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** the owner approved Batch 1.A only.

## Activity 2 — Batch 1.A: housekeeping

- **Date:** 2026-12-12
- **Asked:** fix D2, D5, D6 and D7; create this log; extend the QA ownership rules to every AI
  coding agent. No authentication routes, no QA test or expected-result changes, no changes to
  `server/.env`, no push.
- **Claude Code contributed:**
  - **D2:** `AppError.invalidCredentials()` now defaults to the contract text
    `Email or password is incorrect.`
  - **D5:** ROT-005 and ROT-006 expected results now spell out the reuse response the frozen tests
    assert. This was a wording change only, logged in the spec, in `phase-1-auth.md` and in
    `qa-results.md`.
  - **D6:** brought the status lines and test counts up to date in the README, `roadmap.md` (plus
    a mapping of the five project phases onto batches 0–9), the `auth.md` status line,
    `limitations.md`, `testing-strategy.md` and `architecture.md`.
  - **D7:** the README now has a command that writes `AUTH_SECRET` straight into `server/.env`,
    never prints it, and refuses to replace an existing one. Tested only on a throwaway copy of
    `.env.example` in a temporary folder, which was deleted; the value was never displayed. The
    real `server/.env` was not touched.
  - **QA ownership:** the rules in `server/qa/README.md`, `testing-strategy.md` and
    `limitations.md` now bind every AI coding agent. ADR 0005 gained a dated amendment, with its
    original text kept.
  - Recorded the QA run honestly (`qa-results.md`, Run 2): 2 passed, 118 failed, the same as
    before the batch.
- **Not done (by instruction):** D1 is for the owner to run with the README command. D3 and D4
  are Batch 1.B.
- **Independently verified:** _pending — to be completed by the project owner._
- **Outcome:** one local commit on `feature/phase-1-auth`, not pushed.
