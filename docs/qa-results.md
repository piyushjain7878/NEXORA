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
