# ADR 0001 — Modular monolith

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** project owner, approving the Batch 0 plan

## Context

NEXORA must move money correctly: a transfer debits one account, credits another and writes
balanced ledger entries, all or nothing. It is built by a small team in a 72-hour window and must
be explainable in a technical interview.

## Decision

One Express API and one React client in a single repository (npm workspaces). Inside the API,
code is organised by feature module (`src/modules/<feature>/`), each owning its routes, controller,
service, model and schemas, with shared concerns in `src/lib/` and `src/middleware/`.

## Consequences

- A transfer is one MongoDB transaction in one process. Splitting accounts and ledger into
  separate services would need distributed transactions or sagas with compensation logic, which
  adds failure modes without adding value at this scale.
- One deployable, one log stream, one test run: simpler to operate and to demonstrate.
- Boundaries are enforced by convention (services talk to services, not to other modules' models),
  not by the network. Reviews must watch for modules reaching into each other.
- Scaling is vertical, or horizontal behind a load balancer once shared state (rate limits) moves
  to a store such as Redis.

## Alternatives considered

- **Microservices**: rejected; distributed money movement is the hardest problem in the domain and
  nothing here requires independent deployment.
- **Layer-first folders** (all controllers together, all models together): rejected; features are
  easier to find, review and test as vertical slices.
