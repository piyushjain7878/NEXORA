# Assessment demonstration script

About 12 minutes. Everything runs locally on an in-memory database; nothing touches Atlas.

## Before you start (2 minutes, off camera)

```bash
npm install
npm run demo                  # starts ephemeral in-memory demo API (admin@nexora.test / frigacloudnexus12345)
npm run dev:client            # second terminal
```

- Open http://localhost:5173 in one normal window and one private window (two customers need two
  cookie jars).
- Keep a third terminal ready for the checks at the end.
- The demo database is empty on every start. The API allows 10 registrations per IP per hour; if
  you rehearse a lot, restart `npm run demo`.

## 1. The product in one sentence (30 s)

"NEXORA simulates a digital bank: customers hold INR accounts and move money; operations staff
monitor, reconcile and intervene. Money is integer paise in a double-entry ledger, every money
movement is idempotent and atomic, and sessions are hardened against token theft."

## 2. Customer journey (4 minutes)

1. **Register** Asha (normal window, e.g. `asha@example.com`). Show the password policy (checked
   2026-12-13): `short pass` → too short (minimum 15); `passwordpassword` → too common
   (offline blocklist); `123456789012345` → sequential characters; `asha verma asha verma` →
   contains the email name. Then use a long passphrase.
2. **Sign in → empty dashboard → "Open your first account"**: ₹10,000.00 simulated opening credit.
3. **Register Ravi** in the private window, open his account, copy his 12-digit number.
4. Back as Asha: **Payees → Add payee** with Ravi's number. The payee shows as "Ravi I." with a
   masked number: customers never see another customer's full details.
5. **Pay → amount `1.234`** → refused (paise precision). **Amount `50000`** → refused (more than
   available). **Amount `1,250.50` → Review → Send.** Double-click Send: one transfer only.
6. **Receipt** and **History**: debit −₹1,250.50, balance after ₹8,749.50.
7. Switch to Ravi: dashboard ₹11,250.50 and a **notification badge** → "You received ₹1,250.50 from
   Asha V." → Mark all as read.

## 3. Session security (2 minutes)

1. As Asha, open a second tab of the app. Click **Lock** in one tab: both tabs lock. Unlock in one:
   both return.
2. **Security → Active sessions**: show this session and Ravi's isolation (each window is its own
   session). Explain: access token in memory only (5 min), refresh token in an HttpOnly cookie,
   rotation with reuse detection, single-flight refresh coordinated across tabs with Web Locks.
3. As Asha, open `/admin` → "This area is not available to your account" (and the admin bundle is
   never downloaded).

## 4. Operations console (3 minutes)

1. Sign in as the demo admin. **Overview**: live counts, ledger balanced, open risk flags.
2. **Risk flags**: Asha's transfer is flagged `NEW_PAYEE` (payee added minutes earlier), level and
   score shown; flags never block. **Review** with a note: audited.
3. **Customers**: search Asha → expand → **Deposit ₹500** → step-up password prompt (single-use,
   5 minutes). Try a wrong password first: refused, still signed in.
4. **Freeze** Asha's account (step-up) → Asha's dashboard shows it frozen and she gets a
   notification; a transfer is refused. **Unfreeze**.
5. **Transactions** → **Reverse** the deposit: a compensating journal, the original stays.
6. **Reconciliation**: balanced, Σ balances ₹0.00 (the funding account runs negative by design).
7. **Security events**: `admin_deposit`, `account_status_changed`, `admin_reversal`,
   `risk_flag_reviewed`; open one to show there are no passwords, tokens or IP addresses.

## 5. Evidence (1 minute)

```bash
npm test               # developer suites (server + client)
npm run test:qa        # independent QA (one known harness teardown defect, see qa-results.md)
DEMO_ADMIN_EMAIL=admin@nexora.test DEMO_ADMIN_PASSWORD=frigacloudnexus12345 npm run verify:browser
```

Close with the honest limits: simulation only, four simple risk rules, polled notifications, no
MFA, not tested in Safari/Firefox or with a screen reader, Atlas only a free shared development
cluster ([`limitations.md`](limitations.md)).
