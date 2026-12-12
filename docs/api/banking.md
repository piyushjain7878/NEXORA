# Financial core API (Sprint B)

- **Status:** implemented 2026-12-12 on `feature/phase-1-auth`. Tested by developer tests
  (`server/tests/integration/banking.test.js`); no independent QA scenarios exist for it yet.
- **Conventions:** [`conventions.md`](conventions.md) (envelope, errors, pagination, money as
  integer paise, `Idempotency-Key`). All endpoints need `Authorization: Bearer <accessToken>`.

## Rules every endpoint follows

- Money is a JSON **integer of paise** (`amountPaise`), INR only. Strings, decimals, zero and
  negative amounts are `400`. Maximum per transfer or deposit: `100000000` (₹10,00,000).
- A customer sees only their own accounts, statements and beneficiaries. Anything else answers
  `404`, exactly like something that does not exist. Other customers appear only as a masked
  account number (`••••1234`) and a short name (`Bob M.`).
- Banking permissions are a separate deny-by-default matrix
  (`server/src/modules/accounts/banking.permissions.js`). They are **not** listed by
  `GET /auth/me`, whose list the Phase 1 contract fixes. CUSTOMER: `account:open:own`,
  `account:read:own`, `transfer:create:own`, `beneficiary:manage:own`. ADMIN: `ledger:read:any`,
  `account:manage:any`, `ledger:post:any`, `ledger:reverse:any`, and the Phase 1 `user:read:any`.
  ADMIN has no customer banking of its own.

## Idempotency (transfers, deposits, reversals)

`Idempotency-Key` header: 8–128 characters `[A-Za-z0-9_-]` (a UUID is recommended), scoped to the
user, kept 24 hours. Missing or malformed: `400` with detail path `headers.idempotency-key`.

- Same key, same body: the stored response is returned with `Idempotent-Replayed: true`. Stored
  refusals (`INSUFFICIENT_FUNDS`, `UNPROCESSABLE`, `NOT_FOUND`) are replayed too.
- Same key, different body: `422 UNPROCESSABLE`.
- Same key while the first request is still running: `409 CONFLICT`.
- Unexpected failures release the key; nothing was committed, so the client may retry.

## Customer endpoints

| Method and path                                       | Result                                                                                                                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /accounts` `{type?: "savings"}`                 | `201` account. At most 3 per customer (`422` after). The first account receives the simulated opening credit (`SIMULATION_OPENING_CREDIT_PAISE`, default ₹10,000).        |
| `GET /accounts`                                       | `200` array of the caller's accounts, oldest first.                                                                                                                       |
| `GET /accounts/:accountId`                            | `200` account, or `404`.                                                                                                                                                  |
| `GET /accounts/:accountId/transactions?page&pageSize` | `200` statement lines, newest first, with `meta`.                                                                                                                         |
| `POST /transfers` + `Idempotency-Key`                 | `201` transfer. Body: `{fromAccountId, beneficiaryId \| toAccountId, amountPaise, note?}`. Exactly one destination; `toAccountId` must be the caller's own other account. |
| `POST /beneficiaries` `{accountNumber, nickname}`     | `201`. `404` unknown number, `422` own account, `409` already saved, max 50.                                                                                              |
| `GET /beneficiaries`                                  | `200` array, newest first.                                                                                                                                                |
| `PATCH /beneficiaries/:beneficiaryId` `{nickname}`    | `200`.                                                                                                                                                                    |
| `DELETE /beneficiaries/:beneficiaryId`                | `204`.                                                                                                                                                                    |

Account: `{id, accountNumber, type, status, currency, balancePaise, availableBalancePaise, createdAt}`.

Statement line: `{id, transactionId, reference, type, direction: "debit"|"credit", amountPaise,
currency, balanceAfterPaise, description, counterparty: {name, accountNumberMasked, own}, postedAt}`.

Transfer: `{id, reference, status: "completed", type, amountPaise, currency, note, fromAccount: {id,
accountNumber}, toAccount: {name, accountNumberMasked, own}, balanceAfterPaise, postedAt}`.

Beneficiary: `{id, nickname, accountNumberMasked, payeeName, accountStatus: "active"|"unavailable", createdAt}`.

Transfer refusals: `422 INSUFFICIENT_FUNDS`; `422 UNPROCESSABLE` for an inactive source or payee
account; `404` for an account or beneficiary that is not the caller's.

### Notifications (added 2026-12-13)

Permission `notification:read:own` (CUSTOMER). Every call acts on the caller's own notifications
only; another customer's notification ID answers `404`.

| Method and path                                | Result                                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /notifications?page&pageSize&unread=true` | `200` newest first; `meta` adds `unreadCount` (all unread, whatever filter). |
| `POST /notifications/:notificationId/read`     | `204`, idempotent.                                                           |
| `POST /notifications/read-all`                 | `204`.                                                                       |

