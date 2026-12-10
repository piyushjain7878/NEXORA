# QA scenarios — MODULE NAME

Copy this file to `qa/specs/<module>.md` and replace the placeholders.

- **Module:** e.g. Authentication & sessions (Batch 1)
- **Contract:** link to `docs/api/<module>.md`, and the version or date reviewed
- **Requirements covered:** e.g. project brief §4 Banking Domain, §5 Security
- **Spec owner:** name of the person responsible for this spec
- **Designed by:** project owner / separate QA session (state which)
- **Designed without access to `server/src`:** yes / no
- **Date:** YYYY-MM-DD

## Scenarios

Scenario IDs are permanent: never reuse or renumber an ID. Retire a scenario by marking it
**Withdrawn** with a reason, rather than deleting it.

Categories: functional, negative, edge, security, concurrency, regression.

### QA-MODULE-001 — short title

- **Category:** functional
- **Requirement:** the requirement or contract section this checks
- **Preconditions:** the state before the test (users, accounts, balances…)
- **Steps:**
  1. Request method, path and body.
  2. …
- **Expected result:** status code, response body fields, and resulting state (for example
  balances or ledger entries), exactly as the contract specifies
- **Status:** Draft / Approved / Withdrawn

### QA-MODULE-002 — short title

- **Category:** negative
- **Requirement:** …
- **Preconditions:** …
- **Steps:**
  1. …
- **Expected result:** …
- **Status:** Draft

## Change log

Only the spec owner changes a scenario. Record every change here and in `docs/qa-results.md`.

- YYYY-MM-DD — QA-MODULE-00N — what changed, why, and who approved it
