// Environment configuration.
//
// Every setting the server reads is declared and validated here, once, at startup. The rest of
// the code receives a frozen config object and never touches process.env directly.
//
// Security rule: error messages name the offending KEY and the rule it broke, but never echo the
// VALUE — a malformed MONGODB_URI may still contain a real password.
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const NODE_ENVS = ['development', 'test', 'production'];
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

// One or more exact browser origins, comma-separated: scheme + host + optional port, no path.
const originList = z
  .string()
  .trim()
  .min(1)
  .transform((value, ctx) => {
    const origins = value.split(',').map((s) => s.trim());
    for (const origin of origins) {
      let parsed;
      try {
        parsed = new URL(origin);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'must be a comma-separated list of URL origins' });
        return z.NEVER;
      }
      const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
      if (!isHttp || parsed.origin !== origin) {
        ctx.addIssue({
          code: 'custom',
          message: 'each origin must be http(s)://host[:port] with no path or trailing slash',
        });
        return z.NEVER;
      }
    }
    return Object.freeze(origins);
  });

export const envSchema = z.object({
  NODE_ENV: z.enum(NODE_ENVS).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z
    .string()
    .trim()
    .regex(/^mongodb(\+srv)?:\/\/\S+$/, 'must be a mongodb:// or mongodb+srv:// connection string'),
  MONGODB_DB_NAME: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,63}$/, 'must be 1-63 characters: letters, digits, _ or -'),
  CLIENT_ORIGIN: originList,
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
});

export class ConfigError extends Error {
  constructor(problems) {
    super(
      `Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}\n` +
        'See server/.env.example for every required key.',
    );
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/**
 * Validate an environment object and return a frozen config.
 * Pure: reads only `source`, so tests can pass a plain object.
 * @param {Record<string, string | undefined>} [source=process.env]
 */
export function loadEnv(source = process.env) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // Build messages from the key path and the rule only. Zod 4 does not include the input value
    // in issues unless asked to, and we never ask.
    const problems = result.error.issues.map((issue) => {
      const key = issue.path.join('.') || '(root)';
      return issue.code === 'invalid_type' && source[key] === undefined
        ? `${key}: is required`
        : `${key}: ${issue.message}`;
    });
    throw new ConfigError(problems);
  }

  const env = result.data;
  return Object.freeze({
    nodeEnv: env.NODE_ENV,
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    port: env.PORT,
    mongo: Object.freeze({ uri: env.MONGODB_URI, dbName: env.MONGODB_DB_NAME }),
    clientOrigins: env.CLIENT_ORIGIN,
    logLevel: env.LOG_LEVEL,
  });
}

/**
 * Load server/.env into process.env if the file exists. Variables already set in the real
 * environment win (dotenv does not override by default), so production can skip the file.
 */
export function loadDotenvFile() {
  const path = fileURLToPath(new URL('../../.env', import.meta.url));
  dotenv.config({ path, quiet: true });
}
