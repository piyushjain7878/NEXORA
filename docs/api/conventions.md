# API conventions

Rules every NEXORA endpoint follows. Each feature's endpoints are specified in their own contract
file in this folder (`docs/api/<module>.md`), written and reviewed before the feature is built;
independent QA scenarios are designed from those contracts ([ADR 0005](../adr/0005-independent-qa.md)).

Sections marked **(implemented)** are in the code and covered by tests now. Sections marked
**(convention, from Batch N)** are fixed here so later contracts stay consistent, and become
binding when that batch is implemented.

## Base path and versioning (implemented)

- All endpoints live under `/api/v1`.
- A breaking change to a response or request shape would get a new version prefix; additive
  changes (new optional fields, new endpoints) do not.

## Requests (implemented)

- Request bodies are JSON (`Content-Type: application/json`), at most **100 kB**, and must be an
  object or array at the root.
- Unknown fields are **rejected**, not ignored: request schemas are strict.
- Query strings are parsed flat: `?amount[$gt]=0` arrives as the literal key `amount[$gt]`, never
  as a nested object.
- Clients may send `X-Request-Id` (8–64 characters from `A–Z a–z 0–9 . _ -`) to correlate their own
  logs; anything else is replaced by a server-generated UUID.

## Response envelope (implemented)

Success:

```json
{
  "success": true,
  "data": { "status": "ok" },
  "meta": { "page": 1 }
}
```

- `data` is the payload (object, array or null).
- `meta` is present only when there is something to say (for example pagination).

Failure:

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [{ "path": "body.amountPaise", "message": "(rule that failed)" }]
  },
  "requestId": "0f0b4d1e-5c7e-4a52-9a43-6d2a7c4f1b20"
}
```

- Values in these examples are illustrative.
- `code` is stable and machine-readable; clients branch on it, never on `message`.
- `message` is safe to show to a person.
- `details` is present only when useful. For validation errors it is a list of
  `{ path, message }`, where `path` starts with `body`, `query` or `params`.
- `requestId` matches the `X-Request-Id` response header and the server's log lines.
- Error responses never include stack traces, database messages or the value that was rejected.

Every response carries the `X-Request-Id` header.

## Error codes (implemented)

- `VALIDATION_ERROR` (400): the request is well-formed but its content breaks a rule.
- `INVALID_JSON` (400): the body is not valid JSON, or its root is not an object or array.
- `BAD_REQUEST` (400): other malformed requests.
- `UNAUTHENTICATED` (401): no valid credentials.
- `FORBIDDEN` (403): authenticated, but not allowed to do this.
- `NOT_FOUND` (404): no such route or resource. Also used where revealing that a resource exists
  would leak information (for example another customer's account).
- `CONFLICT` (409): conflicts with current state (for example a duplicate unique value).
- `PAYLOAD_TOO_LARGE` (413): body over 100 kB.
- `UNSUPPORTED_MEDIA_TYPE` (415): unsupported request encoding.
- `UNPROCESSABLE` (422): understood, but cannot be carried out as asked.
- `RATE_LIMITED` (429): too many requests (from Batch 1).
- `INTERNAL_ERROR` (500): unexpected server fault; details are in the logs under the request ID.
- `SERVICE_UNAVAILABLE` (503): a dependency (such as the database) is not available.

Codes added by Phase 1 (authentication, see [`auth.md`](auth.md)):

- `INVALID_CREDENTIALS` (401): the email or password is wrong. The message is identical whether
  or not the account exists.
- `SESSION_LOCKED` (401): the session is valid but locked after inactivity, and must be unlocked
  with the password.
- `STEP_UP_REQUIRED` (403): this operation needs a recent step-up verification.
- `REFRESH_CONFLICT` (409): a concurrent refresh already rotated this token. Retry once.

New codes are added to this list and to `server/src/lib/errors.js` together.

## Health endpoints (implemented)

- `GET /api/v1/health`: liveness. `200` with `data: { status: "ok", timestamp }` whenever the
  process is serving HTTP. Checks no dependencies.
- `GET /api/v1/health/ready`: readiness. `200` with
  `data: { status: "ready", checks: { database: "up" } }` when every dependency check passes;
  otherwise `503 SERVICE_UNAVAILABLE` with `details: { checks: { database: "down" } }`. Each check
  times out after 2 seconds. Responses contain only up/down: no versions, hosts or error text.

## CORS (implemented)

- Only the origins listed in `CLIENT_ORIGIN` are allowed, exactly (no wildcards), with credentials.
- Allowed methods: `GET, POST, PUT, PATCH, DELETE`.
- Allowed request headers: `Content-Type, Authorization, Idempotency-Key, X-Request-Id`, plus
  `X-Nexora-Client` from Phase 1, which is the anti-CSRF header on cookie endpoints.
- Exposed response header: `X-Request-Id`.

## Data formats (convention, from Batch 1)

- **Identifiers** are 24-character hexadecimal strings (MongoDB ObjectIds).
- **Timestamps** are ISO 8601 strings in UTC, for example `2026-12-10T11:44:52.947Z`.
- **Money** is an integer number of paise in a field whose name ends in `Paise` (for example
  `amountPaise`, `balancePaise`), with the currency alongside as `currency: "INR"`. Decimal rupee
  values are never accepted or returned. See [ADR 0003](../adr/0003-money-integer-paise.md).

## Pagination (convention, from Batch 2)

- Query: `page` (1-based, default 1) and `pageSize` (default 20, maximum 100).
- Response `meta`: `{ page, pageSize, totalItems, totalPages }`.
- Lists have a documented, stable sort order (for example newest first, then by ID).

## Idempotency (convention, from Batch 3)

Money-moving requests (deposits, withdrawals, transfers, reversals) require an
`Idempotency-Key` header so a retried request can never move money twice.

- The key is chosen by the client, unique per intended operation (a UUID is recommended), and
  scoped to the authenticated user.
- Same key and same request body: the original response is returned again; nothing is re-executed.
- Same key with a different body: `422 UNPROCESSABLE`.
- Same key while the first request is still being processed: `409 CONFLICT`.
- Keys are retained for at least 24 hours.

The exact header format, retention and stored fields are specified in the Batch 3 contract.
