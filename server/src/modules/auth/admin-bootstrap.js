// One-time creation of the first administrator (docs/api/auth.md sections 6-8).
//
// This is the ONLY way an ADMIN comes into existence. `npm run seed:admin` (scripts/seed-admin.js)
// calls it after prompting in a terminal; the independent QA harness calls it directly through its
// support seam. No HTTP route reaches it.
//
// Guarantees:
//   * Same password policy as registration. A rejected password, email or name writes nothing.
//   * Atomic: the admin user, the credential, the system_bootstrap marker and the audit event are
//     written in one transaction. If any write fails, none of them exists afterwards, and the
//     one-time opportunity is still available.
//   * Once only: the marker has the fixed _id "admin". A second run, including one racing the first,
//     fails on it and changes nothing.
//   * Never stores, logs or returns the password: only its Argon2id hash is written.
//   * Needs no AUTH_SECRET: there is no client IP to hash.
import mongoose from 'mongoose';
import { z } from 'zod';
import { withTransaction } from '../../db/transaction.js';
import { assertClock, nowDate, systemClock } from '../../lib/clock.js';
import { createAuditService } from './audit.js';
import { emailSchema, fullNameSchema } from './auth.schemas.js';
import { normalizeEmail } from './email.js';
import {
  BOOTSTRAP_IDS,
  ensureAuthIndexes,
  SystemBootstrap,
  User,
  UserCredential,
} from './models/index.js';
import { createPasswordHasher } from './password/hasher.js';
import { checkNewPassword, normalizePassword } from './password/policy.js';
import { ROLES } from './roles.js';

export const ADMIN_BOOTSTRAP_ERRORS = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  ALREADY_BOOTSTRAPPED: 'ALREADY_BOOTSTRAPPED',
  EMAIL_TAKEN: 'EMAIL_TAKEN',
});

/** A refused bootstrap. The message is safe to show: it never contains the password. */
export class AdminBootstrapError extends Error {
  /**
   * @param {keyof typeof ADMIN_BOOTSTRAP_ERRORS} code
   * @param {string} message
   * @param {{ field?: string, cause?: unknown }} [extra]
   */
  constructor(code, message, { field, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AdminBootstrapError';
    this.code = code;
    if (field) this.field = field;
  }
}

const alreadyBootstrapped = (cause) =>
  new AdminBootstrapError(
    ADMIN_BOOTSTRAP_ERRORS.ALREADY_BOOTSTRAPPED,
    'An administrator has already been bootstrapped. Nothing was changed.',
    { cause },
  );

const emailTaken = (cause) =>
  new AdminBootstrapError(
    ADMIN_BOOTSTRAP_ERRORS.EMAIL_TAKEN,
    'An account with this email already exists. Choose a different email for the administrator.',
    { cause },
  );

const inputSchema = z.strictObject({
  email: emailSchema,
  fullName: fullNameSchema,
  password: z.string({ error: 'Password is required' }),
});

/**
 * Check the administrator details without touching the database. The terminal command uses it to
 * report a weak password before asking for the confirmation.
 * @returns {{ field: string, message: string } | null} the first problem, or null
 */
export function validateAdminInput({ email, fullName, password }) {
  const parsed = inputSchema.safeParse({ email, fullName, password });
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    return { field: String(issue.path[0] ?? 'input'), message: issue.message };
  }
  const problem = checkNewPassword(parsed.data.password, {
    email: normalizeEmail(parsed.data.email),
  });
  return problem ? { field: 'password', message: problem.message } : null;
}

/** True once the first administrator exists. */
export async function isAdminBootstrapped() {
  return Boolean(await SystemBootstrap.exists({ _id: BOOTSTRAP_IDS.ADMIN }));
}

function duplicateKeyKind(err) {
  if (err?.code !== 11000) return null;
  if (err.keyPattern?.emailNormalized) return 'email';
  if (/system_bootstrap/.test(String(err.message))) return 'bootstrap';
  return null;
}