Notification: `{id, type, accountId, accountNumberMasked, reference, amountPaise,
counterpartyName, read, createdAt}`. `type` is one of `transfer_sent`, `transfer_received`,
`own_transfer`, `deposit_received`, `transaction_reversed`, `account_frozen`, `account_unfrozen`.
The server stores facts only; the client words them. Money notifications are written in the same
transaction as their journal, so they exist exactly once and never for a refused or replayed
request. Freeze/unfreeze notifications are written after the status change (not transactional),
and only when the status actually changed. Delivery is by polling (the client checks every 30 s
while visible); there is no push channel.

## Admin endpoints

| Method and path                                                          | Permission                     | Result                                                                                                                                                      |
| ------------------------------------------------------------------------ | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/customers?page&pageSize&q`                                   | `user:read:any`                | Customers (newest first) with their accounts and balances. `q` = email prefix.                                                                              |
| `GET /admin/transactions?page&pageSize&type&accountId`                   | `ledger:read:any`              | Journals, newest first, with both accounts and owners, `reversalOf`, `reversedBy`.                                                                          |
| `GET /admin/ledger/reconciliation`                                       | `ledger:read:any`              | `{balanced, journalCount, accountCount, totalBalancePaise, unbalancedJournals, incompleteJournals, mismatchedAccounts}`.                                    |
| `PATCH /admin/accounts/:accountId/status` `{status: "active"\|"frozen"}` | `account:manage:any` + step-up | `200 {id, status}`; event `account_status_changed`.                                                                                                         |
| `POST /admin/accounts/:accountId/deposits` `{amountPaise, note?}` + key  | `ledger:post:any` + step-up    | `201`; simulated deposit from the funding account; event `admin_deposit`.                                                                                   |
| `POST /admin/transactions/:journalId/reversal` `{reason}` + key          | `ledger:reverse:any` + step-up | `201`; compensating journal. `409` if already reversed, `422` for a reversal of a reversal or if the payee no longer has the funds. Event `admin_reversal`. |

| `GET /admin/risk-flags?page&pageSize&status&level` | `ledger:read:any` | Flags, newest first, with customer and account; `meta` adds `openCount`. `status` = `open`\|`reviewed`, `level` = `low`\|`medium`\|`high`. |
| `POST /admin/risk-flags/:flagId/review` `{note?}` | `account:manage:any` | `200 {id, status: "reviewed", reviewedAt}`; `409` if already reviewed. Event `risk_flag_reviewed`. No step-up: it moves no money and changes no access. |

Step-up is checked after validation and after the idempotency check, and is consumed once per
executed operation; a replay does not need a new grant.

Each `GET /admin/transactions` item also carries `risk`: `null`, or `{id, level, score, status,
codes}` when the journal has a risk flag.

## Risk flags (added 2026-12-13)

Every transfer is assessed inside its own transaction against four explainable rules. A match
**flags** the transfer for staff review; it never blocks, delays or changes it, and customers do
not see flags. All arithmetic is in integer paise.

| Reason code       | Rule                                                                    | Weight |
| ----------------- | ----------------------------------------------------------------------- | ------ |
| `HIGH_VALUE`      | amount ≥ ₹50,000                                                        | 40     |
| `NEW_PAYEE`       | paid to a beneficiary saved less than 24 hours earlier                  | 25     |
| `DRAINS_BALANCE`  | amount ≥ 90% of the balance before the transfer (amounts ≥ ₹1,000 only) | 20     |
| `RAPID_TRANSFERS` | 3 or more transfers out of the same account within 10 minutes           | 30     |

Score = sum of the matched weights; level `high` ≥ 60, `medium` ≥ 30, otherwise `low`. One flag
per transfer at most (unique on the journal), written in the transfer's transaction: a refused
or rolled-back transfer has no flag and a replay adds none. Flag: `{id, journalId, reference,
amountPaise, score, level, reasons: [{code, message}], status, account: {id, accountNumber},
customer: {id, fullName, email}, reviewedAt, reviewNote, createdAt}`.

## Ledger model

Each account's balance is Σ credits − Σ debits of its `ledger_entries`. A transfer debits the
payer and credits the payee in one journal. A system **funding** account is the source of all
simulated money and runs negative, so the balances of all accounts always sum to exactly zero.
`GET /admin/ledger/reconciliation` checks this together with every journal's balance.
