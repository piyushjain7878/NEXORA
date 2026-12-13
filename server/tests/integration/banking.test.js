// Developer integration tests for the financial core (Sprint B). Every scenario checks the ledger
// invariants, not only status codes: balanced journals, cached balances equal to their entries,
// a zero-sum ledger, and no partial or duplicated movement. (Not independent QA.)
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { connectDatabase, disconnectDatabase } from '../../src/db/connection.js';
import { withTransaction } from '../../src/db/transaction.js';
import { ensureBankingIndexes } from '../../src/modules/accounts/banking.indexes.js';
import { ensureAuthIndexes } from '../../src/modules/auth/models/index.js';
import { createPasswordHasher } from '../../src/modules/auth/password/hasher.js';
import {
  ImmutableRecordError,
  Journal,
  LedgerEntry,
} from '../../src/modules/ledger/ledger.models.js';
import {
  assertBalanced,
  LedgerInvariantError,
  postJournal,
  reconcileLedger,
} from '../../src/modules/ledger/ledger.service.js';
import { testDatabaseName, testDatabaseUri } from '../helpers/db.js';
import { buildTestApp } from '../helpers/testApp.js';

const FAST = { memoryCost: 1024, timeCost: 1, parallelism: 1 };
const PASSWORD = 'Velvet harbour lantern 2731';
const START = Date.parse('2027-01-01T00:00:00.000Z');
const OPENING = 1_000_000; // ₹10,000 in paise

let now = START;
const clock = { now: () => now };
let app;
let ipCounter = 0;

const db = () => mongoose.connection.db;
const api = () => request(app);
const nextIp = () => `10.20.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

function as(token) {
  const call = (method, path) =>
    api()[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`);
  return {
    get: (p) => call('get', p),
    post: (p) => call('post', p),
    patch: (p) => call('patch', p),
    del: (p) => call('delete', p),
  };
}

async function signUp(email, fullName = 'Test Customer') {
  const ip = nextIp();
  const reg = await api()
    .post('/api/v1/auth/register')
    .set('X-Forwarded-For', ip)
    .send({ email, fullName, password: PASSWORD });
  expect(reg.status).toBe(202);
  return signIn(email);
}

async function signIn(email) {
  const res = await api()
    .post('/api/v1/auth/login')
    .set('X-Forwarded-For', nextIp())
    .send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  const client = as(res.body.data.accessToken);
  client.userId = res.body.data.user.id;
  return client;
}

async function customerWithAccount(email, fullName) {
  const client = await signUp(email, fullName);
  const opened = await client.post('/accounts').send({});
  expect(opened.status).toBe(201);
  client.account = opened.body.data;
  return client;
}

async function makeAdmin(email) {
  await signUp(email, 'Ops Admin');
  await db()
    .collection('users')
    .updateOne({ emailNormalized: email }, { $set: { role: 'ADMIN' } });
  return signIn(email);
}

async function stepUp(client) {
  const res = await client.post('/auth/step-up').send({ password: PASSWORD });
  expect(res.status).toBe(200);
}

const transfer = (client, body, key = randomUUID()) =>
  client.post('/transfers').set('Idempotency-Key', key).send(body);

const balanceOf = async (accountId) =>
  (
    await db()
      .collection('accounts')
      .findOne({ _id: new mongoose.Types.ObjectId(accountId) })
  ).balancePaise;

async function expectLedgerSound() {
  const report = await reconcileLedger();
  expect(report).toMatchObject({
    balanced: true,
    totalBalancePaise: 0,
    unbalancedJournals: [],
    incompleteJournals: [],
    mismatchedAccounts: [],
  });
  return report;
}

async function payee(payer, payeeClient, nickname = 'Friend') {
  const res = await payer
    .post('/beneficiaries')
    .send({ accountNumber: payeeClient.account.accountNumber, nickname });
  expect(res.status).toBe(201);
  return res.body.data;
}

beforeAll(async () => {
  await connectDatabase({ uri: testDatabaseUri(), dbName: testDatabaseName('banking') });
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
});

