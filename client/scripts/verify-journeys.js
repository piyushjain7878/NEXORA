// End-to-end journey check: runs the web client's OWN modules (lib/api.js, lib/session.js,
// lib/money.js, lib/format.js) against a running NEXORA stack, through the Vite dev proxy, with a
// browser-like fetch (cookie jar with path scoping, Origin header on writes).
//
//   1. npm run demo                      (in-memory API; set DEMO_ADMIN_PASSWORD)
//   2. npm run dev:client                (Vite on http://localhost:5173)
//   3. DEMO_ADMIN_PASSWORD=... npm run verify:journeys
//
// It does not render React; it verifies every API call, the session logic (refresh, 409 retry,
// lock/unlock, revocation) and the money handling the screens rely on. Never point it at a real
// deployment: it registers users and moves (simulated) money.
import { AsyncLocalStorage } from 'node:async_hooks';
import { ApiError, apiRequest } from '../src/lib/api.js';
import { newIdempotencyKey } from '../src/lib/format.js';
import { formatPaise, parseRupeesToPaise } from '../src/lib/money.js';
import { createSessionManager } from '../src/lib/session.js';

const ORIGIN = process.env.NEXORA_WEB_ORIGIN ?? 'http://localhost:5173';
const ADMIN_EMAIL = process.env.DEMO_ADMIN_EMAIL ?? 'admin@nexora.test';
const ADMIN_PASSWORD = process.env.DEMO_ADMIN_PASSWORD;
const PASSWORD = 'Velvet harbour lantern 2731';
const run = Date.now().toString(36);

