// Developer tests for connection safety: a standalone server is refused (no transactions), and a
// failed connection never reveals the connection string or credentials.
// Separate file so it gets its own mongoose instance, independent of database.test.js.
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { connectDatabase, DatabaseError } from '../../src/db/connection.js';

const SECRET = 'Sup3rS3cretPw';

describe('connectDatabase guards', () => {
  it('refuses a standalone server, which cannot run transactions', async () => {
    const standalone = await MongoMemoryServer.create();
    try {
      const attempt = connectDatabase({ uri: standalone.getUri(), dbName: 'nexora_standalone' });
      await expect(attempt).rejects.toBeInstanceOf(DatabaseError);
      await expect(attempt).rejects.toThrow(/standalone without transaction support/);
      expect(mongoose.connection.readyState).toBe(mongoose.ConnectionStates.disconnected);
    } finally {
      await standalone.stop();
    }
  });

  it('reports connection failures without the URI, username or password', async () => {
    const uri = `mongodb://nexora_app:${SECRET}@127.0.0.1:9/?directConnection=true`;
    let caught;
    try {
      await connectDatabase({ uri, dbName: 'nexora_x' }, { serverSelectionTimeoutMS: 500 });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(DatabaseError);
    expect(caught.message).toMatch(/^Could not connect to MongoDB/);
    expect(caught.message).not.toContain(SECRET);
    expect(caught.message).not.toContain('nexora_app');
    expect(caught.message).not.toContain('mongodb://nexora_app');
  });
});
