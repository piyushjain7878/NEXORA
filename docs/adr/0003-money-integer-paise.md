# ADR 0003 — Money as integer paise

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** project owner (INR only, integer paise, extensible to more currencies)

## Context

Binary floating point cannot represent most decimal fractions exactly: in JavaScript
`0.1 + 0.2 === 0.30000000000000004` and `1.15 * 100 === 114.99999999999999`. Rounding errors in a
ledger are unacceptable, and they compound silently.

## Decision

- Every amount is stored, transmitted and computed as an **integer number of paise** (₹1 = 100
  paise). The API accepts and returns integers; it never accepts rupee decimals.
- Amounts must be JavaScript **safe integers** (absolute value at most 2^53 − 1 paise, about
  ₹90 trillion). Within that range, addition and subtraction of integers are exact.
- One library, `server/src/lib/money.js`, owns money handling:
  - `assertPaise` validates an amount (integer, safe, sign rules);
  - `parseRupeesToPaise` converts typed text such as `"1,234.50"` using string and BigInt
    arithmetic only, rejecting more than two decimals, signs, exponents and malformed grouping;
  - `formatPaise` renders `₹12,34,567.89` with Indian digit grouping using BigInt division;
  - `addPaise` / `subtractPaise` throw on overflow instead of losing precision.
- **Currency is data.** Only INR is supported, but every money-bearing document will store
  `currency: 'INR'`, and currency metadata (symbol, minor-unit digits) lives in one table in
  `money.js`. Adding a currency means adding an entry there, not changing call sites.

## Consequences

- No rounding step exists anywhere in the money path, so ledger sums reconcile exactly.
- The client must convert what a person types into paise before sending it, using the same
  string-based approach, never `parseFloat(x) * 100`.
- Interest or fee calculations that produce fractions (not in scope) would need an explicit,
  documented rounding rule at that point.
- Storing `currency` on every record costs a few bytes and avoids a data migration later.

## Alternatives considered

- **Decimal128**: exact, but every value crosses into JavaScript as an object needing a decimal
  library, which adds a dependency and conversion code on every read.
- **Floating-point rupees**: rejected; this is the failure this ADR exists to prevent.
