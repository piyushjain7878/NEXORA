// Request schemas for accounts, transfers, beneficiaries and the admin banking endpoints.
// Strict objects: unknown fields are rejected (no mass assignment of status, balance, owner…).
// Money is a JSON integer of paise only (ADR 0003): strings, decimals and floats are refused.
import { z } from 'zod';

export const MAX_TRANSFER_PAISE = 100_000_000; // ₹10,00,000 per transfer
export const MAX_DEPOSIT_PAISE = 100_000_000;

export const objectId = z.string().regex(/^[0-9a-f]{24}$/, 'Must be a 24-character hexadecimal ID');

const CONTROL = /\p{Cc}/u;
const plainText = (max) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters`)
    .refine((v) => !CONTROL.test(v), 'Cannot contain control characters');

export const amountPaiseSchema = (max) =>
  z
    .number({ error: 'amountPaise must be a whole number of paise' })
    .int('amountPaise must be a whole number of paise (no fractions of a paisa)')
    .positive('amountPaise must be greater than zero')
    .max(max, `amountPaise must be at most ${max}`);

export const pageQuery = {
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};

export const openAccountSchema = z.strictObject({ type: z.literal('savings').default('savings') });

export const accountParamsSchema = z.strictObject({ accountId: objectId });

export const historyQuerySchema = z.strictObject({ ...pageQuery });

export const transferSchema = z
  .strictObject({
    fromAccountId: objectId,
    beneficiaryId: objectId.optional(),
    toAccountId: objectId.optional(),
    amountPaise: amountPaiseSchema(MAX_TRANSFER_PAISE),
    note: plainText(140).optional(),
  })
  .superRefine((data, ctx) => {
    const targets = [data.beneficiaryId, data.toAccountId].filter(Boolean).length;
    if (targets !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['beneficiaryId'],
        message: 'Give exactly one of beneficiaryId or toAccountId',
      });
    }
    if (data.toAccountId && data.toAccountId === data.fromAccountId) {
      ctx.addIssue({
        code: 'custom',
        path: ['toAccountId'],
        message: 'Cannot transfer to the same account',
      });
    }
  });

export const createBeneficiarySchema = z.strictObject({
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d{12}$/, 'Account number must be 12 digits'),
  nickname: plainText(50).pipe(z.string().min(1, 'Nickname is required')),
});

export const updateBeneficiarySchema = z.strictObject({
  nickname: plainText(50).pipe(z.string().min(1, 'Nickname is required')),
});

export const beneficiaryParamsSchema = z.strictObject({ beneficiaryId: objectId });

// Admin.
export const customersQuerySchema = z.strictObject({
  ...pageQuery,
  q: z.string().trim().min(1).max(100).optional(),
});

export const transactionsQuerySchema = z.strictObject({
  ...pageQuery,
  type: z.enum(['opening_credit', 'deposit', 'transfer', 'reversal']).optional(),
  accountId: objectId.optional(),
});

export const accountStatusSchema = z.strictObject({ status: z.enum(['active', 'frozen']) });

export const depositSchema = z.strictObject({
  amountPaise: amountPaiseSchema(MAX_DEPOSIT_PAISE),
  note: plainText(140).optional(),
});

export const journalParamsSchema = z.strictObject({ journalId: objectId });

export const reversalSchema = z.strictObject({
  reason: plainText(140).pipe(z.string().min(1, 'A reason is required')),
});

// ----- notifications (customer) and risk flags (admin) -----
export const notificationsQuerySchema = z.strictObject({
  ...pageQuery,
  unread: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export const notificationParamsSchema = z.strictObject({ notificationId: objectId });

export const riskFlagsQuerySchema = z.strictObject({
  ...pageQuery,
  status: z.enum(['open', 'reviewed']).optional(),
  level: z.enum(['low', 'medium', 'high']).optional(),
});

export const riskFlagParamsSchema = z.strictObject({ flagId: objectId });

export const riskReviewSchema = z.strictObject({ note: plainText(200).optional() });
