// Developer integration tests for transfer risk flags and in-app notifications. Both are written
// in the same transaction as the money movement: exactly once, never on a rolled-back or
// replayed request, and never able to refuse a transfer. (Not independent QA.)
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { connectDatabase, disconnectDatabase } from '../../src/db/connection.js';
import { ensureBankingIndexes } from '../../src/modules/accounts/banking.indexes.js';
import { ensureAuthIndexes } from '../../src/modules/auth/models/index.js';
import { createPasswordHasher } from '../../src/modules/auth/password/hasher.js';
import { reconcileLedger } from '../../src/modules/ledger/ledger.service.js';
import { testDatabaseName, testDatabaseUri } from '../helpers/db.js';
import { buildTestApp } from '../helpers/testApp.js';

const FAST = { memoryCost: 1024, timeCost: 1, parallelism: 1 };
const PASSWORD = 'Velvet harbour lantern 2731';
const START = Date.parse('2027-01-01T00:00:00.000Z');
const OPENING = 1_000_000; // ₹10,000
const HOUR = 60 * 60_000;

let now = START;
const clock = { now: () => now };
let app;
let ipCounter = 0;

const db = () => mongoose.connection.db;
const api = () => request(app);
const nextIp = () => `10.30.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

function as(token) {
  const call = (method, path) =>
    api()[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`);
  return {
    get: (p) => call('get', p),
    post: (p) => call('post', p),
    patch: (p) => call('patch', p),
  };
}

async function signIn(email) {
  const res = await api()
    .post('/api/v1/auth/login')
    .set('X-Forwarded-For', nextIp())
    .send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  return as(res.body.data.accessToken);
}

async function customer(email, fullName) {
  const reg = await api()
    .post('/api/v1/auth/register')
    .set('X-Forwarded-For', nextIp())
    .send({ email, fullName, password: PASSWORD });
  expect(reg.status).toBe(202);
  const client = await signIn(email);
  const opened = await client.post('/accounts').send({});
  expect(opened.status).toBe(201);
  client.account = opened.body.data;
  return client;
}

async function makeAdmin(email) {
  const reg = await api()
    .post('/api/v1/auth/register')
    .set('X-Forwarded-For', nextIp())
    .send({ email, fullName: 'Ops Admin', password: PASSWORD });
  expect(reg.status).toBe(202);
  await db()
    .collection('users')
    .updateOne({ emailNormalized: email }, { $set: { role: 'ADMIN' } });
  return signIn(email);
}

async function stepUp(client) {
  expect((await client.post('/auth/step-up').send({ password: PASSWORD })).status).toBe(200);
}

const transfer = (client, body, key = randomUUID()) =>
  client.post('/transfers').set('Idempotency-Key', key).send(body);

async function addPayee(payer, payeeClient, nickname = 'Friend') {
  const res = await payer
    .post('/beneficiaries')
    .send({ accountNumber: payeeClient.account.accountNumber, nickname });
  expect(res.status).toBe(201);
  return res.body.data;
}

const flags = () => db().collection('risk_flags').find({}).toArray();
const notificationsOf = async (client, query = '') =>
  (await client.get(`/notifications${query}`)).body;

let alice;
let bob;
let admin;

beforeAll(async () => {
  await connectDatabase({ uri: testDatabaseUri(), dbName: testDatabaseName('risk') });
  await ensureAuthIndexes();
  await ensureBankingIndexes();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await disconnectDatabase();
});

beforeEach(async () => {
  const collections = await db().collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
  now = START;
  app = buildTestApp({
    clock,
    passwordHasher: createPasswordHasher({ params: FAST }),
    configOverrides: {
      MONGODB_URI: testDatabaseUri(),
      TRUST_PROXY: '1',
      AUTH_RATE_LIMIT_PER_MINUTE: '100000',
      SIMULATION_OPENING_CREDIT_PAISE: String(OPENING),
    },
  }).app;
  alice = await customer('alice@example.com', 'Alice Rao');
  bob = await customer('bob@example.com', 'Bob Mehta');
  admin = await makeAdmin('ops@example.com');
});

