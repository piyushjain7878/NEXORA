import { createLogger } from '../../src/lib/logger.js';

const SECRET = 'Sup3rS3cretPw';

function captureLogger() {
  const lines = [];
  const destination = { write: (chunk) => lines.push(JSON.parse(chunk)) };
  const logger = createLogger({ level: 'info', destination });
  return { logger, lines };
}

describe('createLogger redaction', () => {
  it('redacts sensitive keys at the top level and nested', () => {
    const { logger, lines } = captureLogger();
    logger.info(
      {
        password: SECRET,
        user: { email: 'a@example.com', passwordHash: SECRET },
        session: { tokens: { refreshToken: SECRET } },
      },
      'login attempt',
    );
    const raw = JSON.stringify(lines[0]);
    expect(raw).not.toContain(SECRET);
    expect(lines[0].password).toBe('[REDACTED]');
    expect(lines[0].user.passwordHash).toBe('[REDACTED]');
    expect(lines[0].user.email).toBe('a@example.com');
    expect(lines[0].session.tokens.refreshToken).toBe('[REDACTED]');
  });

  it('redacts authorization and cookie headers on request logs', () => {
    const { logger, lines } = captureLogger();
    logger.info({
      req: {
        headers: { authorization: `Bearer ${SECRET}`, cookie: `rt=${SECRET}`, accept: '*/*' },
      },
    });
    expect(lines[0].req.headers.authorization).toBe('[REDACTED]');
    expect(lines[0].req.headers.cookie).toBe('[REDACTED]');
    expect(lines[0].req.headers.accept).toBe('*/*');
  });

  it('scrubs connection strings from error messages and stacks', () => {
    const { logger, lines } = captureLogger();
    const err = new Error(`connect failed mongodb+srv://app:${SECRET}@cluster0.ab12c.mongodb.net`);
    logger.error({ err }, 'database connection failed');
    const raw = JSON.stringify(lines[0]);
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain('ab12c');
    expect(lines[0].err.message).toContain('[REDACTED]');
  });

  it('scrubs secrets from nested error causes', () => {
    const { logger, lines } = captureLogger();
    const cause = new Error(`dns lookup for mongodb+srv://app:${SECRET}@c.ab12c.mongodb.net`);
    logger.error({ err: new Error('connection failed', { cause }) }, 'nested');
    expect(JSON.stringify(lines[0])).not.toContain(SECRET);
  });
});
