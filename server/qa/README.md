# Independent QA

This folder holds NEXORA's **independent** functional and domain tests. It is deliberately separate
from the developer tests in `server/tests/`, which the AI coding agent doing the implementation
(Code0, and from Batch 1.A Claude Code) writes alongside the code.

Decision record: [ADR 0005](../../docs/adr/0005-independent-qa.md). Results log:
[`docs/qa-results.md`](../../docs/qa-results.md).

## Why it is separate

A test written by the same author as the code, from the same assumptions, tends to confirm those
assumptions rather than challenge them. Independent QA tests are designed from the **requirements
and the published API contract only**, so a disagreement between the two shows up as a failing
test instead of being silently baked into both.

- **Developer tests** (`server/tests/`, `npm test`): written by the implementing agent. They
  prove plumbing and units behave as designed. They are _not_ independent evidence.
- **Independent QA** (`server/qa/`, `npm run test:qa`): designed by the QA owner from requirements
  and contracts. Black-box functional, domain, negative, edge-case, security, concurrency and
  regression scenarios. This is the evidence reported in `docs/qa-results.md`.

## Ownership rules

These rules bind **every AI coding agent** that works on the implementation: Code0, Claude Code,
or any other. "The agent" below means whichever of them is doing the work.

1. **The QA owner is the project owner** (or a separate QA session they run). The implementing
   agent does not author QA scenarios and does not decide what the expected results are.
2. **Expected results come from the requirements and the contract**, never from reading
   `server/src`.
3. **The agent never edits an expected result, a QA test, or the support seams in a way that would
   make a failing test pass.** When a QA test fails, the agent fixes the implementation. If it
   believes a scenario itself is wrong, it says so and waits. Only the QA owner changes a scenario,
   and that change is recorded in the spec's change log and in `docs/qa-results.md`, naming the
   agent that applied it.
4. **Failures are reported honestly.** Every QA run is appended to `docs/qa-results.md`, including
   failures, their root cause, the fix and the re-run. Entries are never deleted or rewritten.
5. **If the agent is asked to turn written scenarios into executable tests**, the expected values
   are copied verbatim from the spec and the QA owner reviews that change before it counts.
6. **Wording fixes to a spec need the owner's direction too**, even when they leave behaviour
   unchanged, and are logged the same way.

## Workflow for each batch

1. **Contract first.** Before a batch is implemented, its API contract is written in
   `docs/api/<module>.md` (endpoints, request and response shapes, error codes, business rules) and
   reviewed by the project owner.
2. **Design scenarios independently.** The QA owner, or a separate QA session given only the
   requirements and the contract and no access to `server/src`, writes scenarios in
   `qa/specs/<module>.md` using [`specs/_TEMPLATE.md`](specs/_TEMPLATE.md).
3. **Automate.** Each scenario becomes a test in `qa/tests/<module>.test.js`, referencing the
   scenario ID in its name (for example `QA-AUTH-004`).
4. **Run** `npm run test:qa` against the implementation.
5. **Record** the run in `docs/qa-results.md`.

## Writing a QA test

QA tests talk to the application only over HTTP, through `qa/support/http.js`:

```js
import { API, startQaApp } from '../support/http.js';

let qa;
beforeAll(async () => {
  qa = await startQaApp({ label: 'accounts' }); // own database for this file
});
afterEach(() => qa.reset()); // every scenario starts from an empty database
afterAll(() => qa.stop());

it('QA-ACC-001 rejects an unauthenticated balance request', async () => {
  const res = await qa.client().get(`${API}/accounts`);
  expect(res.status).toBe(401);
});
```

- `qa.client()` returns a fresh HTTP client with its own cookie jar, like a separate browser.
- `qa.reset()` empties the database between scenarios.
- `qa.allowedOrigin` is the browser origin the application trusts, for CORS scenarios.
- `qa.request()` is a plain HTTP client with no cookie jar, for hand-crafted `Cookie` headers.
- `qa.clock.now()`, `qa.clock.set(x)` and `qa.clock.advance(ms)` control the application's clock,
  so expiry, delay and lock rules can be tested without sleeping. `reset()` puts it back to
  `startTime`.
- `startQaApp({ trustProxy: 1 })` takes each request's client IP from `X-Forwarded-For`, to
  simulate many clients. The production default `trustProxy: 0` ignores that header.
- `startQaApp({ authRateLimitPerMinute })` sets the coarse per-IP limit on `/auth/*`. The default
  is the production value, 60.
- `qa.db.find(collection, filter)`, `findOne` and `count` give read-only access to the collections
  named in the contract, for evidence.
- `qa.bootstrapAdmin({ email, fullName, password })` runs the same routine as `npm run seed:admin`.

These seams contain no expected results. They only make time, client identity and stored state
observable or controllable.

### The import boundary

Files in `qa/tests/` may import from `qa/support/` and test libraries only. Importing anything from
`server/src` fails `npm run lint` with a `no-restricted-imports` error. Only `qa/support/` is
allowed to touch the application's internals, and only to start it and reset its data.

## Running

```bash
npm run test:qa     # from the repository root
```

The suite uses the same temporary in-memory MongoDB replica set as the developer tests. It never
connects to Atlas: the support module refuses any database address that is not the local
in-memory server.

## Layout

```
qa/
├── README.md            this file
├── jest.qa.config.js    Jest configuration for the QA suite
├── support/http.js      starts the app in-process and provides HTTP clients
├── specs/               scenario documents (owned by the QA owner)
│   ├── _TEMPLATE.md
│   ├── phase-1-auth.md  index, coverage map and open questions for Phase 1
│   └── auth-*.md        Phase 1 area specs
└── tests/               executable black-box tests
    ├── _harness.selfcheck.test.js   proves the runner works; not a QA scenario
    └── auth/            Phase 1 QA tests, one file per area
```

## Known limitations

- A separate QA session is still an AI model. Its independence comes from not seeing the
  implementation and from the project owner's review, not from being a different kind of reviewer.
- The suite runs the application in-process. Running the same scenarios against a deployed server
  over the network is not supported yet.