describe('accounts', () => {
  it('opens an INR account with a single simulated opening credit, at most 3 per customer', async () => {
    const alice = await customerWithAccount('alice@example.com', 'Alice Rao');
    expect(alice.account).toMatchObject({
      accountNumber: expect.stringMatching(/^\d{12}$/),
      type: 'savings',
      status: 'active',
      currency: 'INR',
      balancePaise: OPENING,
      availableBalancePaise: OPENING,
    });
    const second = await alice.post('/accounts').send({ type: 'savings' });
    expect(second.body.data.balancePaise).toBe(0); // the opening credit is given once only
    await alice.post('/accounts').send({});
    const fourth = await alice.post('/accounts').send({});
    expect(fourth.status).toBe(422);
    expect((await alice.get('/accounts')).body.data).toHaveLength(3);
    await expectLedgerSound();
  });

  it('enforces the account limit and single opening credit under concurrency', async () => {
    const bob = await signUp('bob@example.com');
    const results = await Promise.all(
      Array.from({ length: 6 }, () => bob.post('/accounts').send({})),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    const credits = await db().collection('journals').countDocuments({ type: 'opening_credit' });
    expect(credits).toBe(1);
    await expectLedgerSound();
  });

  it('rejects mass assignment of balance or status', async () => {
    const carol = await signUp('carol@example.com');
    const res = await carol.post('/accounts').send({ balancePaise: 99_999_999, status: 'active' });
    expect(res.status).toBe(400);
    expect(await db().collection('accounts').countDocuments({})).toBe(0);
  });
});

describe('transfers', () => {
  let alice;
  let bob;
  let bobPayee;

  beforeEach(async () => {
    alice = await customerWithAccount('alice@example.com', 'Alice Rao');
    bob = await customerWithAccount('bob@example.com', 'Bob Mehta');
    bobPayee = await payee(alice, bob, 'Bob');
  });

  it('1. moves money with one balanced journal and a statement line on each side', async () => {
    now += 60_000;
    const res = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: 250_075,
      note: 'Dinner',
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'completed',
      amountPaise: 250_075,
      currency: 'INR',
      balanceAfterPaise: OPENING - 250_075,
      toAccount: { name: 'Bob M.', accountNumberMasked: expect.stringMatching(/^••••\d{4}$/) },
    });
    expect(JSON.stringify(res.body)).not.toContain(bob.account.id); // payee's internal ID hidden

    expect(await balanceOf(alice.account.id)).toBe(OPENING - 250_075);
    expect(await balanceOf(bob.account.id)).toBe(OPENING + 250_075);
    const entries = await db()
      .collection('ledger_entries')
      .find({ journalId: new mongoose.Types.ObjectId(res.body.data.id) })
      .toArray();
    expect(entries.map((e) => [e.side, e.amountPaise]).sort()).toEqual([
      ['credit', 250_075],
      ['debit', 250_075],
    ]);

    const aliceHistory = await alice.get(`/accounts/${alice.account.id}/transactions`);
    expect(aliceHistory.body.data[0]).toMatchObject({
      type: 'transfer',
      direction: 'debit',
      amountPaise: 250_075,
      balanceAfterPaise: OPENING - 250_075,
      description: 'Dinner',
      counterparty: { name: 'Bob M.' },
    });
    const bobHistory = await bob.get(`/accounts/${bob.account.id}/transactions`);
    expect(bobHistory.body.data[0]).toMatchObject({
      direction: 'credit',
      amountPaise: 250_075,
      counterparty: { name: 'Alice R.' },
    });
    await expectLedgerSound();
  });

  it('allows transfers between the customer’s own accounts', async () => {
    const savings2 = (await alice.post('/accounts').send({})).body.data;
    const res = await transfer(alice, {
      fromAccountId: alice.account.id,
      toAccountId: savings2.id,
      amountPaise: 100,
    });
    expect(res.status).toBe(201);
    expect(res.body.data.toAccount).toMatchObject({ name: 'Own account', own: true });
    await expectLedgerSound();
  });

  it('2. refuses an amount above the available balance and changes nothing', async () => {
    const res = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: OPENING + 1,
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await balanceOf(alice.account.id)).toBe(OPENING);
    expect(await balanceOf(bob.account.id)).toBe(OPENING);
    expect(await db().collection('journals').countDocuments({ type: 'transfer' })).toBe(0);
    await expectLedgerSound();
  });

  it('allows spending the balance down to exactly zero, never below', async () => {
    const all = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: OPENING,
    });
    expect(all.status).toBe(201);
    const onePaisa = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: 1,
    });
    expect(onePaisa.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await balanceOf(alice.account.id)).toBe(0);
  });

  it('3. refuses a transfer to the same account, and saving one’s own account as a payee', async () => {
    const same = await transfer(alice, {
      fromAccountId: alice.account.id,
      toAccountId: alice.account.id,
      amountPaise: 100,
    });
    expect(same.status).toBe(400);
    expect(same.body.error.details[0].path).toBe('body.toAccountId');
    const own = await alice
      .post('/beneficiaries')
      .send({ accountNumber: alice.account.accountNumber, nickname: 'Me' });
    expect(own.status).toBe(422);
    expect(await db().collection('journals').countDocuments({ type: 'transfer' })).toBe(0);
  });

  it.each([
    ['zero', 0],
    ['negative', -500],
    ['a fraction of a paisa', 100.5],
    ['a decimal rupee string', '10.50'],
    ['a numeric string', '1000'],
    ['above the per-transfer limit', 100_000_001],
    ['NaN-like null', null],
  ])('4/5. refuses %s as amountPaise', async (_label, amountPaise) => {
    const res = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d) => d.path)).toContain('body.amountPaise');
    expect(await balanceOf(alice.account.id)).toBe(OPENING);
  });

  it('requires a well-formed Idempotency-Key', async () => {
    const body = { fromAccountId: alice.account.id, beneficiaryId: bobPayee.id, amountPaise: 1 };
    const missing = await alice.post('/transfers').send(body);
    expect(missing.status).toBe(400);
    expect(missing.body.error.details[0].path).toBe('headers.idempotency-key');
    const bad = await transfer(alice, body, 'short');
    expect(bad.status).toBe(400);
    expect(await db().collection('journals').countDocuments({ type: 'transfer' })).toBe(0);
  });

  it('6. replays a repeated request instead of moving money twice', async () => {
    const key = randomUUID();
    const body = {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: 5_000,
    };
    const first = await transfer(alice, body, key);
    const second = await transfer(alice, { amountPaise: 5_000, ...body }, key); // same body
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.data).toEqual(first.body.data);
    expect(await db().collection('journals').countDocuments({ type: 'transfer' })).toBe(1);
    expect(await balanceOf(alice.account.id)).toBe(OPENING - 5_000);
    await expectLedgerSound();
  });

  it('6b. replays a stored refusal too, so a retry cannot change the outcome', async () => {
    const key = randomUUID();
    const body = {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: OPENING + 1,
    };
    const first = await transfer(alice, body, key);
    const again = await transfer(alice, body, key);
    expect(first.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(again.status).toBe(422);
    expect(again.body.error.code).toBe('INSUFFICIENT_FUNDS');
  });

  it('7. refuses the same key with a different payload', async () => {
    const key = randomUUID();
    const body = {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: 1_000,
    };
    expect((await transfer(alice, body, key)).status).toBe(201);
    const changed = await transfer(alice, { ...body, amountPaise: 9_000 }, key);
    expect(changed.status).toBe(422);
    expect(changed.body.error.code).toBe('UNPROCESSABLE');
    expect(await db().collection('journals').countDocuments({ type: 'transfer' })).toBe(1);
    expect(await balanceOf(alice.account.id)).toBe(OPENING - 1_000);
  });

  it('scopes keys per user: another customer may use the same key', async () => {
    const key = randomUUID();
    const alicePays = await transfer(
      alice,
      { fromAccountId: alice.account.id, beneficiaryId: bobPayee.id, amountPaise: 10 },
      key,
    );
    const alicePayee = await payee(bob, alice, 'Alice');
    const bobPays = await transfer(
      bob,
      { fromAccountId: bob.account.id, beneficiaryId: alicePayee.id, amountPaise: 10 },
      key,
    );
    expect(alicePays.status).toBe(201);
    expect(bobPays.status).toBe(201);
    expect(bobPays.body.data.id).not.toBe(alicePays.body.data.id);
  });

  it('8. never overdraws under concurrent transfers', async () => {
    // ₹10,000 available; 10 concurrent ₹3,000 transfers: exactly 3 can succeed.
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        transfer(alice, {
          fromAccountId: alice.account.id,
          beneficiaryId: bobPayee.id,
          amountPaise: 300_000,
        }),
      ),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(3);
    expect(results.filter((r) => r.body.error?.code === 'INSUFFICIENT_FUNDS')).toHaveLength(7);
    expect(await balanceOf(alice.account.id)).toBe(100_000);
    expect(await balanceOf(bob.account.id)).toBe(OPENING + 900_000);
    await expectLedgerSound();
  });

  it('8b. executes a key once even when the same request races itself', async () => {
    const key = randomUUID();
    const body = { fromAccountId: alice.account.id, beneficiaryId: bobPayee.id, amountPaise: 700 };
    const results = await Promise.all(Array.from({ length: 6 }, () => transfer(alice, body, key)));
    for (const r of results) expect([201, 409]).toContain(r.status);
    expect(await db().collection('journals').countDocuments({ type: 'transfer' })).toBe(1);
    expect(await balanceOf(alice.account.id)).toBe(OPENING - 700);
    await expectLedgerSound();
  });

  it('8c. keeps the ledger sound with transfers racing in both directions', async () => {
    const alicePayee = await payee(bob, alice, 'Alice');
    const jobs = [];
    for (let i = 0; i < 8; i += 1) {
      jobs.push(
        transfer(alice, {
          fromAccountId: alice.account.id,
          beneficiaryId: bobPayee.id,
          amountPaise: 1_000 + i,
        }),
        transfer(bob, {
          fromAccountId: bob.account.id,
          beneficiaryId: alicePayee.id,
          amountPaise: 2_000 + i,
        }),
      );
    }
    const results = await Promise.all(jobs);
    expect(results.every((r) => r.status === 201)).toBe(true);
    const sentByAlice = 8 * 1_000 + 28;
    const sentByBob = 8 * 2_000 + 28;
    expect(await balanceOf(alice.account.id)).toBe(OPENING - sentByAlice + sentByBob);
    expect(await balanceOf(bob.account.id)).toBe(OPENING - sentByBob + sentByAlice);
    await expectLedgerSound();
  });

  it('9. rolls back the debit when the credit side fails (frozen payee)', async () => {
    await db()
      .collection('accounts')
      .updateOne(
        { _id: new mongoose.Types.ObjectId(bob.account.id) },
        { $set: { status: 'frozen' } },
      );
    const res = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: 1_000,
    });
    expect(res.status).toBe(422);
    expect(await balanceOf(alice.account.id)).toBe(OPENING);
    expect(await db().collection('ledger_entries').countDocuments({ amountPaise: 1_000 })).toBe(0);
    await expectLedgerSound();
  });

  it('9b. leaves nothing behind when a transaction aborts after posting', async () => {
    const before = await db().collection('journals').countDocuments({});
    await expect(
      withTransaction(async (session) => {
        await postJournal(session, {
          clock,
          type: 'transfer',
          fromAccountId: new mongoose.Types.ObjectId(alice.account.id),
          toAccountId: new mongoose.Types.ObjectId(bob.account.id),
          amountPaise: 4_000,
        });
        throw new Error('simulated crash after posting');
      }),
    ).rejects.toThrow('simulated crash');
    expect(await db().collection('journals').countDocuments({})).toBe(before);
    expect(await balanceOf(alice.account.id)).toBe(OPENING);
    expect(await balanceOf(bob.account.id)).toBe(OPENING);
    await expectLedgerSound();
  });

  it('10. refuses transfers from a frozen account', async () => {
    await db()
      .collection('accounts')
      .updateOne(
        { _id: new mongoose.Types.ObjectId(alice.account.id) },
        { $set: { status: 'frozen' } },
      );
    const res = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: 1_000,
    });
    expect(res.status).toBe(422);
    expect(await balanceOf(bob.account.id)).toBe(OPENING);
  });

  it('11. never lets a customer read or spend another customer’s account', async () => {
    const mallory = await customerWithAccount('mallory@example.com', 'Mallory X');
    expect((await mallory.get(`/accounts/${alice.account.id}`)).status).toBe(404);
    expect((await mallory.get(`/accounts/${alice.account.id}/transactions`)).status).toBe(404);
    const steal = await transfer(mallory, {
      fromAccountId: alice.account.id,
      toAccountId: mallory.account.id,
      amountPaise: 1_000,
    });
    expect(steal.status).toBe(404);
    const viaForeignPayee = await transfer(mallory, {
      fromAccountId: mallory.account.id,
      beneficiaryId: bobPayee.id, // Alice's saved payee
      amountPaise: 1_000,
    });
    expect(viaForeignPayee.status).toBe(404);
    expect(await balanceOf(alice.account.id)).toBe(OPENING);
    expect(await balanceOf(mallory.account.id)).toBe(OPENING);
    expect((await api().get('/api/v1/accounts')).status).toBe(401);
    expect((await mallory.get('/admin/transactions')).status).toBe(403);
    expect((await mallory.get('/admin/customers')).status).toBe(403);
  });

  it('13. shows each customer only their own statement, paginated newest first', async () => {
    for (let i = 1; i <= 5; i += 1) {
      now += 1_000;
      await transfer(alice, {
        fromAccountId: alice.account.id,
        beneficiaryId: bobPayee.id,
        amountPaise: i * 100,
      });
    }
    const page1 = await alice.get(`/accounts/${alice.account.id}/transactions?page=1&pageSize=2`);
    expect(page1.body.meta).toEqual({ page: 1, pageSize: 2, totalItems: 6, totalPages: 3 });
    expect(page1.body.data.map((e) => e.amountPaise)).toEqual([500, 400]);
    const page3 = await alice.get(`/accounts/${alice.account.id}/transactions?page=3&pageSize=2`);
    expect(page3.body.data.map((e) => e.type)).toEqual(['transfer', 'opening_credit']);

    const bobView = await bob.get(`/accounts/${bob.account.id}/transactions?pageSize=100`);
    const accountIdsInBobView = await db()
      .collection('ledger_entries')
      .distinct('accountId', {
        _id: { $in: bobView.body.data.map((e) => new mongoose.Types.ObjectId(e.id)) },
      });
    expect(accountIdsInBobView.map(String)).toEqual([bob.account.id]);
    expect(
      (await alice.get(`/accounts/${alice.account.id}/transactions?pageSize=101`)).status,
    ).toBe(400);
  });
});

