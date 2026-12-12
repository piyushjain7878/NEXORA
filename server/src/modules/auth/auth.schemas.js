// Identity fields shared by every way an account is created (docs/api/auth.md section 2): the
// admin bootstrap now, public registration later. Keeping them here means the rules exist once.
import { z } from 'zod';
import { normalizeEmail } from './email.js';

export const EMAIL_MAX_LENGTH = 254;
export const FULL_NAME_MAX_LENGTH = 100;

// Format check on the normalised form, so the full-width `ａｌｉｃｅ@example.com` is accepted as the
// same identifier as `alice@example.com`.
const emailFormat = z.email();

/** Email as typed, trimmed. Callers derive the lookup key with normalizeEmail(). */
export const emailSchema = z
  .string()
  .trim()
  .max(EMAIL_MAX_LENGTH, `Email must be at most ${EMAIL_MAX_LENGTH} characters`)
  .refine((value) => {
    const normalized = normalizeEmail(value);
    return normalized.length <= EMAIL_MAX_LENGTH && emailFormat.safeParse(normalized).success;
  }, 'Enter a valid email address');

// C0 and C1 control characters (Unicode category Cc). Format characters such as the zero-width
// joiner are allowed: several Indic scripts need them in ordinary names.
const CONTROL_CHARACTER = /\p{Cc}/u;

/** Full name: 1-100 characters after trimming, no control characters. */
export const fullNameSchema = z
  .string()
  .trim()
  .min(1, 'Full name is required')
  .max(FULL_NAME_MAX_LENGTH, `Full name must be at most ${FULL_NAME_MAX_LENGTH} characters`)
  .refine((value) => !CONTROL_CHARACTER.test(value), 'Full name cannot contain control characters');
