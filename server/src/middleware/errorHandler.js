// Central error handler: the only place an error becomes an HTTP response.
//
// Contract:
//   * Expected failures (AppError, malformed JSON, oversized body, invalid IDs, duplicates) map to
//     a stable error code and a client-safe message.
//   * Anything else is an unexpected fault: it is logged in full (with secrets scrubbed by the
//     logger) and the client receives a generic 500 — never a stack trace, driver message or
//     internal detail.
import { AppError, isAppError } from '../lib/errors.js';
import { errorBody } from '../lib/response.js';

const GENERIC_500 = 'An unexpected error occurred. Please try again later.';

/** Translate a known non-AppError into an AppError; return null for unexpected errors. */
export function toAppError(err) {
  if (isAppError(err)) return err;
  if (!err || typeof err !== 'object') return null;

  // body-parser (express.json) errors
  switch (err.type) {
    case 'entity.parse.failed':
      return new AppError('INVALID_JSON', 'Request body is not valid JSON');
    case 'entity.too.large':
      return new AppError('PAYLOAD_TOO_LARGE', 'Request body is too large');
    case 'encoding.unsupported':
    case 'charset.unsupported':
      return new AppError('UNSUPPORTED_MEDIA_TYPE', 'Unsupported request encoding');
    default:
      break;
  }

  // Mongoose: malformed ObjectId or wrong type in a query
  if (err.name === 'CastError') {
    return AppError.validation('Invalid identifier or value', [
      { path: err.path, message: 'Invalid value' },
    ]);
  }

  // Mongoose: schema validation failure on save
  if (err.name === 'ValidationError' && err.errors && typeof err.errors === 'object') {
    const details = Object.values(err.errors).map((e) => ({ path: e.path, message: e.message }));
    return AppError.validation('Validation failed', details);
  }

  // MongoDB unique index violation. Deliberately does not echo the duplicate value.
  if (err.code === 11000) {
    return AppError.conflict('A record with the same unique value already exists');
  }

  // Other client errors raised by Express/body-parser with an explicit 4xx and a safe message.
  const status = err.status ?? err.statusCode;
  if (err.expose === true && Number.isInteger(status) && status >= 400 && status < 500) {
    return AppError.badRequest('Bad request');
  }

  return null;
}

/**
 * @param {{ logger: import('pino').Logger }} deps
 */
export function errorHandler({ logger }) {
  // Express recognises error middleware by its four parameters.
  return function errorHandlerMiddleware(err, req, res, next) {
    if (res.headersSent) {
      next(err);
      return;
    }

    const log = req.log ?? logger;
    const appError = toAppError(err);

    if (!appError) {
      log.error({ err, requestId: req.id }, 'Unhandled error');
      const body = errorBody({ code: 'INTERNAL_ERROR', message: GENERIC_500, requestId: req.id });
      res.status(500).json(body);
      return;
    }

    if (appError.status >= 500) {
      log.error({ err, requestId: req.id }, appError.message);
    }

    if (appError.retryAfterSeconds !== undefined) {
      res.set('Retry-After', String(appError.retryAfterSeconds));
    }

    const body = errorBody({
      code: appError.code,
      message: appError.message,
      details: appError.details,
      requestId: req.id,
    });
    res.status(appError.status).json(body);
  };
}
