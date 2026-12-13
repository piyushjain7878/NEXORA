// Request schemas for the auth module (docs/api/auth.md section 2). Strict objects: unknown fields
// such as role, status, permissions or isAdmin are rejected with 400, never ignored.
import { z } from 'zod';
import { objectIdSchema, pageQueryFields } from '../../middleware/validate.js';
import { normalizeEmail } from './email.js';
import {
  addNewPasswordIssue,
  newPasswordFieldSchema,
  normalizePassword,
  submittedPasswordSchema,
} from './password/policy.js';
import { SECURITY_EVENT_TYPES } from './models/index.js';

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

export const registerSchema = z
  .strictObject({ email: emailSchema, fullName: fullNameSchema, password: newPasswordFieldSchema })
  .superRefine((data, ctx) => {
    addNewPasswordIssue(ctx, data.password, {
      path: 'password',
      email: normalizeEmail(data.email),
    });
  });

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: submittedPasswordSchema,
});

export const passwordOnlySchema = z.strictObject({ password: submittedPasswordSchema });

/** Password change: needs the account's email for the personal-information rule. */
export function changePasswordSchema(emailNormalized) {
  return z
    .strictObject({ currentPassword: submittedPasswordSchema, newPassword: newPasswordFieldSchema })
    .superRefine((data, ctx) => {
      if (normalizePassword(data.newPassword) === data.currentPassword) {
        ctx.addIssue({
          code: 'custom',
          path: ['newPassword'],
          message: 'The new password must be different from the current password',
        });
        return;
      }
      addNewPasswordIssue(ctx, data.newPassword, { path: 'newPassword', email: emailNormalized });
    });
}

export const securityEventsQuerySchema = z.strictObject({
  type: z.enum(SECURITY_EVENT_TYPES).optional(),
  userId: objectIdSchema.optional(),
  ...pageQueryFields,
});

export const userIdParamsSchema = z.strictObject({ userId: objectIdSchema });
