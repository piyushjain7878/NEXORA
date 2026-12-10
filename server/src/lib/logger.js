// Structured logging (pino).
//
// Two layers of protection keep secrets out of logs:
//   1. Key-based redaction: known sensitive fields (auth headers, cookies, passwords, tokens,
//      secrets, connection strings) are replaced wherever they appear in a log object.
//   2. Text redaction: error messages and stacks pass through redactSecrets(), because driver
//      errors can embed a connection string in free text where key-based redaction cannot see it.
import pino from 'pino';
import { redactSecrets } from './redact.js';

const SENSITIVE_KEYS = [
  'password',
  'newPassword',
  'currentPassword',
  'passwordHash',
  'token',
  'accessToken',
  'refreshToken',
  'tokenHash',
  'secret',
  'AUTH_SECRET',
  'mfaSecret',
  'otp',
  'totp',
  'recoveryCode',
  'uri',
  'mongoUri',
  'MONGODB_URI',
  'connectionString',
];

export const REDACT_PATHS = Object.freeze([
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  ...SENSITIVE_KEYS,
  ...SENSITIVE_KEYS.map((key) => `*.${key}`),
  ...SENSITIVE_KEYS.map((key) => `*.*.${key}`),
]);

const MAX_REDACT_DEPTH = 5;

function redactStringsDeep(value, depth = 0) {
  if (typeof value === 'string') return redactSecrets(value);
  if (!value || typeof value !== 'object' || depth >= MAX_REDACT_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item) => redactStringsDeep(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = redactStringsDeep(item, depth + 1);
  return out;
}

/**
 * Error serializer that scrubs secrets from every string field (message, stack, nested cause…).
 * Accepts either an Error or an already-serialized error object: pino-http wraps custom
 * serializers and hands them the output of the standard serializer.
 * Must be passed to BOTH the root logger and pino-http, which otherwise installs its own.
 */
export function safeErrorSerializer(err) {
  const serialized = err instanceof Error ? pino.stdSerializers.err(err) : err;
  return redactStringsDeep(serialized);
}

/**
 * @param {{ level?: string, pretty?: boolean, destination?: import('pino').DestinationStream }} [options]
 *   destination is for tests (capture output); pretty is for local development only.
 */
export function createLogger({ level = 'info', pretty = false, destination } = {}) {
  const options = {
    level,
    base: undefined, // omit pid/hostname noise
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' },
    serializers: { err: safeErrorSerializer, error: safeErrorSerializer },
  };

  if (destination) return pino(options, destination);
  if (pretty) {
    const transport = {
      target: 'pino-pretty',
      options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
    };
    return pino({ ...options, transport });
  }
  return pino(options);
}