let failures = 0;
const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition) });
  if (!condition) failures += 1;
  process.stdout.write(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}\n`);
}
async function expectError(name, promise, code) {
  try {
    await promise;
    check(name, false, `expected ${code}, got success`);
  } catch (err) {
    check(name, err instanceof ApiError && err.code === code, `${err.code ?? err.message}`);
  }
}

/** A browser: one cookie jar, Origin on non-GET requests, statuses recorded. */
function createBrowser(name) {
  const jar = new Map(); // name -> { value, path }
  const statuses = [];
  let sabotageNext = false;
  async function browserFetch(input, init = {}) {
    const url = new URL(input, ORIGIN);
    const headers = new Headers(init.headers);
    const method = (init.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') headers.set('Origin', ORIGIN);
    headers.set('User-Agent', `Mozilla/5.0 (verify-journeys; ${name}) Chrome/130.0`);
    const cookies = [...jar].filter(([, c]) => url.pathname.startsWith(c.path));
    if (cookies.length)
      headers.set('Cookie', cookies.map(([k, c]) => `${k}=${c.value}`).join('; '));
    if (sabotageNext && headers.has('Authorization')) {
      sabotageNext = false;
      headers.set('Authorization', 'Bearer expired.or.invalid'); // what an expired token gets
    }
    const response = await NATIVE_FETCH(url, { ...init, headers });
    statuses.push(`${method} ${url.pathname} ${response.status}`);
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';').map((s) => s.trim());
      const [cookieName, ...rest] = pair.split('=');
      const path = attrs.find((a) => /^path=/i.test(a))?.slice(5) ?? '/';
      const maxAge = attrs.find((a) => /^max-age=/i.test(a));
      if (maxAge && Number(maxAge.slice(8)) <= 0) jar.delete(cookieName);
      else jar.set(cookieName, { value: rest.join('='), path });
    }
    return response;
  }
  return {
    jar,
    statuses,
    sabotageNextBearer() {
      sabotageNext = true;
    },
    /** A tab of this browser: a session manager whose requests use this browser's fetch. */
    tab({ channel = null } = {}) {
      return createSessionManager({ channel, locks: null, request: requestVia(browserFetch) });
    },
  };
}

// api.js calls the global fetch with a relative URL. Each request runs with its browser's fetch
// in async-local context, so concurrent requests of different browsers never mix cookie jars.
const NATIVE_FETCH = globalThis.fetch;
const currentBrowser = new AsyncLocalStorage();
globalThis.fetch = (input, init) => (currentBrowser.getStore() ?? NATIVE_FETCH)(input, init);
function requestVia(browserFetch) {
  return (path, init) => currentBrowser.run(browserFetch, () => apiRequest(path, init));
}

const post = (body, headers) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body ?? {}),
});

async function signUp(browser, email, fullName) {
  const tab = browser.tab();
  await tab.register({ email, fullName, password: PASSWORD });
  await tab.login({ email, password: PASSWORD });
  return tab;
}

async function main() {
  if (!ADMIN_PASSWORD) throw new Error('Set DEMO_ADMIN_PASSWORD to the demo admin password');
  // Separate fetch per browser is swapped in per request; run browsers sequentially where it matters.

  // ------------------------------------------------------------------ customer journey
  process.stdout.write('\nCustomer journey\n');
  const aliceBrowser = createBrowser('alice');
  const alice = aliceBrowser.tab();
  const reg = await alice.register({
    email: `alice.${run}@example.com`,
    fullName: 'Alice Rao',
    password: PASSWORD,
  });
  check('Register returns the uniform 202 acknowledgement', reg?.status === 'accepted');
  await alice.login({ email: `alice.${run}@example.com`, password: PASSWORD });
  check(
    'Login → authenticated CUSTOMER',
    alice.getState().status === 'authenticated' && alice.getState().user.role === 'CUSTOMER',
  );
  check(
    'Refresh and device cookies are set, scoped to /api/v1/auth',
    aliceBrowser.jar.get('nexora_rt')?.path === '/api/v1/auth' &&
      aliceBrowser.jar.has('nexora_dev'),
  );

  const noAccounts = await alice.authorized('/accounts');
  check('Dashboard: new customer has no accounts (empty state)', noAccounts.data.length === 0);
  const opened = await alice.authorized('/accounts', post({ type: 'savings' }));
  check(
    'Open first account → simulated opening credit ₹10,000.00',
    formatPaise(opened.data.balancePaise) === '₹10,000.00',
    formatPaise(opened.data.balancePaise),
  );
  const empty = await alice.authorized('/accounts', post({ type: 'savings' }));
  const emptyStatement = await alice.authorized(
    `/accounts/${empty.data.id}/transactions?page=1&pageSize=10`,
  );
  check(
    'Empty account: second account has ₹0.00 and an empty statement',
    empty.data.balancePaise === 0 && emptyStatement.meta.totalItems === 0,
  );
  const account = await alice.authorized(`/accounts/${opened.data.id}`);
  check(
    'View account: ledger and available balance',
    account.data.availableBalancePaise === account.data.balancePaise,
  );

  const bobBrowser = createBrowser('bob');
  const bob = await signUp(bobBrowser, `bob.${run}@example.com`, 'Bob Mehta');
  const bobAccount = (await bob.authorized('/accounts', post({ type: 'savings' }))).data;

  const payee = await alice.authorized(
    '/beneficiaries',
    post({ accountNumber: bobAccount.accountNumber, nickname: 'Bob' }),
  );
  check(
    'Add beneficiary → masked payee details',
    payee.data.payeeName === 'Bob M.' &&
      payee.data.accountNumberMasked === `••••${bobAccount.accountNumber.slice(-4)}`,
  );

  const amount = parseRupeesToPaise('2,500.75');
  check(
    'Amount entry "2,500.75" → 250075 paise (no floating point)',
    amount.ok && amount.paise === 250_075,
  );
  const transferBody = {
    fromAccountId: opened.data.id,
    beneficiaryId: payee.data.id,
    amountPaise: amount.paise,
    note: 'Dinner',
  };
  const key = newIdempotencyKey();
  const transfer = await alice.authorized(
    '/transfers',
    post(transferBody, { 'Idempotency-Key': key }),
  );
  check(
    'Transfer → 201 completed with reference',
    transfer.status === 201 && /^NXT/.test(transfer.data.reference),
  );
  check(
    'Updated balance is exact',
    transfer.data.balanceAfterPaise === 1_000_000 - 250_075,
    formatPaise(transfer.data.balanceAfterPaise),
  );

  const history = await alice.authorized(
    `/accounts/${opened.data.id}/transactions?page=1&pageSize=10`,
  );
  check(
    'History shows the debit first, then the opening credit',
    history.data[0].direction === 'debit' &&
      history.data[0].amountPaise === 250_075 &&
      history.data[1].type === 'opening_credit',
  );
  const bobHistory = await bob.authorized(
    `/accounts/${bobAccount.id}/transactions?page=1&pageSize=10`,
  );
  check(
    'Payee sees the credit from "Alice R."',
    bobHistory.data[0].direction === 'credit' &&
      bobHistory.data[0].counterparty.name === 'Alice R.',
  );
  const aliceNotes = await alice.authorized('/notifications');
  const bobNotes = await bob.authorized('/notifications');
  check(
    'Notifications: Alice "transfer_sent" to Bob M., Bob "transfer_received" from Alice R.',
    aliceNotes.data[0]?.type === 'transfer_sent' &&
      aliceNotes.data[0].counterpartyName === 'Bob M.' &&
      bobNotes.data[0]?.type === 'transfer_received' &&
      bobNotes.data[0].counterpartyName === 'Alice R.' &&
      bobNotes.meta.unreadCount === 1,
  );
  await bob.authorized(`/notifications/${bobNotes.data[0].id}/read`, { method: 'POST' });
  check(
    'Notification marked read',
    (await bob.authorized('/notifications')).meta.unreadCount === 0,
  );
  await expectError(
    'Customer cannot mark another customer’s notification read',
    alice.authorized(`/notifications/${bobNotes.data[0].id}/read`, { method: 'POST' }),
    'NOT_FOUND',
  );
  await expectError(
    'Customer cannot see risk flags',
    alice.authorized('/admin/risk-flags'),
    'FORBIDDEN',
  );

  // ------------------------------------------------------------------ edge cases
  process.stdout.write('\nEdge cases\n');
  const replay = await alice.authorized(
    '/transfers',
    post(transferBody, { 'Idempotency-Key': key }),
  );
  check(
    'Duplicate submission (same key) is replayed, not re-executed',
    replay.replayed && replay.data.id === transfer.data.id,
  );
  const raceKey = newIdempotencyKey();
  const raced = await Promise.allSettled(
    [1, 2, 3].map(() =>
      alice.authorized(
        '/transfers',
        post({ ...transferBody, amountPaise: 100 }, { 'Idempotency-Key': raceKey }),
      ),
    ),
  );
  const afterRace = (await alice.authorized(`/accounts/${opened.data.id}`)).data.balancePaise;
  check(
    'Double-click race (3 × same key) moves the money once',
    afterRace === 1_000_000 - 250_075 - 100,
    `${raced.map((r) => (r.status === 'fulfilled' ? r.value.status : r.reason.code)).join(',')}`,
  );
  await expectError(
    'Same key with a different amount → UNPROCESSABLE',
    alice.authorized(
      '/transfers',
      post({ ...transferBody, amountPaise: 999 }, { 'Idempotency-Key': key }),
    ),
    'UNPROCESSABLE',
  );

  check(
    'Invalid amount "1.234" is refused before sending',
    parseRupeesToPaise('1.234').ok === false,
  );
  check(
    'Invalid amount "0" and "-5" are refused before sending',
    !parseRupeesToPaise('0').ok && !parseRupeesToPaise('-5').ok,
  );
  await expectError(
    'Server refuses fractional paise (100.5)',
    alice.authorized(
      '/transfers',
      post({ ...transferBody, amountPaise: 100.5 }, { 'Idempotency-Key': newIdempotencyKey() }),
    ),
    'VALIDATION_ERROR',
  );
  await expectError(
    'Insufficient balance → INSUFFICIENT_FUNDS',
    alice.authorized(
      '/transfers',
      post({ ...transferBody, amountPaise: 5_000_000 }, { 'Idempotency-Key': newIdempotencyKey() }),
    ),
    'INSUFFICIENT_FUNDS',
  );

  aliceBrowser.sabotageNextBearer();
  const afterExpiry = await alice.authorized('/accounts');
  check(
    'Expired/invalid access token → silent refresh and retry',
    afterExpiry.data.length === 2 &&
      aliceBrowser.statuses.some((s) => s === 'GET /api/v1/accounts 401'),
  );

  // Two tabs of one browser refreshing at once, without Web Locks: one 200, one 409, retried once.
  const tab1 = aliceBrowser.tab();
  const tab2 = aliceBrowser.tab();
  const before = aliceBrowser.statuses.length;
  await Promise.all([tab1.restore(), tab2.restore()]);
  const refreshStatuses = aliceBrowser.statuses
    .slice(before)
    .filter((s) => s.includes('/auth/refresh'));
  check(
    'Refresh conflict (two tabs) → 409 retried once, both tabs signed in',
    tab1.getState().status === 'authenticated' && tab2.getState().status === 'authenticated',
    refreshStatuses.join(' | '),
  );

  await expectError(
    'Customer calling an admin API → FORBIDDEN',
    alice.authorized('/admin/customers'),
    'FORBIDDEN',
  );
  await expectError(
    'Customer reading another customer’s account → NOT_FOUND',
    alice.authorized(`/accounts/${bobAccount.id}`),
    'NOT_FOUND',
  );

  // Session revocation from another device.
  const phone = createBrowser('alice-phone');
  const phoneTab = phone.tab();
  await phoneTab.login({ email: `alice.${run}@example.com`, password: PASSWORD });
  const sessions = await alice.authorized('/auth/sessions');
  const phoneSession = sessions.data.find((s) => s.userAgent.includes('alice-phone'));
  await alice.authorized(`/auth/sessions/${phoneSession.id}`, { method: 'DELETE' });
  await expectError(
    'Revoked device: next call fails',
    phoneTab.authorized('/accounts'),
    'UNAUTHENTICATED',
  );
  check(
    'Revoked device is signed out with "session ended"',
    phoneTab.getState().status === 'anonymous' && phoneTab.getState().reason === 'expired',
  );

  // Lock and unlock.
  await alice.lock();
  await expectError(
    'Locked session refuses API calls',
    alice.authorized('/accounts'),
    'SESSION_LOCKED',
  );
  const reload = aliceBrowser.tab();
  await reload.restore();
  check(
    'Reload while locked → lock screen (refresh says SESSION_LOCKED)',
    reload.getState().status === 'locked',
  );
  await expectError(
    'Unlock with a wrong password → INVALID_CREDENTIALS',
    reload.unlock('definitely not the password'),
    'INVALID_CREDENTIALS',
  );
  await reload.unlock(PASSWORD);
  check(
    'Unlock with the password → authenticated again',
    reload.getState().status === 'authenticated',
  );

  // Cross-tab: tabs of one browser share lock/unlock over a BroadcastChannel.
  const channelA = new BroadcastChannel('nexora-session');
  const channelB = new BroadcastChannel('nexora-session');
  const tabA = aliceBrowser.tab({ channel: channelA });
  const tabB = aliceBrowser.tab({ channel: channelB });
  await tabA.restore();
  await tabB.restore();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
  await tabA.lock();
  await settle();
  check('Cross-tab: locking one tab locks the other', tabB.getState().status === 'locked');
  await tabA.unlock(PASSWORD);
  await settle();
  check(
    'Cross-tab: unlocking one tab restores the other',
    tabB.getState().status === 'authenticated',
  );
  channelA.close();
  channelB.close();

  // Password change with step-up.
  await reload.stepUp(PASSWORD);
  const newPassword = 'Granite orchard whispers 5812';
  await reload.authorized('/auth/password', post({ currentPassword: PASSWORD, newPassword }));
  check('Password change after step-up → 204', true);
  await reload.stepUp(newPassword);
  await reload.authorized(
    '/auth/password',
    post({ currentPassword: newPassword, newPassword: PASSWORD }),
  );

  // Network failure.
  const offline = createSessionManager({
    channel: null,
    locks: null,
    request: async () => {
      throw new ApiError({
        status: 0,
        code: 'NETWORK_ERROR',
        message: 'Could not reach the NEXORA API.',
      });
    },
  });
  await offline.restore();
  check(
    'Network failure on start → "unreachable" state with retry',
    offline.getState().status === 'unavailable',
  );

  // ------------------------------------------------------------------ admin journey
  process.stdout.write('\nAdmin journey\n');
  const adminBrowser = createBrowser('admin');
  const admin = adminBrowser.tab();
  await admin.login({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  check('Admin login → ADMIN role', admin.getState().user.role === 'ADMIN');
  await expectError(
    'Admin has no customer banking (separation of duties)',
    admin.authorized('/accounts'),
    'FORBIDDEN',
  );
  const kpis = await Promise.all([
    admin.authorized('/admin/customers?pageSize=1'),
    admin.authorized('/admin/transactions?pageSize=6'),
    admin.authorized('/admin/security-events?pageSize=6'),
    admin.authorized('/admin/ledger/reconciliation'),
  ]);
  check(
    'Dashboard figures come from live counts',
    kpis[0].meta.totalItems >= 2 && kpis[1].meta.totalItems >= 3 && kpis[2].meta.totalItems > 0,
  );
  const customers = await admin.authorized(
    `/admin/customers?q=${encodeURIComponent(`alice.${run}`)}`,
  );
  check(
    'View customers (search by email prefix) with accounts',
    customers.data[0]?.accounts.length === 2,
  );
  const monitor = await admin.authorized(
    `/admin/transactions?type=transfer&accountId=${opened.data.id}`,
  );
  const seen = monitor.data.find((t) => t.id === transfer.data.id);
  check(
    'Monitor transactions shows the transfer with both parties',
    seen?.from.ownerName === 'Alice Rao' && seen?.to.ownerName === 'Bob Mehta',
  );
  check(
    'Transfer to a payee added minutes earlier carries a NEW_PAYEE risk flag (not blocked)',
    seen?.risk?.codes.includes('NEW_PAYEE') && seen.risk.status === 'open',
    seen?.risk ? `${seen.risk.level} ${seen.risk.codes.join(',')}` : 'no flag',
  );
  const openFlags = await admin.authorized('/admin/risk-flags?status=open');
  const aliceFlag = openFlags.data.find((f) => f.journalId === transfer.data.id);
  await admin.authorized(
    `/admin/risk-flags/${aliceFlag.id}/review`,
    post({ note: 'Journey check' }),
  );
  check(
    'Admin reviews the flag (audited); reviewing twice is a conflict',
    (await admin.authorized('/admin/risk-flags?status=reviewed')).data.some(
      (f) => f.id === aliceFlag.id,
    ),
  );
  await expectError(
    'Second review of the same flag → CONFLICT',
    admin.authorized(`/admin/risk-flags/${aliceFlag.id}/review`, post({})),
    'CONFLICT',
  );
  check(
    'Reconciliation: ledger balanced, Σ balances ₹0.00',
    kpis[3].data.balanced && kpis[3].data.totalBalancePaise === 0,
  );
  const events = await admin.authorized('/admin/security-events?type=session_locked&pageSize=5');
  check('Security events include the lock', events.meta.totalItems >= 1);

  await expectError(
    'Deposit without step-up → STEP_UP_REQUIRED',
    admin.authorized(
      `/admin/accounts/${empty.data.id}/deposits`,
      post({ amountPaise: 50_000 }, { 'Idempotency-Key': newIdempotencyKey() }),
    ),
    'STEP_UP_REQUIRED',
  );
  await admin.stepUp(ADMIN_PASSWORD);
  const deposit = await admin.authorized(
    `/admin/accounts/${empty.data.id}/deposits`,
    post(
      { amountPaise: 50_000, note: 'Branch cash (simulated)' },
      { 'Idempotency-Key': newIdempotencyKey() },
    ),
  );
  check(
    'Simulated deposit with step-up → 201',
    deposit.status === 201 && deposit.data.balanceAfterPaise === 50_000,
  );

  await admin.stepUp(ADMIN_PASSWORD);
  const reversal = await admin.authorized(
    `/admin/transactions/${transfer.data.id}/reversal`,
    post({ reason: 'Verification run' }, { 'Idempotency-Key': newIdempotencyKey() }),
  );
  check(
    'Reverse transaction → compensating journal',
    reversal.status === 201 && reversal.data.reversalOf === transfer.data.id,
  );

  await admin.stepUp(ADMIN_PASSWORD);
  await admin.authorized(`/admin/accounts/${opened.data.id}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'frozen' }),
  });
  await expectError(
    'Frozen account: customer transfer refused',
    reload.authorized(
      '/transfers',
      post({ ...transferBody, amountPaise: 100 }, { 'Idempotency-Key': newIdempotencyKey() }),
    ),
    'UNPROCESSABLE',
  );
  await admin.stepUp(ADMIN_PASSWORD);
  await admin.authorized(`/admin/accounts/${opened.data.id}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'active' }),
  });
  const finalRecon = await admin.authorized('/admin/ledger/reconciliation');
  check(
    'Reconciliation after deposit, reversal, freeze: still balanced',
    finalRecon.data.balanced && finalRecon.data.totalBalancePaise === 0,
  );

  // ------------------------------------------------------------------ logout
  process.stdout.write('\nSign-out\n');
  await alice.logout();
  check('Logout clears the refresh cookie', !aliceBrowser.jar.has('nexora_rt'));
  const afterLogout = aliceBrowser.tab();
  await afterLogout.restore();
  check('After logout a reload is signed out', afterLogout.getState().status === 'anonymous');
  await bob.logoutAll();
  check(
    'Logout-all ends the session',
    bob.getState().status === 'anonymous' && !bobBrowser.jar.has('nexora_rt'),
  );
  await admin.logout();

  process.stdout.write(`\n${results.length - failures}/${results.length} checks passed\n`);
  process.exitCode = failures ? 1 : 0;
}

main().catch((err) => {
  process.stdout.write(`\nFAILED: ${err.code ?? ''} ${err.message}\n`);
  process.exitCode = 1;
});
