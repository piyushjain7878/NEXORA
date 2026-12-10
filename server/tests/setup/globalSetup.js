// Starts ONE in-memory MongoDB replica set for the whole test run (developer and QA suites).
//
// Safety: tests must never reach Atlas. The URI of the in-memory server is written to
// NEXORA_TEST_MONGODB_URI and also overwrites MONGODB_URI unconditionally, so even code that reads
// the regular variable cannot pick up a real connection string. Tests never load server/.env.
//
// A single-member replica set is enough for multi-document transactions. On the first run
// mongodb-memory-server downloads a test-only mongod binary into node_modules/.cache.
import { MongoMemoryReplSet } from 'mongodb-memory-server';

export default async function globalSetup() {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  globalThis.__NEXORA_REPLSET__ = replSet;

  const uri = replSet.getUri();
  process.env.NEXORA_TEST_MONGODB_URI = uri;
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB_NAME = 'nexora_test';
}
