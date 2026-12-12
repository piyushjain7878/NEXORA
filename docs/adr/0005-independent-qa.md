# ADR 0005 — Independent QA, separate from developer tests

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** project owner, during review of the Batch 0 plan

## Context

NEXORA is developed with an AI coding agent (Code0). If the same agent writes both the
implementation and the tests that judge it, the tests tend to encode the implementation's own
assumptions: a misunderstanding of a requirement is then reproduced in both, and every test
passes. For a financial system that is the failure mode that matters most.

The project brief also requires black-box, negative, edge-case, security, concurrency and
regression testing, with honest reporting of failures, and forbids adjusting expected results to
fit the implementation.

## Decision

Keep two kinds of tests apart:

1. **Developer tests** (`server/tests/`, `npm test`). Written by Code0 alongside the code to prove
   plumbing and units work as designed. Documented as _not_ independent evidence.
2. **Independent QA** (`server/qa/`, `npm run test:qa`). Scenarios designed by the project owner, or
   by a separate QA session that sees only the requirements and the reviewed API contract, never
   the implementation.

Supporting rules:

- Each batch publishes its API contract in `docs/api/` before implementation; QA works from it.
- QA tests reach the application only over HTTP through `qa/support/`. ESLint fails the build if a
  QA test imports from `server/src`.
- Code0 never changes a QA expected result. A failing QA test is fixed in the implementation; a
  disputed scenario is raised with the spec owner, who alone may change it, with the change logged.
- Every QA run is appended to `docs/qa-results.md`, failures included, and entries are never
  rewritten.

## Consequences

- Requirement misunderstandings surface as failing QA tests rather than passing silently.
- Each batch has an extra step (contract first, then scenarios), which costs time within the
  72-hour budget. This is accepted: correctness evidence for the ledger, transfers and security
  is never cut.
- The import boundary is enforced by tooling. Spec authorship and "no edits to expected results"
  are process rules, auditable through git history and the results log.

## Amendment — 2026-12-12: the rules bind every AI coding agent

- **Decided by:** the project owner, when Claude Code began contributing (Batch 1.A).
- The rules above name Code0 because it was the only agent when this ADR was written. They now
  apply to **every AI coding agent** working on the implementation, including Claude Code: no agent
  changes a QA expected result, a QA test or a support seam so that a failing test passes; a
  disputed scenario goes to the spec owner, who alone may change it, and the change is logged with
  the name of the agent that applied it.
- Each agent's contributions are logged separately and are not reattributed:
  [`code0-activity-log.md`](../code0-activity-log.md) and
  [`claude-code-activity-log.md`](../claude-code-activity-log.md).
- The original decision text above is kept unchanged as the historical record.

## Limitations

- A separate QA session is still an AI model. Its independence comes from information separation
  (no access to the implementation) and from the project owner's review, not from being a
  different kind of reviewer.
- QA runs the application in-process against an in-memory database, not against a deployed
  environment.