describe('ledger integrity', () => {
  it('12. refuses unbalanced or malformed journals before writing anything', () => {
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    expect(() =>
      assertBalanced([
        { accountId: a, side: 'debit', amountPaise: 100 },
        { accountId: b, side: 'credit', amountPaise: 99 },
      ]),
    ).toThrow(LedgerInvariantError);
    expect(() => assertBalanced([{ accountId: a, side: 'debit', amountPaise: 100 }])).toThrow(
      LedgerInvariantError,
    );
    expect(() =>
      assertBalanced([
        { accountId: a, side: 'debit', amountPaise: 0.5 },
        { accountId: b, side: 'credit', amountPaise: 0.5 },
      ]),
    ).toThrow(LedgerInvariantError);
    expect(() =>
      assertBalanced([
        { accountId: a, side: 'debit', amountPaise: 100 },
        { accountId: a, side: 'credit', amountPaise: 100 },
      ]),
    ).toThrow(LedgerInvariantError);
  });

  it('refuses to post outside a transaction', async () => {
    await expect(
      postJournal(null, {
        clock,
        type: 'transfer',
        fromAccountId: new mongoose.Types.ObjectId(),
        toAccountId: new mongoose.Types.ObjectId(),
        amountPaise: 1,
      }),
    ).rejects.toThrow(LedgerInvariantError);
  });

  it('keeps posted journals and entries append-only', async () => {
    await customerWithAccount('alice@example.com');
    const journal = await Journal.findOne({}).exec();
    await expect(
      Journal.updateOne({ _id: journal._id }, { $set: { amountPaise: 1 } }),
    ).rejects.toThrow(ImmutableRecordError);
    await expect(LedgerEntry.deleteMany({})).rejects.toThrow(ImmutableRecordError);
    await expect(LedgerEntry.findOneAndUpdate({}, { $set: { amountPaise: 1 } })).rejects.toThrow(
      ImmutableRecordError,
    );
    journal.description = 'edited';
    await expect(journal.save()).rejects.toThrow(ImmutableRecordError);
    await expectLedgerSound();
  });

  it('detects a tampered cached balance', async () => {
    const alice = await customerWithAccount('alice@example.com');
    await db()
      .collection('accounts')
      .updateOne(
        { _id: new mongoose.Types.ObjectId(alice.account.id) },
        { $inc: { balancePaise: 1 } },
      );
    const report = await reconcileLedger();
    expect(report.balanced).toBe(false);
    expect(report.mismatchedAccounts).toEqual([alice.account.id]);
  });
});

