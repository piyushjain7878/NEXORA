// Password policy (docs/api/auth.md section 2), following NIST SP 800-63B:
// length 15-128 code points after NFKC, no composition rules, an offline blocklist, never
// truncated. The policy applies only when a password is SET (registration, password change,
// admin bootstrap). A password submitted to log in, step up or unlock is only normalised and
// bounded; checking it is the hasher's job.
import { z } from 'zod';
import { localPart } from '../email.js';
import { foldCase, getDefaultBlocklist } from './blocklist.js';

export const PASSWORD_MIN_LENGTH = 15;
export const PASSWORD_MAX_LENGTH = 128;
/** Longest password accepted at login, step-up and unlock; longer is 400. */
export const SUBMITTED_PASSWORD_MAX_LENGTH = 1024;
/**
 * Cap on the raw string, in UTF-16 units, before normalisation. Anything longer is over 1,024
 * code points whatever it contains, and the cap bounds the work NFKC can be asked to do.
 */
const RAW_MAX_UNITS = 4 * SUBMITTED_PASSWORD_MAX_LENGTH;
/** Runs of this many ascending sequential letters or digits are rejected. */
export const SEQUENCE_RUN_LENGTH = 8;
const SERVICE_NAME = 'nexora';
const MIN_LOCAL_PART_LENGTH = 3;

/** Length in Unicode code points (an emoji counts as one). */
export function codePointLength(value) {
  return Array.from(value).length;
}

/**
 * NFKC form used for hashing and verification. Lone surrogates are replaced first, so the value
 * always has one UTF-8 encoding.
 * @param {string} raw
 */
export function normalizePassword(raw) {
  return raw.toWellFormed().normalize('NFKC');
}

function classOf(cp) {
  if (cp >= 0x61 && cp <= 0x7a) return 'letter';
  if (cp >= 0x30 && cp <= 0x39) return 'digit';
  return null;
}

/** True when the value contains SEQUENCE_RUN_LENGTH ascending letters or digits in a row. */
export function hasAscendingRun(folded, runLength = SEQUENCE_RUN_LENGTH) {
  let run = 1;
  let previous = null;
  for (const char of folded) {
    const cp = char.codePointAt(0);
    const cls = classOf(cp);
    if (cls && previous && previous.cls === cls && cp === previous.cp + 1) {
      run += 1;
      if (run >= runLength) return true;
    } else {
      run = 1;
    }
    previous = cls ? { cp, cls } : null;
  }
  return false;
}

function isSingleRepeatedCharacter(folded) {
  const chars = [...folded];
  return chars.length > 0 && chars.every((c) => c === chars[0]);
}

const MESSAGES = Object.freeze({
  ill_formed: 'Password contains characters that cannot be used',
  too_short: `Password must be at least ${PASSWORD_MIN_LENGTH} characters`,
  too_long: `Password must be at most ${PASSWORD_MAX_LENGTH} characters`,
  repeated: 'Password cannot be a single repeated character',
  sequence: `Password cannot contain ${SEQUENCE_RUN_LENGTH} or more sequential characters, such as abcdefgh or 12345678`,
  personal: 'Password cannot contain your email name',
  service: 'Password cannot contain the name of this service',
  common: 'This password is too common or easy to guess. Choose a less predictable one.',
});

/**
 * Check a password that is about to be set. Returns the first problem, or null when it is
 * acceptable. Never returns or logs the password itself.
 * @param {string} raw the password exactly as submitted
 * @param {{ email?: string, blocklist?: { isBlocked: (p: string) => boolean } }} [context]
 *   email: the account's normalised email, for the personal-information rule
 * @returns {{ code: keyof typeof MESSAGES, message: string } | null}
 */
export function checkNewPassword(raw, { email, blocklist = getDefaultBlocklist() } = {}) {
  const problem = (code) => ({ code, message: MESSAGES[code] });

  // A lone surrogate would be silently replaced when hashed, so a password containing one could
  // never be typed again reliably. Refuse it rather than store something the user did not type.
  if (!raw.isWellFormed()) return problem('ill_formed');
  if (raw.length > RAW_MAX_UNITS) return problem('too_long');

  const password = raw.normalize('NFKC');
  const length = codePointLength(password);
  if (length < PASSWORD_MIN_LENGTH) return problem('too_short');
  if (length > PASSWORD_MAX_LENGTH) return problem('too_long');

  const folded = foldCase(password);
  if (isSingleRepeatedCharacter(folded)) return problem('repeated');
  if (hasAscendingRun(folded)) return problem('sequence');
  if (email) {
    const local = localPart(email);
    if (codePointLength(local) >= MIN_LOCAL_PART_LENGTH && folded.includes(local)) {
      return problem('personal');
    }
  }
  if (folded.includes(SERVICE_NAME)) return problem('service');
  if (blocklist.isBlocked(password)) return problem('common');
  return null;
}

/**
 * Zod schema for a password submitted to be VERIFIED (login, step-up, unlock, currentPassword).
 * Output is the normalised password. 1-1,024 code points; longer is a validation error. Policy
 * rules are not applied: a 129-1,024 character password is simply a wrong one.
 */
export const submittedPasswordSchema = z
  .string()
  .max(RAW_MAX_UNITS, `Password must be at most ${SUBMITTED_PASSWORD_MAX_LENGTH} characters`)
  .transform((raw, ctx) => {
    const password = normalizePassword(raw);
    const length = codePointLength(password);
    if (length < 1) {
      ctx.addIssue({ code: 'custom', message: 'Password is required' });
      return z.NEVER;
    }
    if (length > SUBMITTED_PASSWORD_MAX_LENGTH) {
      ctx.addIssue({
        code: 'custom',
        message: `Password must be at most ${SUBMITTED_PASSWORD_MAX_LENGTH} characters`,
      });
      return z.NEVER;
    }
    return password;
  });

/**
 * Zod schema for the raw new-password field. The full policy needs the email as well, so it is
 * applied with checkNewPassword() in the request schema's superRefine (see addNewPasswordIssue).
 */
export const newPasswordFieldSchema = z
  .string()
  .max(RAW_MAX_UNITS, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`);

/**
 * Add a policy issue to a Zod refinement context, at the given field.
 * @param {import('zod').RefinementCtx} ctx
 * @param {string} raw
 * @param {{ path: string, email?: string }} options
 * @returns {boolean} true when the password is acceptable
 */
export function addNewPasswordIssue(ctx, raw, { path, email }) {
  const problem = checkNewPassword(raw, { email });
  if (!problem) return true;
  ctx.addIssue({ code: 'custom', path: [path], message: problem.message });
  return false;
}
