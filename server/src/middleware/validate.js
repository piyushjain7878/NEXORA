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
import { AppError } from '../lib/errors.js';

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
