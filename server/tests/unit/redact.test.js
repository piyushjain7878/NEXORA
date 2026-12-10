import { describeErrorSafely, redactSecrets } from '../../src/lib/redact.js';

const SECRET = 'Sup3rS3cretPw';

describe('redactSecrets', () => {
  it.each([
    `connect failed: mongodb+srv://nexora_app:${SECRET}@cluster0.ab12c.mongodb.net/?retryWrites=true`,
    `uri=mongodb://nexora_app:${SECRET}@10.0.0.5:27017,10.0.0.6:27017/db?replicaSet=rs0`,
    `proxy https://nexora_app:${SECRET}@proxy.example:8080 refused`,
    `"MONGODB_URI":"mongodb+srv://nexora_app:${SECRET}@cluster0.ab12c.mongodb.net"`,
  ])('removes credentials and the connection string from %#', (text) => {
    const out = redactSecrets(text);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain('nexora_app');
    expect(out).toContain('[REDACTED]');
  });

  it('removes Atlas hostnames, which identify the cluster', () => {
    const out = redactSecrets(
      'Server selection timed out: cluster0-shard-00-01.ab12c.mongodb.net:27017 unreachable',
    );
    expect(out).not.toContain('ab12c');
    expect(out).toContain('Server selection timed out');
  });

  it('leaves ordinary text alone', () => {
    const text = 'Transaction aborted: write conflict on accounts';
    expect(redactSecrets(text)).toBe(text);
  });

  it('passes non-strings through unchanged', () => {
    expect(redactSecrets(undefined)).toBeUndefined();
    expect(redactSecrets(42)).toBe(42);
  });
});

describe('describeErrorSafely', () => {
  it('describes an error without its secrets or stack', () => {
    const err = new TypeError(`bad uri mongodb+srv://u:${SECRET}@c.x.mongodb.net`);
    const text = describeErrorSafely(err);
    expect(text.startsWith('TypeError: bad uri')).toBe(true);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('\n    at ');
  });

  it('handles non-Error values', () => {
    expect(describeErrorSafely(`mongodb://u:${SECRET}@h`)).not.toContain(SECRET);
  });
});
