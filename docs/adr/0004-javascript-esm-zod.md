# ADR 0004 — JavaScript ES modules with Zod

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** project owner

## Context

TypeScript is not part of the mandated stack. The project has a 72-hour budget, and the rules that
matter most (request shapes, money amounts, configuration) must hold at runtime, where TypeScript
types do not exist.

## Decision

- Plain JavaScript with native **ES modules** (`"type": "module"`) on both client and server.
- **Zod** validates everything that crosses a trust boundary at runtime: environment configuration,
  request bodies, query strings and route parameters. Request schemas are strict objects, so
  unknown keys are rejected.
- JSDoc type annotations on public functions where they help readers and editors.
- ESLint (flat config) and Prettier keep the code consistent.

## Consequences

- No compile step; the code that runs is the code that was written.
- Type errors inside the codebase are caught by tests and review rather than by a compiler.
- Jest's native ESM support is experimental (`--experimental-vm-modules`), and `jest.mock` does not
  work with ES modules. The code therefore uses dependency injection (for example
  `createApp({ config, logger, ... })`) instead of module mocking.