describe('risk flags', () => {
  it('an ordinary transfer to an established payee is not flagged', async () => {
    const payee = await addPayee(alice, bob);
    // Make the payee 25 hours old (moving the clock that far would expire the session).
    await db()
      .collection('beneficiaries')
      .updateOne(
        { _id: new mongoose.Types.ObjectId(payee.id) },
        { $set: { createdAt: new Date(now - 25 * HOUR) } },
      );
    const res = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: payee.id,
      amountPaise: 150_000,
    });
    expect(res.status).toBe(201);
    expect(await flags()).toHaveLength(0);
  });

  it('flags a transfer to a new payee that drains the balance, with reason codes', async () => {
    const payee = await addPayee(alice, bob);
    const res = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: payee.id,
      amountPaise: 950_000,
    });
    expect(res.status).toBe(201); // flagged, never blocked
    const [flag] = await flags();
    expect(flag).toMatchObject({
      reference: res.body.data.reference,
      amountPaise: 950_000,
      score: 45,
      level: 'medium',
      status: 'open',
    });
    expect(flag.reasons.map((r) => r.code)).toEqual(['NEW_PAYEE', 'DRAINS_BALANCE']);

    const list = await admin.get('/admin/risk-flags');
    expect(list.status).toBe(200);
    expect(list.body.meta).toMatchObject({ totalItems: 1, openCount: 1 });
    expect(list.body.data[0]).toMatchObject({
      reference: res.body.data.reference,
      level: 'medium',
      customer: { fullName: 'Alice Rao', email: 'alice@example.com' },
      account: { accountNumber: alice.account.accountNumber },
    });

    const monitor = await admin.get('/admin/transactions?type=transfer');
    expect(monitor.body.data[0].risk).toMatchObject({
      level: 'medium',
      status: 'open',
      codes: ['NEW_PAYEE', 'DRAINS_BALANCE'],
    });
  });

  it('flags HIGH_VALUE and RAPID_TRANSFERS; the rapid window is 10 minutes', async () => {
    await stepUp(admin);
    const dep = await admin
      .post(`/admin/accounts/${alice.account.id}/deposits`)
      .set('Idempotency-Key', randomUUID())
      .send({ amountPaise: 20_000_000 });
    expect(dep.status).toBe(201);
    const own = (await alice.post('/accounts').send({})).body.data;
    const to = { fromAccountId: alice.account.id, toAccountId: own.id };

    expect((await transfer(alice, { ...to, amountPaise: 5_000_000 })).status).toBe(201);
    now += 60_000;
    expect((await transfer(alice, { ...to, amountPaise: 100 })).status).toBe(201);
    now += 60_000;
    const third = await transfer(alice, { ...to, amountPaise: 100 });
    now += 11 * 60_000;
    const again = await signIn('alice@example.com'); // the 5-minute access token has expired
    const later = await transfer(again, { ...to, amountPaise: 100 });

    const byRef = new Map((await flags()).map((f) => [f.reference, f]));
    expect(byRef.size).toBe(2);
    const [first] = (await flags()).filter((f) => f.amountPaise === 5_000_000);
    expect(first.reasons.map((r) => r.code)).toEqual(['HIGH_VALUE']);
    expect(byRef.get(third.body.data.reference).reasons.map((r) => r.code)).toEqual([
      'RAPID_TRANSFERS',
    ]);
    expect(byRef.has(later.body.data.reference)).toBe(false);
  });

  it('an idempotent replay creates no second flag; a refused transfer creates none', async () => {
    const payee = await addPayee(alice, bob);
    const body = { fromAccountId: alice.account.id, beneficiaryId: payee.id, amountPaise: 950_000 };
    const key = randomUUID();
    expect((await transfer(alice, body, key)).status).toBe(201);
    const replay = await transfer(alice, body, key);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(await flags()).toHaveLength(1);

    const refused = await transfer(alice, { ...body, amountPaise: 5_000_000 });
    expect(refused.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await flags()).toHaveLength(1);
    expect((await reconcileLedger()).balanced).toBe(true);
  });

  it('staff review a flag once, audited; customers cannot see or review flags', async () => {
    const payee = await addPayee(alice, bob);
    await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: payee.id,
      amountPaise: 950_000,
    });
    const [flag] = (await admin.get('/admin/risk-flags?status=open')).body.data;

    expect((await alice.get('/admin/risk-flags')).status).toBe(403);
    expect((await alice.post(`/admin/risk-flags/${flag.id}/review`).send({})).status).toBe(403);

    const reviewed = await admin
      .post(`/admin/risk-flags/${flag.id}/review`)
      .send({ note: 'Customer confirmed by phone (simulated)' });
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.data.status).toBe('reviewed');
    const again = await admin.post(`/admin/risk-flags/${flag.id}/review`).send({});
    expect(again.status).toBe(409);

    const open = await admin.get('/admin/risk-flags?status=open');
    expect(open.body.meta).toMatchObject({ totalItems: 0, openCount: 0 });
    const events = await db()
      .collection('security_events')
      .find({ type: 'risk_flag_reviewed' })
      .toArray();
    expect(events).toHaveLength(1);
    expect((await admin.post(`/admin/risk-flags/${'0'.repeat(24)}/review`).send({})).status).toBe(
      404,
    );
  });
});

