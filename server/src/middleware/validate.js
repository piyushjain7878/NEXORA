// Request validation with Zod.
//
// Usage:  router.post('/x', validate({ body: schema, params: schema, query: schema }), handler)
//
// Parsed (and coerced) values are placed on req.validated.{body,query,params}; handlers read from
// there, never from the raw request. Express 5 makes req.query a read-only getter, so validated
// data cannot be written back onto it.
//
// Schemas should be strict (z.strictObject) so unknown keys are rejected rather than silently
// dropped — this is the defence against mass assignment (e.g. a client sending "role": "ADMIN").
import { z } from 'zod';
import { AppError } from '../lib/errors.js';

/** 24-character hexadecimal MongoDB ObjectId string. */
export const objectIdSchema = z
  .string()
  .regex(/^[0-9a-f]{24}$/, 'Must be a 24-character hexadecimal ID');

/** Standard pagination query fields (docs/api/conventions.md). */
export const pageQueryFields = {
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};

const PARTS = ['params', 'query', 'body'];

export function toValidationDetails(issues, prefix) {
  return issues.map((issue) => ({
    path: [prefix, ...issue.path].filter((p) => p !== undefined && p !== '').join('.'),
    message: issue.message,
  }));
}

/**
 * @param {{ body?: import('zod').ZodType, query?: import('zod').ZodType, params?: import('zod').ZodType }} schemas
 */
export function validate(schemas) {
  return function validateMiddleware(req, _res, next) {
    const validated = {};
    const details = [];

    for (const part of PARTS) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part] ?? {});
      if (result.success) {
        validated[part] = result.data;
      } else {
        details.push(...toValidationDetails(result.error.issues, part));
      }
    }

    if (details.length > 0) {
      next(AppError.validation('Request validation failed', details));
      return;
    }
    req.validated = validated;
    next();
  };
}