describe('beneficiaries', () => {
  it('14. are private to their owner', async () => {
    const alice = await customerWithAccount('alice@example.com', 'Alice Rao');
    const bob = await customerWithAccount('bob@example.com', 'Bob Mehta');
    const mallory = await customerWithAccount('mallory@example.com', 'Mallory X');
    const saved = await payee(alice, bob, 'Bob');
    expect(saved).toMatchObject({ nickname: 'Bob', payeeName: 'Bob M.', accountStatus: 'active' });
    expect(JSON.stringify(saved)).not.toContain(bob.account.accountNumber);

    expect((await mallory.get('/beneficiaries')).body.data).toEqual([]);
    expect((await mallory.patch(`/beneficiaries/${saved.id}`).send({ nickname: 'x' })).status).toBe(
      404,
    );
    expect((await mallory.del(`/beneficiaries/${saved.id}`)).status).toBe(404);
    expect((await alice.get('/beneficiaries')).body.data).toHaveLength(1);

    const renamed = await alice.patch(`/beneficiaries/${saved.id}`).send({ nickname: 'Bobby' });
    expect(renamed.body.data.nickname).toBe('Bobby');
    const dup = await alice
      .post('/beneficiaries')
      .send({ accountNumber: bob.account.accountNumber, nickname: 'Again' });
    expect(dup.status).toBe(409);
    const unknown = await alice
      .post('/beneficiaries')
      .send({ accountNumber: '100000000000', nickname: 'Ghost' });
    expect(unknown.status).toBe(404);
    expect((await alice.del(`/beneficiaries/${saved.id}`)).status).toBe(204);
    expect((await alice.get('/beneficiaries')).body.data).toEqual([]);
  });

  it('lists multiple saved payees newest-first with current account status', async () => {
    const alice = await customerWithAccount('alice@example.com', 'Alice Rao');
    const bob = await customerWithAccount('bob@example.com', 'Bob Mehta');
    const carol = await customerWithAccount('carol@example.com', 'Carol');
    const first = await payee(alice, bob, 'Bob');
    now += 1000;
    const second = await payee(alice, carol, 'Carol');
    await db()
      .collection('accounts')
      .updateOne(
        { _id: new mongoose.Types.ObjectId(bob.account.id) },
        { $set: { status: 'frozen' } },
      );

    const list = await alice.get('/beneficiaries');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.data[0]).toMatchObject({
      id: second.id,
      nickname: 'Carol',
      payeeName: 'Carol',
      accountStatus: 'active',
    });
    expect(list.body.data[1]).toMatchObject({
      id: first.id,
      nickname: 'Bob',
      payeeName: 'Bob M.',
      accountStatus: 'unavailable',
    });

    // Empty statement page short-circuits cleanly.
    const emptyPage = await alice.get(`/accounts/${alice.account.id}/transactions?page=99`);
    expect(emptyPage.status).toBe(200);
    expect(emptyPage.body.data).toEqual([]);
  });
});

