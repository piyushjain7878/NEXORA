// Developer integration tests for the database layer, on the in-memory replica set.
import mongoose from 'mongoose';
import {
  connectDatabase,
  disconnectDatabase,
  inspectDeployment,
  isDatabaseReady,
} from '../../src/db/connection.js';
import { runPreflight, runTransactionProof } from '../../src/db/selfCheck.js';
import { withTransaction } from '../../src/db/transaction.js';
import { testDatabaseName, testDatabaseUri } from '../helpers/db.js';

const mongo = { uri: testDatabaseUri(), dbName: testDatabaseName('db') };

const counterSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true },
  value: { type: Number, default: 0 },
});
const Counter = mongoose.model('TestCounter', counterSchema);
const Note = mongoose.model('TestNote', new mongoose.Schema({ owner: String, text: String }));

beforeAll(async () => {
  await connectDatabase(mongo);
  // Create collections and indexes up front: transactions should not race index builds.
  await Counter.init();
  await Note.init();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await disconnectDatabase();
});

beforeEach(async () => {
  await Counter.deleteMany({});
  await Note.deleteMany({});
});

describe('connectDatabase', () => {
  it('connects to the in-memory replica set and confirms transaction support', async () => {
    const deployment = await inspectDeployment();
    expect(deployment.kind).toBe('replicaSet');
    expect(deployment.replicaSetName).toEqual(expect.any(String));
    expect(deployment.supportsTransactions).toBe(true);
  });

  it('reports ready while connected', async () => {
    await expect(isDatabaseReady()).resolves.toBe(true);
  });
});

describe('withTransaction', () => {
  it('commits every write and returns the value of the work function', async () => {
    const result = await withTransaction(async (session) => {
      await Note.create([{ owner: 'alice', text: 'one' }], { session });
      await Note.create([{ owner: 'alice', text: 'two' }], { session });
      return 'done';
    });
    expect(result).toBe('done');
    await expect(Note.countDocuments({ owner: 'alice' })).resolves.toBe(2);
  });

  it('rolls back every write when the work throws, and rethrows the same error', async () => {
    const failure = new Error('business rule violated');
    const attempt = withTransaction(async (session) => {
      await Note.create([{ owner: 'bob', text: 'one' }], { session });
      await Note.create([{ owner: 'bob', text: 'two' }], { session });
      throw failure;
    });
    await expect(attempt).rejects.toBe(failure);
    await expect(Note.countDocuments({ owner: 'bob' })).resolves.toBe(0);
  });

  it('does not protect writes that forget to pass the session (documents the rule)', async () => {
    const attempt = withTransaction(async () => {
      await Note.create({ owner: 'carol', text: 'outside the transaction' });
      throw new Error('abort');
    });
    await expect(attempt).rejects.toThrow('abort');
    await expect(Note.countDocuments({ owner: 'carol' })).resolves.toBe(1);
  });

  it('serialises concurrent read-modify-write transactions with no lost updates', async () => {
    await Counter.create({ name: 'balance', value: 0 });
    const CONCURRENT = 10;

    async function increment() {
      await withTransaction(async (session) => {
        const counter = await Counter.findOne({ name: 'balance' }).session(session);
        counter.value += 1;
        await counter.save({ session });
      });
    }
    await Promise.all(Array.from({ length: CONCURRENT }, increment));

    // Without the transaction's write-conflict detection and retry, concurrent read-then-write
    // would lose increments.
    const final = await Counter.findOne({ name: 'balance' });
    expect(final.value).toBe(CONCURRENT);
  });
});

describe('query hardening (sanitizeFilter)', () => {
  beforeEach(async () => {
    await Note.create([
      { owner: 'alice', text: 'a' },
      { owner: 'bob', text: 'b' },
    ]);
  });

  it('neutralises operators smuggled in through filter values', async () => {
    // e.g. a JSON body { "owner": { "$ne": "nobody" } } passed straight into a query.
    // sanitizeFilter wraps the object in $eq, so it is treated as a literal value; on a String
    // path that literal cannot be cast, so the query is rejected outright (the error handler maps
    // CastError to 400). Either way the operator never executes and no documents are returned.
    const untrusted = { $ne: 'nobody' };
    await expect(Note.find({ owner: untrusted })).rejects.toMatchObject({ name: 'CastError' });
  });

  it('treats an operator object as a literal on schema-less (Mixed) paths', async () => {
    const Loose = mongoose.model('TestLoose', new mongoose.Schema({ tag: {} }));
    await Loose.create([{ tag: 'x' }, { tag: 'y' }]);
    await expect(Loose.find({ tag: { $ne: 'nobody' } })).resolves.toHaveLength(0);
    await Loose.deleteMany({});
  });

  it('allows operators only when explicitly marked as trusted', async () => {
    const trusted = mongoose.trusted({ $ne: 'nobody' });
    await expect(Note.find({ owner: trusted })).resolves.toHaveLength(2);
  });
});

describe('self-check (code behind npm run db:check / db:check:write)', () => {
  it('preflight reports the database and deployment without writing', async () => {
    const before = await mongoose.connection.db.listCollections().toArray();
    const preflight = await runPreflight();
    const after = await mongoose.connection.db.listCollections().toArray();

    expect(preflight).toEqual({
      databaseName: mongo.dbName,
      serverVersion: expect.stringMatching(/^\d+\.\d+/),
      kind: 'replicaSet',
      replicaSetName: expect.any(String),
      supportsTransactions: true,
    });
    expect(after.map((c) => c.name).sort()).toEqual(before.map((c) => c.name).sort());
  });

  it('transaction proof passes and leaves no scratch collection behind', async () => {
    const report = await runTransactionProof();
    expect(report).toEqual({
      collectionName: expect.stringMatching(/^_nexora_txcheck_\d+$/),
      committedInsertVisible: true,
      abortedInsertAbsent: true,
      rollbackObserved: true,
      collectionDropped: true,
      passed: true,
    });
    const filter = { name: { $regex: '^_nexora_txcheck_' } };
    const leftovers = await mongoose.connection.db.listCollections(filter).toArray();
    expect(leftovers).toHaveLength(0);
  });

  it('refuses to touch a collection that already exists, and leaves it intact', async () => {
    const name = '_nexora_txcheck_preexisting';
    const { db } = mongoose.connection;
    await db.createCollection(name);
    await db.collection(name).insertOne({ keep: true });

    const attempt = runTransactionProof(mongoose.connection, { collectionName: name });
    await expect(attempt).rejects.toThrow('already exists');
    await expect(db.collection(name).countDocuments()).resolves.toBe(1);
    await db.collection(name).drop();
  });

  it('refuses scratch collection names without the reserved prefix', async () => {
    const attempt = runTransactionProof(mongoose.connection, { collectionName: 'accounts' });
    await expect(attempt).rejects.toThrow('must start with');
  });
});
