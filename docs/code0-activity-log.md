# Code0 activity log

A factual record of how Code0 (the AI coding agent used on this project) contributed, what the
project owner verified independently, and the outcome. The submission requires 3–5 genuine
activities; entries are added as they happen and are not rewritten afterwards.

> Note added 2026-12-12: from Batch 1.A onwards, work by Claude Code is recorded separately in
> [`claude-code-activity-log.md`](claude-code-activity-log.md). The entries below are unchanged.

Fields:

- **Asked:** what the project owner requested.
- **Code0 contributed:** what Code0 produced or found.
- **Independently verified:** what the project owner checked themselves, and how. Left open until
  the owner has done it; Code0 does not fill this in on the owner's behalf.
- **Outcome:** what happened as a result.

---

## Activity 1 — Workspace inspection and architecture proposal

- **Date:** 2026-12-10
- **Asked:** inspect the workspace without generating code; report structure, dependencies,
  whether the project is fresh, recommended architecture, dependencies, implementation batches,
  risks and development order.
- **Code0 contributed:**
  - Found the repository empty (git initialised on `main`, no commits) and checked the toolchain:
    Node 22.14 and npm 10.9 present; no MongoDB, mongosh, Docker or Redis installed.
  - Identified the main technical risk early: MongoDB multi-document transactions require a
    replica set, which no local tooling provided.
  - Proposed the modular monolith, ledger design (journals plus immutable entries, cached
    balances updated in the same transaction), session design, batch plan and a risk register.
  - Raised four decisions for the owner: development database, JavaScript or TypeScript, currency,
    deadline.
- **Independently verified:** the owner reviewed the report and made the four decisions (existing
  Atlas cluster with an in-memory replica set for tests; JavaScript ES modules with Zod; INR as
  integer paise; 72-hour deadline).
- **Outcome:** decisions recorded in ADRs 0002–0004; architecture carried into the Batch 0 plan.

## Activity 2 — Batch 0 plan

- **Date:** 2026-12-10
- **Asked:** produce the complete Batch 0 report (architecture, risks, roadmap) for approval,
  without implementing.
- **Code0 contributed:** a written plan covering the final architecture, API conventions, money
  library design, database layer with a startup transaction-support check, the Atlas `db:check`
  script, the test harness, a client scaffold, a documentation set, a 72-hour roadmap with
  cut-lines, a risk list and the exact verification commands.
- **Independently verified:** the owner reviewed the plan and found three gaps (see Activity 3).
- **Outcome:** revised before approval.

## Activity 3 — Plan revised after the owner's review

- **Date:** 2026-12-10
- **Asked:** the owner required (1) functional and domain test specifications designed
  independently of the Code0 implementation, (2) `npm run dev` in the approved command list, and
  (3) Atlas safety: no database command before the owner confirms the configuration, no exposure of
  the URI or credentials, and an explanation before the temporary-collection check.
- **Code0 contributed:**
  - A separate independent QA workflow: its own folder and command, an ESLint import boundary,
    ownership rules (Code0 never edits expected results), a scenario template and an append-only
    results log.
  - The Atlas check split into a read-only preflight and a separate write check with a uniquely
    named, always-dropped scratch collection; a URI and credential scrubber for every error path.
  - The development command and its dependency added to the plan.
- **Independently verified:** the owner reviewed and approved revision 2 of the plan.
- **Outcome:** ADR 0005 (independent QA); the gated Atlas procedure in ADR 0002.

## Activity 4 — Batch 0 implementation (in progress)

- **Date:** 2026-12-10
- **Asked:** implement the approved Batch 0 plan task by task, with evidence for each.
- **Code0 contributed:**
  - The workspace, server foundation, database layer, QA harness, client scaffold and this
    documentation set.
  - 153 developer tests and a 2-test QA harness self-check, all passing in Code0's runs.
  - **A defect caught by Code0's own test:** errors logged through the per-request logger
    (pino-http) bypassed the secret-scrubbing serializer, so a database connection string
    including its password reached the log. Fixed by passing the scrubbing serializer to pino-http
    as well; nested error causes are now scrubbed too, and the test remains as a regression guard.
  - **An incorrect assumption corrected:** Code0 expected an injected `{ "$ne": ... }` filter to
    match nothing; the observed behaviour was stricter (the query is rejected with a cast error).
    The developer test was corrected to the verified behaviour and the finding documented.
- **Independently verified:** _pending — to be completed by the project owner_ (for example:
  re-running `npm test` and `npm run test:qa`, reviewing the diff, running the Atlas checks).
- **Outcome:** _pending_ — Batch 0 offline verification and the gated Atlas verification are the
  remaining steps.