describe('notifications', () => {
  it('a transfer notifies sender and recipient once, with display names only', async () => {
    const payee = await addPayee(alice, bob);
    const key = randomUUID();
    const body = { fromAccountId: alice.account.id, beneficiaryId: payee.id, amountPaise: 125_050 };
    const sent = await transfer(alice, body, key);
    await transfer(alice, body, key); // replay: nothing new

    const a = await notificationsOf(alice);
    expect(a.data).toHaveLength(1);
    expect(a.data[0]).toMatchObject({
      type: 'transfer_sent',
      amountPaise: 125_050,
      counterpartyName: 'Bob M.',
      reference: sent.body.data.reference,
      accountNumberMasked: `••••${alice.account.accountNumber.slice(-4)}`,
      read: false,
    });
    expect(a.meta.unreadCount).toBe(1);

    const b = await notificationsOf(bob);
    expect(b.data).toHaveLength(1);
    expect(b.data[0]).toMatchObject({ type: 'transfer_received', counterpartyName: 'Alice R.' });
    expect(JSON.stringify(b.data)).not.toContain(alice.account.id);
    expect(JSON.stringify(b.data)).not.toContain('alice@example.com');
  });

  it('read one, read all, unread filter; nobody can touch another customer’s notification', async () => {
    const payee = await addPayee(alice, bob);
    for (const amountPaise of [100, 200, 300]) {
      await transfer(alice, {
        fromAccountId: alice.account.id,
        beneficiaryId: payee.id,
        amountPaise,
      });
    }
    const all = await notificationsOf(alice);
    expect(all.meta).toMatchObject({ totalItems: 3, unreadCount: 3 });
    const [first] = all.data;

    expect((await bob.post(`/notifications/${first.id}/read`)).status).toBe(404);
    expect((await alice.post(`/notifications/${first.id}/read`)).status).toBe(204);
    expect((await alice.post(`/notifications/${first.id}/read`)).status).toBe(204); // idempotent
    const unread = await notificationsOf(alice, '?unread=true');
    expect(unread.meta).toMatchObject({ totalItems: 2, unreadCount: 2 });
    expect(unread.data.some((n) => n.id === first.id)).toBe(false);

    expect((await alice.post('/notifications/read-all')).status).toBe(204);
    expect((await notificationsOf(alice)).meta.unreadCount).toBe(0);
    expect((await notificationsOf(bob)).meta.unreadCount).toBe(3);
    expect((await admin.get('/notifications')).status).toBe(403);
  });

  it('staff actions notify the customer: deposit, freeze, unfreeze, reversal (both parties)', async () => {
    await stepUp(admin);
    const dep = await admin
      .post(`/admin/accounts/${alice.account.id}/deposits`)
      .set('Idempotency-Key', randomUUID())
      .send({ amountPaise: 50_000 });
    expect(dep.status).toBe(201);

    await stepUp(admin);
    await admin.patch(`/admin/accounts/${alice.account.id}/status`).send({ status: 'frozen' });
    await stepUp(admin);
    await admin.patch(`/admin/accounts/${alice.account.id}/status`).send({ status: 'active' });

    const payee = await addPayee(alice, bob);
    const sent = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: payee.id,
      amountPaise: 10_000,
    });
    await stepUp(admin);
    const rev = await admin
      .post(`/admin/transactions/${sent.body.data.id}/reversal`)
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Test' });
    expect(rev.status).toBe(201);

    const types = (await notificationsOf(alice)).data.map((n) => n.type);
    expect(types).toEqual([
      'transaction_reversed',
      'transfer_sent',
      'account_unfrozen',
      'account_frozen',
      'deposit_received',
    ]);
    const deposit = (await notificationsOf(alice)).data.at(-1);
    expect(deposit).toMatchObject({ amountPaise: 50_000, counterpartyName: 'NEXORA (simulation)' });
    expect((await notificationsOf(bob)).data.map((n) => n.type)).toEqual([
      'transaction_reversed',
      'transfer_received',
    ]);
  });

  it('freezing an already frozen account sends no second notification', async () => {
    for (let i = 0; i < 2; i++) {
      await stepUp(admin);
      expect(
        (await admin.patch(`/admin/accounts/${alice.account.id}/status`).send({ status: 'frozen' }))
          .status,
      ).toBe(200);
    }
    expect((await notificationsOf(alice)).data.map((n) => n.type)).toEqual(['account_frozen']);
  });
});

describe('step-up on every admin change', () => {
  it('status change and reversal refuse without a fresh grant', async () => {
    const status = await admin
      .patch(`/admin/accounts/${alice.account.id}/status`)
      .send({ status: 'frozen' });
    expect(status.status).toBe(403);
    expect(status.body.error.code).toBe('STEP_UP_REQUIRED');

    const payee = await addPayee(alice, bob);
    const sent = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: payee.id,
      amountPaise: 10_000,
    });
    const rev = await admin
      .post(`/admin/transactions/${sent.body.data.id}/reversal`)
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'No grant' });
    expect(rev.status).toBe(403);
    expect(rev.body.error.code).toBe('STEP_UP_REQUIRED');
    expect(await db().collection('notifications').countDocuments({ type: 'account_frozen' })).toBe(
      0,
    );
  });
});