/**
 * Create the first administrator.
 *
 * @param {object} args
 * @param {string} args.email
 * @param {string} args.fullName
 * @param {string} args.password exactly as typed; normalised (NFKC) before hashing
 * @param {import('../../lib/clock.js').Clock} [args.clock]
 * @param {import('pino').Logger} [args.logger]
 * @param {{ record: Function }} [args.audit] audit service (defaults to a request-less one)
 * @param {{ hash: (password: string) => Promise<string> }} [args.hasher] defaults to production
 *   Argon2id parameters
 * @returns {Promise<{ userId: import('mongoose').Types.ObjectId }>}
 * @throws {AdminBootstrapError} INVALID_INPUT, ALREADY_BOOTSTRAPPED or EMAIL_TAKEN
 */
export async function bootstrapAdmin({
  email,
  fullName,
  password,
  clock = systemClock,
  logger,
  audit,
  hasher,
} = {}) {
  assertClock(clock);

  // 1. Validate everything before any database access: a refusal here writes nothing.
  const problem = validateAdminInput({ email, fullName, password });
  if (problem) {
    throw new AdminBootstrapError(ADMIN_BOOTSTRAP_ERRORS.INVALID_INPUT, problem.message, {
      field: problem.field,
    });
  }
  const displayEmail = email.trim();
  const emailNormalized = normalizeEmail(email);
  const name = fullName.trim();

  const auditService = audit ?? createAuditService({ clock });

  async function refuseDuplicate(cause) {
    // A second bootstrap is worth knowing about. Recorded outside the failed transaction, without
    // the attempted email or anything else the caller typed.
    await auditService.record({
      type: 'admin_bootstrap',
      outcome: 'blocked',
      severity: 'warning',
      details: { reason: 'already_bootstrapped' },
    });
    logger?.warn('Admin bootstrap refused: an administrator already exists');
    throw alreadyBootstrapped(cause);
  }

  // Unique indexes (one account per email) must exist before the first write, and creating the
  // collections here means the transaction never has to.
  await ensureAuthIndexes();

  // 2. Cheap early refusal, so a repeated run does not spend an Argon2 hash. The check inside the
  //    transaction below is the one that counts.
  if (await isAdminBootstrapped()) await refuseDuplicate();

  // 3. Hash outside the transaction: it is slow, and a transaction may be retried.
  const passwordHash = await (hasher ?? createPasswordHasher({ maxConcurrent: 1 })).hash(
    normalizePassword(password),
  );

  // 4. Everything or nothing.
  let userId;
  try {
    userId = await withTransaction(async (session) => {
      if (await SystemBootstrap.exists({ _id: BOOTSTRAP_IDS.ADMIN }).session(session)) {
        throw alreadyBootstrapped();
      }
      if (await User.exists({ emailNormalized }).session(session)) throw emailTaken();

      const at = nowDate(clock);
      const id = new mongoose.Types.ObjectId();
      await User.create(
        [
          {
            _id: id,
            email: displayEmail,
            emailNormalized,
            fullName: name,
            role: ROLES.ADMIN,
            status: 'active',
            createdAt: at,
            updatedAt: at,
          },
        ],
        { session },
      );
      await UserCredential.create(
        [{ userId: id, passwordHash, passwordChangedAt: at, updatedAt: at }],
        { session },
      );
      await SystemBootstrap.create([{ _id: BOOTSTRAP_IDS.ADMIN, userId: id, at }], { session });
      await auditService.record({
        type: 'admin_bootstrap',
        outcome: 'success',
        severity: 'info',
        userId: id,
        details: { role: ROLES.ADMIN },
        dbSession: session,
      });
      return id;
    });
  } catch (err) {
    // A concurrent run can commit between our check and our write; the unique keys catch it.
    const kind = duplicateKeyKind(err);
    if (kind === 'bootstrap' || err?.code === ADMIN_BOOTSTRAP_ERRORS.ALREADY_BOOTSTRAPPED) {
      await refuseDuplicate(err);
    }
    if (kind === 'email') throw emailTaken(err);
    throw err;
  }

  logger?.info({ userId: String(userId) }, 'First administrator bootstrapped');
  return { userId };
}