describe('admin operations', () => {
  let admin;
  let alice;
  let bob;

  beforeEach(async () => {
    alice = await customerWithAccount('alice@example.com', 'Alice Rao');
    bob = await customerWithAccount('bob@example.com', 'Bob Mehta');
    admin = await makeAdmin('ops@example.com');
  });

  it('lists customers with their accounts and monitors transactions', async () => {
    const customers = await admin.get('/admin/customers');
    expect(customers.status).toBe(200);
    expect(customers.body.meta.totalItems).toBe(2);
    expect(customers.body.data.map((c) => c.email).sort()).toEqual([
      'alice@example.com',
      'bob@example.com',
    ]);
    const txns = await admin.get('/admin/transactions?type=opening_credit');
    expect(txns.body.data).toHaveLength(2);
    expect(txns.body.data[0].from.ownerName).toBe('NEXORA (simulation)');
    const rec = await admin.get('/admin/ledger/reconciliation');
    expect(rec.body.data.balanced).toBe(true);
  });

  it('has no customer banking of its own (separation of duties)', async () => {
    expect((await admin.post('/accounts').send({})).status).toBe(403);
    expect((await admin.get('/beneficiaries')).status).toBe(403);
  });

  it('deposits idempotently and only with a fresh step-up grant', async () => {
    const key = randomUUID();
    const body = { amountPaise: 50_000, note: 'Branch cash deposit (simulated)' };
    const noGrant = await admin
      .post(`/admin/accounts/${alice.account.id}/deposits`)
      .set('Idempotency-Key', key)
      .send(body);
    expect(noGrant.status).toBe(403);
    expect(noGrant.body.error.code).toBe('STEP_UP_REQUIRED');

    await stepUp(admin);
    const first = await admin
      .post(`/admin/accounts/${alice.account.id}/deposits`)
      .set('Idempotency-Key', key)
      .send(body);
    expect(first.status).toBe(201);
    const replay = await admin
      .post(`/admin/accounts/${alice.account.id}/deposits`)
      .set('Idempotency-Key', key)
      .send(body);
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(await balanceOf(alice.account.id)).toBe(OPENING + 50_000);
    const events = await db()
      .collection('security_events')
      .countDocuments({ type: 'admin_deposit' });
    expect(events).toBe(1);
    await expectLedgerSound();
  });

  it('reverses with a compensating journal, once only, never editing the original', async () => {
    const bobPayee = await payee(alice, bob);
    const paid = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: 12_345,
    });
    const originalBefore = await db()
      .collection('journals')
      .findOne({ _id: new mongoose.Types.ObjectId(paid.body.data.id) });

    await stepUp(admin);
    const reversal = await admin
      .post(`/admin/transactions/${paid.body.data.id}/reversal`)
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Customer dispute upheld' });
    expect(reversal.status).toBe(201);
    expect(reversal.body.data.reversalOf).toBe(paid.body.data.id);
    expect(await balanceOf(alice.account.id)).toBe(OPENING);
    expect(await balanceOf(bob.account.id)).toBe(OPENING);
    const originalAfter = await db().collection('journals').findOne({ _id: originalBefore._id });
    expect(originalAfter).toEqual(originalBefore);

    await stepUp(admin);
    const again = await admin
      .post(`/admin/transactions/${paid.body.data.id}/reversal`)
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Duplicate' });
    expect(again.status).toBe(409);
    expect(await db().collection('journals').countDocuments({ type: 'reversal' })).toBe(1);

    const listed = await admin.get('/admin/transactions?type=transfer');
    expect(listed.body.data[0].reversedBy).toBe(reversal.body.data.reference);
    await expectLedgerSound();
  });

  it('refuses a reversal that would overdraw the payee', async () => {
    const bobPayee = await payee(alice, bob);
    const paid = await transfer(alice, {
      fromAccountId: alice.account.id,
      beneficiaryId: bobPayee.id,
      amountPaise: 500_000,
    });
    const alicePayee = await payee(bob, alice);
    await transfer(bob, {
      fromAccountId: bob.account.id,
      beneficiaryId: alicePayee.id,
      amountPaise: OPENING + 500_000 - 1_000, // Bob spends almost everything
    });
    await stepUp(admin);
    const reversal = await admin
      .post(`/admin/transactions/${paid.body.data.id}/reversal`)
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Late dispute' });
    expect(reversal.status).toBe(422);
    expect(reversal.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await balanceOf(bob.account.id)).toBe(1_000);
    await expectLedgerSound();
  });

  it('freezes and unfreezes an account with step-up, and audits it', async () => {
    const noGrant = await admin
      .patch(`/admin/accounts/${alice.account.id}/status`)
      .send({ status: 'frozen' });
    expect(noGrant.status).toBe(403);
    await stepUp(admin);
    const frozen = await admin
      .patch(`/admin/accounts/${alice.account.id}/status`)
      .send({ status: 'frozen' });
    expect(frozen.body.data).toEqual({ id: alice.account.id, status: 'frozen' });
    expect((await alice.get(`/accounts/${alice.account.id}`)).body.data.status).toBe('frozen');
    const event = await db()
      .collection('security_events')
      .findOne({ type: 'account_status_changed' });
    expect(event.details).toEqual({ accountId: alice.account.id, from: 'active', to: 'frozen' });
  });
});
